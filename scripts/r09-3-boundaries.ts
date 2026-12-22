// HISTORICAL / RETIRED as current qualification (2026-10-24).
// See docs/reports/engineering/2026-10-24-p2-boundary-script-disposition.md.
import { assert, boot, supervisor, request, chat, fs, root, path, barrier, holds, conversations, turn, shutdownForSignal } from './r09-3-fixture.js';
const { ordinaryOperations } = await import('../server/ordinaryOperations.js');
const { inspectPreviousSession } = await import('../server/stateIntegrity.js');
import type { RouteHandler } from '../server/routes/types.js';
let count = 0;
const passed = (name: string) => { console.log(`PASS ${++count}: ${name}`); };
const save = (id: string, revision: number) => request('/conversations/save', { access: 'user', expectedRevision: revision, currentId: id, conversations: [chat(id)] });
async function stop() { await request('/lifecycle/stop'); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off'); }
async function closed() { const result = await save('forbidden', 0); assert.equal(result.status, 409); assert.equal(result.body.code, 'ZEROOS-ORDINARY-ADMISSION-CLOSED'); }
try {
 await boot();
 // Delay the real atomic R04 commit, then its caller's awaited audit and cleanup.
 const commit = barrier(), committed = barrier(), audit = barrier(), audited = barrier(), cleanup = barrier(), cleaning = barrier();
 holds.rename = async (_from, to) => { if (to.endsWith('/conversations/user.json')) { committed.release(); await commit.promise; } };
 const wrapped: RouteHandler = async context => {
  try { await conversations(context); audited.release(); await audit.promise; return true; }
  finally { cleaning.release(); await cleanup.promise; }
 };
 const pending = request('/conversations/save', { access: 'user', expectedRevision: 0, currentId: 'owned', conversations: [chat('owned')] }, 'POST', [wrapped]);
 await committed.promise;
 await request('/lifecycle/stop'); await closed();
 assert.equal(supervisor.status().lifecycle, 'stopping');
 assert.equal((await inspectPreviousSession()).kind, 'dirty');
 commit.release(); await audited.promise; assert.equal(ordinaryOperations.hasWork(), true);
 audit.release(); await cleaning.promise; await turn(); assert.equal(supervisor.status().lifecycle, 'stopping');
 cleanup.release(); assert.equal((await pending).status, 200); holds.rename = undefined;
 await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off');
 assert.equal(ordinaryOperations.hasWork(), false); assert.equal((await inspectPreviousSession()).kind, 'clean');
 assert.match(await fs.readFile(path.join(root, 'conversations/user.json'), 'utf8'), /owned/);
 passed('real R04 commit, awaited audit and cleanup drain before seal; late save declined');

 await boot();
 assert.equal((await save('stale', 0)).status, 409);
 assert.equal((await request('/conversations/save', {})).status, 400);
 holds.rename = async (_from, to) => { if (to.endsWith('/conversations/user.json')) throw new Error('synthetic write failure'); };
 assert.equal((await save('failed', 1)).status, 400); holds.rename = undefined;
 assert.equal(ordinaryOperations.hasWork(), false);
 assert.equal((await save('next', 1)).status, 200);
 passed('R04 conflict, validation and write failure release ownership; later save succeeds');

 const getStarted = barrier(), getFinish = barrier();
 // Remove only our synthetic Knowledge fixture to exercise GET initialization.
 await fs.rm(path.join(root, 'knowledge'), { recursive: true, force: true });
 holds.rename = async (_from, to) => { if (to.includes('/knowledge/')) { getStarted.release(); await getFinish.promise; } };
 const get = request('/knowledge', {}, 'GET'); await getStarted.promise;
 supervisor.stop(); assert.equal((await request('/knowledge', {}, 'GET')).status, 409);
 assert.equal((await request('/lifecycle/status', {}, 'GET')).status, 200);
 getFinish.release(); assert.equal((await get).status, 200); holds.rename = undefined;
 await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off');
 passed('real write-performing Knowledge GET is admitted and drained; read-only status survives');

 await boot();
 const flushing = barrier(), flushed = barrier(), sealing = barrier(), sealed = barrier();
 holds.flush = async () => { flushing.release(); await flushed.promise; };
 holds.rename = async (from, to) => { if (to.endsWith('/last-session.json') && JSON.parse(await fs.readFile(from, 'utf8')).state === 'clean') { sealing.release(); await sealed.promise; } };
 supervisor.stop(); await flushing.promise; await closed(); flushed.release();
 await sealing.promise; await closed();
 assert.equal((await inspectPreviousSession()).kind, 'dirty');
 sealed.release(); await supervisor.waitForCurrentTransition(); holds.flush = undefined; holds.rename = undefined;
 assert.equal(supervisor.status().lifecycle, 'off'); passed('new writes rejected during final flush and immediately before clean marker promotion');

 await boot();
 const finalizing = barrier(), finalized = barrier();
 const failure: RouteHandler = async () => { try { throw new Error('synthetic handler failure'); } finally { finalizing.release(); await finalized.promise; } };
 const failing = request('/synthetic-finalization', {}, 'POST', [failure]);
 const rejection = assert.rejects(failing, /synthetic handler failure/);
 await finalizing.promise;
 // Replace only the 5-second drain deadline with a controllable callback.
 const originalTimeout = globalThis.setTimeout;
 let deadline!: () => void;
 globalThis.setTimeout = ((fn: () => void, ms: number, ...args: unknown[]) => {
  if (ms === 5000) { deadline = fn; return originalTimeout(() => {}, 60_000); }
  return originalTimeout(fn, ms, ...args);
 }) as typeof setTimeout;
 supervisor.stop(); deadline(); globalThis.setTimeout = originalTimeout;
 await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle, 'recovery'); assert.equal(ordinaryOperations.hasWork(), true);
 assert.equal((await inspectPreviousSession()).kind, 'dirty'); await closed();
 await request('/lifecycle/start'); await closed();
 // Recovery remains a usable control, but cannot overtake unfinished cleanup.
 const recoveryRequest = await request('/lifecycle/recover'); assert.equal(recoveryRequest.status, 202);
 await closed(); finalized.release(); await rejection;
 await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off');
 assert.equal(ordinaryOperations.hasWork(), false);
 passed('bounded expiry retains failed-handler cleanup ownership; late completion and recovery retry are truthful');

 await boot();
 const restarted = await request('/lifecycle/restart'); assert.equal(restarted.status, 202); assert.equal(supervisor.status().lifecycle, 'ready');
 const blocked = barrier(), release = barrier(); holds.flush = async () => { blocked.release(); await release.promise; };
 const signal = shutdownForSignal(); await blocked.promise;
 assert.equal((await request('/lifecycle/stop')).status, 202);
 assert.equal((await request('/lifecycle/restart')).status, 409);
 await request('/lifecycle/recover'); await closed(); release.release(); await signal; holds.flush = undefined;
 assert.equal(supervisor.status().lifecycle, 'off'); passed('real restart, signal, repeated stop and overlapping recovery controls do not self-deadlock or reopen');

 // OFF management: reserve before first await; serialize marker promotions.
 const marking = barrier(), mark = barrier(), firstEntered = barrier(), firstDone = barrier();
 let promotions = 0, handlers = 0;
 holds.rename = async (_from, to) => { if (to.endsWith('/last-session.json')) { promotions++; if (promotions === 1) { marking.release(); await mark.promise; } } };
 const offHandler: RouteHandler = async ({ res, sendJson }) => { handlers++; assert.equal((await inspectPreviousSession()).kind, 'dirty'); firstEntered.release(); await firstDone.promise; sendJson(res, 200, { ok: true }); return true; };
 const off1 = request('/synthetic-off-a', {}, 'POST', [offHandler]); await marking.promise;
 const off2 = request('/synthetic-off-b', {}, 'POST', [offHandler]); await turn();
 assert.equal(handlers, 0); assert.equal(promotions, 1); assert.equal((await inspectPreviousSession()).kind, 'clean');
 mark.release(); await firstEntered.promise;
 // A real OFF R04 save can complete while another operation remains outstanding.
 assert.equal((await save('off-save', 2)).status, 200);
 assert.equal((await inspectPreviousSession()).kind, 'dirty');
 assert.equal(ordinaryOperations.hasWork(), true);
 const resuming = barrier(), resume = barrier();
 holds.append = async (file, data) => { if (file.endsWith('/recovery.log') && data.includes('resuming normal startup')) { resuming.release(); await resume.promise; } };
 supervisor.start(); await closed(); assert.equal(supervisor.status().lifecycle, 'starting');
 firstDone.release(); await Promise.all([off1, off2]); holds.rename = undefined;
 await resuming.promise; await closed(); resume.release(); holds.append = undefined;
 await supervisor.waitForCurrentTransition();
 // Existing boot automatically validates a dirty marker and resumes startup.
 // It cannot reach that validation before the admitted OFF handlers complete.
 assert.equal(supervisor.status().lifecycle, 'ready');
 await stop();
 passed('OFF marker precedes handlers, concurrent OFF writes never reseal, start waits for admitted work');

 await boot();
 holds.validation = async () => { throw new Error('synthetic final validation failure'); };
 supervisor.stop(); await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle, 'recovery');
 assert.equal((await inspectPreviousSession()).kind, 'dirty'); await closed();
 holds.validation = undefined; supervisor.recover(); await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.status().lifecycle, 'off');
 passed('failed final validation never seals; recovery can retry without reopening admission early');

 // Failed marker preparation must prevent canonical work and release the lease.
 holds.rename = async (_from, to) => { if (to.endsWith('/last-session.json')) throw new Error('synthetic marker failure'); };
 let invoked = false;
 await assert.rejects(request('/synthetic-off-failure', {}, 'POST', [async () => { invoked = true; return true; }]), /synthetic marker failure/);
 assert.equal(invoked, false); assert.equal(ordinaryOperations.hasWork(), false); holds.rename = undefined;
 assert.equal((await save('after-marker-failure', 3)).status, 200);
 assert.equal((await inspectPreviousSession()).kind, 'dirty');
 passed('OFF marker failure declines mutation; later marker/write retry succeeds');
 const dataRoot = await import('../server/dataRoot.js');
 const source = path.join(root, 'move-source'), destination = path.join(root, 'move-destination');
 assert.equal((await dataRoot.create(source)).ok, true);
 const nested = barrier(), nestedFinish = barrier();
 const nestedRequest = request('/synthetic-nested', {}, 'POST', [async ({ res, sendJson }) => {
  const lease = dataRoot.acquireDataRootMutation(); assert.ok(lease);
  try { nested.release(); await nestedFinish.promise; sendJson(res, 200, {}); return true; } finally { lease(); }
 }]);
 await nested.promise;
 const conflict = await dataRoot.move(source, destination, { lifecycle: 'off', configuredRoot: source, configWriter: async () => {} });
 assert.equal(conflict.ok, false);
 if (!conflict.ok) assert.equal(conflict.error.code, 'MOVE_CONFLICT');
 nestedFinish.release(); await nestedRequest; assert.equal(ordinaryOperations.hasWork(), false);
 passed('nested service work retains existing root leases and blocks exclusive relocation');
 const guards = await import('../server/requestGuard.js');
 assert.equal(guards.validateLocalRequest({ host: '127.0.0.1:8787', origin: 'https://foreign.invalid' }, '127.0.0.1:8787').ok, false);
 assert.equal(guards.validateSessionCredential({}, 'synthetic').ok, false);
 assert.equal(guards.validateSessionCredential({ [guards.SESSION_HEADER_NAME]: 'foreign' }, 'synthetic').ok, false);
 assert.equal(guards.validateSessionCredential({ [guards.SESSION_HEADER_NAME]: 'synthetic' }, 'synthetic').ok, true);
 assert.equal(guards.requiresSession('/lifecycle/recover', 'POST'), true);
 passed('unchanged production Origin/session guards and protected recovery contract');
 console.log(`${count} R09.3 production-boundary regressions passed`);
} finally {
 holds.rename = undefined; holds.flush = undefined; holds.validation = undefined; holds.append = undefined;
 await fs.rm(root, { recursive: true, force: true });
}
