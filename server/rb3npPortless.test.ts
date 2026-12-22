// RB3-NP route A (the lead's call, AppArchitect 18:25; C2 dropped): portless stored profile on the real preview shape:
// origin https://zeroos.home.arpa, rpId zeroos.home.arpa, bindAddress 127.0.0.1, listenPort 8443, caddy-internal,
// associatedApps (synthetic id). No new server code beyond C1 (ad0a6ab). Pinned Caddyfile text: SSE's B-P2 test.
// Here: single loopback site, the ASE origin checks, and the server-side request matrix. No Caddy, loopback only.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import {parsePrivateConnection} from '../shared/contracts/privateConnection.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {createPrivateServer} from './privateListener.js';
import {privateProbeTarget} from './privateTransport.js';
import {authenticatorFixture} from './webauthn.fixture.js';
import {AASA,GENERIC,RP} from './w61Aasa.fixture.js';
import {TEAM_PREFIX,publishedPreview,py} from './rb3np.fixture.js';
import type {AssociatedApps} from '../shared/contracts/associatedDomains.js';
import type {ContentPrincipal} from '../shared/contracts/registeredPrincipals.js';

const ORIGIN='https://zeroos.home.arpa';
const A={origin:ORIGIN,bindAddress:'127.0.0.1',listenPort:8443};
const portless=(t:test.TestContext)=>publishedPreview(t,A);

test('RB3-NP A real shape: the published profile is exactly the route-A shape and TS + Python both accept it',async t=>{
 const {published,store}=await portless(t),p=JSON.parse(published).privateConnection;
 assert.deepEqual(Object.keys(p).sort(),['associatedApps','bindAddress','certificate','listenPort','origin','rpId','serviceMode','storeId','version']);
 assert.equal(p.origin,ORIGIN);assert.equal(p.rpId,RP);assert.equal(p.bindAddress,'127.0.0.1');assert.equal(p.listenPort,8443);
 assert.deepEqual(p.certificate,{provider:'caddy-internal'});assert.equal(p.storeId,store.storeId);assert.deepEqual(Object.keys(p.associatedApps),['webcredentials']);
 assert.doesNotThrow(()=>parsePrivateConnection(p,true));
 assert.deepEqual(py('profile',[p,{...p,origin:`${ORIGIN}:8443`},{...p,bindAddress:'10.0.0.5'}]),['ok','refused','refused'],'Python twin: listenPort needs a portless origin and the loopback bind');
 assert.throws(()=>parsePrivateConnection({...p,origin:`${ORIGIN}:8443`},true),/portless/);
});

test('RB3-NP A transport: one loopback site on 127.0.0.1:8443, no second 443 site, no site marker; probe dials 127.0.0.1:8443 with SNI/Host RP',async t=>{
 const {loaded,caddyfile}=await portless(t);
 assert.deepEqual(loaded.authority,{mode:'stored-profile',origin:ORIGIN,rpId:RP,host:RP,port:443});
 assert.deepEqual(caddyfile.match(/^https:\/\/\S+ \{$/gm),[`https://${RP} {`],'exactly one site, the portless RP host');
 assert.match(caddyfile,/^ https_port 8443$/m);assert.match(caddyfile,/^ bind 127\.0\.0\.1$/m);assert.match(caddyfile,/^ tls internal$/m);assert.match(caddyfile,/^ {2}strict_sni_host on$/m);
 assert.doesNotMatch(caddyfile,/X-ZeroOS-Site|http:\/\/|:80\b|\bredir\b|\.pem|auto_https off/);assert.equal(caddyfile.includes(TEAM_PREFIX),false);
 assert.deepEqual(privateProbeTarget(loaded.transport,loaded.authority),{hostname:'127.0.0.1',port:8443,servername:RP,headers:{Host:RP}});
});

test('RB3-NP A ASE: /enroll/begin and /login/begin advertise exactly https://zeroos.home.arpa (identity.ts:874); a full enroll/approve/login works on it',async t=>{
 const {loaded}=await portless(t),f=await privateListenerFixture(t,{privateAuthority:loaded.authority});
 const p=await f.ensurePerson(),invite=await f.identity.prepareRemoteInvitation(f.admin,undefined,p.id as ContentPrincipal);
 const e=await f.request('POST','/enroll/begin',{invitation:invite.secret,browserKey:f.browserKey}),l=await f.request('POST','/login/begin',{browserKey:f.browserKey});
 for(const r of [e,l]){assert.equal(r.status,200,r.text);assert.equal(r.value.data.origin,'https://zeroos.home.arpa');assert.equal(r.value.data.rpId,RP);}
 // webauthn.ts:12: origin === https://<rpId>, so the accepted set is that one origin; a :8443 clientData origin is refused.
 const a=authenticatorFixture(e.value.data.userHandle,loaded.authority),before=f.remote().credentials.length;
 const bad=await f.request('POST','/enroll/finish',{id:e.value.data.id,response:a.registration(e.value.data.challenge,{origin:`${ORIGIN}:8443`})});
 assert.equal(bad.status,403,bad.text);assert.equal(f.remote().credentials.length,before,':8443 clientData origin never registers');
 // The :8443 Origin header is refused by the request guard (privateRequestGuard.ts:35).
 assert.equal((await f.request('POST','/login/begin',{browserKey:f.browserKey},{origin:`${ORIGIN}:8443`})).status,403);
 await f.enroll();
});

test('RB3-NP A request matrix: on the single site AASA is 200 for the exact request only; Personal/API routes are untouched by the association route',async t=>{
 const {loaded}=await portless(t),f=await privateListenerFixture(t,{privateAuthority:loaded.authority});
 assert.ok(loaded.associatedApps);
 const assets={'/':'Personal test page','/personal.js':'//','/personal.css':''};
 const listen=async(apps:AssociatedApps|undefined)=>{const s=createPrivateServer(f.identity,f.binding,assets,undefined,apps);await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>{s.closeAllConnections();s.close(()=>r());}));return (s.address() as AddressInfo).port;};
 const withApps=await listen(loaded.associatedApps),without=await listen(undefined);
 const send=(port:number,target:string,headers:Record<string,string>,method='GET',body='')=>new Promise<{status:number;headers:http.IncomingHttpHeaders;body:Buffer}>((resolve,reject)=>{const q=http.request({host:'127.0.0.1',port,method,path:target,headers:{...headers,...(body?{'content-length':String(Buffer.byteLength(body))}:{})},agent:false},res=>{const c:Buffer[]=[];res.on('data',d=>c.push(d));res.on('end',()=>resolve({status:res.statusCode!,headers:res.headers,body:Buffer.concat(c)}));});q.on('error',reject);q.end(body);});
 const host={host:RP};
 const ok=await send(withApps,AASA,host);
 assert.equal(ok.status,200);assert.equal(ok.headers['content-type'],'application/json');assert.equal(ok.headers.location,undefined);
 assert.deepEqual(Object.keys(JSON.parse(ok.body.toString())),['webcredentials'],'webcredentials only');
 assert.equal((await send(without,AASA,host)).status!==200,true,'control: no AASA without associatedApps');
 for(const [label,target,headers,method] of [
  ['trailing slash',AASA+'/',host],['query',AASA+'?x=1',host],['.json',AASA+'.json',host],['port Host',AASA,{host:`${RP}:8443`}],['other Host',AASA,{host:'evil.example'}],
  ['POST',AASA,host,'POST'],['PUT',AASA,host,'PUT'],['client marker web',AASA,{...host,'x-zeroos-site':'web'}],
 ] as [string,string,Record<string,string>,string?][]){const r=await send(withApps,target,headers,method);assert.equal(r.status,403,label);assert.deepEqual(JSON.parse(r.body.toString()),GENERIC,label);assert.equal(r.headers.location,undefined,label);}
 // Personal/API routes: same status and body with or without associatedApps (no AASA-or-403 on them).
 const page=await send(withApps,'/',host);assert.equal(page.status,200,'Personal page served on the single site');assert.equal(page.body.toString(),(await send(without,'/',host)).body.toString());
 const login=JSON.stringify({browserKey:f.browserKey}),post={...host,origin:ORIGIN,'content-type':'application/json','x-zeroos-personal':'1'};
 const lb=await send(withApps,'/login/begin',post,'POST',login);assert.equal(lb.status,200,lb.body.toString());assert.equal(JSON.parse(lb.body.toString()).data.origin,ORIGIN);
 for(const [target,headers,method,body] of [['/personal.js',host],['/identity/session',host],['/context',host],['/enroll/begin',post,'POST','{}'],['/nope',host]] as [string,Record<string,string>,string?,string?][]){
  const a=await send(withApps,target,headers,method,body),b=await send(without,target,headers,method,body);
  assert.equal(a.status,b.status,target);assert.equal(a.body.toString(),b.body.toString(),target);
 }
});
