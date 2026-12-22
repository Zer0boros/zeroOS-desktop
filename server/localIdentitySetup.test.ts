import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';
test('local setup preserves Studio and refuses existing/partial Identity without retry',async t=>{
 const module=new URL('./localIdentitySetup.ts',import.meta.url);assert.ok(await fs.stat(module).then(()=>true,()=>false),'fixed initializer adapter is missing');
 const {initializeLocalIdentity}=await import('./localIdentitySetup.js');const root=await fs.mkdtemp(path.join(os.tmpdir(),'local-identity-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));await (await import('./dataRoot.js')).create(root);await fs.writeFile(path.join(root,'studio.txt'),'unchanged');const original=(await fs.readdir(root)).sort();
 let allowed=false;await assert.rejects(initializeLocalIdentity(root,()=>{if(!allowed)throw Error('cancelled');}));assert.deepEqual((await fs.readdir(root)).sort(),original);allowed=true;
 const result=await initializeLocalIdentity(root,()=>{});assert.equal(result.state,'completed');assert.equal(await fs.readFile(path.join(root,'studio.txt'),'utf8'),'unchanged');
 await assert.rejects(initializeLocalIdentity(root,()=>{}),/already exists|partial/);
});

for(const afterWrite of [false,true])test(`setup preserves uncertain partial state ${afterWrite?'after':'before'} canonical write`,async t=>{
 const {initializeLocalIdentity}=await import('./localIdentitySetup.js');const {durableIdentityIO,createIdentityRuntime}=await import('./identity.js');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'setup-partial-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));await (await import('./dataRoot.js')).create(root);
 await assert.rejects(initializeLocalIdentity(root,()=>{},{io:{read:durableIdentityIO.read,write:async(dir,bytes)=>{if(afterWrite)await durableIdentityIO.write(dir,bytes);throw Error('injected write uncertainty');}}}),/unconfirmed/);
 const directory=path.join(root,'identity'),before=await fs.readFile(path.join(directory,'restore-promotion.json'),'utf8');
 await assert.rejects(initializeLocalIdentity(root,()=>{}),/already exists|partial/);
 assert.equal(await fs.readFile(path.join(directory,'restore-promotion.json'),'utf8'),before);
 const runtime=createIdentityRuntime({directory,lifetimes:{admin:{idleMs:1000,absoluteMs:10000},personal:{idleMs:1000,absoluteMs:10000}},listenerAudience:'host-local'});
 await runtime.open();if(!afterWrite)assert.notEqual(runtime.state,'ready');
 assert.equal(runtime.admit(undefined),null);await assert.rejects(runtime.issueHostSession({description:'no implicit setup session'}));await runtime.close({timeoutMs:100});
});
test('setup refuses an unmarked unrelated folder before approval or writes',async t=>{
 const {initializeLocalIdentity}=await import('./localIdentitySetup.js');const root=await fs.mkdtemp(path.join(os.tmpdir(),'setup-unrelated-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.writeFile(path.join(root,'keep.txt'),'keep');let approved=false;
 await assert.rejects(initializeLocalIdentity(root,()=>{approved=true;}),/Studio|root|layout/i);assert.equal(approved,false);assert.deepEqual(await fs.readdir(root),['keep.txt']);
});
