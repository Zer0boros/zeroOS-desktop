/** 69169 N1: read-only network status. Closed schema, fixed tokens, Mac admin only. Synthetic sources only; no
 *  network, native command or SDK start. */
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Readable} from 'node:stream';import {EventEmitter} from 'node:events';import type {IncomingMessage,ServerResponse} from 'node:http';
import {assertP3NetworkStatus,P3_NETWORK_STATUS_ENDPOINT} from '../shared/contracts/p3NetworkStatus.js';
import {classifyIdentityRoute} from '../shared/contracts/identityRoutes.js';
import {p3NetworkStatus,attachP3NetworkSource,p3NetworkSourceFor,type P3NetworkSource,type P3NetworkResource} from './p3NetworkStatus.js';
import {createP3LinkHealth,readP3LinkLogTail,P3_LINK_LOG_FILE} from './p3LinkHealth.js';
import {custodyFixture} from './p3Custody.fixture.js';import {createIdentityRuntime} from './identity.js';import {syntheticHostEntryAuthority,syntheticNativeConfirmation,readJson} from './identity.fixture.js';
import {createIdentityRouteHandler} from './routes/identity.js';import {withStoppedHostConfiguration} from './supervisor.js';

const FP='ab'.repeat(31)+'c0d9',SERVER='srvabcdefgh234567ab';
const custody={state:'configured',serverId:SERVER,expiresAt:'2027-01-02T03:04:05.000Z'} as never;
function resource(readiness:string,extra:Partial<P3NetworkResource>={}):P3NetworkResource{
 let t=Date.parse('2026-11-12T10:00:00.000Z');const h=createP3LinkHealth(()=>t);
 h.ready();t+=1000;h.health({control:'ok',derp:'degraded',net:'up'});h.dropped('not-authorized');h.refused('sni');h.reached();
 return {readiness:()=>readiness,linkHealth:()=>h.view(),recentLog:()=>[{at:'2026-11-12T10:00:00.000Z',line:'[private] phone link ready'}],...extra};
}
const source=(over:Partial<{[K in keyof P3NetworkSource]:P3NetworkSource[K]}>={}):P3NetworkSource=>({resource:()=>resource('ready'),custody:()=>custody,provider:()=>({state:'configured',fingerprint:FP}) as never,invitesReady:()=>true,removalCleanup:()=>false,...over});
const FORBIDDEN=/tskey|secret|@|\.ts\.net|mac|device|iphone|passkey|udid|team ?id|nodekey|100\.\d+\.\d+\.\d+|fd7a:/i;

test('N1 contract: hosted control, closed schema, masked key, fixed tokens, nothing secret',()=>{
 const v=p3NetworkStatus(source());
 assert.equal(v.schema,1);assert.equal(v.control,'hosted');assert.deepEqual(v.network,{type:'private-phone-network',control:'hosted',selfHosted:'disabled'});
 assert.equal(v.phoneConnection.state,'ready');assert.deepEqual(v.health?.control,'ok');assert.equal(v.health?.derp,'degraded');
 assert.equal(v.keys.inviteClient.state,'saved');assert.equal(v.keys.inviteClient.masked,'••••c0d9');assert.equal(v.keys.serverJoinKey,'used-at-setup');
 assert.equal(v.identity.hostname,'zeroos.home.arpa');assert.equal(v.identity.serverTag,'tag:zeroos-server-'+SERVER);
 assert.equal(v.invitesCanBeMade,true);assert.equal(v.removalCleanup.enabled,false);assert.equal(v.readiness.networkRules,'not-checked');assert.equal(v.homeNetwork.reachable,'not-checked');
 assert.equal(v.phoneLink.certificateExpiresAt,'2027-01-02T03:04:05.000Z');assert.equal(v.readiness.phonesReached15m,1);
 assert(Object.values(v.turnedAway.drops).reduce((a,b)=>a+b,0)>=1);assert.equal(v.log.length,1);
 assert.doesNotMatch(JSON.stringify(v),FORBIDDEN);assert(!JSON.stringify(v).includes(FP));
 assert.throws(()=>assertP3NetworkStatus({...v,extra:1}));assert.throws(()=>assertP3NetworkStatus({...v,control:'self-hosted'}));
 assert.throws(()=>assertP3NetworkStatus({...v,log:[{at:v.log[0]!.at,line:'[private] node=phone.example.ts.net'}]}));
});

test('N1 contract: not set up, off, starting, not working; failing sources degrade to safe tokens',()=>{
 assert.equal(p3NetworkStatus(source({custody:()=>undefined,resource:()=>undefined})).phoneConnection.state,'not-set-up');
 const empty=p3NetworkStatus({resource:()=>undefined,custody:()=>undefined,provider:()=>undefined,invitesReady:()=>false,removalCleanup:()=>false});
 assert.equal(empty.keys.inviteClient.state,'unavailable');assert.equal(empty.invitesCanBeMade,false);assert.deepEqual(empty.log,[]);assert.equal(empty.health,null);
 assert.equal(p3NetworkStatus(source({resource:()=>undefined})).phoneConnection.state,'off');
 assert.equal(p3NetworkStatus(source({resource:()=>resource('starting')})).phoneConnection.state,'starting');
 const failed=p3NetworkStatus(source({resource:()=>resource('failed')}));
 assert.equal(failed.phoneConnection.state,'not-working');assert.equal(failed.health,null);assert.equal(failed.invitesCanBeMade,false);
 const boom=()=>{throw new Error('tskey-client-SYNTHETIC_ONLY');};
 const v=p3NetworkStatus(source({provider:boom,invitesReady:boom,removalCleanup:boom,resource:()=>resource('ready',{linkHealth:boom,recentLog:boom})}));
 assert.equal(v.keys.inviteClient.state,'unavailable');assert.equal(v.invitesCanBeMade,false);assert.deepEqual(v.log,[]);assert.doesNotMatch(JSON.stringify(v),/tskey/);
 assert.equal(p3NetworkStatus(source({provider:()=>({state:'absent'}) as never})).keys.inviteClient.state,'not-saved');
});

test('N1 log tail: only allowlisted lines from owner-only files; tampered, linked or open files give nothing',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'p3-n1-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));fs.chmodSync(dir,0o700);
 const file=path.join(dir,P3_LINK_LOG_FILE);
 fs.writeFileSync(file,['2026-11-12T10:00:00.000Z [private] phone link ready','2026-11-12T10:00:01.000Z [private] node=phone.example.ts.net secret','garbage','2026-11-12T10:00:02.000Z [private] phone link health control=ok derp=ok net=up',''].join('\n'),{mode:0o600});
 assert.deepEqual(readP3LinkLogTail(dir).map(e=>e.line),['[private] phone link ready','[private] phone link health control=ok derp=ok net=up']);
 assert.equal(readP3LinkLogTail(dir,1).length,1);assert.deepEqual(readP3LinkLogTail('relative'),[]);
 fs.chmodSync(file,0o644);assert.deepEqual(readP3LinkLogTail(dir),[],'group/other readable file refused');fs.chmodSync(file,0o600);
 fs.chmodSync(dir,0o755);assert.deepEqual(readP3LinkLogTail(dir),[],'open dir refused');fs.chmodSync(dir,0o700);
 const lines=['[private] phone link ready','[private] phone link exited code=1 stage=wait-deadline','[private] phone link exited code=signal stage=unknown','[private] p3-refused stage=sni code=ZP-103',
  '[private] p3-refused suppressed=3 window=60s sni=2','[private] p3-dropped stage=sidecar reason=not-authorized','[private] p3-dropped suppressed=2 window=60s capacity=2','[private] phone link health control=unreachable derp=unknown net=down'];
 const base=p3NetworkStatus(source());for(const line of lines)assert.doesNotThrow(()=>assertP3NetworkStatus({...base,log:[{at:'2026-11-12T10:00:00.000Z',line}]}),line);
 const other=path.join(dir,'elsewhere');fs.renameSync(file,other);fs.symlinkSync(other,file);assert.deepEqual(readP3LinkLogTail(dir),[],'symlink refused');
});

test('N1 route: classified admin; Mac admin GET only; wrong origin, query, no session or POST refused; plain error copy',async t=>{
 assert.equal(classifyIdentityRoute('GET',P3_NETWORK_STATUS_ENDPOINT),'admin');
 const cleanup:(()=>unknown)[]=[],context=Object.create(t) as test.TestContext;context.after=fn=>{cleanup.push(fn as ()=>unknown);};const f=await custodyFixture(context,'configured');
 const identity=createIdentityRuntime({reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},directory:path.join(f.root,'identity'),listenerAudience:'host-local',remotePreview:true,hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:syntheticNativeConfirmation});
 assert.equal(await identity.open(),'ready');const host=await identity.issueHostSession({description:'synthetic network status'}),admin=identity.admit(host.token,'admin')!;
 let current:P3NetworkSource|null=source();const delegate=<K extends keyof P3NetworkSource>(k:K)=>((...a:unknown[])=>(current as any)[k](...a)) as P3NetworkSource[K];
 const holder:P3NetworkSource={resource:delegate('resource'),custody:delegate('custody'),provider:delegate('provider'),invitesReady:delegate('invitesReady'),removalCleanup:delegate('removalCleanup')};
 assert.equal(p3NetworkSourceFor(identity),undefined);attachP3NetworkSource(identity,holder);assert.equal(p3NetworkSourceFor(identity),holder);assert.throws(()=>attachP3NetworkSource(identity,holder));
 t.after(async()=>{admin.release();await identity.close({timeoutMs:1000});for(const done of cleanup)await done();});
 const call=async(o:{method?:string;origin?:string;cookie?:string|null;search?:string;network?:P3NetworkSource|null}={})=>{
  const req=Object.assign(Readable.from([]),{method:o.method??'GET',headers:{origin:o.origin??'http://127.0.0.1:8080',...(o.cookie===null?{}:{cookie:'zeroos_identity='+(o.cookie??host.token)})}}) as IncomingMessage;
  const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:any;
  current=o.network===null?null:(o.network??source());
  const handled=await createIdentityRouteHandler(identity,f.binding,withStoppedHostConfiguration)({req,res,url:new URL('http://127.0.0.1:8080'+P3_NETWORK_STATUS_ENDPOINT+(o.search??'')),readJson,sendJson:(_r,s,b)=>{status=s;value=b;}});
  return {handled,status,value};
 };
 const ok=await call();assert.equal(ok.status,200,JSON.stringify(ok.value));assert.equal(ok.value.ok,true);assertP3NetworkStatus(ok.value.data);assert.equal(ok.value.data.control,'hosted');
 assert.doesNotMatch(JSON.stringify(ok.value),FORBIDDEN);
 const none=await call({cookie:null});assert(none.status===401||none.status===403,String(none.status));assert.equal(none.value?.data,undefined);
 const bogus=await call({cookie:'not-a-session'});assert(bogus.status===401||bogus.status===403,String(bogus.status));
 const origin=await call({origin:'http://evil.example'});assert.equal(origin.status,403);assert.equal(origin.value?.data,undefined);
 const query=await call({search:'?x=1'});assert.notEqual(query.status,200);assert.equal(query.value?.data,undefined);
 const post=await call({method:'POST'});assert.notEqual(post.status,200);assert.equal(post.value?.data,undefined);
 const fail=await call({network:source({custody:()=>({state:'configured',serverId:'not-a-server-id'}) as never})});
 assert.equal(fail.status,503);assert.deepEqual(fail.value,{ok:false,error:{message:"Network status can't be shown. Its details couldn't be read right now. Reload this page. If it keeps happening, stop and start zeroOS."}});
 const bare=createIdentityRuntime({directory:null,listenerAudience:'host-local'});assert.equal(p3NetworkSourceFor(bare),undefined,'no source attached unless composed');
 const gone=await call({network:null});assert.equal(gone.status,200,'a failing source degrades to fixed tokens');assert.equal(gone.value.data.phoneConnection.state,'not-set-up');assert.equal(gone.value.data.invitesCanBeMade,false);
});
