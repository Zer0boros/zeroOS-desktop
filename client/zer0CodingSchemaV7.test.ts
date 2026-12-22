import assert from 'node:assert/strict';
import test from 'node:test';
import type {WorkspacePayload} from '../src/lib/zeroos/conversationDurability';
import {conversationFixture} from './fixtures/zer0ConversationFixture';

// A2: ZER0 coding (build consent, folder approval, save elsewhere) on a v7 history the server writes
// once any assistant reply carries completionReason.
const v7=():WorkspacePayload=>({schemaVersion:7,access:'user',revision:3,currentId:'c7',savedAt:1,conversations:[{id:'c7',title:'Earlier',createdAt:1,updatedAt:2,experience:'zer0',messages:[
 {id:'u1',role:'user',content:'Hi',createdAt:1},{id:'a1',role:'assistant',content:'Hello',createdAt:2,completionReason:'length'}]}]});
const unsupported=(f:Awaited<ReturnType<typeof conversationFixture>>)=>/Unsupported conversation history/.test(String(f.chat.getSnapshot().error??''));

test('v7 history: Build asks consent, approval admits one Coding task, completion metadata kept',async t=>{
 const f=await conversationFixture();t.after(f.dispose);f.setWorkspace(v7());await f.chat.refresh();await f.chat.select('c7');
 f.navigation.setDraft('Build a counter app');await f.chat.send();
 assert.ok(!unsupported(f));assert.equal(f.chat.getSnapshot().phase,'consent');
 await f.chat.approve({projectId:'project-1'});
 assert.ok(!unsupported(f));assert.ok(f.build.getSnapshot().task,'Coding task admitted');
 assert.equal(f.workspace().conversations.find(c=>c.id==='c7')?.messages.find(m=>m.id==='a1')?.completionReason,'length');
 assert.equal(f.calls.filter(c=>c.path==='/conversations/save').length,1);
});

test('v7 history: folder approval inspection and save-elsewhere reconcile adopt v7 reads',async t=>{
 const f=await conversationFixture();t.after(f.dispose);const w=v7();w.conversations[0].codingProjectRef={version:1,codingProjectId:'p'};f.setWorkspace(w);
 await f.chat.refresh();await f.chat.select('c7');
 f.setFolderApproval({version:1,conversationId:'c7',expectedRevision:3,folder:{version:1,codingProjectId:'p',path:'/synthetic/area/exact',allowedRoots:['app'],areaId:'a',areaRevision:1,peRevision:2,head:'a'.repeat(40),identityDigest:'b'.repeat(64),authorized:true}});
 await f.chat.inspectFolderApproval();assert.ok(!unsupported(f));assert.equal(f.chat.getSnapshot().folderApproval?.folder.authorized,true);
 await f.chat.saveElsewhere({operationId:'seed-id',source:{taskId:'source',submission:'a'.repeat(64)}},'copy');
 assert.equal(f.chat.getSnapshot().phase,'uncertain');
 f.setSeedOutcome({state:'recorded',newConversationId:'c7',taskId:'seeded'});await f.chat.reconcileSeed();
 assert.ok(!unsupported(f));assert.equal(f.chat.getSnapshot().phase,'idle');assert.equal(f.chat.getSnapshot().workspace?.schemaVersion,7);
 assert.match(f.chat.getSnapshot().notice??'',/fresh Review/);
});
