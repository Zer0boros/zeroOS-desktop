import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {after,test} from 'node:test';
import {coding,fixture} from './codingBuild.fixture.js';
import type {RouteContext} from './routes/types.js';
const conversations=await import('./conversations.js'),routes=await import('./routes/conversations.js');
const {projects}=await import('./projects.js');
const {ConversationClient}=await import('../src/zer0/api/conversationClient.js');
const {confirmChatDelete,PROJECT_MEMBER_DELETE_REFUSAL}=await import('../src/zer0/navigation/chatDeleteGuidance.js');
after(()=>coding.prepareForShutdown());

/** ZER0-PROJECT-CHAT-DELETE-01: real delete route on a synthetic root, real ZER0 client, counted requests. */
function routedClient(){
 const paths:string[]=[];
 return {paths,client:new ConversationClient(routedFetch(paths),'user')};
}
function routedFetch(paths:string[]){
 return (async(url:RequestInfo|URL,init:RequestInit={})=>{let response:Response|undefined;const target=new URL(String(url));paths.push(target.pathname);
  const handled=await routes.handle({req:Object.assign(new EventEmitter(),{method:init.method??'GET'}),res:new EventEmitter(),url:target,readJson:async()=>JSON.parse(String(init.body)),
   sendJson:(_r:unknown,status:number,value:unknown)=>{response=new Response(JSON.stringify(value),{status});}} as unknown as RouteContext);
  assert.equal(handled,true);return response!;}) as typeof fetch;
}
async function setup(){
 await fixture();
 await projects.create({id:'race-project',name:'Race Project'});
 let w=(await conversations.loadWorkspace('user')).workspace;
 const member=await conversations.createConversation({version:1,operationId:'zpcd-member',access:'user',expectedRevision:w.revision,experience:'zer0',projectId:'race-project'});
 w=(await conversations.loadWorkspace('user')).workspace;
 const loose=await conversations.createConversation({version:1,operationId:'zpcd-standalone',access:'user',expectedRevision:w.revision,experience:'zer0',projectId:null});
 return {member:member.conversationId,loose:loose.conversationId};
}
const row=async(id:string)=>(await conversations.loadWorkspace('user')).workspace.conversations.find(c=>c.id===id);

// 69202: a Coding session (standalone or Project member) leaves only through Coding session Delete, never Recently Deleted.
test('the old Recently Deleted route refuses a Coding Project member with the exact 69202 message',async()=>{
 const {member}=await setup();
 assert.equal((await row(member))?.projectId,'race-project');
 const {client,paths}=routedClient();
 const revision=(await conversations.loadWorkspace('user')).workspace.revision;
 await assert.rejects(client.transition(member,'deleted',revision,null),(error:Error&{definite?:boolean})=>error.message===conversations.CODING_SESSION_RECENTLY_DELETED_REFUSAL&&error.definite===true);
 assert.deepEqual(paths,['/conversations/delete']);
 assert.equal((await row(member))?.state??'active','active');
});

test('a zeroOS Project member still gets the server Project-member refusal through the real route',async()=>{
 await setup();
 const section=async()=>(await conversations.withConversationSection('zeroos',()=>conversations.loadWorkspace('user'))).workspace.revision;
 const member=await conversations.withConversationSection('zeroos',async()=>conversations.createConversation({version:1,operationId:'zpcd-zeroos-member',access:'user',expectedRevision:await section(),experience:'zeroos',projectId:'race-project'}));
 const paths:string[]=[],client=new ConversationClient(routedFetch(paths),'user');client.setExperience('zeroos');
 await assert.rejects(client.transition(member.conversationId,'deleted',await section(),null),(error:Error&{definite?:boolean})=>error.message===PROJECT_MEMBER_DELETE_REFUSAL&&error.definite===true);
 assert.deepEqual(paths,['/conversations/delete']);
 assert.equal((await row(member.conversationId))?.state??'active','active');
});

test('known member: the guarded ZER0 Delete sends zero requests and leaves the chat in its Project',async()=>{
 const {member}=await setup();
 const {client,paths}=routedClient();
 const revision=(await conversations.loadWorkspace('user')).workspace.revision;
 const outcome=await confirmChatDelete({id:member,projectId:'race-project'},(id,state,project)=>client.transition(id,state,revision,project));
 assert.deepEqual(outcome,{kind:'guidance'});
 assert.deepEqual(paths,[]);
 const stored=await row(member);
 assert.equal(stored?.state??'active','active');assert.equal(stored?.projectId,'race-project');
});

test('membership race: a Coding chat shown as standalone but now in a Project is refused, unchanged on disk',async()=>{
 const {member}=await setup();
 const {client,paths}=routedClient();
 const revision=(await conversations.loadWorkspace('user')).workspace.revision;
 // The sidebar still holds the stale standalone row (no projectId) when the server already records membership.
 const outcome=await confirmChatDelete({id:member},(id,state,project)=>client.transition(id,state,revision,project));
 assert.deepEqual(outcome,{kind:'error',message:conversations.CODING_SESSION_RECENTLY_DELETED_REFUSAL});
 assert.deepEqual(paths,['/conversations/delete']);
 const stored=await row(member);
 assert.equal(stored?.state??'active','active');assert.equal(stored?.projectId,'race-project');
});

test('a standalone Coding chat is refused by the old route; a zeroOS chat still moves to Recently Deleted in one request',async()=>{
 const {loose}=await setup();
 const {client,paths}=routedClient();
 let revision=(await conversations.loadWorkspace('user')).workspace.revision;
 assert.deepEqual(await confirmChatDelete({id:loose},(id,state,project)=>client.transition(id,state,revision,project)),{kind:'error',message:conversations.CODING_SESSION_RECENTLY_DELETED_REFUSAL});
 assert.equal((await row(loose))?.state??'active','active');
 // ZER0's zeroOS mode keeps the existing recoverable Delete.
 const section=async()=>(await conversations.withConversationSection('zeroos',()=>conversations.loadWorkspace('user'))).workspace.revision;
 const ordinary=await conversations.withConversationSection('zeroos',async()=>conversations.createConversation({version:1,operationId:'zpcd-zeroos',access:'user',expectedRevision:await section(),experience:'zeroos',projectId:null}));
 revision=await section();
 const zeroosClient=new ConversationClient(routedFetch(paths),'user');zeroosClient.setExperience('zeroos');
 const outcome=await confirmChatDelete({id:ordinary.conversationId},(id,state,project)=>zeroosClient.transition(id,state,revision,project));
 assert.deepEqual(outcome,{kind:'deleted'});
 assert.deepEqual(paths,['/conversations/delete','/conversations/delete']);
 assert.equal((await row(ordinary.conversationId))?.state,'deleted');
});

test('unrelated refusals are preserved word for word',async()=>{
 const {loose}=await setup();
 const {client}=routedClient();
 const stale=(await conversations.loadWorkspace('user')).workspace.revision-1;
 const outcome=await confirmChatDelete({id:loose},(id,state,project)=>client.transition(id,state,stale,project));
 assert.equal(outcome.kind,'error');
 assert.notEqual(outcome.kind==='error'&&outcome.message,PROJECT_MEMBER_DELETE_REFUSAL);
 assert.ok(outcome.kind==='error'&&outcome.message.length>0);
 assert.equal((await row(loose))?.state??'active','active');
});
