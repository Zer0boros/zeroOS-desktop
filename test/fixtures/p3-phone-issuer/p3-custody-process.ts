/** TEST ONLY separate application process. Actual owners; fake model/Caddy boundaries and fake-SDK service binary. */
import {mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
const [manifest,stage]=process.argv.slice(2),input=JSON.parse(await fs.readFile(manifest,'utf8'));
assert(manifest.startsWith('/private/tmp/'));process.env.HOME=input.selection.home;
const url=(name:string)=>new URL('../../../server/'+name+'.ts',import.meta.url).href;
const originalSelection=await import(url('identitySelection')),binding=new originalSelection.RequiredRootBinding(input.selection);
mock.module(url('identitySelection'),{namedExports:{...originalSelection,requiredIdentityBinding:()=>binding}});
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(url(name),{namedExports}),noop=async()=>{};
const originalProvider=await import(url('modelProvider'));let modelStarts=0,legacyLive=false,legacyStarts=0,legacyStops=0;
stub('modelProvider',{...originalProvider,localMlxProvider:{status:()=>({state:'stopped',loaded:false}),start:async()=>{modelStarts++;throw Error('No model authorized');},load:async()=>{modelStarts++;throw Error('No model authorized');},stop:async()=>({state:'stopped',loaded:false}),cancel:noop}});
stub('ramPolice',{sample:async()=>{throw Error('No RAM sampling authorized');},ensureMonitor:async()=>({totalGb:32,pressureLevel:'normal',swap:{usedGb:0}}),stopMonitor:noop});stub('semanticRecall',{openSemanticAdmission:noop,closeSemanticAdmission:noop,shutdownSemanticRuntime:noop,flushSemanticWrites:noop});stub('storageTelemetry',{storageTelemetry:{start:noop,stop:noop,close:noop}});
let legacy:http.Server|undefined;
const originalTransport=await import(url('privateTransport'));stub('privateTransport',{...originalTransport,createPrivateTransport:(server:http.Server)=>{assert(!legacy);legacy=server;return {selected:true,start:async()=>{legacyStarts++;legacyLive=true;},stop:async()=>{legacyStops++;legacyLive=false;},running:()=>legacyLive};}});
const processes=await import('node:child_process');mock.module('node:child_process',{namedExports:{...processes,spawn:(...args:Parameters<typeof processes.spawn>)=>{const child=processes.spawn(...args);if(String(args[0]).endsWith('/p3-peer-query')){child.stderr?.on('data',(b:Buffer)=>console.error('fixture-peer-query:',b.toString()));child.once('close',code=>console.error('fixture-peer-query-exit:',code));}return child;}}});
const {syntheticHostEntryAuthority,syntheticNativeConfirmation,readJson}=await import(url('identity.fixture'));
const {composeApplicationIdentity}=await import(url('applicationIdentity')),supervisor=await import(url('supervisor')),{ordinaryOperations}=await import(url('ordinaryOperations')),marker=await import(url('stateIntegrity'));
const enrollmentKey='tskey-auth-SYNTHETIC_CUSTODY_ENROLLMENT'+(stage==='enroll-state-failure'?'_FAIL_AFTER_STATE':'');
let confirmations=0;const host={...syntheticHostEntryAuthority,...syntheticNativeConfirmation,confirmEffect:async(request:{effect:unknown})=>{assert(!JSON.stringify(request.effect).includes(enrollmentKey));confirmations++;return {valid:()=>true};}};
const c=await composeApplicationIdentity(binding,null,host,input.release);supervisor.bindPrivateAccess(c.privateAccess);const hostSession=await c.identity.issueHostSession({description:'synthetic separate process '+stage}),admin=c.identity.admit(hostSession.token,'admin')!;
assert.equal(c.identity.snapshot().storeId,input.storeId);assert.equal(c.identity.privateAuthority.origin,'https://zeroos.home.arpa:8443');assert.deepEqual(c.identity.snapshot().accounts.map((a:{id:string})=>a.id),input.accounts);
const originalAccounts=JSON.stringify(c.identity.snapshot().accounts),configFile=path.join(binding.selection.configurationDirectory,'config.json'),config=await fs.readFile(configFile,'utf8');
const {createIdentityRouteHandler}=await import(url('routes/identity')),route=createIdentityRouteHandler(c.identity,binding,supervisor.withStoppedHostConfiguration);
const close=async()=>{const {shutdownForSignal}=await import(url('signalShutdown'));await shutdownForSignal();await c.privateAccess.stop();admin.release();assert.equal(await c.identity.close({timeoutMs:2000}),'clean');const {deviceRegistry}=await import(url('deviceDetails'));deviceRegistry.cancelPending();assert.equal(modelStarts,0);};
async function hostCall(method:string,body:unknown={},endpoint='/identity/p3-setup'){
 const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers:{origin:'http://127.0.0.1:8080',cookie:'zeroos_identity='+hostSession.token}}) as http.IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as http.ServerResponse;let status=0,value:any;
 await route({req,res,url:new URL('http://127.0.0.1:8787'+endpoint),readJson,sendJson:(_res:unknown,s:number,b:unknown)=>{status=s;value=b;}});return {status,value};
}
if(stage==='prepare'||stage==='configure'||stage.startsWith('enroll')||stage==='prepare-seal-failure'){
 const enrolling=stage.startsWith('enroll'),expectedFailure=stage.endsWith('-failure'),sealFailure=stage.endsWith('-seal-failure');if(sealFailure){const open=fs.open;mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{if(String(args[0]).startsWith(path.join(binding.selection.configurationDirectory,'last-session.json.tmp-'))&&await fs.readFile(path.join(input.paths.slot,'bundle.json'),'utf8').then(b=>JSON.parse(b).state===(enrolling?'configured':'prepared'),()=>false))throw Error('synthetic seal failure');return open(...args);});}
 ordinaryOperations.open('off');const view=await hostCall('GET');assert.equal(view.status,200,JSON.stringify(view));assert.equal(view.value.data.custody.state,stage==='prepare'||stage==='prepare-seal-failure'?'absent':'prepared');
 const v=view.value.data,node=stage==='configure'?input.node:undefined;
 const result=await hostCall('POST',{...(enrolling?{expectedTailnetId:'tailnet-fixture',authKey:enrollmentKey}:{operation:stage==='configure'?'configure':'prepare'}),expectedRevision:v.revision,configurationSha256:v.configurationSha256,recordSha256:v.custody.recordSha256??null,...(node?{node}:{})},enrolling?'/identity/p3-enroll':'/identity/p3-setup');if(expectedFailure){assert.equal(result.status,403,JSON.stringify(result));if(enrolling){assert.match(JSON.stringify(result.value),/partial state may remain/);assert.doesNotMatch(JSON.stringify(result.value),/No network enrollment/);assert.equal(JSON.stringify(result.value).includes(enrollmentKey),false);}assert.equal((await marker.inspectPreviousSession()).kind,'dirty');assert.equal(marker.hasUnsealedCurrentSession(),true);if(sealFailure)assert.throws(()=>binding.assertRoot(binding.selection.root),/restart/);assert.equal(JSON.stringify(c.identity.snapshot().accounts),originalAccounts);await c.privateAccess.stop();admin.release();assert.equal(await c.identity.close({timeoutMs:2000}),'clean');assert.equal((await marker.inspectPreviousSession()).kind,'dirty');process.send?.({stage,pid:process.pid,completed:true,dirty:true});process.disconnect?.();}else{assert.equal(result.status,200,JSON.stringify(result));assert.equal(result.value.data.status,'restart-required');assert.equal(result.value.data.custody.state,stage==='prepare'?'prepared':'configured');
 assert.equal(JSON.stringify(c.identity.snapshot().accounts),originalAccounts);assert.equal(await fs.readFile(configFile,'utf8'),config);assert.throws(()=>binding.assertRoot(binding.selection.root),/restart/);assert.equal(marker.hasUnsealedCurrentSession(),false);assert.equal((await hostCall('GET')).status,403);assert.equal(confirmations,1);await close();
 process.send?.({stage,pid:process.pid,completed:true,responseDiscarded:stage==='prepare',confirmations,legacyStarts,legacyStops,modelStarts});process.disconnect?.();}
}else{
 assert.equal(stage,'runtime');assert.equal(c.p3Status?.state,'configured');assert(c.p3Access);ordinaryOperations.open('off');await supervisor.startPrivateAccess(()=>binding.assertRoot(binding.selection.root));assert(legacyLive);assert(c.p3Access.running());
 process.send?.({stage,pid:process.pid,ready:true,service:c.identity.deviceServiceDescriptor,accountCount:c.identity.snapshot().accounts.length});
 let sequence=Promise.resolve();process.on('message',(message:any)=>{sequence=sequence.then(async()=>{const {id,op}=message;let value:unknown;
  if(op==='legacy'){
   const request=message.request,req=Object.assign(Readable.from(request.raw?[Buffer.from(request.raw)]:[]),{method:request.method,url:request.target,headers:request.headers,rawHeaders:Object.entries(request.headers).flat(),socket:{}}) as http.IncomingMessage;
   value=await new Promise((resolve,reject)=>{let status=0;const headers:Record<string,string>={},timer=setTimeout(()=>reject(Error('legacy reply deadline')),8000),finish=(text='')=>{clearTimeout(timer);resolve({status,headers,text,value:text?JSON.parse(text):null});};
    const res=Object.assign(new EventEmitter(),{writableEnded:false,destroy:()=>{res.emit('close');finish();return res;},setHeader:(k:string,v:string)=>{headers[k.toLowerCase()]=v;},writeHead:(s:number,h:Record<string,string>={})=>{status=s;for(const [k,v] of Object.entries(h))headers[k.toLowerCase()]=v;},end:(text:string)=>{Object.assign(res,{writableEnded:true});finish(text);}}) as unknown as http.ServerResponse;legacy!.emit('request',req,res);
   });
  }else if(op==='invite')value=await c.identity.prepareDeviceInvitation(admin,message.account,binding);
  else if(op==='approve'){await c.identity.approveRemoteCredential(admin,message.credentialId,message.readBack,undefined,message.account);value=true;}
  else if(op==='state')value={legacyLive,p3Running:c.p3Access.running(),message:supervisor.status().message,accounts:c.identity.snapshot().accounts.map((a:{id:string})=>a.id)};
  else if(op==='close'){await close();value={completed:true,legacyStarts,legacyStops,modelStarts,markerClean:!marker.hasUnsealedCurrentSession()};}
  else throw Error('Unexpected fixture operation');
  process.send?.({id,value});if(op==='close')process.disconnect?.();
 }).catch(async error=>{process.send?.({id:message.id,error:String(error?.stack??error)});try{await close();}finally{process.exitCode=1;process.disconnect?.();}});});
}
