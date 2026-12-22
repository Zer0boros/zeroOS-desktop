/** Actual compiled main, signed client/handler and canonical stores; only passkeys and provider are scripted. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection';
import {ImagineConversationController} from '../personal/ui/personalImagineClient';
mock.module(new URL('../server/supervisor.js',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})}});
const {personalPageFixture}=await import('../server/personalPage.fixture');

async function setup(t:import('node:test').TestContext){
 let synchronize!:()=>Promise<void>,imageCalls=0;
 const f=await personalPageFixture(t,async()=>({ok:true,text:'Scripted ordinary answer',completionReason:'eos'}),{
  authority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true},
  captureSharedHistorySync:callback=>{synchronize=callback;},
  imageEngine:{ready:()=>true,generate:async(_prompt,signal,check)=>{signal.throwIfAborted();check();imageCalls++;return Buffer.alloc(512*512*3,19);}}
 });
 const page=await f.enrolled(),person=await f.f.ensurePerson();
 const role=f.f.identity.hostUsersView(f.f.admin,f.f.binding).people.find(row=>row.id===person.id)!;
 await f.f.identity.hostManage(f.f.admin,{action:'set-feature',targetId:person.id,on:true,feature:'imagine',rolesRevision:role.rolesRevision,accountRevision:role.accountRevision,remoteRevision:role.remoteRevision},f.f.binding);
 page.click(page.node('reload'));await page.wait(()=>!page.node('create-text').disabled);
 page.click(page.node('create-text'));page.row().querySelector('.legacy-draft')!.value='Ordinary original';page.click(page.row().querySelector('.save-text')!);
 await page.wait(()=>page.node('status').textContent==='Text saved.'&&!page.node('create-text').disabled);
 const ordinaryId=page.row().querySelector('.reply-send')!.dataset.replySend;
 const revision=(await f.request('GET','/context')).toolGrantRevision;
 const client={read:(path:string)=>f.request('GET',path+'?grant='+revision),write:(path:string,body:unknown,method='POST')=>f.request(method,path+'?grant='+revision,body)};
 return {f,page,client,ordinaryId,synchronize:()=>synchronize(),get imageCalls(){return imageCalls;}};
}

test('same-tab typed Imagine position restores only its exact freshly permitted row without generation replay',async t=>{
 const s=await setup(t),context=await s.f.request('GET','/context');
 const id=crypto.randomUUID(),before=await s.client.read('/imagine/conversations');
 await s.client.write('/imagine/conversations/save',{access:'user',conversationId:id,expectedRevision:before.workspace.revision,edit:{kind:'append',messageId:crypto.randomUUID(),text:'Unanswered saved image request',title:'Image request',draft:{createdAt:Date.now(),projectId:null}}});
 const key='zeroos-personal-tab-chat-v1',hint={version:2,principal:context.principal,sessionId:context.sessionId,kind:'imagine',id};
 s.f.tab.set(key,JSON.stringify(hint));s.page.events.get('pagehide')!();
 const page=await s.f.page();assert.equal(page.node('content').dataset.entryKind,'imagine');assert.equal(page.node('content').dataset.entryChat,id);assert.equal(s.imageCalls,0);
 for(const changed of [{...hint,id:'missing'},{...hint,principal:'other'},{...hint,sessionId:'s_aaaaaaaaaaaa'}]){
  s.f.tab.set(key,JSON.stringify(changed));const reloaded=await s.f.page();assert.notEqual(reloaded.node('content').dataset.entryChat,id);assert.equal(reloaded.node('content').dataset.entryKind,'chat');
 }
 s.f.tab.set(key,JSON.stringify({...hint,id:null}));const blank=await s.f.page();assert.equal(blank.node('content').dataset.entryKind,'imagine');assert.equal(blank.node('content').dataset.entryChat,'');
 s.f.tab.set(key,JSON.stringify(hint));const fresh=await s.f.page('','navigate');assert.equal(fresh.node('content').dataset.entryKind,'chat');assert.equal(s.imageCalls,0);
});

test('Imagine commits then ordinary rename and Send use the same canonical owner without stale revision or a replay',async t=>{
 const s=await setup(t),controller=new ImagineConversationController(s.client,()=>true,error=>assert.fail(String(error)),s.synchronize);
 t.after(()=>controller.dispose());await controller.refresh();controller.setDraft('A synthetic blue bird');await controller.send();
 assert.equal(s.imageCalls,1);assert.equal(controller.row()?.messages.length,2,'ordinary projection refresh never retires Imagine');
 const imageId=controller.row()!.id;
 s.page.row().querySelector('input')!.value='Renamed after Imagine';s.page.click(s.page.row().querySelector('.save-title')!);
 await s.page.wait(()=>!s.page.node('reload').disabled);assert.equal(s.page.node('status').textContent,'Title saved.');
 const draft=s.page.row().querySelector('.reply-draft')!;draft.value='A simple ordinary question';draft.oninput!();s.page.click(s.page.row().querySelector('.reply-send')!);
 await s.page.wait(()=>s.page.row().querySelector('.reply-history')!.children.some(turn=>turn.className.includes('assistant-turn'))&&!s.page.node('reload').disabled);
 const ordinary=(await s.f.request('GET','/conversations?access=user')).workspace;
 assert.equal(ordinary.conversations.length,1);assert.equal(ordinary.conversations[0].id,s.ordinaryId);assert.equal(ordinary.conversations[0].title,'Renamed after Imagine');
 assert.equal(ordinary.conversations[0].messages.at(-1).content,'Scripted ordinary answer');assert.ok(!JSON.stringify(ordinary).includes('synthetic blue bird'));
 assert.equal((await s.client.read('/imagine/conversations')).workspace.conversations[0].id,imageId);
 const renames=s.f.requests.filter(r=>r.url==='/conversations/save'&&(r.body as any).edit?.kind==='rename');assert.equal(renames.length,1);
});

test('a delayed ordinary projection cannot overwrite a newer confirmed ordinary edit',async t=>{
 const s=await setup(t),gate=s.f.pauseNextResponse('/conversations?access=user');
 const old=s.synchronize();await gate.started;
 s.page.row().querySelector('input')!.value='Newer confirmed title';s.page.click(s.page.row().querySelector('.save-title')!);
 await s.page.wait(()=>s.page.node('status').textContent==='Title saved.'&&!s.page.node('reload').disabled);
 gate.release();await old;
 assert.equal(s.page.row().querySelector('input')!.value,'Newer confirmed title');
});

test('a projection delayed across sign-out cannot reveal the retired person or restart Imagine',async t=>{
 const s=await setup(t),gate=s.f.pauseNextResponse('/conversations?access=user');
 const old=s.synchronize().catch(()=>{});await gate.started;
 s.page.click(s.page.node('logout'));await s.page.wait(()=>s.page.node('status').textContent.startsWith('Signed out'));
 gate.release();await old;assert.equal(s.page.node('content').hidden,true);assert.equal(s.page.node('texts').children.length,0);assert.equal(s.imageCalls,0);
});

test('an ordinary refresh already in flight cannot replace a newer Imagine-synchronized owner revision',async t=>{
 const s=await setup(t),gate=s.f.pauseNextResponse('/conversations?access=user');
 s.page.click(s.page.node('reload'));await gate.started;
 const controller=new ImagineConversationController(s.client,()=>true,error=>assert.fail(String(error)),s.synchronize);
 t.after(()=>controller.dispose());await controller.refresh();controller.setDraft('A violet tile');await controller.send();assert.equal(s.imageCalls,1);
 gate.release();await s.page.wait(()=>!s.page.node('reload').disabled);
 s.page.row().querySelector('input')!.value='After overlapping refresh';s.page.click(s.page.row().querySelector('.save-title')!);
 await s.page.wait(()=>!s.page.node('reload').disabled);assert.equal(s.page.node('status').textContent,'Title saved.');
});


test('completed ordinary Chat remains identical through first Imagine save, follow-up and reopening', async t => {
  const s = await setup(t);
  let ordinary = (await s.f.request('GET', '/conversations?access=user')).workspace;
  const question = ordinary.conversations[0].messages.at(-1);
  const reply = await s.f.request('POST', '/chat', {
    requestId: 'completion-before-imagine',
    conversationId: s.ordinaryId,
    userMessageId: question.id
  });
  assert.equal(reply.status, 'completed');
  ordinary = (await s.f.request('GET', '/conversations?access=user')).workspace;
  assert.equal(ordinary.schemaVersion, 7);
  assert.equal(ordinary.conversations[0].messages.at(-1).completionReason, 'eos');
  const originalRow = JSON.stringify(ordinary.conversations[0]);
  s.page.click(s.page.node('reload'));
  await s.page.wait(() => !s.page.node('create-text').disabled);

  const person = await s.f.f.ensurePerson();
  const file = path.join(s.f.f.root, 'personal', person.partitionId, 'conversations/user.json');
  const before = await fs.readFile(file);
  const directoryBefore = (await fs.readdir(path.dirname(file))).sort();
  const errors: unknown[] = [];
  const controller = new ImagineConversationController(s.client, () => true, error => errors.push(error), s.synchronize);
  t.after(() => controller.dispose());
  await controller.refresh();
  controller.setDraft('A synthetic blue bird');
  await controller.send();

  // The predecessor rejected its inconsistent staging file before publication.
  // Keep these assertions in the RED run so failure cannot be mistaken for a
  // committed damaged workspace or a reason to migrate the user's data.
  if (errors.length) {
    assert.deepEqual(await fs.readFile(file), before, 'failed save preserves exact canonical bytes');
    assert.deepEqual((await fs.readdir(path.dirname(file))).sort(), directoryBefore, 'failed save leaves no owned temporary file');
    assert.equal(s.imageCalls, 0, 'failed save does not dispatch the image provider');
    t.diagnostic('Failed-stage invariants: canonical bytes unchanged, no temporary files, zero image dispatches.');
  }
  assert.deepEqual(errors.map(String), []);
  assert.equal(s.imageCalls, 1);
  assert.equal(controller.row()?.messages.length, 2);
  const imageId = controller.row()!.id;
  let stored = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(stored.schemaVersion, 9);
  assert.equal(JSON.stringify(stored.conversations.find((row: {id: string}) => row.id === s.ordinaryId)), originalRow);

  controller.setDraft('Give the bird a golden beak');
  await controller.send();
  assert.deepEqual(errors.map(String), []);
  assert.equal(s.imageCalls, 2);
  assert.equal(controller.row()?.messages.length, 4);
  stored = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(stored.schemaVersion, 9);
  assert.equal(JSON.stringify(stored.conversations.find((row: {id: string}) => row.id === s.ordinaryId)), originalRow);
  controller.dispose();

  const reopened = new ImagineConversationController(s.client, () => true, error => errors.push(error), s.synchronize);
  t.after(() => reopened.dispose());
  await reopened.refresh();
  reopened.select(imageId);
  assert.deepEqual(errors.map(String), []);
  assert.equal(reopened.row()?.messages.length, 4);
  assert.equal((await s.client.read('/imagine')).images.length, 2);
  const ordinaryAfter = (await s.f.request('GET', '/conversations?access=user')).workspace;
  assert.equal(ordinaryAfter.conversations.length, 1, 'ordinary projection never adopts Imagine rows');
  assert.equal(JSON.stringify(ordinaryAfter.conversations[0]), originalRow);
  assert.equal(s.imageCalls, 2, 'fresh reads do not replay generation');
});
