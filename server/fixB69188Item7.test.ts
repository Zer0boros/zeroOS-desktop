// fix-b69188 item 7 (ZER0 new task won't start): a Chat (zeroOS) conversation holding a kept, ended-early reply
// (stopped / timed-out / stalled / restarted: the marker rides in the reply id) must not block ZER0 saves or ZER0
// new-chat creation. Before the fix, preserveCompletion wrote an explicit `completionReason: undefined` onto such a
// reply, writeWorkspaceFile then saw the Chat section as changed too and refused with 'Save one conversation section
// at a time.' (409), so Send in ZER0 failed before any coding request was routed.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const home=await fs.mkdtemp(path.join(os.tmpdir(),'fix7-'));process.env.HOME=home;
const c=await import('./conversations.js');
const {ENDED_EARLY,endedEarlyReplyId}=await import('../shared/contracts/personalReply.js');
const replyId=endedEarlyReplyId('reply_'+'a'.repeat(64),'stopped');
const chatRows=(kind:string)=>[{id:'u1',role:'user',content:'Question',createdAt:1},
 {id:endedEarlyReplyId('reply_'+'a'.repeat(64),kind as typeof ENDED_EARLY[number]),role:'assistant',content:'Typed before Stop',createdAt:2}];
async function seed(kind='stopped'){
 await c.flushConversationWrites();await fs.rm(path.join(home,'ZeroOS'),{recursive:true,force:true});
 const file=await c.workspacePath('user');await fs.mkdir(path.dirname(file),{recursive:true});
 await fs.writeFile(file,JSON.stringify({schemaVersion:7,revision:4,access:'user',currentId:'code',savedAt:1,conversations:[
  {id:'chat',title:'Chat',createdAt:1,updatedAt:1,experience:'zeroos',messages:chatRows(kind)},
  {id:'code',title:'Code',createdAt:1,updatedAt:1,experience:'zer0',messages:[]}]})+'\n');
 await c.adoptCodingWorkspace('user');return file;
}
test.after(async()=>{await c.flushConversationWrites();await fs.rm(home,{recursive:true,force:true});});
for(const kind of ENDED_EARLY)test(`a ZER0 save (Send) succeeds while a Chat conversation holds a ${kind} reply`,async()=>{
 const file=await seed(kind);const chatBytes=await fs.readFile(file,'utf8');
 const coding=await c.loadSectionWorkspace('user','zer0');
 const rows=coding.workspace.conversations.map(x=>({...x,messages:[...x.messages,{id:'n1',role:'user',content:'Make a to-do app',createdAt:5}]}));
 const saved=await c.saveSectionWorkspace('user','zer0',JSON.parse(JSON.stringify(rows)),'code',coding.workspace.revision);
 assert.deepEqual(saved.conversations.map(x=>x.messages.map(m=>m.id)),[['n1']]);
 assert.equal(await fs.readFile(file,'utf8'),chatBytes,'the Chat section file is untouched');
 const chat=(await c.loadSectionWorkspace('user','zeroos')).workspace.conversations[0].messages[1];
 assert.equal(chat.endedEarly,kind);assert.equal(Object.hasOwn(chat,'completionReason'),false);
});
test('a new ZER0 chat can be created while a Chat conversation holds a stopped reply',async()=>{
 await seed();const coding=await c.loadSectionWorkspace('user','zer0');
 const created=await c.withConversationSection('zer0',()=>c.createConversation({version:1,operationId:'op-1',access:'user',expectedRevision:coding.workspace.revision,experience:'zer0',projectId:null}));
 assert.match(created.conversationId,/^created_/);
 assert.equal((await c.loadSectionWorkspace('user','zer0')).workspace.conversations.length,2);
});
test('a Chat save keeps the ended-early marker and never gains completion metadata',async()=>{
 await seed();const normal=await c.loadSectionWorkspace('user','zeroos');
 const rows=normal.workspace.conversations.map(x=>({...x,title:'Renamed'}));
 const saved=await c.saveSectionWorkspace('user','zeroos',JSON.parse(JSON.stringify(rows)),'chat',normal.workspace.revision);
 const reply=saved.conversations[0].messages[1];assert.equal(reply.id,replyId);assert.equal(reply.endedEarly,'stopped');assert.equal(Object.hasOwn(reply,'completionReason'),false);
 // A forged completion claim on the kept reply is still refused.
 const again=await c.loadSectionWorkspace('user','zeroos');
 const forged=again.workspace.conversations.map(x=>({...x,messages:x.messages.map(m=>m.role==='assistant'?{...m,endedEarly:undefined,completionReason:'eos'}:m)}));
 await assert.rejects(c.saveSectionWorkspace('user','zeroos',JSON.parse(JSON.stringify(forged)),'chat',again.workspace.revision));
});
