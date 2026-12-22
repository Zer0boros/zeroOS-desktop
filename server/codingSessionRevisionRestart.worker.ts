import assert from 'node:assert/strict';
import type {RouteContext} from './routes/types.js';
import type {ChatRequestSnapshot} from '../shared/contracts/chatRequest.js';

// The parent is the registered, isolated Coding test. Reopen its synthetic root without reinitializing it.
if(!process.env.ZEROOS_BUILD_FIXTURE_HOME)throw new Error('A disposable Coding fixture is required.');
const {coding}=await import('./codingBuild.fixture.js');
const conversations=await import('./conversations.js');
const {withConversationSection}=await import('./conversationSection.js');
const {CONTENT_UI_ORIGIN}=await import('./requestGuard.js');
const {handle}=await import('./routes/conversations.js');
const [conversationId,firstTask,secondTask]=process.argv.slice(2);
await withConversationSection('zer0',async()=>{
 const before=(await conversations.loadWorkspace('user')).workspace,rows=structuredClone(before.conversations);
 const chat=rows.find(row=>row.id===conversationId)!;
 assert.deepEqual(chat.messages.filter(m=>m.role==='user'&&m.workRef).map(m=>m.workRef!.taskId),[firstTask,secondTask]);
 const tasks=(await coding.listStatus()).tasks;
 assert.ok([firstTask,secondTask].every(id=>tasks.some(t=>t.id===id&&t.status==='merged'&&t.savedVersion)));
 const messageId='after-restart-reverse';
 chat.messages.push({role:'user',id:messageId,content:'Go back one version.',createdAt:Date.now()});
 const saved=await conversations.saveWorkspace('user',rows,conversationId,before.revision);
 let answer:ChatRequestSnapshot|undefined;
 const accepted=await handle({req:{method:'POST',headers:{origin:CONTENT_UI_ORIGIN}},res:{},url:new URL('http://fixture/conversations/route?experience=zer0'),
  readJson:async()=>({version:2,access:'user',conversationId,userMessageId:messageId,requestId:'after-restart-request',expectedRevision:saved.revision}),
  checkUploadAdmission:()=>{},sendJson:(_res:unknown,status:number,body:{request?:ChatRequestSnapshot})=>{assert.equal(status,200);answer=body.request;}
 } as unknown as RouteContext);
 assert.ok(accepted);assert.match(answer?.assistant?.content??'',/back to the version before/i);
 const after=(await coding.listStatus()).tasks;
 assert.equal(after.find(t=>t.id===firstTask)?.undo,undefined);assert.equal(after.find(t=>t.id===secondTask)?.undo?.phase,'undone');
});
console.log('RESTORED_ONLY_LATEST');
