// Disposable in-process signed Personal transport, synthetic PNG, no models or live listeners.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import os from 'node:os';
import {stagePersonalMedia,settleMediaStages} from './personalMediaStage.js';
import {assertMediaRecordAdmission,deleteMedia,ensureMediaNamespace,inspectMedia,MEDIA_ENTRY_LIMIT,publishMedia} from './personalMediaFiles.js';
import {migrateImagineMedia} from './personalImagineMedia.js';
import {personalPng,parsePersonalImagineStore} from './personalImagine.js';
import {fullFixture} from './contentLayout.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import {createPersonalLibrary} from './personalLibrary.js';
import {createPersonalImagine} from './personalImagine.js';
import {durableIdentityIO} from './identity.js';
import {readPersonalJson} from './personalJsonFile.js';
import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
mock.module(new URL('./supervisor.js',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');

test('new writes refuse before the maximum record count would become unreadable',()=>{
 const entries=Array(MEDIA_ENTRY_LIMIT).fill(null);
 assert.doesNotThrow(()=>assertMediaRecordAdmission(entries.slice(1)));
 assert.throws(()=>assertMediaRecordAdmission(entries),/record limit/);
});

test('stage restart settles owned debris but never a substituted leaf or canonical item',async t=>{
 const folder=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-stage-resume-')));
 t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 const first=stagePersonalMedia(folder,()=>{});
 first.write('payload',Buffer.from('private unfinished bytes'));
 settleMediaStages(folder,()=>{});assert.deepEqual(await fs.readdir(folder),[]);
 const initial=path.join(folder,'.personal-media-stage-'+randomUUID());await fs.mkdir(initial,{mode:0o700});
 await fs.writeFile(path.join(initial,'payload'),Buffer.alloc(0),{mode:0o600});
 settleMediaStages(folder,()=>{});assert.deepEqual(await fs.readdir(folder),[]);
 const published=stagePersonalMedia(folder,()=>{});published.write('payload',Buffer.from('will remain'));
 const target=path.join(folder,'canonical');await fs.rename(published.directory,target);
 settleMediaStages(folder,()=>{});assert.equal((await fs.readFile(path.join(target,'payload'))).toString(),'will remain');
 const replacing=stagePersonalMedia(folder,()=>{});replacing.write('record.json',Buffer.from('committed'));
 await fs.rename(path.join(replacing.directory,'record.json'),path.join(target,'record.json'));
 settleMediaStages(folder,()=>{});assert.equal((await fs.readFile(path.join(target,'record.json'))).toString(),'committed');
 const unsafe=stagePersonalMedia(folder,()=>{});unsafe.write('payload',Buffer.from('same bytes'));
 const original=path.join(folder,'retained'),file=path.join(unsafe.directory,'payload');
 await fs.rename(file,original);await fs.writeFile(file,Buffer.from('same bytes'),{mode:0o600});
 assert.throws(()=>settleMediaStages(folder,()=>{}));
 assert.equal((await fs.readFile(file)).toString(),'same bytes');assert.equal((await fs.readFile(original)).toString(),'same bytes');
});

test('a durable delete refuses a same-byte replacement inode and retains the original and replacement',async t=>{
 const folder=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-media-inode-')));
 t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 const id=randomUUID(),payload=Buffer.from('synthetic bytes');
 publishMedia(ensureMediaNamespace(folder,'library'),{kind:'library',id,name:'file.txt'},payload,()=>{});
 const row=inspectMedia(folder,'library')[0],file=path.join(row.directory,'payload'),old=path.join(folder,'retained');
 assert.throws(()=>deleteMedia(row,()=>{},()=>{syncFs.renameSync(file,old);syncFs.writeFileSync(file,payload,{mode:0o600});}));
 assert.deepEqual(await fs.readFile(file),payload);
 assert.deepEqual(await fs.readFile(old),payload);
 const debit=inspectMedia(folder,'library')[0];
 assert.equal(debit.record.state,'deleting');
 assert.throws(()=>deleteMedia(debit,()=>{}));
 assert.deepEqual(await fs.readFile(file),payload);
});

test('migration refuses a corrupted loaded forward payload and preserves exact legacy bytes',async t=>{
 const folder=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-media-migrate-')));
 t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 const id=randomUUID(),requestId=randomUUID(),prompt='Synthetic',createdAt=1,payload=personalPng(Buffer.alloc(512*512*3,8));
 const legacy=path.join(folder,'imagine.json');
 const source=Buffer.from(JSON.stringify({schemaVersion:1,revision:1,images:[{id,requestId,prompt,createdAt,contentBase64:payload.toString('base64')}]}));
 await fs.writeFile(legacy,source,{mode:0o600});
 publishMedia(ensureMediaNamespace(folder,'imagine'),{kind:'imagine',id,requestId,prompt,createdAt,sequence:1},payload,()=>{});
 const item=inspectMedia(folder,'imagine')[0],file=path.join(item.directory,'payload'),corrupt=Buffer.from(payload);
 corrupt[corrupt.length-1]^=1;await fs.writeFile(file,corrupt);
 const read=()=>readPersonalJson<ReturnType<typeof parsePersonalImagineStore>>(folder,'imagine',()=>({schemaVersion:1,revision:0,images:[]}),parsePersonalImagineStore);
 await assert.rejects(migrateImagineMedia(folder,read,()=>{}));
 assert.deepEqual(await fs.readFile(legacy),source);
 assert.deepEqual(await fs.readFile(file),corrupt);
 await fs.writeFile(file,payload);
 assert.equal((await migrateImagineMedia(folder,read,()=>{}))[0].id,id);
 await assert.rejects(fs.lstat(legacy),{code:'ENOENT'});
 assert.deepEqual(await fs.readFile(file),payload);
});

test('deletion busy refuses exact own image before final held generation queue can settle',async t=>{
 let entered:()=>void=()=>{},release:()=>void=()=>{},pause=false;
 const stage=new Promise<void>(r=>entered=r),resume=new Promise<void>(r=>release=r);
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true},
  io:{...durableIdentityIO,write:async(dir,bytes,expected)=>{
   if(pause&&Object.hasOwn(JSON.parse(bytes),'personalStorageVersion')){entered();await resume;}
   await durableIdentityIO.write(dir,bytes,expected);
  }}},undefined,{ready:()=>true,generate:async()=>Buffer.alloc(512*512*3,18)});
 t.after(()=>release());
 const a=f.client(f.accounts[0].id);await a.enroll();await a.login();
 const parts=path.join(f.root,'personal',f.accounts[0].partitionId);
 const id=randomUUID(),requestId=randomUUID(),pixels=personalPng(Buffer.alloc(512*512*3,5));
 await fs.writeFile(path.join(parts,'imagine.json'),JSON.stringify({schemaVersion:1,revision:1,images:[{id,requestId,prompt:'Old',createdAt:1,contentBase64:pixels.toString('base64')}]}),{mode:0o600});
 pause=true;
 const running=a.toolRequest('POST','/imagine/generate',{requestId:randomUUID(),prompt:'New'});
 const bound=new Promise<never>((_,reject)=>{const timer=setTimeout(()=>reject(Error('held generation did not settle busy request')),1200);t.after(()=>clearTimeout(timer));});
 try{
  await Promise.race([stage,bound]);
  const busy=await Promise.race([a.toolRequest('POST','/imagine/images/delete',{id,expectedRevision:1}),bound]);
  assert.equal(busy.status,409,busy.text);assert.equal(busy.value.error.code,'PERSONAL_IMAGINE_BUSY');
  const unknown=await Promise.race([a.toolRequest('POST','/imagine/images/delete',{id:randomUUID(),expectedRevision:0}),bound]);
  assert.equal(unknown.status,403,unknown.text);
 }finally{pause=false;release();}
 assert.equal((await running).status,200);
});

test('storage policy decrease winning during a paused generation prevents a late image commit',async t=>{
 let entered:()=>void=()=>{},release:()=>void=()=>{};
 const started=new Promise<void>(r=>entered=r),resume=new Promise<void>(r=>release=r);
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}},undefined,
  {ready:()=>true,generate:async()=>{entered();await resume;return Buffer.alloc(512*512*3,31);}});
 t.after(()=>release());
 const a=f.client(f.accounts[0].id);await a.enroll();await a.login();
 const r=f.identity.hostUsersView(f.admin,f.binding).people.find(row=>row.id===a.principal)!;
 for(let i=0;i<10;i++)assert.equal((await a.toolRequest('POST','/library/upload',{name:'Data.zip',contentBase64:Buffer.alloc(512*1024,4).toString('base64')})).status,200);
 const running=a.toolRequest('POST','/imagine/generate',{requestId:randomUUID(),prompt:'Synthetic pending'});
 await started;
 const current=f.identity.hostUsersView(f.admin,f.binding).people.find(row=>row.id===a.principal)!;
 assert.equal(current.rolesRevision,r.rolesRevision);
 try{await f.identity.hostManage(f.admin,{action:'set-storage-limit',targetId:current.id,accountRevision:current.accountRevision,remoteRevision:current.remoteRevision,
  rolesRevision:current.rolesRevision,storageLimitMb:5},f.binding);}finally{release();}
 assert.equal((await running).status,403);
 assert.deepEqual((await a.toolRequest('GET','/imagine')).value.data.images,[]);
 assert.equal((await a.toolRequest('GET','/library')).value.data.documents.length,10);
});

test('shared allowance permits former count caps and races additions through the same partition queue',async t=>{
 const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
 let limit:number|null=200_000_000,calls=0;
 const storage={prepareStorage:async()=>{},storageLimitBytes:()=>limit};
 const library=createPersonalLibrary(scope,()=>{},storage);
 const image=createPersonalImagine(scope,()=>{},{ready:()=>true,generate:async()=>{calls++;return Buffer.alloc(512*512*3,17);}},storage);
 const small=Buffer.alloc(3,1).toString('base64');
 for(let i=0;i<33;i++)await library.upload({name:`Synthetic-${i}.txt`,contentBase64:small});
 for(let i=0;i<17;i++)await image.generate({requestId:randomUUID(),prompt:`Synthetic image ${i}`},new AbortController().signal);
 const before=await image.list();assert.equal(before.images.length,17);assert.equal((await library.list()).documents.length,33);assert.equal(calls,17);
 const current=99+before.images.reduce((total,row)=>total+row.sizeBytes,0);
 limit=current+3;
 const uploads=await Promise.allSettled([library.upload({name:'a.zip',contentBase64:small}),library.upload({name:'b.zip',contentBase64:small})]);
 assert.equal(uploads.filter(result=>result.status==='fulfilled').length,1);
 const oldCount=(await library.list()).documents.length;
 limit=5;
 await assert.rejects(library.upload({name:'lowered.txt',contentBase64:small}));
 assert.equal((await library.list()).documents.length,oldCount);assert.equal((await image.list()).images.length,17);
 limit=null;await library.upload({name:'unlimited.zip',contentBase64:small});
 assert.equal((await library.list()).documents.length,oldCount+1);
});

test('signed permanent deletion frees shared per-person storage and leaves only exact chat tombstones',async t=>{
 let complete:()=>void=()=>{},entered:()=>void=()=>{},pause=false;
 let wait=Promise.resolve();
 const pixels=randomBytes(512*512*3);
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}},undefined,{
  ready:()=>true,generate:async(_prompt,_signal,check)=>{if(pause){entered();await wait;}check();return pixels;},
 });
 const [a,b]=f.accounts.map(row=>f.client(row.id));
 for(const c of [a,b]){await c.enroll();await c.login();}
 const row=()=>f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===a.principal)!;
 const policy=(storageLimitMb:number|null)=>{
  const r=row();return f.identity.hostManage(f.admin,{action:'set-storage-limit',targetId:r.id,accountRevision:r.accountRevision,
   remoteRevision:r.remoteRevision,rolesRevision:r.rolesRevision,storageLimitMb},f.binding);
 };
 assert.equal(row().storageLimitMb,200);
 await policy(5);assert.equal(row().storageLimitMb,5);
 const imageTool=row();
 await f.identity.hostManage(f.admin,{action:'set-feature',targetId:imageTool.id,feature:'imagine',on:true,
  accountRevision:imageTool.accountRevision,remoteRevision:imageTool.remoteRevision,rolesRevision:imageTool.rolesRevision},f.binding);
 const uploaded=await a.toolRequest('POST','/library/upload',{name:'Synthetic.zip',contentBase64:Buffer.alloc(512*1024,6).toString('base64')});
 assert.equal(uploaded.status,200,uploaded.text);
 const document=uploaded.value.data.id,unknown=randomUUID();
 const foreign=await b.toolRequest('POST','/library/delete',{id:document}),missing=await b.toolRequest('POST','/library/delete',{id:unknown});
 assert.equal(foreign.status,403);assert.deepEqual(foreign.value,missing.value);
 const libraryPath=path.join(f.root,'personal',f.accounts[0].partitionId,'library-items-v1',document);
 assert.equal((await fs.readFile(path.join(libraryPath,'payload'))).byteLength,512*1024);
 const first=await a.toolRequest('POST','/library/delete',{id:document});assert.deepEqual(first.value.data,{documents:[],removed:true});
 const secondDoc=await a.toolRequest('POST','/library/upload',{name:'Keep.txt',contentBase64:'YQ=='});
 const keep={id:secondDoc.value.data.id,name:'Keep.txt',sizeBytes:1};
 const again=await a.toolRequest('POST','/library/delete',{id:document});assert.deepEqual(again.value.data,{documents:[keep],removed:false});
 assert.deepEqual(await fs.readdir(libraryPath),['record.json']);
 assert.equal((await a.toolRequest('GET','/library/'+document)).status,403);
 assert.deepEqual((await a.toolRequest('GET','/library')).value.data.documents,[{...keep,canDelete:true}]);
 assert.equal((await a.toolRequest('POST','/library/delete',{id:keep.id})).status,200);
 const opened=await a.toolRequest('GET','/imagine/conversations'),conversationId=randomUUID(),requestId=randomUUID();
 const saved=await a.toolRequest('POST','/imagine/conversations/save',{access:'user',conversationId,expectedRevision:opened.value.data.workspace.revision,
  edit:{kind:'append',messageId:requestId,text:'Synthetic image',title:'Synthetic',draft:{createdAt:1,projectId:null}}});
 assert.equal(saved.status,200,saved.text);
 const generated=await a.toolRequest('POST','/imagine/generate',{requestId,conversationId,userMessageId:requestId});
 assert.equal(generated.status,200,generated.text);
 const id=generated.value.data.image.id;
 const before=(await a.toolRequest('GET','/imagine')).value.data;
 assert.equal(before.images[0].canDelete,true);
 assert.equal((await a.toolRequest('POST','/imagine/images/delete',{id:unknown,expectedRevision:0})).status,403);
 const stale=await a.toolRequest('POST','/imagine/images/delete',{id,expectedRevision:0});assert.equal(stale.status,409);
 assert.equal(stale.value.error.code,'PERSONAL_IMAGINE_CHANGED');
 const began=new Promise<void>(r=>entered=r);wait=new Promise<void>(r=>complete=r);pause=true;
 const running=a.toolRequest('POST','/imagine/generate',{requestId:randomUUID(),prompt:'Other image'});
 t.after(()=>complete());await began;
 const busy=await a.toolRequest('POST','/imagine/images/delete',{id,expectedRevision:before.revision});assert.equal(busy.status,409);
 assert.equal(busy.value.error.code,'PERSONAL_IMAGINE_BUSY');
 complete();assert.equal((await running).status,200);pause=false;
 const gallery=(await a.toolRequest('GET','/imagine')).value.data;
 const filler={name:'Synthetic filler.zip',contentBase64:Buffer.alloc(512*1024,9).toString('base64')};
 let filled=0,last;
 for(let i=0;i<10;i++){
  last=await a.toolRequest('POST','/library/upload',filler);
  if(last.status===409)break;
  assert.equal(last.status,200,last.text);filled++;
 }
 assert(filled<9,'saved generated image bytes contribute to the same quota');
 assert.equal(last?.value.error.code,'PERSONAL_LIBRARY_FULL');
 assert.equal(last?.value.error.storage.limitBytes,5_000_000);
 assert.equal(last?.value.error.storage.usedBytes,filled*512*1024+gallery.images.reduce((total:number,picture:{sizeBytes:number})=>total+picture.sizeBytes,0));
 const fullImage=await a.toolRequest('POST','/imagine/generate',{requestId:randomUUID(),prompt:'No more space'});
 assert.equal(fullImage.status,409,fullImage.text);assert.equal(fullImage.value.error.code,'PERSONAL_IMAGINE_FULL');
 assert.deepEqual(fullImage.value.error.storage,last?.value.error.storage);
 const deleted=await a.toolRequest('POST','/imagine/images/delete',{id,expectedRevision:gallery.revision});
 assert.equal(deleted.status,200,deleted.text);assert.deepEqual(deleted.value.data.deletedImageIds,[id]);
 assert.equal(deleted.value.data.revision,gallery.revision+1);
 const added=await a.toolRequest('POST','/library/upload',filler);assert.equal(added.status,200,added.text);
 const now=(await a.toolRequest('GET','/imagine')).value.data;
 assert(!JSON.stringify(now).includes(id));assert.equal(now.deletedImageIds,undefined);
 const imagePath=path.join(f.root,'personal',f.accounts[0].partitionId,'imagine-items-v1',id);
 assert.deepEqual(await fs.readdir(imagePath),['record.json']);
 assert.equal((await a.toolRequest('GET','/imagine/'+id)).status,403);
 const after=await a.toolRequest('GET','/imagine/conversations');
 assert.equal(after.status,200,after.text);assert.equal(after.value.data.workspace.conversations[0].messages[1].content,'Picture deleted');
 assert.equal(after.value.data.workspace.conversations[0].messages[1].personalImageId,undefined);
 const retry=await a.toolRequest('POST','/imagine/images/delete',{id,expectedRevision:now.revision});assert.equal(retry.status,200,retry.text);assert.equal(retry.value.data.removed,false);
 await policy(null);assert.equal(row().storageLimitMb,null);
 assert.equal(f.identity.snapshot()!.schemaVersion,8);
 await f.restart();await a.login();
 assert.equal((await a.toolRequest('GET','/imagine')).value.data.images.some((picture:{id:string})=>picture.id===id),false);
 assert.equal((await a.toolRequest('GET','/imagine/conversations')).value.data.workspace.conversations[0].messages[1].content,'Picture deleted');
});
