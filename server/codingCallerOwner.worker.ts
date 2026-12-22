/** Synthetic real storage-owner qualification. No model/tool/check execution. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mock } from 'node:test';
import { callerFixture, completeCallerFixture } from './codingCallerFixture.js';
import { callerHash } from './callerContracts.js';
import { workspaceHash } from './codingWorkspaceForms.js';
const root = process.argv[2], mode = process.argv[3];
assert.match(path.basename(root), /^run32-owner-/);
await fs.mkdir(root + '-workspace', { recursive: true });
const f = callerFixture(root), st = await fs.stat(root + '-workspace');
Object.assign(f.grant.root, { path: root + '-workspace', dev: st.dev, ino: st.ino });
f.execution.frozenAuthorityRef.sha256 = callerHash(f.maximum);
mock.module(new URL('./ordinaryOperations.ts', import.meta.url).href, { namedExports: { ordinaryOperations: { acquire: () => ({ prepare: async () => { }, release: () => { } }) } } });
mock.module(new URL('./dataRoot.ts', import.meta.url).href, { namedExports: { acquireDataRootMutation: () => () => { } } });
const config = await import('./config.js');
mock.module(new URL('./config.ts', import.meta.url).href, { namedExports: { ...config, configFilePath: () => path.join(root, 'fixture-config.json'), readConfig: async () => ({ dataRoot: root }) } });
const supervisor = await import('./supervisor.js');
mock.module(new URL('./supervisor.ts', import.meta.url).href, { namedExports: { ...supervisor, status: () => ({ lifecycle: 'off' }), assertThreadExpiryControl: (r: string) => assert.equal(r, root), prepareWorkspaceRecoveryPublication: async () => { }, withThreadExpiryControl: async (fn: (root: string) => Promise<unknown>) => fn(root) } });
// Only kernel observation is scripted: this fixture has no process producer.
const observation = await import('./codingWorkspaceRecoveryObservation.js');
mock.module(new URL('./codingWorkspaceRecoveryObservation.ts', import.meta.url).href, { namedExports: { ...observation, observeWorkspaceIdentities: async () => ({ identities: [], members: [] }), workspaceKernelAbsent: () => true } });
for (const d of ['coding/tasks/workspace-artifacts', 'permissions', 'agent-sessions'])
    await fs.mkdir(path.join(root, d), { recursive: true });
await fs.writeFile(path.join(root, 'fixture-config.json'), JSON.stringify({ dataRoot: root }));
const text = 'Synthetic exact public answer';
if (mode !== 'allocate')
    completeCallerFixture(f, text, workspaceHash(text));
const sessions = [f.session];
if (mode === 'expire-shared') {
    const q = callerFixture(root);
    Object.assign(q.maximum, { workspaceId: f.ids.ws, root: f.grant.root, grants: f.maximum.grants });
    q.session.origin.workspaceId = f.ids.ws;
    q.execution.frozenAuthorityRef.sha256 = callerHash(q.maximum);
    q.coding.threads[0].workspaceId = f.ids.ws;
    q.coding.reservations[0].workspaceId = f.ids.ws;
    completeCallerFixture(q, text, workspaceHash(text));
    f.coding.threads.push(q.coding.threads[0]);
    f.coding.reservations.push(...q.coding.reservations);
    f.coding.recoverySlots.push(...q.coding.recoverySlots);
    f.coding.caller.executions.push(q.execution);
    sessions.push(q.session);
}
const save = async () => { await fs.writeFile(path.join(root, 'coding/store.json'), JSON.stringify(f.coding)); await fs.writeFile(path.join(root, 'permissions/store.json'), JSON.stringify(f.pe)); await fs.writeFile(path.join(root, 'agent-sessions/store.json'), JSON.stringify({ schemaVersion: 2, revision: sessions.reduce((n, s) => n + s.revision, 0), sessions })); };
await save();
const code = await import('./codingAgent.js'), foundation = await import('./codingCallerFoundation.js');
if (mode === 'allocate') {
    const before = f.execution.reservedCapacity.artifactBytes;
    const ref = await foundation.allocateCallerContent(root, f.ids.execution, text, 'caller-text');
    assert.equal(ref.sha256, workspaceHash(text));
    assert.equal(await fs.readFile(path.join(root, `coding/tasks/workspace-artifacts/${ref.id}`), 'utf8'), text);
    const stored = await code.readCodingWorkspaceStore(root);
    assert.equal(stored.caller!.executions[0].reservedCapacity.artifactBytes, before - Buffer.byteLength(text));
    assert.equal(stored.artifacts.length, 1);
    await foundation.allocateCallerContent(root, f.ids.execution, text, 'caller-text');
    assert.equal((await code.readCodingWorkspaceStore(root)).caller!.executions[0].reservedCapacity.artifactBytes, before - Buffer.byteLength(text));
    await code.mutateCodingWorkspaceStore(root, s => { const r = s.caller!.executions[0].reservedCapacity; r.artifactBytes = r.terminalArtifactBytes; r.artifactSlots = r.terminalArtifactSlots; });
    const bytes = await fs.readFile(path.join(root, 'coding/store.json'));
    await assert.rejects(foundation.allocateCallerContent(root, f.ids.execution, 'must refuse', 'caller-evidence'), /CAPACITY/);
    assert.deepEqual(await fs.readFile(path.join(root, 'coding/store.json')), bytes);
    await assert.rejects(fs.stat(path.join(root, `coding/tasks/workspace-artifacts/${workspaceHash('must refuse')}`)), { code: 'ENOENT' });
    await foundation.validateCallerFoundation(root);
}
else {
    await fs.writeFile(path.join(root, f.coding.artifacts[0].relative), text);
    await foundation.validateCallerFoundation(root, true);
    const pe = await fs.readFile(path.join(root, 'permissions/store.json')), expiry = await import('./codingWorkspaceExpiry.js');
    const preview = await expiry.previewThreadExpiry(f.ids.thread, 'synthetic-secret');
    assert.equal(preview.artifacts, mode === 'expire-shared' ? 0 : 1);
    const result = await expiry.confirmThreadExpiry({ ticket: preview.ticket, operationId: randomUUID(), consent: true }, 'synthetic-secret');
    assert.equal(result.status, 'expired');
    const after = await code.readCodingWorkspaceStore(root);
    assert.equal(after.schemaVersion, 5);
    assert.equal(after.threadExpiry, null);
    assert.equal(after.caller!.executions.length, mode === 'expire-shared' ? 1 : 0);
    assert.deepEqual(await fs.readFile(path.join(root, 'permissions/store.json')), pe);
    if (mode === 'expire-shared')
        assert.equal(await fs.readFile(path.join(root, f.coding.artifacts[0].relative), 'utf8'), text);
    else
        await assert.rejects(fs.stat(path.join(root, f.coding.artifacts[0].relative)), { code: 'ENOENT' });
    await foundation.validateCallerFoundation(root, true);
}
console.log(JSON.stringify({ mode, storageOwners: 'Coding/Runtime/PE', checkExecution: false, modelExecution: false }));
