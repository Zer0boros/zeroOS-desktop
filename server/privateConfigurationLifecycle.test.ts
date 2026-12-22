/** Actual index OFF-start composition and configuration owner; existing lease fixture doubles, no services/models. */
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'preview-lease-revalidate-'));process.env.HOME=home;
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(new URL(`./${name}.ts`,import.meta.url).href,{namedExports});const noop=async()=>{};
let modelStarts=0;
stub('modelProvider',{localMlxProvider:{status:()=>({state:'stopped',loaded:false}),start:async()=>{modelStarts++;throw Error('services-only must not start models');},load:async()=>{modelStarts++;throw Error('services-only must not load models');},stop:async()=>({state:'stopped',loaded:false}),cancel:noop}});
stub('ramPolice',{ensureMonitor:async()=>({totalGb:32,pressureLevel:'normal',swap:{usedGb:0}}),stopMonitor:noop});
stub('semanticRecall',{openSemanticAdmission:noop,closeSemanticAdmission:noop,shutdownSemanticRuntime:noop,flushSemanticWrites:noop});stub('storageTelemetry',{storageTelemetry:{start:noop,stop:noop,close:noop}});
const supervisor=await import('./supervisor.js'),marker=await import('./stateIntegrity.js');

import vm from 'node:vm';
import {Readable} from 'node:stream';import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {createIdentityRouteHandler}=await import('./routes/identity.js');
const {ordinaryOperations}=await import('./ordinaryOperations.js');
const {readJson}=await import('./identity.fixture.js');
const own={version:1 as const,nodeId:'synthetic_node',tailnetDnsName:'synthetic.ts.net',ipv4:'100.64.10.1'};
const profile={version:1,origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'}};
let selected=true,running=false,starts=0,stops=0,stopHook:()=>Promise<void>=async()=>{},startHook:()=>Promise<void>=async()=>{};
supervisor.bindPrivateAccess({get selected(){return selected;},running:()=>running,start:async()=>{starts++;await startHook();running=true;},stop:async()=>{stops++;await stopHook();}});
const startupSource=await fs.readFile(new URL('./index.ts',import.meta.url),'utf8'),begin=startupSource.indexOf('function onListening() {'),end=startupSource.indexOf('\n\nif (staged) staged.register',begin);
assert.ok(begin>=0&&end>begin);const startup=startupSource.slice(begin,end)+'\nonListening();';
async function productionStartup(p3Access?:{selected:true}){
 let started:Promise<void>|undefined;const messages:string[]=[];
 vm.runInNewContext(startup,{listenerPort:0,HOST:'synthetic',console:{log:(message:string)=>messages.push(message)},startupMark(){},preview:{kind:'access',personalReplies:true,assertProvisioned(){},assertCurrent(){}},privateAccess:{selected:true},p3Access,supervisor:{startPrivateAccess:(...args:Parameters<typeof supervisor.startPrivateAccess>)=>(started=supervisor.startPrivateAccess(...args))}});
 assert.ok(started);await started;assert.equal(supervisor.status().lifecycle,'off');
 assert.deepEqual(messages.filter(message=>message.startsWith('[private]')),[p3Access?'[private] local private services started; phone link waiting for ready':'[private] phone connection ready'],'startup reports only the selected transport readiness scope');
}
async function request(f:Awaited<ReturnType<typeof privateListenerFixture>>,body:unknown,abort?:AbortController){
 const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method:'POST',headers:{origin:'http://127.0.0.1:3000',cookie:'zeroos_identity='+f.host.token}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:Record<string,unknown>={};
 abort?.signal.addEventListener('abort',()=>req.emit('aborted'),{once:true});
 await createIdentityRouteHandler(f.identity,f.binding,supervisor.withStoppedHostConfiguration)({req,res,url:new URL('/identity/private-connection','http://127.0.0.1:3000'),readJson,sendJson:(_r,s,b)=>{status=s;value=b as Record<string,unknown>;}});return {status,value};
}
test('production OFF private startup -> native approval -> owned retirement -> configuration publication',async t=>{
 t.after(()=>fs.rm(home,{recursive:true,force:true}));const root=path.join(home,'ZeroOS');await (await import('./config.js')).writeConfig({dataRoot:root});assert.equal((await (await import('./dataRoot.js')).create(root)).ok,true);
 const cases=['success','denial','unselected','stopped-cleanup','stop-throws-running','stop-throws-after-exit','stop-resolves-running','proof-before-stop','config-before-stop','node-before-stop','proof-drift','config-drift','node-drift','cancel-during-stop','native-cancel','concurrent-start','pending-private-start'] as const;
 for(const scenario of cases)await t.test(scenario,async sub=>{
  selected=scenario!=='unselected';running=false;starts=0;stops=0;let valid=true,confirmations=0,route=own;const abort=new AbortController();
  startHook=async()=>{};stopHook=async()=>{running=false;};
  let file='',before='';
  const f=await privateListenerFixture(sub,{observePrivateRoute:async()=>({BackendState:'Running',Self:{ID:route.nodeId,TailscaleIPs:[route.ipv4]},CurrentTailnet:{MagicDNSSuffix:route.tailnetDnsName}}),nativeConfirmation:{confirm:async()=>null,confirmEffect:async request=>{
   confirmations++;assert.equal(stops,0,'native confirmation precedes retirement');assert.equal(await fs.readFile(file,'utf8'),before);
   assert.match(request.effect.details,/private connection will pause/i);
   if(scenario==='denial')return null;
   if(scenario==='proof-before-stop')valid=false;
   if(scenario==='config-before-stop')await fs.writeFile(file,before+' ');
   if(scenario==='node-before-stop')route={...own,nodeId:'changed_node'};
   if(scenario==='native-cancel'){abort.abort();return {valid:()=>valid};}
   if(scenario==='concurrent-start'){await supervisor.start();assert.equal(supervisor.status().lifecycle,'off');assert.equal(modelStarts,0);}
   return {valid:()=>valid};
  }}});
  file=path.join(f.binding.selection.configurationDirectory,'config.json');await fs.writeFile(file,JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:{...profile,storeId:f.identity.snapshot()!.storeId}}));before=await fs.readFile(file,'utf8');
  const view=f.identity.privateConnectionSetup(f.admin,f.binding),body={configurationSha256:view.configurationSha256,expectedRevision:view.revision,routeAction:'select-current'};
  ordinaryOperations.open('off');await productionStartup(scenario==='success'?{selected:true}:undefined);assert.equal(running,true);assert.equal(starts,1);
  if(scenario==='stopped-cleanup')running=false;
  stopHook=async()=>{
   if(scenario==='stop-throws-running')throw Error('synthetic stop failed');
   if(scenario!=='stop-resolves-running')running=false;
   if(scenario==='stop-throws-after-exit')throw Error('synthetic cleanup uncertain');
   if(scenario==='proof-drift')valid=false;
   if(scenario==='config-drift')await fs.writeFile(file,before+' ');
   if(scenario==='node-drift')route={...own,nodeId:'changed_node'};
   if(scenario==='cancel-during-stop')abort.abort();
   if(scenario==='concurrent-start'){await supervisor.start();assert.equal(supervisor.status().lifecycle,'off');assert.equal(modelStarts,0);}
  };
  let pending:Promise<void>|undefined,release:(()=>void)|undefined;
  if(scenario==='pending-private-start'){let entered!:()=>void;const enteredPromise=new Promise<void>(r=>entered=r);startHook=async()=>{entered();await new Promise<void>(r=>release=r);};pending=supervisor.startPrivateAccess();await enteredPromise;}
  const result=await request(f,body,abort);release?.();await pending;
  const success=['success','unselected','stopped-cleanup','concurrent-start'].includes(scenario);
  assert.equal(result.status,success?200:scenario.includes('cancel')?0:403,scenario);
  if(success){assert.equal((result.value.data as {status:string}).status,'restart-required');assert.equal(JSON.parse(await fs.readFile(file,'utf8')).privateConnection.routeBinding.nodeId,own.nodeId);}
  else assert.equal(JSON.parse(await fs.readFile(file,'utf8')).privateConnection.routeBinding,undefined,'no route publication on refusal');
  assert.equal(stops,['denial','native-cancel','unselected','pending-private-start','proof-before-stop','config-before-stop','node-before-stop'].includes(scenario)?0:1);
  assert.equal(confirmations,scenario==='pending-private-start'?0:1);
  assert.equal(starts,scenario==='pending-private-start'?2:1,'configuration never restarts transport');assert.equal(modelStarts,0);
  if(['denial','native-cancel','unselected','pending-private-start','stop-throws-running','stop-resolves-running','proof-before-stop','config-before-stop','node-before-stop'].includes(scenario))assert.equal(running,true);else assert.equal(running,false);
 });
});
