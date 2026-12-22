import assert from 'node:assert/strict';import {test} from 'node:test';
import {conversationFixture} from './fixtures/zer0ConversationFixture';
test('F2: selected Delete restores the new-chat draft and invalidates pending attachment completion',async()=>{
 const f=await conversationFixture(),a={id:'a',name:'a.md',kind:'file' as const,dataUrl:'data:text/plain;base64,QQ=='},b={id:'b',name:'b.md',kind:'file' as const,dataUrl:'data:text/plain;base64,Qg=='};
 try{
  await f.chat.setExperience('zeroos');await f.chat.refresh();assert.equal(f.chat.getSnapshot().experienceForNew,'zeroos');f.navigation.setDraft('Hello');await f.chat.send();const id=f.chat.getSnapshot().selectedId;
  f.chat.newChat();f.navigation.setDraft('new-chat unsent B');f.chat.setAttachments([b]);const oldNewRead=f.chat.attachmentDraftIdentity();await f.chat.select(id!);assert.ok(id);assert.equal(f.chat.getSnapshot().selectedId,id);
  f.navigation.setDraft('selected-chat unsent A');f.chat.setAttachments([a]);const pending=f.chat.attachmentDraftIdentity();
  await f.chat.transition(id!,'deleted',null);assert.equal(f.chat.getSnapshot().selectedId,'');
  assert.equal(f.navigation.getSnapshot().draft,'new-chat unsent B');assert.deepEqual(f.chat.getSnapshot().attachments,[b]);assert.throws(()=>f.chat.appendSelectedAttachments(pending,[a]),/changed/);assert.throws(()=>f.chat.appendSelectedAttachments(oldNewRead,[a]),/changed/);
  f.workspace().conversations.find(c=>c.id===id)!.state='active';await f.chat.refresh();await f.chat.select(id!);assert.equal(f.navigation.getSnapshot().draft,'selected-chat unsent A');assert.deepEqual(f.chat.getSnapshot().attachments,[a]);
 }finally{f.dispose();}
});

for(const scenario of ['failed','nonselected'] as const)test('F2 '+scenario+' deletion preserves the active draft and attachments',async()=>{
 const f=await conversationFixture(),attachment={id:'keep',name:'keep.md',kind:'file' as const,dataUrl:'data:text/plain;base64,QQ=='};
 try{await f.chat.setExperience('zeroos');await f.chat.refresh();assert.equal(f.chat.getSnapshot().experienceForNew,'zeroos');f.navigation.setDraft('Hello');await f.chat.send();const id=f.chat.getSnapshot().selectedId!;
  if(scenario==='nonselected')f.chat.newChat();f.navigation.setDraft('Keep these words');f.chat.setAttachments([attachment]);const identity=f.chat.attachmentDraftIdentity(),selected=f.chat.getSnapshot().selectedId;
  if(scenario==='failed'){f.setMode('conflict');await assert.rejects(f.chat.transition(id,'deleted',null));}else await f.chat.transition(id,'deleted',null);
  assert.equal(f.chat.getSnapshot().selectedId,selected);assert.equal(f.navigation.getSnapshot().draft,'Keep these words');assert.deepEqual(f.chat.getSnapshot().attachments,[attachment]);assert.equal(f.chat.attachmentDraftIdentity(),identity);
 }finally{f.dispose();}
});
