import test from 'node:test';
import assert from 'node:assert/strict';
import {CodingDraft} from '../src/zer0/state/codingDraft';
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {type ConversationState,ConversationController} from '../src/zer0/state/conversationController';
import type {StudioAccess} from '../src/lib/zeroos/studioAccess';
import {conversationFixture} from './fixtures/zer0ConversationFixture';

const access:StudioAccess={phase:'allowed',enabled:true,account:'studio',sessionId:'saved',generation:1,reachable:true,message:''};
const owner='a'.repeat(64);
const original=Symbol(),reopened=Symbol(),text='  My second question\nwith a line break.  ';
function client(draftScope:unknown=owner,other?:typeof fetch){
 return new ConversationClient(async(input,init)=>{
  if(other&&new URL(String(input)).pathname!=='/conversations')return other(input,init);
  return Response.json({ok:true,data:{draftScope,workspace:{
  schemaVersion:7,access:'user',revision:3,currentId:'b',savedAt:1,
  conversations:['a','b'].map(id=>({id,title:id,createdAt:1,updatedAt:2,experience:'zer0',messages:[]})),
 }}});
 });
}
async function state(patch:Partial<ConversationState>={}):Promise<ConversationState>{
 return {workspace:await client().load(),experienceForNew:'zer0',selectedId:'a',loading:false,stale:false,
  sendSequence:0,active:null,phase:'idle',attachments:[],turn:null,notice:null,error:null,sessionId:'fixture',
  unsavedReply:null,stopping:false,managed:null,hadUnconfirmedRequest:false,externalConsent:false,
  folderApproval:null,sourceForNext:null,sourceOptions:[],...patch};
}
async function paused(patch:Partial<ConversationState>={}){
 const draft=new CodingDraft();
 draft.pause(original,access,await state(patch),'pane',1,text);
 return draft;
}
function read(d: CodingDraft,s:ConversationState){
 return d.take(reopened,access,s,'pane',1,true,'');
}

test('Coding outage, launcher loss, 401 and known resume recover the exact follow-up once after an authorized read',async()=>{
 const d=await paused({turn:{version:2,access:'user',conversationId:'a',userMessageId:'msg',requestId:'req',expectedRevision:2},sendSequence:1});
 assert.equal(d.pending(),true);
 for(const phase of ['checking','unavailable','no-session'] as const){
  const held={...access,phase,sessionId:undefined};
  d.observe(held);assert.equal(d.take(reopened,held,await state(),'pane',1,true,''),undefined);
 }
 for(const patch of [{loading:true},{stale:true},{workspace:null}])assert.equal(read(d,await state(patch)),undefined);
 assert.equal(read(d,await state()),text);
 assert.equal(read(d,await state()),undefined);
 assert.equal(d.pending(),false);
});

test('a rename or read receipt is valid for capture, but cannot substitute for a new read on restore',async()=>{
 const write=await client().organize({});
 assert.equal(read(await paused({workspace:write}),await state()),text);
 assert.equal(read(await paused(),await state({workspace:write})),undefined);
 const polled=await client().pollHistory();
 assert.equal(read(await paused({workspace:polled}),await state()),text);
 assert.ok(!JSON.stringify(polled).includes(owner));
});

test('a held account, explicit end, other session, legacy mode and another workspace cannot recover even when row IDs match',async()=>{
 for(const phase of ['held','disabled','allowed'] as const){
  const d=await paused();
  d.observe({...access,phase,sessionId:phase==='allowed'?'different':access.sessionId});
  assert.equal(d.pending(),false);
  assert.equal(read(d,await state()),undefined);
 }
 const ended=await paused();ended.clear();assert.equal(read(ended,await state()),undefined);
 for(const scope of [null,'b'.repeat(64),'invalid',0]){
  const other=await client(scope).load();
  assert.equal(read(await paused(),await state({workspace:other})),undefined);
 }
 const unbound=structuredClone(await client().load());
 assert.equal((await paused({workspace:unbound})).pending(),false);
});

test('inactive, replaced, missing or cross-mode chats cannot recover and no fallback survives',async()=>{
 for(const changed of [{state:'deleted'},{state:'archived'},{createdAt:3},{id:'c'},{experience:'zeroos'}]){
  const d=await paused(),w=await client().load();
  Object.assign(w.conversations[0],changed);
  assert.equal(read(d,await state({workspace:w})),undefined);
  assert.equal(read(d,await state()),undefined);
 }
 for(const phase of ['saving','uncertain','routing','consent'] as const)assert.equal((await paused({phase})).pending(),false);
 assert.equal((await paused({hadUnconfirmedRequest:true})).pending(),false);
 assert.equal((await paused({experienceForNew:'zeroos'})).pending(),false);
});

test('a newer edit or send wins, including if the fresh read was still waiting',async()=>{
 for(const draft of ['new text',' ']){
  const d=await paused();
  assert.equal(d.take(reopened,access,await state({loading:true}),'pane',1,false,draft),undefined);
  assert.equal(read(d,await state()),undefined);
 }
 assert.equal(read(await paused(),await state({sendSequence:1})),undefined);
 assert.equal(read(await paused(),await state({selectedId:'b'})),undefined);
 const d=await paused();assert.equal(d.take(original,access,await state(),'pane',1,true,''),undefined);
 assert.equal(d.pending(),false);
});

test('each pane gets its own eligible saved row even if the shared last selection or original opening was different',async t=>{
 const d=await paused(),s=await state(),w=s.workspace!;
 assert.equal(d.preferred(access,w,'another pane',1),undefined);
 assert.equal(d.preferred(access,w,'pane',2),undefined);
 const other=new CodingDraft();
 other.pause(Symbol(),access,{...s,selectedId:'b'},'right',1,'Other text');
 const f=await conversationFixture();t.after(()=>f.dispose());
 const restored=new ConversationController(f.navigation,f.build,client(owner,f.fetcher),undefined,undefined,'b',workspace=>d.preferred(access,workspace,'pane',1));
 t.after(()=>restored.dispose());
 await restored.refresh();
 assert.equal(restored.getSnapshot().selectedId,'a');
 assert.equal(read(d,restored.getSnapshot()),text);
 assert.equal(other.take(Symbol(),access,{...s,selectedId:'b'},'right',1,true,''),'Other text');
 assert.equal(f.calls.filter(c=>c.method==='POST').length,0);
});

test('a completed Coding question, an unsent follow-up and mark-read survive a disconnect without replaying the question',async t=>{
 const f=await conversationFixture();t.after(()=>f.dispose());
 const scoped=new ConversationClient(async(input,init)=>{
  const r=await f.fetcher(input,init);
  if(!String(input).includes('/conversations')||!r.ok)return r;
  const body=await r.json() as {data?:{workspace?:unknown;draftScope?:string}};
  if(body.data?.workspace)body.data.draftScope=owner;
  return Response.json(body);
 });
 const first=new ConversationController(f.navigation,f.build,scoped);
 t.after(()=>first.dispose());
 await first.refresh();
 f.navigation.setDraft('What is a counter?');
 await first.send();
 const after=first.getSnapshot();
 assert.equal(after.phase,'idle');
 assert.ok(after.turn,'keep the previous completed turn in the test');
 const row=after.workspace!.conversations.find(c=>c.id===after.selectedId)!;
 assert.equal(row.messages.at(-1)?.role,'assistant');
 f.navigation.setDraft(text);
 await first.viewedReply(row.id,row.messages.at(-1)!.id);
 assert.equal(f.calls.filter(c=>c.path==='/conversations/organize').length,1);
 const before=f.calls.filter(c=>c.method==='POST').length;
 const d=new CodingDraft();
 d.pause(original,access,first.getSnapshot(),'pane',1,f.navigation.getSnapshot().draft);
 assert.equal(d.pending(),true);
 first.dispose();f.navigation.setDraft('');
 d.observe({...access,phase:'unavailable',reachable:false,sessionId:undefined});
 d.observe({...access,phase:'no-session',sessionId:undefined});
 const second=new ConversationController(f.navigation,f.build,scoped,undefined,undefined,undefined,w=>d.preferred(access,w,'pane',1));
 t.after(()=>second.dispose());
 await second.refresh();
 assert.equal(second.getSnapshot().selectedId,row.id);
 assert.equal(read(d,second.getSnapshot()),text);
 assert.equal(f.calls.filter(c=>c.method==='POST').length,before);
});

test('a different conversation answering does not discard the draft, but an in-flight request on this row cannot be replayed',async()=>{
 const active={origin:{id:'test',access:'user',conversationId:'b',userMessageId:'msg',capability:'chat',mode:'chat'},status:'running'} as const;
 assert.equal(read(await paused({active}),await state({active})),text);
 const own={...active,origin:{...active.origin,conversationId:'a'}};
 assert.equal((await paused({active:own})).pending(),false);
});

test('deleting B preserves the binding for A and cannot revive B',async()=>{
 const {CodingSessionDeleteClient}=await import('../src/zer0/navigation/codingSessionDelete');
 const original=await client().load();
 const workspace={...original,conversations:[original.conversations[0]],currentId:'a'};
 const remove=new CodingSessionDeleteClient(async()=>Response.json({ok:true,data:{version:1,conversationId:'b',workspace,draftScope:owner}}));
 const data=await remove.remove({access:'user',conversationId:'b',files:'keep',confirmation:'b'.repeat(64),operationId:'remove-b'});
 assert.equal(read(await paused({workspace:data.workspace}),await state()),text);
 assert.equal((await paused({workspace:data.workspace,selectedId:'b'})).pending(),false);
 assert.equal(read(await paused(),await state({workspace:data.workspace})),undefined,'a mutation cannot unlock text');
});
