/** Synthetic matched-rollback rehearsal only; no production migration or rollback entry. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mock } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
const mode = process.argv[2], home = process.env.ZEROOS_R21_HOME!, source = process.env.ZEROOS_R21_OWNER_SOURCE!;
for (const value of [home, source]) assert.match(value, /^\/private\/tmp\/zer0-run17\.run21[.-]/);
await fs.mkdir(home, { recursive: true });
mock.module('node:os', { namedExports: { ...os, homedir: () => home }, defaultExport: { ...os, homedir: () => home } });
const moduleUrl = (name: string) => pathToFileURL(path.join(source, 'server', name + '.ts')).href;
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(moduleUrl(name), { namedExports });
const noop = async () => {}, runtime = () => ({ state: 'ready', loaded: true, reasoningAvailable: true, model: 'synthetic', runtime: 'synthetic' });
stub('modelProvider', { ModelProviderError: class ModelProviderError extends Error {}, localMlxProvider: { status: runtime, start: async () => runtime(), load: async () => runtime(), stop: async () => ({ state: 'stopped', loaded: false }), cancel: noop, chat: async () => { throw new Error('No model permitted'); } } });
stub('ramPolice', { sample: async () => ({ pressureLevel: 'normal' }), ensureMonitor: async () => ({ totalGb: 32, pressureLevel: 'normal', swap: { usedGb: 0 } }), stopMonitor: noop });
stub('semanticRecall', { openSemanticAdmission: noop, closeSemanticAdmission: noop, shutdownSemanticRuntime: noop, flushSemanticWrites: noop });
stub('storageTelemetry', { storageTelemetry: { start: noop, stop: noop, close: noop } });
stub('purgeMaintenance', { startPurgeMaintenance: noop, closePurgeMaintenance: noop });
const config = await import(moduleUrl('config')), coding = await import(moduleUrl('codingAgent')), permissions = await import(moduleUrl('permissions'));
const supervisor = await import(moduleUrl('supervisor')), integrity = await import(moduleUrl('stateIntegrity'));
const dataRoot = await import(moduleUrl('dataRoot')), ordinary = await import(moduleUrl('ordinaryOperations'));
const exec = promisify(execFile), sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const json = async (p: string) => JSON.parse(await fs.readFile(p, 'utf8'));
const states: string[] = [];
async function ready() {
 supervisor.start(); await supervisor.waitForCurrentTransition(); states.push(supervisor.status().lifecycle);
 if (supervisor.status().lifecycle === 'recovery') { supervisor.recover(); await supervisor.waitForCurrentTransition(); states.push(supervisor.status().lifecycle); supervisor.start(); await supervisor.waitForCurrentTransition(); states.push(supervisor.status().lifecycle); }
 assert.equal(supervisor.status().lifecycle, 'ready', JSON.stringify(supervisor.status()));
}
async function stop() { supervisor.stop(); await supervisor.waitForCurrentTransition(); states.push(supervisor.status().lifecycle); assert.equal(supervisor.status().lifecycle, 'off'); assert.equal((await json(integrity.sessionMarkerPath())).state, 'clean'); }
async function inventory(root: string) {
 const entries: Record<string, string> = {};
 async function visit(relative: string) { const p = path.join(root, relative), item = await fs.lstat(p); assert.equal(item.isSymbolicLink(), false); if (item.isDirectory()) { entries[relative] = 'directory'; for (const name of (await fs.readdir(p)).sort()) await visit(path.join(relative, name)); } else { assert.equal(item.isFile(), true); entries[relative] = sha(await fs.readFile(p)); } }
 await visit(''); return entries;
}
let root = process.env.ZEROOS_R21_ROOT!;
if (mode === 'old-build') {
 root = path.join(home, 'canonical'); assert.equal((await dataRoot.create(root)).ok, true); await config.writeConfig({ dataRoot: root }); await ready();
 const repo = path.join(home, 'external-project'); await fs.mkdir(path.join(repo, 'src'), { recursive: true }); await fs.writeFile(path.join(repo, 'src/old.txt'), 'synthetic old external file\n');
 const git = async (...args: string[]) => exec('/usr/bin/git', ['-C', repo, '-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', ...args]);
 await git('init', '-b', 'main'); await git('add', 'src/old.txt'); await git('commit', '-m', 'synthetic old project');
 const project = await coding.registerProject({ path: repo, allowedRoots: ['src'] }); await permissions.grantProject({ projectId: project.id, path: repo, allowedRoots: ['src'] });
 const memory = await (await import(moduleUrl('memory'))).createMemory({ title: 'Synthetic checkpoint', body: 'Old matched canonical fact', kind: 'fact' });
 const conversations = await import(moduleUrl('conversations')); await conversations.saveWorkspace('admin', [], '', 0);
 await stop(); assert.equal((await json(path.join(root, 'coding/store.json'))).schemaVersion, 1); assert.equal((await json(path.join(root, 'permissions/store.json'))).schemaVersion, 1);
 // Preserve the real clean-Stop marker before OFF capture admission dirties the live marker.
 const cleanMarker = path.join(home, 'checkpoint-clean-marker.json');
 await fs.copyFile(integrity.sessionMarkerPath(), cleanMarker, (await import('node:fs')).constants.COPYFILE_EXCL);
 assert.equal((await json(cleanMarker)).state, 'clean');
 const before = await inventory(root), lease = ordinary.ordinaryOperations.acquire(); assert.ok(lease); await lease.prepare(); const gate = ordinary.ordinaryOperations.beginCapture(lease); assert.ok(gate);
 let captured;
 try { await gate.drain(); captured = await (await import(moduleUrl('backupCapture'))).captureDataRoot(root, { temporaryRoot: home }); } finally { gate.release(); lease.release(); }
 assert.deepEqual(await inventory(root), before);
 const backup = path.join(home, 'matched-backup'), env = { ...process.env, HOME: home, ZEROOS_DATA_ROOT: captured.dataRoot, ZEROOS_BACKUP_ORIGINAL_ROOT: root, ZEROOS_BACKUP_STAGING_ROOT: captured.stagingRoot, ZEROOS_BACKUP_CAPTURED_AT: captured.capturedAt };
 console.log((await exec(path.join(source, 'scripts/backup-zeroos-data.sh'), ['--output', backup], { env })).stdout);
 console.log((await exec(path.join(source, 'scripts/verify-zeroos-data-backup.sh'), [backup], { env })).stdout);
 console.log(JSON.stringify({ kind: 'R21_OLD_CHECKPOINT', root, backup, captured: captured.dataRoot, config: config.configFilePath(), marker: cleanMarker, liveMarker: integrity.sessionMarkerPath(), cleanMarkerCapturedBeforeAdmission: true, canonicalUnchangedDuringCapture: true, schemas: { Coding: 1, PE: 1, Memory: 1, Runtime: 'absent' }, memoryId: memory.id, projectId: project.id, repo, states, inventory: before }));
} else if (mode === 'old-open') {
 assert.match(root, /^\/private\/tmp\/zer0-run17\.run21[.-]/);
 const beforeConfig = await fs.readFile(config.configFilePath());
 const { validateDestination, inventory } = await import(moduleUrl('relocationValidation')); await validateDestination(root, await inventory(root));
 const candidate = await dataRoot.inspectCandidate(root); assert.equal(candidate.ok, true);
 const adopted = await supervisor.changeDataRoot({ action: 'repair', path: root, expectedConfiguredIdentity: candidate.data.configuredIdentity }); assert.equal(adopted.ok, true, JSON.stringify(adopted));
 await ready(); const memories = await (await import(moduleUrl('memory'))).listMemories(); assert.ok(JSON.stringify(memories).includes('Old matched canonical fact'));
 const store = coding.parseCodingStore(await json(path.join(root, 'coding/store.json'))); assert.equal(store.projects.length, 1); assert.equal(store.schemaVersion, 1);
 permissions.parsePermissionStore(await json(path.join(root, 'permissions/store.json'))); await stop();
 console.log(JSON.stringify({ kind: 'R21_MATCHED_OLD_OPEN', root, states, configBeforeSha: sha(beforeConfig), configAfter: await config.readConfig(), marker: await json(integrity.sessionMarkerPath()), codingProjects: store.projects.length, noReplay: true }));
} else if (mode === 'old-reader') {
 const before = await inventory(root), reasons: Record<string, string> = {};
 for (const [name, parser, relative] of [['Coding', coding.parseCodingStore, 'coding/store.json'], ['PE', permissions.parsePermissionStore, 'permissions/store.json']] as const) {
  try { parser(await json(path.join(root, relative))); reasons[name] = 'accepted'; } catch (error) { reasons[name] = (error as Error).message; }
 }
 assert.match(reasons.PE, /unsupported/); if (process.env.ZEROOS_R21_FORWARD === '1') assert.match(reasons.Coding, /unsupported/); else assert.equal(reasons.Coding, 'accepted');
 const qualification = await (await import(moduleUrl('restoreQualification'))).qualifyRestoredRoot({ root, temporaryPath: path.dirname(root), backupName: 'synthetic-mismatch', recoveryPoint: { backupSchemaVersion: '2', createdAt: '2026-10-05T00:00:00Z', includedRuntime: false, runtimeExcludedByDefault: true, modelsExcluded: true, lifecycleMarkerExcluded: true } });
 assert.equal(qualification.overall, 'FAIL'); assert.deepEqual(await inventory(root), before);
 console.log(JSON.stringify({ kind: 'R21_OLD_REFUSAL', reasons, qualification, inventory: before }));
} else if (mode === 'forward') {
 // Approved fixture-only explicit preparation; preserves all legacy fields.
 const forms = await import(moduleUrl('codingWorkspaceForms'));
 const codeFile = path.join(root, 'coding/store.json'), peFile = path.join(root, 'permissions/store.json');
 const code = await json(codeFile), pe = await json(peFile); assert.equal(code.schemaVersion, 1); assert.equal(pe.schemaVersion, 1);
 await fs.writeFile(codeFile, JSON.stringify({ ...code, schemaVersion: 3, ...forms.emptyWorkspaceFields(), recoverySlots: [], resolutions: [] }, null, 2)+'\n');
 await fs.writeFile(peFile, JSON.stringify({ ...pe, schemaVersion: 2, revision: 0, workspaceGrants: [] }, null, 2)+'\n');
 await config.writeConfig({ dataRoot: root });
 const helper = path.join(home, 'handoff'), observer = path.join(home, 'recovery-observer');
 await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-Wno-deprecated-declarations', '-O2', path.join(source, 'server/native/coding-file-handoff.c'), '-o', helper]);
 await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', path.join(source, 'server/native/coding-check-helper.c'), '-o', observer]);
 await (await import(moduleUrl('codingWorkspaceRecoveryObservation'))).initializeWorkspaceRecoveryObserver({ path: observer, sha256: sha(await fs.readFile(observer)) });
 await ready(); const workspace = await import(moduleUrl('codingWorkspace'));
 const folder = path.join(home, 'later-external-workspace'); await fs.mkdir(folder); await fs.writeFile(path.join(folder, 'target.txt'), 'before upgrade operation');
 const w = await workspace.registerWorkspace(root, folder), grantId = `ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(root, { id: grantId, workspaceId: w.id, root: w.root, scopes: [{ kind: 'root', path: '' }], operations: ['read', 'edit'] });
 const thread = await workspace.createWorkspaceThread(root, w.id), run = await workspace.beginWorkspaceTurn({ root, threadId: thread.id, expectedRevision: 0, idempotencyId: 'r21-new', requestText: 'synthetic read edit', grantId, helper: { path: helper, sha256: sha(await fs.readFile(helper)) } });
 assert.equal(run.duplicate, false); if (run.duplicate) throw new Error('duplicate'); const read = await run.read('target.txt'); assert.equal((await run.edit('target.txt', read, 'later external content retained')).state, 'applied'); await run.complete(); await stop();
 assert.equal(await fs.readFile(path.join(folder, 'target.txt'), 'utf8'), 'later external content retained'); await workspace.validateWorkspaceArtifacts(root);
 console.log(JSON.stringify({ kind: 'R21_FORWARD_RETAINED', root, folder, states, turnId: run.turn.id, schemas: { Coding: 3, PE: 2 }, inventory: await inventory(root), externalInventory: await inventory(folder) }));
} else throw new Error('Unknown synthetic mode');
