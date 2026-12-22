import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { emptyWorkspaceFields, workspaceHash } from './codingWorkspaceForms.js';
const reopenHome = process.env.ZEROOS_R27_SYNTHETIC_HOME ?? process.env.ZEROOS_R17_SYNTHETIC_HOME ?? process.env.ZEROOS_R16_SYNTHETIC_HOME;
// Equal reopen may use this fixture's own task-contained HOME under a controlled TMPDIR.
const ownFixtureHome = reopenHome && path.dirname(reopenHome) === await fs.realpath(os.tmpdir()) && /^zer0-r12-lifecycle-/.test(path.basename(reopenHome));
if (reopenHome && !/^\/private\/tmp\/zer0-run(?:1[67]|27)\./.test(reopenHome) && !ownFixtureHome) throw new Error('Synthetic reopen HOME outside Run16 fixture.');
export const home = await fs.realpath(reopenHome ?? await fs.mkdtemp(path.join(os.tmpdir(), 'zer0-r12-lifecycle-')));
mock.module('node:os', { namedExports: { ...os, homedir: () => home }, defaultExport: { ...os, homedir: () => home } });
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
const noop = async () => {};
const runtime = () => ({ state: 'ready', loaded: true, reasoningAvailable: true, visionLoaded: false, imageLoaded: false, imageAvailable: false, model: 'synthetic', runtime: 'synthetic' });
stub('modelProvider', { ModelProviderError: class ModelProviderError extends Error {}, localMlxProvider: { id: 'synthetic', status: runtime, start: async () => runtime(), load: async () => runtime(), stop: async () => ({ state: 'stopped', loaded: false }), cancel: noop, chat: async () => { throw new Error('No model permitted'); } } });
stub('ramPolice', { sample: async () => ({ pressureLevel: 'normal' }), ensureMonitor: async () => ({ totalGb: 32, pressureLevel: 'normal', swap: { usedGb: 0 } }), stopMonitor: noop });
stub('semanticRecall', { openSemanticAdmission: noop, closeSemanticAdmission: noop, shutdownSemanticRuntime: noop, flushSemanticWrites: noop });
stub('storageTelemetry', { storageTelemetry: { start: noop, stop: noop, close: noop } });
stub('purgeMaintenance', { startPurgeMaintenance: noop, closePurgeMaintenance: noop, purgeMaintenanceFault: () => null });
export const config = await import('./config.js'), coding = await import('./codingAgent.js'), permissions = await import('./permissions.js'), sessions = await import('./agentSessions.js'), supervisor = await import('./supervisor.js'), integrity = await import('./stateIntegrity.js'), ordinary = await import('./ordinaryOperations.js'), workspace = await import('./codingWorkspace.js');
const exec = promisify(execFile);
export async function fixture(instrumented = false, version: 2 | 3 | 4 = 2) {
 if(process.env.ZEROOS_R27_F3_V4==='1'&&version===3)version=4;
 const root = await fs.mkdtemp(path.join(home, 'data-')), folder = await fs.mkdtemp(path.join(home, 'workspace-'));
 await config.writeConfig({ dataRoot: root });
 for (const name of ['coding', 'permissions', 'agent-sessions']) await fs.mkdir(path.join(root, name));
 await fs.writeFile(path.join(root, 'coding/store.json'), JSON.stringify({ schemaVersion: version, projects: [], tasks: [], savedAt: 1, ...emptyWorkspaceFields(), ...(version >= 3 ? { recoverySlots: [], resolutions: [], ...(version===4?{threadExpiry:null}:{}) } : {}) }));
 await fs.writeFile(path.join(root, 'permissions/store.json'), JSON.stringify({ schemaVersion: 2, principal: 'local-owner', grants: [], savedAt: 1, revision: 0, workspaceGrants: [] }));
 await fs.writeFile(path.join(root, 'agent-sessions/store.json'), JSON.stringify({ schemaVersion: 2, revision: 0, sessions: [] }));
 const binary = path.join(home, instrumented ? 'handoff-test' : 'handoff');
 await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-Wno-deprecated-declarations', '-O2', ...(instrumented ? ['-DCODING_HANDOFF_TEST'] : []), new URL('./native/coding-file-handoff.c', import.meta.url).pathname, '-o', binary]);
 const helper = { path: binary, sha256: workspaceHash(await fs.readFile(binary)) };
 if (version >= 3) {
  if(process.env.ZEROOS_RECOVERY_OBSERVER_PATH)await (await import('./codingWorkspaceRecoveryBootstrap.js')).initializeLauncherRecoveryObserver();
  else {
  const observer = path.join(home, 'recovery-observer');
  await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', new URL('./native/coding-check-helper.c', import.meta.url).pathname, '-o', observer]);
  await (await import('./codingWorkspaceRecoveryObservation.js')).initializeWorkspaceRecoveryObserver({ path: observer, sha256: workspaceHash(await fs.readFile(observer)) });
  }
 }
 supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'ready', JSON.stringify(supervisor.status()));
 const w = await workspace.registerWorkspace(root, folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read', 'edit', 'create'] });
 const thread = await workspace.createWorkspaceThread(root, w.id); return { root, folder, thread, grantId, helper };
}
export { fs, path };
