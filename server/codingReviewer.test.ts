import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { coding, fs, path, home, permissions, sessions, config, calls, git } from './codingBuild.fixture.js';
import { setup, script } from './scopedSave.fixture.js';
import type { ModelProvider, AIRuntimeMessage } from './modelProvider.js';
import type { CallerSelection } from './callerContracts.js';
assert.equal(config.configFilePath(),path.join(home,'.zeroos','config.json'),'install synthetic HOME before consumer import');
const { runCodingReview } = await import('./codingReviewer.js');

const selection:CallerSelection={provider:'scripted-review',model:'scripted',runtime:'mlx-lm',mode:'coding',maxTokens:2048,temperature:0.2};
const finding={severity:'medium',explanation:'The new paragraph omits the requested greeting.',location:{path:'index.html',side:'after',line:1},evidence:[]};
const output=()=>JSON.stringify({version:1,findings:[finding]});
function provider(options:{text?:string;tokens?:number;pending?:()=>Promise<void>;before?:()=>Promise<void>;finish?:string;wrong?:boolean;omitHooks?:boolean}={}) {
  const messages:AIRuntimeMessage[][]=[],generated:AIRuntimeMessage[][]=[];let dispatched=0;
  const value:Pick<ModelProvider,'id'|'status'|'countCallerTokens'|'generateCaller'>={
    id:selection.provider,status:()=>({loaded:true,state:'ready',model:selection.model,runtime:'mlx-lm',contextWindowTokens:32768} as ReturnType<ModelProvider['status']>),
    countCallerTokens:async m=>{messages.push(structuredClone(m));return {promptTokens:options.tokens??100,contextWindowTokens:32768};},
    generateCaller:async(m,s,signal,hooks)=>{
      generated.push(structuredClone(m));
      if(!options.omitHooks){hooks.inspectWire(JSON.stringify({op:'chat',protocol:1,id:'scripted',messages:m,maxTokens:s.maxTokens,mode:s.mode,temperature:s.temperature,requireContextAdmission:true,callerResponseFormat:'json-object'}));
        await hooks.contextAdmission.beforeDispatch();hooks.contextAdmission.settled();await options.before?.();await hooks.beforeDispatch();}
      dispatched++;await options.pending?.();
      return {ok:true,text:options.text??output(),provider:s.provider,model:options.wrong?'substitute':s.model,runtime:'mlx-lm',mode:s.mode,thinkingHidden:true,callerResponseFormat:'json-object',finishReason:options.finish??'stop'};
    },
  };
  return {value,messages,generated,dispatches:()=>dispatched};
}
async function draft(text='<p>Changed</p>\n',prompt='Keep a greeting in the paragraph') {
  const f=await setup();script(text);const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt});
  assert.equal(task.status,'review_ready',JSON.stringify(task.error));return {...f,task};
}
async function persistent(f:Awaited<ReturnType<typeof draft>>) {
  return Promise.all([path.join(f.root,'coding/store.json'),path.join(f.root,'coding/audit.log'),path.join(f.root,'permissions/store.json'),path.join(f.root,sessions.agentSessionFile),config.configFilePath(),path.join(f.repo,'index.html')].map(file=>fs.readFile(file)));
}
const review=(f:Awaited<ReturnType<typeof draft>>,p:ReturnType<typeof provider>,signal=new AbortController().signal)=>runCodingReview(f.task.id,selection,p.value,signal);
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});

test('owner-backed draft yields identity-bound advisory finding and no-findings without writes or live model calls',async t=>{
 const f=await draft(),before=await persistent(f),modelCalls=calls.length,p=provider();
 for(const name of ['mkdir','writeFile','rename','unlink','rm'] as const)t.mock.method(fs,name,async()=>{throw new Error('Reviewer attempted write');});
 const open=fs.open.bind(fs);t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
   if(typeof args[1]==='string'&&/[wa+]/.test(args[1]) || typeof args[1]==='number'&&(args[1]&3)!==0)throw new Error('Reviewer opened writer');return open(...args);
 });
 const result=await review(f,p),input=await coding.buildCodingReviewInput(f.task.id);
 assert.equal(result.identity.taskId,f.task.id);assert.equal(result.identity.projectId,f.project.id);
 assert.deepEqual(result.identity.submission,input.identity.submission);assert.equal(result.identity.candidate.contentDigest,input.contentDigest);
 assert.equal(result.identity.candidate.bindingDigest,input.identity.binding.digest);assert.equal(result.findings.length,1);
 assert.equal(result.kind,'coding-review-advisory');assert.equal(result.evidenceSufficiency.meaningfulTests,'unverified');
 assert.equal(result.evidenceSufficiency.finalCandidateApplicability,'unverified');assert.equal(result.findings[0].validation,'references_valid_only');
 assert.equal(Object.hasOwn(result,'pass'),false);assert.ok(Object.isFrozen(result));
 const payload=JSON.parse(p.messages[0][1].content);assert.equal(payload.request,f.task.prompt);
 assert.equal(payload.files[0].before.text,'<p>before</p>\n');assert.equal(payload.files[0].after.text,'<p>Changed</p>\n');
 for(const secret of [f.root,f.repo,f.task.worktreePath!,'scopedBinding','permission','dataRoot'])assert.equal(JSON.stringify(payload).includes(secret),false,secret);
 const empty=await review(f,provider({text:'{"version":1,"findings":[]}'}));assert.equal(empty.outcome,'no_findings');assert.match(empty.limitation,/not.*PASS/i);
 assert.deepEqual(await persistent(f),before);assert.equal(calls.length,modelCalls);
 console.log('SCRIPTED_REVIEW_SAMPLE '+JSON.stringify(result));
});

test('closed output rejects malformed, duplicate, truncated and invalid references; exact before/after/evidence references work',async()=>{
 const f=await draft();
 const valid={...finding,location:{path:'index.html',side:'before',line:1},evidence:[{source:'checks',index:0}]};
 assert.equal((await review(f,provider({text:JSON.stringify({version:1,findings:[valid]})}))).findings.length,1);
 for(const text of ['{','{"version":1,"version":1,"findings":[]}',JSON.stringify({version:1,findings:[],taskId:'forged'}),
  ...[{...finding,location:{path:'../index.html',side:'after',line:1}},{...finding,location:{path:'index.html',side:'after',line:2}},
  {...finding,location:{path:'index.html',side:'missing',line:1}},{...finding,evidence:[{source:'runs',index:0}]},
  {...finding,evidence:[{source:'checks',index:0},{source:'checks',index:0}]},{...finding,severity:'PASS'}].map(x=>JSON.stringify({version:1,findings:[x]})),
  JSON.stringify({version:1,findings:[finding,finding]}),' '.repeat(17000),JSON.stringify({version:1,findings:[{...finding,explanation:'x'.repeat(2000)}]})]) {
   await assert.rejects(review(f,provider({text})),/INVALID|reference|output|finding|JSON/i);
 }
 await assert.rejects(review(f,provider({finish:'length'})),/truncat|finish/i);
 await assert.rejects(review(f,provider({wrong:true})),/provider|identity/i);
 await assert.rejects(review(f,provider({omitHooks:true})),/dispatch|observation/i);
});

test('oversized byte or token input refuses without truncation or retry',async()=>{
 const f=await draft(),p=provider({tokens:32768});await assert.rejects(review(f,p),/context|token/i);assert.equal(p.dispatches(),0);assert.equal(p.messages.length,1);
 const large=await draft('<p>'+ 'x'.repeat(40000)+'</p>\n');const q=provider();await assert.rejects(review(large,q),/byte|bound/i);assert.equal(q.dispatches(),0);assert.equal(q.messages.length,0);
});

test('cancellation, source/evidence drift and revocation while response is pending cannot return a current report',async()=>{
 for(const mutation of ['cancel','source','evidence','revoke','provider','head'] as const){
  const f=await draft(),controller=new AbortController();let release!:()=>void,entered!:()=>void;
  const ready=new Promise<void>(r=>{entered=r;}),wait=new Promise<void>(r=>{release=r;});
  const p=provider({pending:async()=>{entered();await wait;}}),pending=review(f,p,controller.signal);await ready;
  if(mutation==='cancel')controller.abort();
  if(mutation==='source')await fs.writeFile(path.join(f.task.worktreePath!,'index.html'),'<p>Other bytes</p>\n');
  if(mutation==='evidence'){const file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));store.tasks.find((x:{id:string})=>x.id===f.task.id).evidence[0].detail+=' drift';await fs.writeFile(file,JSON.stringify(store));}
  if(mutation==='revoke')await permissions.revokeProject(f.project.id);
  if(mutation==='provider'){const status=p.value.status();p.value.status=()=>({...status,loaded:false});}
  if(mutation==='head')await git(f.repo,'commit','--allow-empty','-m','synthetic drift');
  const before=await persistent(f);release();await assert.rejects(pending);assert.deepEqual(await persistent(f),before);
 }
});

test('owner and provider checks run again before dispatch',async()=>{
 const f=await draft(),p=provider({before:async()=>{await fs.writeFile(path.join(f.task.worktreePath!,'index.html'),'<p>Drift before dispatch</p>\n');}});
 await assert.rejects(review(f,p),/changed|differs|stale/i);assert.equal(p.dispatches(),0);
 const g=await draft(),controller=new AbortController();controller.abort();const q=provider();await assert.rejects(review(g,q,controller.signal));assert.equal(q.messages.length,0);
});


test('a real conversation successor supersedes a pending review',async()=>{
 const f=await setup(),{chat,turn}=await import('./managedAutoSave.fixture.js'),conversations=await import('./conversations.js');
 const id=await chat('reviewer-consumer');let w=(await conversations.loadWorkspace('user')).workspace;
 const rows=structuredClone(w.conversations);rows.find(c=>c.id===id)!.messages.push({id:'associate',role:'user',content:'Select project',createdAt:Date.now()});
 w=await conversations.saveWorkspace('user',rows,id,w.revision);
 await conversations.associateConversationCodingProject({access:'user',conversationId:id,userMessageId:'associate',requestId:'associate',expectedRevision:w.revision},f.project.id);
 const first=await turn(id,'review-first',f.project);script('<p>First</p>\n');
 const task=await coding.submitConversationCodingTask(first.issued.reservation,false);assert.equal(task.status,'review_ready');
 let release!:()=>void,entered!:()=>void;const ready=new Promise<void>(r=>{entered=r;}),wait=new Promise<void>(r=>{release=r;});
 const p=provider({pending:async()=>{entered();await wait;}}),pending=runCodingReview(task.id,selection,p.value,new AbortController().signal);await ready;
 const next=await turn(id,'review-second',f.project);script('<p>Second</p>\n');
 const successor=await coding.submitConversationCodingTask(next.issued.reservation,false);assert.equal(successor.status,'review_ready');
 const file=path.join(f.root,'coding/store.json'),before=await fs.readFile(file);release();await assert.rejects(pending,/superseded|head/i);assert.deepEqual(await fs.readFile(file),before);
});


test('captured private paths are refused rather than redacted into a partial request',async()=>{
 const f=await draft();const file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 store.tasks.find((x:{id:string})=>x.id===f.task.id).evidence[0].detail=f.task.worktreePath!;
 await fs.writeFile(file,JSON.stringify(store));const before=await persistent(f),p=provider();
 await assert.rejects(review(f,p),/PRIVATE_PATH/);assert.equal(p.messages.length,0);assert.equal(p.dispatches(),0);assert.deepEqual(await persistent(f),before);
});


test('Run3 F1: only declared evidence reaches both provider calls; owner evidence remains exact',async()=>{
 const f=await draft(),file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 const record=store.tasks.find((x:{id:string})=>x.id===f.task.id).evidence[0];
 Object.assign(record,{permission:{secret:'synthetic-permission'},configuration:{path:'synthetic-private-config'},index:999,outcome:'forged'});
 await fs.writeFile(file,JSON.stringify(store));const before=await persistent(f),input=await coding.buildCodingReviewInput(f.task.id),p=provider();
 await review(f,p);assert.equal(p.messages.length,1);assert.equal(p.generated.length,1);
 for(const messages of [...p.messages,...p.generated]){
  const checks=JSON.parse(messages[1].content).evidence.checks;
  assert.deepEqual(checks[0],{index:0,label:record.label,ok:record.ok,detail:record.detail,outcome:record.ok?'recorded_ok':'recorded_not_ok'});
  assert.equal(JSON.stringify(messages).includes('synthetic-permission'),false);assert.equal(JSON.stringify(messages).includes('synthetic-private-config'),false);
 }
 assert.deepEqual((await coding.buildCodingReviewInput(f.task.id)).evidence,input.evidence);
 assert.deepEqual(await persistent(f),before);
});

test('Run3 F2: ordinary and JSON-escaped roots in nested permitted evidence refuse before either provider call',async t=>{
 for(const suffix of ['ordinary-','quo"ted-','back\\slash-'])await t.test(suffix,async t=>{
  const mkdtemp=fs.mkdtemp.bind(fs);
  t.mock.method(fs,'mkdtemp',((prefix:string)=>mkdtemp(prefix+suffix)) as typeof fs.mkdtemp);
  const f=await draft(),file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
  assert.ok(f.root.includes(suffix));
  store.tasks.find((x:{id:string})=>x.id===f.task.id).evidence[0].detail='Nested evidence at '+f.root+'/private.txt';
  await fs.writeFile(file,JSON.stringify(store));const before=await persistent(f),p=provider();
  await assert.rejects(review(f,p),/PRIVATE_PATH/);
  assert.equal(p.messages.length,0);assert.equal(p.generated.length,0);assert.equal(p.dispatches(),0);
  assert.deepEqual(await persistent(f),before);
 });
});

test('Run3 F3: severity must be a literal enum string, never coerced',async t=>{
 const f=await draft();
 for(const severity of [['high'],[['high']],{},null])await t.test(JSON.stringify(severity),async()=>{
  const p=provider({text:JSON.stringify({version:1,findings:[{...finding,severity}]})});
  await assert.rejects(review(f,p),/REVIEW_SEVERITY/);
 });
 for(const severity of ['low','medium','high']){
  const result=await review(f,provider({text:JSON.stringify({version:1,findings:[{...finding,severity}]})}));
  assert.equal(result.findings[0].severity,severity);
 }
});
