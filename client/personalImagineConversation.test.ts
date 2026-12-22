import test from 'node:test';
import assert from 'node:assert/strict';
import {ImagineConversationController,imagineWorkspace,ImagePreviewBytes} from '../personal/ui/personalImagineClient';
import {PersonalClient,PersonalRequestError} from './personalClient';
import {clientForToolGrant} from '../personal/ui/sharedPresentation';
import {deferred} from './phase2dUiHarness';
import type {PersonalImagineWorkspace,PersonalImage} from '../shared/contracts/personalImagine';

const origin='https://zeroos.home.arpa';
test('preview byte reads deduplicate and bound active work; retirement drops queued and late results',async()=>{
 const cache=new ImagePreviewBytes(()=>true),first=deferred<Blob>(),second=deferred<Blob>();
 const reads:string[]=[];
 const one=cache.load('one',()=>{reads.push('one');return first.promise;});
 assert.equal(cache.load('one',()=>assert.fail('duplicate read')),one);
 const two=cache.load('two',()=>{reads.push('two');return second.promise;});
 const queued=cache.load('queued',async()=>{reads.push('queued');return new Blob(['wrong']);});
 await new Promise<void>(r=>setImmediate(r));assert.deepEqual(reads,['one','two']);
 cache.clear();assert.equal(await queued,null);
 const next=cache.load('next',async()=>{reads.push('next');return new Blob(['fresh']);});
 await new Promise<void>(r=>setImmediate(r));assert.deepEqual(reads,['one','two'],'retired active reads still count toward the limit');
 first.resolve(new Blob(['old']));assert.equal(await one,null);
 assert.equal(await (await next)!.text(),'fresh');assert.equal(cache.get('one'),undefined);
 second.resolve(new Blob(['old']));assert.equal(await two,null);
 cache.close();assert.equal(cache.get('next'),undefined);assert.equal(await cache.load('closed',()=>assert.fail('closed cache')),null);
});

test('preview cache checks access at dispatch and completion, retries failures and never crosses owners',async()=>{
 let allowed=true;const cache=new ImagePreviewBytes(()=>allowed);
 const notStarted=cache.load('retired',async()=>assert.fail('retired before dispatch'));
 allowed=false;assert.equal(await notStarted,null);
 allowed=true;await assert.rejects(cache.load('failure',async()=>{throw Error('read failed');}),/read failed/);
 const blob=new Blob(['valid']);assert.equal(await cache.load('failure',async()=>blob),blob);
 const other=new ImagePreviewBytes(()=>true);assert.equal(other.get('failure'),undefined);
 const waiting=deferred<Blob>(),late=cache.load('late',()=>waiting.promise);
 await new Promise<void>(r=>setImmediate(r));allowed=false;waiting.resolve(blob);assert.equal(await late,null);assert.equal(cache.get('failure'),undefined);
 cache.close();other.close();
});

test('preview cache evicts least recently used entries at both entry and byte bounds',async()=>{
 const cache=new ImagePreviewBytes(()=>true);
 for(let i=0;i<16;i++)await cache.load(String(i),async()=>new Blob(['small']));
 assert.ok(cache.get('0'));await cache.load('16',async()=>new Blob(['small']));
 assert.equal(cache.get('1'),undefined);assert.ok(cache.get('0'));
 cache.clear();const megabyte=new Uint8Array(1024*1024);
 for(let i=0;i<9;i++)await cache.load(String(i),async()=>new Blob([megabyte,megabyte]));
 assert.equal(cache.get('0'),undefined);assert.ok(cache.get('1'));assert.ok(cache.get('8'));
 cache.close();
});

const empty = ():PersonalImagineWorkspace => ({schemaVersion:9,access:'user',revision:0,currentId:'',conversations:[],savedAt:0});
function fixture() {
 const workspace=empty();const images:PersonalImage[]=[],calls:{path:string;body:any;proof:string|null}[]=[];
 const fetcher:typeof fetch=async(url,init)=>{
  const target=new URL(String(url)),path=target.pathname,body=init?.body?JSON.parse(String(init.body)):null;
  const proof=new Headers(init?.headers).get('x-zeroos-proof');assert.ok(proof);assert.equal(target.search,'?grant=3');calls.push({path,body,proof});
  if(path==='/imagine')return Response.json({ok:true,data:{images,canGenerate:true}});
  if(path==='/imagine/conversations')return Response.json({ok:true,data:{workspace}});
  const image=images.find(image=>path==='/imagine/'+image.id);
  if(image){const bytes=Buffer.alloc(33);bytes.writeUInt32BE(0x89504e47,0);bytes.writeUInt32BE(0x0d0a1a0a,4);bytes.writeUInt32BE(13,8);bytes.write('IHDR',12);bytes.writeUInt32BE(512,16);bytes.writeUInt32BE(512,20);return Response.json({ok:true,data:{...image,mediaType:'image/png',contentBase64:bytes.toString('base64')}});}
  assert.equal(body.access??'user','user');
  if(path==='/imagine/conversations/save'){
   assert.equal(body.expectedRevision,workspace.revision);
   let row=workspace.conversations.find(row=>row.id===body.conversationId);
   if(!row){assert.equal(body.edit.kind,'append');assert.equal(body.edit.draft.projectId,null);row={id:body.conversationId,title:body.edit.title,createdAt:1,updatedAt:1,personalKind:'imagine',messages:[]};workspace.conversations.push(row);}
   if(body.edit.kind==='append')row.messages.push({id:body.edit.messageId,role:'user',content:body.edit.text,createdAt:1});
   if(body.edit.kind==='rename')row.title=body.edit.title;
   if(body.edit.kind==='pin')row.pinned=body.edit.pinned;
   workspace.revision++;workspace.currentId=row.id;
   return Response.json({ok:true,data:{workspace}});
  }
  if(path==='/imagine/generate'){
   assert.deepEqual(Object.keys(body).sort(),['conversationId','requestId','userMessageId']);assert.equal(body.requestId,body.userMessageId);
   const row=workspace.conversations.find(row=>row.id===body.conversationId)!;
   const question=row.messages.find(message=>message.id===body.userMessageId)!;
   const image:PersonalImage={id:crypto.randomUUID(),prompt:question.content,createdAt:1,width:512,height:512,sizeBytes:33};images.push(image);
   row.messages.push({id:crypto.randomUUID(),role:'assistant',content:'Image created.',personalImageId:image.id,createdAt:1});workspace.revision++;
   return Response.json({ok:true,data:{image,workspace}});
  }
  if(['/imagine/conversations/archive','/imagine/conversations/delete','/imagine/conversations/restore'].includes(path)){
   assert.equal(body.expectedRevision,workspace.revision);const row=workspace.conversations.find(row=>row.id===body.conversationId)!;
   row.state=path.endsWith('archive')?'archived':path.endsWith('delete')?'deleted':'active';workspace.revision++;
   return Response.json({ok:true,data:{workspace}});
  }
  assert.fail('Unexpected '+path);
 };
 return {fetcher,calls,images,get workspace(){return workspace;}};
}
async function signed(fetcher:typeof fetch){
 const client=new PersonalClient(fetcher,origin);
 await client.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']));client.acceptSession('s_abcdefghijkl');return client;
}

/** Waits for the controller to publish a state where ready() holds. A bounded setImmediate poll is not enough: the
 * preview read signs its request (async WebCrypto) before the fetcher records it, so a poll could give up first and
 * snapshot a read count that the still-pending read later changes. Fails, rather than hangs, if nothing is published. */
function published(c:ImagineConversationController,ready:()=>boolean,label:string){
 if(ready())return Promise.resolve();
 return new Promise<void>((resolve,reject)=>{
  const timer=setTimeout(()=>{off();reject(Error('Never published: '+label));},5000);
  const off=c.subscribe(()=>{if(ready()){clearTimeout(timer);off();resolve();}});
 });
}

test('actual signed Imagine client saves stable chats, follows up canonically, reopens and applies own-chat actions',async()=>{
 const f=fixture(),client=await signed(f.fetcher),scope=clientForToolGrant(client,3);
 const c=new ImagineConversationController(scope,()=>true,error=>assert.fail(String(error)));
 await c.refresh();c.newChat();c.newChat();assert.equal(f.workspace.conversations.length,0);
 c.setDraft('A blue bird');await c.send();
 const id=c.snapshot().selected!;assert.equal(f.workspace.conversations.length,1);assert.equal(c.row()?.title,'A blue bird');
 c.setDraft('Make it larger');await c.send();assert.equal(f.workspace.conversations.length,1);assert.equal(c.row()?.messages.length,4);
 await c.edit(id,{kind:'pin',pinned:true});await c.edit(id,{kind:'rename',title:'Bird'});
 for(const action of ['archive','restore','delete'] as const)await c.lifecycle(id,action);
 // 69169 C3: Delete ends the selection (fresh epoch); Restore brings the chat back and the user reopens it.
 assert.equal(c.snapshot().selected,null);assert.equal(c.row(),undefined);
 await c.lifecycle(id,'restore');assert.equal(c.snapshot().selected,null,'restore never reselects on its own');c.select(id);
 assert.equal(c.row()?.messages.length,4);assert.equal(c.row()?.pinned,true);
 c.dispose();const reopened=new ImagineConversationController(scope,()=>true,error=>assert.fail(String(error)));await reopened.refresh();reopened.select(id);
 assert.equal(reopened.row()?.title,'Bird');assert.equal(reopened.row()?.messages.length,4);
 assert.ok(f.calls.every(call=>call.path.startsWith('/imagine')));reopened.dispose();
});

test('follow-up append retains the prior verified preview through pending generation and retryable failure',async t=>{
 const revoked:string[]=[];t.mock.method(URL,'revokeObjectURL',(url:string)=>revoked.push(url));
 const f=fixture(),entered=deferred<void>(),release=deferred<void>();let hold=false;
 const client=await signed(async(url,init)=>{
  if(hold&&String(url).includes('/imagine/generate')){entered.resolve();await release.promise;return Response.json({ok:false,error:{code:'PERSONAL_IMAGINE_SAVED'}},{status:409});}
  return f.fetcher(url,init);
 });
 const c=new ImagineConversationController(clientForToolGrant(client,3),()=>true,()=>{});
 await c.refresh();c.setVisible(true);c.setDraft('First image');await c.send();
 const image=f.images[0],url=c.imageSource(image.id);assert.ok(url);
 hold=true;c.setDraft('Follow-up');const pending=c.send();await entered.promise;
 try{
 assert.equal(c.row()?.messages.length,3,'pending user turn is visible');
 assert.equal(c.imageSource(image.id),url,'prior confirmed image remains visible during generation');
 assert.equal(revoked.includes(url),false);
 release.resolve();await pending;assert.equal(c.imageSource(image.id),url,'recoverable failure retains prior preview');
 hold=false;await c.retry();assert.equal(c.row()?.messages.length,4);assert.equal(c.imageSource(image.id),url);
 c.setVisible(false);assert.ok(revoked.includes(url));
 }finally{release.resolve();await pending;c.dispose();}
});

test('a reused image ID with changed validated metadata or reference cannot retain its old URL',async t=>{
 const revoked:string[]=[];t.mock.method(URL,'revokeObjectURL',(url:string)=>revoked.push(url));
 const f=fixture(),client=await signed(f.fetcher),c=new ImagineConversationController(clientForToolGrant(client,3),()=>true,error=>assert.fail(String(error)));
 t.after(()=>c.dispose());await c.refresh();c.setVisible(true);c.setDraft('Original');await c.send();
 const image=f.images[0],first=c.imageSource(image.id)!;assert.ok(first);
 image.prompt='Changed metadata';await c.refresh();const second=c.imageSource(image.id)!;
 assert.ok(revoked.includes(first));assert.ok(second);assert.notEqual(second,first);
 f.workspace.conversations[0].messages[1].id='different-reference';await c.refresh();
 assert.ok(revoked.includes(second));assert.notEqual(c.imageSource(image.id),second);
 c.dispose();assert.deepEqual(c.snapshot().images,{});
});

test('reselecting the current chat after opening a legacy image restores chat previews without rereading them',async()=>{
 const f=fixture(),client=await signed(f.fetcher),c=new ImagineConversationController(clientForToolGrant(client,3),()=>true,error=>assert.fail(String(error)));
 try{
  await c.refresh();c.setVisible(true);c.setDraft('Current chat image');await c.send();
  const id=c.snapshot().selected!,image=f.images[0];assert.ok(c.imageSource(image.id));
  const legacy={...image,id:crypto.randomUUID(),prompt:'Legacy image'};f.images.push(legacy);await c.refresh();
  c.select(null);c.select(id);await published(c,()=>!!c.imageSource(image.id),'reselected chat preview');
  const chatReads=f.calls.filter(call=>call.path==='/imagine/'+image.id).length;
  await c.openLegacyImage(legacy);assert.ok(c.imageSource(legacy.id));assert.equal(c.imageSource(image.id),undefined);
  c.select(id);await published(c,()=>!!c.imageSource(image.id),'restored chat preview');
  assert.ok(c.imageSource(image.id),'current chat previews return');assert.equal(c.imageSource(legacy.id),undefined);
  assert.equal(f.calls.filter(call=>call.path==='/imagine/'+image.id).length,chatReads,'the validated chat bytes are reused');
 }finally{c.dispose();}
});

test('explicit Imagine New is empty after typing and never saves an empty conversation',async()=>{
 const f=fixture(),client=await signed(f.fetcher),c=new ImagineConversationController(clientForToolGrant(client,3),()=>true,error=>assert.fail(String(error)));
 try{await c.refresh();c.setDraft('Unsent view only');c.newChat();assert.equal(c.snapshot().draft,'');const id=c.transient().newDraft.id;c.newChat();assert.equal(c.transient().newDraft.id,id);assert.equal(f.workspace.conversations.length,0);assert.ok(f.calls.every(call=>call.body===null));}finally{c.dispose();}
});

test('unconfirmed saved image request retries exact canonical turn after controller reopen, without appending another user message',async()=>{
 const f=fixture();let failed=false;
 const client=await signed(async(url,init)=>{
  if(String(url).includes('/imagine/generate')&&!failed){failed=true;throw Error('lost response');}
  return f.fetcher(url,init);
 });
 const scope=clientForToolGrant(client,3),errors:unknown[]=[];
 const c=new ImagineConversationController(scope,()=>true,error=>errors.push(error));await c.refresh();c.setDraft('A bird');await c.send();
 const id=f.workspace.conversations[0].id,turn=f.workspace.conversations[0].messages[0].id;
 assert.equal(errors.length,1);c.dispose();
 const reopened=new ImagineConversationController(scope,()=>true,error=>assert.fail(String(error)));await reopened.refresh();reopened.select(id);await reopened.retry();
 assert.equal(reopened.row()?.messages.length,2);
 const request=f.calls.find(call=>call.path==='/imagine/generate')!.body;assert.equal(request.requestId,turn);assert.equal(request.userMessageId,turn);
 reopened.dispose();
});

test('a refused or retired grant clears private state and a delayed result cannot populate its successor',async()=>{
 const f=fixture(),client=await signed(f.fetcher);let admitted=true;
 const c=new ImagineConversationController(clientForToolGrant(client,3),()=>admitted,()=>{});await c.refresh();c.setDraft('private words');
 const d=deferred<any>();const late=new ImagineConversationController({read:()=>d.promise,write:async()=>{}},()=>admitted,()=>assert.fail('late response'));
 const loading=late.refresh();admitted=false;late.dispose();d.resolve({workspace:empty(),images:[],canGenerate:true});await loading;
 assert.equal(late.snapshot().workspace,null);assert.equal(late.snapshot().draft,'');c.dispose();assert.equal(c.snapshot().draft,'');
});

test('explicit Stop propagates only its owned AbortSignal and leaves the signed session valid',async()=>{
 const entered=deferred<void>();let observed:AbortSignal|undefined;
 const client=await signed(async(_url,init)=>{observed=init!.signal!;entered.resolve();return new Promise((_resolve,reject)=>observed!.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));});
 const cancel=new AbortController();const scope=clientForToolGrant(client,3);
 const request=scope.write('/imagine/generate',{requestId:crypto.randomUUID()},'POST',cancel.signal);await entered.promise;cancel.abort();
 await assert.rejects(request,(error:unknown)=>error instanceof PersonalRequestError&&error.kind==='cancelled');assert.equal(observed?.aborted,true);assert.equal(client.signedIn,true);
});

test('Imagine projection rejects plain Chat, foreign-style image URLs and malformed image references',()=>{
 const row={id:'chat',title:'Test',createdAt:1,updatedAt:1,personalKind:'imagine',messages:[{id:'message',role:'assistant',content:'Image',createdAt:1,personalImageId:crypto.randomUUID()}]};
 const workspace={...empty(),conversations:[row]};assert.equal(imagineWorkspace({workspace}).conversations.length,1);
 for(const changed of [{...row,personalKind:undefined},{...row,messages:[{...row.messages[0],personalImageId:'https://other.test/image'}]},{...row,messages:[{...row.messages[0],role:'user'}]}])assert.throws(()=>imagineWorkspace({workspace:{...workspace,conversations:[changed]}}));
});


test('denied image bytes retire the open conversation, gallery, draft and URLs without signing out',async()=>{
 const f=fixture(),refused=deferred<void>();
 const client=await signed(async(url,init)=>/^\/imagine\/[0-9a-f-]+$/.test(new URL(String(url)).pathname)
  ? Response.json({ok:false,code:'PERSONAL_FEATURE_UNAVAILABLE'},{status:403}) : f.fetcher(url,init));
 const c=new ImagineConversationController(clientForToolGrant(client,3),()=>true,()=>refused.resolve());
 await c.refresh();c.setDraft('Private image words');await c.send();c.setDraft('A private follow-up');
 c.setVisible(true);await refused.promise;
 assert.equal(c.snapshot().workspace,null);assert.equal(c.snapshot().gallery,null);assert.equal(c.snapshot().draft,'');assert.deepEqual(c.snapshot().images,{});
 assert.equal(client.signedIn,true);c.dispose();
});

test('background append completion preserves a newer New chat or saved-chat selection and its existing draft',async()=>{
 for(const choose of ['new','other'] as const){
  const f=fixture(),gate=deferred<void>(),writing=deferred<void>();
  const other={id:'other',title:'Other image chat',personalKind:'imagine' as const,createdAt:1,updatedAt:1,messages:[]};f.workspace.conversations.push(other);
  const client=await signed(async(url,init)=>{
   if(String(url).includes('/imagine/conversations/save')){writing.resolve();await gate.promise;}
   return f.fetcher(url,init);
  });
  const c=new ImagineConversationController(clientForToolGrant(client,3),()=>true,error=>assert.fail(String(error)));
  await c.refresh();c.select('other');c.setDraft('Keep this unsent text');c.newChat();c.setDraft('First image');
  const sending=c.send();await writing.promise;
  if(choose==='new')c.newChat();else c.select('other');
  gate.resolve();await sending;
  assert.equal(c.snapshot().selected,choose==='new'?null:'other');
  assert.equal(c.snapshot().draft,choose==='new'?'':'Keep this unsent text');
  assert.equal(f.workspace.conversations.filter(row=>row.messages.length===2).length,1);c.dispose();
 }
});

test('saved-image interruption is an operation result with explicit Retry, not a generic loss of access',async()=>{
 const client=await signed(async()=>Response.json({ok:false,error:{code:'PERSONAL_IMAGINE_SAVED'}},{status:409}));
 await assert.rejects(clientForToolGrant(client,3).write('/imagine/generate',{}),(error:unknown)=>
  error instanceof PersonalRequestError && error.kind==='operation' && error.message.includes('Retry image request'));
 assert.equal(client.signedIn,true);
});


test('an action on another image chat preserves the current draft, including selection changes during the request',async()=>{
 for(const selection of ['same','other','new'] as const){
  const f=fixture(),gate=deferred<void>(),writing=deferred<void>();
  for(const id of ['a','b','c'])f.workspace.conversations.push({id,title:id,personalKind:'imagine',createdAt:1,updatedAt:1,messages:[]});
  const client=await signed(async(url,init)=>{
   if(String(url).includes('/imagine/conversations/archive')){writing.resolve();await gate.promise;}
   return f.fetcher(url,init);
  });
  const c=new ImagineConversationController(clientForToolGrant(client,3),()=>true,error=>assert.fail(String(error)));
  await c.refresh();c.newChat();c.setDraft('New chat draft');c.select('c');c.setDraft('Other saved draft');c.select('a');c.setDraft('Current saved draft');
  const archiving=c.lifecycle('b','archive');await writing.promise;
  if(selection==='other')c.select('c');else if(selection==='new')c.newChat();
  gate.resolve();await archiving;
  assert.equal(c.snapshot().selected,selection==='same'?'a':selection==='other'?'c':null);
  assert.equal(c.snapshot().draft,selection==='same'?'Current saved draft':selection==='other'?'Other saved draft':'','explicit New opens blank; existing saved-chat drafts stay put');
  assert.equal(c.snapshot().workspace?.conversations.find(row=>row.id==='b')?.state,'archived');c.dispose();
 }
});


test('same-authority transient carry waits for fresh rows, preserves unsent text and never restores request or image state',async()=>{
 for(const select of ['saved','new','missing'] as const){
  const f=fixture(),client=await signed(f.fetcher),scope=clientForToolGrant(client,3);
  const old=new ImagineConversationController(scope,()=>true,error=>assert.fail(String(error)));
  await old.refresh();old.setDraft('A blue bird');await old.send();const id=old.row()!.id;
  old.setDraft('Unsent continuation');old.newChat();old.setDraft('Unsent new image');if(select!=='new')old.select(id);
  const carry=old.transient();assert.deepEqual(Object.keys(carry).sort(),['drafts','newDraft','selected']);old.dispose();
  if(select==='missing')f.workspace.conversations=[];
  const next=new ImagineConversationController(scope,()=>true,error=>assert.fail(String(error)));next.retainTransient(carry);
  assert.equal(next.snapshot().workspace,null);assert.equal(next.snapshot().draft,'');
  await next.refresh();assert.equal(next.snapshot().selected,select==='saved'?id:null);
  assert.equal(next.snapshot().draft,select==='saved'?'Unsent continuation':select==='new'?'Unsent new image':'');
  assert.equal(f.calls.filter(call=>call.path==='/imagine/generate').length,1);next.dispose();
 }
});

test('failed fresh read destroys carried drafts, even if access later succeeds',async()=>{
 const f=fixture();let refuse=false;
 const client=await signed(async(url,init)=>refuse?Response.json({ok:false,code:'PERSONAL_FEATURE_UNAVAILABLE'},{status:403}):f.fetcher(url,init));
 const scope=clientForToolGrant(client,3),old=new ImagineConversationController(scope,()=>true,()=>{});
 await old.refresh();old.setDraft('Private unsent');const carry=old.transient();old.dispose();
 const next=new ImagineConversationController(scope,()=>true,()=>{});next.retainTransient(carry);refuse=true;await next.refresh();
 assert.equal(next.snapshot().draft,'');refuse=false;await next.refresh();assert.equal(next.snapshot().draft,'');next.dispose();
});

test('a submitted draft and old generation state never cross a scope replacement',async()=>{
 const f=fixture(),gate=deferred<void>(),writing=deferred<void>();
 const client=await signed(async(url,init)=>{if(String(url).includes('/imagine/conversations/save')){writing.resolve();await gate.promise;}return f.fetcher(url,init);});
 const scope=clientForToolGrant(client,3),old=new ImagineConversationController(scope,()=>true,error=>assert.fail(String(error)));
 await old.refresh();old.setDraft('Submitted image request');const send=old.send();await writing.promise;
 const carry=old.transient();assert.deepEqual(carry.drafts,[]);old.dispose();gate.resolve();await send;
 const next=new ImagineConversationController(scope,()=>true,error=>assert.fail(String(error)));next.retainTransient(carry);await next.refresh();
 assert.equal(next.snapshot().draft,'');assert.equal(next.snapshot().generating,false);assert.equal(f.calls.filter(call=>call.path==='/imagine/generate').length,0);next.dispose();
});

/** 69169 C3 (FIX-LIST E): Retry then Delete must not leave a stale Imagine surface or selection. Synthetic refused job,
 *  stale completion and chat deletion; earlier images and other chats are kept. */
async function twoChats(t:test.TestContext,hook:(url:string)=>Promise<Response|undefined>){
 const revoked:string[]=[];t.mock.method(URL,'revokeObjectURL',(url:string)=>revoked.push(url));
 const f=fixture(),client=await signed(async(url,init)=>(await hook(String(url)))??f.fetcher(url,init));
 const changes:(string|null)[]=[],errors:unknown[]=[];
 const c=new ImagineConversationController(clientForToolGrant(client,3),()=>true,e=>errors.push(e),undefined,id=>changes.push(id));
 t.after(()=>c.dispose());
 await c.refresh();c.setVisible(true);c.setDraft('Keep this chat');await c.send();
 const keep=c.snapshot().selected!,keptImage=f.images[0];assert.ok(c.imageSource(keptImage.id));
 c.newChat();return {f,c,keep,keptImage,revoked,changes,errors};
}
const refused=()=>Response.json({ok:false,error:{code:'PERSONAL_IMAGINE_SAVED'}},{status:409});

test('C3 Retry (refused job) then Delete clears the selection, status and images of that chat with a fresh epoch; other chats stay',async t=>{
 let refuse=false;
 const {f,c,keep,keptImage,changes}=await twoChats(t,async url=>refuse&&url.includes('/imagine/generate')?refused():undefined);
 refuse=true;c.setDraft('Doomed chat');await c.send();const doomed=c.snapshot().selected!;
 assert.match(c.snapshot().status,/Retry image request/);
 await c.retry();assert.match(c.snapshot().status,/Retry image request/,'the retry was refused as well');
 const epoch=c.snapshot().selectionVersion;changes.length=0;
 await c.lifecycle(doomed,'delete');
 assert.equal(c.snapshot().selected,null);assert.equal(c.row(),undefined);assert.equal(c.snapshot().status,'');
 assert.ok(c.snapshot().selectionVersion>epoch,'a fresh selection epoch');assert.deepEqual(changes,[null],'the page hears the selection end once');
 assert.deepEqual(c.snapshot().images,{},'no image of the deleted chat stays on screen');
 refuse=false;await c.retry();assert.equal(f.calls.filter(x=>x.path==='/imagine/generate').length,1,'Retry has nothing to act on after Delete (only the kept chat ever generated)');
 c.select(keep);await c.loadImages();assert.equal(c.row()?.messages.length,2);assert.ok(c.imageSource(keptImage.id),'the earlier image of the other chat is kept');
 assert.equal(c.snapshot().workspace?.conversations.find(r=>r.id===doomed)?.state,'deleted');
});

test('C3 a stale generate completion after the chat was deleted elsewhere never says "Image saved." or reselects it',async t=>{
 let hold=false;const entered=deferred<void>(),release=deferred<void>();let doomedId='';
 const ctx=await twoChats(t,async url=>{
  if(hold&&url.includes('/imagine/generate')){entered.resolve();await release.promise;hold=false;
   ctx2.f.workspace.conversations.find(r=>r.id===doomedId)!.state='deleted';ctx2.f.workspace.revision++;}  // chat deletion lands first
  return undefined;
 });
 const ctx2=ctx,{c,keep,changes}=ctx;
 hold=true;c.setDraft('Late image');const sending=c.send();await entered.promise;doomedId=c.snapshot().selected!;changes.length=0;
 release.resolve();await sending;
 assert.equal(c.snapshot().selected,null);assert.notEqual(c.snapshot().status,'Image saved.');assert.equal(c.snapshot().status,'');
 assert.deepEqual(changes,[null]);assert.deepEqual(c.snapshot().images,{});
 c.select(keep);assert.equal(c.row()?.id,keep,'other chats stay');
});

test('C3 a completion or refusal for a chat the user left writes nothing on the chat now on screen',async t=>{
 for(const outcome of ['saved','refused'] as const){
  let hold=false;const entered=deferred<void>(),release=deferred<void>();
  const {c,keep,errors}=await twoChats(t,async url=>{if(hold&&url.includes('/imagine/generate')){entered.resolve();await release.promise;hold=false;if(outcome==='refused')return refused();}return undefined;});
  hold=true;c.setDraft('Background image');const sending=c.send();await entered.promise;
  c.select(keep);const epoch=c.snapshot().selectionVersion;
  release.resolve();await sending;
  assert.equal(c.snapshot().selected,keep,outcome);assert.equal(c.snapshot().selectionVersion,epoch,'no reselect');
  assert.equal(c.snapshot().status,'',outcome+': no status on the other chat');assert.equal(errors.length,0);
  c.dispose();
 }
});

test('C3 a refresh that finds the selected chat deleted or gone ends the selection once, with a fresh epoch',async t=>{
 for(const kind of ['deleted','gone'] as const){
  const {f,c,keep,changes}=await twoChats(t,async()=>undefined);
  c.select(keep);changes.length=0;const epoch=c.snapshot().selectionVersion;
  if(kind==='deleted')f.workspace.conversations.find(r=>r.id===keep)!.state='deleted';else f.workspace.conversations.splice(0,1);
  await c.refresh();
  assert.equal(c.snapshot().selected,null,kind);assert.ok(c.snapshot().selectionVersion>epoch);assert.deepEqual(changes,[null]);assert.deepEqual(c.snapshot().images,{});
  await c.refresh();assert.deepEqual(changes,[null],'only once');
  c.dispose();
 }
});
