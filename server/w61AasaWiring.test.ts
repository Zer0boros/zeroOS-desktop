// Connection09 W61 wiring (A). The Helper2 tests (w61Aasa*.test.ts) pin the modules; these pin the composition:
// stored slot -> preview selection -> transport association + Node route, the republish carry-over (Helper2 issue 1),
// the host view never handing the slot to a browser, and the per-site marker that keeps the 443 site AASA-only.
// Loopback only (ephemeral TCP port), synthetic identities, the one fixture app ID. Not Apple retrieval or device proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {AddressInfo} from 'node:net';
import {LEGACY_PRIVATE_AUTHORITY,type PrivateConnectionProfile,type PrivateConnectionView} from '../shared/contracts/privateConnection.js';
import {createIdentityRouteHandler} from './routes/identity.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {withStoppedHostConfiguration} from './supervisor.js';
import {readJson} from './identity.fixture.js';
import {createIdentityRuntime,initializeIdentityStore} from './identity.js';
import {loadPersonalPreview} from './personalPreview.js';
import {previewFixture} from './personalPreview.fixture.js';
import {RequiredRootBinding} from './identitySelection.js';
import {composePrivateAccess} from './privateAccess.js';
import {createPrivateServer} from './privateListener.js';
import {privateCaddyfile} from './privateTransport.js';
import {AASA,DUMMY,DUMMY_SHA,GENERIC,RP,dummyApps,sha} from './w61Aasa.fixture.js';

const endpoint='/identity/private-connection';
const input={version:1,origin:`https://${RP}:8443`,rpId:RP,bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}};
type F=Awaited<ReturnType<typeof privateListenerFixture>>;
async function call(f:F,method='GET',body:unknown={}){
 const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers:{origin:'http://127.0.0.1:3000',cookie:`zeroos_identity=${f.host.token}`}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:Record<string,unknown>={};
 await createIdentityRouteHandler(f.identity,f.binding,withStoppedHostConfiguration)({req,res,url:new URL(endpoint,'http://127.0.0.1:3000'),readJson,sendJson:(_r,s,b)=>{status=s;value=b as Record<string,unknown>;}});return {status,value};
}
const configFile=(f:F)=>path.join(f.binding.selection.configurationDirectory,'config.json');
/** Host-file custody: the slot is written into config.json by the host, never through the browser endpoint. */
async function seedStoredSlot(f:F,slot:unknown={webcredentials:[DUMMY]}){
 const raw=JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:{...input,storeId:f.identity.snapshot()!.storeId,associatedApps:slot}});await fs.writeFile(configFile(f),raw);
}

test('W61 wiring view: the host view never hands the stored slot to the browser',async t=>{
 const f=await privateListenerFixture(t);await seedStoredSlot(f);
 const v=(await call(f)).value.data as unknown as PrivateConnectionView;
 assert.ok(v.profile,'stored profile visible');assert.equal(v.profile!.rpId,RP);
 assert.equal('associatedApps' in v.profile!,false,'slot is host-file only: not projected to the browser');
});

test('W61 wiring republish (Helper2 issue 1): a host-UI republish keeps the stored slot and the browser round-trip is not refused',async t=>{
 const f=await privateListenerFixture(t,{nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>({valid:()=>true})}});await seedStoredSlot(f);
 const v=(await call(f)).value.data as unknown as PrivateConnectionView;ordinaryOperations.open('off');t.after(()=>ordinaryOperations.open('running'));
 const {storeId:_s,...draft}=v.profile as PrivateConnectionProfile&Record<string,unknown>; // exactly what the Network panel sends back
 const r=await call(f,'POST',{profile:draft,expectedRevision:v.revision,configurationSha256:v.configurationSha256});
 assert.equal(r.status,200,JSON.stringify(r.value));
 const saved=JSON.parse(await fs.readFile(configFile(f),'utf8')).privateConnection;
 assert.deepEqual(saved.associatedApps,{webcredentials:[DUMMY]},'carried over from the previous stored record');
 assert.equal('associatedApps' in ((r.value.data as PrivateConnectionView).profile as object),false,'response view also omits the slot');
});

test('W61 wiring republish: without a stored slot the republished profile has no slot (no invention)',async t=>{
 const f=await privateListenerFixture(t,{nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>({valid:()=>true})}});
 const v=(await call(f)).value.data as unknown as PrivateConnectionView;ordinaryOperations.open('off');t.after(()=>ordinaryOperations.open('running'));
 assert.equal((await call(f,'POST',{profile:input,expectedRevision:v.revision,configurationSha256:v.configurationSha256})).status,200);
 assert.equal('associatedApps' in JSON.parse(await fs.readFile(configFile(f),'utf8')).privateConnection,false);
});

test('W61 wiring selection: a stored slot selects transport association and the same apps; no slot selects neither',async t=>{
 const f=await previewFixture(t),store=await initializeIdentityStore(path.join(f.root,'identity'),{remotePreview:true});
 const legacy=loadPersonalPreview(f.binding,f.release)!;assert.equal(legacy.associatedApps,undefined);assert.equal('association' in legacy.transport,false);
 const select=async(slot?:unknown)=>{
  const raw=JSON.stringify({dataRoot:f.root,layoutVersion:1,privateConnection:{...input,bindAddress:'192.168.7.9',storeId:store.storeId,...(slot?{associatedApps:slot}:{})}});const file=configFile(f as unknown as F);await fs.writeFile(file,raw);
  const c=await fs.stat(file),r=await fs.stat(f.root);
  return loadPersonalPreview(new RequiredRootBinding({...f.binding.selection,rootIdentity:[r.dev,r.ino],configIdentity:[c.dev,c.ino],configSha256:createHash('sha256').update(raw).digest('hex')}),f.release)!;
 };
 const on=await select({webcredentials:[DUMMY]});
 assert.equal(on.transport.association,true);assert.deepEqual(on.associatedApps,dummyApps());
 assert.match(privateCaddyfile(on.transport),new RegExp(`\\nhttps://${RP.replaceAll('.','\\.')} \\{\\n`),'443 site rendered for the selected profile');
 const off=await select();
 assert.equal('association' in off.transport,false);assert.equal(off.associatedApps,undefined);
});

test('W61 wiring compose: transport association and the Node route are selected together or not at all',async t=>{
 const f=await previewFixture(t),legacy=loadPersonalPreview(f.binding,f.release)!;
 const identity=createIdentityRuntime({listenerAudience:'private-personal',directory:null,privateAuthority:legacy.authority});
 assert.equal(composePrivateAccess(identity,f.binding,legacy).selected,true,'control');
 assert.throws(()=>composePrivateAccess(identity,f.binding,{...legacy,associatedApps:dummyApps()}),/association/i,'apps without transport association');
 assert.throws(()=>composePrivateAccess(identity,f.binding,{...legacy,transport:{...legacy.transport,association:true}}),/association/i,'transport association without apps');
});

type Reply={status:number;headers:http.IncomingHttpHeaders;body:Buffer};
async function listen(t:{after(fn:()=>unknown):void},server:http.Server){
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));
 const port=(server.address() as AddressInfo).port;
 return (target:string,headers:Record<string,string>)=>new Promise<Reply>((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port,method:'GET',path:target,headers,agent:false},res=>{const c:Buffer[]=[];res.on('data',d=>c.push(d));res.on('end',()=>resolve({status:res.statusCode!,headers:res.headers,body:Buffer.concat(c)}));});req.on('error',reject);req.end();});
}
const assets={'/':'Personal test page','/personal.js':'// synthetic','/personal.css':''};
test('W61 wiring listener: createPrivateServer serves the AASA only when selected, beside the unchanged Personal routes',async t=>{
 const f=await privateListenerFixture(t);assert.deepEqual({...f.identity.privateAuthority},{...LEGACY_PRIVATE_AUTHORITY});
 const on=await listen(t,createPrivateServer(f.identity,f.binding,assets,undefined,dummyApps()));
 const served=await on(AASA,{host:RP});assert.equal(served.status,200);assert.equal(sha(served.body),DUMMY_SHA);assert.equal(served.headers['cache-control'],'no-store');
 const page=await on('/',{host:LEGACY_PRIVATE_AUTHORITY.host});assert.equal(page.status,200,'general Personal route still reachable on the web host');
 const off=await listen(t,createPrivateServer(f.identity,f.binding,assets));
 const refused=await off(AASA,{host:RP});assert.equal(refused.status,403);assert.deepEqual(JSON.parse(refused.body.toString()),GENERIC);
});

test('W61 wiring marker: the 443 site (X-ZeroOS-Site association) is AASA-or-403; the web site (web) never gets the AASA',async t=>{
 const f=await privateListenerFixture(t),send=await listen(t,createPrivateServer(f.identity,f.binding,assets,undefined,dummyApps()));
 const web=LEGACY_PRIVATE_AUTHORITY.host;
 assert.equal((await send(AASA,{host:RP,'x-zeroos-site':'association'})).status,200,'443 site serves the AASA');
 for(const [label,target,headers] of [
  ['general API via the 443 site with the web Host',['/'][0],{host:web,'x-zeroos-site':'association'}],
  ['context via the 443 site',['/context'][0],{host:web,'x-zeroos-site':'association'}],
  ['AASA via the web site with the RP Host',AASA,{host:RP,'x-zeroos-site':'web'}],
  ['unknown marker',AASA,{host:RP,'x-zeroos-site':'other'}],
 ] as [string,string,Record<string,string>][]){
  const r=await send(target,headers);assert.equal(r.status,403,label);assert.deepEqual(JSON.parse(r.body.toString()),GENERIC,label);assert.equal(r.headers['set-cookie'],undefined,label);
 }
 assert.equal((await send('/',{host:web,'x-zeroos-site':'web'})).status,200,'web site keeps the Personal page');
});
