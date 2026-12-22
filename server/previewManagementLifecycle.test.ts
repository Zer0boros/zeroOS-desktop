/** Actual Supervisor lifecycle, fake transport/provider boundaries. No services/models. */
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {spawnSync} from 'node:child_process';
const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'preview-management-'));process.env.HOME=home;
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(new URL(`./${name}.ts`,import.meta.url).href,{namedExports});const noop=async()=>{};
let modelStarts=0;
stub('modelProvider',{localMlxProvider:{status:()=>({state:'stopped',loaded:false}),start:async()=>{modelStarts++;throw Error('services-only must not start models');},load:async()=>{modelStarts++;throw Error('services-only must not load models');},stop:async()=>({state:'stopped',loaded:false}),cancel:noop}});
stub('ramPolice',{sample:async()=>{throw Error('management history must not sample model memory');},ensureMonitor:async()=>({totalGb:32,pressureLevel:'normal',swap:{usedGb:0}}),stopMonitor:noop});
stub('semanticRecall',{openSemanticAdmission:noop,closeSemanticAdmission:noop,shutdownSemanticRuntime:noop,flushSemanticWrites:noop});stub('storageTelemetry',{storageTelemetry:{start:noop,stop:noop,close:noop}});
const supervisor=await import('./supervisor.js'),marker=await import('./stateIntegrity.js');
test('selected management session earns clean OFF without models or private transport',async t=>{
 t.after(()=>fs.rm(home,{recursive:true,force:true}));const root=path.join(home,'ZeroOS');await (await import('./config.js')).writeConfig({dataRoot:root});assert.equal((await (await import('./dataRoot.js')).create(root)).ok,true);
 const file=path.join(home,'.zeroos','last-session.json');let starts=0;
 supervisor.bindPrivateAccess({selected:false,start:async()=>{starts++;},stop:noop,running:()=>false});
 const cleanOff=()=>spawnSync('/usr/bin/python3',['-B','-c','import sys; from pathlib import Path; sys.path.insert(0,"scripts"); import restore_promotion as rp; rp.require_clean_off(Path(sys.argv[1]))',home],{cwd:process.cwd(),env:{PATH:'/usr/bin:/bin',HOME:home},encoding:'utf8'});
 assert.notEqual(cleanOff().status,0,'actual provisioning guard must refuse missing marker');
 const begin=supervisor.preparePreviewManagementSession;
 assert.equal(typeof begin,'function','selected management startup must have a lifecycle owner');
 await begin(null);assert.equal((await marker.inspectPreviousSession()).kind,'first_run','unselected startup must not create a marker');
 let checks=0;await begin({assertCurrent:()=>{checks++;}});
 assert.equal((await marker.inspectPreviousSession()).kind,'dirty','fresh management must own a real running marker');assert.equal(marker.hasUnsealedCurrentSession(),true);assert.ok(checks>=2);
 await (await import('./signalShutdown.js')).shutdownForSignal();
 assert.equal(supervisor.status().lifecycle,'off');assert.equal((await marker.inspectPreviousSession()).kind,'clean','normal shutdown must earn clean OFF');assert.equal(marker.hasUnsealedCurrentSession(),false);
 assert.equal(cleanOff().status,0,'actual provisioning clean-OFF guard accepts the validated shutdown');
 const clean=await fs.readFile(file,'utf8');
 await assert.rejects(begin({assertCurrent:()=>{throw Error('selection drift');}}),/selection drift/);assert.equal(await fs.readFile(file,'utf8'),clean,'preparation refusal must not change clean evidence');
 await begin({assertCurrent:()=>{}});assert.equal(marker.hasUnsealedCurrentSession(),true,'clean preview reopening must own its new session');supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal((await marker.inspectPreviousSession()).kind,'clean');
 let n=0;await assert.rejects(begin({assertCurrent:()=>{if(++n===3)throw Error('late drift');}}),/late drift/);assert.equal((await marker.inspectPreviousSession()).kind,'dirty','post-prepare refusal must not fabricate clean evidence');supervisor.stop();await supervisor.waitForCurrentTransition();
 for(const bytes of [JSON.stringify({schemaVersion:1,state:'running',sessionId:'previous',updatedAt:'2026-10-26T00:00:00Z'}),'{broken']){
  await fs.writeFile(file,bytes);await begin({assertCurrent:()=>{}});assert.equal(await fs.readFile(file,'utf8'),bytes,'old dirty or invalid evidence must survive management startup');assert.equal(marker.hasUnsealedCurrentSession(),false,'startup must not adopt old dirt');supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(await fs.readFile(file,'utf8'),bytes,'idle Stop must not seal old dirt');
 }
 assert.equal(starts,0,'management must not start private transport');assert.equal(modelStarts,0,'management must not start models');
});

test('late scheduled ZER0 history preserves the clean stop while deliberate history keeps ordinary admission',async t=>{
 const pollHome=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'scheduled-history-'));
 process.env.HOME=pollHome;
 t.after(async()=>{process.env.HOME=home;await fs.rm(pollHome,{recursive:true,force:true});});
 const {writeConfig}=await import('./config.js');
 const {partitionFixture}=await import('./contentPartition.fixture.js');
 const {resolveContentPartition}=await import('./contentPartition.js');
 const {ordinaryOperations}=await import('./ordinaryOperations.js');
 const {dispatchRoutes}=await import('./routes/dispatch.js');
 const {handle}=await import('./routes/conversations.js');
 const {root,ticket,binding}=await partitionFixture(t,'host-local');
 await writeConfig({dataRoot:root});
 const scope=await resolveContentPartition(ticket,binding);
 const get=async(query:string,origin='http://127.0.0.1:8090')=>{
  let status=0;let body:{data?:{deferred?:boolean;workspace?:{conversations:{id:string}[]}}}={};
  let leased=false;
  await dispatchRoutes({contentScope:scope,url:new URL('/conversations?'+query,'http://127.0.0.1'),
   req:{method:'GET',headers:{origin}},res:{},sendJson:(_res:unknown,code:number,value:typeof body)=>{status=code;body=value;},
  } as unknown as import('./routes/types.js').RouteContext,[ctx=>{leased=!!ctx.ordinaryLease;return handle(ctx);}]);
  return {status,body,leased};
 };
 const begin=ordinaryOperations.acquire();assert.ok(begin);await begin.prepare();begin.release();
 supervisor.stop();
 const scheduled='access=user&refresh=scheduled&experience=zer0';
 const deferred={status:200,body:{ok:true,data:{deferred:true}},leased:false};
 assert.deepEqual(await get(scheduled),deferred,'a draining poll never reaches the section handler');
 for(const query of [scheduled+'&refresh=scheduled',scheduled+'&view=active',scheduled.replace('scheduled','other')]){
  assert.equal((await get(query)).status,409,'other shapes still use ordinary admission');
 }
 assert.equal((await get(scheduled,'http://127.0.0.1:8080')).status,409,'a different surface keeps its ordinary path');
 await supervisor.waitForCurrentTransition();
 assert.equal(supervisor.hasCompletedShutdown(),true);
 const stores=async()=>{
  const result:Record<string,string>={};
  for(const relative of await fs.readdir(root,{recursive:true})){
   const file=path.join(root,relative);
   result[relative]=(await fs.lstat(file)).isDirectory()?'directory':(await fs.readFile(file)).toString('hex');
  }
  return result;
 };
 const before=await stores(),sealed=await fs.readFile(marker.sessionMarkerPath(),'utf8');
 for(const section of ['zer0','zeroos'])assert.deepEqual(await get('access=user&experience='+section+'&refresh=scheduled'),deferred);
 assert.equal((await get('access=user')).leased,false);
 assert.equal(await fs.readFile(marker.sessionMarkerPath(),'utf8'),sealed);
 assert.deepEqual(await stores(),before);
 assert.equal(supervisor.hasCompletedShutdown(),true);
 const manual=await get('access=user&experience=zeroos');
 assert.ok(manual.leased);assert.equal(manual.status,200);assert.equal(supervisor.hasCompletedShutdown(),false);

 ordinaryOperations.open('running');
 try{
  const first=await get(scheduled);
  assert.ok(first.leased);assert.equal(first.status,200);
  assert.equal(JSON.parse(await fs.readFile(path.join(root,'projects/index.json'),'utf8')).schemaVersion,5);
  const conversations=await import('./conversations.js');
  for(const experience of ['zer0','zeroos'] as const)await conversations.withConversationSection(experience,async()=>{
   const current=await conversations.loadWorkspace('user');
   await conversations.createConversation({version:1,access:'user',experience,projectId:null,expectedRevision:current.workspace.revision,operationId:'only-'+experience});
  });
  const running=await get(scheduled),other=await get(scheduled.replace('=zer0','=zeroos'));
  assert.ok(running.leased&&other.leased);assert.equal(running.status,200);assert.equal(other.status,200);
  const found=running.body.data?.workspace?.conversations,regular=other.body.data?.workspace?.conversations;
  assert.equal(found?.length,1);assert.equal(regular?.length,1);assert.notEqual(found?.[0].id,regular?.[0].id);
 }finally{ordinaryOperations.open('off');}
 supervisor.stop();await supervisor.waitForCurrentTransition();assert.equal(supervisor.hasCompletedShutdown(),true);
 ticket.release();assert.equal((await get(scheduled)).status,403,'an ended content ticket still refuses');
 assert.equal(supervisor.hasCompletedShutdown(),true);
});
