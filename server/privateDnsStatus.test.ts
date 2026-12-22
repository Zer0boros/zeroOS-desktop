/** 206 route 2 (S8-d; docs/architecture-gates/2026-12-08-206-route2-name-service.md): the Network page's live step 4
 * status. The Supervisor only READS the status that the launcher's name service child wrote to
 * <release>/.zeroos-runtime/private-dns.json, with closed checks, through a host-local Mac admin GET.
 * Synthetic roots only: no process, no port, no network. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {accessFixture,rebindAccess} from './personalAccess.fixture.js';
import {createIdentityRuntime,initializeIdentityStore} from './identity.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation,readJson} from './identity.fixture.js';
import {createIdentityRouteHandler,isMacAdminIdentityRoute} from './routes/identity.js';
import {withStoppedHostConfiguration} from './supervisor.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {privateRequestGuard,PRIVATE_HOST,PRIVATE_ORIGIN} from './privateRequestGuard.js';
import {classifyIdentityRoute} from './identityAdmission.js';
import {readPrivateDnsStatus,PRIVATE_DNS_FRESH_MS} from './privateDnsStatus.js';
import {PRIVATE_DNS_STATUS_ENDPOINT,parsePrivateDnsStatus} from '../shared/contracts/privateDns.js';

const IPV4='100.70.20.2',NOW=1_765_200_000_000;
const body=(over:Record<string,unknown>={})=>JSON.stringify({version:1,state:'answering',ipv4:IPV4,updatedAt:NOW-1000,lastAnsweredAt:null,answeredBefore:false,...over});

async function release(t:test.TestContext){
 const dir=await fs.mkdtemp(path.join(await fs.realpath(process.env.TMPDIR??'/private/tmp'),'private-dns-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 await fs.mkdir(path.join(dir,'.zeroos-runtime'));return {dir,file:path.join(dir,'.zeroos-runtime','private-dns.json')};
}

test('reads the child status: answering, last lookup, port busy, missing',async t=>{
 const r=await release(t);
 assert.deepEqual(readPrivateDnsStatus(r.dir,undefined,NOW),{state:'not-set-up',lastAnsweredAt:null,answeredBefore:false},'no route: not set up, nothing read');
 assert.deepEqual(readPrivateDnsStatus(r.dir,IPV4,NOW),{state:'not-running',lastAnsweredAt:null,answeredBefore:false},'no file: not running');
 await fs.writeFile(r.file,body(),{mode:0o600});
 assert.deepEqual(readPrivateDnsStatus(r.dir,IPV4,NOW),{state:'answering',lastAnsweredAt:null,answeredBefore:false});
 await fs.writeFile(r.file,body({lastAnsweredAt:NOW-5000}),{mode:0o600});
 assert.deepEqual(readPrivateDnsStatus(r.dir,IPV4,NOW),{state:'answering',lastAnsweredAt:new Date(NOW-5000).toISOString(),answeredBefore:false});
 await fs.writeFile(r.file,body({state:'port-busy',updatedAt:NOW-3_600_000}),{mode:0o600});
 assert.deepEqual(readPrivateDnsStatus(r.dir,IPV4,NOW),{state:'port-busy',lastAnsweredAt:null,answeredBefore:false},'a busy port stays reported until the next start');
});

test('review lead decision (L306): "worked before" survives a restart and is only ever reported while answering',async t=>{
 const r=await release(t);
 await fs.writeFile(r.file,body({answeredBefore:true}),{mode:0o600});
 assert.deepEqual(readPrivateDnsStatus(r.dir,IPV4,NOW),{state:'answering',lastAnsweredAt:null,answeredBefore:true},'restarted; another computer found zeroOS before');
 await fs.writeFile(r.file,body({state:'port-busy',answeredBefore:true}),{mode:0o600});
 assert.deepEqual(readPrivateDnsStatus(r.dir,IPV4,NOW),{state:'port-busy',lastAnsweredAt:null,answeredBefore:false});
 await fs.writeFile(r.file,body({answeredBefore:true,updatedAt:NOW-PRIVATE_DNS_FRESH_MS-1}),{mode:0o600});
 assert.deepEqual(readPrivateDnsStatus(r.dir,IPV4,NOW),{state:'not-running',lastAnsweredAt:null,answeredBefore:false});
});

test('a stale answering status reads as not running; a future one as unknown',async t=>{
 const r=await release(t);
 await fs.writeFile(r.file,body({updatedAt:NOW-PRIVATE_DNS_FRESH_MS-1,lastAnsweredAt:NOW-PRIVATE_DNS_FRESH_MS-2}),{mode:0o600});
 assert.deepEqual(readPrivateDnsStatus(r.dir,IPV4,NOW),{state:'not-running',lastAnsweredAt:null,answeredBefore:false},'a crashed launcher never shows as working');
 await fs.writeFile(r.file,body({updatedAt:NOW+60_000}),{mode:0o600});
 assert.equal(readPrivateDnsStatus(r.dir,IPV4,NOW).state,'unknown');
});

test('closed checks: another address, odd shape, link, loose mode or oversize never read as working',async t=>{
 const r=await release(t);
 await fs.writeFile(r.file,body({ipv4:'100.70.20.9'}),{mode:0o600});
 assert.equal(readPrivateDnsStatus(r.dir,IPV4,NOW).state,'not-running','a status for another address is not this route');
 for(const bad of [body({extra:1}),body({version:2}),body({state:'ready'}),body({updatedAt:'soon'}),body({lastAnsweredAt:-1}),body({answeredBefore:'yes'}),body({answeredBefore:undefined}),'{','[]','null',' '.repeat(2000)]){
  await fs.writeFile(r.file,bad,{mode:0o600});assert.equal(readPrivateDnsStatus(r.dir,IPV4,NOW).state,'unknown',bad.slice(0,40));
 }
 await fs.writeFile(r.file,body(),{mode:0o666});await fs.chmod(r.file,0o666);
 assert.equal(readPrivateDnsStatus(r.dir,IPV4,NOW).state,'unknown','writable by others');
 await fs.rm(r.file);await fs.writeFile(r.file+'.real',body(),{mode:0o600});await fs.symlink(r.file+'.real',r.file);
 assert.equal(readPrivateDnsStatus(r.dir,IPV4,NOW).state,'unknown','a link is never followed');
 await fs.rm(r.file);await fs.link(r.file+'.real',r.file);
 assert.equal(readPrivateDnsStatus(r.dir,IPV4,NOW).state,'unknown','a second name for the file is refused');
 await fs.rm(r.file);await fs.mkdir(r.file);
 assert.equal(readPrivateDnsStatus(r.dir,IPV4,NOW).state,'unknown','a folder is refused');
});

test('the browser reader accepts exactly the closed shape',()=>{
 assert.deepEqual(parsePrivateDnsStatus({state:'answering',lastAnsweredAt:'2026-12-08T12:00:00.000Z',answeredBefore:false}),{state:'answering',lastAnsweredAt:'2026-12-08T12:00:00.000Z',answeredBefore:false});
 assert.deepEqual(parsePrivateDnsStatus({state:'answering',lastAnsweredAt:null,answeredBefore:true}),{state:'answering',lastAnsweredAt:null,answeredBefore:true});
 for(const bad of [null,{},{state:'answering'},{state:'ok',lastAnsweredAt:null,answeredBefore:false},{state:'port-busy',lastAnsweredAt:'2026-12-08T12:00:00.000Z'},{state:'answering',lastAnsweredAt:'later'},{state:'answering',lastAnsweredAt:null,extra:1},{state:'answering',lastAnsweredAt:null,answeredBefore:'yes'},{state:'port-busy',lastAnsweredAt:null,answeredBefore:true},{state:'answering',lastAnsweredAt:null}])
  assert.throws(()=>parsePrivateDnsStatus(bad),JSON.stringify(bad));
});

async function fixture(t:test.TestContext,route:boolean){
 const cleanup:(()=>unknown)[]=[],context=Object.create(t) as test.TestContext;context.after=(fn)=>{cleanup.push(fn as ()=>unknown);};
 const f=await accessFixture(context),root=f.root,store=await initializeIdentityStore(path.join(root,'identity'),{remotePreview:true});
 await fs.mkdir(path.join(root,'personal'),{mode:0o700});
 await fs.writeFile(path.join(root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]}));
 const meta=path.join(root,'.zeroos-root.json');await fs.writeFile(meta,JSON.stringify({...JSON.parse(await fs.readFile(meta,'utf8')),layoutVersion:2}));
 const privateConnection={version:2,origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},storeId:store.storeId,
  routeBinding:{version:1,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:IPV4}};
 await fs.writeFile(path.join(f.configurationDirectory,'config.json'),JSON.stringify({dataRoot:root,layoutVersion:2,...(route?{privateConnection}:{})}),{mode:0o600});
 const binding=await rebindAccess({...f,access:f.binding.selection.personalAccess});
 await fs.mkdir(path.join(f.release,'.zeroos-runtime'));
 const identity=createIdentityRuntime({reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},directory:path.join(root,'identity'),listenerAudience:'host-local',remotePreview:true,hostEntryAuthority:syntheticHostEntryAuthority,
  nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})}});
 assert.equal(await identity.open(),'ready');const host=await identity.issueHostSession({description:'synthetic 206 route 2 name service'}),admin=identity.admit(host.token,'admin')!;
 t.after(async()=>{admin.release();await identity.close({timeoutMs:1000});ordinaryOperations.open('off');for(const done of cleanup)await done();});
 return {binding,identity,host,status:path.join(f.release,'.zeroos-runtime','private-dns.json')};
}
async function get(f:Awaited<ReturnType<typeof fixture>>,over:{origin?:string|null;cookie?:string|null;search?:string;method?:string}={}){
 const headers:Record<string,string>={};const origin=over.origin===undefined?'http://127.0.0.1:8080':over.origin,cookie=over.cookie===undefined?'zeroos_identity='+f.host.token:over.cookie;
 if(origin!==null)headers.origin=origin;if(cookie!==null)headers.cookie=cookie;
 const req=Object.assign(Readable.from([]),{method:over.method??'GET',headers}) as unknown as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:Record<string,any>={},raw='';
 await createIdentityRouteHandler(f.identity,f.binding,withStoppedHostConfiguration)({req,res,url:new URL(PRIVATE_DNS_STATUS_ENDPOINT+(over.search??''),'http://127.0.0.1:8080'),readJson,sendJson:(_res,s,b)=>{status=s;value=b as Record<string,any>;raw=JSON.stringify(b);}});
 return {status,value,raw};
}

test('the route reports the stored route state to the host-local Mac admin',async t=>{
 const none=await fixture(t,false),r0=await get(none);
 assert.equal(r0.status,200,r0.raw);assert.deepEqual(r0.value.data,{state:'not-set-up',lastAnsweredAt:null,answeredBefore:false});
 const f=await fixture(t,true);
 assert.deepEqual((await get(f)).value.data,{state:'not-running',lastAnsweredAt:null,answeredBefore:false});
 await fs.writeFile(f.status,body({updatedAt:Date.now(),lastAnsweredAt:Date.now()-1000}),{mode:0o600});
 const r=await get(f);assert.equal(r.value.data.state,'answering',r.raw);assert.equal(typeof r.value.data.lastAnsweredAt,'string');
 await fs.writeFile(f.status,body({state:'port-busy',updatedAt:Date.now()}),{mode:0o600});
 assert.deepEqual((await get(f)).value.data,{state:'port-busy',lastAnsweredAt:null,answeredBefore:false});
});

test('host-local admin ticket required; never on the private listener',async t=>{
 const f=await fixture(t,true);
 assert.equal(isMacAdminIdentityRoute(PRIVATE_DNS_STATUS_ENDPOINT),true,'a personal session is never admitted to this route');
 assert.equal(classifyIdentityRoute('GET',PRIVATE_DNS_STATUS_ENDPOINT),'admin');
 for(const [over,status] of [[{cookie:null},401],[{origin:null},403],[{origin:'http://127.0.0.1:5174'},403],[{search:'?x=1'},403]] as const){
  const r=await get(f,over);assert.equal(r.status,status,JSON.stringify(over)+' '+r.raw);assert.equal(r.value.data,undefined);
 }
 const request=(url:string)=>({method:'GET',url,rawHeaders:['Host',PRIVATE_HOST,'Origin',PRIVATE_ORIGIN]});
 for(const p3 of [false,true])assert.throws(()=>privateRequestGuard(request(PRIVATE_DNS_STATUS_ENDPOINT),true,undefined,false,p3));
});
