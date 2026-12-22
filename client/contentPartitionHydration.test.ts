import test from 'node:test';
import assert from 'node:assert/strict';
import {createContentBrowserScope} from '../src/lib/zeroos/contentBrowserScope.js';
import {createPersonalConversationClient} from '../src/lib/zeroos/conversationApi.js';
import {personalPersistOptions,persistOptions} from '../src/lib/zeroos/store/persistence.js';
const identity={principal:'person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' as const,storeId:'store',partitionId:'partition',epoch:1,accountRevision:1,sessionId:'session'};
function scope(){let current=true;return {scope:createContentBrowserScope(identity,()=>current),end:()=>{current=false;}};}
const empty={schemaVersion:1 as const,revision:0,savedAt:0,access:'user' as const,currentId:'',conversations:[]};

test('Personal persistence never hydrates Studio legacy content or writes its keys',()=>{
 const f=scope(),options=personalPersistOptions(f.scope);
 assert.notEqual(options.name,persistOptions.name);assert.equal(persistOptions.name,'zeroos-local-v5');
 const current={workspace:structuredClone(empty)};
 const legacy={workspaces:{user:{conversations:[{id:'Studio',messages:[{content:'private'}]}]}},currentId:'Studio',dataRootPath:'/Studio',settings:{model:'Studio'}};
 assert.deepEqual(options.merge!(legacy,current),current);
 assert.deepEqual(options.partialize!(current),{});
 f.end();assert.throws(()=>options.merge!(legacy,current));
});

test('distinct stores, partitions, revisions and sessions never share a browser namespace',()=>{
 const original=createContentBrowserScope(identity,()=>true);
 for(const patch of [{storeId:'other'},{partitionId:'other'},{epoch:2},{accountRevision:2},{sessionId:'other'}])assert.notEqual(createContentBrowserScope({...identity,...patch},()=>true).key,original.key);
});

test('late load/save cannot deliver after context ends; generation and Studio features have no client method',async()=>{
 const f=scope();let finish!:(value:Response)=>void;let calls=0;
 const client=createPersonalConversationClient(f.scope,async()=>{calls++;return new Promise(r=>finish=r);});
 const pending=client.load();f.end();finish(Response.json({ok:true,data:{workspace:empty}}));await assert.rejects(pending);
 await assert.rejects(client.save(empty));assert.equal(calls,1);
 assert.deepEqual(Object.keys(client).sort(),['create','load','save']);
 const next=scope();let complete!:(value:Response)=>void;
 const saving=createPersonalConversationClient(next.scope,async()=>new Promise(r=>complete=r)).save(empty);
 next.end();complete(Response.json({ok:true,data:{workspace:{...empty,revision:1}}}));await assert.rejects(saving);
});

test('F5 forged browser scope cannot construct the client or persistence',()=>{
 const forged={key:'forged',check:()=>{}};
 assert.throws(()=>createPersonalConversationClient(forged));assert.throws(()=>personalPersistOptions(forged));
});

test('F5 create response cannot be delivered after context ends during JSON decoding',async()=>{
 const f=scope();let finish!:(v:unknown)=>void;let began!:()=>void;const waiting=new Promise<void>(r=>began=r);
 const response=Response.json({});response.json=()=>{began();return new Promise(r=>finish=r);};
 const pending=createPersonalConversationClient(f.scope,async()=>response).create('create',0);
 await waiting;f.end();finish({ok:true,data:{conversationId:'late',revision:1}});await assert.rejects(pending);
});
