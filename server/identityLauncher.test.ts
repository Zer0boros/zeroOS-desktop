/** Run19: real launcher main/requests and real guards/routes; inert Supervisor/children only. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {PassThrough} from 'node:stream';
import {randomBytes,createHash,generateKeyPairSync,sign} from 'node:crypto';
import {createIdentityRuntime,initializeIdentityStore} from './identity.js';
import {HostEntry} from './hostEntry.js';
import {createIdentityEntryHandler,isNativeEntryPath,isBrowserEntryPath} from './routes/identityEntry.js';
import {createIdentityRouteHandler,isIdentityPath} from './routes/identity.js';
import {guardIdentityHttp,checkIdentityBody} from './identityHttp.js';
import {admitIdentityRoute,fenceIdentityDelivery} from './identityAdmission.js';
import {validateLocalRequest,validateSessionCredential,requiresSession,cookieValue,TRUSTED_UI_ORIGIN} from './requestGuard.js';
import {browserRegistrationMessage} from '../shared/contracts/identityProof.js';
let lifecycle='off',starts=0,stops=0;let shutdownCompletedAt:string|null=null;
let stopOutcome='off', stopTransition:Promise<void>=Promise.resolve(), unsettledOffWork=false;
const completedShutdown=()=>lifecycle==='off'&&Boolean(shutdownCompletedAt)&&!unsettledOffWork;
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>lifecycle==='ready'||lifecycle==='active',status:()=>({lifecycle,shutdownCompletedAt}),hasCompletedShutdown:completedShutdown,start:()=>{starts++;lifecycle='starting';shutdownCompletedAt=null;return {lifecycle};},stop:()=>{stops++;lifecycle=stopOutcome;shutdownCompletedAt=lifecycle==='off'?'2026-11-07T18:00:00.000Z':null;return {lifecycle};},waitForCurrentTransition:()=>stopTransition}});
const {handle:core}=await import('./routes/core.js');
const {handleTransitions}=await import('./routes/lifecycle.js');
async function fixture(disabled=false, outcome='off', transition=Promise.resolve()){
 stopOutcome=outcome;stopTransition=transition;shutdownCompletedAt=null;unsettledOffWork=false;
 const dir=await mkdtemp(join(tmpdir(),'identity-launcher-'));if(!disabled)await initializeIdentityStore(dir);
 const key=randomBytes(32).toString('base64url'),launcher=randomBytes(32).toString('base64url');
 const host=new HostEntry({storeId:()=>runtime.snapshot()?.storeId??null,epoch:()=>runtime.hostEntryEpoch(),onLoss:()=>runtime.endHostAdmin()});
 const runtime=createIdentityRuntime({directory:disabled?null:dir,listenerAudience:'host-local',hostEntryAuthority:host,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}}});await runtime.open();
 const lane=new PassThrough();host.attach(lane);lane.write(JSON.stringify({v:1,key})+'\n');
 const entry=createIdentityEntryHandler(runtime,host),identity=createIdentityRouteHandler(runtime);
 let healthUnavailable=false;let healthReads=0;let onHealth:((count:number)=>Promise<void>)|undefined;
 let origin='';const calls:{path:string;method:string;status:number;signed:boolean}[]=[];
 const server=http.createServer(async(req,res)=>{const url=new URL(req.url!,origin);res.on('finish',()=>calls.push({path:url.pathname,method:req.method!,status:res.statusCode,signed:!!req.headers['x-zeroos-proof']}));
 const sendJson=(r:http.ServerResponse,status:number,value:unknown)=>{r.writeHead(status,{'Content-Type':'application/json'});r.end(JSON.stringify(value));};
 const readJson=async()=>{const chunks:Buffer[]=[];for await(const b of req)chunks.push(Buffer.from(b));const bytes=Buffer.concat(chunks);checkIdentityBody(req,createHash('sha256').update(bytes).digest('hex'));return bytes.length?JSON.parse(bytes.toString()):{};};
 const ctx={req,res,url,sendJson,readJson,sessionSecret:launcher,streamUpload:async()=>0};
 try {
 if(!validateLocalRequest(req.headers,new URL(origin).host).ok)return sendJson(res,403,{ok:false});
 if(isNativeEntryPath(url.pathname))return await entry(ctx);
 if(requiresSession(url.pathname,req.method!)&&!validateSessionCredential(req.headers,launcher).ok)return sendJson(res,401,{ok:false});
 if(isBrowserEntryPath(url.pathname))return await entry(ctx);
 if(!guardIdentityHttp(runtime,req,url))return sendJson(res,401,{ok:false});
 if(isIdentityPath(url.pathname))return await identity(ctx);
 const admitted=admitIdentityRoute(runtime,req.method!,url.pathname,cookieValue(req.headers.cookie,'zeroos_identity'));if(admitted.status!==200)return sendJson(res,admitted.status,{ok:false});if(admitted.ticket)fenceIdentityDelivery(res,admitted.ticket);
 if(url.pathname==='/health'){if(healthUnavailable)return sendJson(res,503,{ok:false});await onHealth?.(++healthReads);}
 if(await core(ctx))return;
 if(url.pathname==='/lifecycle/stop'||url.pathname==='/lifecycle/restart')return await host.duringLifecycleRequest(req.method,url.pathname,async()=>{await handleTransitions(ctx);if(req.method==='POST'&&url.pathname==='/lifecycle/stop'&&res.statusCode===202)await host.completeAcceptedStop(stopTransition,completedShutdown);});
 if(await handleTransitions(ctx))return;
 if(url.pathname==='/lifecycle/status')return sendJson(res,200,{lifecycle});
 if(url.pathname==='/ai-runtime/requests')return sendJson(res,200,{ok:true,sessionId:'fixture',requests:[{origin:{id:'chat',mode:'chat',capability:'auto'},status:'running'}]});
 sendJson(res,200,{synthetic:true});
 }catch{sendJson(res,500,{ok:false});}});
 server.listen(0,'127.0.0.1');await once(server,'listening');origin=`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
 const raw=(path:string,method='GET',headers:Record<string,string>={},body?:unknown)=>new Promise<{status:number;body:Record<string,unknown>;cookie?:string}>((resolve,reject)=>{const data=body===undefined?undefined:JSON.stringify(body);const q=http.request(origin+path,{method,headers:{'X-ZeroOS-Session':launcher,...(data?{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(data))}:{}),...headers}},r=>{const parts:Buffer[]=[];r.on('data',b=>parts.push(b));r.on('end',()=>resolve({status:r.statusCode!,body:JSON.parse(Buffer.concat(parts).toString()),cookie:r.headers['set-cookie']?.[0]?.split(';')[0]}));});q.on('error',reject);q.end(data);});
 async function browser(){
 const minted=await raw('/identity/host/entry','POST',{'x-zeroos-host-key':key},{});assert.equal(minted.status,200);
 const b={Origin:TRUSTED_UI_ORIGIN};const prepared=await raw('/identity/entry','POST',b,{entry:minted.body.entry});assert.equal(prepared.status,200);
 const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),j=pair.publicKey.export({format:'jwk'});const publicKey=Buffer.concat([Buffer.from([4]),Buffer.from(j.x!,'base64url'),Buffer.from(j.y!,'base64url')]).toString('base64url');
 const signature=sign('sha256',Buffer.from(browserRegistrationMessage(prepared.body.reservation as string,publicKey)),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 const pending=await raw('/identity/entry/complete','POST',b,{reservation:prepared.body.reservation,publicKey,signature});assert.equal(pending.status,202);const effect=host.poll({'x-zeroos-host-key':key})!;assert.ok(host.respond({'x-zeroos-host-key':key},{id:effect.id,digest:effect.digest,decision:'approve-fresh'}));
 const done=await raw('/identity/entry/complete','POST',b,{reservation:prepared.body.reservation,publicKey,signature});assert.equal(done.status,200);
 return {cookie:done.cookie!,call:async(path:string,method='GET')=>{const body=createHash('sha256').update('').digest('hex'),at=Date.now(),nonce=randomBytes(16).toString('base64url'),sessionId=done.body.sessionId;
 const signature=sign('sha256',Buffer.from(JSON.stringify(['zeroos-request-v1',sessionId,method,origin+path,at,nonce,'','',body])),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 return raw(path,method,{...b,Cookie:done.cookie!,'x-zeroos-proof':Buffer.from(JSON.stringify({sessionId,at,nonce,body,signature})).toString('base64url')});}};
 }
 async function python(mode:string,extra:Record<string,unknown>={}){
 const home=join(dir,'home');await mkdir(home,{recursive:true});const child=spawn('/usr/bin/python3',['-I','-B',resolve('scripts/identity-startup-fixture.py')],{env:{PATH:'/usr/bin:/bin',HOME:home,TMPDIR:dir,XDG_CONFIG_HOME:home,XDG_DATA_HOME:home,XDG_CACHE_HOME:home},stdio:['pipe','pipe','pipe']});
 let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);child.stdin.end(JSON.stringify({origin,launcher,key,mode,...extra})+'\n');const [code]=await once(child,'exit');assert.equal(code,0,err);return JSON.parse(out) as {code:number;iterations:number;lifecycleEvents:string[];cleanup:boolean[];snapshots:{lifecycle?:string}[];startupError:boolean;ok?:boolean;target?:unknown;off?:boolean};
 }
 return {raw,browser,python,calls,host,runtime,unavailable:()=>{healthUnavailable=true;},onHealth:(callback:(count:number)=>Promise<void>)=>{onHealth=callback;},close:async()=>{host.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await runtime.close({timeoutMs:200});await rm(dir,{recursive:true,force:true});}};
}
test('Run19 enabled actual launcher main defers unsigned Start, monitors owned health, and cleans up only after explicit Stop',async t=>{
 lifecycle='off';starts=0;stops=0;const f=await fixture();t.after(f.close);
 const b=await f.browser();f.onHealth(async count=>{if(count===5)assert.equal((await b.call('/lifecycle/start','POST')).status,202);});
 const result=await f.python('main');
 assert.equal(result.startupError,false,'authorized browser Start must not be followed by fatal launcher Start refusal');
 assert.equal(result.code,0);assert.ok(result.iterations>=4);assert.deepEqual(result.cleanup,[true]);assert.equal(starts,1);assert.equal(stops,1);
 assert.equal(f.calls.filter(c=>c.path==='/lifecycle/start'&&!c.signed).length,0);
 assert.equal(f.calls.filter(c=>c.path==='/lifecycle/status').length,2,'only existing cleanup before/after Stop may attempt protected detailed status');
 assert.ok(result.snapshots.some(s=>s.lifecycle==='starting'),'monitor must use verified summary, not unavailable Admin response');
});
test('Packaged launcher without the release helper inventory still refuses with exit 21 and never starts',async t=>{
 lifecycle='off';starts=0;stops=0;const f=await fixture();t.after(f.close);
 const result=await f.python('main',{withoutInventory:true});
 assert.equal(result.code,21);assert.equal(starts,0);assert.equal(result.iterations,0);
});
test('Run19 enabled F2 active/off observation refuses target; explicit ordinary safety Stop remains available',async t=>{
 const f=await fixture();t.after(f.close);
 for(const state of ['active','off','recovery']){lifecycle=state;const before=stops;const result=await f.python('observe');assert.equal(result.ok,false);assert.equal(result.target,undefined);assert.equal(stops,before);}
 lifecycle='active';const result=await f.python('stop');assert.equal(result.off,true);
 assert.equal(f.calls.filter(c=>c.path==='/ai-runtime/requests'&&c.status===401).length,3);
});
test('Run19 disabled controller retains exactly one legacy Start and clean safety Stop',async t=>{
 lifecycle='off';starts=0;stops=0;const f=await fixture(true);t.after(f.close);const result=await f.python('main');assert.equal(result.code,0);assert.ok(result.iterations>=4);assert.equal(starts,1);assert.equal(stops,1);assert.equal(f.calls.filter(c=>c.path==='/lifecycle/start').length,1);
});
test('Run19 guarded browser Start after accepted Stop cannot restart; cookie/launcher remain insufficient',async t=>{
 lifecycle='off';starts=0;stops=0;const f=await fixture();t.after(f.close);const b=await f.browser();assert.equal((await f.raw('/lifecycle/start','POST')).status,401);assert.equal((await f.raw('/config','GET',{Cookie:b.cookie})).status,401);assert.equal((await b.call('/conversations')).status,200);
 assert.equal((await f.raw('/lifecycle/stop','POST')).status,202);assert.notEqual((await b.call('/lifecycle/start','POST')).status,202);assert.equal(starts,0);assert.equal(stops,1);
});

test('Run19 monitoring independently reports owned lifecycle when detailed Admin status refuses',async t=>{
 lifecycle='ready';const f=await fixture();t.after(f.close);const result=await f.python('monitor');assert.ok(result.iterations>=4);assert.ok(result.snapshots.every(s=>s.lifecycle==='ready'),'denied Admin read must not erase the owned lifecycle summary');
});

test('owned health uses current Supervisor completion, not an old OFF receipt',async t=>{
 lifecycle='off';const f=await fixture();t.after(f.close);
 assert.equal((await f.raw('/health')).body.shutdownComplete,false,'initial OFF is not a shutdown receipt');
 shutdownCompletedAt='2026-11-07T18:00:00.000Z';
 assert.equal((await f.raw('/health')).body.shutdownComplete,true);
 unsettledOffWork=true;
 assert.equal((await f.raw('/health')).body.shutdownComplete,false,'retained OFF work or a dirty current session invalidates the old receipt');
 assert.equal((await f.raw('/health','GET',{'X-ZeroOS-Session':''})).body.shutdownComplete,undefined,'anonymous health exposes no native completion proof');
});

test('Run19 initial OFF while waiting for browser is not shutdown or READY',async t=>{
 lifecycle='off';starts=0;stops=0;const f=await fixture();t.after(f.close);const result=await f.python('main');assert.equal(result.code,0);assert.ok(result.iterations>=4);assert.equal(starts,0);assert.equal(stops,1);assert.deepEqual(result.lifecycleEvents,['native-exit','stop-post']);assert.ok(result.snapshots.every(s=>s.lifecycle==='off'));
});
test('Run19 actual owned child loss fails without claiming clean OFF',async t=>{
 lifecycle='ready';const f=await fixture();t.after(f.close);const result=await f.python('loss');assert.equal(result.code,1);assert.deepEqual(result.cleanup,[false]);assert.ok(result.iterations>=4);
});
test('Run19 Python closed metadata and summary projections refuse malformed/unknown inputs',()=>{
 execFileSync('/usr/bin/python3',['-I','-B',resolve('scripts/identity-startup.test.py')],{env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME,TMPDIR:process.env.TMPDIR}});
});

test('Run19 concurrent signed Start and safety Stop finish OFF without duplicate Start',async t=>{
 lifecycle='off';starts=0;stops=0;const f=await fixture();t.after(f.close);const b=await f.browser();
 const results=await Promise.all([b.call('/lifecycle/start','POST'),f.raw('/lifecycle/stop','POST')]);
 assert.equal(results[1].status,202);assert.ok([202,401,403].includes(results[0].status));assert.ok(starts<=1);assert.equal(stops,1);assert.equal(lifecycle,'off');
 assert.notEqual((await b.call('/lifecycle/start','POST')).status,202);assert.equal(lifecycle,'off');
});

test('Run19 unavailable ownership observation has no invented target and cannot establish OFF',async t=>{
 const f=await fixture();t.after(f.close);f.unavailable();const observed=await f.python('observe');assert.equal(observed.ok,true);assert.equal(observed.target,null);assert.equal((await f.python('stop')).off,false);assert.ok(f.calls.every(c=>c.method==='GET'));
});
test('Run19 recovery then OFF does not fabricate a shutdown receipt or tear down before native intent',async t=>{
 lifecycle='recovery';starts=0;stops=0;const f=await fixture();t.after(f.close);f.onHealth(async count=>{if(count>=5)lifecycle='off';});const result=await f.python('main');assert.equal(result.code,0);assert.ok(result.iterations>=4);assert.equal(starts,0);assert.equal(stops,1);assert.deepEqual(result.lifecycleEvents,['native-exit','stop-post']);assert.ok(result.snapshots.some(s=>s.lifecycle==='recovery'));assert.ok(result.snapshots.some(s=>s.lifecycle==='off'));
});

// Run32: no native signal may be needed to finish a browser-originated shutdown.
test('Run32 browser OFF marked by Supervisor ends enabled launcher; unmarked OFF remains waiting',async t=>{
 lifecycle='off';shutdownCompletedAt=null;starts=0;stops=0;const f=await fixture();t.after(f.close);
 const b=await f.browser();f.onHealth(async count=>{if(count===5){assert.equal((await b.call('/lifecycle/stop','POST')).status,202);shutdownCompletedAt='2026-10-20T12:00:00.000Z';}});
 try {const result=await f.python('main');assert.equal(result.code,0);assert.ok(result.iterations<4,'browser Shutdown must close before injected native signal');assert.deepEqual(result.cleanup,[true]);assert.equal(stops,1);}finally{shutdownCompletedAt=null;}
});

test('failed explicit terminal Stop retains the same local Admin and native entry without granting anonymous access',async t=>{
 lifecycle='ready';const f=await fixture(false,'recovery');t.after(f.close);const b=await f.browser();
 const stopped=await b.call('/lifecycle/stop?wait=terminal','POST');
 assert.equal(stopped.status,202);assert.equal(stopped.body.lifecycle,'recovery');
 assert.equal((await b.call('/lifecycle/status')).status,200,'failed shutdown must retain the original Admin child');
 assert.equal((await f.raw('/lifecycle/status')).status,401);
 assert.equal((await f.raw('/lifecycle/status','GET',{Cookie:b.cookie})).status,401);
 const reopened=await f.browser();assert.equal((await reopened.call('/lifecycle/status')).status,200,'the same native lane can still open a fresh Admin entry');
});

test('immediate Stop response retains the pending fence through delayed Recovery',async t=>{
 let finish!:()=>void;const transition=new Promise<void>(r=>{finish=r;});
 lifecycle='ready';const f=await fixture(false,'stopping',transition);t.after(f.close);const b=await f.browser();
 try{
  const response=await b.call('/lifecycle/stop','POST');assert.equal(response.status,202);assert.equal(response.body.lifecycle,'stopping');
  assert.equal(f.host.prepareContentReservation(),null,'no pairing material during Stop');
  lifecycle='recovery';finish();await new Promise<void>(r=>setImmediate(r));
  assert.equal((await b.call('/lifecycle/status')).status,200);
  assert.ok(f.host.prepareContentReservation(),'fence releases after failed Stop without permanently killing native proof');
 }finally{finish();}
});

test('immediate Stop fences new material but retires Admin only after delayed clean OFF',async t=>{
 let finish!:()=>void;const transition=new Promise<void>(r=>{finish=r;});
 lifecycle='ready';const f=await fixture(false,'stopping',transition);t.after(f.close);const b=await f.browser();
 try{
  assert.equal((await b.call('/lifecycle/stop','POST')).status,202);
  assert.equal((await b.call('/lifecycle/status')).status,200,'existing Admin remains while Stop is pending');
  assert.equal(f.host.prepareContentReservation(),null);
  lifecycle='off';shutdownCompletedAt='2026-11-07T18:00:01.000Z';finish();await new Promise<void>(r=>setImmediate(r));
  assert.equal((await b.call('/lifecycle/status')).status,403);
  assert.equal(f.host.prepareContentReservation(),null);
 }finally{finish();}
});
