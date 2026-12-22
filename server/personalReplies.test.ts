import test from 'node:test';
import assert from 'node:assert/strict';
import {partitionFixture} from './contentPartition.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import {createConversationOwner,validatePersonalWorkspace} from './conversations.js';
const row={id:'same',title:'Personal',createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'question',role:'user',content:'PRIVATE QUESTION',createdAt:1}]};
test('Personal reply reservation publishes only plain text through the existing owner',async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),owner=createConversationOwner(scope);
 await owner.saveWorkspace('user',[row],'same',0);
 assert.equal(typeof owner.reserveTextReply,'function','Personal canonical text reservation must exist');
 const turn=await owner.reserveTextReply('same','question');
 assert.deepEqual(turn.messages,[{role:'user',content:'PRIVATE QUESTION'}],'only canonical Personal text enters provider');
 await turn.publish({id:'reply_one',role:'assistant',content:'PRIVATE REPLY',createdAt:2});
 const reopened=(await createConversationOwner(scope).loadWorkspace('user')).workspace;
 assert.equal(reopened.conversations[0].messages[1].content,'PRIVATE REPLY');validatePersonalWorkspace(reopened);
 await assert.rejects(turn.publish({id:'reply_two',role:'assistant',content:'duplicate',createdAt:2}));
});
test('Personal reply reservation refuses changed history and released admission',async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),owner=createConversationOwner(scope);
 await owner.saveWorkspace('user',[row],'same',0);const turn=await owner.reserveTextReply('same','question');
 await assert.rejects(owner.saveWorkspace('user',[{...row,messages:[{...row.messages[0],content:'changed'}]}],'same',1),/active reply/);turn.release();
 await owner.saveWorkspace('user',[{...row,messages:[{...row.messages[0],content:'changed'}]}],'same',1);
 await assert.rejects(turn.publish({id:'reply',role:'assistant',content:'stale',createdAt:2}),/ended/);
 const fresh=await owner.reserveTextReply('same','question');f.ticket.release();
 await assert.rejects(fresh.publish({id:'reply',role:'assistant',content:'released',createdAt:2}));
});

test('shared request owner isolates Personal input and results from local Chat',async t=>{
 const requests=await import('./chatRequests.js');
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),owner=createConversationOwner(scope);
 await owner.saveWorkspace('user',[row],'same',0);
 const origin={id:'personal_one',conversationId:'same',userMessageId:'question',access:'user',capability:'chat',mode:'chat'} as const;
 let input:unknown;
 const result=await requests.runPersonalChatRequest(scope,origin,()=>true,async(_signal,context)=>{
  const {checkPromptFilter,publicPreview,...personal}=context;
  assert.equal(typeof checkPromptFilter,'function');
  // live-typing-1: the only addition is the request's own write-only preview sink (no input data).
  assert.equal(typeof publicPreview,'function');
  assert.deepEqual(Object.keys(personal),['personalMessages']);
  input=personal.personalMessages;
  return {ok:true,text:'answer'};
 });
 assert.deepEqual(input,[{role:'user',content:'PRIVATE QUESTION'}]);assert.equal(result.status,'completed');
 assert.deepEqual(requests.chatRequestSnapshots(origin.id),[],'host snapshots must never include Personal');
 assert.deepEqual(await requests.readChatRequestSnapshots(origin.id),[],'async host snapshots must never include Personal');
 assert.equal((await requests.readPersonalChatRequest(scope,origin.id)).assistant?.content,'answer');
 const other=await f.issue(),otherTicket=f.runtime.admit(other.token)!;t.after(()=>otherTicket.release());const otherScope=await resolveContentPartition(otherTicket,f.binding);
 await assert.rejects(requests.readPersonalChatRequest(otherScope,origin.id),'another session must not read a request result');
 f.ticket.release();await assert.rejects(requests.readPersonalChatRequest(scope,origin.id),'released scope cannot read a result');
});

for (const matched of [false, true]) {
 test(`Personal Recall reads the canonical passage workspace ${matched ? 'again for a match' : 'only once for an empty search'}`, async t => {
  const fs = (await import('node:fs/promises')).default;
  const path = await import('node:path');
  const requests = await import('./chatRequests.js');
  const fixture = await partitionFixture(t);
  const scope = await resolveContentPartition(fixture.ticket, fixture.binding);
  const owner = createConversationOwner(scope);
  const question = 'What is the orchidcanary bicycle?';
  const chat = {...row, messages: [{...row.messages[0], content: question}]};
  const fact = 'Remember: the orchidcanary bicycle is a blue Gazelle.';
  const history = {...row, id: 'history', messages: [{...row.messages[0], id: 'fact', content: fact}]};
  await owner.saveWorkspace('user', matched ? [chat, history] : [chat], chat.id, 0);

  const file = path.join(fixture.personal, 'conversations', 'user.json');
  const open = fs.open.bind(fs);
  let reads = 0;
  t.mock.method(fs, 'open', (...args: Parameters<typeof fs.open>) => {
   if (args[0] === file) reads++;
   return open(...args);
  });
  const {setTimingSinkForTests} = await import('./requestTiming.js');
  const observations: {stage: string, reads: number}[] = [];
  setTimingSinkForTests(line => {
   if (line.startsWith('[timing] stage=recall_done request=read_count ')) {
    observations.push({stage:'recall_done', reads});
   }
  });
  t.after(() => setTimingSinkForTests());
  let evidence: string[] = [];
  const result = await requests.runPersonalChatRequest(scope, {
   id: 'read_count', conversationId: chat.id, userMessageId: 'question', access: 'user', capability: 'chat', mode: 'chat',
  }, () => true, async (_signal, context) => {
   observations.push({stage:'generate', reads});
   evidence = requests.withPersonalRecall<{role: string, content: string}>(context, context.personalMessages ?? [])
    .filter(message => message.role === 'system').map(message => message.content);
   return {ok: true, text: 'answer'};
  });
  assert.equal(result.status, 'completed');
  assert.equal(evidence.length, matched ? 1 : 0);
  if (matched) assert.ok(evidence[0].includes(fact));
  // One read reserves the user's turn. The next searches canonical history.
  // Only a match needs the third read to resolve a passage before generation.
  const expectedReads = matched ? 3 : 2;
  assert.deepEqual(observations, [
   {stage:'recall_done', reads:expectedReads},
   {stage:'generate', reads:expectedReads},
  ]);
 });
}

test('released ticket fences delayed output and cannot leak a save_failed reply',async t=>{
 const requests=await import('./chatRequests.js'),f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),owner=createConversationOwner(scope);
 await owner.saveWorkspace('user',[row],'same',0);let finish!:(v:{ok:boolean;text:string})=>void,entered!:()=>void;const ready=new Promise<void>(r=>entered=r);
 const pending=requests.runPersonalChatRequest(scope,{id:'late',conversationId:'same',userMessageId:'question',access:'user',capability:'chat',mode:'chat'},()=>true,async()=>{entered();return new Promise(r=>finish=r);});
 await ready;f.ticket.release();finish({ok:true,text:'MUST NOT LEAK'});await assert.rejects(pending);
 const raw=JSON.parse(await (await import('node:fs/promises')).readFile((await import('node:path')).join(f.personal,'conversations/user.json'),'utf8'));
 assert.equal(raw.conversations[0].messages.length,1,'late reply never published');assert.deepEqual(requests.chatRequestSnapshots('late'),[]);
});

test('private generation route is closed by default and opt-in preserves exact guard',async()=>{
 const {privateRequestGuard,PRIVATE_HOST,PRIVATE_ORIGIN}=await import('./privateRequestGuard.js');
 const req={method:'POST',url:'/chat',rawHeaders:['Host',PRIVATE_HOST,'Origin',PRIVATE_ORIGIN,'Content-Type','application/json','Content-Length','2','X-Zeroos-Personal','1']};
 assert.throws(()=>privateRequestGuard(req));assert.equal(privateRequestGuard(req,true).target,'/chat');
 assert.throws(()=>privateRequestGuard({...req,rawHeaders:req.rawHeaders.map(v=>v===PRIVATE_ORIGIN?'https://wrong.invalid':v)},true));
});

test('Personal cancellation is scoped and duplicate requests do not execute twice',async t=>{
 const r=await import('./chatRequests.js'),f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),owner=createConversationOwner(scope);await owner.saveWorkspace('user',[row],'same',0);
 let finish!:(v:{ok:boolean;text:string})=>void,entered!:()=>void,calls=0;const ready=new Promise<void>(x=>entered=x);
 const origin={id:'duplicate',conversationId:'same',userMessageId:'question',access:'user',capability:'chat',mode:'chat'} as const;
 const generate=async()=>{calls++;entered();return new Promise<{ok:boolean;text:string}>(x=>finish=x);};
 const a=r.runPersonalChatRequest(scope,origin,()=>true,generate);await ready;const b=r.runPersonalChatRequest(scope,origin,()=>true,generate);
 r.cancelOwnedChatRequest('duplicate');assert.equal((await r.readPersonalChatRequest(scope,'duplicate')).status,'running','local cancel cannot address Personal');
 r.cancelPersonalChatRequest(scope,'duplicate');finish({ok:true,text:'cancelled text'});
 assert.equal((await a).status,'cancelled');assert.equal((await b).status,'cancelled');assert.equal(calls,1);assert.equal((await owner.loadWorkspace('user')).workspace.conversations[0].messages.length,1);
});
test('same identifiers in distinct roots remain isolated and provider errors stay generic',async t=>{
 const r=await import('./chatRequests.js');
 for(const text of ['ROOT A','ROOT B']){
  const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),o=createConversationOwner(scope);await o.saveWorkspace('user',[{...row,messages:[{...row.messages[0],content:text}]}],'same',0);
  const result=await r.runPersonalChatRequest(scope,{id:'same_request',conversationId:'same',userMessageId:'question',access:'user',capability:'chat',mode:'chat'},()=>true,async(_s,c)=>{assert.equal(c.personalMessages![0].content,text);throw Error('PRIVATE ABSOLUTE PATH');});
  assert.equal(result.status,'failed');assert.equal(JSON.stringify(result).includes('PRIVATE ABSOLUTE PATH'),false);assert.equal(result.assistant,undefined);
 }
});
test('shared Stop observes a non-content identity and cancels Personal work',async t=>{
 const r=await import('./chatRequests.js'),f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),o=createConversationOwner(scope);await o.saveWorkspace('user',[row],'same',0);
 let finish!:(v:{ok:boolean;text:string})=>void,entered!:()=>void;const ready=new Promise<void>(x=>entered=x);
 const pending=r.runPersonalChatRequest(scope,{id:'stop_private',conversationId:'same',userMessageId:'question',access:'user',capability:'chat',mode:'chat'},()=>true,async()=>{entered();return new Promise(x=>finish=x);});await ready;
 const observed=r.observeChatShutdown();assert.ok(observed);assert.notEqual(observed.requestId,'stop_private');assert.equal(JSON.stringify(observed).includes(f.root),false);
 const stop=r.beginConfirmedChatShutdown(observed);finish({ok:true,text:'must discard'});assert.equal((await pending).status,'cancelled');await stop.settled;stop.release();
});

test('Personal publication rechecks cancellation at the atomic write frontier',async t=>{
 const fs=await import('node:fs/promises'),path=await import('node:path');const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),o=createConversationOwner(scope);await o.saveWorkspace('user',[row],'same',0);
 let valid=true;const turn=await o.reserveTextReply('same','question',()=>{if(!valid)throw Error('cancelled at write');}),open=fs.default.open.bind(fs.default);
 t.mock.method(fs.default,'open',async(...args:Parameters<typeof fs.default.open>)=>{const h=await open(...args);if(String(args[0]).includes('user.json.tmp'))valid=false;return h;});
 await assert.rejects(turn.publish({id:'frontier_reply',role:'assistant',content:'never written',createdAt:2}),/cancelled at write/);
 const w=JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8'));assert.equal(w.conversations[0].messages.length,1,'write frontier must preserve original bytes');
});

test('local cancellation cannot cancel an active Personal request with a previously used local ID',async t=>{
 const r=await import('./chatRequests.js'),f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),o=createConversationOwner(scope);await o.saveWorkspace('user',[row],'same',0);
 const origin={id:'host_collision',conversationId:'same',userMessageId:'question',access:'user',capability:'chat',mode:'chat'} as const;
 // Missing local destination still records a host request identity; no provider executes.
 await r.runChatRequest(origin,{},()=>true,async()=>{throw Error('local provider must not run');});
 let finish!:(v:{ok:boolean;text:string})=>void,entered!:()=>void;const ready=new Promise<void>(x=>entered=x);
 const work=r.runPersonalChatRequest(scope,origin,()=>true,async()=>{entered();return new Promise(x=>finish=x);});await ready;
 r.cancelOwnedChatRequest(origin.id);finish({ok:true,text:'Personal survives local cancellation'});
 assert.equal((await work).status,'completed','same-ID local cancellation must not cancel Personal');
});
test('two sessions share the writer and capture fences a pending reply',async t=>{
 const {withPersonalCapture}=await import('./personalContentQueue.js'),f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),o=createConversationOwner(scope);await o.saveWorkspace('user',[row],'same',0);
 const session=await f.issue(),ticket=f.runtime.admit(session.token)!;t.after(()=>ticket.release());const other=createConversationOwner(await resolveContentPartition(ticket,f.binding));
 const turn=await o.reserveTextReply('same','question');
 await withPersonalCapture(f.root,async()=>{
  await assert.rejects(turn.publish({id:'capture_reply',role:'assistant',content:'not during capture',createdAt:2}),'capture excludes reply writer');
 });
 turn.release();const fresh=await o.reserveTextReply('same','question');await assert.rejects(other.saveWorkspace('user',[{...row,title:'other session changed'}],'same',1),/active reply/);fresh.release();await other.saveWorkspace('user',[{...row,title:'other session changed'}],'same',1);
 await assert.rejects(fresh.publish({id:'concurrent_reply',role:'assistant',content:'stale',createdAt:2}),/ended/,'released generation cannot publish after another session edits');
 assert.equal((await o.loadWorkspace('user')).workspace.conversations[0].messages.length,1);
});
test('root drift during provider await refuses output without publishing',async t=>{
 const fs=await import('node:fs/promises'),path=await import('node:path'),r=await import('./chatRequests.js'),f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),o=createConversationOwner(scope);await o.saveWorkspace('user',[row],'same',0);
 let finish!:(v:{ok:boolean;text:string})=>void,entered!:()=>void;const ready=new Promise<void>(x=>entered=x);
 const work=r.runPersonalChatRequest(scope,{id:'root_drift',conversationId:'same',userMessageId:'question',access:'user',capability:'chat',mode:'chat'},()=>true,async()=>{entered();return new Promise(x=>finish=x);});await ready;
 const config=path.join(f.config,'config.json');const bytes=await fs.readFile(config);await fs.writeFile(config,JSON.stringify({dataRoot:f.root+'-changed',layoutVersion:2}));
 finish({ok:true,text:'ROOT SECRET'});await assert.rejects(work);await fs.writeFile(config,bytes);
 const w=JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8'));assert.equal(w.conversations[0].messages.length,1);
});

for(const dimension of ['accountRevision','partition','epoch','root','store'] as const)test(`poll refuses a live scope differing only in ${dimension}`,async t=>{
 const fs=await import('node:fs/promises'),path=await import('node:path'),{randomUUID}=await import('node:crypto'),{RequiredRootBinding}=await import('./identitySelection.js'),r=await import('./chatRequests.js');
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),owner=createConversationOwner(scope);await owner.saveWorkspace('user',[row],'same',0);
 const origin={id:'binding_'+dimension,conversationId:'same',userMessageId:'question',access:'user',capability:'chat',mode:'chat'} as const;
 assert.equal((await r.runPersonalChatRequest(scope,origin,()=>true,async()=>{throw Error('synthetic provider failure');})).status,'failed');
 // White-box isolation of one key dimension, not a supported production transition.
 const runtime=f.runtime as unknown as {store:{epoch:number;storeId:string;accounts:Array<{id:string;revision:number}>};options:{directory:string}};
 let binding=f.binding;
 if(dimension==='accountRevision')runtime.store.accounts.find(a=>a.id===f.person!.id)!.revision++;
 if(dimension==='epoch'){runtime.store.epoch++;(f.ticket.session as {epoch:number}).epoch++;}
 if(dimension==='partition'||dimension==='store'){
  const manifest={...f.manifest};if(dimension==='partition')manifest.partitionId=randomUUID();else{runtime.store.storeId=randomUUID();manifest.storeId=runtime.store.storeId;const identityFile=path.join(f.root,'identity/store.json'),identity=JSON.parse(await fs.readFile(identityFile,'utf8'));identity.storeId=runtime.store.storeId;await fs.writeFile(identityFile,JSON.stringify(identity));}
  // rb3-r5 (ruling 21): a registered partition lives at personal/<partitionId>, so a changed partition moves with its relative path.
  const dir=dimension==='partition'?path.join(f.root,'personal',manifest.partitionId):f.personal;if(dir!==f.personal){await fs.rename(f.personal,dir);(runtime.store.accounts.find(a=>a.id===f.person!.id) as unknown as {partitionId:string}).partitionId=manifest.partitionId;
   const identityFile=path.join(f.root,'identity/store.json'),identity=JSON.parse(await fs.readFile(identityFile,'utf8'));identity.accounts.find((a:{id:string})=>a.id===f.person!.id).partitionId=manifest.partitionId;await fs.writeFile(identityFile,JSON.stringify(identity));}
  await fs.writeFile(path.join(dir,'partition.json'),JSON.stringify(manifest));
  const file=path.join(f.root,'content-layout.json'),layout=JSON.parse(await fs.readFile(file,'utf8'));layout.storeId=manifest.storeId;const entry=layout.partitions.find((p:{principal:string})=>p.principal===f.person!.id);entry.partitionId=manifest.partitionId;entry.relativePath='personal/'+manifest.partitionId;await fs.writeFile(file,JSON.stringify(layout));
 }
 if(dimension==='root'){
  const root=f.root+'-moved';await fs.rename(f.root,root);runtime.options.directory=path.join(root,'identity');
  await fs.writeFile(path.join(f.config,'config.json'),JSON.stringify({dataRoot:root,layoutVersion:2}));binding=new RequiredRootBinding({...f.binding.selection,root});
 }
 const ticket=f.runtime.admit(f.session.token)!;assert.ok(ticket,'same session remains live in isolated predicate probe');t.after(()=>ticket.release());
 const changed=await resolveContentPartition(ticket,binding);assert.equal(changed.sessionId,scope.sessionId);changed.check();
 await assert.rejects(r.readPersonalChatRequest(changed,origin.id),`poll key must bind ${dimension}`);
});

test('Personal provider context is opaque live and ends with its reservation',async t=>{
 const r=await import('./chatRequests.js'),f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),o=createConversationOwner(scope);await o.saveWorkspace('user',[row],'same',0);
 assert.equal(typeof r.checkPersonalChatContext,'function','opaque Personal provider context checker must exist');let captured:Parameters<typeof r.checkPersonalChatContext>[0]|undefined;
 const result=await r.runPersonalChatRequest(scope,{id:'opaque_provider',conversationId:'same',userMessageId:'question',access:'user',mode:'chat',capability:'chat'},()=>true,async(_signal,context)=>{captured=context;assert.deepEqual(r.checkPersonalChatContext(context),[{role:'user',content:'PRIVATE QUESTION'}]);assert.throws(()=>r.checkPersonalChatContext({...context}));return {ok:true,text:'answer'};});
 assert.equal(result.status,'completed');assert.throws(()=>r.checkPersonalChatContext(captured!),'settled reservation cannot authorize provider dispatch');
});
test('legacy off busy response is neutral when another scope owns inference',async t=>{
 const {configurePersonalReplyConcurrency}=await import('./parallelReplies.js');
 configurePersonalReplyConcurrency('off');t.after(()=>configurePersonalReplyConcurrency('auto'));
 const r=await import('./chatRequests.js'),f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),o=createConversationOwner(scope);await o.saveWorkspace('user',[row],'same',0);
 let finish!:(v:{ok:boolean;text:string})=>void,entered!:()=>void;const ready=new Promise<void>(x=>entered=x);
 const origin={id:'neutral_busy',conversationId:'same',userMessageId:'question',access:'user',mode:'chat',capability:'chat'} as const;
 const work=r.runPersonalChatRequest(scope,origin,()=>true,async()=>{entered();return new Promise(x=>finish=x);});await ready;
 try{assert.throws(()=>r.runChatRequest({...origin,id:'local_busy'},{},()=>true,async()=>({ok:true,text:'no'})),/Another response is in progress/,'busy must not ask to rejoin invisible work');}finally{finish({ok:true,text:'done'});await work;}
});
// B1 (R20): this test asserted that the 129th settled Personal request was refused (the shared leak). Settled
// requests no longer count; the duplicate fence and local independence it also proved are kept below.
test('Personal settled identities never cap admission and keep duplicate fences and local capacity',async t=>{
 const r=await import('./chatRequests.js');assert.deepEqual(r.CHAT_REQUEST_LIMITS,{local:4096,personal:128},'cancel-fence bounds are unchanged');
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);let admitted=0;
 const origin={id:'capacity',conversationId:'missing',userMessageId:'missing',access:'user',mode:'chat',capability:'chat'} as const;
 for(let i=0;i<=200;i++){await r.runPersonalChatRequest(scope,{...origin,id:'capacity_'+i},()=>true,async()=>{throw Error('no canonical input');});admitted++;}
 assert.equal(admitted,201,'settled requests never consume a message allowance');await createConversationOwner(scope).saveWorkspace('user',[{...row,id:'missing',messages:[{...row.messages[0],id:'missing'}]}],'missing',0);let retries=0;assert.equal((await r.runPersonalChatRequest(scope,{...origin,id:'capacity_0'},()=>true,async()=>{retries++;return {ok:true,text:'replayed'};})).status,'interrupted');assert.equal(retries,0,'failed identity remains non-executable even after its destination appears');
 await assert.doesNotReject(async()=>{await r.runChatRequest({...origin,id:'local_after_personal_capacity'},{},()=>true,async()=>({ok:true,text:'not reached'}));},'Personal saturation must preserve local admission');
});
