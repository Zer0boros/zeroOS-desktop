import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
async function worker(file:string,root:string,action:string){
 const child=spawn(process.execPath,['--experimental-test-module-mocks','--import','tsx',new URL(file,import.meta.url).pathname,root,action],{detached:true,env:{...process.env,HOME:file.includes('Isolation.worker')?root+'-home':root,TMPDIR:root},stdio:['ignore','pipe','pipe']});
 let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
 const timer=setTimeout(()=>child.kill('SIGKILL'),110000);const code=await new Promise(resolve=>child.once('close',resolve));clearTimeout(timer);console.log(output);assert.equal(code,0,output);
}
for(const action of ['keep_workspace_isolated','continue_from_verified_current_files'])test('Run48 F3 '+action+' separates integrity inertness from new coding authority',{skip:process.platform!=='darwin',timeout:120000},async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'run36-native-47-crash-')));
 await worker('./codingCallerIntegration.worker.ts',root,'47-crash');
 await worker('./codingCallerIsolation.worker.ts',root,action);
 const proof=JSON.parse(await fs.readFile(root+'-48-proof.json','utf8'));
 assert.equal(proof.sourcesUnchanged,true);assert.equal(proof.jobsAfter,0);
 if(action==='keep_workspace_isolated'){assert.equal(proof.providerGenerations,0);assert.equal(proof.providerCounters,0);assert.equal(proof.check.projectExecs,0);assert.equal(proof.check.job,null);}
 else assert.equal(proof.providerGenerations,3);
});
