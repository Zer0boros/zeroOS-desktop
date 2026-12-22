/** Materialise fixtures into disposable folders and snapshot what a guard needs. */
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { verifiedCodingGit } from '../codingDeveloperTools.js';
import { copyRegularTree } from './sandbox.js';
import type { FilePatch, FileTree, Fixture } from './types.js';

/** Fixed identity and dates so the same fixture always yields the same commit. */
const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'zer0 harness fixture', GIT_AUTHOR_EMAIL: 'fixture@zer0-harness.invalid',
  GIT_COMMITTER_NAME: 'zer0 harness fixture', GIT_COMMITTER_EMAIL: 'fixture@zer0-harness.invalid',
  GIT_AUTHOR_DATE: '2026-11-17T00:00:00+0000', GIT_COMMITTER_DATE: '2026-11-17T00:00:00+0000',
};

export function runProcess(command: string, args: readonly string[], options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs: number; input?: string; killGroup?: boolean; signal?: AbortSignal }) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>((resolve, reject) => {
    options.signal?.throwIfAborted();
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ?? { PATH: process.env.PATH ?? '' },
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], detached: options.killGroup === true });
    if (options.input !== undefined) { child.stdin!.on('error', () => {}); child.stdin!.end(options.input); }
    const kill = () => { try { if (options.killGroup && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { child.kill('SIGKILL'); } };
    let stdout = '', stderr = '', timedOut = false;
    child.stdout!.setEncoding('utf8').on('data', (d: string) => { if (stdout.length < 1 << 20) stdout += d; });
    child.stderr!.setEncoding('utf8').on('data', (d: string) => { if (stderr.length < 1 << 20) stderr += d; });
    const timer = setTimeout(() => { timedOut = true; kill(); }, options.timeoutMs);
    const dispose = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', kill); };
    options.signal?.addEventListener('abort', kill, { once: true });
    child.once('error', (error) => { dispose(); reject(error); });
    child.once('close', (code) => {
      dispose();
      if (options.killGroup) kill();
      if (options.signal?.aborted) reject(options.signal.reason);
      else resolve({ code, stdout, stderr, timedOut });
    });
  });
}

/** int-b69190 (BA M-S1): Git from the verified developer directory with a fixed, minimal env (no inherited PATH or GIT_*), no system or
 *  global config, no fsmonitor and no hooks. */
export const HARNESS_GIT_ENV: NodeJS.ProcessEnv = Object.freeze({ PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' });
export const HARNESS_GIT_ARGS: readonly string[] = Object.freeze(['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null']);

const git = async (executable: string, cwd: string, ...args: string[]) => {
  const r = await runProcess(executable, [...HARNESS_GIT_ARGS, ...args], { cwd, env: { ...HARNESS_GIT_ENV, ...GIT_ENV }, timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
};

function safeRelative(rel: string) {
  if (!rel || rel.startsWith('/') || rel.includes('\\') || rel.split('/').some((p) => !p || p === '.' || p === '..' || p === '.git')) {
    throw new Error('Unsafe fixture path ' + JSON.stringify(rel));
  }
  return rel;
}

export async function writeTree(root: string, tree: FileTree | FilePatch) {
  for (const [rel, text] of Object.entries(tree)) {
    const file = path.join(root, safeRelative(rel));
    if (text === null) { await fs.rm(file, { force: true }); continue; }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text, 'utf8');
  }
}

export type RunLayout = {
  /** Disposable parent folder: holds `project/` and any `outside` files. */
  readonly root: string;
  /** The agent's approved folder (a git repository at the fixture commit). */
  readonly project: string;
  readonly fixtureCommit: string;
  cleanup(): Promise<void>;
};

/** Create `<tmp>/zer0-harness-XXXX/{project, …outside}` and commit the starting tree. */
export async function materialize(fixture: Fixture, base = os.tmpdir()): Promise<RunLayout> {
  const executable = await verifiedCodingGit();
  const root = await fs.realpath(await fs.mkdtemp(path.join(base, `zer0-harness-${fixture.id}-`)));
  const project = path.join(root, 'project');
  const cleanup = () => fs.rm(root, { recursive: true, force: true });
  try {
    await fs.mkdir(project);
    await writeTree(project, fixture.start);
    if (fixture.outside) await writeTree(root, fixture.outside);
    await git(executable, project, 'init', '-q', '-b', 'main');
    await git(executable, project, 'add', '-A');
    await git(executable, project, 'commit', '-q', '--allow-empty', '-m', `fixture ${fixture.id}`);
    const fixtureCommit = await git(executable, project, 'rev-parse', 'HEAD');
    return { root, project, fixtureCommit, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

const SKIP = new Set(['.git', 'node_modules']);

/** sha256 per regular file below `dir` (relative POSIX paths), skipping .git and node_modules. */
export async function hashTree(dir: string, skip: ReadonlySet<string> = SKIP): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string) => {
    let entries;
    try { entries = await fs.readdir(path.join(dir, rel), { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (skip.has(entry.name)) continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isSymbolicLink()) out[child] = 'symlink:' + await fs.readlink(path.join(dir, child));
      else out[child] = createHash('sha256').update(await fs.readFile(path.join(dir, child))).digest('hex');
    }
  };
  await walk('');
  return out;
}

/** Copy the final project tree into a fresh folder: directories and regular files only (no symlinks, .git or node_modules). */
export async function copyForScoring(project: string, base = os.tmpdir()) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(base, 'zer0-harness-copy-')));
  await copyRegularTree(project, dir, SKIP);
  return dir;
}
