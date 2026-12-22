import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BuildRun } from './codingBuild.js';
import { confirmedRevokedRun } from './codingRevokedRun.js';

const previous:BuildRun = { id:'br_fixture', argv:['--test','test.test.mjs'], state:'running', at:1, bundle:'/fixture/br_fixture',
  producer:{pid:2,sec:10,usec:12,pgid:2,incarnation:'fixture'}, bootstrap:{pid:12,sec:11,usec:14}, group:12 };
const native:BuildRun = { ...previous, state:'settled', settledAt:10, result:{status:'passed',settlement:'confirmed_foreground',
  durationMs:9, exitCode:0, exitSignal:'test output', stdout:'project output', stderr:'private test text', receiptSha:'a'.repeat(64)} };

test('confirmed custody retains only the native disposition, timing and digest',()=>{
  const disposition = confirmedRevokedRun(previous,native);
  assert.deepEqual(disposition?.previous,previous);
  assert.deepEqual(disposition?.settled,{...previous,state:'settled',settledAt:10,result:{status:'unavailable',
    settlement:'confirmed_foreground',durationMs:9,exitCode:null,exitSignal:null,stdout:'',stderr:'',receiptSha:'a'.repeat(64)}});
  assert.equal(confirmedRevokedRun(previous,{...native,result:{...native.result!,status:'cancelled'}})?.settled.result?.status,'cancelled');
});
test('a different identity, stage, tenure or unconfirmed receipt cannot settle the saved command',()=>{
  for (const change of [{id:'other'}, {argv:['--check']}, {at:2}, {bundle:'/fixture/other'},
    {producer:{...previous.producer,incarnation:'different'}}, {bootstrap:{...previous.bootstrap!,usec:19}},
    {group:20}, {result:native.result}, {state:'unknown' as const}, {state:'group_bound' as const}]) {
    assert.equal(confirmedRevokedRun({...previous,...change},native),undefined);
  }
  for (const change of [{state:'unknown' as const}, {settledAt:0}, {releasedAt:20},
    {result:{...native.result!,status:'unknown' as const}}, {result:{...native.result!,receiptSha:undefined}},
    {result:{...native.result!,settlement:'unknown' as const}}, {result:undefined}]) {
    assert.equal(confirmedRevokedRun(previous,{...native,...change}),undefined);
  }
});
