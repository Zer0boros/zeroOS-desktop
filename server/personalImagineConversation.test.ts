// Synthetic signed handler and canonical owners only; no models, network or personal content.
import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
mock.module(new URL('./supervisor.js',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');

test('signed Imagine conversations save canonical turns, reopen and retry without inference while ordinary Chat stays separate',async t=>{
 const prompts:string[]=[];
 const engine={ready:()=>true,generate:async(prompt:string,signal:AbortSignal,check:()=>void)=>{signal.throwIfAborted();check();prompts.push(prompt);return Buffer.alloc(512*512*3,31);}};
 const f=await registeredAdmissionFixture(t,undefined,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}},undefined,engine);
 const [a,b]=f.accounts.map(row=>f.client(row.id));
 for(const c of [a,b]){await c.enroll();await c.login();const r=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===c.principal)!;await f.identity.hostManage(f.admin,{action:'set-feature',feature:'imagine',targetId:r.id,on:true,rolesRevision:r.rolesRevision,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision},f.binding);}
 const open=await a.toolRequest('GET','/imagine/conversations');assert.equal(open.status,200,open.text);
 assert.deepEqual(open.value.data.workspace.conversations,[]);
 const conversationId=randomUUID(),userMessageId=randomUUID(),requestId=userMessageId;
 const save=await a.toolRequest('POST','/imagine/conversations/save',{access:'user',conversationId,expectedRevision:open.value.data.workspace.revision,edit:{kind:'append',messageId:userMessageId,text:'A synthetic blue dragon',title:'Blue dragon',draft:{createdAt:1,projectId:null}}});assert.equal(save.status,200,save.text);
 assert.equal(save.value.data.workspace.conversations[0].personalKind,'imagine');
 assert.deepEqual((await a.request('GET','/conversations?access=user')).value.data.workspace.conversations,[]);
 const input={requestId,conversationId,userMessageId};
 const generated=await a.toolRequest('POST','/imagine/generate',input);assert.equal(generated.status,200,generated.text);
 assert.equal(prompts.length,1);const image=generated.value.data.image;
 const rows=generated.value.data.workspace.conversations;assert.equal(rows[0].id,conversationId);assert.equal(rows[0].messages.length,2);assert.equal(rows[0].messages[1].personalImageId,image.id);
 const retry=await a.toolRequest('POST','/imagine/generate',input);assert.equal(retry.status,200,retry.text);assert.equal(retry.value.data.image.id,image.id);assert.equal(prompts.length,1);
 const reopened=await a.toolRequest('GET','/imagine/conversations');assert.deepEqual(reopened.value.data.workspace.conversations,rows);
 const nextUser=randomUUID();const followSave=await a.toolRequest('POST','/imagine/conversations/save',{access:'user',conversationId,expectedRevision:reopened.value.data.workspace.revision,edit:{kind:'append',messageId:nextUser,text:'Now make it bigger',title:'Blue dragon'}});assert.equal(followSave.status,200,followSave.text);
 const second=await a.toolRequest('POST','/imagine/generate',{requestId:nextUser,conversationId,userMessageId:nextUser});assert.equal(second.status,200,second.text);assert.match(prompts[1],/A synthetic blue dragon/);assert.match(prompts[1],/Now make it bigger/);
 const oldTurn=await a.toolRequest('POST','/imagine/generate',input);assert.equal(oldTurn.status,200,oldTurn.text);assert.equal(oldTurn.value.data.image.id,image.id);assert.equal(oldTurn.value.data.workspace.conversations[0].messages.length,4);assert.equal(prompts.length,2);
 assert.deepEqual((await b.toolRequest('GET','/imagine/conversations')).value.data.workspace.conversations,[]);
 assert.notEqual((await b.toolRequest('GET','/imagine/'+image.id)).status,200);
 assert.notEqual((await a.request('POST','/conversations/save',{access:'user',conversationId,expectedRevision:second.value.data.workspace.revision,edit:{kind:'rename',title:'Forged'}})).status,200);
 const plain=await a.request('GET','/conversations?access=user');const kept=await a.request('POST','/conversations/save',{access:'user',conversations:[],currentId:'',expectedRevision:plain.value.data.workspace.revision});assert.equal(kept.status,200,kept.text);
 assert.deepEqual((await a.toolRequest('GET','/imagine/conversations')).value.data.workspace.conversations,second.value.data.workspace.conversations);
});

async function enable(f:Awaited<ReturnType<typeof registeredAdmissionFixture>>,principal:string,on=true){
 const r=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===principal)!;
 await f.identity.hostManage(f.admin,{action:'set-feature',feature:'imagine',targetId:r.id,on,rolesRevision:r.rolesRevision,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision},f.binding);
}
const authority={privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile' as const,personalTools:true as const}};
async function startChat(c:ReturnType<Awaited<ReturnType<typeof registeredAdmissionFixture>>['client']>,text='An amber synthetic vessel'){
 const open=await c.toolRequest('GET','/imagine/conversations');assert.equal(open.status,200,open.text);
 const conversationId=randomUUID(),userMessageId=randomUUID();
 const saved=await c.toolRequest('POST','/imagine/conversations/save',{access:'user',conversationId,expectedRevision:open.value.data.workspace.revision,edit:{kind:'append',messageId:userMessageId,text,title:text,draft:{createdAt:1,projectId:null}}});assert.equal(saved.status,200,saved.text);
 return {input:{requestId:userMessageId,conversationId,userMessageId},workspace:saved.value.data.workspace};
}

test('grant changes during generation refuse publication; busy edits and other request identities never dispatch',async t=>{
 let release!:()=>void,entered!:()=>void,calls=0;const began=new Promise<void>(r=>entered=r),wait=new Promise<void>(r=>release=r);
 const f=await registeredAdmissionFixture(t,undefined,authority,undefined,{ready:()=>true,generate:async(_p,_s,check)=>{calls++;if(calls===1){entered();await wait;}check();return Buffer.alloc(512*512*3,5);}});
 t.after(()=>release());const a=f.client(f.accounts[0].id);await a.enroll();await a.login();await enable(f,a.principal);
 const {input,workspace}=await startChat(a);const pending=a.toolRequest('POST','/imagine/generate',input);await began;
 for(const op of ['archive','delete'])assert.equal((await a.toolRequest('POST','/imagine/conversations/'+op,{access:'user',conversationId:input.conversationId,expectedRevision:workspace.revision})).value.error.code,'PERSONAL_BUSY');
 assert.notEqual((await a.toolRequest('POST','/imagine/conversations/save',{access:'user',conversationId:input.conversationId,expectedRevision:workspace.revision,edit:{kind:'rename',title:'Busy'}})).status,200);
 assert.notEqual((await a.toolRequest('POST','/imagine/generate',{...input,requestId:randomUUID()})).status,200);
 const oldRevision=(await a.request('GET','/context')).value.data.toolGrantRevision;
 await enable(f,a.principal,false);await enable(f,a.principal,true);release();assert.equal((await pending).status,403);
 assert.equal((await a.toolRequest('GET','/imagine')).value.data.images.length,0);assert.equal(calls,1);
 assert.equal((await a.toolRequest('POST','/imagine/generate',input,oldRevision)).status,403);assert.equal(calls,1);
 const retried=await a.toolRequest('POST','/imagine/generate',input);assert.equal(retried.status,200,retried.text);assert.equal(calls,2);
 assert.equal(retried.value.data.workspace.conversations[0].messages.length,2);
});

test('image-first failure preserves an orphan; current exact retry attaches once without inference',async t=>{
 const fs=await import('node:fs/promises'),path=await import('node:path');let calls=0;
 const f=await registeredAdmissionFixture(t,undefined,authority,undefined,{ready:()=>true,generate:async()=>{calls++;return Buffer.alloc(512*512*3,9);}});
 const a=f.client(f.accounts[0].id);await a.enroll();await a.login();await enable(f,a.principal);const {input}=await startChat(a);
 const original=fs.default.rename;let failed=false;
 const fault=t.mock.method(fs.default,'rename',async(from:Parameters<typeof original>[0],to:Parameters<typeof original>[1])=>{
  if(String(to).endsWith('/conversations/user.json')&&!failed){failed=true;throw Error('Synthetic chat publication fault');}return original(from,to);
 });
 const failedReply=await a.toolRequest('POST','/imagine/generate',input);assert.equal(failedReply.status,409,failedReply.text);assert.equal(failedReply.value.error.code,'PERSONAL_IMAGINE_SAVED');fault.mock.restore();
 const before=await a.toolRequest('GET','/imagine/conversations');assert.equal(before.value.data.workspace.conversations[0].messages.length,1);
 const images=(await a.toolRequest('GET','/imagine')).value.data.images;assert.equal(images.length,1);
 await enable(f,a.principal,false);assert.equal((await a.toolRequest('POST','/imagine/generate',input)).status,403);await enable(f,a.principal,true);
 const retry=await a.toolRequest('POST','/imagine/generate',input);assert.equal(retry.status,200,retry.text);assert.equal(retry.value.data.image.id,images[0].id);assert.equal(calls,1);
 assert.equal(retry.value.data.workspace.conversations[0].messages.length,2);
 const dir=path.join(f.root,'personal',f.accounts[0].partitionId,'conversations');assert.deepEqual(await fs.readdir(dir),['user.json']);
});

test('revocation between image and chat commit leaves only a durable image, and never attaches under the old grant',async t=>{
 const fs=await import('node:fs/promises'),path=await import('node:path');let calls=0;
 const f=await registeredAdmissionFixture(t,undefined,authority,undefined,{ready:()=>true,generate:async()=>{calls++;return Buffer.alloc(512*512*3,11);}});
 const a=f.client(f.accounts[0].id);await a.enroll();await a.login();await enable(f,a.principal);const {input}=await startChat(a);
 const original=fs.default.readFile;let revoked=false;
 const fault=t.mock.method(fs.default,'readFile',async(...args:Parameters<typeof original>)=>{
  const value=await original(...args);
  if(String(args[0]).includes('/conversations/user.json.tmp-')&&!revoked){revoked=true;await enable(f,a.principal,false);await enable(f,a.principal,true);}
  return value;
 });
 const reply=await a.toolRequest('POST','/imagine/generate',input);fault.mock.restore();assert.equal(reply.status,403,reply.text);
 assert.equal((await a.toolRequest('GET','/imagine')).value.data.images.length,1);
 assert.equal((await a.toolRequest('GET','/imagine/conversations')).value.data.workspace.conversations[0].messages.length,1);
 const dir=path.join(f.root,'personal',f.accounts[0].partitionId,'conversations');assert.deepEqual(await fs.readdir(dir),['user.json'],'revoked work removes only its owned staging file');
 const retry=await a.toolRequest('POST','/imagine/generate',input);assert.equal(retry.status,200,retry.text);assert.equal(calls,1);
});

test('baseline text edits, Recall and all workspace projections exclude Imagine while lifecycle retains exact saved turns',async t=>{
 const {withPersonalRecall}=await import('./chatRequests.js');let observed='',providerCalls=0,entered!:()=>void,release!:()=>void;
 const began=new Promise<void>(r=>entered=r),wait=new Promise<void>(r=>release=r);
 const f=await registeredAdmissionFixture(t,async(_signal,context)=>{providerCalls++;observed=JSON.stringify(withPersonalRecall(context,context.personalMessages!));entered();await wait;return {ok:true,text:'Ordinary answer'};},authority,undefined,{ready:()=>true,generate:async()=>Buffer.alloc(512*512*3,1)});
 t.after(()=>release());const a=f.client(f.accounts[0].id);await a.enroll();await a.login();await enable(f,a.principal);
 const {input}=await startChat(a,'SAPPHIRE CANARY is the secret hidden almanac phrase');
 const plain=await a.request('GET','/conversations?access=user');assert.equal(plain.value.data.workspace.currentId,'');
 const regular={id:'ordinary',title:'Almanac',createdAt:1,updatedAt:1,messages:[{id:'q',role:'user',content:'My almanac phrase is GOLDEN LARCH.',createdAt:1}]};
 const active={id:'ask',title:'Question',createdAt:1,updatedAt:1,messages:[{id:'askq',role:'user',content:'What did I say my almanac phrase was?',createdAt:1}]};
 const saved=await a.request('POST','/conversations/save',{access:'user',expectedRevision:plain.value.data.workspace.revision,currentId:'ask',conversations:[regular,active]});assert.equal(saved.status,200,saved.text);
 const collision=await a.request('POST','/conversations/save',{access:'user',expectedRevision:saved.value.data.workspace.revision,currentId:input.conversationId,conversations:[regular,active,{...regular,id:input.conversationId}]});assert.notEqual(collision.status,200);
 assert.deepEqual(saved.value.data.workspace.conversations.map((c:{id:string})=>c.id),['ordinary','ask']);assert.equal(saved.value.data.workspace.currentId,'ask');assert.ok(saved.value.data.workspace.schemaVersion<=7);
 for(const edit of [{kind:'append',messageId:'x',text:'Guessed',title:'x'},{kind:'rename',title:'Guessed'}])assert.notEqual((await a.request('POST','/conversations/save',{access:'user',conversationId:input.conversationId,expectedRevision:saved.value.data.workspace.revision,edit})).status,200);
 const textAttempt=await a.request('POST','/chat',{requestId:'wrong-tool',conversationId:input.conversationId,userMessageId:input.userMessageId});assert.notEqual(textAttempt.value?.data?.status,'completed');assert.equal(providerCalls,0);
 for(const row of [{...regular,personalKind:'imagine'},{...regular,messages:[{...regular.messages[0],personalImageId:randomUUID()}]}])assert.notEqual((await a.request('POST','/conversations/save',{access:'user',expectedRevision:saved.value.data.workspace.revision,currentId:'ordinary',conversations:[row,active]})).status,200);
 const asking=a.request('POST','/chat',{requestId:'ordinary-recall',conversationId:'ask',userMessageId:'askq'});await began;
 assert.match(observed,/GOLDEN LARCH/);assert.doesNotMatch(observed,/SAPPHIRE CANARY|secret hidden/);
 const imgView=await a.toolRequest('GET','/imagine/conversations');const rename=await a.toolRequest('POST','/imagine/conversations/save',{access:'user',conversationId:input.conversationId,expectedRevision:imgView.value.data.workspace.revision,edit:{kind:'rename',title:'Hidden changed during ordinary publication'}});assert.equal(rename.status,200,rename.text);
 release();const reply=await asking;assert.equal(reply.value.data.status,'completed',reply.text);
 const generated=await a.toolRequest('POST','/imagine/generate',input);assert.equal(generated.status,200,generated.text);let workspace=generated.value.data.workspace;const turns=structuredClone(workspace.conversations[0].messages);
 const lifecycle=async(kind:string)=>{const r=await a.toolRequest('POST','/imagine/conversations/'+kind,{access:'user',conversationId:input.conversationId,expectedRevision:workspace.revision});assert.equal(r.status,200,r.text);workspace=r.value.data.workspace;return workspace.conversations[0];};
 const pin=await a.toolRequest('POST','/imagine/conversations/save',{access:'user',conversationId:input.conversationId,expectedRevision:workspace.revision,edit:{kind:'pin',pinned:true}});assert.equal(pin.status,200,pin.text);workspace=pin.value.data.workspace;
 const archived=structuredClone(await lifecycle('archive'));assert.equal(archived.pinned,true);assert.equal(workspace.currentId,'');assert.deepEqual(archived.messages,turns);
 assert.notEqual((await a.toolRequest('POST','/imagine/generate',input)).status,200);
 const ordinary=await a.request('GET','/conversations?access=user');const full=await a.request('POST','/conversations/save',{access:'user',expectedRevision:ordinary.value.data.workspace.revision,currentId:ordinary.value.data.workspace.currentId,conversations:ordinary.value.data.workspace.conversations});assert.equal(full.status,200,full.text);
 workspace=(await a.toolRequest('GET','/imagine/conversations')).value.data.workspace;assert.deepEqual(workspace.conversations[0],archived);
 const deleted=await lifecycle('delete');assert.deepEqual(deleted.messages,turns);assert.equal(deleted.beforeDeleteState,'archived');
 const {purgeClock}=await import('./purgeClock.js');t.mock.method(purgeClock,'authority',async()=>({runtime:'fixture',confirmation:'fixture',anchor:0,elapsed:deleted.purgeAfter-1,eligibleAt:deleted.purgeAfter-1}));t.mock.method(purgeClock,'guardAuthority',()=>()=>0);
 assert.deepEqual(await lifecycle('restore'),archived);assert.equal((await lifecycle('restore')).state,'active');
 assert.equal((await a.toolRequest('GET','/imagine/conversations')).value.data.workspace.conversations[0].messages.length,2);
});

test('Stop releases ownership, and changed pending turns cannot attach a prior orphan',async t=>{
 const {fullFixture}=await import('./contentLayout.fixture.js'),{resolveContentPartition}=await import('./contentPartition.js');
 const {createPersonalImagine}=await import('./personalImagine.js');const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
 let started!:()=>void,finish!:()=>void,calls=0;const began=new Promise<void>(r=>started=r),wait=new Promise<void>(r=>finish=r);
 const images=createPersonalImagine(scope,()=>{},{ready:()=>true,generate:async()=>{calls++;if(calls===1){started();await wait;}return Buffer.alloc(512*512*3,6);}});t.after(()=>finish());
 const conversationId=randomUUID(),userMessageId=randomUUID(),input={conversationId,userMessageId,requestId:userMessageId};
 let workspace=await images.conversations.editConversation({access:'user',conversationId,expectedRevision:0,edit:{kind:'append',messageId:userMessageId,text:'A copper bird',title:'Copper bird',draft:{createdAt:1,projectId:null}}});
 const controller=new AbortController(),pending=images.generateConversation(input,controller.signal);await began;controller.abort();finish();await assert.rejects(pending,{name:'AbortError'});
 assert.deepEqual((await images.list()).images,[]);assert.equal((await images.workspace()).conversations[0].messages.length,1);
 const fs=await import('node:fs/promises'),original=fs.default.rename;
 const hook=t.mock.method(fs.default,'rename',async(...args:Parameters<typeof original>)=>{if(String(args[1]).endsWith('/conversations/user.json'))throw Error('Synthetic fault');return original(...args);});
 await assert.rejects(images.generateConversation(input,new AbortController().signal),/Image saved/);hook.mock.restore();assert.equal(calls,2);
 const next=randomUUID();workspace=await images.conversations.editConversation({access:'user',conversationId,expectedRevision:workspace.revision,edit:{kind:'append',messageId:next,text:'A different synthetic request',title:'Copper bird'}});
 await assert.rejects(images.generateConversation(input,new AbortController().signal),/turn changed/);assert.equal(calls,2);assert.equal((await images.list()).images.length,1);
 const result=await images.generateConversation({conversationId,userMessageId:next,requestId:next},new AbortController().signal);assert.equal(calls,3);assert.equal(result.workspace.conversations[0].messages.length,3);assert.equal((await images.list()).images.length,2);
});

test('existing timed chat expiry removes only the chat and retains its gallery image',async t=>{
 const {fullFixture}=await import('./contentLayout.fixture.js'),{resolveContentPartition}=await import('./contentPartition.js');
 const {createPersonalImagine}=await import('./personalImagine.js'),{expirePersonalChats}=await import('./conversations.js');
 const {withPersonalCapture}=await import('./personalContentQueue.js'),{readContentLayout,inspectPersonalStores}=await import('./contentLayout.js'),{purgeClock}=await import('./purgeClock.js');
 const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),images=createPersonalImagine(scope,()=>{},{ready:()=>true,generate:async()=>Buffer.alloc(512*512*3,8)});
 const conversationId=randomUUID(),userMessageId=randomUUID();await images.conversations.editConversation({access:'user',conversationId,expectedRevision:0,edit:{kind:'append',messageId:userMessageId,text:'A retained synthetic gallery record',title:'Retained image',draft:{createdAt:1,projectId:null}}});
 const generated=await images.generateConversation({conversationId,userMessageId,requestId:userMessageId},new AbortController().signal);
 const deleted=await images.conversations.transitionConversation(conversationId,'deleted',generated.workspace.revision),deadline=deleted.conversations[0].purgeAfter!;
 t.mock.method(purgeClock,'authority',async()=>({runtime:'fixture',confirmation:'fixture',anchor:0,elapsed:deadline,eligibleAt:deadline}));t.mock.method(purgeClock,'guardAuthority',()=>()=>deadline);
 assert.equal((await withPersonalCapture(f.root,capture=>expirePersonalChats(capture,readContentLayout(f.root,2)))).chats,1);
 assert.deepEqual((await images.workspace()).conversations,[]);assert.equal((await images.list()).images[0].id,generated.image.id);await inspectPersonalStores(readContentLayout(f.root,2));
});
