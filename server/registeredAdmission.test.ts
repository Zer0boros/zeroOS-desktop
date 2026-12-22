import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const {parseContext}=await import('../personal/ui/capabilityView.js');
test('actual registered verifier and guarded handlers bind two distinct ordinary accounts',async t=>{
 const f=await registeredAdmissionFixture(t);const clients=f.accounts.map(a=>f.client(a.id));
 for(const c of clients){await c.enroll();assert.equal(f.identity.snapshot()!.activity.at(-1)?.target,c.principal+': approve credential');await c.login(true);const context=await c.request('GET','/context');assert.equal(context.status,200,context.text);assert.equal(context.value.data.principal,c.principal);assert.equal(context.value.data.displayName,f.accounts.find(a=>a.id===c.principal)!.displayName);assert.equal(context.value.data.label,'Personal');const parsed=parseContext(context.value.data);assert.equal(parsed.ok,true);}
 assert.equal(new Set(clients.map(c=>c.sessionId())).size,2);assert.equal(f.identity.snapshot()!.management?.state,'inactive');
});
async function signedAccounts(t:test.TestContext,provider?:import('./privateListener.js').PersonalReplyProvider,extra:Partial<import('./identity.js').IdentityRuntimeOptions>={}){
 const f=await registeredAdmissionFixture(t,provider,extra),clients=f.accounts.map(a=>f.client(a.id));for(const c of clients){await c.enroll();await c.login();}return {f,clients};
}
const row=(name:string)=>({id:'same',title:name,createdAt:1,updatedAt:1,experience:'zeroos',projectId:'same_project',messages:[{id:'question',role:'user',content:name,createdAt:1}]});
async function content(c:Awaited<ReturnType<typeof signedAccounts>>['clients'][number],name:string){
 const project=await c.request('POST','/projects/create',{id:'same_project',name,expectedRevision:0});assert.equal(project.status,200,project.text);
 const save=await c.request('POST','/conversations/save',{access:'user',conversations:[row(name)],currentId:'same',expectedRevision:0});assert.equal(save.status,200,save.text);
}
test('actual routes isolate same Projects conversations request IDs and provider input for three principals',async t=>{
 const {f,clients}=await signedAccounts(t,async(_signal,context)=>{
  const {checkPersonalChatContext}=await import('./chatRequests.js');
  const messages=checkPersonalChatContext(context),{checkPromptFilter,publicPreview,...personal}=context;
  assert.equal(typeof checkPromptFilter,'function');
  // live-typing-1: the only addition is the request's own write-only preview sink (no input data).
  assert.equal(typeof publicPreview,'function');
  assert.deepEqual(Object.keys(personal),['personalMessages']);
  return {ok:true,text:'Reply '+messages[0].content,completionReason:'length'};
 });
 for(const [n,c]of clients.entries())await content(c,'Private '+n);
 for(const [n,c]of clients.entries()){
  const r=await c.request('POST','/chat',{requestId:'same_request',conversationId:'same',userMessageId:'question'});assert.equal(r.status,200,r.text);assert.equal(r.value.data.assistant.content,'Reply Private '+n);assert.equal(r.value.data.status,'completed');
  const loaded=await c.request('GET','/conversations?access=user');assert.equal(loaded.value.data.workspace.conversations[0].messages[1].completionReason,'length');
  assert.equal((await c.request('GET','/projects')).value.data.projects[0].name,'Private '+n);assert.equal((await c.request('GET','/projects/members?projectId=same_project')).value.data.members[0].title,'Private '+n);
 }
 for(const [n,c]of clients.entries()){const r=await c.request('GET','/chat/requests?requestId=same_request');assert.equal(r.value.data.assistant.content,'Reply Private '+n);}
 assert.deepEqual((await import('./chatRequests.js')).chatRequestSnapshots('same_request'),[]);
 const a=clients[0],b=clients[1];assert.equal((await a.request('GET','/context',{},true,{cookie:'__Host-zeroos_personal='+b.token()})).status,401,'another account cookie with A signing key refuses');
 const {resolveContentPartition,conversationPartitionAccess}=await import('./contentPartition.js');const ticket=f.identity.admitRemote(a.token(),false)!;try{const scope=await resolveContentPartition(ticket,f.binding);assert.throws(()=>conversationPartitionAccess({...scope}));await assert.rejects(resolveContentPartition({...ticket},f.binding));}finally{ticket.release();}
 for(const c of clients)for(const route of ['/conversations?access=admin','/memory','/recall','/library','/health','/research','/images','/coding','/computer-use','/chat/reason','/identity/directory'])assert.equal((await c.request('GET',route)).status,403,route);
 assert.equal((await a.request('POST','/chat',{requestId:'bad',conversationId:'same',userMessageId:'question',capability:'coding'})).status,403);
 assert.equal((await a.request('POST','/conversations/save',{access:'user',conversations:[row('forged')],currentId:'same',expectedRevision:2,principal:b.principal})).status,403);
});
test('another account cannot poll or cancel a running request and one inference slot remains shared',async t=>{
 const {PARALLEL_REPLY_SETTING}=await import('./parallelReplies.js');
 const previousMode=process.env[PARALLEL_REPLY_SETTING];
 process.env[PARALLEL_REPLY_SETTING]='off';
 t.after(()=>{
  if(previousMode===undefined)delete process.env[PARALLEL_REPLY_SETTING];
  else process.env[PARALLEL_REPLY_SETTING]=previousMode;
 });
 let entered!:()=>void,finish!:(value:{ok:boolean;text:string})=>void,calls=0;const ready=new Promise<void>(r=>entered=r);
 const {clients}=await signedAccounts(t,async()=>{
  if(++calls>1)return {ok:true,text:'Unexpected second reply'};
  entered();return new Promise(r=>finish=r);
 });const [a,b]=clients;await content(a,'A');await content(b,'B');
 const pending=a.request('POST','/chat',{requestId:'running_same',conversationId:'same',userMessageId:'question'});await ready;
 try{
  assert.equal((await b.request('GET','/chat/requests?requestId=running_same')).status,403);
  assert.equal((await b.request('POST','/chat/cancel',{requestId:'running_same'})).status,200);
  assert.equal((await a.request('GET','/chat/requests?requestId=running_same')).value.data.cancellationRequested,undefined);
  assert.equal((await b.request('POST','/chat',{requestId:'other',conversationId:'same',userMessageId:'question'})).status,409);assert.equal(calls,1);
 }finally{finish({ok:true,text:'A only'});await pending;}
 assert.equal((await pending).value.data.status,'completed');assert.equal((await b.request('GET','/conversations?access=user')).value.data.workspace.conversations[0].messages.length,1);
});
test('wrong account userHandle credential substitution and client-selected identity refuse without grants',async t=>{
 const {clients}=await signedAccounts(t);const [a,b]=clients;
 for(const mode of ['handle','credential','origin'] as const){
  const start=await a.request('POST','/login/begin',{credentialId:a.auth.id,browserKey:a.browserKey},false);assert.equal(start.status,200);
  const response=mode==='credential'?b.auth.authentication(start.value.data.challenge,{},5,2):a.auth.authentication(start.value.data.challenge,mode==='origin'?{origin:'https://wrong.invalid'}:{},5,2);
  if(mode==='handle')response.response.userHandle=b.auth.userHandle;
  assert.equal((await a.request('POST','/login/finish',{id:start.value.data.id,response},false)).status,403,mode);
  assert.equal((await a.request('GET','/context')).status,200,'failed ceremony does not erase the existing session');
 }
 assert.equal((await a.request('POST','/login/begin',{browserKey:a.browserKey,principal:b.principal},false)).status,403);
 assert.equal((await a.request('GET','/context',{},false)).status,401,'cookie without proof refuses (live cookie: 401, ruling R-1)');
});
test('concurrent distinct enrollment binds each envelope and globally rejects duplicate credentials',async t=>{
 const f=await registeredAdmissionFixture(t),[a,b]=f.accounts.map(v=>f.client(v.id));
 const ia=await f.identity.prepareRemoteInvitation(f.admin,undefined,a.principal),ib=await f.identity.prepareRemoteInvitation(f.admin,undefined,b.principal);
 const starts=await Promise.all([a.request('POST','/enroll/begin',{invitation:ia.secret,browserKey:a.browserKey},false),b.request('POST','/enroll/begin',{invitation:ib.secret,browserKey:b.browserKey},false)]);for(const s of starts)assert.equal(s.status,200,s.text);
 const results=await Promise.all([a.request('POST','/enroll/finish',{id:starts[0].value.data.id,response:a.auth.bind(starts[0].value.data).registration(starts[0].value.data.challenge)},false),b.request('POST','/enroll/finish',{id:starts[1].value.data.id,response:b.auth.bind(starts[1].value.data).registration(starts[1].value.data.challenge)},false)]);for(const r of results)assert.equal(r.status,200,r.text);
 assert.equal(a.envelope().credentials[0].userHandle,a.auth.userHandle);assert.equal(b.envelope().credentials[0].userHandle,b.auth.userHandle);
 for(const [c,start] of [[a,starts[0]],[b,starts[1]]] as const){assert.equal(c.envelope().credentials[0].userHandle,start.value.data.userHandle,'PC7(a): stored handle is the one issued at begin');assert.notEqual(c.envelope().credentials[0].userHandle,c.envelope().userHandle,'PC7(a): per-credential handle differs from the account envelope');}
 assert.notEqual(a.auth.userHandle,b.auth.userHandle);
 assert.equal((await a.request('POST','/enroll/begin',{invitation:ia.secret,browserKey:a.browserKey},false)).status,403,'claim replay refuses');
 await assert.rejects(f.identity.approveRemoteCredential(f.admin,results[0].value.data.id,results[0].value.data.readBack,undefined,b.principal),'wrong-account approval refuses');
 const ic=await f.identity.prepareRemoteInvitation(f.admin,undefined,b.principal),start=await b.request('POST','/enroll/begin',{invitation:ic.secret,browserKey:b.browserKey},false);
 assert.equal((await b.request('POST','/enroll/finish',{id:start.value.data.id,response:a.auth.bind(start.value.data).registration(start.value.data.challenge)},false)).status,403,'credential ID cannot be registered under another account');
 assert.equal(a.envelope().credentials.length,1);assert.equal(b.envelope().credentials.length,1);
});
for(const mode of ['block','revoke'] as const)test(`target ${mode} fences late publication while unrelated account remains usable`,async t=>{
 let entered!:()=>void,finish!:(value:{ok:boolean;text:string})=>void;const ready=new Promise<void>(r=>entered=r);
 const {f,clients}=await signedAccounts(t,async()=>{entered();return new Promise(r=>finish=r);});const [a,b]=clients;await content(a,'A');await content(b,'B');
 const pending=a.request('POST','/chat',{requestId:'late_'+mode,conversationId:'same',userMessageId:'question'});await ready;
 try{if(mode==='block')await f.identity.setRemoteBlocked(f.admin,true,undefined,a.principal);else await f.identity.revokeRemoteCredential(f.admin,a.auth.id,undefined,a.principal);
  assert.equal((await a.request('GET','/context')).status,401);assert.equal((await b.request('GET','/context')).status,200);
 }finally{finish({ok:true,text:'FORBIDDEN LATE'});}
 assert.equal((await pending).status,401);const fs=await import('node:fs/promises'),path=await import('node:path');const stored=JSON.parse(await fs.readFile(path.join(f.root,'personal',f.accounts[0].partitionId,'conversations/user.json'),'utf8'));assert.equal(stored.conversations[0].messages.length,1);
 assert.equal((await b.request('PATCH','/projects/same_project',{name:'B retained',expectedRevision:1})).status,200);
});
for(const mode of ['restore','restart','idle','absolute'] as const)test(`registered authority refuses ${mode} without reviving old sessions`,async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const {f,clients}=await signedAccounts(t,undefined,{now:()=>now});
 if(mode==='restore')await f.identity.applyRestoreHold('Synthetic global hold');
 if(mode==='restart')await f.restart();
 if(mode==='idle')now+=61*60000;
 if(mode==='absolute'){for(let n=0;n<14;n++){now+=50*60000;for(const c of clients)assert.equal((await c.request('GET','/context?activity=user')).status,200);}now+=20*60000;}
 for(const c of clients)assert.equal((await c.request('GET','/context')).status,401);
 if(mode==='restart'){for(const c of clients){await c.login(true);assert.equal((await c.request('GET','/context')).value.data.principal,c.principal);}}
});

test('registered scope refuses unknown root and a target hold without blocking the other user',async t=>{
 const {f,clients}=await signedAccounts(t),[a,b]=clients;const {resolveContentPartition}=await import('./contentPartition.js');const {RequiredRootBinding}=await import('./identitySelection.js');
 const ticket=f.identity.admitRemote(a.token(),false)!;try{const wrong=new RequiredRootBinding({...f.binding.selection,root:f.root+'-unknown'});await assert.rejects(resolveContentPartition(ticket,wrong));}finally{ticket.release();}
 const fs=await import('node:fs/promises'),path=await import('node:path'),config=path.join(f.binding.selection.configurationDirectory,'config.json'),before=await fs.readFile(config);try{await fs.writeFile(config,JSON.stringify({dataRoot:f.root+'-unknown',layoutVersion:2}));assert.equal((await a.request('GET','/conversations?access=user')).status,403);}finally{await fs.writeFile(config,before);}
 // Test-only management-state fixture through the existing writer; routine management belongs to04.
 await (f.identity as unknown as {mutate(build:(s:import('./identity.js').IdentityStore)=>import('./identity.js').IdentityStore):Promise<unknown>}).mutate(current=>{const next=structuredClone(current),target=next.accounts.find(v=>v.id===a.principal)!;target.hold={kind:'restore',reason:'Synthetic target hold',since:new Date().toISOString()};target.revision++;next.revision++;return next;});
 assert.equal((await a.request('GET','/context')).status,401);assert.equal((await b.request('GET','/context')).status,200);
});
test('account sign-in refusal and logout metadata retain the actual principal',async t=>{
 const {f,clients}=await signedAccounts(t),[a,b]=clients;const start=await a.request('POST','/login/begin',{credentialId:a.auth.id,browserKey:a.browserKey},false),response=a.auth.authentication(start.value.data.challenge,{},5,2);response.response.userHandle=b.auth.userHandle;
 assert.equal((await a.request('POST','/login/finish',{id:start.value.data.id,response},false)).status,403);assert.equal(f.identity.snapshot()!.activity.at(-1)?.target,a.principal);
 assert.equal((await a.request('POST','/logout')).status,200);assert.equal(f.identity.activity(f.admin)?.events[0].actor,'Synthetic A');assert.equal((await b.request('GET','/context')).status,200);
});
test('account revision changes invalidate only its session and pending challenge',async t=>{
 const {f,clients}=await signedAccounts(t),[a,b]=clients;const start=await a.request('POST','/login/begin',{credentialId:a.auth.id,browserKey:a.browserKey},false);
 await (f.identity as unknown as {mutate(build:(s:import('./identity.js').IdentityStore)=>import('./identity.js').IdentityStore):Promise<unknown>}).mutate(current=>{const next=structuredClone(current);next.accounts.find(v=>v.id===a.principal)!.revision++;next.revision++;return next;});
 assert.equal((await a.request('GET','/context')).status,401);assert.equal((await b.request('GET','/context')).status,200);
 assert.equal((await a.request('POST','/login/finish',{id:start.value.data.id,response:a.auth.authentication(start.value.data.challenge,{},5,2)},false)).status,403);
});
test('registered enrollment and login challenge expiry remain bounded and one use',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const f=await registeredAdmissionFixture(t,undefined,{now:()=>now}),a=f.client(f.accounts[0].id),invite=await f.identity.prepareRemoteInvitation(f.admin,undefined,a.principal);
 const start=await a.request('POST','/enroll/begin',{invitation:invite.secret,browserKey:a.browserKey},false);now+=120001;
 assert.equal((await a.request('POST','/enroll/finish',{id:start.value.data.id,response:a.auth.bind(start.value.data).registration(start.value.data.challenge)},false)).status,403);assert.equal(a.envelope().credentials.length,0);
 await a.enroll();const login=await a.request('POST','/login/begin',{browserKey:a.browserKey},false);now+=120001;
 assert.equal((await a.request('POST','/login/finish',{id:login.value.data.id,response:a.auth.authentication(login.value.data.challenge)},false)).status,403);
});
test('an unrelated retained recovery hold does not prevent freshly signing in an eligible account',async t=>{
 const {f,clients}=await signedAccounts(t),[a,b]=clients;
 // Canonical post-review fixture: B has been released; A still carries the original recovery hold.
 await (f.identity as unknown as {mutate(build:(s:import('./identity.js').IdentityStore)=>import('./identity.js').IdentityStore):Promise<unknown>}).mutate(current=>{const next=structuredClone(current),since=new Date().toISOString();next.accounts.find(v=>v.id===a.principal)!.hold={kind:'recovery',reason:'Synthetic retained hold',since};next.accounts.find(v=>v.id===a.principal)!.revision++;next.recovery={reason:'Synthetic retained hold',since,previousGeneration:Math.max(0,current.authRun.generation-1)};next.revision++;return next;});
 await b.login(true);assert.equal((await b.request('GET','/context')).status,200);assert.equal((await a.request('GET','/context')).status,401);
});


test('Personal own-name projection omits passive observation from another account or session',async t=>{
 const {f,clients}=await signedAccounts(t),[a,b]=clients;
 const observe=f.identity.observeContext.bind(f.identity);
 for(const mismatch of ['account','session','absent'] as const){
  const replacement=t.mock.method(f.identity,'observeContext',(token:string|undefined,passive?:boolean)=>{assert.equal(passive,true);const current=observe(token,passive);if(!current||mismatch==='absent')return null;return {...current,context:{...current.context,...(mismatch==='account'?{account:b.principal}:{sessionId:'s_wrongwrongwr'})}};});
  const context=await a.request('GET','/context');assert.equal(context.status,200);assert.equal(context.value.data.principal,a.principal);assert.equal(context.value.data.displayName,undefined);replacement.mock.restore();
 }
});
test('passive own-name context reads do not renew Personal idle lifetime',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const {clients}=await signedAccounts(t,undefined,{now:()=>now}),[a]=clients;
 now+=30*60000;assert.equal((await a.request('GET','/context')).status,200);
 now+=29*60000;assert.equal((await a.request('GET','/context')).status,200);
 now+=2*60000;assert.equal((await a.request('GET','/context')).status,401,'passive name projection does not extend the original idle deadline');
});
