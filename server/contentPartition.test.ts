import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {partitionFixture} from './contentPartition.fixture.js';
import {resolveContentPartition,conversationPartitionAccess} from './contentPartition.js';
import type {IdentityTicket} from './identity.js';

test('only live runtime-issued Personal tickets resolve the exact selected partition',async t=>{
 const f=await partitionFixture(t);const scope=await resolveContentPartition(f.ticket,f.binding);
 assert.equal(scope.principal,f.person!.id);assert.equal(scope.partitionId,f.manifest.partitionId);
 assert.equal(scope.storeId,f.store.storeId);assert.equal(conversationPartitionAccess(scope).root,f.personal);
 await assert.rejects(resolveContentPartition({...f.ticket,valid:()=>true} as IdentityTicket,f.binding));
 assert.throws(()=>conversationPartitionAccess({...scope}));
 f.ticket.release();assert.throws(()=>scope.check());
});

test('Admin is not content authority; host Studio resolves only the existing root',async t=>{
 const f=await partitionFixture(t,'host-local');const admin=f.runtime.admit(f.session.token,'admin')!;
 await assert.rejects(resolveContentPartition(admin,f.binding));admin.release();
 const scope=await resolveContentPartition(f.ticket,f.binding);assert.equal(scope.principal,'studio');assert.equal(conversationPartitionAccess(scope).root,f.root);
});

test('missing, malformed, cross-store and layout1 Personal state refuses without creating data',async t=>{
 const f=await partitionFixture(t);const file=path.join(f.personal,'partition.json');
 for(const value of [{...f.manifest,storeId:'wrong'},{...f.manifest,principal:'studio'},{...f.manifest,extra:true},{...f.manifest,partitionId:'../../studio'}]) {
  await fs.writeFile(file,JSON.stringify(value));await assert.rejects(resolveContentPartition(f.ticket,f.binding));
 }
 await fs.unlink(file);await assert.rejects(resolveContentPartition(f.ticket,f.binding));
 assert.deepEqual(await fs.readdir(f.personal),['conversations']);
 await fs.writeFile(file,JSON.stringify(f.manifest));await fs.writeFile(path.join(f.root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:1}));
 await assert.rejects(resolveContentPartition(f.ticket,f.binding));
});

test('scope refuses manifest, ancestor and root replacement before later access',async t=>{
 const f=await partitionFixture(t);const scope=await resolveContentPartition(f.ticket,f.binding);
 const file=path.join(f.personal,'partition.json');await fs.rename(file,file+'.retained');await fs.writeFile(file,JSON.stringify(f.manifest));assert.throws(()=>scope.check());
 const next=await resolveContentPartition(f.ticket,f.binding);
 const parent=path.join(f.root,'personal');await fs.rename(parent,parent+'-retained');await fs.symlink(parent+'-retained',parent);assert.throws(()=>next.check());
 await assert.rejects(resolveContentPartition(f.ticket,f.binding));
});

test('a valid ticket from another root and a closed runtime cannot authorize this root',async t=>{
 const a=await partitionFixture(t),b=await partitionFixture(t);
 await assert.rejects(resolveContentPartition(a.ticket,b.binding));
 const scope=await resolveContentPartition(a.ticket,a.binding);a.ticket.release();await a.runtime.close({timeoutMs:10});assert.throws(()=>scope.check());
});

test('durable restore hold invalidates an admitted scope and prevents readmission',async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
 await f.runtime.applyRestoreHold('Synthetic restore hold');
 assert.throws(()=>scope.check());assert.equal(f.runtime.admit(f.session.token),null);
 await assert.rejects(resolveContentPartition(f.ticket,f.binding));
});

test('the current configuration reader accepts only a coherent layout2 root',async t=>{
 const f=await partitionFixture(t);
 const {execFile}=await import('node:child_process');const {promisify}=await import('node:util');
 await fs.mkdir(path.join(f.top,'.zeroos'));
 await fs.copyFile(path.join(f.config,'config.json'),path.join(f.top,'.zeroos/config.json'));
 const code="import('./server/config.ts').then(async m=>{const c=await m.readConfig();if(c.layoutVersion!==2)throw Error('layout');console.log('LAYOUT2_COHERENT');})";
 const result=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','--eval',code],{cwd:process.cwd(),env:{PATH:process.env.PATH,HOME:f.top,TMPDIR:f.top},timeout:10000});
 assert.equal(result.stdout.trim(),'LAYOUT2_COHERENT');
});

test('F1 local scope requires a coherent layout and the selected configuration identity and digest',async t=>{
 const f=await partitionFixture(t,'host-local');
 await fs.writeFile(path.join(f.config,'config.json'),JSON.stringify({dataRoot:f.root,layoutVersion:2}));
 await assert.rejects(resolveContentPartition(f.ticket,f.binding));
 await fs.writeFile(path.join(f.config,'config.json'),JSON.stringify({dataRoot:f.root,layoutVersion:1}));
 const {RequiredRootBinding}=await import('./identitySelection.js');
 const bad=new RequiredRootBinding({...f.binding.selection,configSha256:'0'.repeat(64)});
 await assert.rejects(resolveContentPartition(f.ticket,bad));
 const wrongInode=new RequiredRootBinding({...f.binding.selection,configIdentity:[0,0]});
 await assert.rejects(resolveContentPartition(f.ticket,wrongInode));
});

test('F5 Studio cross-root proof refuses even when both roots have valid Studio configuration',async t=>{
 const a=await partitionFixture(t,'host-local'),b=await partitionFixture(t,'host-local');
 for(const f of [a,b])await fs.writeFile(path.join(f.config,'config.json'),JSON.stringify({dataRoot:f.root,layoutVersion:1}));
 await assert.rejects(resolveContentPartition(a.ticket,b.binding));
});

test('F5 account revision alone invalidates the captured content proof',async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
 // White-box predicate test: isolate account-revision validation from the
 // production hold transition, which also revokes sessions and bumps epoch.
 const owner=f.runtime as unknown as {store:{accounts:Array<{id:string;revision:number}>}};
 owner.store.accounts.find(a=>a.id===f.person!.id)!.revision++;
 assert.throws(()=>scope.check());
});
