import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { mock } from 'node:test';
import * as baseForms from './codingWorkspaceForms.js';
const r19=process.env.ZEROOS_R19_PROOF;
const WORKSPACE_LIMITS={...baseForms.WORKSPACE_LIMITS,canonicalBytes:Number(baseForms.WORKSPACE_LIMITS.canonicalBytes)};
if(r19)mock.module(new URL('./codingWorkspaceForms.ts',import.meta.url).href,{namedExports:{...baseForms,WORKSPACE_LIMITS}});
const { fixture, workspace, supervisor, coding, sessions, integrity, config, permissions, ordinary, fs, path, home }=await import('./codingWorkspaceLifecycle.fixture.js');
const { workspaceHash, workspaceRecoveryHeadroom }=await import('./codingWorkspaceForms.js');
const { dispatchRoutes } = await import('./routes/dispatch.js');
const { handle: handleCoding } = await import('./routes/coding.js');
import { validateLocalRequest, validateSessionCredential } from './requestGuard.js';
const mode = process.argv[2];
// Inject a second, path-specific cleanup failure for the crash residue cases.
function interruptTempCleanup(temp:string){
 if(process.env.ZEROOS_TEST_RETAIN_TEMP!=='1')return;
 const remove=fs.rm.bind(fs),unlink=fs.unlink.bind(fs);
 const fail=()=>{throw Object.assign(new Error('Synthetic cleanup interruption'),{code:'EIO'});};
 mock.method(fs,'rm',async(...args:Parameters<typeof fs.rm>)=>String(args[0])===temp?fail():remove(...args));
 mock.method(fs,'unlink',async(...args:Parameters<typeof fs.unlink>)=>String(args[0])===temp?fail():unlink(...args));
}
const isolation = mode==='isolate'||mode==='tempsync'&&process.env.ZEROOS_R18_ACTION==='keep_workspace_isolated';
const secret = randomBytes(32).toString('hex');
const server = http.createServer(async (req, res) => {
 const sendJson = (_res: http.ServerResponse, code: number, body: unknown) => { _res.writeHead(code, {'content-type':'application/json'}); _res.end(JSON.stringify(body)); };
 if (!validateLocalRequest(req.headers, `127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`).ok || !validateSessionCredential(req.headers, secret).ok) return sendJson(res, 401, {ok:false});
 try { await dispatchRoutes({req,res,url:new URL(req.url!, 'http://127.0.0.1'),sessionSecret:secret,sendJson,readJson:async () => {let text='';for await(const b of req)text+=b;return JSON.parse(text);},streamUpload:async()=>0}, [handleCoding]); }
 catch(error) {sendJson(res,500,{error:String(error)});}
});
await new Promise<void>(r => server.listen(0,'127.0.0.1',r));
const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
const post = async (route: string, body: unknown, credential=secret) => {const response=await fetch(base+route,{method:'POST',headers:{'content-type':'application/json','x-zeroos-session':credential},body:JSON.stringify(body)});return {status:response.status,body:await response.json() as Record<string, any>};};
if (['allocation','unavailable','postpublish','coding-completed','both-completed','preauth-loss','revoked','legacy-save'].includes(mode)) {
 const f = await fixture(mode==='postpublish', 3);
 for(const name of ['assets','biovault','continuity','conversations','deployment','knowledge','library','memory','projects'])await fs.mkdir(path.join(f.root,name),{recursive:true});
 await fs.writeFile(path.join(f.root,'.zeroos-root'),'');await fs.writeFile(path.join(f.root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:1,createdAt:'2026-10-05T00:00:00Z'}));
 await fs.writeFile(path.join(f.root,'conversations/admin.json'),JSON.stringify({schemaVersion:1,revision:0,access:'admin',currentId:'',conversations:[],savedAt:1}));
 if(mode==='legacy-save')await coding.mutateCodingWorkspaceStore(f.root,store=>{
  store.projects.push({id:'r18-project',name:'synthetic closed project',path:f.folder,realPath:f.folder,allowedRoots:['target.txt'],registeredAt:1,baseBranch:'synthetic'});
  store.tasks.push({id:'r18-task',projectId:'r18-project',prompt:'closed synthetic task',targetPaths:['target.txt'],status:'cancelled',createdAt:1,updatedAt:1,evidence:[]});
 });
 const run = await workspace.beginWorkspaceTurn({ root: f.root, threadId: f.thread.id, expectedRevision: 0, idempotencyId: 'r17-old', requestText: 'old interrupted request', grantId: f.grantId, helper: f.helper,observe:async message=>{if(mode==='postpublish'&&message.type==='outcome')await emit();} });
 if (run.duplicate) throw new Error('duplicate');
 await fs.writeFile(path.join(f.folder, 'target.txt'), 'same content');
 async function emit() {
  console.log(JSON.stringify({ kind: 'R17_FRONTIER', home, api:base,credentialSha:workspaceHash(secret), ...f, turnId: run.turn.id, store: await coding.readCodingWorkspaceStore(f.root), runtime: await sessions.validateAgentSessions(f.root), marker: JSON.parse(await fs.readFile(integrity.sessionMarkerPath(), 'utf8')) }));
  setInterval(() => {}, 1000); await new Promise(() => {});
 };
 if(mode==='legacy-save') {
  const canonical=await fs.readFile(path.join(f.root,'coding/store.json')),open=fs.open.bind(fs);let fired=false;
  mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
   const handle=await open(...args);
   if(!fired&&['w','wx'].includes(String(args[1]))&&String(args[0]).startsWith(path.join(f.root,'coding/store.json.tmp-'))){fired=true;interruptTempCleanup(String(args[0]));console.log(JSON.stringify({kind:'R18_FAULT_CALL',path:String(args[0]),flags:args[1],frontier:'legacy-temp-sync-before-rename'}));mock.method(handle,'sync',async()=>{throw new Error('R18 legacy owner temp sync failure');});}
   return handle;
  });
  await assert.rejects(coding.discardTask('r18-task'),/R18 legacy owner temp sync failure/);assert.ok(fired);assert.equal(coding.workspaceRecoveryOwnerFailed(),true);assert.deepEqual(await fs.readFile(path.join(f.root,'coding/store.json')),canonical);
  assert.equal((await coding.readCodingWorkspaceStore(f.root)).tasks[0].status,'cancelled');
  const names=(await fs.readdir(path.join(f.root,'coding'))).filter(n=>n.startsWith('store.json.tmp-'));assert.equal(names.length,1);
  assert.equal(JSON.parse(await fs.readFile(path.join(f.root,'coding',names[0]),'utf8')).tasks[0].status,'discarded');
  await emit();
 }
 if (mode === 'unavailable') { await run.read('target.txt'); await fs.rename(f.folder, f.folder + '-unavailable'); await emit(); }
 if(mode==='postpublish'){const read=await run.read('target.txt');await run.edit('target.txt',read,'published before interruption');throw new Error('postpublish frontier missed');}
 if(mode==='coding-completed'||mode==='both-completed') {
  const read=await run.read('target.txt');await run.edit('target.txt',read,'published before interruption');
  const open=fs.open.bind(fs);mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
   if(String(args[0]).includes('.tmp-')) {
    const store=await coding.readCodingWorkspaceStore(f.root),runtime=await sessions.validateAgentSessions(f.root),turn=store.threads[0].turns[0],completed=runtime?.sessions.find(s=>s.id===turn.sessionId)?.lifecycle==='completed';
    if(process.env.ZEROOS_R19_RELEASE_FAIL==='1'&&mode==='both-completed'&&completed&&args[1]==='wx'&&String(args[0]).includes('/coding/')){const h=await open(...args);mock.method(h,'sync',async()=>{throw new Error('R19 required reservation release sync failure');});console.log(JSON.stringify({kind:'R19_RELEASE_FAULT',path:String(args[0]),flags:args[1],frontier:'after SESSION_COMPLETED before release rename'}));return h;}
    if(turn.state==='completed'&&store.reservations[0].state==='active'&&(mode==='coding-completed'&&!completed&&String(args[0]).includes('/agent-sessions/')||mode==='both-completed'&&completed&&String(args[0]).includes('/coding/')))await emit();
   }return open(...args);
  });if(process.env.ZEROOS_R19_RELEASE_FAIL==='1'&&mode==='both-completed'){await assert.rejects(run.complete(),/R19 required reservation release sync failure/);assert.equal(coding.workspaceRecoveryOwnerFailed(),true);await emit();}await run.complete();throw new Error('completion frontier missed');
 }
 let allocationPrepared=false;
 const open = fs.open.bind(fs);
 mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  if(mode==='preauth-loss'&&String(args[0]).startsWith(path.join(f.root,'coding/store.json.tmp-'))){const store=await coding.readCodingWorkspaceStore(f.root);if(store.recoverySlots![0].claims.length&&store.writes[0].helper===null)await emit();}
  if(['allocation','revoked'].includes(mode)&&String(args[0]).startsWith(path.join(f.root,'coding/tasks/workspace-artifacts/'))&&String(args[0]).includes('.tmp-')){const handle=await open(...args);await handle.writeFile('partial');await handle.sync();await handle.close();if(mode==='revoked'){allocationPrepared=true;await new Promise(()=>{});}else await emit();}
  return open(...args);
 });
 if(mode==='preauth-loss'){await run.create('d1/d2/new.txt','prepared but unpublished');throw new Error('claim/identity frontier missed');}
 if(mode==='revoked'){const pending=run.read('target.txt');while(!allocationPrepared)await new Promise(r=>setTimeout(r,10));await permissions.revokeWorkspaceAtRoot(f.root,(await coding.readCodingWorkspaceStore(f.root)).workspaces[0].id);void pending;await emit();}else await run.read('target.txt'); throw new Error('fault missed');
}
const evidence = JSON.parse(await fs.readFile(process.env.ZEROOS_R17_INCIDENT!, 'utf8'));
if(mode==='receipt-tampered'||mode==='receipt-missing'||mode==='unsettled-completed'){
 const copy=await fs.mkdtemp(path.join(home,'r19-receipt-copy-'));await fs.cp(evidence.root,copy,{recursive:true});const file=path.join(copy,'agent-sessions/store.json'),runtime=JSON.parse(await fs.readFile(file,'utf8')),session=runtime.sessions[0];
 if(mode==='unsettled-completed'){const codeFile=path.join(copy,'coding/store.json'),code=JSON.parse(await fs.readFile(codeFile,'utf8'));code.writes[0].helper.settled=false;await fs.writeFile(codeFile,JSON.stringify(code,null,2)+'\n');evidence.store=code;}else if(mode==='receipt-missing')session.terminalResult=null;else {session.terminalResult.sha256='f'.repeat(64);session.events.find((e:{kind:string})=>e.kind==='SESSION_COMPLETED').result.sha256='f'.repeat(64);}
 await fs.writeFile(file,JSON.stringify(runtime,null,2)+'\n');evidence.root=copy;evidence.runtime=runtime;
 console.log(JSON.stringify({kind:'R19_NEGATIVE_RECEIPT',mode,copy,original:'untouched'}));
}
await config.writeConfig({ dataRoot: evidence.root });
const observation = await import('./codingWorkspaceRecoveryObservation.js');
await observation.initializeWorkspaceRecoveryObserver(evidence.store.recoverySlots[0].observer);
if(mode==='completed-reopen'){
 supervisor.start();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'ready');
 async function inert(){const before=await fs.readFile(path.join(evidence.root,'coding/store.json')),runtime=await fs.readFile(path.join(evidence.root,'agent-sessions/store.json'));const dup=await workspace.beginWorkspaceTurn({root:evidence.root,threadId:evidence.thread.id,expectedRevision:2,idempotencyId:'r17-old',requestText:'old interrupted request',grantId:evidence.grantId,helper:evidence.helper});assert.equal(dup.duplicate,true);assert.equal(dup.turn.state,'completed');assert.deepEqual(dup.turn,evidence.store.threads[0].turns[0]);assert.deepEqual(dup.result,evidence.runtime.sessions[0].terminalResult);assert.deepEqual(await fs.readFile(path.join(evidence.root,'coding/store.json')),before);assert.deepEqual(await fs.readFile(path.join(evidence.root,'agent-sessions/store.json')),runtime);}
 await inert();supervisor.stop();await supervisor.waitForCurrentTransition();
 const temporary=await fs.mkdtemp(path.join(home,'r19-completed-restore-')),restored=path.join(temporary,'ZeroOS');await fs.cp(evidence.capture,restored,{recursive:true});const qualification=await (await import('./restoreQualification.js')).qualifyRestoredRoot({root:restored,temporaryPath:temporary,backupName:'r19-completed-synthetic',recoveryPoint:{backupSchemaVersion:'2',createdAt:'2026-10-05T00:00:00Z',includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});assert.equal(qualification.overall,'PASS',JSON.stringify(qualification));const relocation=await import('./relocationValidation.js');await relocation.validateDestination(restored,await relocation.inventory(restored));const dataRoot=await import('./dataRoot.js'),candidate=await dataRoot.inspectCandidate(restored);if(!candidate.ok)throw new Error(JSON.stringify(candidate));const adopted=await supervisor.changeDataRoot({action:'repair',path:restored,expectedConfiguredIdentity:candidate.data.configuredIdentity});assert.equal(adopted.ok,true,JSON.stringify(adopted));evidence.root=restored;supervisor.start();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'ready');await inert();supervisor.stop();await supervisor.waitForCurrentTransition();console.log(JSON.stringify({kind:'R19_COMPLETED_REOPEN',publisher:await observation.workspaceRecoveryProducer(),root:restored,qualification:qualification.overall,originalResult:'completed inert, original receipt/history, no new execution'}));await new Promise<void>((r,j)=>server.close(e=>e?j(e):r()));process.exit(0);
}
if(mode==='later') {
 supervisor.start();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'ready');
 assert.equal((await coding.readCodingWorkspaceStore(evidence.root)).resolutions![0].action,'keep_workspace_isolated');
 assert.equal((await fs.readdir(evidence.capture)).includes(path.basename(evidence.folder)),false);
 await fs.rename(evidence.folder+'-unavailable',evidence.folder);
 const registered=await workspace.registerWorkspace(evidence.root,evidence.folder),grantId=`ws_${crypto.randomUUID()}`;
 await permissions.grantWorkspaceAtRoot(evidence.root,{id:grantId,workspaceId:registered.id,root:registered.root,scopes:[{kind:'root',path:''}],operations:['read','edit','create']});
 const thread=await workspace.createWorkspaceThread(evidence.root,registered.id);
 await assert.rejects(workspace.beginWorkspaceTurn({root:evidence.root,threadId:thread.id,expectedRevision:0,idempotencyId:'reregistered',requestText:'still blocked',grantId,helper:evidence.helper}),/unresolved\/active|isolated/);
 if(process.env.ZEROOS_R18_VALIDATE==='1'){const nested=path.join(evidence.folder,'nested-overlap');await fs.mkdir(nested);const overlap=await workspace.registerWorkspace(evidence.root,nested),overlapGrant=`ws_${crypto.randomUUID()}`;await permissions.grantWorkspaceAtRoot(evidence.root,{id:overlapGrant,workspaceId:overlap.id,root:overlap.root,scopes:[{kind:'root',path:''}],operations:['read']});const overlapThread=await workspace.createWorkspaceThread(evidence.root,overlap.id);await assert.rejects(workspace.beginWorkspaceTurn({root:evidence.root,threadId:overlapThread.id,expectedRevision:0,idempotencyId:'nested-isolated',requestText:'overlap stays blocked',grantId:overlapGrant,helper:evidence.helper}),/unresolved\/active|isolated/);}
 supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');
 const temporary=await fs.mkdtemp(path.join(home,'restore-')),restored=path.join(temporary,'ZeroOS');await fs.cp(evidence.capture,restored,{recursive:true});
 const qualification=await (await import('./restoreQualification.js')).qualifyRestoredRoot({root:restored,temporaryPath:temporary,backupName:'r17-synthetic',recoveryPoint:{backupSchemaVersion:'2',createdAt:'2026-10-05T00:00:00Z',includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});
 assert.notEqual(qualification.overall,'FAIL',JSON.stringify(qualification));
 const relocation=await import('./relocationValidation.js');await relocation.validateDestination(restored,await relocation.inventory(restored));
 const dataRoot=await import('./dataRoot.js'),candidate=await dataRoot.inspectCandidate(restored);if(!candidate.ok)throw new Error(JSON.stringify(candidate));
 const adopted=await supervisor.changeDataRoot({action:'repair',path:restored,expectedConfiguredIdentity:candidate.data.configuredIdentity});assert.equal(adopted.ok,true,JSON.stringify(adopted));
 assert.equal((await coding.readCodingWorkspaceStore(restored)).resolutions![0].action,'keep_workspace_isolated');
 evidence.root=restored;
 console.log(JSON.stringify({kind:'R17_ISOLATION_RESTORE',root:restored,qualification:qualification.overall,externalBytesRestored:false}));
} else if(mode==='off-syncfail'){assert.equal(supervisor.status().lifecycle,'off');await fs.rename(evidence.folder+'-unavailable',evidence.folder);} else {supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'recovery');}

async function charge(phase:string){const store=await coding.readCodingWorkspaceStore(evidence.root),metadata=Buffer.byteLength(JSON.stringify(store,null,2)+'\n'),physical=await (await import('./codingWorkspaceRecovery.js')).workspaceCanonicalExtraBytes(evidence.root,store),artifacts=store.artifacts.reduce((n,a)=>n+a.bytes,0),headroom=workspaceRecoveryHeadroom(store),persisted=(v:unknown)=>Buffer.byteLength(JSON.stringify(v,null,2).split('\n').map(line=>'    '+line).join('\n'))+2;const expected=store.recoverySlots!.reduce((n,slot)=>{const done=store.reservations.find(r=>r.turnId===slot.turnId)?.state==='released'||store.resolutions!.filter(d=>d.turnId===slot.turnId).at(-1)?.action==='continue_from_verified_current_files';return done?n:n+65536-[slot,...store.resolutions!.filter(d=>d.turnId===slot.turnId)].reduce((sum,v)=>sum+persisted(v),0);},0);console.log(JSON.stringify({kind:'R19_CHARGE',phase,metadata,physical,artifacts,headroom,expected,total:2*metadata+physical+artifacts+headroom+4096}));return {metadata,physical,artifacts,headroom,expected,total:2*metadata+physical+artifacts+headroom+4096};}
try {
 if(mode==='receipt-missing'){const refused=await post('/coding/recovery/check',{turnId:evidence.turnId,consent:true});assert.equal(refused.status,409,JSON.stringify(refused));assert.match(refused.body.error.message,/state\/event mismatch|workspace|completion|result|receipt/i);console.log(JSON.stringify({kind:'R19_RECEIPT_REFUSAL',response:refused}));await new Promise<void>((r,j)=>server.close(e=>e?j(e):r()));process.exit(0);}
 if(r19&&['syncfail','off-syncfail'].includes(evidence.failureMode)){const original=await fs.readFile(path.join(evidence.root,'coding/store.json'));await assert.rejects(coding.mutateCodingWorkspaceStore(evidence.root,()=>{},'prospective'),/RECOVERY_CONFIRM_RETRY_REQUIRED/);assert.equal(coding.workspaceRecoveryOwnerFailed(),false);assert.deepEqual(await fs.readFile(path.join(evidence.root,'coding/store.json')),original);console.log(JSON.stringify({kind:'R19_UNSEALED_CAPACITY_REFUSAL',phase:'fresh owner before explicit retry',latch:false}));}
 const beforeCheck=r19?await charge('before Check'):undefined;
 assert.equal((await post('/coding/recovery/check',{turnId:evidence.turnId,consent:true},'wrong')).status,401);
 if(mode==='live') {const live=await post('/coding/recovery/check',{turnId:evidence.turnId,consent:true});assert.equal(live.status,409);assert.match(live.body.code,/WORKER_UNVERIFIED/);console.log(JSON.stringify({kind:'R17_LIVE_REFUSAL',api:base,credentialSha:workspaceHash(secret)}));await new Promise<void>((r,j)=>server.close(e=>e?j(e):r()));process.exit(0);}
 assert.equal((await post('/coding/recovery/check',{turnId:evidence.turnId,consent:false})).status,403);
 assert.equal((await post('/coding/recovery/check',{turnId:evidence.turnId,consent:true,arbitraryPath:'/outside'})).status,409);
 if(mode!=='off-syncfail')assert.notEqual((await post('/coding/recovery/check?extra=1',{turnId:evidence.turnId,consent:true})).status,200);
 assert.equal((await post('/coding/recovery/confirm',{ticket:crypto.randomUUID(),action:'continue_from_verified_current_files',idempotencyId:'tampered',consent:true})).status,409);
 if(mode==='resolve'){const binary=evidence.store.recoverySlots[0].observer.path,original=binary+'-trusted-retained';await fs.rename(binary,original);await fs.writeFile(binary,'corrupted fixed observer');await fs.chmod(binary,0o700);const unverified=await post('/coding/recovery/check',{turnId:evidence.turnId,consent:true});assert.equal(unverified.status,409);await fs.rename(binary,binary+'-corrupt-retained');await fs.rename(original,binary);}
 if(mode==='isolate') {
  const a=evidence.store.artifacts[0],file=path.join(evidence.root,a.relative),original=await fs.readFile(file);await fs.writeFile(file,'corrupt required content');
  const rejected=await post('/coding/recovery/check',{turnId:evidence.turnId,consent:true});assert.equal(rejected.status,409);assert.match(rejected.body.error.message,/integrity/);await fs.writeFile(file,original);
 }
 const stale=await post('/coding/recovery/check',{turnId:evidence.turnId,consent:true});assert.equal(stale.status,200,JSON.stringify(stale));
 if(!isolation) {await fs.rename(evidence.folder,evidence.folder+'-ticket-change');assert.equal((await post('/coding/recovery/confirm',{ticket:stale.body.data.ticket,action:'continue_from_verified_current_files',idempotencyId:'stale',consent:true})).status,409);await fs.rename(evidence.folder+'-ticket-change',evidence.folder);}
 const checked = await post('/coding/recovery/check',{turnId:evidence.turnId,consent:true});
 assert.equal(checked.status,200,JSON.stringify(checked));if(r19)assert.deepEqual(await charge('after Check'),beforeCheck);
 const action = isolation ? 'keep_workspace_isolated' : 'continue_from_verified_current_files';
 assert.ok(checked.body.data.actions.includes(action));
 const beforeDecisionBytes=await fs.readFile(path.join(evidence.root,'coding/store.json'));
 if(mode==='syncfail'||mode==='beforepub'||mode==='off-syncfail'||mode==='tempsync') {
  const open=fs.open.bind(fs);let fired=false;
  mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
   if(!fired&&mode==='beforepub'&&args[1]==='wx'&&String(args[0]).startsWith(path.join(evidence.root,'coding/store.json.tmp-'))){fired=true;throw new Error('R17 injected required publication failure');}
   const handle=await open(...args);
   if(!fired&&mode==='tempsync'&&args[1]==='wx'&&String(args[0]).startsWith(path.join(evidence.root,'coding/store.json.tmp-'))){fired=true;interruptTempCleanup(String(args[0]));console.log(JSON.stringify({kind:'R18_FAULT_CALL',path:String(args[0]),flags:args[1],frontier:'recovery-temp-sync-before-rename'}));mock.method(handle,'sync',async()=>{throw new Error('R18 recovery temp sync failure');});}
   if(!fired&&['syncfail','off-syncfail'].includes(mode)&&String(args[0])===path.join(evidence.root,'coding')){fired=true;mock.method(handle,'sync',async()=>{throw new Error('R17 injected parent sync failure');});}
   return handle;
  });
  const failure=await post('/coding/recovery/confirm',{ticket:checked.body.data.ticket,action,idempotencyId:mode==='off-syncfail'?'r17-later-resolution':'r17-decision',consent:true});assert.equal(failure.status,409);assert.ok(fired);if(mode==='tempsync')assert.deepEqual(await fs.readFile(path.join(evidence.root,'coding/store.json')),beforeDecisionBytes);assert.equal(coding.workspaceRecoveryOwnerFailed(),true);
  const blocked=await post('/coding/recovery/check',{turnId:evidence.turnId,consent:true});assert.equal(blocked.body.code,'OWNER_REOPEN_REQUIRED');await assert.rejects(workspace.assertWorkspaceQuiescent(evidence.root));
  if(r19){const failed=await charge('after failed Confirm');if(['syncfail','off-syncfail'].includes(mode)){assert.equal(failed.headroom,0);assert.equal(coding.workspaceRecoveryOwnerFailed(),true);await assert.rejects(coding.mutateCodingWorkspaceStore(evidence.root,()=>{},'prospective'),/required publication|OWNER_REOPEN_REQUIRED/);console.log(JSON.stringify({kind:'R19_FAILED_CAPACITY_REFUSAL',phase:'readable unsealed decision',spendable:false}));}else{assert.equal(failed.headroom,beforeCheck!.headroom);assert.equal(failed.expected,beforeCheck!.expected);}}
  const store=await coding.readCodingWorkspaceStore(evidence.root);assert.equal(store.resolutions!.length,mode==='off-syncfail'?2:mode==='syncfail'?1:0);assert.deepEqual((await sessions.validateAgentSessions(evidence.root))!.sessions[0],evidence.runtime.sessions[0]);assert.equal(JSON.parse(await fs.readFile(integrity.sessionMarkerPath(),'utf8')).state,'running');
  console.log(JSON.stringify({kind:'R17_PUBLICATION_FAILURE',mode,decisionCount:store.resolutions!.length,publisher:await observation.workspaceRecoveryProducer(),credentialSha:workspaceHash(secret),storeSha:workspaceHash(await fs.readFile(path.join(evidence.root,'coding/store.json')))}));
  const markerBytes=await fs.readFile(integrity.sessionMarkerPath());
  try {await (await import('./signalShutdown.js')).shutdownForSignal();}
  catch(error){assert.match(String(error),/Owned child group remains unverified/);assert.deepEqual(await fs.readFile(integrity.sessionMarkerPath()),markerBytes);console.log(JSON.stringify({kind:'R17_RETIREMENT_REFUSED',publisher:await observation.workspaceRecoveryProducer(),reason:'live unverified child remains; launcher must own retirement',marker:'unchanged dirty'}));setInterval(()=>{},1000);await new Promise(()=>{});}
  assert.deepEqual(await fs.readFile(integrity.sessionMarkerPath()),markerBytes);assert.equal(coding.workspaceRecoveryOwnerFailed(),true);
  console.log(JSON.stringify({kind:'R17_DIRTY_RETIREMENT',publisher:await observation.workspaceRecoveryProducer(),marker:'preserved dirty',failedWriter:'retained',newControl:(await post('/coding/recovery/check',{turnId:evidence.turnId,consent:true})).body.code}));
  await new Promise<void>((r,j)=>server.close(e=>e?j(e):r()));process.exit(0);
 }
 const confirmed = await post('/coding/recovery/confirm',{ticket:checked.body.data.ticket,action,idempotencyId:['later','off-syncfail','off-retry'].includes(mode)?'r17-later-resolution':'r17-decision',consent:true});
 assert.equal(confirmed.status,200,JSON.stringify(confirmed));
 if(r19){const measured=await charge('after Confirm');console.log(JSON.stringify({kind:'R19_RELEASE_ARITHMETIC',action,before:beforeCheck,after:measured,netChange:measured.total-beforeCheck!.total,metadataPublicationChange:2*(measured.metadata-beforeCheck!.metadata),physicalChange:measured.physical-beforeCheck!.physical,artifactChange:measured.artifacts-beforeCheck!.artifacts,headroomChange:measured.headroom-beforeCheck!.headroom}));if(r19!=='completion')assert.equal(measured.headroom,measured.expected);if(r19==='completion'||r19==='all'){const classification=confirmed.body.data.decision?.facts??confirmed.body.data.facts??(await coding.readCodingWorkspaceStore(evidence.root)).resolutions!.at(-1)!.facts;assert.equal(classification.some((row:string)=>JSON.parse(row)[0]==='completion'),action==='continue_from_verified_current_files'&&evidence.frontier==='both-completed'&&!['receipt-tampered','unsettled-completed'].includes(mode));}}
 if(mode==='receipt-tampered'||mode==='unsettled-completed'){assert.ok(!(await coding.readCodingWorkspaceStore(evidence.root)).resolutions!.at(-1)!.facts.some(row=>JSON.parse(row)[0]==='completion'));console.log(JSON.stringify({kind:'R19_TAMPERED_RECEIPT_INTERRUPTION',mode,decision:(await coding.readCodingWorkspaceStore(evidence.root)).resolutions!.at(-1)}));await new Promise<void>((r,j)=>server.close(e=>e?j(e):r()));process.exit(0);}
 const beforeRetry=r19?await charge('before inert retry'):undefined;
 const publishedInode=(await fs.stat(path.join(evidence.root,'coding/store.json'))).ino;
 assert.equal((await post('/coding/recovery/confirm',{ticket:checked.body.data.ticket,action,idempotencyId:['later','off-syncfail','off-retry'].includes(mode)?'r17-later-resolution':'r17-decision',consent:true})).status,200);
 assert.equal((await fs.stat(path.join(evidence.root,'coding/store.json'))).ino,publishedInode,'response-loss retry is inert in its already-durable owner');
 if(r19)assert.deepEqual(await charge('after inert retry'),beforeRetry);
 const store = await coding.readCodingWorkspaceStore(evidence.root);
 assert.deepEqual(store.threads[0].turns,evidence.store.threads[0].turns);assert.deepEqual(store.writes.slice(0,evidence.store.writes.length),evidence.store.writes);assert.deepEqual(store.artifacts.slice(0,evidence.store.artifacts.length),evidence.store.artifacts);assert.deepEqual(store.reservations.slice(0,evidence.store.reservations.length),evidence.store.reservations);assert.deepEqual((await sessions.validateAgentSessions(evidence.root))!.sessions[0],evidence.runtime.sessions[0]);
 assert.equal(store.resolutions!.length,['later','off-retry'].includes(mode)?2:1);if(mode==='later')assert.equal(store.resolutions![0].action,'keep_workspace_isolated');if(['retry','off-retry'].includes(mode)&&['syncfail','off-syncfail'].includes(evidence.failureMode))assert.deepEqual(await fs.readFile(path.join(evidence.root,'coding/store.json')),beforeDecisionBytes);
 // A recovery entered by Start continues that exact request. OFF-only repair must stay OFF.
 const requestedStart=mode!=='later'&&mode!=='off-syncfail';
 assert.equal(supervisor.pendingStartAfterRecovery(),requestedStart,mode);
 await supervisor.recover();await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.pendingStartAfterRecovery(),false);
 assert.equal(supervisor.status().lifecycle,requestedStart?'ready':'off',JSON.stringify(supervisor.status()));
 if(!requestedStart){supervisor.start();await supervisor.waitForCurrentTransition();}
 assert.equal(supervisor.status().lifecycle,'ready',JSON.stringify(supervisor.status()));
 if(mode==='isolate') {
  const folder=await fs.mkdtemp(path.join(home,'unrelated-')),w=await workspace.registerWorkspace(evidence.root,folder),grantId=`ws_${crypto.randomUUID()}`;
  await permissions.grantWorkspaceAtRoot(evidence.root,{id:grantId,workspaceId:w.id,root:w.root,scopes:[{kind:'root',path:''}],operations:['read','create','edit']});
  const t=await workspace.createWorkspaceThread(evidence.root,w.id),run=await workspace.beginWorkspaceTurn({root:evidence.root,threadId:t.id,expectedRevision:0,idempotencyId:'new',requestText:'unrelated',grantId,helper:evidence.helper});
  if(run.duplicate)throw new Error('duplicate');assert.equal((await run.create('new.txt','unrelated content')).state,'applied');await run.complete();
  await assert.rejects(workspace.beginWorkspaceTurn({root:evidence.root,threadId:evidence.thread.id,expectedRevision:1,idempotencyId:'blocked',requestText:'blocked',grantId:evidence.grantId,helper:evidence.helper}));
 } else {
  if(evidence.frontier==='revoked') {
   const pe=permissions.parsePermissionStore(JSON.parse(await fs.readFile(path.join(evidence.root,'permissions/store.json'),'utf8')));assert.notEqual(pe.workspaceGrants!.find(g=>g.id===evidence.grantId)!.revokedAt,null);
   await assert.rejects(workspace.beginWorkspaceTurn({root:evidence.root,threadId:evidence.thread.id,expectedRevision:1,idempotencyId:'denied-fresh',requestText:'execution remains revoked',grantId:evidence.grantId,helper:evidence.helper}),/approval/);
   const newGrant=`ws_${crypto.randomUUID()}`;await permissions.grantWorkspaceAtRoot(evidence.root,{id:newGrant,workspaceId:evidence.store.workspaces[0].id,root:evidence.store.workspaces[0].root,scopes:[{kind:'root',path:''}],operations:['read','edit']});evidence.grantId=newGrant;
  }
  const duplicate=await workspace.beginWorkspaceTurn({root:evidence.root,threadId:evidence.thread.id,expectedRevision:1,idempotencyId:'r17-old',requestText:'old interrupted request',grantId:evidence.grantId,helper:evidence.helper});assert.equal(duplicate.duplicate,true);assert.equal(duplicate.turn.state,evidence.frontier==='both-completed'?'completed':'unknown');if(evidence.frontier==='both-completed')assert.deepEqual(duplicate.turn,evidence.store.threads[0].turns[0]);
  const beforeDuplicateBytes=await fs.readFile(path.join(evidence.root,'coding/store.json')),beforeRuntimeBytes=await fs.readFile(path.join(evidence.root,'agent-sessions/store.json'));for(let n=0;n<2;n++)await workspace.beginWorkspaceTurn({root:evidence.root,threadId:evidence.thread.id,expectedRevision:1,idempotencyId:'r17-old',requestText:'old interrupted request',grantId:evidence.grantId,helper:evidence.helper});assert.deepEqual(await fs.readFile(path.join(evidence.root,'coding/store.json')),beforeDuplicateBytes);assert.deepEqual(await fs.readFile(path.join(evidence.root,'agent-sessions/store.json')),beforeRuntimeBytes);
  const savedLimit=WORKSPACE_LIMITS.canonicalBytes;if(r19==='capacity'||r19==='all')WORKSPACE_LIMITS.canonicalBytes=(await charge('before fitting fresh request')).total+80000;
  const run=await workspace.beginWorkspaceTurn({root:evidence.root,threadId:evidence.thread.id,expectedRevision:1,idempotencyId:'fresh',requestText:'fresh same content read/edit',grantId:evidence.grantId,helper:evidence.helper});if(run.duplicate)throw new Error('duplicate');
  const read=await run.read('target.txt');assert.equal(read.text,['postpublish','coding-completed','both-completed'].includes(evidence.frontier)?'published before interruption':'same content');assert.equal((await run.edit('target.txt',read,'fresh edited')).state,'applied');
  if(r19==='capacity'||r19==='all'){const fitting=await charge('fitting fresh active request'),oldSlot=evidence.store.recoverySlots[0],slotCost=Buffer.byteLength(JSON.stringify(oldSlot,null,2).split('\n').map((line:string)=>'    '+line).join('\n'))+2;assert.ok(fitting.total<=WORKSPACE_LIMITS.canonicalBytes);assert.ok(fitting.total+65536-slotCost>WORKSPACE_LIMITS.canonicalBytes,'original unused reservation would prevent this fitting request');const files=await fs.readdir(path.join(evidence.root,'coding/tasks/workspace-artifacts'));await assert.rejects(run.create('overflow.txt','z'.repeat(100000)),/capacity/);assert.deepEqual(await fs.readdir(path.join(evidence.root,'coding/tasks/workspace-artifacts')),files);assert.equal(coding.workspaceRecoveryOwnerFailed(),false);console.log(JSON.stringify({kind:'R19_FITTING_AND_OVERFLOW',syntheticLimit:WORKSPACE_LIMITS.canonicalBytes,charge:fitting,oldUnused:65536-slotCost,overflowBytes:100000,latch:false}));}
  await run.complete();WORKSPACE_LIMITS.canonicalBytes=savedLimit;
  const after=await coding.readCodingWorkspaceStore(evidence.root);if(evidence.store.artifacts.length)assert.deepEqual(after.artifacts[0].allocation,evidence.store.artifacts[0].allocation);if(['allocation','revoked'].includes(evidence.frontier)){assert.equal(after.recoverySlots![0].fulfilments[0].retained.length,1);const row=JSON.parse(after.recoverySlots![0].fulfilments[0].retained[0]);assert.equal(await fs.readFile(path.join(evidence.root,after.artifacts[0].relative+'.tmp-'+row[2]),'utf8'),'partial');}
  assert.equal(after.recoverySlots![0].fulfilments.length,['postpublish','coding-completed','both-completed','unavailable','preauth-loss','legacy-save'].includes(evidence.frontier)?0:1);
 }
 supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');assert.equal(JSON.parse(await fs.readFile(integrity.sessionMarkerPath(),'utf8')).state,'clean');
 const lease=ordinary.ordinaryOperations.acquire()!;await lease.prepare();const gate=ordinary.ordinaryOperations.beginCapture(lease)!;
 try {await gate.drain();const capture=await (await import('./backupCapture.js')).captureDataRoot(evidence.root,{temporaryRoot:home});await workspace.validateWorkspaceArtifacts(capture.dataRoot);
  if(process.env.ZEROOS_R18_VALIDATE==='1') {
   const restore=await import('./restoreQualification.js'),recoveryPoint={backupSchemaVersion:'2',createdAt:'2026-10-05T00:00:00Z',includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true};
   const qualified=await restore.qualifyRestoredRoot({root:capture.dataRoot,temporaryPath:path.dirname(capture.dataRoot),backupName:'r18-synthetic',recoveryPoint});assert.notEqual(qualified.overall,'FAIL',JSON.stringify(qualified));
   const negative=await fs.mkdtemp(path.join(home,'r18-altered-copy-')),copy=path.join(negative,'ZeroOS');await fs.cp(capture.dataRoot,copy,{recursive:true});
   const temp=(await fs.readdir(path.join(copy,'coding'))).find(n=>n.startsWith('store.json.tmp-'));
   if(process.env.ZEROOS_TEST_RETAIN_TEMP==='0'){
    assert.equal(temp,undefined);
    await fs.writeFile(path.join(copy,'coding','store.json'),'altered canonical store in negative copy');
   }else{
    assert.ok(temp);await fs.writeFile(path.join(copy,'coding',temp),'altered evidence in negative copy');
   await assert.rejects(workspace.validateWorkspaceArtifacts(copy),/Workspace retained publication evidence changed/);
   }
   const rejected=await restore.qualifyRestoredRoot({root:copy,temporaryPath:negative,backupName:'r18-altered-synthetic',recoveryPoint});assert.equal(rejected.overall,'FAIL');
   console.log(JSON.stringify({kind:'R18_RESTORE_VALIDATION',qualified:qualified.overall,alteredCopy:rejected.overall,originalRetained:'unchanged'}));
  }
  console.log(JSON.stringify({kind:'R17_FLOW',mode,root:evidence.root,capture:capture.dataRoot,storeSha:workspaceHash(await fs.readFile(path.join(evidence.root,'coding/store.json'))),decisions:(await coding.readCodingWorkspaceStore(capture.dataRoot)).resolutions,api:base,credentialSha:workspaceHash(secret)}));}finally{gate.release();lease.release();}
 supervisor.start();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'ready');if(r19&&evidence.frontier==='both-completed'&&mode!=='isolate'){const d=await workspace.beginWorkspaceTurn({root:evidence.root,threadId:evidence.thread.id,expectedRevision:2,idempotencyId:'r17-old',requestText:'old interrupted request',grantId:evidence.grantId,helper:evidence.helper});assert.equal(d.turn.state,'completed');assert.deepEqual(d.turn,evidence.store.threads[0].turns[0]);}supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(supervisor.status().lifecycle,'off');
} finally {await new Promise<void>((r,j)=>server.close(e=>e?j(e):r()));}
