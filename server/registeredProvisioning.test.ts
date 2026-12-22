import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {registeredFoundation} from './registeredPrincipals.fixture.js';
import {createIdentityRuntime,durableIdentityIO} from './identity.js';
import {readContentLayout} from './contentLayout.js';

for(const failure of ['partial-registry','after-registry'] as const)test('interrupted '+failure+' preserves fenced bytes; startup replay completes only an exact commit',async t=>{
 let inject=false;
 const f=await registeredFoundation(t,{read:durableIdentityIO.read,write:async(dir,bytes)=>{if(inject){await durableIdentityIO.write(dir,failure==='partial-registry'?bytes.slice(0,64):bytes);throw Error('synthetic durable write interruption');}await durableIdentityIO.write(dir,bytes);}});
 const revision=(await f.store()).revision,dirs=(await fs.readdir(path.join(f.root,'personal'))).length;inject=true;
 await assert.rejects(f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Interrupted',expectedRevision:revision}),/write failed|Recovery/);
 const marker=path.join(f.root,'.zeroos-layout-incomplete.json');assert.equal(await fs.stat(marker).then(()=>true,()=>false),true,'uncertain publication must retain the incomplete marker');const raw=await fs.readFile(marker),identity=await fs.readFile(path.join(f.root,'identity/store.json'));
 assert.ok(raw.length);assert.equal((await fs.readdir(path.join(f.root,'personal'))).length,dirs+1,'allocated partition remains preserved');assert.throws(()=>readContentLayout(f.root,2),/incomplete/);
 const fresh=createIdentityRuntime({directory:path.join(f.root,'identity'),listenerAudience:'private-personal',lifetimes:{admin:{idleMs:1,absoluteMs:2},personal:{idleMs:1,absoluteMs:2}}});
 if(failure==='partial-registry'){
  // A torn identity matches neither marker hash: replay refuses and changes nothing.
  assert.equal(await fresh.open(),'unreadable');
  assert.deepEqual(await fs.readFile(marker),raw);assert.deepEqual(await fs.readFile(path.join(f.root,'identity/store.json')),identity,'a mismatched replay never repairs registry');
 }else{
  // SSE #2: the identity store is the marker's exact next bytes, so startup replay verifies the layout and completes.
  assert.notEqual(await fresh.open(),'unreadable');
  assert.equal(await fs.stat(marker).then(()=>true,()=>false),false,'completed replay removes only the marker');
  const committed=JSON.parse(identity.toString()).accounts.at(-1);assert.equal(committed.displayName,'Interrupted');
  assert.ok(fresh.snapshot()!.accounts.some(a=>a.id===committed.id),'the committed person is kept');assert.doesNotThrow(()=>readContentLayout(f.root,2));
 }
});

test('partial partition setup leaves its incomplete marker and allocation instead of deleting or retrying',async t=>{
 const f=await registeredFoundation(t),revision=(await f.store()).revision,old=await fs.readFile(path.join(f.root,'identity/store.json')),dirs=(await fs.readdir(path.join(f.root,'personal'))).length;
 const mkdir=fs.mkdir.bind(fs);const stub=mock.method(fs,'mkdir',async(...args:Parameters<typeof fs.mkdir>)=>{if(String(args[0]).startsWith(f.root+'/personal/')&&String(args[0]).endsWith('/projects'))throw Error('synthetic partition interruption');return mkdir(...args);});
 try{await assert.rejects(f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Interrupted',expectedRevision:revision}),/write failed|Recovery/);}finally{stub.mock.restore();}
 assert.deepEqual(await fs.readFile(path.join(f.root,'identity/store.json')),old);assert.equal((await fs.readdir(path.join(f.root,'personal'))).length,dirs+1);assert.throws(()=>readContentLayout(f.root,2),/incomplete/);
 await assert.rejects(f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Retry',expectedRevision:revision}),/Recovery|write failed/);
});

test('stale revision forged ticket and ended host authority cannot provision or create directories',async t=>{
 const f=await registeredFoundation(t),revision=(await f.store()).revision,old=await fs.readFile(path.join(f.root,'identity/store.json'));
 const input={displayName:'Synthetic',expectedRevision:revision},dirs=(await fs.readdir(path.join(f.root,'personal'))).sort();
 await assert.rejects(f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{...input,expectedRevision:revision-1}),/revision/);
 await assert.rejects(f.runtime.provisionRegisteredAccount({...f.ticket,session:{...f.ticket.session}},f.binding,input),/Trusted/);
 f.runtime.endHostAdmin();await assert.rejects(f.runtime.provisionRegisteredAccount(f.ticket,f.binding,input),/Trusted/);
 assert.deepEqual(await fs.readFile(path.join(f.root,'identity/store.json')),old);assert.deepEqual((await fs.readdir(path.join(f.root,'personal'))).sort(),dirs);
 assert.equal(await fs.stat(path.join(f.root,'.zeroos-layout-incomplete.json')).then(()=>true,()=>false),false);
});

test('registered provisioning freezes the authorized proposal before asynchronous admission',async t=>{
 const f=await registeredFoundation(t),revision=(await f.store()).revision;
 const input={displayName:'Original proposal',expectedRevision:revision};
 const pending=f.runtime.provisionRegisteredAccount(f.ticket,f.binding,input);input.displayName='Changed after request';
 assert.equal((await pending).displayName,'Original proposal','caller mutation cannot change the reviewed registration');
 const before=await fs.readFile(path.join(f.root,'identity/store.json'));
 await assert.rejects(f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Injected ID',expectedRevision:(await f.store()).revision,id:'person_'+'0'.repeat(32)} as never),/Invalid/);
 assert.deepEqual(await fs.readFile(path.join(f.root,'identity/store.json')),before);
});

test('F9: the Identity latch reason carries only the error class and code, never its message',async t=>{
 let inject=false;
 const f=await registeredFoundation(t,{read:durableIdentityIO.read,write:async(dir,bytes)=>{if(inject)throw Object.assign(Error("EIO: i/o error, rename '/Users/synthetic/ZeroOS/identity/store.json.tmp-x'"),{code:'EIO'});await durableIdentityIO.write(dir,bytes);}});
 const revision=(await f.store()).revision;inject=true;
 t.mock.method(console,'error',()=>undefined);
 await assert.rejects(f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Latched',expectedRevision:revision}),/write failed/);
 assert.equal(f.runtime.latched,'An identity write failed (Error, code=EIO). Recovery is required.');
});
