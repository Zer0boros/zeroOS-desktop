import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import type {IdentityStore} from './identity.js';
const source=path.resolve(import.meta.dirname,'..');
const url=(name:string)=>new URL('file://'+source+'/server/'+name+'.ts').href;
const real=await import(url('identitySelection'));
let selected:InstanceType<typeof real.RequiredRootBinding>|null=null;
mock.module(url('identitySelection'),{namedExports:{...real,requiredIdentityBinding:()=>selected}});
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(url(name),{namedExports});
const noop=async()=>{};
stub('modelProvider',{localMlxProvider:{status:()=>({state:'stopped',loaded:false}),start:async()=>{throw Error('No model authorized');},load:async()=>{throw Error('No model authorized');},stop:async()=>({state:'stopped',loaded:false}),cancel:noop}});
stub('ramPolice',{ensureMonitor:async()=>({totalGb:32,pressureLevel:'normal',swap:{usedGb:0}}),stopMonitor:noop});
stub('semanticRecall',{openSemanticAdmission:noop,closeSemanticAdmission:noop,shutdownSemanticRuntime:noop,flushSemanticWrites:noop});
stub('storageTelemetry',{storageTelemetry:{start:noop,stop:noop,close:noop}});
const {privateListenerFixture}=await import(url('privateListener.fixture'));
const supervisor=await import(url('supervisor'));
const marker=await import(url('stateIntegrity'));
const {ordinaryOperations}=await import(url('ordinaryOperations'));
const config=await import(url('config'));
let running=true,stops=0,stopFailure=false;
const privateResource={selected:true,running:()=>running,start:async()=>{throw Error('No transport authorized');},stop:async()=>{stops++;if(stopFailure)throw Error('synthetic retirement uncertain');running=false;}};
supervisor.bindPrivateAccess(privateResource);
import sync from 'node:fs';
test('selected route publication and guarded settlement',async t=>{
 let valid=true,denied=false;
 const own={BackendState:'Running',Self:{ID:'synthetic_node',TailscaleIPs:['100.64.10.1']},CurrentTailnet:{MagicDNSSuffix:'synthetic.ts.net'}};
 const f=await privateListenerFixture(t,{privateAuthority:{mode:'stored-profile',origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',host:'zeroos.home.arpa',port:443},observePrivateRoute:async()=>own,nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>denied?null:{valid:()=>valid}}});
 process.env.HOME=f.binding.selection.home;t.after(()=>{selected=null;});
 assert.ok(f.root.startsWith((await fs.realpath(os.tmpdir()))+path.sep),'fixture uses only the disposable OS temporary directory');
 const file=path.join(f.binding.selection.configurationDirectory,'config.json'),markerFile=path.join(f.binding.selection.configurationDirectory,'last-session.json');
 const profile={version:1,origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},storeId:f.identity.snapshot()!.storeId};
 const baseline=JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:profile});
 await t.test('an occupied temporary filename belongs to its original writer', async child => {
  await fs.writeFile(file,baseline);
  const binding=new real.RequiredRootBinding(f.binding.selection);
  const open=sync.openSync;
  let occupied='';
  child.mock.method(sync,'openSync',(...args:Parameters<typeof sync.openSync>)=>{
   if(String(args[0]).startsWith(file+'.tmp-') && !occupied){
    occupied=String(args[0]);
    const existing=open(occupied,'wx',0o600);
    try{sync.writeSync(existing,'other writer');}finally{sync.closeSync(existing);}
   }
   return open(...args);
  });
  assert.throws(()=>config.publishPrivateConnection(binding,baseline,profile,()=>{}),{code:'EEXIST'});
  assert.equal(await fs.readFile(occupied,'utf8'),'other writer');
  assert.equal(await fs.readFile(file,'utf8'),baseline);
 });
 const cases=['success','denial','retirement','canonical-invalid','rename-uncertain','readback-uncertain','marker-replaced','root-replaced','config-drift','proof-expired','identity-drift','seal-write-fails','directory-fsync','concurrent-transition'] as const;
 for(const scenario of cases)await t.test(scenario,async sub=>{
  valid=true;denied=scenario==='denial';stopFailure=scenario==='retirement';running=true;stops=0;
  await fs.writeFile(file,baseline);selected=new real.RequiredRootBinding(f.binding.selection);
  ordinaryOperations.open('off');await marker.markSessionRunning('Synthetic OFF management session');
  assert.equal((await config.readConfig()).dataRoot,f.root);
  const current=selected;
  const view=f.identity.privateConnectionSetup(f.admin,current);
  const identityFile=path.join(f.root,'identity/store.json'),identityBytes=await fs.readFile(identityFile,'utf8');
  const invalid=path.join(f.root,'memory/memories.json');
  if(scenario==='canonical-invalid'){await fs.mkdir(path.dirname(invalid),{recursive:true});await fs.writeFile(invalid,'invalid-json');sub.after(()=>fs.rm(invalid,{force:true}));}
  const originalRename=sync.renameSync,originalLstat=fs.lstat,originalOpen=fs.open,originalFsync=sync.fsyncSync;
  let enter!:()=>void,release!:()=>void;const entered=new Promise<void>(r=>enter=r),held=new Promise<void>(r=>release=r);sub.after(()=>release());
  let published=false,injected=false,movedRoot=false;
  sub.mock.method(sync,'renameSync',(from:sync.PathLike,to:sync.PathLike)=>{
   if(String(to)===file){
    assert.equal(JSON.parse(sync.readFileSync(markerFile,'utf8')).state,'running','no clean-before-publication window');
    if(scenario==='rename-uncertain')throw Error('synthetic rename uncertain');
   }
   originalRename(from,to);
   if(String(to)===file){
    published=true;
    if(scenario==='readback-uncertain')sync.writeFileSync(file,sync.readFileSync(file,'utf8')+' ');
    if(scenario==='marker-replaced'){sync.writeFileSync(markerFile+'.replacement',sync.readFileSync(markerFile));originalRename(markerFile+'.replacement',markerFile);}
    if(scenario==='root-replaced'){originalRename(f.root,f.root+'.old');sync.mkdirSync(f.root);movedRoot=true;}
   }
  });
  sub.mock.method(sync,'fsyncSync',(fd:number)=>{if(published&&scenario==='directory-fsync')throw Error('synthetic publication fsync uncertain');return originalFsync(fd);});
  sub.mock.method(fs,'lstat',async(...args:Parameters<typeof fs.lstat>)=>{
   if(published&&!injected&&String(args[0])===markerFile){
    injected=true;
    if(scenario==='concurrent-transition'){enter();await held;}
    if(scenario==='config-drift')sync.writeFileSync(file,sync.readFileSync(file,'utf8')+' ');
    if(scenario==='proof-expired')valid=false;
    if(scenario==='identity-drift')sync.writeFileSync(identityFile,identityBytes+' ');
   }
   return originalLstat(...args);
  });
  sub.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
   if(published&&scenario==='seal-write-fails'&&String(args[0]).startsWith(markerFile+'.tmp-'))throw Error('synthetic seal write failed');
   return originalOpen(...args);
  });
  try{
   const operation=f.identity.configurePrivateConnection(f.admin,current,{configurationSha256:view.configurationSha256,expectedRevision:view.revision,routeAction:'select-current'},undefined,supervisor.withStoppedHostConfiguration);
   if(scenario==='concurrent-transition'){await entered;assert.equal(supervisor.start().lifecycle,'off');assert.equal(supervisor.stop().lifecycle,'off');release();}
   if(scenario==='success'||scenario==='concurrent-transition'){
    const result=await operation;assert.equal(result.status,'restart-required');assert.equal(running,false);assert.equal(stops,1);
    assert.equal(ordinaryOperations.acquire(),null,'retired ordinary admission stays closed');
    await assert.rejects(config.readConfig(),/Configuration saved prospectively; restart required/);
    assert.throws(()=>current.assertRoot(f.root),/restart required/);
    assert.equal(supervisor.stop().lifecycle,'off');assert.equal((await marker.inspectPreviousSession()).kind,'clean');
   }else{
    await assert.rejects(operation);assert.equal((await marker.inspectPreviousSession()).kind,'dirty');
    if(published||scenario==='rename-uncertain')assert.equal(ordinaryOperations.acquire(),null,'uncertain publication stays closed');
    else assert.equal(await fs.readFile(file,'utf8'),baseline);
   }
  }finally{
   sub.mock.restoreAll();
   if(movedRoot){await fs.rm(f.root,{recursive:true,force:true});await fs.rename(f.root+'.old',f.root);}
   await fs.writeFile(identityFile,identityBytes);
  }
 });
 for(const scenario of ['replay','marker-stale','root-stale','expiry-after-prepare'] as const)await t.test('settlement context '+scenario,async sub=>{
  await fs.writeFile(file,baseline);selected=new real.RequiredRootBinding(f.binding.selection);ordinaryOperations.open('off');
  await marker.markSessionRunning('Synthetic context guard');
  const seal=await marker.prepareConfigurationShutdownSeal();
  if(scenario==='marker-stale')await marker.markSessionRunning('Newer synthetic marker');
  if(scenario==='root-stale'){await fs.rename(f.root,f.root+'.old');await fs.mkdir(f.root);sub.after(async()=>{await fs.rm(f.root,{recursive:true,force:true});await fs.rename(f.root+'.old',f.root);});}
  if(scenario==='expiry-after-prepare'){
   const code=path.join(f.root,'coding/store.json');await fs.mkdir(path.dirname(code),{recursive:true});const prior=await fs.readFile(code).catch(()=>null);const {emptyWorkspaceFields}=await import('./codingWorkspaceForms.js');
   const {expiryCodingDigest}=await import('./codingWorkspaceExpiryForms.js');
   const {parseCodingStore}=await import('./codingAgent.js');
   const {randomUUID}=await import('node:crypto');
   const rootStat=await fs.lstat(f.root),root={path:f.root,dev:rootStat.dev,ino:rootStat.ino},workspaceId='ws_'+randomUUID(),threadId='wt_'+randomUUID();
   const state={schemaVersion:4,projects:[],tasks:[],savedAt:1,...emptyWorkspaceFields(),workspaces:[{id:workspaceId,root,registeredAt:1}],threads:[{id:threadId,workspaceId,revision:0,turns:[]}],recoverySlots:[],resolutions:[],threadExpiry:null as unknown};
   state.threadExpiry={operationId:randomUUID(),principal:'local-owner',at:1,threadId,revision:0,root,codeSha:expiryCodingDigest(state),runtimeBefore:null,runtimeAfter:null,peSha:'a'.repeat(64),artifacts:[],handoffs:[],helper:null};
   assert.equal(parseCodingStore(state).schemaVersion,4);await fs.writeFile(code,JSON.stringify(state));sub.after(async()=>{if(prior)await fs.writeFile(code,prior);else await fs.rm(code,{force:true});});
  }
  if(scenario==='replay'){await seal(()=>{});assert.equal((await marker.inspectPreviousSession()).kind,'clean');}
  else {await assert.rejects(seal(()=>{}),scenario==='expiry-after-prepare'?/THREAD_EXPIRY_PENDING/:/settlement/);assert.equal((await marker.inspectPreviousSession()).kind,'dirty');}
  await assert.rejects(seal(()=>{}),/already consumed/);
 });
 await t.test('route save → signal shutdown → clean Identity close → fresh enrolled Identity',async()=>{
  valid=true;denied=false;stopFailure=false;running=true;await fs.writeFile(file,baseline);
  selected=new real.RequiredRootBinding(f.binding.selection);ordinaryOperations.open('off');
  await marker.markSessionRunning('Synthetic enrolled management session');
  await f.enroll();
  const before=f.identity.snapshot() as IdentityStore,person=f.principal;
  const beforeAccount=before.accounts.find(a=>a.id===person)!;
  const view=f.identity.privateConnectionSetup(f.admin,selected);
  await f.identity.configurePrivateConnection(f.admin,selected,{configurationSha256:view.configurationSha256,expectedRevision:view.revision,routeAction:'select-current'},undefined,supervisor.withStoppedHostConfiguration);
  assert.equal((await marker.inspectPreviousSession()).kind,'clean');
  assert.equal(f.identity.snapshot()!.authRun.state,'open','Identity keeps its own legitimate close owner');
  const entry=await fs.readFile(path.join(source,'server/index.ts'),'utf8');
  const begin=entry.indexOf('async function shutdownControlPlane(signal: string)'),end=entry.indexOf('\nprocess.once("SIGINT"',begin);
  assert.ok(begin>=0&&end>begin);let exitCode:number|undefined,serverClosed=false;
  const processDouble={exitCode:undefined as number|undefined,exit:(code:number)=>{exitCode=code;}};
  const shutdown=vm.runInNewContext(entry.slice(begin,end).replace('signal: string','signal')+';shutdownControlPlane',{
   invitationKeyCleanup:{stop:async()=>{}},hostEntry:{close(){}},console:{log(){},error(error:unknown){throw error;}},
   shutdownForSignal:(await import('./signalShutdown.js')).shutdownForSignal,
   privateAccess:privateResource,identity:f.identity,process:processDouble,
   server:{close:(done:()=>void)=>{serverClosed=true;done();}},setTimeout:()=>({unref(){}}),
  }) as (signal:string)=>Promise<void>;
  f.admin.release();await shutdown('SIGTERM');
  assert.equal(exitCode,0);assert.equal(processDouble.exitCode,undefined);assert.equal(serverClosed,true);
  assert.equal(f.identity.snapshot()!.authRun.state,'clean');
  assert.equal(running,false);await f.restart();
  const after=f.identity.snapshot() as IdentityStore,afterAccount=after.accounts.find(a=>a.id===person)!;
  assert.equal(after.authRun.state,'clean');
  assert.deepEqual(afterAccount,beforeAccount,'enrolled credentials, account revision and existing hold are retained');
  assert.deepEqual(after.accounts.map(a=>a.hold),before.accounts.map(a=>a.hold),'normal restart creates no recovery holds');
  assert.equal(after.recovery,before.recovery);
  const fresh=new real.RequiredRootBinding(f.binding.selection);fresh.assertConfigurationFile(file,await fs.readFile(file,'utf8'));
  assert.equal(JSON.parse(await fs.readFile(file,'utf8')).privateConnection.routeBinding.nodeId,'synthetic_node');
 });

});
