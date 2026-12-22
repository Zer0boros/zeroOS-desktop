import assert from 'node:assert/strict';
import {test,after,type TestContext} from 'node:test';
import {EventEmitter} from 'node:events';
import {coding,fs,path,home,config,sessions,permissions,roleObservations} from './codingBuild.fixture.js';
import {setup,script} from './scopedSave.fixture.js';
import type {ModelProvider} from './modelProvider.js';
import type {CodingReviewView} from '../shared/codingReviewView.js';
import type {RouteContext} from './routes/types.js';
assert.equal(config.configFilePath(),path.join(home,'.zeroos','config.json'),'synthetic HOME before route import or cleanup');
const {handle}=await import('./routes/coding.js');
const {dispatchRoutes}=await import('./routes/dispatch.js');
const {ordinaryOperations}=await import('./ordinaryOperations.js');
const {localMlxProvider}=await import('./modelProvider.js');
const {studioModelScope}=await import('./roleModels.js');
const {rootIdentity}=await import('./lifecycleStoreIO.js');
const {SESSION_HEADER_NAME}=await import('./requestGuard.js');
const {chat,turn}=await import('./managedAutoSave.fixture.js');
const conversations=await import('./conversations.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
async function draft(){
 const f=await setup(),conversationId=await chat('visible-review');let w=(await conversations.loadWorkspace('user')).workspace;
 const rows=structuredClone(w.conversations);rows.find(c=>c.id===conversationId)!.messages.push({id:'associate',role:'user',content:'Select project',createdAt:Date.now()});
 w=await conversations.saveWorkspace('user',rows,conversationId,w.revision);
 await conversations.associateConversationCodingProject({access:'user',conversationId,userMessageId:'associate',requestId:'associate',expectedRevision:w.revision},f.project.id);
 const first=await turn(conversationId,'first',f.project);script('<p>Changed</p>\n');
 const task=await coding.submitConversationCodingTask(first.issued.reservation,false);assert.equal(task.status,'review_ready');
 const result=await coding.getCodingBuildResult(task.id);ordinaryOperations.open('running');
 return {...f,task,conversationId,result,body:{version:1,id:task.id,access:'user',conversationId,revision:result.revision,candidateDigest:result.candidateDigest}};
}
async function request(body:object,authorized=true,signal?:AbortSignal,url=new URL('http://localhost/coding/build/advisory-review'),method='POST'){
 const req=Object.assign(new EventEmitter(),{method,headers:authorized?{[SESSION_HEADER_NAME]:'fixture-secret'}:{}}),res=Object.assign(new EventEmitter(),{writableEnded:false});
 let code=0,data:{ok:boolean;data:CodingReviewView;error?:unknown}|undefined;const abort=()=>res.emit('close');signal?.addEventListener('abort',abort,{once:true});
 try{await dispatchRoutes({req,res,url,sessionSecret:'fixture-secret',readJson:async()=>body,sendJson:(_r:unknown,status:number,value:unknown)=>{code=status;data=value as typeof data;res.writableEnded=true;}} as unknown as RouteContext,[handle]);return {code,data};}
 finally{signal?.removeEventListener('abort',abort);}
}
const finding={severity:'medium',explanation:'Greeting is missing.',location:{path:'index.html',side:'after',line:1},evidence:[{source:'checks',index:0}]};
function provider(t:TestContext){ // scripted only; no runtime startup
 let output=JSON.stringify({version:1,findings:[finding]}),calls=0,hold:((signal:AbortSignal|undefined)=>Promise<void>)|undefined;
 t.mock.method(localMlxProvider,'status',()=>({loaded:true,state:'ready',model:'scripted',runtime:'mlx-lm',contextWindowTokens:32768}));
 const scripted:NonNullable<ModelProvider['generateCaller']>=async(messages,selection,signal,hooks)=>{
  calls++;hooks.inspectWire(JSON.stringify({op:'chat',protocol:1,id:'scripted',messages,maxTokens:selection.maxTokens,mode:selection.mode,temperature:selection.temperature,requireContextAdmission:true,callerResponseFormat:'json-object'}));
  await hooks.contextAdmission.beforeDispatch();hooks.contextAdmission.settled();await hooks.beforeDispatch();await hold?.(signal);
  return {ok:true,thinkingHidden:true,text:output,provider:selection.provider,model:selection.model,runtime:'mlx-lm',mode:'coding',callerResponseFormat:'json-object',finishReason:'stop'};
 };
 assert.ok(localMlxProvider.generateCaller);t.mock.method(localMlxProvider as ModelProvider & {generateCaller:NonNullable<ModelProvider['generateCaller']>},'generateCaller',scripted);
 return {calls:()=>calls,set:(text:string)=>{output=text;},hold:(fn:(signal:AbortSignal|undefined)=>Promise<void>)=>{hold=fn;}};
}
test('explicit authenticated owner-backed advisory route returns linked findings and no-findings without writes',async t=>{
 const f=await draft(),p=provider(t);const files=[path.join(f.root,'coding/store.json'),path.join(f.root,'permissions/store.json'),path.join(f.root,sessions.agentSessionFile),config.configFilePath(),path.join(f.repo,'index.html')];const before=await Promise.all(files.map(f=>fs.readFile(f)));
 const start=roleObservations.length;
 const r=await request(f.body);assert.equal(r.code,200,JSON.stringify(r.data));assert.equal(r.data!.data.report.identity.taskId,f.task.id);assert.equal(r.data!.data.conversationId,f.conversationId);assert.equal(r.data!.data.report.findings[0].location.line,1);assert.equal(r.data!.data.references[0].text,'<p>Changed</p>');
 p.set(JSON.stringify({version:1,findings:[]}));const empty=await request(f.body);assert.equal(empty.data!.data.report.outcome,'no_findings');assert.match(empty.data!.data.report.limitation,/not PASS/);
 const scopeKey=studioModelScope(await rootIdentity(f.root));
 assert.deepEqual(roleObservations.slice(start),Array.from({length:2},()=>['coding',{access:'user',conversationId:f.conversationId,scopeKey}]));
 assert.deepEqual(await Promise.all(files.map(f=>fs.readFile(f))),before);assert.equal(p.calls(),2);
});

test('unauthenticated, foreign conversation, stale result, unavailable model and invalid output fail truthfully',async t=>{
 const f=await draft(),p=provider(t);
 assert.equal((await request(f.body,false)).code,401);assert.equal(p.calls(),0);
 assert.equal((await request({...f.body,conversationId:'foreign'})).code,409);
 assert.equal((await request({...f.body,revision:'stale'})).code,409);assert.equal(p.calls(),0);
 const ready=localMlxProvider.status;t.mock.method(localMlxProvider,'status',()=>({...ready(),loaded:false}));
 assert.match(JSON.stringify((await request(f.body)).data),/MODEL_UNAVAILABLE/);assert.equal(p.calls(),0);
 t.mock.method(localMlxProvider,'status',ready);
 p.set('{malformed');assert.equal((await request(f.body)).code,409);assert.equal(p.calls(),1);
 const file=await conversations.workspacePath('user'),w=JSON.parse(await fs.readFile(file,'utf8'));w.conversations.find((c:{id:string})=>c.id===f.conversationId).experience='zeroos';await fs.writeFile(file,JSON.stringify(w));
 assert.match(JSON.stringify((await request(f.body)).data),/REVIEW_CONVERSATION/);assert.equal(p.calls(),1);
});

// Each fault owns a fresh draft; keep the runner's existing deadline for each independent case.
for(const change of ['stop','disconnect','source','revoke','shutdown'] as const)test(`existing Coding ${change} fences pending review`,async t=>{
  const f=await draft(),p=provider(t);let release!:()=>void,enter!:()=>void;const gate=new Promise<void>(r=>release=r),entered=new Promise<void>(r=>enter=r);p.hold(async()=>{enter();await gate;});
  const controller=new AbortController(),pending=request(f.body,true,controller.signal);await entered;
  assert.equal(coding.codingActualOperationPending(),true);
  await assert.rejects(coding.reviewTask(f.task.id,'approve','',f.result.candidateDigest),/outstanding/);
  let shutdown:Promise<unknown>|undefined;
  try{
   if(change==='stop')await coding.cancelTask(f.task.id);
   if(change==='disconnect')controller.abort();
   if(change==='source')await fs.writeFile(path.join(f.task.worktreePath!,'index.html'),'<p>External drift</p>\n');
   if(change==='revoke')await permissions.revokeProject(f.project.id);
   if(change==='shutdown')shutdown=coding.prepareForShutdown();
  }finally{release();}
  const reply=await pending;assert.notEqual(reply.code,200);await shutdown;
  assert.equal(coding.codingActualOperationPending(),false);
  const task=(await coding.listStatus()).tasks.find(x=>x.id===f.task.id)!;assert.equal(task.status,'review_ready','Review never approves, applies, cancels or rewrites the retained draft');
});

test('synthetic owner → authenticated dispatcher → BuildClient/controller → ResultCard is an explicit complete advisory path',async t=>{
 const f=await draft(),p=provider(t);
 const {BuildClient}=await import('../src/zer0/api/buildClient.js'),{BuildController}=await import('../src/zer0/state/buildController.js');
 const {ResultCard}=await import('../src/zer0/chat/ConversationWorkspace.js'),React=await import('react'),{renderToStaticMarkup}=await import('react-dom/server');
 const fetcher:typeof fetch=async(input,init)=>{const r=await request(init?.body?JSON.parse(String(init.body)):{},true,init?.signal??undefined,new URL(String(input)),init?.method??'GET');return new Response(JSON.stringify(r.data),{status:r.code});};
 const navigation={getSnapshot:()=>({connection:{status:'online',observation:{serviceAdmissionOpen:true,acceptingAIRequests:false}},screen:'task'}),subscribe:()=>()=>{}} as unknown as import('../src/zer0/state/presentation.js').NavigationController;
 const build=new BuildController(navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});build.setConversationMode(true);
 try{
  await build.selectTask(f.task.id);await build.loadResult();assert.equal(p.calls(),0);assert.equal(build.canReviewAdvisory(),true);
  await build.requestAdvisoryReview();assert.equal(build.getSnapshot().advisoryError,null);assert.equal(build.getSnapshot().advisory!.report.identity.projectId,f.project.id);
  const html=renderToStaticMarkup(React.createElement(ResultCard,{build,state:build.getSnapshot()}));assert.match(html,/Greeting is missing/);assert.match(html,/index.html.*after.*line 1/);assert.match(html,/Candidate whitespace/);assert.match(html,/&lt;p&gt;Changed&lt;\/p&gt;/);assert.equal(p.calls(),1);
  p.set(JSON.stringify({version:1,findings:[]}));await build.requestAdvisoryReview();assert.match(renderToStaticMarkup(React.createElement(ResultCard,{build,state:build.getSnapshot()})),/No notes.*not PASS/);
 }finally{build.dispose();}
});

test('a real successor draft refuses an old review target without model dispatch',async t=>{
 const f=await draft();const next=await turn(f.conversationId,'second',f.project);script('<p>Second</p>\n');const successor=await coding.submitConversationCodingTask(next.issued.reservation,false);assert.equal(successor.status,'review_ready');
 const p=provider(t);assert.equal((await request(f.body)).code,409);assert.equal(p.calls(),0);
});
