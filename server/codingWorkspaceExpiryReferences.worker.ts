/** Valid owner-parsed F1 compositions; incident facts/durability are disclosed test seams. */
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { workspaceHash, recoverySourceObjects, type WorkspaceFields, type WorkspaceRecoveryFields, type WorkspaceRecoveryDecision } from './codingWorkspaceForms.js';
const { fixture, workspace, coding, sessions, supervisor, fs, path } = await import('./codingWorkspaceLifecycle.fixture.js');
const mode = process.argv[2];
assert.ok(['expected', 'new', 'runtime', 'ordinary'].includes(mode));
const f = await fixture(false, 4);
const expiry = await import('./codingWorkspaceExpiry.js');
await fs.writeFile(path.join(f.folder, 'file.txt'), 'before');
const t = await workspace.beginWorkspaceTurn({ root: f.root, threadId: f.thread.id, expectedRevision: 0, idempotencyId: 'target', requestText: 'ordinary', grantId: f.grantId, helper: f.helper });
if (t.duplicate) throw new Error('duplicate');
await t.edit('file.txt', await t.read('file.txt'), 'after');
await t.create('made/file.txt', 'created');
const sharedBefore = await t.read('file.txt');
await t.complete();
const outside = await workspace.createWorkspaceThread(f.root, f.thread.workspaceId);
const x = await workspace.beginWorkspaceTurn({ root: f.root, threadId: outside.id, expectedRevision: 0, idempotencyId: 'outside', requestText: 'ordinary sharing', grantId: f.grantId, helper: f.helper });
if (x.duplicate) throw new Error('duplicate');
if (mode === 'expected') await x.edit('file.txt', sharedBefore, 'outside-edit'); // supported exact before-image; no X read receipt
else if (mode === 'new') await x.create('outside-new.txt', 'after');
else { const a = await x.read('file.txt'); if (mode !== 'runtime') await x.edit('file.txt', a, 'outside-edit'); }
await x.complete();
supervisor.stop(); await supervisor.waitForCurrentTransition();
assert.equal(supervisor.status().lifecycle, 'off');
type Store = import('./codingAgent.js').CodingStore & WorkspaceFields & WorkspaceRecoveryFields;
const file = path.join(f.root, 'coding/store.json');
const original = await coding.readCodingWorkspaceStore(f.root) as Store;
const runtime = (await sessions.validateAgentSessions(f.root))!;
const turn = original.threads.find(t => t.id === outside.id)!.turns[0];
const session = runtime.sessions.find(s => s.id === turn.sessionId)!;
const slot = original.recoverySlots.find(s => s.turnId === turn.id)!;
const writes = original.writes.filter(w => w.turnId === turn.id);
const A = workspaceHash('after'), artifact = original.artifacts.find(a => a.sha256 === A)!;
assert.equal(artifact.allocation!.turnId, t.turn.id);
const sources = recoverySourceObjects(original, turn.id, workspaceHash(JSON.stringify(session)));
assert.equal(sources.artifacts.length, 0); // dedup does not create an outside reserved allocation
const results = [...session.calls.map(c => c.result), ...session.events.map(e => e.result), session.terminalResult];
const receipts = results.filter(r => r && 'kind' in r && r.kind === 'workspace-evidence' && r.referenceId === A && r.sha256 === A).length;
if (mode === 'expected') assert.equal(receipts, 0);
if (mode === 'expected' || mode === 'ordinary') assert.ok(writes.some(w => 'sha256' in w.expected && w.expected.sha256 === A));
if (mode === 'new') { assert.ok(writes.some(w => w.newSha256 === A)); assert.equal(receipts, 0); assert.ok(writes.every(w => !('sha256' in w.expected))); }
if (mode === 'runtime') { assert.equal(writes.length, 0); assert.equal(sources.writes.length, 0); assert.ok(receipts > 0); }
async function control(action: string, body: unknown) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]) as IncomingMessage;
    req.method = 'POST'; req.headers = { 'x-zeroos-session': 'test-secret' };
    let status = 0, response: any;
    const { dispatchRoutes } = await import('./routes/dispatch.js'), { handle } = await import('./routes/coding.js');
    await dispatchRoutes({ req, res: {} as ServerResponse, url: new URL('/api/coding/history/expiry/' + action, 'http://127.0.0.1'), sessionSecret: 'test-secret', sendJson: (_res, code, value) => { status = code; response = value; }, readJson: async () => ({}), streamUpload: async () => 0 }, [handle]);
    return { status, response };
}
async function inventory() {
    const rows: Record<string, string> = {};
    async function visit(dir: string) { for (const name of (await fs.readdir(dir)).sort()) { const p = path.join(dir, name), s = await fs.lstat(p); if (s.isDirectory()) await visit(p); else { assert.ok(s.isFile()); rows[p] = workspaceHash(await fs.readFile(p)); } } }
    await visit(f.root); await visit(f.folder);
    return rows;
}
console.log('RUN29_PROCESS ' + JSON.stringify({ producers: original.recoverySlots.map(s => s.producer), helpers: original.writes.filter(w => w.helper).map(w => w.helper) }));
console.log('RUN29_GRAPH ' + JSON.stringify({ mode, A, allocationTurn: artifact.allocation!.turnId, targetTurn: t.turn.id, decisionTurn: turn.id, sources, writes: writes.map(w => ({ id: w.id, expected: w.expected, newSha256: w.newSha256 })), artifactReceipts: receipts }));
const controlPreview = await control('preview', { threadId: f.thread.id });
assert.equal(controlPreview.status, 200, JSON.stringify(controlPreview));
const records: unknown[] = [];
if (mode !== 'ordinary') {
    for (const action of ['keep_workspace_isolated', 'continue_from_verified_current_files'] as const) {
        const c = structuredClone(original);
        const facts: unknown[][] = [['group', slot.producer.pgid, 'empty'], ['producer', 0, 'absent', slot.producer.pid, slot.producer.sec, slot.producer.usec]];
        for (let i = 0; i < writes.length; i++) {
            const w = writes[i]; if (w.helper) facts.push(['worker', i, 'absent', w.helper.pid, w.helper.sec, w.helper.usec]);
            if (action === 'continue_from_verified_current_files') {
                for (const [tag, p] of [['target', path.join(w.root.path, w.relative)], ['handoff', w.handoff]] as const) {
                    const st = await fs.stat(p).catch(() => null);
                    facts.push(st ? [tag, i, 'file', st.dev, st.ino, st.size, workspaceHash(await fs.readFile(p))] : [tag, i, 'absent']);
                }
                facts.push(['dirs', i, (w.observed?.created ?? []).map(() => 'd').join('')]);
            }
        }
        if (action === 'continue_from_verified_current_files') facts.push(['root', 0, c.workspaces[0].root.dev, c.workspaces[0].root.ino]);
        const rows = facts.map(r => JSON.stringify(r));
        const d: WorkspaceRecoveryDecision = { turnId: turn.id, idempotencyId: 'run29-' + action, action, principal: 'local-owner', at: Date.now(), reason: action === 'continue_from_verified_current_files' ? 'Owner confirmed verified current files' : 'Owner kept workspace isolated', publisher: slot.producer, sources, facts: rows, evidenceSha: workspaceHash(JSON.stringify(rows)), retainedBytes: 0 };
        c.resolutions = [d]; coding.parseCodingStore(c);
        await fs.writeFile(file, JSON.stringify(c, null, 2) + '\n');
        const recovery = await import('./codingWorkspaceRecovery.js');
        recovery.noteWorkspaceRecoveryDurable(d); await recovery.validateWorkspaceRecoveryBindings(f.root, c, true);
        const before = await inventory();
        const preview = await control('preview', { threadId: f.thread.id });
        const confirm = await control('confirm', { ticket: controlPreview.response.data.ticket, operationId: crypto.randomUUID(), consent: true });
        assert.deepEqual(await inventory(), before);
        const result = { action, validForm: true, bindingsValid: true, preview, confirm, identicalAllRootAndProjectFiles: true, inventoryFiles: Object.keys(before).length, inventorySha256: workspaceHash(JSON.stringify(before)), codingSha256: before[file], runtimeSha256: before[path.join(f.root, 'agent-sessions/store.json')], peSha256: before[path.join(f.root, 'permissions/store.json')], pending: (await coding.readCodingWorkspaceStore(f.root)).threadExpiry };
        console.log('RUN29_REFUSAL ' + JSON.stringify(result));
        assert.equal(preview.status, 409); assert.equal(preview.response.code, 'THREAD_EXPIRY_RECOVERY_LINKED');
        assert.equal(confirm.status, 409); assert.equal(confirm.response.code, 'THREAD_EXPIRY_STALE'); // decision changes the ticket's Coding generation
        assert.equal(result.pending, null); records.push(result);
    }
} else {
    const pe = await fs.readFile(path.join(f.root, 'permissions/store.json'));
    const project = await fs.readFile(path.join(f.folder, 'file.txt'));
    const survivor = structuredClone(original.threads.find(t => t.id === outside.id));
    const survivorSessions = runtime.sessions.filter(s => s.id === turn.sessionId);
    const confirmed = await control('confirm', { ticket: controlPreview.response.data.ticket, operationId: crypto.randomUUID(), consent: true });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed)); assert.equal(confirmed.response.data.status, 'expired');
    const after = await coding.readCodingWorkspaceStore(f.root) as Store;
    assert.equal(after.schemaVersion, 4); assert.equal(after.threadExpiry, null);
    assert.ok(!after.threads.some(t => t.id === f.thread.id));
    assert.deepEqual(after.threads.find(t => t.id === outside.id), survivor);
    assert.deepEqual((await sessions.validateAgentSessions(f.root))!.sessions, survivorSessions);
    assert.deepEqual(after.artifacts.find(a => a.sha256 === A), artifact);
    assert.equal(workspaceHash(await fs.readFile(path.join(f.root, artifact.relative))), A);
    assert.equal(after.artifacts.filter(a => a.sha256 === A).reduce((b, a) => b + a.bytes, 0), artifact.bytes);
    assert.deepEqual(await fs.readFile(path.join(f.root, 'permissions/store.json')), pe);
    assert.deepEqual(await fs.readFile(path.join(f.folder, 'file.txt')), project);
    await workspace.validateWorkspaceArtifacts(f.root);
    records.push({ ordinaryShared: true, expired: true, sharedRowPayloadAndChargePreserved: true, outsideHistoryAndRuntimeIdentical: true, codingVersion: after.schemaVersion, runtimeVersion: runtime.schemaVersion, peVersion: 2 });
}
console.log('RUN29_CASE ' + JSON.stringify({ mode, root: f.root, folder: f.folder, A, sources, writes: writes.map(w => ({ id: w.id, expected: w.expected, newSha256: w.newSha256 })), artifactReceipts: receipts, records }));
process.exit(0);
