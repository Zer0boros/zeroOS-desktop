/** Actual product HTTP dispatch, Supervisor barrier and native retirement. */
import fs from 'node:fs/promises';import assert from 'node:assert/strict';import {mock} from 'node:test';import {createServer} from 'node:http';
const root=process.argv[2],mode=process.argv[3];assert.match(root,/nf7-frontier-/);
await fs.mkdir(root+'/.zeroos',{recursive:true});await fs.writeFile(root+'/.zeroos/config.json',JSON.stringify({dataRoot:root,layoutVersion:1}));
if(mode.startsWith('full')){const provider=await import('./modelProvider.js');const status={state:'ready',loaded:true,model:'synthetic',runtime:'mlx-lm',reasoningAvailable:true};for(const method of ['start','load'] as const)mock.method(provider.localMlxProvider,method,async()=>{status.state='ready';status.loaded=true;return status;});mock.method(provider.localMlxProvider,'stop',async()=>{status.state='stopped';status.loaded=false;return status;});mock.method(provider.localMlxProvider,'status',()=>status);}
let faultHit=false,activeWriteStage:string|null=null;
if(mode.startsWith('fault:')&&mode.endsWith('-rename')){const rename=fs.rename.bind(fs);mock.method(fs,'rename',async(from:Parameters<typeof fs.rename>[0],to:Parameters<typeof fs.rename>[1])=>{await rename(from,to);if(!faultHit&&activeWriteStage&&mode==='fault:'+activeWriteStage+'-rename'&&String(to).startsWith(root+'/')){faultHit=true;throw Error('NF7_RECOVERY_AFTER_RENAME');}});}
if(mode.startsWith('fault:')||mode.startsWith('crash:')){const io=await import('./lifecycleStoreIO.js'),fault=mode.slice(6);mock.module(new URL('./lifecycleStoreIO.ts',import.meta.url).href,{namedExports:{...io,durableWrite:async(r:string,rel:string,bytes:string)=>{let v:any;try{v=JSON.parse(bytes);}catch{v=null;}const stage=rel==='permissions/store.json'?(v.callerDecisions.length?'decision':'prune'):rel==='coding/store.json'?(v.caller.settlements?.length?'settlement':v.caller.access.some((a:any)=>a.ackDigest)?'ack':null):null;activeWriteStage=stage;const hit=!faultHit&&stage&&fault.startsWith(stage+'-');if(hit&&fault.endsWith('before')){faultHit=true;throw Error('NF7_RECOVERY_WRITE_FAULT');}await io.durableWrite(r,rel,bytes);if(hit&&!mode.endsWith('-rename')){faultHit=true;if(mode.startsWith('crash:'))process.exit(73);throw Error('NF7_RECOVERY_WRITE_FAULT');}}}});}
const {fileHash}=await import('./codingCheckRunner.js');await(await import('./codingWorkspaceRecoveryObservation.js')).initializeWorkspaceRecoveryObserver({path:process.env.ZEROOS_DJOB_HELPER!,sha256:await fileHash(process.env.ZEROOS_DJOB_HELPER!)});
if(mode==='shape:stopped'){
 const c=JSON.parse(await fs.readFile(root+'/coding/store.json','utf8')),r=JSON.parse(await fs.readFile(root+'/agent-sessions/store.json','utf8')),e=c.caller.executions[0];
 assert.equal(e.outcome,'awaiting_access');e.outcome='stopped';e.publication.proposedOutcome='stopped';e.publication.proposalSha=(await import('./codingCallerForms.js')).callerProposalSha(e);r.sessions[0].terminalResult.outcome='stopped';r.sessions[0].terminalResult.codingProposalSha=e.publication.proposalSha;e.publication.runtimeTerminalSha=(await import('./callerContracts.js')).callerHash(r.sessions[0].terminalResult);
 await fs.writeFile(root+'/coding/store.json',JSON.stringify(c));await fs.writeFile(root+'/agent-sessions/store.json',JSON.stringify(r));
}
const coding=await import('./codingAgent.js'),{callerHash}=await import('./callerContracts.js'),supervisor=await import('./supervisor.js'),{handle}=await import('./routes/codingProductActions.js'),{dispatchRoutes}=await import('./routes/dispatch.js');
if(mode.startsWith('full')){
  // Match the isolated runtimePreflightSupervisor setup. Never load the Mac's models here.
  const {REQUIRED_PACKAGES}=await import('./runtimePreflight.js');
  const path=await import('node:path');

  // Keep the actual filesystem checks. Inject only the interpreter result, so the
  // isolated fixture needs neither a nested sandbox nor a host Python installation.
  const version = "3.12";
  const dir = path.join(root, "ZeroOS/runtime/mlx"); await fs.mkdir(path.join(dir, "bin"), { recursive: true });
  const python = path.join(dir, "bin/python");
  await fs.writeFile(python, "#!/bin/sh\nexit 99\n", { mode: 0o700 });
  await fs.writeFile(path.join(dir, "pyvenv.cfg"), `version = ${version}\n`);
  supervisor.setRuntimePreflightDepsForTests({
    runProbe: async (target, _args, options) => {
      assert.equal(target, python);
      assert.equal(options.cwd, dir);
      return { kind: "ok", stdout: JSON.stringify({ v: [3, 12], venv: true, missing: [] }) };
    },
  });
  const site = path.join(dir, `lib/python${version}/site-packages`);
  for (const pkg of REQUIRED_PACKAGES) { await fs.mkdir(path.join(site, pkg), { recursive: true }); await fs.writeFile(path.join(site, pkg, "__init__.py"), ""); }
}
assert.equal(supervisor.canAcceptAIRequests(),false);const before=await coding.readCodingWorkspaceStore(root),e=before.caller!.executions[0];assert.notEqual(before.recoverySlots![0].producer.pid,process.pid);
const sources=(c:typeof before)=>callerHash({e:c.caller!.executions,threads:c.threads,reservations:c.reservations,slots:c.recoverySlots,writes:c.writes,checks:c.caller!.checkJobs,resources:c.caller!.resources,evidence:c.caller!.evidence,access:c.caller!.access.map(a=>{const v={...a};for(const k of ['state','decisionRef','ackDigest'])Reflect.deleteProperty(v,k);return v;})});const hash=sources(before),runtime=await fs.readFile(root+'/agent-sessions/store.json');
const interruptedMarker=mode==='resume-interrupted'?await fs.readFile((await import('./stateIntegrity.js')).sessionMarkerPath()):null;
const secret='synthetic-NF7-owner',server=createServer(async(req,res)=>{try{await dispatchRoutes({req,res,url:new URL(req.url!,'http://localhost'),sessionSecret:secret,sendJson:(_r,status,body)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));},readJson:async()=>({}),streamUpload:async()=>{throw Error('unused');}},[handle]);}catch(error){res.writeHead(500);res.end(JSON.stringify({error:String(error)}));}});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as import('node:net').AddressInfo).port;
async function post(suffix:string,body:unknown,credential=secret){const res=await fetch('http://127.0.0.1:'+port+'/coding/product/recovery/'+suffix,{method:'POST',headers:{'content-type':'application/json','x-zeroos-session':credential},body:JSON.stringify(body)});return{status:res.status,body:await res.json() as any};}
try{
 if(mode==='full-recovery'){await(await import('./stateIntegrity.js')).markSessionRunning('synthetic interrupted producer');supervisor.start();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'recovery');}
 if(mode==='full-startup_failed'){await fs.writeFile(root+'/.zeroos/config.json','{"dataRoot":0}');supervisor.start();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'startup_failed');await fs.writeFile(root+'/.zeroos/config.json',JSON.stringify({dataRoot:root,layoutVersion:1}));}
 const input={kind:'caller',targetId:e.id,consent:true};
 const {ordinaryOperations}=await import('./ordinaryOperations.js');if(supervisor.status().lifecycle==='off'){const lease=ordinaryOperations.acquire()!;assert.ok(lease);const workspace=await import('./codingWorkspace.js');workspace.retainWorkspaceLease(lease);assert.equal((await post('check',input)).status,409);workspace.releaseWorkspaceLease(lease);lease.release();}else assert.equal(ordinaryOperations.acquire(),null);
 const releaseRoot=(await import('./dataRoot.js')).beginDataRootTransition()!;assert.ok(releaseRoot);assert.equal((await post('check',input)).status,409);releaseRoot();assert.equal((await post('check',input,'foreign')).status,401);
 if(mode==='negative'){
  const original=await Promise.all(['coding','agent-sessions','permissions'].map(n=>fs.readFile(root+'/'+n+'/store.json','utf8')));
  const cases:Array<[string,(c:any,r:any,p:any)=>void]>=[
   ['execution',(c)=>{c.caller.access[0].executionId='ce_00000000-0000-0000-0000-000000000000';}],
   ['thread',(c)=>{c.caller.access[0].threadId='wt_00000000-0000-0000-0000-000000000000';}],
   ['turn',(c)=>{c.caller.access[0].turnId='wu_00000000-0000-0000-0000-000000000000';}],
   ['session',(c)=>{c.caller.executions[0].sessionId='as_00000000-0000-0000-0000-000000000000';}],
   ['incarnation',(_c,r)=>{r.sessions[0].incarnation='ai_00000000-0000-0000-0000-000000000000';}],
   ['request-digest',(c)=>{c.caller.access[0].requestDigest='0'.repeat(64);}],
   ['target-digest',(c)=>{c.caller.access[0].target.relative='wrong';}],
   ['request-sha',(_c,r)=>{r.sessions[0].calls[0].requestSha='0'.repeat(64);}],
   ['call-id',(_c,r)=>{r.sessions[0].calls[0].id='ac_00000000-0000-0000-0000-000000000000';}],
   ['family',(_c,r)=>{r.sessions[0].calls[0].family='READ';}],
   ['operation',(_c,r)=>{r.sessions[0].calls[0].operation='other';}],
   ['owner',(_c,r)=>{r.sessions[0].calls[0].requestRef.owner='runtime';}],
   ['authority',(_c,r)=>{r.sessions[0].calls[0].authorityRef.sha256='0'.repeat(64);}],
   ['generation',(_c,r)=>{r.sessions[0].calls[0].generationId='gg_00000000-0000-0000-0000-000000000000';}],
   ['token',(_c,r)=>{r.sessions[0].calls[0].token='';}],
   ['confirmed-result',(_c,r)=>{const call=r.sessions[0].calls[0];if(call.settlement==='confirmed'){call.resultRef={owner:'coding',id:'0'.repeat(64),sha256:'0'.repeat(64)};call.resultSha='0'.repeat(64);}else call.settlement='unknown';}],
   ['attempted',(_c,r)=>{r.sessions[0].calls[0].dispatch='attempted';}],
   ['missing-runtime-call',(_c,r)=>{r.sessions[0].calls=[];}],
   ['duplicate-proposal',(c)=>{c.caller.access.push(c.caller.access[0]);}],
   ['completed',(c)=>{c.caller.executions[0].outcome='completed';}],
   ['root',(_c,r)=>{r.sessions[0].origin.dataRoot.ino++;}],
   ['observer-profile',(c)=>{c.recoverySlots[0].observer.sha256='0'.repeat(64);}],
   ['observer-missing',(c)=>{c.recoverySlots[0].observer.path='/private/tmp/nf7-no-observer';}],
   ['conflicting-decision',(_c,_r,p)=>{p.callerDecisions=[{bad:true}];}],
  ];
  const expiry=await import('./codingWorkspaceExpiryForms.js');cases.push(['expiry',(c)=>{c.threadExpiry={operationId:'00000000-0000-0000-0000-000000000001',principal:'local-owner',at:1,threadId:c.threads[0].id,revision:c.threads[0].revision,root:c.workspaces[0].root,codeSha:expiry.expiryCodingDigest(c),runtimeBefore:null,runtimeAfter:null,peSha:'0'.repeat(64),artifacts:[],handoffs:[],helper:null};}]);
  const self=await(await import('./codingWorkspaceRecoveryObservation.js')).workspaceRecoveryProducer();cases.push(['live-producer-no-handle',(c)=>{c.recoverySlots[0].producer=self;}]);
  for(const[name,change]of cases){const[c,r,p]=original.map(b=>JSON.parse(b));change(c,r,p);const modified=[c,r,p].map(v=>JSON.stringify(v));for(const[i,n]of ['coding','agent-sessions','permissions'].entries())await fs.writeFile(root+'/'+n+'/store.json',modified[i]);const response=await post('check',input);assert.equal(response.status,409,name+': '+JSON.stringify(response));for(const[i,n]of ['coding','agent-sessions','permissions'].entries()){assert.equal(await fs.readFile(root+'/'+n+'/store.json','utf8'),modified[i],name);await fs.writeFile(root+'/'+n+'/store.json',original[i]);}console.log(JSON.stringify({negative:name,refused:true,unchanged:true}));}
  const kill=mock.method(process,'kill',()=>{throw Object.assign(new Error('denied'),{code:'EPERM'});});assert.equal((await post('check',input)).status,409);kill.mock.restore();
  console.log(JSON.stringify({negative:'EPERM-is-not-retirement',refused:true}));
 }
 if(mode.startsWith('drift:')){
  const kind=mode.slice(6),a=before.caller!.access[0],target=a.target.rootIdentity.path+'/'+a.target.relative;
  if(kind==='replaced'){await fs.writeFile(target+'.new','replacement');await fs.rename(target+'.new',target);}
  if(kind==='deleted')await fs.unlink(target);
  if(kind==='parent'){const parent=target.slice(0,target.lastIndexOf('/'));await fs.rename(parent,parent+'-old');await fs.mkdir(parent);}
  if(kind==='created')await fs.writeFile(target,'created after proposal');
  if(kind==='revision'||kind==='revoked'){const pe=await import('./permissions.js'),state=await pe.readCallerPermissions(root);await pe.revokeCallerGrant(root,before.workspaces[0].id,kind==='revoked'?state.callerDecisions![0].grantRef!.id:state.callerGrants![0].id);}
 }
 const grantsBefore=JSON.parse(await fs.readFile(root+'/permissions/store.json','utf8')).callerGrants;
 const needsAccess=before.caller!.access.some(a=>a.state==='pending'||a.ackDigest===null)||JSON.parse((await fs.readFile(root+'/permissions/store.json')).toString()).callerDecisions.length>0;
 if(needsAccess){
  const review=await post('check',input);assert.equal(review.status,200,JSON.stringify(review));const currentPE=JSON.parse((await fs.readFile(root+'/permissions/store.json')).toString());const accessAction=currentPE.callerDecisions.length?'complete_access':'decline_access';assert.deepEqual(review.body.data.actions,[accessAction]);
  const request={reviewId:review.body.data.reviewId,action:accessAction,idempotencyId:'explicit-access-resolution',consent:true};assert.equal((await post('confirm',{...request,action:'accept'})).status,400);assert.equal((await post('confirm',request,'foreign')).status,401);const result=await post('confirm',request);if(mode.startsWith('fault:')){assert.equal(result.status,409,JSON.stringify(result));assert.equal(faultHit,true);assert.equal(sources(await coding.readCodingWorkspaceStore(root)),hash);assert.deepEqual(await fs.readFile(root+'/agent-sessions/store.json'),runtime);console.log(JSON.stringify({mode,expectedWriteRefusal:true,sourceUnchanged:true}));process.exit(0);}assert.equal(result.status,200,JSON.stringify(result));
  assert.equal((await post('confirm',request)).body.data.duplicate,true);
  assert.equal((await coding.readCodingWorkspaceStore(root)).caller!.settlements?.length??0,0);
 }
 if(!(e.phase==='terminal'&&e.publication.acknowledged&&e.reservedCapacity.released)){
  const next=await post('check',input);assert.equal(next.status,200,JSON.stringify(next));assert.deepEqual(next.body.data.actions,['settle_inert']);const settled=await post('confirm',{reviewId:next.body.data.reviewId,action:'settle_inert',idempotencyId:'explicit-separate-settlement',consent:true});assert.equal(settled.status,200,JSON.stringify(settled));
 }
 assert.deepEqual(JSON.parse(await fs.readFile(root+'/permissions/store.json','utf8')).callerGrants,grantsBefore);assert.equal(sources(await coding.readCodingWorkspaceStore(root)),hash);assert.deepEqual(await fs.readFile(root+'/agent-sessions/store.json'),runtime);await(await import('./codingCallerFoundation.js')).validateCallerFoundation(root,true);
 // An already settled execution needs no confirmation. A read-only check owns no running marker.
 const lifecycle=await import('./stateIntegrity.js');
 if(!needsAccess&&e.phase==='terminal'&&e.publication.acknowledged&&e.reservedCapacity.released){
  assert.equal(lifecycle.hasUnsealedCurrentSession(),false);
  await lifecycle.markSessionRunning('Begin synthetic capture after read-only incident check');
 }
 if(interruptedMarker){
  // Completing a prior session's incident never grants this process authority to seal that session.
  assert.equal(lifecycle.hasUnsealedCurrentSession(),false);
  await assert.rejects(lifecycle.markCleanShutdown('foreign session must stay dirty'),/ownership changed/);
  assert.deepEqual(await fs.readFile(lifecycle.sessionMarkerPath()),interruptedMarker);
  assert.equal((await lifecycle.inspectPreviousSession()).kind,'dirty');
 }else await lifecycle.markCleanShutdown('NF7 actual product recovery');
 for(const dir of ['assets','biovault','continuity','conversations','deployment','knowledge','library','memory','projects'])await fs.mkdir(root+'/'+dir,{recursive:true});
 await fs.writeFile(root+'/.zeroos-root','');await fs.writeFile(root+'/.zeroos-root.json',JSON.stringify({product:'zeroOS',layoutVersion:1,createdAt:'2026-10-07T00:00:00Z'}));await fs.writeFile(root+'/conversations/admin.json',JSON.stringify({schemaVersion:1,revision:0,access:'admin',currentId:'',conversations:[],savedAt:1}));await fs.writeFile(root+'/memory/memories.json',JSON.stringify({schemaVersion:1,memories:[],savedAt:1}));
 const captured=await(await import('./backupCapture.js')).captureDataRoot(root,{temporaryRoot:root+'-capture'});for(const folder of ['coding','permissions','agent-sessions'])assert.deepEqual(await fs.readFile(captured.dataRoot+'/'+folder+'/store.json'),await fs.readFile(root+'/'+folder+'/store.json'));await captured.cleanup();
 if(mode.startsWith('full')){
  if(supervisor.status().lifecycle==='recovery'){
   assert.equal(supervisor.pendingStartAfterRecovery(),true);
   await supervisor.recover();
  }else supervisor.start();
 assert.equal((await post('check',input)).status,409);await supervisor.waitForCurrentTransition();assert.equal(supervisor.canAcceptAIRequests(),true,JSON.stringify(supervisor.status()));assert.equal((await post('check',input)).status,409);
  let generations=0,counters=0;const selection=e.selection;
  const provider:import('./codingCaller.js').CallerProvider={id:selection.provider,status:()=>({loaded:true,state:'ready',model:selection.model,runtime:selection.runtime} as import('./mlxRuntime.js').AIRuntimeStatus),countCallerTokens:async()=>{counters++;return{promptTokens:10,contextWindowTokens:10000};},generateCaller:async(messages,tuple,_signal,hooks)=>{hooks.inspectWire(JSON.stringify(messages));await hooks.contextAdmission.beforeDispatch();await hooks.beforeDispatch();generations++;return{ok:true,provider:tuple.provider,model:tuple.model,runtime:'mlx-lm',mode:tuple.mode,thinkingHidden:true,text:JSON.stringify({kind:'zer0.caller-response',version:1,type:'FINAL',text:'New explicit Continue only',evidenceIds:[]})};}};
  const backend=(await import('./codingCaller.js')).createCodingCallerBackend(root,provider,{writer:{path:process.env.ZEROOS_WORKSPACE_TEST_WRITER!,sha256:await fileHash(process.env.ZEROOS_WORKSPACE_TEST_WRITER!)},check:{} as never}),c=await coding.readCodingWorkspaceStore(root);
  assert.equal(generations+counters,0);const next=await backend.continue({threadId:e.threadId,expectedRevision:c.threads[0].revision,idempotencyId:'explicit-M9-continue',requestText:'Explicit new work',selection,grantIds:JSON.parse(runtime.toString()).sessions[0].envelope.capabilities[0].maximum.grants.map((g:any)=>g.grant.id),priorEvidenceIds:[],previousExecutionId:e.id});assert.equal(next.duplicate,false);if(next.duplicate)throw Error('duplicate');assert.equal((await backend.wait(next.executionId)).outcome,'completed');assert.equal(generations,1);assert.equal(counters,1);assert.deepEqual((await coding.readCodingWorkspaceStore(root)).caller!.executions[0],e);
  supervisor.stop();assert.equal((await post('check',input)).status,409);await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off',JSON.stringify(supervisor.status()));
 }
 console.log(JSON.stringify({mode,actualHTTP:true,actualSupervisor:true,sourcesUnchanged:true,clean:!interruptedMarker}));
}finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
