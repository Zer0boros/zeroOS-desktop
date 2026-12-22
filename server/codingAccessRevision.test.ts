import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
async function step(root:string,mode:string,setup=false){const child=spawn(process.execPath,['--experimental-test-module-mocks','--import',process.execArgv[process.execArgv.indexOf('--import')+1],new URL(setup?'./codingProductAccess.worker.ts':'./codingAccessRevision.worker.ts',import.meta.url).pathname,root,mode],{env:{...process.env,HOME:root,TMPDIR:root},stdio:['ignore','pipe','pipe']});let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);const exit=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});assert.equal(exit,0,out+err);if(out)console.log(out);}
for(const mode of ['issue-decline','revoke-decline','refresh-accept','two-decline','two-accept'])test('ACCESS current revision: '+mode,{timeout:30000},async()=>{const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'run32-access-')));await step(root,'setup',true);await step(root,mode);});
