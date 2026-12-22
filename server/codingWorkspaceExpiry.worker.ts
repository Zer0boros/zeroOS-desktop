import assert from 'node:assert/strict';
import { mock } from 'node:test';
import {Readable} from 'node:stream';
import type {IncomingMessage,ServerResponse} from 'node:http';
import { WORKSPACE_LIMITS, workspaceHash } from './codingWorkspaceForms.js';
const trialMode = process.argv[2], mode = trialMode === 'v6-pending' ? 'pending' : trialMode;
if (mode === 'near-limit')
    mock.module(new URL('./codingWorkspaceForms.ts', import.meta.url).href, { namedExports: { ...(await import('./codingWorkspaceForms.js')), WORKSPACE_LIMITS: { ...WORKSPACE_LIMITS, handoffs: 2 } } });
const { fixture, workspace, coding, sessions, supervisor, fs, path, home, config, integrity } = await import('./codingWorkspaceLifecycle.fixture.js');
if (mode === 'retry') {
    const root = process.env.ZEROOS_R27_ROOT!;
    await config.writeConfig({ dataRoot: root });
    const pending = await coding.readCodingWorkspaceStore(root);
    const e = pending.threadExpiry!;
    await (await import('./codingWorkspaceRecoveryObservation.js')).initializeWorkspaceRecoveryObserver(pending.recoverySlots![0].observer);
    const cBefore=await fs.readFile(path.join(root,'coding/store.json')),rBefore=await fs.readFile(path.join(root,'agent-sessions/store.json'));supervisor.start();
    await supervisor.waitForCurrentTransition();
    assert.equal(supervisor.status().lifecycle, 'recovery');assert.deepEqual(await fs.readFile(path.join(root,'coding/store.json')),cBefore);assert.deepEqual(await fs.readFile(path.join(root,'agent-sessions/store.json')),rBefore);
    const expiry = await import('./codingWorkspaceExpiry.js');
    const result = await control('retry',{threadId:e.threadId,operationId:e.operationId,consent:true});
    assert.equal(result.status, 'expired');
    await workspace.validateWorkspaceArtifacts(root);
    assert.equal((await coding.readCodingWorkspaceStore(root)).threadExpiry, null);
    const wire=JSON.parse(await fs.readFile(path.join(root,'coding/store.json'),'utf8'));
    if(pending.projects.some(p=>p.buildCreated?.repository.volume))assert.equal(wire.schemaVersion,6);
    console.log(JSON.stringify({ kind: 'RUN27_RETRY', result, root, wireVersion:wire.schemaVersion }));
    process.exit(0);
}
if (mode === 'refuse-fresh') {
    const root = process.env.ZEROOS_R27_ROOT!;
    await config.writeConfig({ dataRoot: root });
    const c = await coding.readCodingWorkspaceStore(root), file = path.join(root, 'coding/store.json'), bytes = await fs.readFile(file), r = await fs.readFile(path.join(root, 'agent-sessions/store.json'));
    const expiry = await import('./codingWorkspaceExpiry.js');
    await (await import('./codingWorkspaceRecoveryObservation.js')).initializeWorkspaceRecoveryObserver(c.recoverySlots![0].observer);
    if (c.threadExpiry) {
        const e = c.threadExpiry;
        await assert.rejects(expiry.retryThreadExpiry({ threadId: e.threadId, operationId: e.operationId, consent: true }, 'fresh-secret'), /TEMP_EVIDENCE|RUNTIME_CHANGED/);
    }
    else
        await assert.rejects(expiry.previewThreadExpiry(c.threads[0].id, 'fresh-secret'), /TEMP_EVIDENCE/);
    assert.deepEqual(await fs.readFile(file), bytes);
    assert.deepEqual(await fs.readFile(path.join(root, 'agent-sessions/store.json')), r);
    console.log(JSON.stringify({ kind: 'RUN27_FRESH_REFUSAL', root, reason: process.env.ZEROOS_R27_REFUSAL }));
    process.exit(0);
}
const f = await fixture(false, 3);
// An inert, ungranted Coding project keeps the v6 envelope present while the
// existing workspace owner publishes, interrupts and explicitly retries expiry.
// It is never used as execution or permission authority by this fixture.
if (trialMode === 'v6-pending') {
 const st = await fs.lstat(f.folder);
 await coding.mutateCodingWorkspaceStore(f.root, store => {
  store.projects.push({ id:'forward-history', name:'forward history', path:f.folder, realPath:f.folder, allowedRoots:['app'], baseBranch:'main', registeredAt:1,
   buildCreated:{version:1,initialCommit:'a'.repeat(40),repository:{path:f.folder,device:st.dev,inode:st.ino,commonPath:path.join(f.folder,'.git'),commonDevice:st.dev,commonInode:st.ino,volume:{kind:'root-data',uuid:'11111111-2222-4333-8444-555555555555'}}}});
 },'prospective');
 assert.equal(JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8')).schemaVersion,6);
}
for (const name of ['assets', 'biovault', 'continuity', 'conversations', 'deployment', 'knowledge', 'library', 'memory', 'projects'])
    await fs.mkdir(path.join(f.root, name), { recursive: true });
await fs.writeFile(path.join(f.root, '.zeroos-root'), '');
await fs.writeFile(path.join(f.root, '.zeroos-root.json'), JSON.stringify({ product: 'zeroOS', layoutVersion: 1, createdAt: '2026-10-05T00:00:00Z' }));
const module = await import('./codingWorkspaceExpiry.js');
assert.equal(typeof module.previewThreadExpiry, 'function');
const expiry = module;
await fs.writeFile(path.join(f.folder, 'file.txt'), 'before');
const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: f.thread.id, expectedRevision: 0, idempotencyId: 'one', requestText: 'ordinary', grantId: f.grantId, helper: f.helper });
assert.equal(run.duplicate, false);
if (run.duplicate)
    throw new Error('duplicate');
const before = await run.read('file.txt');
await run.edit('file.txt', before, 'after');
await run.read('file.txt');
await run.edit('file.txt', await run.read('file.txt'), 'after');
await run.create('made/file.txt', 'created');
await run.complete();
const noEffect = await workspace.beginWorkspaceTurn({ root: f.root, threadId: f.thread.id, expectedRevision: 1, idempotencyId: 'no-effect', requestText: 'question', grantId: f.grantId, helper: f.helper });
if (noEffect.duplicate)
    throw new Error('duplicate');
await noEffect.complete();
// Source-only forward-envelope regression: retain the validated legacy fields.
if(process.env.ZEROOS_EXPIRY_PE4_VARIANT){
 const variant=Number(process.env.ZEROOS_EXPIRY_PE4_VARIANT);assert.ok(variant===2||variant===3);
 const file=path.join(f.root,'permissions/store.json'),pe=JSON.parse(await fs.readFile(file,'utf8'));
 await fs.writeFile(file,JSON.stringify({...pe,schemaVersion:4,variant,managedAreas:[],...(variant===3?{callerGrants:[],callerDecisions:[]}: {})}));
}
const sibling = (await coding.readCodingWorkspaceStore(f.root)).writes.find(w => w.state === 'applied' && w.op === 'edit')!.handoff;
if (mode === 'ordinary' || mode === 'changed') {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const binary = path.join(home, 'expiry-helper');
    await promisify(execFile)('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-Wno-deprecated-declarations', '-O2', new URL('./native/coding-expiry-helper.c', import.meta.url).pathname, '-o', binary]);
    expiry.initializeExpiryHelper({ path: binary, sha256: workspaceHash(await fs.readFile(binary)) });
}
let survivor: string | undefined;
if (mode === 'shared') {
    const t = await workspace.createWorkspaceThread(f.root, f.thread.workspaceId);
    survivor = t.id;
    const b = await workspace.beginWorkspaceTurn({ root: f.root, threadId: t.id, expectedRevision: 0, idempotencyId: 'two', requestText: 'shared', grantId: f.grantId, helper: f.helper });
    if (b.duplicate)
        throw new Error('duplicate');
    await b.read('file.txt');
    await b.complete();
}
if (mode === 'near-limit') {
    const t = await workspace.createWorkspaceThread(f.root, f.thread.workspaceId);
    const b = await workspace.beginWorkspaceTurn({ root: f.root, threadId: t.id, expectedRevision: 0, idempotencyId: 'blocked', requestText: 'pressure', grantId: f.grantId, helper: f.helper });
    if (b.duplicate)
        throw new Error('duplicate');
    await assert.rejects(b.create('pressure.txt', 'x'), /capacity/);
    await b.complete();
}
if (mode === 'runtime-unconfirmed') {
    const c = await coding.readCodingWorkspaceStore(f.root), owner = await sessions.openCodingAgentSessions(f.root), bytes = await fs.readFile(path.join(f.root, 'coding/store.json'));
    owner.markWorkUnconfirmed(c.threads[0].turns[0].sessionId!);
    supervisor.stop();
    await supervisor.waitForCurrentTransition();
    await assert.rejects(expiry.previewThreadExpiry(f.thread.id, 'test-secret'));
    assert.deepEqual(await fs.readFile(path.join(f.root, 'coding/store.json')), bytes);
    console.log('expiry Runtime unconfirmed refusal through lifecycle/control boundary');
    process.exit(0);
}
supervisor.stop();
await supervisor.waitForCurrentTransition();
assert.equal(supervisor.status().lifecycle, 'off');
const pe = await fs.readFile(path.join(f.root, 'permissions/store.json'));
const codeBefore = await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8');
const runtimeBefore = await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8');
const projectBefore = await fs.stat(path.join(f.folder, 'file.txt'));
const original = await coding.readCodingWorkspaceStore(f.root) as Awaited<ReturnType<typeof coding.readCodingWorkspaceStore>> & import('./codingWorkspaceForms.js').WorkspaceRecoveryFields;
const runtime = await sessions.validateAgentSessions(f.root);
const other = original.threads.find(t => t.id === survivor);
console.log(JSON.stringify({ kind: 'RUN27_PROCESS', producer: original.recoverySlots![0].producer, observer: original.recoverySlots![0].observer, helpers: original.writes.filter(w => w.helper).map(w => w.helper) }));
if (mode === 'changed')
    await fs.writeFile(sibling, 'Owner changed this object');
if (mode === 'ineligible') {
    const file = path.join(f.root, 'coding/store.json'), saved = await fs.readFile(file, 'utf8');
    for (const mutation of ['running', 'reservation', 'unsettled', 'conflict', 'unknown', 'reserved']) {
        const c = JSON.parse(saved);
        if (mutation === 'running')
            c.threads[0].turns[0].state = 'running';
        if (mutation === 'reservation')
            c.reservations[0].state = 'active';
        if (mutation === 'unsettled')
            c.writes[0].helper.settled = false;
        if (mutation === 'conflict' || mutation === 'unknown') {
            c.writes[0].state = mutation;
            c.writes[0].observed.state = mutation;
        }
        if (mutation === 'reserved')
            c.artifacts[0].allocation.state = 'reserved';
        await fs.writeFile(file, JSON.stringify(c));
        await assert.rejects(expiry.previewThreadExpiry(f.thread.id, 'test-secret'));
        assert.equal((JSON.parse(await fs.readFile(file, 'utf8'))).schemaVersion, 3);
        await fs.writeFile(file, saved);
    }
    await fs.writeFile(path.join(f.root, 'coding/store.json.tmp-00000000-0000-4000-8000-000000000001'), 'retained');
    await assert.rejects(expiry.previewThreadExpiry(f.thread.id, 'test-secret'), /TEMP/);
    console.log('expiry temp refusal');
    process.exit(0);
}
if (mode === 'f3-linked') {
    const forms = await import('./codingWorkspaceForms.js'), recovery = await import('./codingWorkspaceRecovery.js');
    const turn = original.threads[0].turns[1], slot = original.recoverySlots!.find(s => s.turnId === turn.id)!, session = runtime!.sessions.find(s => s.id === turn.sessionId)!;
    for (const action of ['keep_workspace_isolated', 'continue_from_verified_current_files'] as const) {
        const facts = [JSON.stringify(['group', slot.producer.pgid, 'empty']), JSON.stringify(['producer', 0, 'absent', slot.producer.pid, slot.producer.sec, slot.producer.usec])];
        if (action === 'continue_from_verified_current_files')
            facts.push(JSON.stringify(['root', 0, original.workspaces[0].root.dev, original.workspaces[0].root.ino]), JSON.stringify(['completion', 1, 'completed_bookkeeping_confirmed']));
        const d = { turnId: turn.id, idempotencyId: 'synthetic-closed-F3-' + action, action, principal: 'local-owner' as const, at: Date.now(), reason: action === 'keep_workspace_isolated' ? 'Owner kept workspace isolated' as const : 'Owner confirmed verified current files' as const, publisher: slot.producer, sources: forms.recoverySourceObjects(original, turn.id, workspaceHash(JSON.stringify(session))), facts, evidenceSha: workspaceHash(JSON.stringify(facts)), retainedBytes: 0 };
        const seeded = { ...original, resolutions: [d] };
        coding.parseCodingStore(seeded);
        await fs.writeFile(path.join(f.root, 'coding/store.json'), JSON.stringify(seeded, null, 2) + '\n');
        recovery.noteWorkspaceRecoveryDurable(d);
        await recovery.validateWorkspaceRecoveryBindings(f.root, seeded, true);
        const bytes = await fs.readFile(path.join(f.root, 'coding/store.json'));
        await assert.rejects(expiry.previewThreadExpiry(f.thread.id, 'test-secret'));
        assert.deepEqual(await fs.readFile(path.join(f.root, 'coding/store.json')), bytes);
    }
    console.log('expiry refuses valid source-bound isolation and completed-bookkeeping F3 forms (seeded incident facts)');
    process.exit(0);
}
if (mode === 'empty') {
    const t = await workspace.createWorkspaceThread(f.root, f.thread.workspaceId);
    const r = await expiry.previewThreadExpiry(t.id, 'test-secret');
    await expiry.confirmThreadExpiry({ ticket: r.ticket, operationId: crypto.randomUUID(), consent: true }, 'test-secret');
    assert.deepEqual((await sessions.validateAgentSessions(f.root))?.sessions, runtime?.sessions);
    console.log('expiry empty Runtime no-op validated');
    process.exit(0);
}
async function control(action:string,body:unknown){
 const req=Readable.from([Buffer.from(JSON.stringify(body))]) as IncomingMessage;req.method='POST';req.headers={'x-zeroos-session':'test-secret'};let status=0,response:any;const {dispatchRoutes}=await import('./routes/dispatch.js'),{handle}=await import('./routes/coding.js');
 await dispatchRoutes({req,res:{} as ServerResponse,url:new URL('/api/coding/history/expiry/'+action,'http://127.0.0.1'),sessionSecret:'test-secret',sendJson:(_res,code,value)=>{status=code;response=value;},readJson:async()=>({}),streamUpload:async()=>0},[handle]);assert.equal(status,200,JSON.stringify(response));return response.data;
}
const preview=mode==='route'?await control('preview',{threadId:f.thread.id}):await expiry.previewThreadExpiry(f.thread.id,'test-secret');
assert.deepEqual(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8'),codeBefore);assert.deepEqual(await fs.readFile(path.join(f.root,'agent-sessions/store.json'),'utf8'),runtimeBefore);assert.deepEqual(await fs.readFile(path.join(f.root,'permissions/store.json')),pe);
if(mode==='native-deny'){
 let prompts=0;
 await assert.rejects(expiry.confirmThreadExpiry({ticket:preview.ticket,operationId:crypto.randomUUID(),consent:true},'test-secret',async()=>{prompts++;throw Error('native denied');}),/native denied/);
 assert.equal(prompts,1);assert.deepEqual(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8'),codeBefore);assert.deepEqual(await fs.readFile(path.join(f.root,'agent-sessions/store.json'),'utf8'),runtimeBefore);
 console.log('native expiry denial preserved both owners');process.exit(0);
}
if (mode === 'stale') {
    await workspace.createWorkspaceThread(f.root, f.thread.workspaceId);
    await assert.rejects(expiry.confirmThreadExpiry({ ticket: preview.ticket, operationId: crypto.randomUUID(), consent: true }, 'test-secret'), /STALE/);
    assert.equal((await coding.readCodingWorkspaceStore(f.root)).schemaVersion, 3);
    console.log('expiry stale refusal');
    process.exit(0);
}
const operationId = crypto.randomUUID();
if (['intent-temp', 'runtime-temp', 'final-temp', 'runtime-third'].includes(mode)) {
    const open = fs.open.bind(fs), unlink = fs.unlink.bind(fs);
    // A caught sync error alone is cleaned up by durableWrite. Exercise
    // interrupted cleanup too, but only for this write's exact temporary file.
    let failedTemp: string | undefined, cleanupInterrupted = false;
    const cleanup = mode === 'runtime-third' ? undefined : mock.method(fs, 'unlink', async (file: Parameters<typeof fs.unlink>[0]) => {
        if (failedTemp && String(file) === failedTemp) {
            cleanupInterrupted = true;
            throw new Error('synthetic interrupted temp cleanup');
        }
        return unlink(file);
    });
    const fault = mode === 'runtime-third' ? mock.method(fs, 'unlink', async (file: Parameters<typeof fs.unlink>[0]) => { if (String(file).startsWith(path.join(f.root, 'coding/tasks/workspace-artifacts/')))
        throw new Error('synthetic post-R interruption'); return unlink(file); }) : mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
        const h = await open(...args), file = String(args[0]);
        const codeFile = path.join(f.root, 'coding/store.json');
        const intent = JSON.parse(await fs.readFile(codeFile, 'utf8')).threadExpiry;
        if (!failedTemp && args[1] === 'wx' && (mode === 'runtime-temp' && file.startsWith(path.join(f.root, 'agent-sessions/store.json.tmp-')) || mode === 'intent-temp' && file.startsWith(codeFile + '.tmp-') && !intent || mode === 'final-temp' && file.startsWith(codeFile + '.tmp-') && intent)) {
            failedTemp = file;
            mock.method(h, 'sync', async () => { throw new Error('synthetic store temp sync interruption'); });
        }
        return h;
    });
    await assert.rejects(expiry.confirmThreadExpiry({ ticket: preview.ticket, operationId, consent: true }, 'test-secret'));
    fault.mock.restore();
    cleanup?.mock.restore();
    const c = await coding.readCodingWorkspaceStore(f.root);
    assert.deepEqual(c.threads, original.threads);
    assert.deepEqual(c.artifacts, original.artifacts);
    if (mode === 'runtime-third') {
        const file = path.join(f.root, 'agent-sessions/store.json'), r = JSON.parse(await fs.readFile(file, 'utf8'));
        r.description = 'synthetic third validated generation';
        await fs.writeFile(file, JSON.stringify(r) + '\n');
    }
    else {
        assert.ok(failedTemp);
        assert.ok(cleanupInterrupted);
        assert.ok((await fs.stat(failedTemp)).size > 0);
        const dir = mode === 'runtime-temp' ? 'agent-sessions' : 'coding';
        assert.ok((await fs.readdir(path.join(f.root, dir))).some(n => n.startsWith('store.json.tmp-')));
    }
    console.log(JSON.stringify({ kind: 'RUN27_REFUSED_FRONTIER', mode, root: f.root, home, threadId: f.thread.id, operationId, chargedArtifacts: c.artifacts.length }));
    process.exit(0);
}
if (['pending', 'after-runtime', 'partial', 'before-final'].includes(mode)) {
    const open = fs.open.bind(fs), unlink = fs.unlink.bind(fs);
    let removed = 0;
    const fault = mode === 'pending' || mode === 'before-final' ? mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => { const file = String(args[0]); if (mode === 'pending' && file.startsWith(path.join(f.root, 'agent-sessions/store.json.tmp-')) || mode === 'before-final' && file.startsWith(path.join(f.root, 'coding/store.json.tmp-')) && JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8')).threadExpiry)
        throw new Error('synthetic pre-open interruption'); return open(...args); }) : mock.method(fs, 'unlink', async (file: Parameters<typeof fs.unlink>[0]) => { if (String(file).startsWith(path.join(f.root, 'coding/tasks/workspace-artifacts/')) && removed++ === (mode === 'partial' ? 1 : 0))
        throw new Error('synthetic payload interruption'); return unlink(file); });
    await assert.rejects(expiry.confirmThreadExpiry({ ticket: preview.ticket, operationId, consent: true }, 'test-secret'));
    fault.mock.restore();
    assert.ok((await coding.readCodingWorkspaceStore(f.root)).threadExpiry);
    if(trialMode==='v6-pending')assert.equal(JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8')).schemaVersion,6);
    const heldCode = await fs.readFile(path.join(f.root, 'coding/store.json')), heldRuntime = await fs.readFile(path.join(f.root, 'agent-sessions/store.json'));
    await assert.rejects(workspace.beginWorkspaceTurn({ root: f.root, threadId: f.thread.id, expectedRevision: 2, idempotencyId: 'one', requestText: 'ordinary', grantId: f.grantId, helper: f.helper }));
    await assert.rejects(workspace.createWorkspaceThread(f.root, f.thread.workspaceId), /EXPIRY_PENDING/);
    assert.deepEqual(await fs.readFile(path.join(f.root, 'coding/store.json')), heldCode);
    assert.deepEqual(await fs.readFile(path.join(f.root, 'agent-sessions/store.json')), heldRuntime);
    await assert.rejects(workspace.assertWorkspaceQuiescent(f.root), /EXPIRY_PENDING/);
    await assert.rejects((await import('./backupCapture.js')).captureDataRoot(f.root, { temporaryRoot: home }), /EXPIRY_PENDING/);
    await assert.rejects(integrity.markCleanShutdown(), /EXPIRY_PENDING/);
    await assert.rejects((await import('./backup.js')).backup.start(), /admission is closed/);
    const relocation = await import('./relocationValidation.js');
    await assert.rejects(relocation.validateDestination(f.root, await relocation.inventory(f.root)), /EXPIRY_PENDING/);
    const temporary = await fs.mkdtemp(path.join(home, 'pending-restore-')), copy = path.join(temporary, 'ZeroOS');
    await fs.cp(f.root, copy, { recursive: true });
    const qualified = await (await import('./restoreQualification.js')).qualifyRestoredRoot({ root: copy, temporaryPath: temporary, backupName: 'run27-synthetic', recoveryPoint: { backupSchemaVersion: '2', createdAt: '2026-10-05T00:00:00Z', includedRuntime: false, runtimeExcludedByDefault: true, modelsExcluded: true, lifecycleMarkerExcluded: true } });
    assert.equal(qualified.services.find(s => s.service === 'Coding')!.status, 'FAIL');
    assert.match(qualified.services.find(s => s.service === 'Coding')!.message, /EXPIRY_PENDING/);
    const pending = await coding.readCodingWorkspaceStore(f.root);
    assert.deepEqual(pending.threads, original.threads);
    assert.deepEqual(pending.writes, original.writes);
    assert.deepEqual(pending.artifacts, original.artifacts);
    console.log(JSON.stringify({ kind: 'RUN27_PENDING', root: f.root, home, operationId, mode, chargedArtifacts: pending.artifacts.length, accounting: { M: Buffer.byteLength(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8')), A: pending.artifacts.reduce((n, a) => n + a.bytes, 0), writes: pending.writes.length, H: (await import('./codingWorkspaceForms.js')).workspaceRecoveryHeadroom(pending), runtimeBytes: Buffer.byteLength(await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8')) }, lifecycle: { cleanSeal: 'refused', backupWrapper: 'refused', capture: 'refused', restoreCoding: 'FAIL', relocation: 'refused' } }));
    process.exit(0);
}
const result=mode==='route'?await control('confirm',{ticket:preview.ticket,operationId,consent:true}):await expiry.confirmThreadExpiry({ticket:preview.ticket,operationId,consent:true},'test-secret');
assert.equal(result.status, 'expired');
const final = await coding.readCodingWorkspaceStore(f.root);
const codeFinal = await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8'), runtimeFinal = await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8');
assert.equal(final.schemaVersion, 4);
assert.equal(final.threadExpiry, null);
assert.ok(!final.threads.some(t => t.id === f.thread.id));
assert.ok(!final.writes.some(w => w.turnId === run.turn.id));
assert.deepEqual(final.workspaces, original.workspaces);
assert.deepEqual(final.projects, original.projects);
assert.deepEqual(final.tasks, original.tasks);
assert.deepEqual(final.resolutions, original.resolutions);
const retiredTurns = new Set(original.threads.find(t => t.id === f.thread.id)!.turns.map(t => t.id));
assert.deepEqual(final.writes, original.writes.filter(w => !retiredTurns.has(w.turnId)));
assert.deepEqual(final.reservations, original.reservations.filter(r => !retiredTurns.has(r.turnId)));
assert.deepEqual(final.recoverySlots, original.recoverySlots!.filter(r => !retiredTurns.has(r.turnId)));
assert.deepEqual(await fs.readFile(path.join(f.root, 'permissions/store.json')), pe);
assert.equal(await fs.readFile(path.join(f.folder, 'file.txt'), 'utf8'), 'after');
const projectFinal = await fs.stat(path.join(f.folder, 'file.txt'));
assert.equal(projectFinal.dev, projectBefore.dev);
assert.equal(projectFinal.ino, projectBefore.ino);
assert.equal(await fs.readFile(path.join(f.folder, 'made/file.txt'), 'utf8'), 'created');
assert.ok((await fs.stat(path.join(f.folder, 'made'))).isDirectory());
if (survivor) {
    assert.deepEqual(final.threads.find(t => t.id === survivor), other);
    const a = final.artifacts.find(a => a.sha256 === workspaceHash('after'));
    assert.ok(a);
    assert.deepEqual(a, original.artifacts.find(x => x.sha256 === a.sha256));
    assert.equal(await fs.readFile(path.join(f.root, a.relative), 'utf8'), 'after');
    await workspace.assertWorkspaceCompletionEvidence(f.root, final, survivor, final.threads.find(t => t.id === survivor)!.turns[0]);
}
const removed = (runtime?.sessions ?? []).filter(s => 'kind' in s.origin && s.origin.kind === 'coding-workspace-turn' && s.origin.threadId === f.thread.id).map(s => s.id);
assert.deepEqual((await sessions.validateAgentSessions(f.root))?.sessions, runtime?.sessions.filter(s => !removed.includes(s.id)));
if (mode === 'changed')
    assert.equal(await fs.readFile(sibling, 'utf8'), 'Owner changed this object');
if (mode === 'ordinary')
    await assert.rejects(fs.stat(sibling), { code: 'ENOENT' });
assert.equal((await expiry.retryThreadExpiry({ threadId: f.thread.id, operationId, consent: true }, 'test-secret')).status, 'unavailable');
await workspace.validateWorkspaceArtifacts(f.root);
await workspace.assertWorkspaceQuiescent(f.root);
// Completed OFF work still belongs to this process. A different process or
// incomplete expiry must pause instead (retry worker and lifecycleIntegrity).
const prior = await integrity.inspectPreviousSession();
assert.equal(prior.kind, 'dirty');
assert.equal(integrity.ownsCurrentMarker(prior), true);
supervisor.start();
await supervisor.waitForCurrentTransition();
assert.equal(supervisor.status().lifecycle, 'ready', 'completed expiry can resume only its own session');
if(process.env.ZEROOS_EXPIRY_PE4_VARIANT==='3'){
 // Legacy PE3 does not activate C4 workspace execution; the v4 wrapper must not either.
 await assert.rejects(workspace.beginWorkspaceTurn({ root:f.root,threadId:f.thread.id,expectedRevision:0,idempotencyId:'one',requestText:'ordinary',grantId:f.grantId,helper:f.helper }),/not_activated/);
 await assert.rejects(workspace.createWorkspaceThread(f.root,f.thread.workspaceId),/not_activated/);
 supervisor.stop();await supervisor.waitForCurrentTransition();console.log(JSON.stringify({kind:'PE4_EXPIRY_LEGACY_ACTIVATION_PRESERVED',variant:3,root:f.root,expiry:result}));process.exit(0);
}
await assert.rejects(workspace.beginWorkspaceTurn({ root: f.root, threadId: f.thread.id, expectedRevision: 0, idempotencyId: 'one', requestText: 'ordinary', grantId: f.grantId, helper: f.helper }), /missing/);
const freshThread = await workspace.createWorkspaceThread(f.root, f.thread.workspaceId);
assert.notEqual(freshThread.id, f.thread.id);
if (mode === 'near-limit') {
    const t = freshThread;
    const b = await workspace.beginWorkspaceTurn({ root: f.root, threadId: t.id, expectedRevision: 0, idempotencyId: 'fresh', requestText: 'new', grantId: f.grantId, helper: f.helper });
    if (b.duplicate)
        throw new Error('duplicate');
    await b.create('fresh.txt', 'fresh');
    await b.complete();
}
supervisor.stop();
await supervisor.waitForCurrentTransition();
if(mode==='ordinary'){
 const captured=await (await import('./backupCapture.js')).captureDataRoot(f.root,{temporaryRoot:home});const capturedCode=await coding.readCodingWorkspaceStore(captured.dataRoot);assert.equal(capturedCode.schemaVersion,4);assert.equal(capturedCode.threadExpiry,null);assert.ok(!capturedCode.threads.some(t=>t.id===f.thread.id));await workspace.validateWorkspaceArtifacts(captured.dataRoot);console.log(JSON.stringify({kind:'RUN27_FINAL_CAPTURE',captured:captured.dataRoot,containsRetiredThread:false}));
}
console.log(JSON.stringify({ kind: 'RUN27_EXPIRY', mode, root: f.root, ownerPid: process.pid, before: { M: Buffer.byteLength(codeBefore), runtimeBytes: Buffer.byteLength(runtimeBefore), H: (await import('./codingWorkspaceForms.js')).workspaceRecoveryHeadroom(original), historicalBytes: original.writes.filter(w => w.state !== 'no_change').reduce((n, w) => n + original.artifacts.find(a => a.sha256 === w.newSha256)!.bytes + ('sha256' in w.expected ? w.expected.size : 0), 0), A: original.artifacts.reduce((n, a) => n + a.bytes, 0), writes: original.writes.length }, final: { M: Buffer.byteLength(codeFinal), runtimeBytes: Buffer.byteLength(runtimeFinal), H: (await import('./codingWorkspaceForms.js')).workspaceRecoveryHeadroom(final), A: final.artifacts.reduce((n, a) => n + a.bytes, 0), writes: final.writes.length }, result }));
