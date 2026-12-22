import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {after,test} from 'node:test';
import {coding,fixture} from './codingBuild.fixture.js';
import {seedRecentlyDeletedCodingSession} from './codingSessionDeleteLegacy.fixture.js';
import type {RouteContext} from './routes/types.js';
const conversations=await import('./conversations.js'),routes=await import('./routes/conversations.js');
const {purgeClock}=await import('./purgeClock.js');
const {ConversationClient}=await import('../src/zer0/api/conversationClient.js');
after(()=>coding.prepareForShutdown());

/** RESTORE-GUIDANCE-01: the clients translate these exact server refusals; this pins them on the real restore route. */
const SERVER_CLOCK='Confirm the computer clock in Recently Deleted before deciding recovery expiry.';
const SERVER_EXPIRED='Recovery deadline passed; pending permanent deletion.';
const SERVER_STALE='This workspace changed on the server. Export your unsaved copy before loading the server version.';
const client=()=>new ConversationClient((async(url:RequestInfo|URL,init:RequestInit={})=>{let response:Response|undefined;
 await routes.handle({req:Object.assign(new EventEmitter(),{method:init.method??'GET'}),res:new EventEmitter(),url:new URL(String(url)),readJson:async()=>JSON.parse(String(init.body)),
  sendJson:(_r:unknown,status:number,value:unknown)=>{response=new Response(JSON.stringify(value),{status});}} as unknown as RouteContext);return response!;}) as typeof fetch,'user');
async function deletedChat(){
 const {root}=await fixture();purgeClock.beginSession();
 let w=(await conversations.loadWorkspace('user')).workspace;
 const made=await conversations.createConversation({version:1,operationId:'rgw-'+Math.random(),access:'user',expectedRevision:w.revision,experience:'zer0',projectId:null});
 w=(await conversations.loadWorkspace('user')).workspace;
 // 69202: Coding sessions no longer enter Recently Deleted; restore wording still applies to rows a 69201 build deleted.
 await seedRecentlyDeletedCodingSession(root,'user',made.conversationId);w=(await conversations.loadWorkspace('user')).workspace;
 return {id:made.conversationId,revision:w.revision};
}
const state=async(id:string)=>(await conversations.loadWorkspace('user')).workspace.conversations.find(c=>c.id===id)?.state;

test('unconfirmed clock: the real restore route refuses with the translated wording and keeps the chat deleted',async()=>{
 const {id,revision}=await deletedChat();
 await assert.rejects(client().transition(id,'active',revision,null),(e:Error)=>e.message===SERVER_CLOCK);
 assert.equal(await state(id),'deleted');
});

test('expired chat: the real restore route refuses with the translated wording and keeps the chat deleted',async t=>{
 const {id,revision}=await deletedChat();
 t.mock.method(purgeClock,'requireTime',async()=>Date.now()+31*86_400_000);
 await assert.rejects(client().transition(id,'active',revision,null),(e:Error)=>e.message===SERVER_EXPIRED);
 assert.equal(await state(id),'deleted');
});

test('stale revision: the real route keeps its own conflict wording (not translated)',async t=>{
 const {id,revision}=await deletedChat();
 t.mock.method(purgeClock,'requireTime',async()=>Date.now());
 await assert.rejects(client().transition(id,'active',revision-1,null),(e:Error)=>e.message===SERVER_STALE);
 assert.equal(await state(id),'deleted');
 await client().transition(id,'active',revision,null);
 assert.equal(await state(id)??'active','active');
});
