import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {BUILD_RESPONSE_SCHEMA,buildTurnResponseSchema,completeReadSchema,type BuildPlan} from '../codingBuild.js';

test('private grammar adapter pins all exact ordered Build schemas and rejects unrecognized notes',()=>{
  const fixture=fileURLToPath(new URL('./managedGrammar.test.py',import.meta.url));
  const capped:BuildPlan={revisions:2,items:[]};
  const result=spawnSync('python3',['-I','-B',fixture],{
    input:JSON.stringify({full:BUILD_RESPONSE_SCHEMA,unplanned:buildTurnResponseSchema(undefined),
      firstPlan:buildTurnResponseSchema(undefined,true),completeRead:completeReadSchema(),
      afterPlanRevisionLimit:buildTurnResponseSchema(capped)}),
    encoding:'utf8',timeout:15000,maxBuffer:65536,
  });
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr);
});
