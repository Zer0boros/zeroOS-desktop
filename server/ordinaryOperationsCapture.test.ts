import assert from 'node:assert/strict';
import test from 'node:test';
import {OrdinaryOperations} from './ordinaryOperations.js';

for(const outcome of ['success','timeout'] as const)test(`temporary capture preserves periodic generation after ${outcome}`,async()=>{
 const operations=new OrdinaryOperations();operations.open('running');operations.openBackground();
 const generation=operations.backgroundGeneration();
 const owner=operations.acquire()!,other=outcome==='timeout'?operations.acquireBackground():null;
 const gate=operations.beginCapture(owner)!;
 assert.equal(operations.acquire(),null);assert.equal(operations.acquireBackground(),null);
 assert.equal(operations.isBackgroundCurrent(generation),false);
 if(other)await assert.rejects(gate.drain(1),/capture deadline/);else await gate.drain();
 gate.release();
 assert.equal(operations.isBackgroundCurrent(generation),true,'temporary capture must resume the existing periodic callbacks');
 assert.equal(operations.hasWork(),true,'release does not discharge unfinished operation ownership');
 other?.release();owner.release();assert.equal(operations.hasWork(),false);
});

test('released capture cannot become current again or reopen a later capture',async()=>{
 const operations=new OrdinaryOperations();operations.open('running');operations.openBackground();
 const owner=operations.acquire()!,first=operations.beginCapture(owner)!;await first.drain();first.release();
 assert.throws(()=>first.assertCurrent(),/superseded/);
 const second=operations.beginCapture(owner)!;
 assert.throws(()=>first.assertCurrent(),/superseded/);first.release();
 assert.equal(operations.acquire(),null);second.assertCurrent();await second.drain();
 second.release();owner.release();assert.equal(operations.hasWork(),false);
});

test('lifecycle close supersedes capture and permanently retires earlier background callbacks',async()=>{
 const operations=new OrdinaryOperations();operations.open('running');operations.openBackground();
 const generation=operations.backgroundGeneration(),owner=operations.acquire()!,gate=operations.beginCapture(owner)!;
 operations.close();assert.equal(gate.signal.aborted,true);assert.throws(()=>gate.assertCurrent(),/superseded/);
 gate.release();owner.release();assert.equal(operations.acquire(),null);assert.equal(operations.acquireBackground(),null);
 operations.open('running');operations.openBackground();
 assert.equal(operations.isBackgroundCurrent(generation),false);
 assert.equal(operations.isBackgroundCurrent(operations.backgroundGeneration()),true);
});

test('capture never reopens after finalization failure or enables previously closed background work',async()=>{
 const operations=new OrdinaryOperations();operations.open('running');
 let owner=operations.acquire()!,gate=operations.beginCapture(owner)!;await gate.drain();gate.release();owner.release();
 assert.equal(operations.acquireBackground(),null);
 operations.openBackground();owner=operations.acquire()!;gate=operations.beginCapture(owner)!;
 operations.failFinalization('synthetic finalization failure');gate.release();owner.release();
 assert.equal(operations.acquire(),null);assert.equal(operations.acquireBackground(),null);
 assert.throws(()=>gate.assertCurrent(),/superseded/);
});
