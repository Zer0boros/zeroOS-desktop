import test from 'node:test';
import assert from 'node:assert/strict';
const load=async()=>import('./codingDjobRecoveryForms.ts').catch(()=>({} as Record<string,unknown>));
test('CHECK recovery classifier requires positive no-release proof and preserves lost coverage UNKNOWN',async()=>{
 const m=await load();assert.equal(typeof m.classifyCheckRecovery,'function','approved CHECK recovery classifier is absent');
 const classify=m.classifyCheckRecovery as (v:Record<string,unknown>)=>string;
 const base={releaseArmed:true,noRunProof:false,canonicalSound:true,processesRetired:true,resourceVerified:true,result:null};
 assert.equal(classify(base),'UNKNOWN');assert.equal(classify({...base,releaseArmed:false}),'NOT_STARTED');
 for(const [status,outcome]of [['passed','CONFIRMED_COMPLETED'],['failed','CONFIRMED_FAILED'],['cancelled','CANCELLED_CONFIRMED']]){
  assert.equal(classify({...base,result:{status,settlement:'confirmed',complete:true}}),outcome);
  assert.equal(classify({...base,result:{status,settlement:'confirmed',complete:false}}),'UNKNOWN');
 }
 assert.equal(classify({...base,noRunProof:true}),'NOT_STARTED');
 assert.equal(classify({...base,releaseArmed:false,processesRetired:false}),'UNKNOWN');
});
