/** Audit F5: the Caller admission catch fails closed when the Coding store cannot be read. Routine-safe: pure decision
 *  with injected store reads; the finalization latch is observed through a mock, never set on the shared singleton. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {ordinaryOperations} from './ordinaryOperations.js';
import {settleCallerAdmissionFailure} from './codingCaller.js';

function harness(t:test.TestContext){const latch=t.mock.method(ordinaryOperations,'failFinalization',()=>undefined);let finished=0;return {latch,finish:()=>{finished++;},get finished(){return finished;}};}

test('F5: an unreadable store during the admission catch latches explicitly and keeps the leases',async t=>{
  const h=harness(t);
  assert.equal(await settleCallerAdmissionFailure(async()=>{throw Object.assign(Error('Synthetic EIO'),{code:'EIO'});},'ce-1',h.finish),true);
  assert.equal(h.latch.mock.callCount(),1);assert.equal(h.latch.mock.calls[0].arguments[0],'Caller admission publication incomplete.');assert.equal(h.finished,0);
});
test('F5: a published admission latches; a provably absent one releases without a latch',async t=>{
  const h=harness(t);
  assert.equal(await settleCallerAdmissionFailure(async()=>({caller:{executions:[{id:'ce-1'}]}}),'ce-1',h.finish),true);
  assert.equal(h.latch.mock.callCount(),1);assert.equal(h.finished,0);
  assert.equal(await settleCallerAdmissionFailure(async()=>({caller:{executions:[{id:'other'}]}}),'ce-1',h.finish),false);
  assert.equal(h.latch.mock.callCount(),1);assert.equal(h.finished,1);
});
