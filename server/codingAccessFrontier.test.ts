import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
async function run(file:string,root:string,mode:string,expected=0){
 const child=spawn(process.execPath,['--experimental-test-module-mocks','--import','tsx',new URL(file,import.meta.url).pathname,root,mode],{detached:true,env:{...process.env,HOME:root,TMPDIR:root},stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);const code=await new Promise(resolve=>child.once('close',resolve));console.log(output);assert.equal(code,expected,output);
}
for(const mode of ['runtime-only','both','settled-call'])test('ACCESS publication frontier '+mode,{timeout:120000},async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'nf7-frontier-')));
 await run('./codingAccessFrontierProducer.worker.ts',root,mode,73);
 const code=JSON.parse(await fs.readFile(root+'/coding/store.json','utf8')),rt=JSON.parse(await fs.readFile(root+'/agent-sessions/store.json','utf8'));
 assert.equal(rt.sessions[0].calls.length,1,'Coding proposal must have Runtime call');
 assert.equal(code.caller.access.length,mode==='runtime-only'?0:1);
 await run('./codingAccessIncident.worker.ts',root,mode);
});
for(const action of ['crash','stop','fail-before','fail-after','rename-after'])for(let index=1;index<=22;index++)test(`[frontier] ${action}:${index}`,{timeout:120000},async()=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'nf7-frontier-'))),mode=action+':'+index;
 await run('./codingAccessFrontierProducer.worker.ts',root,mode,action==='crash'?73:0);
 const code=JSON.parse(await fs.readFile(root+'/coding/store.json','utf8')),rt=JSON.parse(await fs.readFile(root+'/agent-sessions/store.json','utf8'));
 for(const a of code.caller.access)assert.ok(rt.sessions[0].calls.some((c:{id:string;requestSha:string})=>c.id===a.callId&&c.requestSha===a.requestDigest));
 await run('./codingAccessIncident.worker.ts',root,mode);
});
