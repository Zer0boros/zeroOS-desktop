import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
async function step(root:string,mode:string,initial=false){const child=spawn(process.execPath,['--experimental-test-module-mocks','--import',process.execArgv[process.execArgv.indexOf('--import')+1],new URL(initial?'./codingProductAccess.worker.ts':'./codingAccessTerminal.worker.ts',import.meta.url).pathname,root,mode],{env:{...process.env,HOME:root,TMPDIR:root},stdio:['ignore','pipe','pipe']});let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);const exit=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});assert.equal(exit,0,out+err);if(out)console.log(out);}
async function scenario(modes:string[],absent=false){const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'run32-access-')));await step(root,'setup',true);await step(root,absent?'seed-absent':'seed');for(const mode of modes)await step(root,mode);}
for(const mode of ['decline','issue-decline','accept','stale-accept'])test('[state] terminal resolution '+mode,{timeout:30000},()=>scenario([mode]));
for(const mode of ['replaced','deleted','created','parent','parent-missing'])test('[target] accept refuses / decline resolves '+mode,{timeout:30000},()=>scenario([mode],['created','parent','parent-missing'].includes(mode)));
for(const mode of ['ack-before-accept','ack-before-decline','prune-accept','prune-decline'])test('[durable] product DTO completes '+mode,{timeout:30000},()=>scenario([mode]));
for(const mode of ['complete','complete-unrelated','complete-revoked','complete-conflict','complete-corrupt'])test('[restart] durable accept then '+mode,{timeout:30000},()=>scenario(['fault-ack-accept',mode]));
test('[restart] durable decline survives ACK failure',{timeout:30000},()=>scenario(['fault-ack-decline','complete']));
test('[restart] durable accept survives prune failure',{timeout:30000},()=>scenario(['fault-prune-accept','complete']));
