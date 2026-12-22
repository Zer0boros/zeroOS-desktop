import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
async function worker(file:string,root:string,arg?:string){const child=spawn(process.execPath,['--experimental-test-module-mocks','--import','tsx',new URL(file,import.meta.url).pathname,root,...arg?[arg]:[]],{detached:true,env:{...process.env,HOME:file.includes('Settlement.worker')?root+'-home':root,TMPDIR:root},stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);const code=await new Promise(resolve=>child.once('close',resolve));console.log(output);assert.equal(code,0,output);}
for(const name of ['47-count-cancel','47-count-return','47-count-no-capacity','47-reply','47-timeout','47-crash','47-edit','47-exit'])test('Run47 '+name+' reaches seal/capture and new Continue without replay',{skip:process.platform!=='darwin',timeout:120000},async()=>{const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'run36-native-'+name+'-')));await worker('./codingCallerIntegration.worker.ts',root,name);if(name==='47-timeout')await worker('./codingCallerSettlement.worker.ts',root,'publish-only');await worker('./codingCallerSettlement.worker.ts',root);const proof=JSON.parse(await fs.readFile(root+'-47-proof.json','utf8'));assert.equal(proof.sourcesUnchanged,true);assert.equal(proof.noReplay,true);});
