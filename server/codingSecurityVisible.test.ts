import assert from 'node:assert/strict';
import {test,after,mock} from 'node:test';
import {EventEmitter} from 'node:events';
import os from 'node:os';
import path from 'node:path';
import type {RouteContext} from './routes/types.js';
import type {CodingSecurityView} from '../shared/codingSecurity.js';
// Eager guard BEFORE fixture/consumer imports or cleanup registration.
assert.match(os.homedir(),/^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/,'Run only through the disposable safe runner');
assert.ok(process.env.XDG_CONFIG_HOME?.startsWith(path.dirname(os.homedir())+'/'));
const {coding,fs,home,config,sessions,permissions,calls,git}=await import('./codingBuild.fixture.js');
assert.equal(config.configFilePath(),path.join(home,'.zeroos','config.json'));
const {setup,script}=await import('./scopedSave.fixture.js');
const scanner=await import('./codingSecurity.js');
let beforeScan:((signal:AbortSignal)=>Promise<void>)|undefined;
mock.module(new URL('./codingSecurity.ts',import.meta.url).href,{namedExports:{...scanner,inspectScopedSecuritySnapshot:async(candidate:Parameters<typeof scanner.inspectScopedSecuritySnapshot>[0],signal:AbortSignal)=>{await beforeScan?.(signal);return scanner.inspectScopedSecuritySnapshot(candidate,signal);}}});
const {handle}=await import('./routes/coding.js');
const {dispatchRoutes}=await import('./routes/dispatch.js');
const {ordinaryOperations}=await import('./ordinaryOperations.js');
const {SESSION_HEADER_NAME}=await import('./requestGuard.js');
const {chat,turn}=await import('./managedAutoSave.fixture.js');
const conversations=await import('./conversations.js');
const contracts=await import('./agentSessionContracts.js');
const diagnostic=(stage:string)=>{if(process.env.ZEROOS_SECURITY_DIAGNOSTIC==='1')console.log('synthetic Security stage',stage,Date.now());};
const token='hf_'+'Q'.repeat(25);
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
async function draft(text=`<p>${token}</p>\n`){
 const f=await setup(),conversationId=await chat('visible-security');let w=(await conversations.loadWorkspace('user')).workspace;
 const rows=structuredClone(w.conversations);rows.find(c=>c.id===conversationId)!.messages.push({id:'associate',role:'user',content:'Select project',createdAt:Date.now()});
 w=await conversations.saveWorkspace('user',rows,conversationId,w.revision);
 await conversations.associateConversationCodingProject({access:'user',conversationId,userMessageId:'associate',requestId:'associate',expectedRevision:w.revision},f.project.id);
 const first=await turn(conversationId,'first',f.project);script(text);
 const task=await coding.submitConversationCodingTask(first.issued.reservation,false);assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 const result=await coding.getCodingBuildResult(task.id);ordinaryOperations.open('running');
 return {...f,task,conversationId,result,body:{version:2,id:task.id,projectId:f.project.id,access:'user',conversationId,revision:result.revision,candidateDigest:result.candidateDigest}};
}
async function request(body:object,authorized=true,signal?:AbortSignal,url=new URL('http://localhost/coding/build/security-check'),method='POST'){
 const req=Object.assign(new EventEmitter(),{method,headers:authorized?{[SESSION_HEADER_NAME]:'fixture-secret'}:{}}),res=Object.assign(new EventEmitter(),{writableEnded:false});
 let code=0,data:{ok:boolean;data:CodingSecurityView;error?:unknown}|undefined;const abort=()=>res.emit('close');signal?.addEventListener('abort',abort,{once:true});
 try{await dispatchRoutes({req,res,url,sessionSecret:'fixture-secret',readJson:async()=>body,sendJson:(_r:unknown,status:number,value:unknown)=>{code=status;data=value as typeof data;res.writableEnded=true;}} as unknown as RouteContext,[handle]);return {code,data};}
 finally{signal?.removeEventListener('abort',abort);}
}
test('scoped owner → authenticated route → Runtime v2 is provider-free, redacted and current',async t=>{
 const f=await draft();const provider=(await import('./modelProvider.js')).localMlxProvider;
 for(const method of ['status','countCallerTokens','generateCaller'] as const)t.mock.method(provider as Required<typeof provider>,method,()=>{throw Error('Security must never touch a model');});
 const files=[path.join(f.root,'coding/store.json'),path.join(f.root,'permissions/store.json'),config.configFilePath(),path.join(f.repo,'index.html')],before=await Promise.all(files.map(f=>fs.readFile(f)));
 const r=await request(f.body);assert.equal(r.code,200,JSON.stringify(r.data));const v=r.data!.data;
 assert.equal(v.report.identity.taskId,f.task.id);assert.equal(v.report.identity.projectId,f.project.id);assert.equal(v.report.findings[0].ruleId,'huggingface-token');assert.equal(v.report.findings[0].line,1);
 const owner=await sessions.openResearchAgentSessions(f.root),store=(await owner.snapshot())!,session=store.sessions.find(s=>s.id===v.report.sessionId)!;
 assert.ok(contracts.isPhaseSession(session));assert.equal(session.provider,null);assert.equal(session.roleContract.version,2);assert.equal(session.lifecycle,'completed');assert.equal(session.snapshot?.version,2);assert.ok(!session.events.some(e=>e.kind.startsWith('MODEL')));
 const encoded=JSON.stringify(session);assert.ok(!encoded.includes(token));assert.ok(!JSON.stringify(v).includes(f.root));assert.ok(!JSON.stringify(v).includes(f.repo));assert.ok(!JSON.stringify(v).includes(token));
 assert.deepEqual(await Promise.all(files.map(f=>fs.readFile(f))),before);
 contracts.parseAgentSessionStore(store);
 // Closed historical v2 parser roundtrip for detector-only hidden JSON configuration.
 const {candidateBetweenSeedFiles}=await import('./codingCandidate.js');
 const candidate=candidateBetweenSeedFiles([],[{path:'.claude/settings.json',mode:'100644',text:JSON.stringify({permissions:{allow:Array.from({length:11},(_,i)=>i===1||i===10?'Bash(*)':'Bash(git *)')}})}]);
 const check=await scanner.inspectScopedSecuritySnapshot(candidate,new AbortController().signal),copy=structuredClone(store),scoped=copy.sessions.find(s=>s.id===session.id)! as import('./agentSessionContracts.js').PhaseSession;
 assert.equal(scoped.snapshot?.version,2);assert.equal(scoped.findings?.version,2);
 if(scoped.snapshot?.version!==2||scoped.findings?.version!==2)throw Error('Missing scoped fixture');
 const digest=(await import('./codingCandidate.js')).codingCandidateContentDigest(candidate);
 scoped.snapshot.source=contracts.scopedSecuritySource(candidate);scoped.snapshot.contentDigest=digest;
 const maximum=scoped.envelope.capabilities[0];assert.equal(maximum.capability,'coding.candidate.snapshot');if(maximum.capability!=='coding.candidate.snapshot')throw Error('Missing maximum');maximum.scope.contentDigest=digest;
 Object.assign(scoped.findings,check,{sha256:contracts.researchHash(JSON.stringify([check.checkSetVersion,check.coverage,check.findings]))});
 assert.deepEqual(check.findings.map(f=>f.jsonPointer),['/permissions/allow/1','/permissions/allow/10']);contracts.parseAgentSessionStore(copy);
 const samplePath=process.env.ZEROOS_SECURITY_SYNTHETIC_EXPORT;
 if(samplePath){assert.ok(samplePath.startsWith('/private/tmp/zero-security-stage4-evidence/'));await fs.writeFile(samplePath,contracts.encodeAgentSessionStore(store));}

 for(const tamper of [(s:any)=>s.roleContract.version=1,(s:any)=>s.provider={provider:'fake',model:null,runtime:null},(s:any)=>s.snapshot.source.entries[0].after.sha256='bad',(s:any)=>s.findings.findings[0].detail=token,(s:any)=>s.findings.findings[0].line=999,(s:any)=>s.findings.checkSetVersion=1,(s:any)=>s.envelope.capabilities[0].scope.scopedBinding=null]){const copy=structuredClone(store);tamper(copy.sessions.find(s=>s.id===session.id));assert.throws(()=>contracts.parseAgentSessionStore(copy));}
});
test('no-findings is bounded observation, not PASS; legacy scoped reader still refuses',async()=>{
 const f=await draft('<p>Greeting</p>\n'),r=await request(f.body);assert.equal(r.code,200,JSON.stringify(r.data));assert.equal(r.data!.data.report.outcome,'no_findings');assert.match(r.data!.data.report.limitation,/not approval or PASS/);
 const input=await coding.buildCodingSecurityInput(f.task.id);
 await assert.rejects(coding.prepareCandidateInspection(input.grant.scope.dataRoot,{taskId:f.task.id,projectId:f.project.id,bindingDigest:f.result.candidateDigest},async()=>{}),/does not support scoped grant v2/);
});
test('authentication, selection, forged payload and shared Chat admission refuse before Security publication',async()=>{
 for(const defect of ['auth','conversation','project','revision','fields','chat'] as const){const f=await draft();let body:object=f.body;
  if(defect==='conversation')body={...f.body,conversationId:'foreign'};
  if(defect==='project')body={...f.body,projectId:'foreign'};
  if(defect==='revision')body={...f.body,revision:'stale'};
  if(defect==='fields')body={...f.body,sourceText:token};
  if(defect==='chat'){const file=await conversations.workspacePath('user'),w=JSON.parse(await fs.readFile(file,'utf8'));w.conversations.find((c:any)=>c.id===f.conversationId).experience='zeroos';await fs.writeFile(file,JSON.stringify(w));}
  const r=await request(body,defect!=='auth');assert.equal(r.code,defect==='auth'?401:409,defect);assert.ok(!JSON.stringify(r).includes(token));
  const store=await (await sessions.openResearchAgentSessions(f.root)).snapshot();assert.equal(store!.sessions.filter(s=>contracts.isPhaseSession(s)&&s.roleContract.kind==='security').length,0);
 }
});

for(const change of ['stop','disconnect','source','revoke','delete','root','head','shutdown'] as const)test(`held scoped scan: ${change}`,async()=>{
  diagnostic(change+':setup');const f=await draft();diagnostic(change+':draft');let release!:()=>void,enter!:()=>void;const gate=new Promise<void>(r=>release=r),entered=new Promise<void>(r=>enter=r);beforeScan=async()=>{diagnostic('scanner-enter');enter();await gate;diagnostic('scanner-release');};
  const controller=new AbortController(),pending=request(f.body,true,controller.signal);await Promise.race([entered,pending.then(r=>{throw Error('Scan did not enter held stage: '+JSON.stringify(r));})]);
  assert.equal(coding.codingActualOperationPending(),true);
  await assert.rejects(coding.reviewTask(f.task.id,'approve','',f.result.candidateDigest),/outstanding/);
  let shutdown:Promise<unknown>|undefined;
  try{
   if(change==='stop')await coding.cancelTask(f.task.id);
   if(change==='disconnect')controller.abort();
   if(change==='source')await fs.writeFile(path.join(f.task.worktreePath!,'index.html'),'<p>External drift</p>\n');
   if(change==='revoke')await permissions.revokeProject(f.project.id);
   if(change==='delete'){const file=await conversations.workspacePath('user'),w=JSON.parse(await fs.readFile(file,'utf8'));w.conversations=w.conversations.filter((c:any)=>c.id!==f.conversationId);w.currentId='';await fs.writeFile(file,JSON.stringify(w));}
   if(change==='root')await config.writeConfig({dataRoot:await fs.mkdtemp(path.join(home,'other-root-')),layoutVersion:1});
   if(change==='head'){const {git}=await import('./codingBuild.fixture.js');await git(f.repo,'commit','--allow-empty','-m','synthetic HEAD drift');}
   if(change==='shutdown')shutdown=coding.prepareForShutdown();
  }finally{release();beforeScan=undefined;}
  diagnostic(change+':released');const reply=await pending;diagnostic(change+':settled');assert.notEqual(reply.code,200);await shutdown;
  assert.equal(coding.codingActualOperationPending(),false);
  if(change==='root')await config.writeConfig({dataRoot:f.root,layoutVersion:1});
  const bytes=await fs.readFile(path.join(f.root,sessions.agentSessionFile),'utf8');assert.ok(!bytes.includes(token));
  const store=contracts.parseAgentSessionStore(JSON.parse(bytes));const s=store.sessions.find(s=>contracts.isPhaseSession(s)&&s.roleContract.kind==='security')!;
  assert.ok(contracts.isPhaseSession(s));assert.equal(s.findings,null);assert.notEqual(s.lifecycle,'completed');
});
test('completed v2 restart is inert; prior evidence cannot reauthorize revoked or replaced scope',async()=>{
 const f=await draft(),r=await request(f.body);assert.equal(r.code,200);const file=path.join(f.root,sessions.agentSessionFile),before=await fs.readFile(file);
 await sessions.closeAgentSessionAdmission(f.root);const reopened=await sessions.openResearchAgentSessions(f.root);const store=await reopened.snapshot();
 assert.deepEqual(await fs.readFile(file),before);await assert.rejects(reopened.requirePhaseRunnable(r.data!.data.report.sessionId));
 assert.ok(store!.sessions.some(s=>s.id===r.data!.data.report.sessionId));
 await permissions.revokeProject(f.project.id);assert.equal((await request(f.body)).code,409);
 const {codingRepositoryIdentity}=await import('./codingCandidate.js');
 await permissions.enrollScopedBinding({projectId:f.project.id,repository:await codingRepositoryIdentity(f.repo),branch:'main',locationId:f.location.id,expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,reallow:true});
 assert.equal((await request(f.body)).code,409);assert.deepEqual(await fs.readFile(file),before);
});
test('successor draft and removed work reference cannot reuse old scan selection',async()=>{
 const f=await draft();const next=await turn(f.conversationId,'second',f.project);script('<p>Second</p>\n');const successor=await coding.submitConversationCodingTask(next.issued.reservation,false);assert.equal(successor.status,'review_ready');assert.equal((await request(f.body)).code,409);
 const r=await coding.getCodingBuildResult(successor.id);const body={...f.body,id:successor.id,revision:r.revision,candidateDigest:r.candidateDigest};
 const file=await conversations.workspacePath('user'),w=JSON.parse(await fs.readFile(file,'utf8'));const c=w.conversations.find((c:any)=>c.id===f.conversationId);for(const m of c.messages)delete m.workRef;await fs.writeFile(file,JSON.stringify(w));assert.equal((await request(body)).code,409);
});
test('scoped owner → full DraftActivity: Security Stop settles, automatically reloads and enables a second scan',async t=>{
 const f=await draft();
 const {BuildClient}=await import('../src/zer0/api/buildClient.js'),{BuildController}=await import('../src/zer0/state/buildController.js');
 const {DraftActivity}=await import('../src/zer0/chat/ConversationWorkspace.js'),React=await import('react'),{renderToStaticMarkup}=await import('react-dom/server');
 const {harness,elements,words,settle}=await import('../client/phase2dUiHarness.js');
 // Reuse the existing hook/effect harness for the full parent and ResultCard tree.
 function compose(node:import('react').ReactNode):import('react').ReactNode{
  if(Array.isArray(node))return node.map(compose);
  if(!React.isValidElement(node))return node;
  const e=node as import('react').ReactElement<{children?:import('react').ReactNode}>;
  if(typeof e.type==='function')return compose((e.type as (props:unknown)=>import('react').ReactNode)(e.props));
  return React.cloneElement(e,{},...React.Children.toArray(e.props.children).map(compose));
 }
 const provider=(await import('./modelProvider.js')).localMlxProvider;let providerTouches=0;
 for(const key of ['status','countCallerTokens','generateCaller','countTokens','chat'] as const)t.mock.method(provider as Required<typeof provider>,key,()=>{providerTouches++;throw Error('Security must not dispatch or query a model');});
 assert.equal(calls.length,2,'scripted WRITE and FINAL only');
 const files=[path.join(f.root,'coding/store.json'),path.join(f.root,'permissions/store.json'),config.configFilePath(),path.join(f.repo,'index.html'),path.join(f.task.worktreePath!,'index.html')];
 const before=await Promise.all(files.map(p=>fs.readFile(p))),prior=(await (await sessions.openResearchAgentSessions(f.root)).snapshot())!;
 const receipts:{path:string;code:number;wait:number}[]=[];let securityDispatch:ReturnType<typeof request>|undefined;
 const fetcher:typeof fetch=async(input,init)=>{
  const url=new URL(String(input)),dispatch=request(init?.body?JSON.parse(String(init.body)):{},true,init?.signal??undefined,url,init?.method??'GET');
  if(url.pathname==='/coding/build/security-check')securityDispatch=dispatch;
  const r=await dispatch;receipts.push({path:url.pathname,code:r.code,wait:Number(url.searchParams.get('wait')??0)});if(!r.code)throw Error('Disconnected');return new Response(JSON.stringify(r.data),{status:r.code});
 };
 const navigation={getSnapshot:()=>({connection:{status:'online',observation:{serviceAdmissionOpen:true,acceptingAIRequests:false}},screen:'task'}),subscribe:()=>()=>{}} as unknown as import('../src/zer0/state/presentation.js').NavigationController;
 const build=new BuildController(navigation,new BuildClient(fetcher));build.attach();build.setConversationMode(true);
 const h=harness(()=>compose(React.createElement(DraftActivity,{build,state:build.getSnapshot()})));
 const pump=async(predicate:()=>boolean,timeoutMs=10000)=>{const end=Date.now()+timeoutMs;do{h.render();h.flush();await settle();if(predicate())return;await new Promise(r=>setTimeout(r,10));}while(Date.now()<end);assert.fail('Composed effect/state did not settle');};
 const button=(label:string)=>elements(h.render()).find(e=>e.type==='button'&&words(e)===label),render=()=>renderToStaticMarkup(h.render());
 let release:(()=>void)|undefined,pending:Promise<void>|undefined;
 try{
  await build.selectTask(f.task.id);
  // Only normal composed effects may load the initial result or reload after Stop.
  await pump(()=>!!build.getSnapshot().result);
  assert.equal(button('Review')?.props.disabled,false);assert.equal(button('Security check')?.props.disabled,false);
  const initial=build.getSnapshot().result!,reads=()=>receipts.filter(r=>r.path==='/coding/build/result').length,initialReads=reads();
  let enter!:()=>void;const gate=new Promise<void>(r=>release=r),entered=new Promise<void>(r=>enter=r);beforeScan=async()=>{enter();await gate;};
  const original=build.requestSecurityCheck.bind(build);let started:Promise<void>|undefined;
  t.mock.method(build,'requestSecurityCheck',()=>{started=original();return started;});
  button('Security check')!.props.onClick!();assert.ok(started);pending=started;
  await Promise.race([entered,pending.then(()=>{throw Error('Client scan did not enter: '+build.getSnapshot().securityError);})]);
  assert.equal(coding.codingActualOperationPending(),true);
  for(let i=0;i<3;i++){
   await build.refresh();h.render();h.flush();await settle();assert.equal(build.getSnapshot().task!.active,true);assert.equal(build.getSnapshot().securityPending,true);
   assert.match(render(),/Stop security check/);assert.match(render(),/Checking security…/);assert.doesNotMatch(render(),/Waiting for the next recorded action|The model is generating/);
  }
  button('Stop security check')!.props.onClick!();
  await pump(()=>build.getSnapshot().securityStopping===true&&receipts.some(r=>r.path==='/coding/tasks/cancel'));
  assert.equal(build.getSnapshot().securityPending,true);assert.equal(coding.codingActualOperationPending(),true);assert.match(render(),/role="status">Stopping…<\/p>/);assert.match(render(),/waiting for Coding settlement/);
  let sawInactiveReset=false;
  const unwatch=build.subscribe(()=>{const state=build.getSnapshot();if(state.task?.active===false&&state.security===null&&state.result===null)sawInactiveReset=true;});
  release!();beforeScan=undefined;await pending;pending=undefined;await securityDispatch;
  assert.equal(coding.codingActualOperationPending(),false);
  // Only normal scheduled reads and the mounted component may settle and reload this view.
  await pump(()=>build.getSnapshot().task?.active===false&&!!build.getSnapshot().result&&build.canCheckSecurity()&&build.canReviewAdvisory(),30000);
  unwatch();assert.ok(sawInactiveReset,'poll reset before automatic effect');assert.equal(build.getSnapshot().security,null);
  const scheduled=receipts.filter(r=>r.wait>0);assert.ok(scheduled.length>0,'real mounted scheduled task polling must run');
  assert.equal(build.getSnapshot().securityPending,false);assert.equal(build.getSnapshot().security,null);assert.equal(build.getSnapshot().securityError,'Security check stopped; no current report.');
  assert.equal(build.getSnapshot().result!.candidateDigest,initial.candidateDigest);assert.ok(reads()>initialReads);
  assert.equal(button('Review')?.props.disabled,false);assert.equal(button('Security check')?.props.disabled,false);
  button('Security check')!.props.onClick!();await started;await securityDispatch;await pump(()=>!!build.getSnapshot().security);
  const result=build.getSnapshot().security!;assert.equal(result.report.identity.taskId,f.task.id);assert.equal(result.report.identity.projectId,f.project.id);assert.equal(result.conversationId,f.conversationId);
  assert.equal(result.report.outcome,'findings');assert.equal(result.report.findings[0].ruleId,'huggingface-token');assert.equal(result.report.findings[0].line,1);
  assert.match(render(),/Hugging-Face-token-shaped/);assert.match(render(),/Entry 1 · after · line 1/);assert.ok(!render().includes(token));
  const store=contracts.parseAgentSessionStore(await (await sessions.openResearchAgentSessions(f.root)).snapshot());
  const security=[...store.sessions].filter((s):s is import('./agentSessionContracts.js').PhaseSession=>contracts.isPhaseSession(s)&&s.roleContract.kind==='security'&&s.roleContract.version===2);
  assert.deepEqual(security.map(s=>s.lifecycle),['cancelled','completed']);assert.equal(security[0].findings,null);assert.equal(result.report.sessionId,security[1].id);assert.notEqual(result.report.sessionId,security[0].id);
  for(const session of security){assert.equal(session.provider,null);assert.ok(!session.events.some(e=>e.kind.startsWith('MODEL')));}
  assert.deepEqual(store.sessions.filter(s=>!security.some(v=>v.id===s.id)),prior.sessions,'preexisting Build Runtime evidence unchanged');
  assert.deepEqual(await Promise.all(files.map(p=>fs.readFile(p))),before);assert.equal(providerTouches,0);assert.equal(calls.length,2);assert.equal(coding.codingActualOperationPending(),false);
  const scans=receipts.filter(r=>r.path==='/coding/build/security-check');assert.equal(scans.length,2);assert.notEqual(scans[0].code,200);assert.equal(scans[1].code,200);
  assert.equal(await git(f.repo,'status','--porcelain'),'');
 }finally{release?.();beforeScan=undefined;if(pending)await pending.catch(()=>{});await securityDispatch?.catch(()=>{});h.restore();build.dispose();}
});
test('existing secret-content policy refuses an old-family token before Security admission',async()=>{
 const f=await setup();script('<p>AKIA'+'A'.repeat(16)+'</p>\n');const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Update the synthetic paragraph'});
 assert.notEqual(task.status,'review_ready');await assert.rejects(coding.buildCodingSecurityInput(task.id));
 const store=await (await sessions.openResearchAgentSessions(f.root)).snapshot();assert.equal(store!.sessions.filter(s=>contracts.isPhaseSession(s)&&s.roleContract.kind==='security').length,0);
});
