// Next6 Step01: real request/publication owners, synthetic homes and scripted providers only.
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import type { WorkspacePayload } from '../src/lib/zeroos/conversationDurability.js';
import type { ChatReply } from '../shared/contracts/chatRequest.js';
import { completionFromSnapshot } from '../src/lib/zeroos/product05ChatState.js';
const top = await fs.mkdtemp(path.join(os.tmpdir(), 'next6-live-outcome-'));
mock.method(os, 'homedir', () => top); syncBuiltinESMExports();
const c = await import('./conversations.js');
const r = await import('./chatRequests.js');
const { partitionFixture } = await import('./contentPartition.fixture.js');
const { resolveContentPartition } = await import('./contentPartition.js');
test.after(async () => { await c.flushConversationWrites(); mock.restoreAll(); syncBuiltinESMExports(); await fs.rm(top, { recursive: true, force: true }); });
let sequence = 0;
async function local(question = 'Public question') {
 const id = `outcome_${++sequence}`, user = { id: `question_${sequence}`, role: 'user' as const, content: question, createdAt: 1 };
 const conversation = { id, title: id, createdAt: 1, updatedAt: 1, messages: [user] };
 const loaded = await c.loadWorkspace('user'); await c.saveWorkspace('user', [...loaded.workspace.conversations, conversation], id, loaded.workspace.revision);
 const origin = { id, access: 'user' as const, conversationId: id, userMessageId: user.id, capability: 'chat' as const, mode: 'chat' as const };
 const body = { requestId: id, conversationId: id, userMessageId: user.id, access: 'user', capability: 'chat', messages: [{ id: user.id, role: user.role, content: user.content }] };
 const saved = async () => (await c.loadWorkspace('user')).workspace.conversations.find(x => x.id === id)!;
 return { origin, body, saved };
}
for (const reason of ['length', 'eos', undefined, 'invented', 'cancelled', 'failed'] as const) test(`Next6 live local reason ${reason ?? 'missing'} is projected without private payload`, async () => {
 const f = await local(); let calls = 0;
 const generate = async () => { calls++; return { ok: true, text: 'Public answer', completionReason: reason, reasoning: 'PRIVATE_REASONING_SENTINEL' } as unknown as ChatReply; };
 const result = await r.runChatRequest(f.origin, f.body, () => true, generate);
 assert.equal(result.status, 'completed');
 assert.equal(result.result?.completionReason, reason === 'length' || reason === 'eos' ? reason : undefined);
 assert.equal(completionFromSnapshot(result), reason === 'length' || reason === 'eos' ? reason : 'unknown');
 const duplicate = await r.runChatRequest(f.origin, f.body, () => true, generate); assert.deepEqual(duplicate, result); assert.equal(calls, 1);
 const saved = await f.saved(); assert.equal(saved.messages.length, 2); assert.equal(saved.messages[1].content, 'Public answer');
 assert.doesNotMatch(JSON.stringify([result, saved]), /PRIVATE_REASONING_SENTINEL|"reasoning":/);
 assert.equal((saved.messages[1] as {completionReason?:string}).completionReason, reason === 'length' || reason === 'eos' ? reason : undefined, 'trusted successful completion is canonical');
});
test('Next6 local cancelled before dispatch never calls provider or publishes length', async () => {
 const f = await local(); r.cancelOwnedChatRequest(f.origin.id); let calls = 0;
 const result = await r.runChatRequest(f.origin, f.body, () => true, async () => { calls++; return { ok: true, text: 'Discard', completionReason: 'length' }; });
 assert.equal(result.status, 'cancelled'); assert.equal(calls, 0); assert.equal(completionFromSnapshot(result), 'unknown'); assert.equal((await f.saved()).messages.length, 1);
});

test('revoking shared Knowledge after generation exposes no answer in recovery, history, or polling', async () => {
 const knowledge = await import('./knowledge.js');
 const marker = 'Do not expose the amber invoice.';
 const source = await knowledge.importSource({name:'invoice.txt',base64:Buffer.from('The amber invoice totals forty-one coins.').toString('base64')});
 try {
  const f = await local('What is the amber invoice total?');
  const result = await r.runChatRequest(f.origin, f.body, () => true, async (_signal, context) => {
   const evidence = await knowledge.retrieve('amber invoice');
   assert.ok(evidence.verify);
   r.requireRecallAtPublication(context, evidence.verify, knowledge.withKnowledgePublication);
   await knowledge.setSourceActive(source.id,false);
   return {ok:true,text:marker,completionReason:'eos',sources:evidence.sources};
  });
  assert.equal(result.status,'interrupted');
  assert.equal((await f.saved()).messages.length,1);
  const returned=JSON.stringify([result, r.chatRequestSnapshots(f.origin.id)]);
  assert.ok(!returned.includes(marker));
  assert.doesNotMatch(returned, /forty-one coins|invoice\.txt/);
 } finally { await knowledge.removeSource(source.id); }
});
test('Next6 local failed provider with length cannot label a successful/shortened outcome', async () => {
 const f = await local(); const result = await r.runChatRequest(f.origin, f.body, () => true, async () => ({ ok: false, error: 'Synthetic failure', completionReason: 'length' }));
 assert.equal(result.status, 'failed'); assert.equal(result.result?.completionReason, undefined); assert.equal(completionFromSnapshot(result), 'unknown');
});
test('Next6 publication frontier wins late cancel; rejected publication remains save_failed', async t => {
 for (const saveFails of [false, true]) {
  const f = await local(), original = fs.rename.bind(fs); let atPublication = false;
  const handle = t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
   if (String(args[1]).endsWith('/conversations/user.json')) { atPublication = true; assert.equal(r.cancelOwnedChatRequest(f.origin.id).cancelled, false); if (saveFails) throw Error('SYNTHETIC_SAVE_FAILURE'); }
   return original(...args);
  });
  let result;
  try { result = await r.runChatRequest(f.origin, f.body, () => true, async () => ({ ok: true, text: 'Public partial answer', completionReason: 'length' })); } finally { handle.mock.restore(); }
  assert.equal(atPublication, true); assert.equal(result.status, saveFails ? 'save_failed' : 'completed');
  assert.equal(completionFromSnapshot(result), saveFails ? 'unknown' : 'length');
  assert.equal(result.assistant?.completionReason, saveFails ? undefined : 'length', 'unsaved recovery is not a canonical completion claim');
  assert.equal(result.assistant?.content, 'Public partial answer', 'failed save retains recoverable public answer');
  assert.equal((await f.saved()).messages.length, saveFails ? 1 : 2);
 }
});

test('a disk write failure keeps no uncommitted Knowledge text to expose on a later poll or duplicate', async t => {
 const knowledge=await import('./knowledge.js');
 const source=await knowledge.importSource({name:'capillary-invoice.txt',base64:Buffer.from('The capillary invoice covers nineteen packets.').toString('base64')});
 try {
  const f=await local('What does the capillary invoice cover?');
  const rename=fs.rename.bind(fs);
  const failure=t.mock.method(fs,'rename', async (...args:Parameters<typeof fs.rename>)=>{
   if (String(args[1]).endsWith('/conversations/user.json')) throw Error('Synthetic disk full');
   return rename(...args);
  });
  let calls=0;
  const generate = async (_signal:AbortSignal, context:Parameters<typeof r.requireRecallAtPublication>[0])=>{
   calls++;
   const evidence=await knowledge.retrieve('capillary invoice');
   assert.ok(evidence.verify);
   r.requireRecallAtPublication(context,evidence.verify,knowledge.withKnowledgePublication);
   return {ok:true,text:'UNCOMMITTED_RESULT',completionReason:'eos' as const,sources:evidence.sources};
  };
  const initial=await r.runChatRequest(f.origin,f.body,()=>true,generate);
  failure.mock.restore();
  assert.equal(initial.status,'save_failed');
  await knowledge.setSourceActive(source.id,false);
  const polled=r.chatRequestSnapshots(f.origin.id);
  const duplicate=await r.runChatRequest(f.origin,f.body,()=>true,generate);
  assert.equal(calls,1);
  assert.doesNotMatch(JSON.stringify([initial,polled,duplicate]),/UNCOMMITTED_RESULT|nineteen packets|capillary-invoice\.txt/);
  assert.equal((await f.saved()).messages.length,1);
 } finally { await knowledge.removeSource(source.id); }
});
for (const reason of ['length', 'eos', undefined, 'invented'] as const) test(`Next6 Personal live reason ${reason ?? 'missing'} keeps existing validation and principal owner`, async t => {
 const f = await partitionFixture(t), scope = await resolveContentPartition(f.ticket, f.binding), owner = c.createConversationOwner(scope);
 const conversation = { id: 'personal', title: 'Synthetic', createdAt: 1, updatedAt: 1, experience: 'zeroos', messages: [{ id: 'question', role: 'user', content: 'Personal question', createdAt: 1 }] };
 await owner.saveWorkspace('user', [conversation], 'personal', 0);
 const origin = { id: `personal_${reason ?? 'missing'}`, access: 'user' as const, conversationId: 'personal', userMessageId: 'question', mode: 'chat' as const, capability: 'chat' as const }; let calls = 0;
 const generate = async () => { calls++; return { ok: true, text: 'Personal answer', completionReason: reason, reasoning: 'PRIVATE_REASONING_SENTINEL' } as unknown as ChatReply; };
 const result = await r.runPersonalChatRequest(scope, origin, () => true, generate);
 assert.equal(result.status, reason === 'invented' ? 'failed' : 'completed');
 assert.equal(completionFromSnapshot(result), reason === 'length' || reason === 'eos' ? reason : 'unknown');
 assert.deepEqual(await r.runPersonalChatRequest(scope, origin, () => true, generate), result); assert.equal(calls, 1);
 assert.deepEqual(await r.readChatRequestSnapshots(origin.id), []);
 const other = await f.issue(), ticket = f.runtime.admit(other.token)!; t.after(() => ticket.release());
 await assert.rejects(r.readPersonalChatRequest(await resolveContentPartition(ticket, f.binding), origin.id));
 const saved = (await owner.loadWorkspace('user')).workspace;
 assert.equal(saved.conversations[0].messages.length, reason === 'invented' ? 1 : 2);
 assert.doesNotMatch(JSON.stringify([result, saved]), /PRIVATE_REASONING_SENTINEL/);
 assert.equal((saved.conversations[0].messages[1] as {completionReason?:string}|undefined)?.completionReason, reason === 'length' || reason === 'eos' ? reason : undefined);
});

for (const reason of ['length', 'eos', undefined, 'invented'] as const) test(`Next6 real local Mac admin → controller settlement (${reason ?? 'missing'})`, async t => {
 const { createStore } = await import('zustand/vanilla');
 const { useZeroOS } = await import('../src/lib/zeroos/store.js');
 const { ConversationDurability } = await import('../src/lib/zeroos/conversationDurability.js');
 const { createChatRequestClient } = await import('../src/lib/zeroos/chatRequest.js');
 const f = await local(), loaded = (await c.loadWorkspace('user')).workspace as unknown as WorkspacePayload;
 const store = createStore<ReturnType<typeof useZeroOS.getState>>(() => ({ ...useZeroOS.getState(), access: 'user' as const, currentId: f.origin.conversationId,
  conversations: loaded.conversations, capability: 'chat' as const, sending: false, nav: 'chat' as const,
  // The fixture has already committed this exact question through the real writer.
  pushUser: () => f.origin.userMessageId }));
 const durability = new ConversationDurability(async (access, rows, currentId, revision) => await c.saveWorkspace(access, rows, currentId, revision) as unknown as WorkspacePayload);
 durability.acceptGeneration('user', loaded); let calls = 0;
 const fetcher: typeof fetch = async (url, init) => {
  const target = new URL(String(url));
  if (target.pathname === '/conversations') return Response.json({ ok: true, data: { workspace: (await c.loadWorkspace('user')).workspace } });
  if (target.pathname === '/ai-runtime/requests') return Response.json({ ok: true, sessionId: r.chatRequestSessionId, requests: await r.readChatRequestSnapshots(target.searchParams.get('requestId') ?? undefined) });
  if (target.pathname === '/ai-runtime/chat') {
   const body = JSON.parse(String(init?.body));
   const request = await r.runChatRequest(r.parseChatOrigin(body, target.pathname), body, () => true, async () => { calls++; return { ok: true, text: 'Public controller answer', completionReason: reason } as ChatReply; });
   return Response.json({ ok: true, request });
  }
  throw Error('Unexpected synthetic route: ' + target.pathname);
 };
 const client = createChatRequestClient({ store, durability, fetch: fetcher, pollMs: 1 }); t.after(() => client.setObservationEnabled(false));
 await client.recoverChatRequest(); const started = client.startChatRequest('Public question', []); assert.ok(started); await started.done;
 const outcome = client.chatRequestView.get().chat05.outcome;
 assert.equal(outcome?.status, 'completed'); assert.equal(outcome?.completionReason ?? 'unknown', reason === 'length' || reason === 'eos' ? reason : 'unknown');
 assert.equal(calls, 1); assert.equal((await f.saved()).messages.length, 2);
 assert.equal(store.getState().conversations.find(x => x.id === f.origin.conversationId)!.messages.at(-1)?.content, 'Public controller answer');
});

test('canonical Mac Chat and Imagine turns refuse prompts before provider and preserve the user turn',async()=>{
 for(const mode of ['chat','image'] as const){
  const f=await local();
  const user={...(await f.saved()).messages[0],content:'Draw n-u-d-e placeholder'};
  const loaded=(await c.loadWorkspace('user')).workspace;
  await c.saveWorkspace('user',loaded.conversations.map(row=>row.id===f.origin.conversationId?{...row,messages:[user]}:row),loaded.currentId,loaded.revision);
  const origin={...f.origin,capability:mode,mode},body={...f.body,capability:mode,messages:[user],...(mode==='image'?{prompt:user.content}:{})};
  const generate=async()=>{assert.fail('The synthetic provider must not run.');};
  const result=await r.runChatRequest(origin,body,()=>true,generate);
  assert.equal(result.status,'failed');
  assert.equal(result.result?.code,'PROMPT_FILTER_BLOCKED');
  assert.deepEqual(await r.runChatRequest(origin,body,()=>true,generate),result);
  assert.equal((await f.saved()).messages.length,1);
 }
});


test('parallel Mac and web chats own their previews, queue status, Stop and publication separately', async () => {
 const {configurePersonalReplyConcurrency}=await import('./parallelReplies.js');
 configurePersonalReplyConcurrency('auto',4*1024**3);
 const mac=await local(),web=await local();
 let macStarted!:()=>void,webStarted!:()=>void,finishMac!:()=>void;
 const macReady=new Promise<void>(ok=>{macStarted=ok;}),webReady=new Promise<void>(ok=>{webStarted=ok;});
 const macWait=new Promise<void>(ok=>{finishMac=ok;});
 const a=r.runChatRequest(mac.origin,mac.body,()=>true,async(_signal,context)=>{
  assert.ok(context.batchAdmission);
  context.batchAdmission.check();context.publicPreview?.({sequence:1,text:'Mac only'});macStarted();
  await macWait;return {ok:true,text:'Mac answer',completionReason:'eos'};
 });
 await macReady;
 const b=r.runChatRequest(web.origin,web.body,()=>true,async(signal,context)=>{
  assert.ok(context.batchAdmission);
  context.batchAdmission.phase('waiting','memory');webStarted();
  await new Promise<void>(ok=>signal.addEventListener('abort',()=>ok(),{once:true}));
  return {ok:false,cancelled:true};
 });
 try {
  await webReady;
  const [macPoll]=await r.readChatRequestSnapshots(mac.origin.id);
  const all=await r.readChatRequestSnapshots();
  assert.equal(all.find(e=>e.origin.id===macPoll.origin.id)?.preview?.text,'Mac only');
  const waiting=all.find(e=>e.origin.id===web.origin.id);
  assert.equal(waiting?.phase,'waiting');assert.equal(waiting?.waitingReason,'memory');assert.equal(waiting?.preview,undefined);
  assert.throws(()=>r.runChatRequest({...mac.origin,id:'same_conversation_busy'},mac.body,()=>true,async()=>({ok:true,text:'should not run'})),/in progress/);
  assert.equal(r.cancelOwnedChatRequest(web.origin.id).cancelled,true);
  assert.equal((await b).status,'cancelled');
  assert.equal((await r.readChatRequestSnapshots(mac.origin.id)).find(e=>e.origin.id===mac.origin.id)?.status,'running');
  finishMac();assert.equal((await a).assistant?.content,'Mac answer');
  assert.equal((await mac.saved()).messages.at(-1)?.content,'Mac answer');assert.equal((await web.saved()).messages.length,1);
 } finally {finishMac();r.cancelOwnedChatRequest(web.origin.id);await Promise.allSettled([a,b]);configurePersonalReplyConcurrency(undefined);}
});

test('a queued Mac reply observes a prompt filter enabled before its dispatch',async t=>{
 const {createIdentityRuntime}=await import('./identity.js');
 const {syntheticNativeConfirmation}=await import('./identity.fixture.js');
 const identity=await partitionFixture(t,'host-local');
 identity.ticket.release();await identity.runtime.close({timeoutMs:2000});
 const runtime=createIdentityRuntime({
  directory:path.join(identity.root,'identity'),listenerAudience:'host-local',
  lifetimes:{admin:{idleMs:60_000,absoluteMs:600_000},personal:{idleMs:60_000,absoluteMs:600_000}},
  hostEntryAuthority:{authorize:async()=>({admin:true,valid:()=>true})},
  nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})},
 });
 assert.equal(await runtime.open(),'ready');
 const issued=await runtime.issueHostSession({description:'Synthetic local policy'});
 const admin=runtime.admit(issued.token,'admin'),ticket=runtime.admit(issued.token);
 assert.ok(admin&&ticket);
 try {
 const scope=await resolveContentPartition(ticket,identity.binding);
 const accountRevision=runtime.hostUsersView(admin,identity.binding).owner.promptFilter.accountRevision;
 const set=(on:boolean,filterRevision:number)=>runtime.hostManage(admin,
  {action:'set-prompt-filter',targetId:'studio',accountRevision,filterRevision,on},identity.binding);
 await set(false,0);
 const f=await local('Draw n-u-d-e placeholder');let dispatched=false;
 const result=await r.runChatRequest(f.origin,f.body,()=>true,async(_signal,context)=>{
  assert.ok(context.batchAdmission);
  context.batchAdmission.check();context.batchAdmission.phase('waiting','memory');
  await set(true,1);
  context.batchAdmission.check();
  dispatched=true;return {ok:true,text:'Should not be generated',completionReason:'eos'};
 },undefined,false,undefined,scope);
 assert.equal(dispatched,false);
 assert.equal(result.status,'failed');assert.equal(result.result?.code,'PROMPT_FILTER_BLOCKED');
 assert.equal((await f.saved()).messages.length,1);
 } finally {admin.release();ticket.release();assert.equal(await runtime.close({timeoutMs:2000}),'clean');}
});
