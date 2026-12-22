import {seedLegacyConversationFixture} from './conversationLegacy.fixture.js';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {after,test} from 'node:test';
import {coding,fixture,fs,responses} from './codingBuild.fixture.js';
import type {RouteContext} from './routes/types.js';
const conversations=await import('./conversations.js'),routes=await import('./routes/conversations.js');
const adapter=()=>import('./conversationCodingAdapter.js');
after(async()=>{await coding.prepareForShutdown();});
/** Owner amendment 2026-10-16: only recorded zer0 chats admit new Builds over HTTP; Legacy and zeroos stay ordinary Chat. */
const message={id:'typed',role:'user' as const,content:'Build a small counter app',createdAt:1};
const chat={id:'conversation',title:'Conversation',createdAt:1,updatedAt:1,messages:[message]};
const request={version:1 as const,access:'user' as const,conversationId:chat.id,userMessageId:message.id,requestId:'request'};
const tasks=async()=>(await coding.listStatus()).tasks.length;
const bytes=async()=>fs.readFile(await conversations.workspacePath('user'));
/** W70: an admitted turn leaves its background Coding operation running; wait until it settles (bounded, never silent) so the next test's fixture() is not refused as outstanding. */
async function drain(){const deadline=Date.now()+15000;while(coding.codingActualOperationPending()){assert.ok(Date.now()<deadline,'admitted Coding operation did not settle');await new Promise(r=>setTimeout(r,10));}}
async function legacy(){const f=await fixture();const workspace=await seedLegacyConversationFixture([chat],chat.id,0);return {...f,workspace};}
async function post(pathname:string,body:object){let status=0,value:unknown;await routes.handle({req:Object.assign(new EventEmitter(),{method:'POST'}),res:new EventEmitter(),url:new URL('http://127.0.0.1'+pathname),readJson:async()=>body,sendJson:(_r:unknown,s:number,v:unknown)=>{status=s;value=v;}} as unknown as RouteContext);return {status,value:value as {ok:boolean;error?:{message:string}}};}

test('Legacy explicit Build text in a project-bound chat routes as ordinary Chat with no Coding effect or retag',async()=>{
 const f=await legacy(),a=await adapter();const bound=await a.bindConversationCodingProject({...request,expectedRevision:f.workspace.revision,confirm:true,projectId:f.project.id});
 const before=await bytes();
 const result=await a.routeConversationTurnHttp({...request,expectedRevision:bound.revision});
 assert.equal(result.proposal.route,'chat');assert.ok(result.chatBody);assert.equal(result.task,undefined);assert.equal(result.needsProject,undefined);
 assert.equal(await tasks(),0);assert.deepEqual(await bytes(),before);
 const row=(await conversations.loadWorkspace('user')).workspace.conversations[0];assert.equal(row.experience,undefined);assert.deepEqual(row.messages,[message]);
});

test('Legacy unbound Build text never proposes a project, and the HTTP binding route refuses before any project effect',async()=>{
 const f=await legacy(),a=await adapter();const before=await bytes();
 const result=await a.routeConversationTurnHttp({...request,expectedRevision:f.workspace.revision});assert.equal(result.proposal.route,'chat');assert.equal(result.needsProject,undefined);
 const refused=await post('/conversations/coding-project',{...request,expectedRevision:f.workspace.revision,confirm:true,projectId:f.project.id});
 assert.equal(refused.status,400);assert.match(refused.value.error!.message,/recorded ZER0 conversation/);
 assert.equal(await tasks(),0);assert.deepEqual(await bytes(),before);assert.equal((await conversations.loadWorkspace('user')).workspace.conversations[0].codingProjectRef,undefined);
});

test('an already-admitted Legacy turn only reconciles its recorded task and never dispatches another',async t=>{
 const f=await legacy(),a=await adapter();const bound=await a.bindConversationCodingProject({...request,expectedRevision:f.workspace.revision,confirm:true,projectId:f.project.id});responses.push({action:'FINAL',summary:'fixture'});
 const admitted=await a.routeConversationTurn({...request,expectedRevision:bound.revision});t.after(drain);assert.ok(admitted.task);const count=await tasks();
 const replay=await a.routeConversationTurnHttp({...request,expectedRevision:bound.revision});
 assert.equal(replay.task?.id,admitted.task!.id);assert.equal(await tasks(),count);
});

test('zeroos Build text is ordinary Chat; zer0 keeps route v2 and existing binding checks; frontend claims cannot widen admission',async()=>{
 await fixture();const a=await adapter();let w=(await conversations.loadWorkspace('user')).workspace;
 const z=await conversations.createConversation({version:1,operationId:'plain',access:'user',expectedRevision:w.revision,experience:'zeroos',projectId:null});
 w=(await conversations.loadWorkspace('user')).workspace;w=await conversations.saveWorkspace('user',w.conversations.map(c=>c.id===z.conversationId?{...c,messages:[message]}:c),z.conversationId,w.revision);
 const plain=await a.routeConversationTurnHttp({...request,conversationId:z.conversationId,expectedRevision:w.revision});assert.equal(plain.proposal.route,'chat');assert.equal(plain.task,undefined);
 const c=await conversations.createConversation({version:1,operationId:'code',access:'user',expectedRevision:w.revision,experience:'zer0',projectId:null});
 w=(await conversations.loadWorkspace('user')).workspace;w=await conversations.saveWorkspace('user',w.conversations.map(row=>row.id===c.conversationId?{...row,messages:[message]}:row),c.conversationId,w.revision);
 await assert.rejects(a.routeConversationTurnHttp({...request,conversationId:c.conversationId,expectedRevision:w.revision}),/route v2/);
 const bind=await post('/conversations/coding-project',{...request,version:2,conversationId:c.conversationId,expectedRevision:w.revision,confirm:true,projectId:'any'});
 assert.equal(bind.status,400);assert.match(bind.value.error!.message,/live Build proposal/);
 for(const claim of [{experience:'zer0'},{mode:'zer0'}])await assert.rejects(a.routeConversationTurnHttp({...request,conversationId:z.conversationId,expectedRevision:w.revision,...claim} as unknown as Parameters<typeof a.routeConversationTurnHttp>[0]),/contract fields/);
 assert.equal(await tasks(),0);
});
