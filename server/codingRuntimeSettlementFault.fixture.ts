import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { coding, controls, fixture, barrier, sessions, fs, path } from './codingRuntime.fixture.js';
/** Required terminal reads must fail sealing just like required terminal writes. */
export async function settlementReadFault(t: TestContext, fault: 'read' | 'parse') {
 const f = await fixture(), entered = barrier(), resume = barrier();
 controls.providerHold = async () => { entered.release(); await resume.promise; };
 const task = await coding.submitCodingRuntimeTask({ projectId: f.project.id, prompt: 'Fence then fail synthetic terminal read' }); await entered.promise;
 const owner = await sessions.openCodingAgentSessions(f.root), state = (await sessions.validateAgentSessions(f.root))!.sessions[0];
 const fenced = barrier(); owner.executionSignal(state.id).addEventListener('abort', fenced.release, { once: true });
 const cancelling = coding.cancelTask(task.id); await fenced.promise;
 const read = fs.readFile.bind(fs); let injected = false;
 t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
  // The pre-existing expiry guard also reads Coding during Runtime cancellation.
  // Inject at the named Coding terminal owner, not at the earlier Runtime guard.
  if (!injected && String(args[0]) === path.join(f.root, 'coding/store.json')
    && new Error().stack?.includes('settleCodingRuntimeTask')) {
   injected = true;
   if (fault === 'read') throw Object.assign(new Error('synthetic terminal read EIO'), { code: 'EIO' });
   return '{synthetic malformed canonical store' as Awaited<ReturnType<typeof fs.readFile>>;
  }
  return read(...args);
 });
 resume.release(); await cancelling;
 assert.equal(injected, true); assert.equal(controls.patchEffects, 0);
 await assert.rejects(coding.prepareForShutdown(), /finalization/);
 assert.equal((await coding.codingRuntimeCutoverReadiness()).ready, false);
 const final = (await sessions.validateAgentSessions(f.root))!.sessions[0]; assert.equal(final.lifecycle, 'cancelled'); assert.equal(final.terminalResult, null);
 // Fault injection never writes corruption or fabricates terminal Coding success.
 const retained = JSON.parse(await read(path.join(f.root, 'coding/store.json'), 'utf8')).tasks[0]; assert.notEqual(retained.status, 'review_ready');
}
