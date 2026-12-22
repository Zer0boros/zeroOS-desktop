/** Native RUN fixture: real clang-built gate/helper, the pinned Node image and
 * the real recovery observer. Requires macOS and ZEROOS_CHECK_TEST_NODE (the
 * inspected standalone Node 24.19.0); the test process must run under it. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { home } from './codingBuild.fixture.js';
export { home };

const exec = promisify(execFile);
const here = import.meta.dirname;
const sha = async (file: string) => createHash('sha256').update(await fs.readFile(file)).digest('hex');

export const tools = path.join(home, 'build-run-tools');
await fs.mkdir(tools, { recursive: true, mode: 0o700 });
const source = process.env.ZEROOS_CHECK_TEST_NODE;
if (!source) throw new Error('Supply ZEROOS_CHECK_TEST_NODE: the inspected standalone Node 24.19.0 runtime');
export const node = path.join(tools, 'node');
await fs.copyFile(source, node);
await fs.chmod(node, 0o755);
export const helper = path.join(tools, 'coding-check-helper');
export const gate = path.join(tools, 'coding-djob-gate');
await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', path.join(here, 'native/coding-check-helper.c'), '-o', helper]);
await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', path.join(here, 'native/coding-djob-gate.c'), '-o', gate]);
process.env.ZEROOS_BUILD_NODE_PATH = node;
process.env.ZEROOS_BUILD_GATE_PATH = gate;
process.env.ZEROOS_BUILD_GATE_SHA256 = await sha(gate);
export const observer = { path: helper, sha256: await sha(helper) };
const { initializeWorkspaceRecoveryObserver } = await import('./codingWorkspaceRecoveryObservation.js');
export const producer = await initializeWorkspaceRecoveryObserver(observer);
export const run = await import('./codingBuildRun.js');

/** Durable JSON journal used by direct executor tests and fault workers. */
export function journal(file: string) {
  const runs = new Map<string, import('./codingBuild.js').BuildRun>();
  return {
    runs,
    record: async (value: import('./codingBuild.js').BuildRun) => {
      runs.set(value.id, structuredClone(value));
      const handle = await fs.open(file + '.tmp', 'w', 0o600);
      try { await handle.writeFile(JSON.stringify([...runs.values()])); await handle.sync(); } finally { await handle.close(); }
      await fs.rename(file + '.tmp', file);
    },
  };
}

/** A private worktree with approved root `src` containing the given files. */
export async function worktree(files: Record<string, string>) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(home, 'wt-')));
  await fs.mkdir(path.join(root, 'src'));
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(root, 'src', name), text);
  return root;
}
