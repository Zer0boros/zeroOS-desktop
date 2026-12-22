// Connection09 W61 corrections after X review C09-REVIEW-r01 (6af2edcc…): L1 slot carry-over only on an unchanged rpId,
// with the native effect text disclosing kept/dropped; I5 M43 slot-sha pin (write-and-revert between the two reads);
// I4 duplicate/case-variant/invalid X-ZeroOS-Site markers on a non-AASA path. Loopback, synthetic identities, dummy app ID only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {AddressInfo} from 'node:net';
import type {PrivateConnectionProfile,PrivateConnectionView} from '../shared/contracts/privateConnection.js';
import {createIdentityRouteHandler} from './routes/identity.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {withStoppedHostConfiguration} from './supervisor.js';
import {readJson} from './identity.fixture.js';
import {createPrivateServer} from './privateListener.js';
import {DUMMY,GENERIC,RP,dummyApps} from './w61Aasa.fixture.js';

const endpoint='/identity/private-connection';
const input={version:1,origin:`https://${RP}:8443`,rpId:RP,bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}};
type F=Awaited<ReturnType<typeof privateListenerFixture>>;
async function call(f:F,method='GET',body:unknown={}){
 const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers:{origin:'http://127.0.0.1:3000',cookie:`zeroos_identity=${f.host.token}`}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:Record<string,unknown>={};
 await createIdentityRouteHandler(f.identity,f.binding,withStoppedHostConfiguration)({req,res,url:new URL(endpoint,'http://127.0.0.1:3000'),readJson,sendJson:(_r,s,b)=>{status=s;value=b as Record<string,unknown>;}});return {status,value};
}
const configFile=(f:F)=>path.join(f.binding.selection.configurationDirectory,'config.json');
async function storedWith(t:Parameters<typeof privateListenerFixture>[0],apps:string[]|undefined){
 const effects:{details:string}[]=[];
 const f=await privateListenerFixture(t,{nativeConfirmation:{confirm:async()=>null,confirmEffect:async(b:{effect:{details:string}})=>{effects.push(b.effect);return {valid:()=>true};}}} as never);
 await fs.writeFile(configFile(f),JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:{...input,storeId:f.identity.snapshot()!.storeId,...(apps?{associatedApps:{webcredentials:apps}}:{})}}));
 const v=(await call(f)).value.data as unknown as PrivateConnectionView;ordinaryOperations.open('off');t.after(()=>ordinaryOperations.open('running'));
 const {storeId:_s,...draft}=v.profile as PrivateConnectionProfile&Record<string,unknown>;
 return {f,v,draft,effects};
}
const TWO=[DUMMY,'ZZZZZZZZZ9.local.zeroos.phone'];
for(const [label,origin,rpId,expected] of [
 ['same profile',`https://${RP}:8443`,RP,'kept'],['origin port change, same rpId',`https://${RP}:9443`,RP,'kept'],['portless, same rpId',`https://${RP}`,RP,'kept'],
 ['rpId change','https://other.home.arpa:8443','other.home.arpa','dropped'],['rpId change, portless','https://other.home.arpa','other.home.arpa','dropped']] as const)
 test(`W61 L1 republish: ${label} -> associated apps ${expected}, and the confirmation text says so`,async t=>{
  const {f,v,draft,effects}=await storedWith(t,TWO);
  const r=await call(f,'POST',{profile:{...draft,origin,rpId},expectedRevision:v.revision,configurationSha256:v.configurationSha256});
  assert.equal(r.status,200,JSON.stringify(r.value));
  const saved=JSON.parse(await fs.readFile(configFile(f),'utf8')).privateConnection;
  assert.equal(saved.rpId,rpId);assert.equal(saved.origin,origin);
  if(expected==='kept')assert.deepEqual(saved.associatedApps,{webcredentials:TWO},'same rpId keeps the stored slot in order');
  else assert.equal('associatedApps' in saved,false,'an rpId change drops the stored slot');
  assert.equal(effects.length,1);
  const text=effects[0].details;
  assert.match(text,expected==='kept'?/ Associated apps: kept \(2\)\./:/ Associated apps: dropped \(2\) because the RP changed\./,text);
  assert.match(text,/The private connection will pause while these settings are saved\. Restart zeroOS to apply them\.$/);
  assert.equal('associatedApps' in (r.value.data as {profile:Record<string,unknown>}).profile,false,'the browser projection never carries the slot');
 });
test('W61 L1 republish without a stored slot: the confirmation text says none and nothing is added',async t=>{
 const {f,v,draft,effects}=await storedWith(t,undefined);
 const r=await call(f,'POST',{profile:{...draft,origin:'https://other.home.arpa:8443',rpId:'other.home.arpa'},expectedRevision:v.revision,configurationSha256:v.configurationSha256});
 assert.equal(r.status,200,JSON.stringify(r.value));
 assert.equal('associatedApps' in JSON.parse(await fs.readFile(configFile(f),'utf8')).privateConnection,false);
 assert.match(effects[0].details,/ Associated apps: none\. The private connection will pause while these settings are saved\. Restart zeroOS to apply them\.$/);
});

// I5 / M43: the slot read is pinned to the configuration bytes of the authority read. A write-and-revert of config.json between
// the two synchronous reads (simulated by the second read returning other bytes) must refuse and persist nothing.
test('W61 M43 pin: config.json changing between the authority read and the slot read is refused (403) and nothing is written',async t=>{
 const {f,v,draft,effects}=await storedWith(t,[DUMMY]);
 const file=configFile(f),before=await fs.readFile(file,'utf8');
 const other=JSON.stringify({...JSON.parse(before),privateConnection:{...JSON.parse(before).privateConnection,associatedApps:{webcredentials:TWO}}});
 const real=fsSync.readFileSync;let n=0;
 (fsSync as {readFileSync:unknown}).readFileSync=function(this:unknown,p:unknown,...a:unknown[]){const out=(real as (...x:unknown[])=>unknown).call(this,p,...a);if(p===file&&++n===2)return typeof out==='string'?other:Buffer.from(other);return out;};
 syncBuiltinESMExports();
 let r;try{r=await call(f,'POST',{profile:draft,expectedRevision:v.revision,configurationSha256:v.configurationSha256});}finally{(fsSync as {readFileSync:unknown}).readFileSync=real;syncBuiltinESMExports();}
 assert.ok(n>=2,'the write-and-revert happened between the two reads');
 assert.equal(r.status,403,JSON.stringify(r.value));
 assert.equal(effects.length,0,'nothing is offered for confirmation');
 assert.equal(await fs.readFile(file,'utf8'),before,'config.json unchanged; the transient two-app slot is never persisted');
});

// I4: on a non-AASA path, only exactly one marker spelled exactly 'web' delegates; anything else (duplicate, case variant,
// unknown value, empty, comma list) is the generic 403 from the association layer.
async function serve(t:{after(fn:()=>unknown):void},server:http.Server){
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));
 const port=(server.address() as AddressInfo).port;
 return (head:string)=>new Promise<{status:number;head:string;body:string}>((resolve,reject)=>{const s=net.connect(port,'127.0.0.1');const c:Buffer[]=[];s.on('data',d=>c.push(d));s.on('error',reject);
  s.on('end',()=>{const all=Buffer.concat(c).toString('latin1'),cut=all.indexOf('\r\n\r\n');resolve({status:Number(all.split(' ')[1]),head:all.slice(0,cut).toLowerCase(),body:all.slice(cut+4)});});
  s.end(head+'Connection: close\r\n\r\n');});
}
test('W61 I4 markers on a non-AASA path: duplicate, case-variant, unknown, empty or listed markers get the generic 403; exactly "web" delegates',async t=>{
 const f=await privateListenerFixture(t),send=await serve(t,createPrivateServer(f.identity,f.binding,{'/':'PAGE','/personal.js':'','/personal.css':''},undefined,dummyApps()));
 const req=(...markers:string[])=>`GET / HTTP/1.1\r\nHost: ${RP}:8443\r\n${markers.map(m=>`X-ZeroOS-Site: ${m}\r\n`).join('')}`;
 for(const [label,head] of [['web',req('web')],['unmarked',req()]] as const){const r=await send(head);assert.notEqual(r.status,403,`${label} delegates to the page`);assert.match(r.body,/PAGE/,label);}
 for(const [label,head] of [['duplicate web',req('web','web')],['duplicate mixed',req('web','association')],['case variant Web',req('Web')],['case variant WEB',req('WEB')],
  ['case variant Association',req('Association')],['unknown',req('other')],['empty',req('')],['comma list',req('web, association')],['association',req('association')]] as const){
  const r=await send(head);
  assert.equal(r.status,403,label);assert.equal(r.body,JSON.stringify(GENERIC),`${label}: exact generic body`);assert.match(r.head,/\r\ncontent-type: application\/json\r\n/,`${label}: exact application/json`);
 }
});
