import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
const cases=[['reserved','pass'],['pre','C'],['custody','G'],['import','M'],['failed-import','M'],['attribution','N'],['cleanup','O'],['cancel','M'],['live','pass'],['uncertain','J'],['monitoring','L'],['stale','M'],['writer','M'],['artifact-writer','M'],['consent','M']];
for(const [mode,original]of cases)test('native fresh CHECK recovery '+mode,{skip:process.platform!=='darwin',timeout:120000,concurrency:false},async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'run33-native-recovery-'+mode+'-')));
 const run=async(file:string,arg:string,first=false)=>{const child=spawn(process.execPath,['--experimental-test-module-mocks','--import',process.execArgv[process.execArgv.indexOf('--import')+1],new URL(file,import.meta.url).pathname,root,arg],{detached:true,env:{...process.env,HOME:root,TMPDIR:root,ZEROOS_DJOB_RECOVERY_CASE:mode},stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);const exit=await new Promise(resolve=>child.once(first&&['reserved','live'].includes(mode)?'exit':'close',resolve));assert.equal(exit,first&&['reserved','live'].includes(mode)?88:0,output);console.log(output);};
 await run('./codingDjob.worker.ts',original,true);const evidenceFile=root+(['reserved','live'].includes(mode)?'-interruption.json':'-evidence.json');const originalEvidence=await fs.readFile(evidenceFile,'utf8');const evidence=JSON.parse(originalEvidence);const count=evidence.projectExecs??evidence.result.projectExecs;assert.equal(count,['reserved','pre','custody','live'].includes(mode)?0:mode==='uncertain'?count:1);
 if(mode==='uncertain'){const c=JSON.parse(await fs.readFile(root+'/coding/store.json','utf8'));const f=path.join(c.caller.resources[0].parentIdentity.path,'control/djob-result.json');await fs.rename(f,f+'.withheld').catch(e=>{if(e.code!=='ENOENT')throw e;});}
 await run('./codingDjobRecovery.worker.ts',mode);if(['writer','artifact-writer'].includes(mode))await run('./codingDjobRecovery.worker.ts','retry-import');assert.equal(await fs.readFile(evidenceFile,'utf8'),originalEvidence,'original exec-boundary counter unchanged');
 // Every failed/interrupted root and all withheld evidence remain retained.
});
