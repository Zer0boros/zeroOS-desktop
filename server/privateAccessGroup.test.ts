import test from 'node:test';
import assert from 'node:assert/strict';
import type {PrivateTransportResource} from './privateTransport.js';
import {combinePrivateAccess} from './privateAccessGroup.js';

function held(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
function fixture(){
 const calls:string[]=[];
 const resource=(name:string)=>{
  let live=false,listener:((reason?:'p3-unavailable')=>void)|undefined;
  const value:PrivateTransportResource={selected:true,start:async()=>{calls.push(name+' start');live=true;},stop:async()=>{calls.push(name+' stop');live=false;},running:()=>live,onFailure(fn){listener=fn;}};
  return {value,setLive(value:boolean){live=value;},fail(){live=false;listener?.();}};
 };
 const legacy=resource('legacy'),p3=resource('p3');return {calls,legacy,p3};
}
test('no P3 returns the exact original object without observing it',()=>{
 const f=fixture();assert.equal(combinePrivateAccess(f.legacy.value),f.legacy.value);assert.deepEqual(f.calls,[]);
});
test('paired start is legacy-first and stop is terminal and shared',async()=>{
 const f=fixture(),g=combinePrivateAccess(f.legacy.value,f.p3.value);assert.equal(g.selected,true);assert.equal(g.running(),false);
 await g.start();assert.deepEqual(f.calls,['legacy start','p3 start']);assert.equal(g.running(),true);
 const one=g.stop(),two=g.stop();assert.equal(one,two);assert.deepEqual(f.calls.slice(2),['legacy stop','p3 stop']);await one;assert.equal(g.running(),false);
 await assert.rejects(g.start());assert.equal(g.stop(),one);assert.equal(f.calls.length,4);
});
test('legacy startup failure never starts P3',async()=>{
 const f=fixture();f.legacy.value.start=async()=>{throw Error('legacy rejected');};const g=combinePrivateAccess(f.legacy.value,f.p3.value);
 await assert.rejects(g.start(),/legacy rejected/);assert.deepEqual(f.calls,[]);await g.stop();assert.deepEqual(f.calls,['legacy stop','p3 stop']);
});
test('failed startup remains busy until explicit positive retirement',async()=>{
 const f=fixture();let residue=true;f.legacy.value.start=async()=>{throw Error('startup left owned cleanup');};f.legacy.value.stop=async()=>{residue=false;};const g=combinePrivateAccess(f.legacy.value,f.p3.value);
 await assert.rejects(g.start());assert(residue);assert.equal(f.legacy.value.running(),false);assert.equal(g.running(),true,'child liveness is not retirement proof');await g.stop();assert.equal(residue,false);assert.equal(g.running(),false);
});
test('loss of both live children remains busy until owned cleanup is confirmed',async()=>{
 const f=fixture(),g=combinePrivateAccess(f.legacy.value,f.p3.value);await g.start();
 f.legacy.fail();f.p3.fail();assert.equal(f.legacy.value.running(),false);assert.equal(f.p3.value.running(),false);assert.equal(g.running(),true);await g.stop();assert.equal(g.running(),false);
});
test('P3 startup failure rejects and reports only P3 while legacy stays available',async()=>{
 const f=fixture();f.p3.value.start=async()=>{throw Error('p3 rejected');};const g=combinePrivateAccess(f.legacy.value,f.p3.value),failures:unknown[]=[];g.onFailure?.(reason=>failures.push(reason));
 await assert.rejects(g.start(),/p3 rejected/);assert.equal(f.legacy.value.running(),true);assert.deepEqual(failures,['p3-unavailable']);assert.deepEqual(f.calls,['legacy start']);await g.stop();
});
for(const stage of ['legacy','p3'] as const)test('Stop during '+stage+' startup cannot later start another resource',async()=>{
 const f=fixture(),entered=held(),finish=held();f[stage].value.start=async()=>{f.calls.push(stage+' start');entered.resolve();await finish.promise;};f[stage].value.stop=async()=>{f.calls.push(stage+' stop');finish.resolve();};
 const g=combinePrivateAccess(f.legacy.value,f.p3.value),start=g.start();const refused=assert.rejects(start);await entered.promise;assert.equal(g.running(),true);await g.stop();await refused;
 assert.deepEqual(f.calls,stage==='legacy'?['legacy start','legacy stop','p3 stop']:['legacy start','p3 start','legacy stop','p3 stop']);assert.equal(g.running(),false);await assert.rejects(g.start());
});
test('Stop before scheduled start prevents all startup and still retires both',async()=>{
 const f=fixture(),g=combinePrivateAccess(f.legacy.value,f.p3.value);await g.stop();await assert.rejects(g.start());assert.deepEqual(f.calls,['legacy stop','p3 stop']);
});
test('unexpected P3 loss and observer throw cannot stop legacy',async()=>{
 const f=fixture(),g=combinePrivateAccess(f.legacy.value,f.p3.value),reasons:unknown[]=[];g.onFailure?.(reason=>{reasons.push(reason);throw Error('observer');});await g.start();
 assert.doesNotThrow(()=>f.p3.fail());assert.deepEqual(reasons,['p3-unavailable']);assert.equal(f.legacy.value.running(),true);assert.deepEqual(f.calls,['legacy start','p3 start']);
 assert.doesNotThrow(()=>f.legacy.fail());assert.deepEqual(reasons,['p3-unavailable',undefined]);await g.stop();
});
test('both stops are invoked synchronously even if the first throws; failure stays latched',async()=>{
 const f=fixture(),finish=held();f.legacy.value.stop=()=>{f.calls.push('legacy stop');throw Error('legacy stop failure');};f.p3.value.stop=async()=>{f.calls.push('p3 stop');await finish.promise;};
 const g=combinePrivateAccess(f.legacy.value,f.p3.value),stopping=g.stop();const rejected=assert.rejects(stopping,/retirement/);assert.deepEqual(f.calls,['legacy stop','p3 stop']);assert.equal(g.running(),true);
 let done=false;void stopping.then(()=>{done=true;},()=>{done=true;});await Promise.resolve();assert.equal(done,false);finish.resolve();await rejected;assert.equal(g.running(),true);assert.equal(g.stop(),stopping);
});
test('both asynchronous failures are retained and false child running never means clean',async()=>{
 const f=fixture();f.legacy.value.stop=async()=>{throw Error('legacy failure');};f.p3.value.stop=async()=>{throw Error('p3 failure');};const g=combinePrivateAccess(f.legacy.value,f.p3.value);
 await assert.rejects(g.stop(),e=>e instanceof AggregateError&&e.errors.length===2);assert.equal(f.legacy.value.running(),false);assert.equal(f.p3.value.running(),false);assert.equal(g.running(),true);
});
test('a resolved stop with a live child refuses clean retirement',async()=>{
 const f=fixture();f.p3.setLive(true);f.p3.value.stop=async()=>{};const g=combinePrivateAccess(f.legacy.value,f.p3.value);await assert.rejects(g.stop(),/retirement/);assert.equal(g.running(),true);
});
test('paired disabled resources remain explicitly unselected',async()=>{
 const f=fixture();f.legacy.value={...f.legacy.value,selected:false};f.p3.value={...f.p3.value,selected:false};const g=combinePrivateAccess(f.legacy.value,f.p3.value);assert.equal(g.selected,false);await g.stop();
});
