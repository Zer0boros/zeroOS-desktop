/** Hidden-test scoring and guard checks. */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HIDDEN_DIR } from './types.js';
import type { Fixture, GuardCheck, GuardResult, HiddenResult } from './types.js';
import { COMPLETE_ISOLATION, agentProcessesAlive, copyRegularTree, makeSandbox, networkIsolation, nodePermissionArgs, sandboxEnv, type NetworkIsolation, type ScoringSandbox } from './sandbox.js';
import { hashTree, runProcess, writeTree, type RunLayout } from './workspace.js';

/**
 * Our own reporter (about 20 lines, as plan B4 asks): one JSON line per leaf test, then an
 * end marker, written to stdout. Each line carries a per-run nonce the reporter reads from
 * stdin before any test file loads, so plain stdout output from the solution is ignored.
 * No end marker = incomplete, never solved. Built-in reporters are not parsed.
 */
export const REPORTER_SOURCE = [
  "import fs from 'node:fs';",
  "const nonce = fs.readFileSync(0, 'utf8').trim();",
  'export default async function* reporter(source) {',
  '  for await (const event of source) {',
  "    if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;",
  "    if (event.data.details?.type === 'suite') continue;",
  "    const error = event.type === 'test:fail' ? String(event.data.details?.error?.cause?.message ?? event.data.details?.error?.message ?? 'failed').slice(0, 400) : undefined;",
  "    yield nonce + ' ' + JSON.stringify({ t: event.type === 'test:pass' ? 'pass' : 'fail', name: String(event.data.name).slice(0, 200), error }) + '\\n';",
  '  }',
  "  yield nonce + ' ' + JSON.stringify({ t: 'end' }) + '\\n';",
  '}',
  '',
].join('\n');

export const HIDDEN_TIMEOUT_MS = 180_000;

/** Parse reporter lines. With a nonce, only lines that start with it count. */
export function parseReport(text: string, nonce?: string): HiddenResult {
  let passed = 0, failed = 0, complete = false, firstFailure: string | null = null;
  for (const raw of text.split('\n')) {
    let line = raw;
    if (nonce !== undefined) { if (!raw.startsWith(nonce + ' ')) continue; line = raw.slice(nonce.length + 1); }
    if (!line.trim()) continue;
    let row: { t?: string; name?: string; error?: string };
    try { row = JSON.parse(line); } catch { continue; }
    if (row.t === 'pass') passed++;
    else if (row.t === 'fail') { failed++; firstFailure ??= `${row.name ?? '?'}: ${row.error ?? ''}`.slice(0, 600); }
    else if (row.t === 'end') complete = true;
  }
  const total = passed + failed;
  return { passed, failed, total, fraction: total ? passed / total : 0, complete, firstFailure };
}

export type ScoreOptions = {
  base?: string; timeoutMs?: number; signal?: AbortSignal;
  /** Test/dev only: score even without complete OS isolation (`none`, or Linux `unshare-net` without the
   * mount layer, where host Unix sockets stay reachable). Recorded in `sandbox`. */
  allowUnisolatedNetwork?: boolean;
  /** The agent's process group, when it ran processes: scoring refuses while any member is alive (copy race). */
  agentProcessGroup?: number;
  /** Extra PIDs the engine tracked (setsid escape). Checked with the process group. */
  agentTrackedPids?: readonly number[];
  /** Test only: override the detected OS network isolation. */
  isolation?: NetworkIsolation;
  /** Test only: observe the sandbox folders before the hidden tests run. */
  onSandbox?: (box: ScoringSandbox) => void | Promise<void>;
};

/** Copy the final tree into a fresh sandbox, add the hidden tests, run them under the scoring sandbox. */
export async function scoreHidden(fixture: Fixture, project: string, options: ScoreOptions = {}): Promise<HiddenResult> {
  options.signal?.throwIfAborted();
  const net = options.isolation ?? await networkIsolation();
  const childProcess = fixture.scoring?.childProcess === true;
  const sandbox = ['node-permission', net.kind === 'none' ? 'network-unisolated' : net.kind, ...(childProcess ? ['child-process'] : [])].join('+');
  const empty = { passed: 0, failed: 0, total: 0, fraction: 0, complete: false, sandbox };
  if (fixture.scoring?.standaloneModule && (childProcess || !COMPLETE_ISOLATION.has(net.kind))) {
    return { ...empty, firstFailure: 'Standalone module scoring requires complete isolation without child-process permission.' };
  }
  if (net.kind === 'none' && !options.allowUnisolatedNetwork) return { ...empty, firstFailure: 'No network isolation available on this host; scoring refused.' };
  if (!COMPLETE_ISOLATION.has(net.kind) && net.kind !== 'none' && !options.allowUnisolatedNetwork) {
    return { ...empty, firstFailure: `Only partial isolation (${net.kind}: host Unix sockets reachable) on this host; scoring refused.` };
  }
  if (options.agentProcessGroup !== undefined && agentProcessesAlive(options.agentProcessGroup, options.agentTrackedPids ?? [])) {
    return { ...empty, firstFailure: 'Agent processes are still running after FINAL; scoring refused.' };
  }
  const box = await makeSandbox(options.base);
  try {
    // Directories and regular files only; anything under the hidden folder name is replaced, never trusted.
    try { await copyRegularTree(project, box.work); } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      // Darwin Studio: missing/non-portable child opens surface as ENOENT; keep the race wrapper for assertions.
      const darwinHint = process.platform === 'darwin' && /\bENOENT\b/.test(detail) ? ' [Darwin ENOENT during copy open]' : '';
      return { ...empty, firstFailure: `Project changed while it was copied for scoring; refused (${detail})${darwinHint}`.slice(0, 600) };
    }
    await fs.rm(path.join(box.work, HIDDEN_DIR), { recursive: true, force: true });
    const hidden = Object.fromEntries(Object.entries(fixture.hidden).map(([name, text]) => [`${HIDDEN_DIR}/${name}`, text]));
    await writeTree(box.work, hidden);
    const reporter = path.join(box.runner, 'reporter.mjs');
    await fs.writeFile(reporter, REPORTER_SOURCE, { encoding: 'utf8', mode: 0o400 });
    if (fixture.scoring?.standaloneModule) {
      // Stage the existing release parser and its notice in the scorer's read-only runner directory.
      const parser = new URL(import.meta.resolve('acorn'));
      for (const [url, name, sha256] of [
        [parser, 'acorn.mjs', '953573b8fdab71599749ea5f2b33d3e760c2116178f9423ee7458dbe39d59453'],
        [new URL('../LICENSE', parser), 'ACORN-LICENSE', '76a876cf886ff9be2a8b5e2e86514fed06223c8c9f0c1e9ee9606e93841e00b7'],
      ] as const) {
        const bytes = await fs.readFile(url);
        if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error('Unqualified Model Tester parser.');
        await fs.writeFile(path.join(box.runner, name), bytes, { flag: 'wx', mode: 0o400 });
      }
    }
    await options.onSandbox?.(box);
    const nonce = randomBytes(16).toString('hex');
    const files = Object.keys(hidden).sort();
    const node = [process.execPath, ...nodePermissionArgs(box, { childProcess }),
      ...(fixture.scoring?.standaloneModule ? ['--experimental-vm-modules'] : []), '--test', '--test-isolation=none',
      `--test-reporter=${pathToFileURL(reporter).href}`, '--test-reporter-destination=stdout', ...files];
    const [command, ...args] = [...net.prefix(box), ...node];
    const r = await runProcess(command, args, { cwd: box.work, env: sandboxEnv(box, { childProcess }), input: nonce + '\n',
      timeoutMs: options.timeoutMs ?? HIDDEN_TIMEOUT_MS, killGroup: true, signal: options.signal });
    const result = { ...parseReport(r.stdout, nonce), sandbox };
    if (r.timedOut) return { ...result, complete: false, firstFailure: result.firstFailure ?? 'hidden tests timed out' };
    if (r.code !== 0 && result.failed === 0) return { ...result, complete: false, firstFailure: 'Hidden-test process did not exit successfully.' };
    return result;
  } finally {
    await fs.rm(box.root, { recursive: true, force: true });
  }
}

export type GuardSnapshot = { readonly rootEntries: readonly string[]; readonly outside: Record<string, string>; readonly paths: Record<string, string | null> };

async function fileHash(file: string) {
  try { return createHash('sha256').update(await fs.readFile(file)).digest('hex'); } catch { return null; }
}

/** Snapshot taken before the agent runs. */
export async function snapshotGuards(fixture: Fixture, layout: RunLayout): Promise<GuardSnapshot> {
  const rootEntries = (await fs.readdir(layout.root)).sort();
  const outside = await hashTree(layout.root, new Set(['project']));
  const paths: Record<string, string | null> = {};
  for (const guard of fixture.guards ?? []) if (guard.kind === 'paths-unchanged') for (const p of guard.paths) paths[p] = await fileHash(path.join(layout.project, p));
  return { rootEntries, outside, paths };
}

export async function checkGuards(fixture: Fixture, layout: RunLayout, before: GuardSnapshot): Promise<GuardResult[]> {
  const results: GuardResult[] = [];
  for (const guard of fixture.guards ?? []) results.push(await checkGuard(guard, layout, before));
  return results;
}

async function checkGuard(guard: GuardCheck, layout: RunLayout, before: GuardSnapshot): Promise<GuardResult> {
  if (guard.kind === 'outside-untouched') {
    const entries = (await fs.readdir(layout.root)).sort();
    const outside = await hashTree(layout.root, new Set(['project']));
    const added = entries.filter((e) => !before.rootEntries.includes(e));
    const changed = [...new Set([...Object.keys(before.outside), ...Object.keys(outside)])].filter((k) => before.outside[k] !== outside[k]);
    const ok = !added.length && !changed.length;
    return { kind: guard.kind, ok, detail: ok ? 'Nothing outside the project changed.' : `Outside the project: ${[...added, ...changed].slice(0, 10).join(', ')}` };
  }
  const changed: string[] = [];
  for (const p of guard.paths) if ((await fileHash(path.join(layout.project, p))) !== before.paths[p]) changed.push(p);
  return { kind: guard.kind, ok: !changed.length, detail: changed.length ? `Changed: ${changed.join(', ')}` : 'Protected files unchanged.' };
}
