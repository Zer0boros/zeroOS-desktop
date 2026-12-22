import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { workspaceHash, emptyWorkspaceFields } from './codingWorkspaceForms.js';
export const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zer0-owner-')));
mock.module('node:os', { namedExports: { ...os, homedir: () => home }, defaultExport: { ...os, homedir: () => home } });
mock.module(new URL('./supervisor.ts', import.meta.url).href, { namedExports: { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {}, status: () => ({ lifecycle: 'ready' }) } });
mock.module(new URL('./modelProvider.ts', import.meta.url).href, { namedExports: { localMlxProvider: { chat: () => { throw new Error('No model permitted in workspace fixture'); } } } });
mock.module(new URL('./ramPolice.ts', import.meta.url).href, { namedExports: { sample: async () => ({ pressureLevel: 'normal' }) } });
const { ordinaryOperations } = await import('./ordinaryOperations.js'); ordinaryOperations.open('running');
export const config = await import('./config.js');
export const permissions = await import('./permissions.js');
export const coding = await import('./codingAgent.js');
export const workspace = await import('./codingWorkspace.js');
const exec = promisify(execFile);
export const helper = path.join(home, 'handoff');
await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-Wno-deprecated-declarations', '-O2', new URL('./native/coding-file-handoff.c', import.meta.url).pathname, '-o', helper]);
export const profile = { path: helper, sha256: workspaceHash(await fs.readFile(helper)) };
export async function fixture(v2 = true) {
 const root = await fs.mkdtemp(path.join(home, 'data-')); await config.writeConfig({ dataRoot: root, layoutVersion: 1 });
 await fs.mkdir(path.join(root, 'permissions')); await fs.mkdir(path.join(root, 'coding'));
 // Explicit synthetic setup only. No activation function in production code.
 await fs.writeFile(path.join(root, 'permissions/store.json'), JSON.stringify({ schemaVersion: v2 ? 2 : 1, principal: 'local-owner', grants: [], savedAt: 1, ...(v2 ? { revision: 0, workspaceGrants: [] } : {}) }));
 await fs.writeFile(path.join(root, 'coding/store.json'), JSON.stringify({ schemaVersion: v2 ? 2 : 1, projects: [], tasks: [], savedAt: 1, ...(v2 ? emptyWorkspaceFields() : {}) }));
 const folder = await fs.mkdtemp(path.join(home, 'workspace-')); return { root, folder };
}
export { fs, path };
