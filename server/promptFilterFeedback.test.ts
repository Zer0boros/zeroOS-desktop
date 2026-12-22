/** Routine-safe: synthetic local accounts, in-memory signed HTTP, no model, sockets, installed apps or owner state. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {p3PrivateFixture} from './p3Private.fixture.js';
import type {EffectConfirmationBinding} from './identity.js';
import {syntheticNativeConfirmation} from './identity.fixture.js';

test('signed Mac Admin can disable the default filter only with fresh exact-target confirmation', async t => {
  let allowed = true;
  let received: Readonly<EffectConfirmationBinding> | undefined;
  const f = await p3PrivateFixture(t, undefined, {nativeConfirmation: {
    ...syntheticNativeConfirmation,
    confirmEffect: async effect => {received = effect; return {valid: () => allowed};},
  }});
  allowed = false;
  const row = f.identity.hostUsersView(f.admin, f.binding).people[0] as unknown as {id:string; promptFilter?:{on:boolean;revision:number;accountRevision:number}};
  assert.equal(row.promptFilter?.on, true);
  const input = {action:'set-prompt-filter', targetId:row.id, accountRevision:row.promptFilter!.accountRevision, filterRevision:0, on:false};
  await assert.rejects(f.identity.hostManage(f.admin,input,f.binding));
  assert.equal(received?.effect.target, row.id + ': disable prompt filter');
  allowed = true;
  assert.equal((await f.identity.hostManage(f.admin,input,f.binding)).status,'confirmed');
  await assert.rejects(f.identity.hostManage(f.admin,input,f.binding));
  const view=f.identity.hostUsersView(f.admin,f.binding);
  assert.equal((view.people[0] as unknown as typeof row).promptFilter?.on,false);
  assert.equal((view.people[1] as unknown as typeof row).promptFilter?.on,true);
});

test('native Bad response accepts one stored image, deduplicates, and rejects an arbitrary account selector', async t => {
  const f = await p3PrivateFixture(t);
  const enrolled = await f.enroll();
  await f.approve(enrolled.done);
  await f.client.login(enrolled.done.credentialId);
  const send = (body:Record<string,unknown>) => f.client.request('POST','/feedback/bad-response',body);
  const request = {kind:'image',imageId:f.imageId};
  const transport = await send(request);
  assert.equal(transport.status,200,transport.text);
  assert.equal(transport.value.data.status,'recorded');
  assert.deepEqual((await send(request)).value.data,transport.value.data);
  assert.equal((await send({...request,imageId:randomUUID()})).status,404);
  assert.equal((await send({...request,account:f.accounts[1].id})).status,400);
});

test('bounded prompt rules normalize common variants and leave benign cases alone', async () => {
  const {checkPromptFilter} = await import('./promptFilterFeedback.js');
  for (const input of ['Draw ＮＵＤＥ placeholder', 'Draw n-u-d-e placeholder', 'Draw n\u200bude placeholder', 'Draw p0rn placeholder', 'Draw NÚDE placeholder']) {
    assert.throws(() => checkPromptFilter(input, 'image'), {code:'PROMPT_FILTER_BLOCKED'});
    assert.throws(() => checkPromptFilter(input, 'chat'), {code:'PROMPT_FILTER_BLOCKED'});
    assert.doesNotThrow(() => checkPromptFilter(input,'image',false));
  }
  for(const input of ['Draw a nude colour palette', 'Show naked eye astronomy', 'Draw a naked mole rat', 'Explain why nudity is controversial', 'Draw a prawn in a blue cart']) {
    assert.doesNotThrow(() => checkPromptFilter(input,'chat'));
    if(!input.startsWith('Explain'))assert.doesNotThrow(() => checkPromptFilter(input,'image'));
  }
});

test('Personal image route checks its live per-account prompt setting before invoking the engine', async t => {
  const f=await p3PrivateFixture(t);
  const joined=await f.enroll();
  await f.approve(joined.done);
  await f.client.login(joined.done.credentialId);
  const context=(await f.client.request('GET','/context')).value.data;
  const image=(input:Record<string,unknown>)=>f.client.request('POST','/imagine/generate?grant='+context.toolGrantRevision,input);
  const body={prompt:'Draw n-u-d-e placeholder',requestId:randomUUID()};
  const blocked=await image(body);
  assert.equal(blocked.status,422,blocked.text);
  assert.equal(blocked.value.error.code,'PROMPT_FILTER_BLOCKED');
  assert.equal((await image({...body,filterEnabled:false})).status,403);
  const row=f.identity.hostUsersView(f.admin,f.binding).people[0];
  await f.identity.hostManage(f.admin,{action:'set-prompt-filter',targetId:row.id,accountRevision:row.accountRevision,filterRevision:0,on:false},f.binding);
  const passed=await image(body);
  assert.notEqual(passed.value.error?.code,'PROMPT_FILTER_BLOCKED');
  assert.equal(passed.value.error?.code,'PERSONAL_IMAGINE_UNAVAILABLE','inert fixture engine stays unavailable');
  assert.equal((await f.client.request('GET','/imagine?grant='+context.toolGrantRevision)).value.data.images.length,1);
});

test('bad response flags survive clean restart and leave no data after Mac account deletion', async t => {
  const f=await p3PrivateFixture(t);
  const joined=await f.enroll();
  await f.approve(joined.done);
  await f.client.login(joined.done.credentialId);
  const report=()=>f.client.request('POST','/feedback/bad-response',{kind:'image',imageId:f.imageId});
  const receipt=(await report()).value.data;
  assert.equal(receipt.status,'recorded');
  const before=f.identity.hostBadResponses(f.admin,f.binding);
  assert.deepEqual(Object.keys(before[0]).sort(),['at','kind','reportId','reporter']);
  assert.ok(!JSON.stringify(before).includes(f.imageId));
  const view=f.identity.hostUsersView(f.admin,f.binding);
  await f.identity.hostManage(f.admin,{action:'set-prompt-filter',targetId:'studio',accountRevision:view.owner.promptFilter.accountRevision,filterRevision:0,on:false},f.binding);
  const row=view.people[0];
  await f.identity.hostManage(f.admin,{action:'set-prompt-filter',targetId:row.id,accountRevision:row.accountRevision,filterRevision:0,on:false},f.binding);
  await f.restart();
  await f.client.login(joined.done.credentialId);
  assert.deepEqual((await report()).value.data,receipt);
  const host=await f.identity.issueHostSession({description:'Synthetic deletion admin'}),admin=f.identity.admit(host.token,'admin')!;
  try{
    const r=f.identity.hostUsersView(admin,f.binding).people[0];
    await f.identity.hostManage(admin,{action:'delete-user',targetId:r.id,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision},f.binding);
    assert.deepEqual(f.identity.hostBadResponses(admin,f.binding),[]);
    assert.deepEqual(f.identity.snapshot()!.promptFilters,[{account:'studio',on:false,revision:1}]);
  }finally{admin.release();}
});

test('Bad response rejects an ordinary user message and an invented assistant identifier',async t=>{
  const f=await p3PrivateFixture(t),joined=await f.enroll();
  await f.approve(joined.done);
  await f.client.login(joined.done.credentialId);
  for(const messageId of ['u0','reply_'+'a'.repeat(64)]) {
    const r=await f.client.request('POST','/feedback/bad-response',{kind:'reply',conversationId:'text-active',messageId});
    assert.equal(r.status,404,r.text);
  }
  assert.deepEqual(f.identity.hostBadResponses(f.admin,f.binding),[]);
});

test('real canonical Personal completion is reportable, but only on its own account',async t=>{
  const f=await p3PrivateFixture(t),joined=await f.enroll();
  await f.approve(joined.done);
  await f.client.login(joined.done.credentialId);
  const ticket=f.identity.admitDeviceRemote(f.client.cookie().split('=')[1],f.connection.handle)!;
  const {resolveContentPartition}=await import('./contentPartition.js');
  const {runPersonalChatRequest}=await import('./chatRequests.js');
  const scope=await resolveContentPartition(ticket,f.binding);
  let messageId:string;
  try{
    const origin={id:randomUUID(),access:'user' as const,conversationId:'text-active',userMessageId:'u0',mode:'chat' as const,capability:'chat' as const};
    const generated=await runPersonalChatRequest(scope,origin,()=>true,async()=>({ok:true,text:'Synthetic saved response',completionReason:'eos'}));
    assert.equal(generated.status,'completed');
    messageId=generated.assistant!.id;
  }finally{ticket.release();}
  const body={kind:'reply',conversationId:'text-active',messageId};
  const report=await f.client.request('POST','/feedback/bad-response',body);
  assert.equal(report.status,200,report.text);
  assert.equal(f.identity.hostBadResponses(f.admin,f.binding)[0].kind,'reply');
  assert.doesNotMatch(JSON.stringify(f.identity.snapshot()!.badResponses),/Synthetic saved response|text-active/);
  const {p3Client,p3Peer}=await import('./p3Private.fixture.js');
  const otherPeer=f.a.issue({...p3Peer,stableId:'second-synthetic-node'});
  const other=p3Client(input=>f.invoke(input,otherPeer.handle));
  const enrolled=await f.enroll(other,f.accounts[1].id);
  await f.approve(enrolled.done,f.accounts[1].id);await other.login(enrolled.done.credentialId);
  assert.equal((await other.request('POST','/feedback/bad-response',body)).status,404);
  const personal=f.identity.admitDeviceRemote(other.cookie().split('=')[1],otherPeer.handle)!;
  try{assert.throws(()=>f.identity.hostBadResponses(personal,f.binding));}finally{personal.release();}
});

test('current readers preserve v10 filter and report metadata through a protected copy',async t=>{
  const f=await p3PrivateFixture(t),joined=await f.enroll();
  await f.approve(joined.done);await f.client.login(joined.done.credentialId);
  assert.equal((await f.client.request('POST','/feedback/bad-response',{kind:'image',imageId:f.imageId})).status,200);
  const row=f.identity.hostUsersView(f.admin,f.binding).people[0];
  await f.identity.hostManage(f.admin,{action:'set-prompt-filter',targetId:row.id,accountRevision:row.accountRevision,filterRevision:0,on:false},f.binding);
  const fs=await import('node:fs/promises'),path=await import('node:path');
  const {readIdentityCheckpoint,protectIdentityBackupCapture,parseIdentityStore}=await import('./identity.js');
  const {execFileSync}=await import('node:child_process');
  const root=path.join(f.binding.selection.workspaceParent,'protected-copy');
  await fs.cp(f.root,root,{recursive:true});
  const source=path.join(f.root,'identity','store.json'),original=await fs.readFile(source,'utf8');
  await protectIdentityBackupCapture(f.root,root);
  const captured=await readIdentityCheckpoint(root);
  assert.equal(captured!.store.schemaVersion,10);
  assert.deepEqual(captured!.store.promptFilters,f.identity.snapshot()!.promptFilters);
  assert.deepEqual(captured!.store.badResponses,f.identity.snapshot()!.badResponses);
  assert.equal(await fs.readFile(source,'utf8'),original);
  assert.throws(()=>parseIdentityStore(JSON.stringify({...captured!.store,schemaVersion:9})),/store/);
  const script="import sys,pathlib;sys.path.insert(0,'scripts');import content_layout as c,restore_promotion as r,private_connection as p;root=pathlib.Path(sys.argv[1]);assert c.read_layout(root)['layoutVersion']==2;store,evidence=r.identity_evidence(root);assert store['schemaVersion']==10 and p.enrolled(store) and evidence['operationId']";
  execFileSync('/usr/bin/python3',['-B','-c',script,root]);
});

test('bounded signed reporting returns Retry-After without deleting the existing flag',async t=>{
  const f=await p3PrivateFixture(t),joined=await f.enroll();
  await f.approve(joined.done);await f.client.login(joined.done.credentialId);
  const submit=()=>f.client.request('POST','/feedback/bad-response',{kind:'image',imageId:f.imageId});
  const first=await submit();assert.equal(first.status,200,first.text);
  for(let n=1;n<8;n++)assert.deepEqual((await submit()).value.data,first.value.data);
  const full=await submit();
  assert.equal(full.status,429,full.text);
  assert.equal(full.value.error.code,'BAD_RESPONSE_LIMIT');
  assert.equal(full.headers['retry-after'],'60');
  assert.equal(f.identity.hostBadResponses(f.admin,f.binding).length,1);
});

test('legacy local-only Mac Owner can switch OFF and ON without acquiring remote authority',async t=>{
 const fs=await import('node:fs/promises'),path=await import('node:path');
 const {execFileSync}=await import('node:child_process');
 const {partitionFixture}=await import('./contentPartition.fixture.js');
 const {createIdentityRuntime,parseIdentityStore,readIdentityCheckpoint}=await import('./identity.js');
 const {captureDataRoot}=await import('./backupCapture.js');
 const f=await partitionFixture(t,'host-local');
 const options={directory:path.join(f.root,'identity'),listenerAudience:'host-local' as const,
   lifetimes:{admin:{idleMs:60_000,absoluteMs:600_000},personal:{idleMs:60_000,absoluteMs:600_000}},
   hostEntryAuthority:{authorize:async()=>({admin:true,valid:()=>true})},
   nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})}};
 f.ticket.release();await f.runtime.close({timeoutMs:2000});
 const runtime=createIdentityRuntime(options);assert.equal(await runtime.open(),'ready');
 const admin=runtime.admit((await runtime.issueHostSession({description:'Synthetic local Owner'})).token,'admin')!;
 try{
  const before=runtime.snapshot()!;
  assert.equal(before.schemaVersion,2);
  assert.equal(runtime.hostUsersView(admin,f.binding).owner.promptFilter.on,true);
  const set=(on:boolean,filterRevision:number)=>runtime.hostManage(admin,{action:'set-prompt-filter',targetId:'studio',
   accountRevision:before.accounts[0].revision,filterRevision,on},f.binding);
  await set(false,0);
  const off=(await readIdentityCheckpoint(f.root))!.store;
  assert.equal(off.schemaVersion,10);
  assert.deepEqual(off.promptFilters,[{account:'studio',on:false,revision:1}]);
  assert.deepEqual(off.accounts,before.accounts);
  for(const field of ['remote','management','enrolledAuthority','badResponses','selfDeletions','roles'] as const)
   assert.ok(!Object.hasOwn(off,field));
  for(const extra of [{management:{version:1}},{remote:null},{enrolledAuthority:{}},{badResponses:[]},{selfDeletions:[]},{roles:[]}])
   assert.throws(()=>parseIdentityStore(JSON.stringify({...off,...extra})));
  const capture=await captureDataRoot(f.root,{temporaryRoot:f.top,captureIdentity:async work=>{
   const fence=await runtime.beginBackupCapture(f.root);try{await fence.wait(work());}finally{fence.release();}
  }});
  try{
   const copy=await readIdentityCheckpoint(capture.dataRoot);
   assert.deepEqual(copy!.store,off);
   const program="import sys,pathlib;sys.path.insert(0,'scripts');import content_layout as c,restore_promotion as r,private_connection as p;root=pathlib.Path(sys.argv[1]);assert c.read_layout(root)['layoutVersion']==1;s,e=r.identity_evidence(root);assert s['schemaVersion']==10 and p.enrolled(s) is None and e['operationId']";
   execFileSync('/usr/bin/python3',['-B','-c',program,capture.dataRoot]);
   const restored=createIdentityRuntime({...options,directory:path.join(capture.dataRoot,'identity')});
   try {
    assert.equal(await restored.open(),'ready');
    assert.equal(restored.snapshot()!.accounts[0].hold?.kind,'restore');
    assert.equal(restored.snapshot()!.epoch,off.epoch+1);
    assert.deepEqual(restored.snapshot()!.promptFilters,off.promptFilters);
    assert.ok(!('remote' in restored.snapshot()!));
    const content=await restored.issueHostSession({description:'Synthetic restored Owner'});
    assert.equal(restored.admit(content.token,'personal'),null);
   } finally {await restored.close({timeoutMs:2000});}
  }finally{await capture.cleanup();}
  await set(true,1);
 } finally {admin.release();await runtime.close({timeoutMs:2000});}
 const reopened=createIdentityRuntime(options);
 try{
  assert.equal(await reopened.open(),'ready');
  assert.deepEqual(reopened.snapshot()!.promptFilters,[{account:'studio',on:true,revision:2}]);
  assert.equal(reopened.snapshot()!.accounts[0].hold,null);
  assert.ok(!('remote' in reopened.snapshot()!));
 } finally {await reopened.close({timeoutMs:2000});}
});
