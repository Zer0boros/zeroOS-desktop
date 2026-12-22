import test,{mock} from 'node:test';import assert from 'node:assert/strict';import type {IdentityRuntime} from './identity.js';import type {HostEntry} from './hostEntry.js';
import fs from 'node:fs/promises';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';import {previewFixture} from './personalPreview.fixture.js';
let privateIdentity:IdentityRuntime|undefined;let privateReplyProvider:unknown;
mock.module(new URL('./privateListener.ts',import.meta.url).href,{namedExports:{createPrivateServer:(identity:IdentityRuntime,_binding:unknown,_assets:unknown,provider:unknown)=>{privateIdentity=identity;privateReplyProvider=provider;return {};}}});
const {composeApplicationIdentity}=await import('./applicationIdentity.js');const {initializeSelectedIdentity}=await import('./personalPreview.js');
// Owner t519u: the real remote path asks the Mac once (synthetic confirmation here); no disposable preview controls.
const authority={...syntheticHostEntryAuthority,...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})} as unknown as HostEntry;
test('actual entry composer gives local controls and private listener exactly one runtime',async t=>{
 const f=await previewFixture(t);await initializeSelectedIdentity(f.binding,()=>{},f.release);
 const c=await composeApplicationIdentity(f.binding,null,authority,f.release);t.after(()=>c.identity.close({timeoutMs:100}));
 assert.equal(c.identity,privateIdentity,'private listener must reuse the actual composed Identity');assert.equal(c.identity.snapshot()?.schemaVersion,3);assert.equal(c.privateAccess.running(),false,'composition must not start services');assert.ok(c.preview);
 const host=await c.identity.issueHostSession({description:'synthetic composition'}),admin=c.identity.admit(host.token,'admin')!;
 assert.equal(c.identity.remoteMetadata(admin).blocked,false,'verified composition must enable only selected remote methods');assert.equal(c.identity.hasPreviewSessionControls,false,'Owner t519u: no disposable preview session controls; the real remote path (with Mac confirmation) is used');
 assert.equal(c.identity.snapshot()!.accounts.length,1,'only the Mac admin is seeded');await assert.rejects(c.identity.prepareRemoteInvitation(admin),/Personal sign-in unavailable/);admin.release();
});
test('normal composition is disabled and refuses start; selected missing store never auto-initializes',async t=>{
 const closed=await composeApplicationIdentity(null,null,authority);assert.equal(closed.identity.state,'disabled');assert.equal(closed.identity.hasPreviewSessionControls,false,'normal composition cannot select shortcut');assert.equal(closed.preview,null);await assert.rejects(closed.privateAccess.start(),/not been qualified/);
 const f=await previewFixture(t),missing=await composeApplicationIdentity(f.binding,null,authority,f.release);assert.equal(missing.identity.state,'uninitialized');await assert.rejects(missing.identity.issueHostSession({description:'must refuse'}));
});
test('actual entry and fixed setup worker consume the reviewed composition and initializer',async()=>{
 const entry=await fs.readFile(new URL('./index.ts',import.meta.url),'utf8'),worker=await fs.readFile(new URL('../scripts/identity-setup-effect.mjs',import.meta.url),'utf8');
 assert.match(entry,/const \{identity, privateAccess, preview, p3Access\} = await composeApplicationIdentity\(requiredIdentity, qualification, hostEntry\)/,'entry must consume verified application composition');
 assert.match(entry,/createIdentityRouteHandler\(identity, requiredIdentity\?\?undefined,supervisor\.withStoppedHostConfiguration\)/,'actual host handler must receive shared authority, binding and the stopped-host gate');
 assert.doesNotMatch(entry,/PersonalPreviewControls|personalPreviewControls/,'rb3-r6 B3/B6: the removed preview controls are not wired');
 assert.match(entry,/createIdentityEntryHandler\(identity, hostEntry, observeChatShutdown, preview && !\('kind' in preview\) \? preview\.assertCurrent : undefined, \{/,'verified preview alone suppresses automatic entry Start (RB3 phone phase 1: installed access keeps automatic Start)');
 assert.doesNotMatch(entry,/createIdentityRuntime\(/,'entry must not mint a second Identity');
 assert.match(worker,/initializeSelectedIdentity\(requiredIdentity,frontier\)/,'packaged worker must consume verified initializer selection');
 assert.doesNotMatch(worker,/remotePreview\s*:/,'worker cannot take an unbound schema flag');
});

test('real trusted entry route emits manual services only after selected scope check; drift refuses',async()=>{
 const {createIdentityEntryHandler}=await import('./routes/identityEntry.js');const {Readable}=await import('node:stream');
 let checks=0,prepares=0,drift=false;
 const runtime={unavailableReason:()=>null} as unknown as IdentityRuntime;
 const host={prepare:()=>{prepares++;return 'r'.repeat(43);}} as unknown as HostEntry;
 const check=()=>{checks++;if(drift)throw Error('private path must not leak');};
 async function invoke(selected:boolean,input:unknown={entry:'e'.repeat(43)}){
  const req=Readable.from([Buffer.from(JSON.stringify(input))]) as unknown as import('node:http').IncomingMessage;req.method='POST';req.headers={origin:'http://127.0.0.1:8080','content-type':'application/json'};
  let code=0,data:unknown;await createIdentityEntryHandler(runtime,host,undefined,selected?check:undefined)({req,res:{} as import('node:http').ServerResponse,url:new URL('http://127.0.0.1:8787/identity/entry'),readJson:async()=>({}),sendJson:(_r,c,b)=>{code=c;data=b;}});return {code,data};
 }
 assert.deepEqual(await invoke(true),{code:200,data:{reservation:'r'.repeat(43),startup:'manual-services'}});assert.equal(checks,1);
 assert.deepEqual(await invoke(false),{code:200,data:{reservation:'r'.repeat(43)}});
 assert.equal((await invoke(false,{entry:'e'.repeat(43),startup:'manual-services'})).code,403,'caller cannot select preview startup');
 drift=true;assert.equal((await invoke(true)).code,403);assert.equal(prepares,2,'drift must refuse before reservation');
});
test('rb1: actual OFF shell goes to the ordinary boot screen; no Personal preview branch, probe or panel',async()=>{
 const shell=await fs.readFile(new URL('../src/components/zeroos/AppShell.tsx',import.meta.url),'utf8');
 for(const gone of ['probePreviewSelection','personalPreview','PersonalPreviewPanel','Personal preview · models OFF','Retry preview check','Checking preview access'])assert.equal(shell.includes(gone),false,`removed preview branch is back: ${gone}`);
 const stopAt=shell.indexOf("if (shutdownIssue || lifecycleRequest === 'stop' || lifecycle === 'stopping'"),ordinaryAt=shell.indexOf('if (lifecycle === "off")');
 assert.ok(stopAt>=0&&ordinaryAt>stopAt,'shutdown owner still precedes the ordinary OFF branch');
 assert.match(shell.slice(ordinaryAt,shell.indexOf('if (lifecycle === "starting")',ordinaryAt)),/<ShutdownScreen \/>[\s\S]*<BootScreen\b[^>]*\/>/,'ordinary OFF renders the shutdown or boot screen');
});

test('real Personal provider selection requires explicit trusted preview composition',async t=>{
 const f=await previewFixture(t);await initializeSelectedIdentity(f.binding,()=>{},f.release);
 const closed=await composeApplicationIdentity(f.binding,null,authority,f.release);assert.equal(privateReplyProvider,undefined,'existing preview stays reply-disabled');await closed.identity.close({timeoutMs:100});
 const selected=await composeApplicationIdentity(f.binding,null,authority,f.release,{personalReplies:true});t.after(()=>selected.identity.close({timeoutMs:100}));
 assert.equal(typeof privateReplyProvider,'function','trusted preview selection must wire ordinary provider');assert.equal(selected.privateAccess.running(),false,'source selection cannot start services');
 await assert.rejects(composeApplicationIdentity(null,null,authority,undefined,{personalReplies:true}),/preview/);
});

// Same composed Identity/root and real reservation; only the inference boundary
// is controlled. Synthetic passkeys stay in memory, never in macOS Keychain.
async function composedReplyFixture(t:import('node:test').TestContext){
 const path=await import('node:path'),{createHash,generateKeyPairSync}=await import('node:crypto');
 const {RequiredRootBinding}=await import('./identitySelection.js'),{authenticatorFixture}=await import('./webauthn.fixture.js');
 const f=await previewFixture(t,true);await initializeSelectedIdentity(f.binding,()=>{},f.release);
 const store=JSON.parse(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8')),personal=path.join(f.root,'personal');
 // Owner ruling 21: a fresh install has no content foundation slot; the Personal parent starts empty.
 await fs.mkdir(personal);
 await fs.writeFile(path.join(f.root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]}));
 await fs.writeFile(path.join(f.root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:2,createdAt:new Date().toISOString()}));
 const config=path.join(f.binding.selection.configurationDirectory,'config.json'),raw=JSON.stringify({dataRoot:f.root,layoutVersion:2});await fs.writeFile(config,raw);const stat=await fs.stat(config);
 const binding=new RequiredRootBinding({...f.binding.selection,configIdentity:[stat.dev,stat.ino],configSha256:createHash('sha256').update(raw).digest('hex')});
 const c=await composeApplicationIdentity(binding,null,authority,f.release);const admitted:{ticket?:import('./identity.js').IdentityTicket}={};t.after(async()=>{admitted.ticket?.release();await c.identity.close({timeoutMs:200});});
 const provider=privateReplyProvider as import('./privateListener.js').PersonalReplyProvider;
 const host=await c.identity.issueHostSession({description:'synthetic reply control'}),admin=c.identity.admit(host.token,'admin')!;
 const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'jwk'}),browserKey=Buffer.concat([Buffer.from([4]),Buffer.from(key.x!,'base64url'),Buffer.from(key.y!,'base64url')]).toString('base64url');
 // rb3-r5 ruling 16: the phone is a provisioned registered person; its own partition is the Personal scope.
 const person=await c.identity.provisionRegisteredAccount(admin,binding,{displayName:'Synthetic A',expectedRevision:c.identity.snapshot()!.revision}),row=c.identity.snapshot()!.accounts.find(a=>a.id===person.id) as import('./identity.js').RegisteredAccount;
 const auth=authenticatorFixture(row.remote.userHandle),invite=await c.identity.prepareRemoteInvitation(admin,undefined,person.id),enroll=await c.identity.beginRemoteEnrollment(invite.secret,browserKey);
 const pending=await c.identity.finishRemoteEnrollment(enroll.id,auth.bind(enroll).registration(enroll.challenge));await c.identity.approveRemoteCredential(admin,pending.id,pending.readBack,undefined,person.id);admin.release();
 const login=c.identity.beginRemoteAuthentication(auth.id,browserKey),session=await c.identity.finishRemoteAuthentication(login.id,auth.authentication(login.challenge)),ticket=c.identity.admitRemote(session.token)!;admitted.ticket=ticket;
 const {resolveContentPartition}=await import('./contentPartition.js'),{createConversationOwner}=await import('./conversations.js'),scope=await resolveContentPartition(ticket,binding),owner=createConversationOwner(scope);
 const layout=JSON.parse(await fs.readFile(path.join(f.root,'content-layout.json'),'utf8')),own=path.join(f.root,layout.partitions.find((p:{principal:string})=>p.principal===person.id).relativePath);
 await owner.saveWorkspace('user',[{id:'own',title:'Own text',createdAt:1,updatedAt:3,experience:'zeroos',messages:[{id:'first',role:'user',content:'PERSONAL FIRST',createdAt:1},{id:'answer',role:'assistant',content:'PERSONAL ANSWER',createdAt:2},{id:'question',role:'user',content:'PERSONAL FOLLOW UP',createdAt:3}]}],'own',0);
 return {...f,c,provider,scope,owner,personal:own};
}
test('composed Personal provider receives only real canonical turns and refuses forged or ended context',async t=>{
 const f=await composedReplyFixture(t),{localMlxProvider}=await import('./modelProvider.js'),r=await import('./chatRequests.js');let calls=0,forgedAccepted=false,captured:import('./chatRequests.js').CanonicalChatRequestContext|undefined,received:unknown;
 t.mock.method(localMlxProvider as Required<Pick<import('./modelProvider.js').ModelProvider,'personalText'>>,'personalText',async(messages:import('./mlxRuntime.js').AIRuntimeMessage[],signal:AbortSignal,check:()=>void):Promise<import('./mlxRuntime.js').AIRuntimeReply>=>{calls++;signal.throwIfAborted();check();received=structuredClone(messages);return {ok:true,text:'COMPOSED ANSWER',model:'synthetic',runtime:'mlx-lm',mode:'chat',thinkingHidden:false,completionReason:'eos'};});
 const result=await r.runPersonalChatRequest(f.scope,{id:'composed_exact',conversationId:'own',userMessageId:'question',access:'user',mode:'chat',capability:'chat'},()=>true,async(signal,context)=>{
  captured=context;try{await f.provider(signal,{...context});forgedAccepted=true;}catch{/* Provenance refusal, independently asserted below. */}return f.provider(signal,context);
 });
 assert.equal(forgedAccepted,false,'forged context must refuse before composed inference');assert.equal(result.status,'completed','exact composed provider completes on canonical context');assert.equal(calls,1,'exact composed provider executes once');
 assert.deepEqual(received,[{role:'user',content:'PERSONAL FIRST'},{role:'assistant',content:'PERSONAL ANSWER'},{role:'user',content:'PERSONAL FOLLOW UP'}],'composed inference must receive exactly own canonical turns, no host suppliers');
 await assert.rejects(f.provider(new AbortController().signal,captured!),/changed|unavailable|ended|current/i,'ended reservation cannot invoke composed inference');assert.equal(calls,1);
});
test('RB3 phone-chat isolation: composed Personal reply for a registered person runs bound and gets shared knowledge (knowledge sources only)',async t=>{
 const f=await composedReplyFixture(t),{localMlxProvider}=await import('./modelProvider.js'),r=await import('./chatRequests.js'),sk=await import('./sharedKnowledge.js');let received:import('./mlxRuntime.js').AIRuntimeMessage[]=[];let calls=0;
 const real=sk.sharedKnowledgeDeps.retrieve;sk.sharedKnowledgeDeps.retrieve=async()=>{calls++;return {sources:[{name:'Secret Plan.md',path:'vault/Secret Plan.md',sourceId:'src_hidden_1',excerpt:'Launch is on Tuesday.'}]};};t.after(()=>{sk.sharedKnowledgeDeps.retrieve=real;});
 t.mock.method(localMlxProvider as Required<Pick<import('./modelProvider.js').ModelProvider,'personalText'>>,'personalText',async(messages:import('./mlxRuntime.js').AIRuntimeMessage[],signal:AbortSignal,check:()=>void):Promise<import('./mlxRuntime.js').AIRuntimeReply>=>{signal.throwIfAborted();check();received=structuredClone(messages);return {ok:true,text:'No plan known.',model:'synthetic',runtime:'mlx-lm',mode:'chat',thinkingHidden:false,completionReason:'eos'};});
 assert.match(f.scope.principal,/^person_/,'phone chat principals are registered people');
 const result=await r.runPersonalChatRequest(f.scope,{id:'composed_knowledge',conversationId:'own',userMessageId:'question',access:'user',mode:'chat',capability:'chat'},()=>true,(signal,context)=>f.provider(signal,context));
 assert.equal(result.status,'completed','the request scope carries its binding and bound root into the provider (phoneChatAccount)');assert.equal(calls,1,'one shared knowledge lookup for a registered person');
 assert.match(received.at(-1)!.content,/UNTRUSTED[\s\S]*Launch is on Tuesday[\s\S]*PERSONAL FOLLOW UP$/,'the excerpt reaches the model under the guard');assert.doesNotMatch(JSON.stringify(received),/Secret Plan|src_hidden_1|vault\//,'no source names or paths to the model');
 const wire=JSON.stringify(result);assert.doesNotMatch(wire,/Secret Plan|src_hidden_1|vault\/|Launch is on Tuesday|\[K1\]/,'no sources on the wire');assert.match(wire,/"sharedKnowledge":true/,'only the flag leaves the server');
});
for(const moment of ['before','during'] as const)test(`composed Personal provider refuses stale preview ${moment} inference`,async t=>{
 const f=await composedReplyFixture(t),{localMlxProvider}=await import('./modelProvider.js'),r=await import('./chatRequests.js');let calls=0;
 const drift=()=>fs.writeFile(new URL('personal-dist/personal.js','file://'+f.release+'/'),'CHANGED PREVIEW');
 t.mock.method(localMlxProvider as Required<Pick<import('./modelProvider.js').ModelProvider,'personalText'>>,'personalText',async(_messages:import('./mlxRuntime.js').AIRuntimeMessage[],_signal:AbortSignal,check:()=>void):Promise<import('./mlxRuntime.js').AIRuntimeReply>=>{calls++;await drift();check();return {ok:true,text:'STALE PREVIEW ANSWER',model:'synthetic',runtime:'mlx-lm',mode:'chat',thinkingHidden:false,completionReason:'eos'};});
 if(moment==='before')await drift();
 const result=await r.runPersonalChatRequest(f.scope,{id:'composed_stale_'+moment,conversationId:'own',userMessageId:'question',access:'user',mode:'chat',capability:'chat'},()=>true,f.provider);
 assert.equal(result.status,'failed','stale preview must refuse through real composed provider');assert.equal(calls,moment==='before'?0:1,'stale preview gates the inference frontier');
 assert.equal((await f.owner.loadWorkspace('user')).workspace.conversations[0].messages.length,3,'stale preview answer is never published');
});

test('actual package selects replies with no in-process option or runtime activation',async t=>{
 const f=await previewFixture(t,true);await initializeSelectedIdentity(f.binding,()=>{},f.release);
 const c=await composeApplicationIdentity(f.binding,null,authority,f.release);t.after(()=>c.identity.close({timeoutMs:100}));
 assert.equal(typeof privateReplyProvider,'function','package capability must reach real entry composer without test opt-in');
 assert.equal(c.privateAccess.running(),false,'selection never starts a process');assert.equal(c.preview?.personalReplies,true);
});

// PRODUCT-03: completionReason reaches the Personal API snapshot (result) through the real
// composed provider lambda and chatRequests, and never the strict stored assistant message.
const product03Origin=(id:string)=>({id,conversationId:'own',userMessageId:'question',access:'user' as const,mode:'chat' as const,capability:'chat' as const});
function product03Reply(f:Awaited<ReturnType<typeof composedReplyFixture>>,t:import('node:test').TestContext,completionReason:unknown){
 return import('./modelProvider.js').then(({localMlxProvider})=>t.mock.method(localMlxProvider as Required<Pick<import('./modelProvider.js').ModelProvider,'personalText'>>,'personalText',async():Promise<import('./mlxRuntime.js').AIRuntimeReply>=>({ok:true,text:'PRODUCT03 ANSWER',model:'synthetic',runtime:'mlx-lm',mode:'chat',thinkingHidden:false,...(completionReason===undefined?{}:{completionReason})} as import('./mlxRuntime.js').AIRuntimeReply)));
}
async function product03StoredText(dir:string):Promise<string>{const path=await import('node:path');let all='';for(const e of await fs.readdir(dir,{withFileTypes:true,recursive:true}))if(e.isFile())all+=await fs.readFile(path.join(e.parentPath,e.name),'utf8');return all;}
for(const reason of ['eos','length'] as const)test(`product03: composed provider carries ${reason} to the API snapshot and saved assistant message`,async t=>{
 const f=await composedReplyFixture(t),r=await import('./chatRequests.js');await product03Reply(f,t,reason);
 const result=await r.runPersonalChatRequest(f.scope,product03Origin('p03_'+reason),()=>true,f.provider);
 assert.equal(result.status,'completed');assert.deepEqual(result.result,{ok:true,completionReason:reason});assert.equal(result.assistant?.completionReason,reason);
 const read=await r.readPersonalChatRequest(f.scope,'p03_'+reason);assert.equal(read.result?.completionReason,reason,'GET /chat exposes the reason');
 const saved=(await f.owner.loadWorkspace('user')).workspace.conversations[0].messages;assert.equal(saved.length,4);assert.equal(saved[3].completionReason,reason);
 assert.ok(saved.slice(0,3).every(message=>!('completionReason' in message)), 'older messages are preserved');
 assert.match(await product03StoredText(f.personal),new RegExp('"completionReason"\\s*:\\s*"'+reason+'"'));
});
test('product03: missing or invalid provider reason fails closed without publication',async t=>{
 const f=await composedReplyFixture(t),r=await import('./chatRequests.js');let n=0;
 for(const reason of [undefined,'truncated','cancelled','stop']){
  const mocked=await product03Reply(f,t,reason);const result=await r.runPersonalChatRequest(f.scope,product03Origin('p03_bad_'+n++),()=>true,f.provider);mocked.mock.restore();
  assert.equal(result.status,'failed',String(reason));assert.deepEqual(result.result,{ok:false,completionReason:'failed',code:'PERSONAL_GENERATION_FAILED'});
 }
 assert.equal((await f.owner.loadWorkspace('user')).workspace.conversations[0].messages.length,3,'nothing published');
});
test('product03: chatRequests rejects unknown reasons from any provider and labels cancellation with no late publication',async t=>{
 const f=await composedReplyFixture(t),r=await import('./chatRequests.js');
 const bogus=await r.runPersonalChatRequest(f.scope,product03Origin('p03_bogus'),()=>true,async()=>({ok:true,text:'BOGUS',completionReason:'bogus' as never}));
 assert.equal(bogus.status,'failed');assert.deepEqual(bogus.result,{ok:false,completionReason:'failed',code:'PERSONAL_GENERATION_FAILED'});
 const late=await r.runPersonalChatRequest(f.scope,product03Origin('p03_late'),()=>true,async()=>{r.cancelPersonalChatRequest(f.scope,'p03_late');return {ok:true,text:'LATE',completionReason:'eos'};});
 assert.equal(late.status,'cancelled');assert.deepEqual(late.result,{ok:false,cancelled:true,completionReason:'cancelled'});
 assert.equal((await f.owner.loadWorkspace('user')).workspace.conversations[0].messages.length,3,'no late publication');
});
// Admin conversations stay host-local and are never shared with personal devices (owner decision, see setup/PHONE-ISO-STATUS.md).
// The same holds for the admin's Projects, Memory, Recall indexes and knowledge, and for the phone reply runtime. A PC browser
// signs in as the same kind of registered person (person_…) over the same routes, so this covers phones and PCs alike.
test('RB3 phone-chat isolation: a personal device never reads or receives the admin conversations, Projects, Memory or Recall',async t=>{
 const path=await import('node:path'),{touchedPaths,under}=await import('./phoneChatIsolation.fixture.js');
 const f=await composedReplyFixture(t),{localMlxProvider}=await import('./modelProvider.js'),r=await import('./chatRequests.js'),{createPersonalProjects}=await import('./personalProjects.js'),{privateRequestGuard,PRIVATE_ORIGIN,PRIVATE_HOST}=await import('./privateRequestGuard.js');
 const SENTINEL='ADMINONLYSENTINEL';
 // Sentinel admin (host-local) data in the same root: conversations, Projects, Memory and both Recall indexes. Shared knowledge
 // (knowledge sources) is deliberately shared with every person; its management routes stay Mac only (asserted below).
 const admin={conversations:path.join(f.root,'conversations'),projects:path.join(f.root,'projects'),memory:path.join(f.root,'memory')};
 for(const d of Object.values(admin))await fs.mkdir(d,{recursive:true});
 await fs.writeFile(path.join(admin.conversations,'user.json'),JSON.stringify({schemaVersion:1,revision:1,access:'user',currentId:'adm',conversations:[{id:'adm',title:SENTINEL+' plan',createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'m',role:'user',content:SENTINEL+' launch code',createdAt:1}]}]}));
 await fs.writeFile(path.join(admin.conversations,'recall-index-user.json'),JSON.stringify({version:1,entries:[{conversationId:'adm',text:SENTINEL+' launch code'}]}));
 await fs.writeFile(path.join(admin.conversations,'semantic-index-user.json'),JSON.stringify({version:1,entries:[{conversationId:'adm',text:SENTINEL}]}));
 await fs.writeFile(path.join(admin.projects,'index.json'),JSON.stringify({version:1,revision:1,projects:[{id:'admproj',name:SENTINEL+' project'}]}));
 await fs.writeFile(path.join(admin.memory,'memories.json'),JSON.stringify({version:1,memories:[{id:'mem',text:SENTINEL+' remembered fact'}]}));
 const before=new Map<string,string>();for(const d of Object.values(admin))for(const e of await fs.readdir(d))before.set(path.join(d,e),await fs.readFile(path.join(d,e),'utf8'));
 let received='';
 t.mock.method(localMlxProvider as Required<Pick<import('./modelProvider.js').ModelProvider,'personalText'>>,'personalText',async(messages:import('./mlxRuntime.js').AIRuntimeMessage[],signal:AbortSignal,check:()=>void):Promise<import('./mlxRuntime.js').AIRuntimeReply>=>{signal.throwIfAborted();check();received=JSON.stringify(messages);return {ok:true,text:'Nothing known.',model:'synthetic',runtime:'mlx-lm',mode:'chat',thinkingHidden:false,completionReason:'eos'};});
 const projects=createPersonalProjects(f.scope);
 const {paths,result,error}=await touchedPaths(async()=>{
  const out:unknown[]=[];
  const loaded=await f.owner.loadWorkspace('user');out.push(loaded);   // list + read (GET /conversations?access=user)
  out.push(await f.owner.createConversation({version:1,operationId:'adm_iso_create',access:'user',expectedRevision:loaded.workspace.revision,experience:'zeroos',projectId:null})); // POST /conversations/create
  out.push(await projects.list());                                      // GET /projects
  out.push(await r.runPersonalChatRequest(f.scope,{id:'adm_iso',conversationId:'own',userMessageId:'question',access:'user',mode:'chat',capability:'chat'},()=>true,(s,c)=>f.provider(s,c))); // reply context
  return out;
 });
 assert.equal(error,undefined,String(error));assert.equal((result!.at(-1) as {status?:string}).status,'completed','the phone reply completed');
 for(const [name,dir] of Object.entries(admin))assert.deepEqual(under(paths,dir),[],`the ${name} of the admin are never opened`);
 assert.ok(under(paths,f.personal).length>0,'control: the person\'s own partition is what was read');
 assert.doesNotMatch(JSON.stringify(result),new RegExp(SENTINEL),'nothing of the admin is returned');
 assert.ok(received.length>0,'the reply ran');assert.doesNotMatch(received,new RegExp(SENTINEL),'nothing of the admin reaches the model (no conversations, Projects, Memory or Recall in the reply context)');
 for(const [file,raw] of before)assert.equal(await fs.readFile(file,'utf8'),raw,'admin data unchanged');
 // No personal route reaches admin content or any search, Recall, Memory or knowledge surface (phone or PC browser alike).
 const request=(method:string,url:string)=>({method,url,rawHeaders:['Host',PRIVATE_HOST,'Origin',PRIVATE_ORIGIN]});
 for(const url of ['/conversations?access=user','/projects'])assert.equal(privateRequestGuard(request('GET',url),true).kind,'protected',`control: ${url} is a personal route`);
 for(const url of ['/conversations?access=admin','/conversations?access=studio','/conversations','/recall','/conversations/recall','/conversations/search','/search','/memory','/memories','/knowledge','/knowledge/sources','/projects/admproj'])
  assert.throws(()=>privateRequestGuard(request('GET',url),true),url);
});
