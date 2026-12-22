/** 69169 C1: the Network page rules in the API. Phone access On/Off and Restart stay live while zeroOS runs; Home
 *  network and Expert settings are refused while it runs. Mac admin only, same guard as the N1 status read.
 *  Synthetic sources and a synthetic control; no network, native command or SDK start. */
import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';
import {Readable} from 'node:stream';import {EventEmitter} from 'node:events';import type {IncomingMessage,ServerResponse} from 'node:http';
import {assertP3NetworkStatus,P3_NETWORK_STATUS_ENDPOINT,P3_NETWORK_CONTROL_ENDPOINT,P3_NETWORK_CONTROL_ACTIONS} from '../shared/contracts/p3NetworkStatus.js';
import {PRIVATE_CONNECTION_ENDPOINT} from '../shared/contracts/privateConnection.js';
import {classifyIdentityRoute} from '../shared/contracts/identityRoutes.js';
import {p3NetworkStatus,attachP3NetworkSource,type P3NetworkSource} from './p3NetworkStatus.js';
import {createP3LinkHealth} from './p3LinkHealth.js';
import {custodyFixture} from './p3Custody.fixture.js';import {createIdentityRuntime} from './identity.js';import {syntheticHostEntryAuthority,syntheticNativeConfirmation,readJson} from './identity.fixture.js';
import {createIdentityRouteHandler} from './routes/identity.js';import {withStoppedHostConfiguration,status as getSupervisorStatus} from './supervisor.js';
import {registerHostRunState,hostRunState,HOST_SETTINGS_LOCKED_CODE,HOST_SETTINGS_LOCKED_COPY,type HostRunState} from './hostRunState.js';
import type {P3PhoneLinkControl} from './p3PhoneLink.js';

const FP='ab'.repeat(31)+'c0d9',SERVER='srvabcdefgh234567ab';
const FORBIDDEN=/tskey|secret|@|\.ts\.net|mac|device|iphone|passkey|udid|team ?id|nodekey|100\.\d+\.\d+\.\d+|fd7a:/i;
const custody={state:'configured',serverId:SERVER,expiresAt:'2027-01-02T03:04:05.000Z'} as never;
function fakeControl(over:Partial<P3PhoneLinkControl>={}){
 const acts:string[]=[];let access:'on'|'off'='on',last:ReturnType<P3PhoneLinkControl['lastChange']>=null;
 const c:P3PhoneLinkControl={access:()=>access,change:()=>'idle',lastChange:()=>last,available:()=>true,
  act:async a=>{acts.push(a);if(a==='restart'&&access==='off')return 'off';if(a==='phone-access-off')access='off';if(a==='phone-access-on')access='on';last={action:a,result:'done',at:'2026-11-12T10:00:00.000Z'};return 'done';},...over};
 return {c,acts};
}
const resource=()=>{const h=createP3LinkHealth();h.ready();return {readiness:()=>'ready',linkHealth:()=>h.view(),recentLog:()=>[]};};
const source=(over:Partial<P3NetworkSource>={}):P3NetworkSource=>({resource,custody:()=>custody,provider:()=>({state:'configured',fingerprint:FP}) as never,invitesReady:()=>true,removalCleanup:()=>false,...over});

test('C1 N1 status: phone access block and the settings lock follow the run state; schema stays closed',()=>{
 const {c}=fakeControl();
 const running=p3NetworkStatus(source({control:()=>c,runState:()=>'running'}));
 assert.deepEqual(running.phoneAccess,{setting:'on',change:'idle',controls:'available',lastChange:null});
 assert.deepEqual(running.settings,{homeNetwork:'locked',expert:'locked'});assertP3NetworkStatus(running);
 assert.deepEqual(p3NetworkStatus(source({control:()=>c,runState:()=>'off'})).settings,{homeNetwork:'editable',expert:'editable'});
 assert.deepEqual(p3NetworkStatus(source({control:()=>c,runState:()=>'changing'})).settings.expert,'locked');
 assert.equal(p3NetworkStatus(source({control:()=>c,runState:()=>{throw Error('x');}})).settings.homeNetwork,'locked','an unreadable state never unlocks');
 assert.equal(p3NetworkStatus(source()).phoneAccess,null,'no control composed: no switch');
 const broken=p3NetworkStatus(source({control:()=>({...c,available:()=>false})}));assert.equal(broken.phoneAccess?.controls,'unavailable');
 assert.throws(()=>assertP3NetworkStatus({...running,phoneAccess:{...running.phoneAccess!,setting:'maybe'}}));
 assert.throws(()=>assertP3NetworkStatus({...running,settings:{homeNetwork:'locked',expert:'locked',extra:1}}));
 assert.throws(()=>assertP3NetworkStatus({...running,phoneAccess:{...running.phoneAccess!,lastChange:{action:'reboot',result:'done',at:'2026-11-12T10:00:00.000Z'}}}));
 assert.doesNotMatch(JSON.stringify(running),FORBIDDEN);
});

test('C1 routes: control is Mac admin only and live while running; settings writes refused while running with one plain line',async t=>{
 assert.equal(classifyIdentityRoute('POST',P3_NETWORK_CONTROL_ENDPOINT),'admin');assert.deepEqual([...P3_NETWORK_CONTROL_ACTIONS],['phone-access-on','phone-access-off','restart']);
 const cleanup:(()=>unknown)[]=[],context=Object.create(t) as test.TestContext;context.after=fn=>{cleanup.push(fn as ()=>unknown);};const f=await custodyFixture(context,'configured');
 let declined=0;
 const identity=createIdentityRuntime({reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},directory:path.join(f.root,'identity'),listenerAudience:'host-local',remotePreview:true,hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>{declined++;return null;}}});
 assert.equal(await identity.open(),'ready');const host=await identity.issueHostSession({description:'synthetic network control'}),admin=identity.admit(host.token,'admin')!;
 let run:HostRunState='running';const supervisorState=hostRunState();registerHostRunState(()=>run);
 let control:P3PhoneLinkControl|undefined=fakeControl().c;
 attachP3NetworkSource(identity,source({control:()=>control}));
 t.after(async()=>{admin.release();await identity.close({timeoutMs:1000});for(const done of cleanup)await done();});
 const handler=createIdentityRouteHandler(identity,f.binding,withStoppedHostConfiguration);
 const call=async(o:{path?:string;method?:string;origin?:string;cookie?:string|null;search?:string;body?:unknown}={})=>{
  const raw=o.body===undefined?[]:[Buffer.from(typeof o.body==='string'?o.body:JSON.stringify(o.body))];
  const req=Object.assign(Readable.from(raw),{method:o.method??'POST',headers:{origin:o.origin??'http://127.0.0.1:8080','content-type':'application/json',...(o.cookie===null?{}:{cookie:'zeroos_identity='+(o.cookie??host.token)})}}) as IncomingMessage;
  const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:any;
  const handled=await handler({req,res,url:new URL('http://127.0.0.1:8080'+(o.path??P3_NETWORK_CONTROL_ENDPOINT)+(o.search??'')),readJson,sendJson:(_r,s,b)=>{status=s;value=b;}});
  return {handled,status,value};
 };
 assert.equal(supervisorState,'off','the Supervisor registers its probe when loaded; a fresh process is off');
 const before=JSON.stringify(getSupervisorStatus());
 // live while running
 const restart=await call({body:{action:'restart'}});assert.equal(restart.status,200,JSON.stringify(restart.value));
 assert.equal(restart.value.data.result,'done');assertP3NetworkStatus(restart.value.data.status);assert.equal(restart.value.data.status.phoneAccess.lastChange.action,'restart');
 const off=await call({body:{action:'phone-access-off'}});assert.equal(off.status,200);assert.equal(off.value.data.status.phoneAccess.setting,'off');
 const refused=await call({body:{action:'restart'}});assert.deepEqual([refused.status,refused.value],[409,{ok:false,code:'ZEROOS-NETWORK-OFF',error:{message:'Turn on phone access first.'}}]);
 assert.equal((await call({body:{action:'phone-access-on'}})).status,200);
 assert.equal(JSON.stringify(getSupervisorStatus()),before,'no Supervisor transition, recovery hold or restart from a phone-link action');
 // guard: same as the status read
 for(const bad of [{cookie:null},{cookie:'not-a-session'},{origin:'http://evil.example'},{origin:'http://127.0.0.1:8081'},{search:'?x=1'}]){
  const r=await call({...bad,body:{action:'restart'}});assert(r.status===401||r.status===403||r.status===400||r.status===404,JSON.stringify([bad,r.status]));assert.equal(r.value?.data,undefined);
 }
 assert.notEqual((await call({method:'GET'})).status,200);
 for(const body of [{},{action:'reboot'},{action:'restart',extra:1},'not json',[]]){
  const r=await call({body});assert.deepEqual([r.status,r.value],[400,{ok:false,code:'ZEROOS-NETWORK-400',error:{message:"Phone access didn't change. The request wasn't in the expected form. Reload this page and try again."}}],JSON.stringify(body));
 }
 // busy, not working, not composed
 run='changing';const busy=await call({body:{action:'restart'}});assert.deepEqual([busy.status,busy.value.code,busy.value.error.message],[409,'ZEROOS-NETWORK-BUSY','Phone access is changing. Try again in a minute.']);run='running';
 control=fakeControl({act:async()=>'busy'}).c;assert.equal((await call({body:{action:'restart'}})).value.code,'ZEROOS-NETWORK-BUSY');
 control=fakeControl({act:async()=>'not-working'}).c;const nw=await call({body:{action:'restart'}});assert.equal(nw.status,200);assert.equal(nw.value.data.result,'not-working');
 control=fakeControl({available:()=>false}).c;const un=await call({body:{action:'restart'}});assert.deepEqual([un.status,un.value],[503,{ok:false,code:'ZEROOS-NETWORK-503',error:{message:"Phone access didn't change. The phone link isn't responding to controls right now. Stop and start zeroOS, then try again."}}]);
 control=fakeControl({act:async()=>{throw Error('tskey-client-SYNTHETIC_ONLY');}}).c;const th=await call({body:{action:'restart'}});assert.equal(th.status,503);assert.doesNotMatch(JSON.stringify(th.value),/tskey/);
 control=undefined;assert.equal((await call({body:{action:'restart'}})).status,503);control=fakeControl().c;
 run='off';assert.equal((await call({body:{action:'restart'}})).status,200,'phone access and Restart work on the OFF screen too (no session mark, no integrity hold)');run='running';
 // A5.1-1: Home network and Expert settings read-only while running; refused before the body is read
 for(const state of ['running','changing'] as const){run=state;
  for(const body of [{routeAction:'remove'},{routeAction:'select-current'},{origin:'https://zeroos.home.arpa'}]){
   const r=await call({path:PRIVATE_CONNECTION_ENDPOINT,body});assert.deepEqual([r.status,r.value],[409,{ok:false,code:HOST_SETTINGS_LOCKED_CODE,error:{message:HOST_SETTINGS_LOCKED_COPY}}],state+JSON.stringify(body));
  }
 }
 run='running';const read=await call({path:PRIVATE_CONNECTION_ENDPOINT,method:'GET'});assert.notEqual(read.value?.code,HOST_SETTINGS_LOCKED_CODE,'reading stays allowed');
 const wrong=await call({path:PRIVATE_CONNECTION_ENDPOINT,origin:'http://127.0.0.1:8080',cookie:null,body:{routeAction:'remove'}});assert.notEqual(wrong.value?.code,HOST_SETTINGS_LOCKED_CODE,'the admin guard runs first');
 run='off';const offWrite=await call({path:PRIVATE_CONNECTION_ENDPOINT,body:{routeAction:'nonsense'}});assert.notEqual(offWrite.value?.code,HOST_SETTINGS_LOCKED_CODE,'off: the existing stopped-host owner decides');
 // A locked save, a read or an unrelated configuration error must not pose as a browser failure.
 const logs=async()=>{
  const result=await call({method:'GET',path:P3_NETWORK_STATUS_ENDPOINT});
  assert.equal(result.status,200);
  assertP3NetworkStatus(result.value.data);
  return result.value.data.log;
 };
 assert.deepEqual(await logs(),[]);
 const canary='fixture-never-log.test';
 const snapshot=()=>identity.privateConnectionSetup(admin,f.binding);
 const original=snapshot();
 assert.ok(original.profile);
 // A comma in a property name must not turn unrelated input into a browser save.
 for(const malformed of [
  {'configurationSha256,expectedRevision':original.configurationSha256,profile:{}},
  {configurationSha256:original.configurationSha256,'expectedRevision,profile':original.revision},
  {'configurationSha256,expectedRevision,profile':true},
 ]){
  const refused=await call({path:PRIVATE_CONNECTION_ENDPOINT,body:malformed});
  assert.equal(refused.status,403);
  assert.equal(declined,0,'malformed settings never request approval');
  assert.deepEqual(snapshot(),original);
  assert.deepEqual(await logs(),[],'malformed fields must not be logged as a browser save');
 }
 const profile={version:1,origin:'https://'+canary+':8443',rpId:canary,bindAddress:'127.0.0.1',serviceMode:original.profile.serviceMode,
  certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}};
 const body={expectedRevision:original.revision,configurationSha256:original.configurationSha256,profile};
 for(let n=0;n<2;n++){
  const bad=await call({path:PRIVATE_CONNECTION_ENDPOINT,body});
  assert.equal(bad.status,403);
  assert.equal(declined,n+1,'well-formed save reached confirmation and was refused');
  assert.deepEqual(snapshot(),original,'failed save keeps the confirmed profile, digest and revision');
  assert.ok(!JSON.stringify(bad.value).includes(canary));
  const log=await logs();
  assert.deepEqual(log.map((e:{line:string})=>e.line),['[private] Browser address save not confirmed']);
  assert.throws(()=>assertP3NetworkStatus({...p3NetworkStatus(source()),log:[{...log[0],line:log[0].line+' canary'}]}));
 }
 registerHostRunState(()=>{throw Error('x');});assert.equal(hostRunState(),'unknown');
 const unk=await call({path:PRIVATE_CONNECTION_ENDPOINT,body:{routeAction:'nonsense'}});assert.notEqual(unk.value?.code,HOST_SETTINGS_LOCKED_CODE,'unknown: the stopped-host owner stays the authority');
});

test('FU1 admin wording: what happened, why, what to do; no "Contact your Admin"; no Mac/device/iPhone/passkey',async()=>{
 const {P3_NETWORK_COPY}=await import('../shared/contracts/p3NetworkStatus.js');
 // FU2: the phone invitation (ZEROOS-P3-NOT-READY) and phone setup refusals are covered by the same guard, and the route source uses them.
 assert.deepEqual(Object.keys(P3_NETWORK_COPY),['badRequest','unavailable','busy','off','statusUnavailable','inviteKeyNotReplaced','invitePhoneLinkNotReady','setupNotConfirmed']);
 const route=(await import('node:fs')).readFileSync(new URL('./routes/identity.ts',import.meta.url),'utf8');
 assert.match(route,/code:'ZEROOS-P3-NOT-READY',error:\{message:P3_NETWORK_COPY\.invitePhoneLinkNotReady\}/);assert.match(route,/replace\?P3_PROVIDER_REPLACE_REFUSED:P3_NETWORK_COPY\.setupNotConfirmed/);
 assert.doesNotMatch(route,/iPhone service setup was not confirmed/);
 for(const [k,v] of Object.entries(P3_NETWORK_COPY)){
  assert.doesNotMatch(v,/Contact your Admin/i,k);assert.doesNotMatch(v,/\bmac\b|device|iphone|passkey/i,k);
  assert.ok(v.split(/(?<=\.)\s+/).every(sentence=>sentence.split(/\s+/).length<=14),k+': short sentences');
 }
 for(const k of ['badRequest','unavailable','statusUnavailable','inviteKeyNotReplaced','invitePhoneLinkNotReady','setupNotConfirmed'] as const)assert.ok(P3_NETWORK_COPY[k].split('. ').length>=2,k+': says what happened and what to do');
});
