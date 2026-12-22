// RB3 phone phase 2 (the lead's call, AppArchitect 20:35/20:50): installed production replies.
// Gate = the frozen schema-3 profile flag personalAccess.personalReplies as SELECTED through the backend pin (binding), plus the
// verified access package; never the marker alone. ONE start mode (OFF at process start); model readiness per request
// (beginAIRequest/canAcceptAIRequests -> 503). repliesAvailable keeps meaning "provider exists". Synthetic temp roots only.
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';
let live=true,begins=0,ends=0;
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>live,beginAIRequest:()=>{begins++;return live;},endAIRequest:()=>{ends++;}}});
const privateAccess=await import('./privateAccess.js');
let composedProvider:import('./privateListener.js').PersonalReplyProvider|undefined;
mock.module('./privateAccess.js',{namedExports:{...privateAccess,composePrivateAccess:(...args:Parameters<typeof privateAccess.composePrivateAccess>)=>{
 composedProvider=args[3];return privateAccess.composePrivateAccess(...args);
}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {installedReplyProvider}=await import('./applicationIdentity.js');
const {publishedAccess,PORTLESS}=await import('./personalAccess.fixture.js');
const {loadPersonalAccess,loadPersonalPreview,loadPersonalSelection}=await import('./personalPreview.js');
const {previewFixture}=await import('./personalPreview.fixture.js');
const {RequiredRootBinding}=await import('./identitySelection.js');
const {privateCaddyfile}=await import('./privateTransport.js');
const {PERSONAL_REPLY_LIMITS}=await import('../shared/contracts/personalReply.js');
type Fixture=Awaited<ReturnType<typeof privateListenerFixture>>;
const seed=async(f:Fixture)=>{
 await f.enroll();const r=await f.request('POST','/conversations/create',{version:1,operationId:'reply',access:'user',expectedRevision:0,experience:'zeroos',projectId:null},{},true);assert.equal(r.status,200,r.text);
 const id=r.value.data.conversationId,w=(await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;
 w.conversations[0].messages=[{id:'question',role:'user',content:'INSTALLED QUESTION'}].map(m=>({...m,createdAt:1}));
 assert.equal((await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:id,expectedRevision:1},{},true)).status,200);return id;
};
let texts=0;
const personalText=async(messages:{role:string;content:string}[])=>{texts++;assert.deepEqual(messages,[{role:'user',content:'INSTALLED QUESTION'}]);return {ok:true as const,text:'INSTALLED REPLY',model:'synthetic',runtime:'mlx-lm' as const,mode:'chat' as const,thinkingHidden:false,completionReason:'eos' as const};};
async function installed(t:test.TestContext){const p=await publishedAccess(t,PORTLESS,true);const a=loadPersonalAccess(p.binding,p.release)!;assert.equal(a.kind,'access');assert.equal(a.personalReplies,true);return {p,a};}

test('production replies on + model ready: /chat is accepted with the installed provider (no knowledge sources: plain reply)',async t=>{
 const sk=await import('./sharedKnowledge.js'),real=sk.sharedKnowledgeDeps.retrieve;sk.sharedKnowledgeDeps.retrieve=async()=>({sources:[]});t.after(()=>{sk.sharedKnowledgeDeps.retrieve=real;});
 const {p,a}=await installed(t),provider=installedReplyProvider(p.binding,a,personalText as never)!;assert.ok(provider);
 const f=await privateListenerFixture(t,{},provider),id=await seed(f),before=begins,calls=texts;
 const ctx=await f.request('GET','/context',{}, {},true);assert.equal(ctx.value.data.repliesAvailable,true,'repliesAvailable = provider exists');
 const r=await f.request('POST','/chat',{requestId:'installed_reply',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(r.status,200,r.text);assert.equal(r.value.data.assistant.content,'INSTALLED REPLY');assert.equal(texts,calls+1);
 assert.equal(begins,before+1);assert.equal(ends,begins,'per-request readiness lease is released');
 assert.equal('sharedKnowledge' in r.value.data.assistant,false,'no source matched: no flag');
});

test('shared knowledge ON by default for every signed-in person (Owner t854u): knowledge sources only, the flag and never source names leave',async t=>{
 const sk=await import('./sharedKnowledge.js'),real=sk.sharedKnowledgeDeps.retrieve;const scopes:unknown[]=[],roots:string[]=[];
 let verified=0;
 sk.sharedKnowledgeDeps.retrieve=async(_q,_limit,scope,bound)=>{
  scopes.push(scope);roots.push(bound.root);
  return {sources:[{name:'Secret Plan.md',path:'vault/Secret Plan.md',sourceId:'src_hidden_1',excerpt:'Launch is on Tuesday.'}],verify:async()=>{verified++;}};
 };
 t.after(()=>{sk.sharedKnowledgeDeps.retrieve=real;});
 let seen:{role:string;content:string}[]=[];
 const knowing=async(messages:{role:string;content:string}[])=>{seen=messages;return {ok:true as const,text:'Tuesday, see Secret Plan.md',model:'synthetic',runtime:'mlx-lm' as const,mode:'chat' as const,thinkingHidden:false,completionReason:'eos' as const};};
 const {p,a}=await installed(t),f=await privateListenerFixture(t,{},installedReplyProvider(p.binding,a,knowing as never)),id=await seed(f);
 const r=await f.request('POST','/chat',{requestId:'installed_knowledge',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(r.status,200,r.text);assert.match(r.text,/"sharedKnowledge":true/,'the reply carries the shared-knowledge flag');
 assert.match(seen.at(-1)!.content,/SHARED KNOWLEDGE[\s\S]*Launch is on Tuesday\.[\s\S]*INSTALLED QUESTION/);
 assert.doesNotMatch(r.text,/Secret Plan|src_hidden_1|vault\//,'names, ids and paths never leave');
 assert.deepEqual(scopes,[sk.DEVICE_KNOWLEDGE_SCOPE],'all active knowledge sources in the device scope (D-066: threat-model and incident notes stay on the Mac), no project scope');assert.equal((scopes[0] as {projectId?:string}).projectId,undefined);
 const app=await fs.readFile(new URL('./applicationIdentity.ts',import.meta.url),'utf8');
 assert.match(app,/knowledge:InstalledReplyKnowledge=installedSharedKnowledge\)/,'the default is the shared-knowledge hook');
 assert.deepEqual(roots,[f.binding.selection.root],'Knowledge reads the root of the actual signed-in Personal request');
 assert.equal(verified,3,'the source stays current before inference, after inference and at the conversation write');
 assert.doesNotMatch(app,/from ['"][^'"]*\/(memory|conversationRecall|projects|conversations)\.js['"]/i,'the reply composition imports no host Memory, Recall index, Projects or admin conversation module');
});

test('the interface point is kept: a supplied InstalledReplyKnowledge decides and receives the bound root',async t=>{
 const {p,a}=await installed(t);let got:{root?:string}={};
 const provider=installedReplyProvider(p.binding,a,personalText as never,async input=>{got=input;return {ok:true,text:'HOOK',completionReason:'eos'};})!;
 const f=await privateListenerFixture(t,{},provider),id=await seed(f);
 const r=await f.request('POST','/chat',{requestId:'installed_hook',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(r.status,200,r.text);assert.equal(r.value.data.assistant.content,'HOOK');assert.equal(got.root,p.binding.selection.root);
});

// Audit AUDIT-RB3-PHONE-PROD-RECHECK-e6ff190 N-R6: R7 and R8 were surviving mutants. The provider is wrapped so its own refusal is
// observed (chatRequests also fails unknown reasons downstream, which alone would hide a removed provider check).
const observed=(provider:NonNullable<ReturnType<typeof installedReplyProvider>>)=>{const seen:{error?:Error}={};return {seen,provider:(async(signal,context)=>{try{return await provider(signal,context);}catch(e){seen.error=e as Error;throw e;}}) as typeof provider};};
test('R7: an installed completion other than eos/length is refused by the provider and never published (default and supplied hook)',async t=>{
 const sk=await import('./sharedKnowledge.js'),real=sk.sharedKnowledgeDeps.retrieve;sk.sharedKnowledgeDeps.retrieve=async()=>({sources:[]});t.after(()=>{sk.sharedKnowledgeDeps.retrieve=real;});
 const {p,a}=await installed(t);let n=0;
 for(const reason of ['stop','truncated',undefined]){
  const text=async()=>({ok:true as const,text:'UNCONFIRMED',model:'synthetic',runtime:'mlx-lm' as const,mode:'chat' as const,thinkingHidden:false,...(reason===undefined?{}:{completionReason:reason})});
  for(const hook of [undefined,async()=>({ok:true,text:'UNCONFIRMED',...(reason===undefined?{}:{completionReason:reason as never})})]){
   const o=observed(installedReplyProvider(p.binding,a,text as never,hook)!),f=await privateListenerFixture(t,{},o.provider),id=await seed(f);
   const r=await f.request('POST','/chat',{requestId:'r7_'+n++,conversationId:id,userMessageId:'question'},{},true);
   assert.equal(o.seen.error?.message,'Personal completion unconfirmed.',`${String(reason)} ${hook?'hook':'default'}: refused by the provider`);
   assert.doesNotMatch(r.text,/UNCONFIRMED/,'nothing published');
  }
 }
});
test('R8: the access package is re-validated on every request, and a changed package refuses before inference',async t=>{
 const sk=await import('./sharedKnowledge.js'),real=sk.sharedKnowledgeDeps.retrieve;sk.sharedKnowledgeDeps.retrieve=async()=>({sources:[]});t.after(()=>{sk.sharedKnowledgeDeps.retrieve=real;});
 const {p,a}=await installed(t);let checks=0,changed=false;
 const access={...a,assertCurrent:()=>{checks++;if(changed)throw Error('Personal access package changed.');a.assertCurrent();}};
 const o=observed(installedReplyProvider(p.binding,access,personalText as never)!),f=await privateListenerFixture(t,{},o.provider),id=await seed(f);
 const before=checks,calls=texts;
 assert.equal((await f.request('POST','/chat',{requestId:'r8_ok',conversationId:id,userMessageId:'question'},{},true)).status,200);
 assert.ok(checks>before,'the access package is checked inside the request');assert.equal(texts,calls+1);
 const f2=await privateListenerFixture(t,{},o.provider),id2=await seed(f2);changed=true;const at=checks;
 const r=await f2.request('POST','/chat',{requestId:'r8_changed',conversationId:id2,userMessageId:'question'},{},true);
 assert.ok(checks>at,'checked again on the next request');assert.equal(o.seen.error?.message,'Personal access package changed.');
 assert.equal(texts,calls+1,'no inference after the package changed');assert.doesNotMatch(r.text,/INSTALLED REPLY/);
});

// BA audit 45c16b0 N1 (R8b: the hook receives a no-op check; R8c: assertCurrent only before the hook) and N2 (R7c: `ok!==true` dropped).
test('N1: a package that becomes stale during the knowledge read or the model call is refused (default and supplied hook), nothing published',async t=>{
 const sk=await import('./sharedKnowledge.js'),real=sk.sharedKnowledgeDeps.retrieve;let stage='';
 sk.sharedKnowledgeDeps.retrieve=async()=>{if(stage==='knowledge')changed=true;return {sources:[{name:'n.md',sourceId:'src_n1',excerpt:'N1 EXCERPT'}]};};t.after(()=>{sk.sharedKnowledgeDeps.retrieve=real;});
 const {p,a}=await installed(t);let changed=false,inferred=0,n=0;
 const access={...a,assertCurrent:()=>{if(changed)throw Error('Personal access package changed.');a.assertCurrent();}};
 const model=async(_m:unknown,_s:AbortSignal,check:()=>void)=>{inferred++;if(stage==='model')changed=true;check();return {ok:true as const,text:'STALE REPLY',model:'synthetic',runtime:'mlx-lm' as const,mode:'chat' as const,thinkingHidden:false,completionReason:'eos' as const};};
 const hook=async(input:{check:()=>void})=>{changed=true;input.check();return {ok:true,text:'STALE REPLY',completionReason:'eos' as const};};
 for(const [label,s,h] of [['knowledge read','knowledge',undefined],['model call','model',undefined],['supplied hook','hook',hook]] as const){
  changed=false;stage=s;const before=inferred;
  const o=observed(installedReplyProvider(p.binding,access,model as never,h as never)!),f=await privateListenerFixture(t,{},o.provider),id=await seed(f);
  const r=await f.request('POST','/chat',{requestId:'n1_'+n++,conversationId:id,userMessageId:'question'},{},true);
  assert.equal(o.seen.error?.message,'Personal access package changed.',`${label}: the hook's check re-validates the package`);
  assert.doesNotMatch(r.text,/STALE REPLY/,`${label}: nothing published`);
  if(s==='knowledge')assert.equal(inferred,before,'stale after the knowledge read: no inference');
 }
});
test('N2: a reply with ok:false is refused by the provider even with an eos/length completion (supplied hook)',async t=>{
 const {p,a}=await installed(t);let n=0;
 for(const reason of ['eos','length'] as const){
  const o=observed(installedReplyProvider(p.binding,a,personalText as never,async()=>({ok:false,text:'NOT OK',completionReason:reason}))!),f=await privateListenerFixture(t,{},o.provider),id=await seed(f);
  const r=await f.request('POST','/chat',{requestId:'n2_'+n++,conversationId:id,userMessageId:'question'},{},true);
  assert.equal(o.seen.error?.message,'Personal completion unconfirmed.',`ok:false ${reason}: refused by the provider`);
  assert.doesNotMatch(r.text,/NOT OK/);
 }
});

test('model not ready: /chat answers 503 Personal model is not ready and never reaches the provider',async t=>{
 const {p,a}=await installed(t);const f=await privateListenerFixture(t,{},installedReplyProvider(p.binding,a,personalText as never)),id=await seed(f),calls=texts;
 live=false;
 try{const r=await f.request('POST','/chat',{requestId:'not_ready',conversationId:id,userMessageId:'question'},{},true);assert.equal(r.status,503,r.text);assert.equal(r.value.error.code,'PERSONAL_NOT_READY');assert.equal(texts,calls);}
 finally{live=true;}
 const src=await fs.readFile(new URL('./privateListener.ts',import.meta.url),'utf8');
 assert.match(src,/if\(!supervisor\.beginAIRequest\('Personal text'\)\)throw Object\.assign\(new Error\('Personal model is not ready\.'\),\{status:503\}\);/);
 assert.match(src,/runPersonalChatRequest\(scope,origin,supervisor\.canAcceptAIRequests,/,'readiness is re-checked during the request');
});

test('replies absent from the install profile: no provider, the /chat guard refuses; marker-only and forged flags never open replies',async t=>{
 const plain=await publishedAccess(t),a=loadPersonalAccess(plain.binding,plain.release)!;assert.equal(a.personalReplies,false);
 assert.equal(installedReplyProvider(plain.binding,a,personalText as never),undefined);
 assert.equal(installedReplyProvider(plain.binding,{...a,personalReplies:true},personalText as never),undefined,'a loader-side flag without the selected profile flag stays closed');
 const {p,a:on}=await installed(t);
 const pa=p.binding.selection.personalAccess!,{personalReplies:_,...unflagged}=pa;
 assert.equal(installedReplyProvider(new RequiredRootBinding({...p.binding.selection,personalAccess:unflagged}),on,personalText as never),undefined,'the marker says replies but the selected profile does not');
 assert.equal(installedReplyProvider(new RequiredRootBinding({...p.binding.selection,scope:'preview'}),on,personalText as never),undefined);
 assert.equal(installedReplyProvider(null,on,personalText as never),undefined,'schema-2 / unbound: never');
 const f=await privateListenerFixture(t),id=await seed(f);
 assert.equal((await f.request('GET','/context',{}, {},true)).value.data.repliesAvailable,false);
 assert.equal((await f.request('POST','/chat',{requestId:'absent',conversationId:id,userMessageId:'question'},{},true)).status,403);
 // composition refuses a provider on access without the selected profile flag
 const {composePrivateAccess}=await import('./privateAccess.js');const {createIdentityRuntime}=await import('./identity.js');
 const identity=createIdentityRuntime({directory:plain.root+'/identity',listenerAudience:'host-local',remotePreview:true,privateAuthority:a.authority,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}}});
 await identity.open();t.after(()=>identity.close({timeoutMs:100}));
 assert.throws(()=>composePrivateAccess(identity,plain.binding,a,async()=>({ok:true})),/not enabled by the install profile/);
 assert.notEqual(composePrivateAccess(identity,plain.binding,a).selected,false,'text and Projects stay available without replies');
});

test('replies on: composition accepted, the transport writes the reply budget (proxySeconds, >= the phone client)',async t=>{
 const {p,a}=await installed(t);const {composePrivateAccess}=await import('./privateAccess.js');const {createIdentityRuntime}=await import('./identity.js');
 const identity=createIdentityRuntime({directory:p.root+'/identity',listenerAudience:'host-local',remotePreview:true,privateAuthority:a.authority,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}}});
 await identity.open();t.after(()=>identity.close({timeoutMs:100}));
 const resource=composePrivateAccess(identity,p.binding,a,installedReplyProvider(p.binding,a,personalText as never));assert.notEqual(resource.selected,false);assert.equal(resource.running(),false);
 assert.match(privateCaddyfile({...a.transport,personalReplies:true}),new RegExp(`write ${PERSONAL_REPLY_LIMITS.proxySeconds}s`));assert.ok(PERSONAL_REPLY_LIMITS.proxySeconds>=300);
 const src=await fs.readFile(new URL('./privateAccess.ts',import.meta.url),'utf8');assert.match(src,/\.\.\.\(replyProvider\?\{personalReplies:true as const\}:\{\}\)/);
});

test('one start mode: the installed build starts at OFF with replies on; the preview reply start is unchanged',async()=>{
 const entry=await fs.readFile(new URL('./index.ts',import.meta.url),'utf8'),sup=await fs.readFile(new URL('./supervisor.ts',import.meta.url),'utf8');
 assert.match(entry,/if\(preview&&\('kind' in preview\|\|preview\.personalReplies!==true\)&&privateAccess\.selected!==false\)\{/);
 assert.match(entry,/supervisor\.startPrivateAccess\(\(\)=>\{preview\.assertCurrent\(\);preview\.assertProvisioned\(\);\},false\)/);
 assert.match(sup,/if\(!preview\|\|preview\.kind==='access'\)return;/);
 assert.match(sup,/personalReplies\?!canAcceptAIRequests\(\):lifecycle!=='off'/,'preview reply mode keeps its model-ready start');
});

test('preview personalReplies path unchanged; schema-2 unchanged',async t=>{
 const f=await previewFixture(t,true),pv=loadPersonalPreview(f.binding,f.release)!;
 assert.equal(pv.personalReplies,true);assert.equal('kind' in pv,false);
 const app=await fs.readFile(new URL('./applicationIdentity.ts',import.meta.url),'utf8');
 assert.match(app,/else if\(\(options\.personalReplies===true\|\|preview\?\.personalReplies===true\)&&preview\)provider=async\(signal,context\)=>\{/);
 // better-chats-1 (3): the same Knowledge + Recall composition, now through the phone prompt window.
 // Preserve the reserved Recall and preview scope, and forward the per-reply waiting reason.
 assert.match(app,/const personalText=roleBoundPersonalText\('chat'\);/,'the preview uses the approved Chat role');
 assert.match(app,/const windowed=phoneWindowedPersonalText\(checkPersonalChatContext\(context\),turns=>withPersonalRecall\(context,turns\),\(m,typing\)=>personalText\(m,signal,check,\(starting,reason\)=>setPersonalPreparation\(context,starting,reason\),typing===true\?context\.publicPreview:undefined\)\);/,'the preview keeps Scoped Recall and forwards its own reply waiting reason');
 const {composeApplicationIdentity}=await import('./applicationIdentity.js');
 const {syntheticHostEntryAuthority,syntheticNativeConfirmation}=await import('./identity.fixture.js');
 const {localMlxProvider}=await import('./modelProvider.js');
 const {sharedKnowledgeDeps}=await import('./sharedKnowledge.js');
 const host={...syntheticHostEntryAuthority,...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})} as unknown as import('./hostEntry.js').HostEntry;
 composedProvider=undefined;
 const application=await composeApplicationIdentity(f.binding,null,host,f.release,{personalReplies:true});
 t.after(()=>application.identity.close({timeoutMs:1000}));assert.ok(composedProvider);
 assert.equal(application.privateAccess.running(),false);
 const replyFixture=await privateListenerFixture(t,{},composedProvider),id=await seed(replyFixture);
 const checks:string[]=[];let revoked=false,modelCalls=0,expectedRoot=replyFixture.binding.selection.root;
 t.mock.method(sharedKnowledgeDeps,'retrieve',async(_q:string,_limit:number,_scope:unknown,bound:{root:string})=>{
  assert.equal(bound.root,expectedRoot);
  return {sources:[{name:'Preview Source.md',sourceId:'src_preview',excerpt:'The synthetic meeting is Tuesday.'}],verify:async()=>{
   checks.push('source');if(revoked&&checks.length===3)throw Error('Source revoked at publication');
  }};
 });
 const realText=localMlxProvider.personalText;
 localMlxProvider.personalText=async(messages,_signal,check)=>{
  check();modelCalls++;
  assert.match(messages.at(-1)!.content,/synthetic meeting is Tuesday[\s\S]*INSTALLED QUESTION/);
  return {ok:true,text:'Tuesday, see Preview Source.md',model:'synthetic',runtime:'mlx-lm',mode:'chat',thinkingHidden:false,completionReason:'eos'};
 };
 t.after(()=>{localMlxProvider.personalText=realText;});
 const allowed=await replyFixture.request('POST','/chat',{requestId:'preview_shared_allowed',conversationId:id,userMessageId:'question'},{},true);assert.equal(allowed.status,200,allowed.text);
 assert.equal(allowed.value.data.result.sharedKnowledge,true);assert.match(allowed.text,/Tuesday/);
 assert.doesNotMatch(allowed.text,/Preview Source|src_preview/);assert.equal(checks.length,3);
 const other=await privateListenerFixture(t,{},composedProvider),otherId=await seed(other);
 expectedRoot=other.binding.selection.root;revoked=true;checks.length=0;
 // Reuse the same issued preview provider with an independent signed-in request bound to its own temporary root.
 const blocked=await other.request('POST','/chat',{requestId:'preview_shared_revoked',conversationId:otherId,userMessageId:'question'},{},true);
 assert.equal(blocked.status,200,blocked.text);assert.equal(blocked.value.data.status,'interrupted');
 assert.doesNotMatch(blocked.text,/Tuesday|Preview Source|src_preview/);
 assert.equal(checks.length,3);assert.equal(modelCalls,2);
 const saved=await other.request('GET','/conversations?access=user',{}, {},true);
 assert.equal(saved.value.data.workspace.conversations.find((row:{id:string})=>row.id===otherId).messages.length,1);

 assert.match(app,/if\(options\.personalReplies&&\(!preview\|\|'kind' in preview\)\)throw Error\('Real replies require an explicitly selected preview\.'\);/);
 assert.equal(loadPersonalSelection(null),null,'schema-2 / unbound: no Personal selection');
});

test('Personal signed Chat reports a prompt refusal and preserves the refusal across duplicate and status reads',async t=>{
 const f=await privateListenerFixture(t,{},async()=>{assert.fail('The synthetic provider must not run.');});
 const id=await seed(f),workspace=(await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;
 workspace.conversations[0].messages[0].content='Draw n-u-d-e placeholder';
 assert.equal((await f.request('POST','/conversations/save',{access:'user',conversations:workspace.conversations,currentId:id,expectedRevision:workspace.revision},{},true)).status,200);
 const body={requestId:'blocked_prompt_report',conversationId:id,userMessageId:'question'};
 for(let n=0;n<2;n++){
  const denied=await f.request('POST','/chat',body,{},true);
  assert.equal(denied.status,422,denied.text);
  assert.equal(denied.value.error.code,'PROMPT_FILTER_BLOCKED');
 }
 const state=await f.request('GET','/chat/requests?requestId='+body.requestId,{}, {},true);
 assert.equal(state.value.data.status,'failed');
 assert.equal(state.value.data.result.code,'PROMPT_FILTER_BLOCKED');
 assert.equal((await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace.conversations[0].messages.length,1);
});

test('Personal OFF to ON during queued preparation retains trusted refusal status and never runs inference',async t=>{
 const {createModelProvider,ModelProviderError}=await import('./modelProvider.js');
 let inference=0,checks=0;
 const chatPersonalAIRuntime:NonNullable<import('./modelProvider.js').ModelRuntime['chatPersonalAIRuntime']>=async(_messages,_model,_signal,check)=>{
  checks++;
  await publishPolicy();
  check();
  inference++;
  throw Error('Unexpected synthetic inference');
 };
 const adapter=createModelProvider({
  getAIRuntimeStatus:()=>({model:'synthetic',runtime:'mlx-lm'}),
  chatPersonalAIRuntime,
 } as unknown as import('./modelProvider.js').ModelRuntime);
 const f=await privateListenerFixture(t,{},(signal,context)=>adapter.personalText!(context.personalMessages!.map(m=>({...m})),signal,()=>context.checkPromptFilter?.()));
 const id=await seed(f);
 const data=f.identity.hostUsersView(f.admin,f.binding).people[0];
 const set=(on:boolean,filterRevision:number)=>f.identity.hostManage(f.admin,{action:'set-prompt-filter',
  targetId:data.id,accountRevision:data.accountRevision,filterRevision,on},f.binding);
 await set(false,0);
 const publishPolicy=()=>set(true,1);
 const ws=(await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;
 ws.conversations[0].messages[0].content='Draw n-u-d-e placeholder';
 assert.equal((await f.request('POST','/conversations/save',{access:'user',conversations:ws.conversations,currentId:id,expectedRevision:ws.revision},{},true)).status,200);
 const body={requestId:'late_policy_guard',conversationId:id,userMessageId:'question'};
 const denied=await f.request('POST','/chat',body,{},true);
 assert.equal(denied.status,422,denied.text);
 assert.equal(denied.value.error.code,'PROMPT_FILTER_BLOCKED');
 assert.equal(checks,1);
 assert.equal(inference,0);
 const status=await f.request('GET','/chat/requests?requestId='+body.requestId,{}, {},true);
 assert.deepEqual(status.value.data.result,{ok:false,completionReason:'failed',code:'PROMPT_FILTER_BLOCKED'});
 assert.equal((await f.request('POST','/chat',body,{},true)).status,422);
 assert.equal(checks,1);
 assert.equal((await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace.conversations[0].messages.length,1);
 const fake=Object.assign(new Error('Provider string'),{code:'PROMPT_FILTER_BLOCKED'});
 await assert.rejects(adapter.personalText!([{role:'user',content:'Synthetic input'}],new AbortController().signal,()=>{throw fake;}),
  (error:unknown)=>error instanceof ModelProviderError&&error.cause===fake);
});
