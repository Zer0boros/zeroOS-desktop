import {connectedAvailabilityFixture} from '../client/runtimeAvailability.fixture';
import assert from 'node:assert/strict';
import test,{mock} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import type {RouteContext} from './routes/types.js';
// The invoking runner establishes disposable HOME/TMPDIR/XDG before any import.
const home=await fs.mkdtemp(path.join(os.tmpdir(),'run46-views-'));process.env.HOME=home;
let dispatches=0;
mock.module(new URL('./supervisor.ts',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})}});
mock.module(new URL('./modelProvider.ts',import.meta.url).href,{namedExports:{localMlxProvider:{
 status:()=>({loaded:true,state:'ready',contextWindowTokens:131072}),countTokens:async()=>({promptTokens:20}),
 chat:async()=>{dispatches++;return {ok:true,text:'One canonical final reply',model:'scripted',runtime:'scripted'};},
}}});
const c=await import('./conversations.js'),routes=await import('./routes/conversations.js');
const {NavigationController}=await import('../src/zer0/state/presentation.js');
const {ProductClient}=await import('../src/zer0/api/productClient.js');
const {BuildClient}=await import('../src/zer0/api/buildClient.js');
const {BuildController}=await import('../src/zer0/state/buildController.js');
const {ConversationClient}=await import('../src/zer0/api/conversationClient.js');
const {ConversationController}=await import('../src/zer0/state/conversationController.js');
const envelope=(data:unknown)=>new Response(JSON.stringify({ok:true,data}));
let barrier=false,reads=0,release!:(()=>void);const both=new Promise<void>(r=>{release=r;});
const posts:string[]=[];
const fetcher=(async(input:RequestInfo|URL,init:RequestInit={})=>{
 const url=new URL(String(input)),method=init.method??'GET';if(method==='POST')posts.push(url.pathname);
 if(url.pathname==='/conversations'&&barrier){const snapshot=await c.loadWorkspace('user');if(++reads===2){barrier=false;release();}await both;return envelope(snapshot);}
 if(url.pathname.startsWith('/conversations')){let response!:Response;await routes.handle({req:Object.assign(new EventEmitter(),{method}),res:new EventEmitter(),url,readJson:async()=>JSON.parse(String(init.body)),sendJson:(_res:unknown,status:number,value:unknown)=>{response=new Response(JSON.stringify(value),{status});}} as unknown as RouteContext);return response;}
 if(url.pathname==='/health')return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}));
 if(url.pathname==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture('ready',true)));
 if(url.pathname==='/session')return new Response(null,{status:204});
 if(url.pathname==='/lifecycle/status')return new Response(JSON.stringify({lifecycle:'ready',acceptingAIRequests:true}));
 if(url.pathname==='/coding/product/workspaces')return envelope({items:[],nextCursor:null});
 if(url.pathname==='/ai-runtime/requests')return new Response(JSON.stringify({ok:true,requests:[],sessionId:'session-views'}));
 throw new Error('Unexpected fixture request '+url.pathname);
}) as typeof fetch;
test('two independent views use real canonical save/route paths: one Send wins, conflict retains losing text/attachment; reopen reads only',async()=>{
 await c.saveWorkspace('user',[{id:'same',title:'Same chat',createdAt:1,updatedAt:1,messages:[]}],'same',0);
 const views=await Promise.all([1,2].map(async()=>{const nav=new NavigationController(new ProductClient(fetcher));await nav.connect();const build=new BuildController(nav,new BuildClient(fetcher)),chat=new ConversationController(nav,build,new ConversationClient(fetcher));await chat.setExperience('zeroos');await chat.refresh();await chat.select('same');return {nav,build,chat};}));
 try{
 const doc={id:'doc',name:'note.md',kind:'file' as const,dataUrl:'data:text/markdown;base64,Ym91bmRlZCBkb2N1bWVudA=='};
 views.forEach((v,i)=>{v.nav.setDraft('Hello from view '+i);v.chat.setAttachments([doc]);});
 assert.ok(views.every(v=>v.chat.canSend()),JSON.stringify(views.map(v=>({chat:v.chat.getSnapshot(),nav:v.nav.getSnapshot(),build:v.build.getSnapshot()}))));barrier=true;await Promise.all(views.map(v=>v.chat.send()));
 const final=(await c.loadWorkspace('user')).workspace;assert.equal(final.conversations.length,1);assert.equal(final.conversations[0].messages.length,2,JSON.stringify(views.map(v=>v.chat.getSnapshot())));assert.equal(final.conversations[0].messages[1].content,'One canonical final reply');assert.equal(dispatches,1,JSON.stringify(views.map(v=>v.chat.getSnapshot())));assert.equal(posts.filter(p=>p==='/conversations/route').length,1);
 const loser=views.find(v=>v.nav.getSnapshot().draft)!;assert.ok(loser);assert.match(loser.chat.getSnapshot().error??'',/changed|conflict/i);assert.equal(loser.chat.getSnapshot().attachments[0].dataUrl,doc.dataUrl);
 assert.equal(views.filter(v=>v.chat.getSnapshot().sendSequence===1).length,1);const bytes=await fs.readFile(await c.workspacePath('user')),before=posts.length;
 loser.chat.detach();loser.chat.attach();await loser.chat.refresh();assert.ok(loser.nav.getSnapshot().draft);assert.equal(posts.length,before);assert.deepEqual(await fs.readFile(await c.workspacePath('user')),bytes);
 const invalid=new ConversationController(loser.nav,new BuildController(loser.nav,new BuildClient(fetcher)),new ConversationClient(fetcher),undefined,undefined,'missing');await invalid.refresh();assert.equal(invalid.canSend(),false);invalid.dispose();assert.equal(posts.length,before);
 }finally{for(const v of views){v.chat.dispose();v.build.dispose();}await c.flushConversationWrites();await fs.rm(home,{recursive:true,force:true});}
});
