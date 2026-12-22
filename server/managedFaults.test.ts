import assert from 'node:assert/strict';
import test from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createBuildProject,BuildProjectEffectError} from './codingBuildProject.js';
const exec=promisify(execFile);
test('each creation checkpoint fault retains phase evidence and never deletes the partial location',async t=>{
 const base=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'run33-create-fault-'))),data=path.join(base,'data');await fs.mkdir(data);
 const phases=new Set<string>();
 for(let failAt=1;failAt<=6;failAt++){
  let count=0;const name='phase-'+failAt;
  try{await createBuildProject({destination:base,name,dataRoot:data,checkpoint:async()=>{if(++count===failAt)throw new Error('injected checkpoint');}});assert.fail('expected failure');}
  catch(error){if(error instanceof BuildProjectEffectError){phases.add(error.phase);assert.equal((await fs.stat(error.projectPath)).isDirectory(),true);t.diagnostic(JSON.stringify({path:error.projectPath,phase:error.phase,commit:error.commit}));}else{assert.equal(failAt,1);await assert.rejects(fs.stat(path.join(base,name)));}}
 }
 for(const phase of ['directory-created','git-initialized','scaffold-created','scaffold-commit-created','initialized'])assert.ok(phases.has(phase),phase);
 t.diagnostic('Retained creation frontier evidence: '+base);
});
test('provenance/grant/binding failures are retained in separate real-store processes',async t=>{
 for(const phase of ['provenance','grant','binding']){const result=await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx',path.join(import.meta.dirname,'managedFault.worker.ts'),phase],{cwd:process.cwd()});const row=JSON.parse(result.stdout.trim());assert.equal(row.retained,true);t.diagnostic(JSON.stringify(row));const resumed=await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx',path.join(import.meta.dirname,'managedRestart.worker.ts'),phase],{cwd:process.cwd(),env:{...process.env,HOME:row.home,ZEROOS_BUILD_FIXTURE_HOME:row.home}});assert.equal(JSON.parse(resumed.stdout.trim()).tasks,0);t.diagnostic(resumed.stdout.trim());}
});
