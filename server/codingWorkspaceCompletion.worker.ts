import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as forms from './codingWorkspaceForms.js';
import * as transport from './codingWorkspaceWrite.js';
const mode = process.argv[2], exec = promisify(execFile);
const limits: Record<keyof typeof forms.WORKSPACE_LIMITS, number> = { ...forms.WORKSPACE_LIMITS };
mock.module(new URL('./codingWorkspaceForms.ts', import.meta.url).href, { namedExports: { ...forms, WORKSPACE_LIMITS: limits } });
const native: Array<{ pid: number; messages: transport.NativeMessage[]; exit: { code: number | null; signal: string | null }; failure: string | null }> = [];
mock.module(new URL('./codingWorkspaceWrite.ts', import.meta.url).href, { namedExports: { ...transport, runWorkspaceHelper: async (...args: Parameters<typeof transport.runWorkspaceHelper>) => {
 const result = await transport.runWorkspaceHelper(...args); native.push({ pid: result.pid, messages: result.messages, exit: result.exit, failure: result.failure ? String(result.failure) : null }); return result;
} } });
const { fixture, workspace, supervisor, coding, sessions, integrity, ordinary, fs, path, home } = await import('./codingWorkspaceLifecycle.fixture.js');
const { beginDataRootTransition } = await import('./dataRoot.js');
const f = await fixture(), normal = ['read-success', 'write-success'].includes(mode);
const cost = (s: Awaited<ReturnType<typeof coding.readCodingWorkspaceStore>>) => Buffer.byteLength(`${JSON.stringify(s, null, 2)}\n`) + s.artifacts.reduce((n, a) => n + a.bytes, 0);
let bound: { metadataAndContent: number; cap: number } | null = null, injected = false;
async function lower() { const s = await coding.readCodingWorkspaceStore(f.root), metadataAndContent = cost(s); limits.canonicalBytes = metadataAndContent + 2; bound = { metadataAndContent, cap: limits.canonicalBytes }; }
const rename = fs.rename.bind(fs);
const interception = mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
 if (mode === 'started-capacity' && !injected && String(args[1]) === path.join(f.root, 'coding/store.json')) {
  const next = JSON.parse(await fs.readFile(args[0], 'utf8'));
  if (next.writes?.length && next.artifacts.every((a: { allocation: { state: string } }) => a.allocation.state === 'present')) { await rename(...args); injected = true; await lower(); return; }
 }
 if (mode === 'runtime-completion-io' && String(args[1]) === path.join(f.root, 'agent-sessions/store.json')) {
  const next = JSON.parse(await fs.readFile(args[0], 'utf8'));
  if (next.sessions[0]?.lifecycle === 'completed') { injected = true; throw new Error('Synthetic required Runtime completion publication failure'); }
 }
 return rename(...args);
});
const input = { root: f.root, threadId: f.thread.id, expectedRevision: 0, idempotencyId: mode, requestText: mode, grantId: f.grantId, helper: f.helper };
const run = await workspace.beginWorkspaceTurn({ ...input, observe: async message => {
 if (mode === 'prepared-capacity' && message.type === 'started' || mode === 'outcome-capacity' && message.type === 'outcome') { injected = true; await lower(); }
} });
if (run.duplicate) throw new Error('duplicate');
const owner = await sessions.openCodingAgentSessions(f.root);
const captureResult = async (action: () => Promise<unknown>) => { try { return { value: await action() }; } catch (error) { return { error: String(error) }; } };
let operation: unknown;
if (mode === 'open-call') {
 const id = `ac_${crypto.randomUUID()}`; await owner.requestWorkspaceCall(run.turn.sessionId!, id, 'create', forms.workspaceHash('open')); await owner.attemptWorkspaceCall(run.turn.sessionId!, id);
} else if (mode === 'read-success') { await fs.writeFile(path.join(f.folder, 'target.txt'), 'human'); operation = await captureResult(() => run.read('target.txt')); }
else {
 operation = await captureResult(() => run.create('target.txt', 'native payload'));
 if (mode === 'unsettled-write') await coding.mutateCodingWorkspaceStore(f.root, s => { const w = s.writes[0]; w.state = 'intended'; w.prepared = null; w.observed = null; w.helper!.settled = false; });
 if (mode === 'reserved-artifact') await coding.mutateCodingWorkspaceStore(f.root, s => { s.artifacts[0].allocation!.state = 'reserved'; });
}
const before = await coding.readCodingWorkspaceStore(f.root), runtimeBefore = await sessions.validateAgentSessions(f.root);
const first = await captureResult(() => run.complete()), afterFirst = await coding.readCodingWorkspaceStore(f.root);
const second = await captureResult(() => run.complete()), afterSecond = await coding.readCodingWorkspaceStore(f.root);
const duplicate = await captureResult(() => workspace.beginWorkspaceTurn(input));
const writerProbe = await captureResult(() => coding.mutateCodingWorkspaceStore(f.root, () => {}));
const quiescence = await captureResult(() => workspace.assertWorkspaceQuiescent(f.root));
const capture = normal ? null : await captureResult(() => (async () => { const c = await (await import('./backupCapture.js')).captureDataRoot(f.root, { temporaryRoot: home }); return c.dataRoot; })());
interception.mock.restore();
// New process reads original canonical bytes; only Supervisor eligibility/homedir are synthetic.
const reopenCode = `import {mock} from 'node:test';import os from 'node:os';mock.module('node:os',{namedExports:{...os,homedir:()=>${JSON.stringify(home)}},defaultExport:{...os,homedir:()=>${JSON.stringify(home)}}});mock.module(${JSON.stringify(new URL('./supervisor.ts', import.meta.url).href)},{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})}});const w=await import(${JSON.stringify(new URL('./codingWorkspace.ts', import.meta.url).href)});const s=await import(${JSON.stringify(new URL('./agentSessions.ts', import.meta.url).href)});let duplicate;try{duplicate=await w.beginWorkspaceTurn(${JSON.stringify(input)});}catch(e){duplicate={error:String(e)};}const recovered=await s.recoverAgentSessions(${JSON.stringify(f.root)});process.stdout.write(JSON.stringify({duplicate,recovered}));`;
const reopen = JSON.parse((await exec(process.execPath, ['--experimental-test-module-mocks', '--import', process.execArgv[process.execArgv.indexOf('--import') + 1], '--input-type=module', '-e', reopenCode], { env: { ...process.env, HOME: home } })).stdout);
const bytes = await fs.readFile(path.join(f.root, 'coding/store.json'));
await sessions.recoverAgentSessions(f.root); assert.deepEqual(await fs.readFile(path.join(f.root, 'coding/store.json')), bytes);
const rootBlockedBeforeStop = beginDataRootTransition(); if (rootBlockedBeforeStop) rootBlockedBeforeStop();
const stop = normal ? null : await captureResult(() => run.stop());
supervisor.stop(); await supervisor.waitForCurrentTransition();
const marker = JSON.parse(await fs.readFile(integrity.sessionMarkerPath(), 'utf8'));
const finalStore = await coding.readCodingWorkspaceStore(f.root), runtimeAfter = await sessions.validateAgentSessions(f.root);
const physical = { target: await fs.readFile(path.join(f.folder, 'target.txt'), 'utf8').catch(() => null), handoff: before.writes[0] ? await fs.readFile(before.writes[0].handoff, 'utf8').catch(() => null) : null };
const audit = { mode, home, root: f.root, folder: f.folder, bound, injected, operation, before, runtimeBefore, first, afterFirst, second, afterSecond, duplicate, writerProbe, quiescence, capture, reopen, stop, finalStore, runtimeAfter, native, physical, status: supervisor.status(), marker, ordinaryWork: ordinary.ordinaryOperations.hasWork(), rootLeaseReleasedBeforeStop: !!rootBlockedBeforeStop, mocks: ['unrelated lifecycle dependencies in existing fixture', 'test-only mutable capacity after real durable/native events', 'Runtime completion rename IO failure', 'fresh-process Supervisor READY for read-only duplicate lookup'], cleanup: 'Retain all synthetic unresolved artifacts; no replay/repair or broad cleanup.' };
const file = path.join(home, 'completion-audit.json'); await fs.writeFile(file, JSON.stringify(audit, null, 2)); console.log(`R14_COMPLETION ${file} ${forms.workspaceHash(await fs.readFile(file))}`);
if (normal) {
 assert.ok('value' in first); assert.equal(finalStore.threads[0].turns[0].state, 'completed'); assert.equal(finalStore.reservations[0].state, 'released'); assert.equal(runtimeAfter!.sessions[0].lifecycle, 'completed');
 assert.equal(ordinary.ordinaryOperations.hasWork(), false); assert.ok(rootBlockedBeforeStop); assert.equal(marker.state, 'clean'); assert.equal(supervisor.status().lifecycle, 'off');
 assert.equal(reopen.duplicate.turn.state, 'completed'); assert.equal(reopen.recovered[0].runnable, false);
} else {
 assert.ok('error' in first); assert.ok('error' in second);
 if (mode !== 'runtime-completion-io') { assert.notEqual(afterFirst.threads[0].turns[0].state, 'completed'); assert.notEqual(afterSecond.threads[0].turns[0].state, 'completed'); }
 const state = (duplicate as { value?: { turn?: { state?: string } } }).value?.turn?.state; assert.notEqual(state, 'completed'); assert.notEqual(reopen.duplicate.turn?.state, 'completed');
 assert.ok('error' in quiescence); assert.ok(capture && 'error' in capture); if (mode !== 'open-call') { assert.ok(stop && 'error' in stop); assert.notEqual(finalStore.reservations[0].state, 'released'); }
 assert.equal(rootBlockedBeforeStop, null); if (mode === 'open-call') { assert.equal(finalStore.reservations[0].state, 'released'); assert.equal(supervisor.status().lifecycle, 'off'); assert.equal(marker.state, 'clean'); assert.equal(runtimeAfter!.sessions[0].calls[0].outcome, 'unknown'); } else { assert.equal(ordinary.ordinaryOperations.hasWork(), true); assert.equal(supervisor.status().lifecycle, 'recovery'); assert.equal(marker.state, 'running'); }
 assert.ok(!runtimeAfter!.sessions[0].events.some(e => e.kind === 'SESSION_COMPLETED'));
 if (mode.endsWith('-capacity')) {
  assert.ok(injected); assert.ok('error' in (operation as { error?: string })); assert.ok('error' in writerProbe); assert.match(writerProbe.error!, /publication remains/);
  assert.equal(native.length, 1); assert.deepEqual(native[0].exit, { code: 0, signal: null }); assert.equal(before.artifacts[0].bytes, 14); assert.equal(before.artifacts[0].allocation?.state, 'present'); assert.equal(before.writes[0].notStarted, undefined);
  if (mode === 'outcome-capacity') { assert.equal(physical.target, 'native payload'); assert.equal(physical.handoff, null); assert.equal(before.writes[0].state, 'authorized'); assert.equal(native[0].messages.at(-1)?.state, 'applied'); }
  else { assert.equal(physical.target, null); assert.equal(physical.handoff, 'native payload'); assert.equal(before.writes[0].state, 'intended'); }
 } else if (mode === 'runtime-completion-io') assert.ok(injected);
}
