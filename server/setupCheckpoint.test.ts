import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {initializeIdentityStore,createIdentityRuntime,protectIdentityBackupCapture} from './identity.js';
import {syntheticHostEntryAuthority} from './identity.fixture.js';
test('checkpoint correspondence accepts actual protected capture plus actual clean close, but no later Studio change',async t=>{
 const top=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'setup-checkpoint-')));t.after(()=>fs.rm(top,{recursive:true,force:true}));
 const root=path.join(top,'source'),copy=path.join(top,'copy');await fs.mkdir(root);await fs.writeFile(path.join(root,'studio.txt'),'retained');await initializeIdentityStore(path.join(root,'identity'));
 const runtime=createIdentityRuntime({directory:path.join(root,'identity'),lifetimes:{admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}},listenerAudience:'host-local',hostEntryAuthority:syntheticHostEntryAuthority});
 await runtime.open();await runtime.issueHostSession({description:'synthetic checkpoint'});
 await fs.cp(root,copy,{recursive:true});await protectIdentityBackupCapture(root,copy);assert.equal(await runtime.close({timeoutMs:1000}),'clean');
 const script="import sys,json;sys.path.insert(0,sys.argv[1]);from checkpoint_binding import correspondence;print(json.dumps(correspondence(sys.argv[2],sys.argv[3],False)))";
 const inspect=()=>JSON.parse(execFileSync('/usr/bin/python3',['-B','-c',script,fileURLToPath(new URL('../scripts',import.meta.url)),root,copy],{encoding:'utf8',stdio:['ignore','pipe','pipe']}));
 assert.equal(inspect().identity,'protected-capture-plus-one-clean-close');
 await fs.writeFile(path.join(root,'studio.txt'),'later Studio change');assert.throws(inspect);
});
