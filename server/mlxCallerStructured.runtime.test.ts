// Explicit offline runtime qualification for the direct MLX Build grammar. The supplied MLX runtime Python
// runs its own llguidance against the exact Build schemas with a synthetic byte tokenizer. No model loads.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {BUILD_RESPONSE_SCHEMA,buildTurnResponseSchema,type BuildPlan} from './codingBuild.js';

const python=process.env.ZEROOS_MLX_RUNTIME_PYTHON;

test('runtime llguidance limits only Build formatting whitespace',{
  skip:python?false:'Supply ZEROOS_MLX_RUNTIME_PYTHON (an MLX runtime python) to run this offline qualification',
  timeout:180_000,
},t=>{
  assert.ok(path.isAbsolute(python!),'Use an absolute runtime Python path.');
  const fixture=fileURLToPath(new URL('./mlxCallerStructured_test.py',import.meta.url));
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'zeroos-runtime-grammar-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const capped:BuildPlan={revisions:2,items:[]};
  const result=spawnSync(python!,['-E','-s','-B',fixture,'--runtime-grammar'],{
    input:JSON.stringify({full:BUILD_RESPONSE_SCHEMA,unplanned:buildTurnResponseSchema(undefined),
      firstPlan:buildTurnResponseSchema(undefined,true),afterPlanRevisionLimit:buildTurnResponseSchema(capped)}),
    env:{PATH:'/usr/bin:/bin',HOME:home,TMPDIR:home,HF_HOME:path.join(home,'hf'),HF_HUB_OFFLINE:'1',
      TRANSFORMERS_OFFLINE:'1',PYTHONDONTWRITEBYTECODE:'1'},
    encoding:'utf8',timeout:170_000,maxBuffer:1<<20,
  });
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stdout+result.stderr);
  // unittest exits 0 after collecting nothing; require the exact runtime suite with no skips.
  assert.match(result.stderr,/^Ran 4 tests in [0-9.]+s\r?$/m);
  assert.match(result.stderr,/^OK\r?$/m);
  for(const line of result.stderr.trim().split('\n'))t.diagnostic(line);
});
