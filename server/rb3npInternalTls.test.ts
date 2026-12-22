// RB3-NP C1 (lead's call, AppArchitect; Owner scope t710u/t721s2444): a stored profile may select certificate
// {provider:'caddy-internal'}: Caddy `tls internal` from the namespace's own private CA on BOTH sites, no PEM custody.
// Real shape and helpers: server/rb3np.fixture.ts. Synthetic ids only. No Caddy process, no network beyond loopback.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import {LEGACY_PRIVATE_AUTHORITY,parsePrivateConnection} from '../shared/contracts/privateConnection.js';
import {privateCaddyfile} from './privateTransport.js';
import {privateConnectionCertificatePaths} from './config.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {createPrivateServer} from './privateListener.js';
import {AASA,DUMMY_SHA,GENERIC,RP,dummyApps,sha} from './w61Aasa.fixture.js';
import {TEAM_PREFIX,block,internalProfile,publishedPreview} from './rb3np.fixture.js';

test('RB3-NP C1 real shape: published config is exact and the TS reader accepts it (Python: rb3npInternalTlsPython.test.ts)',async t=>{
 const {f,store,published}=await publishedPreview(t);
 const value=JSON.parse(published);
 assert.deepEqual(Object.keys(value).sort(),['dataRoot','layoutVersion','privateConnection']);assert.equal(value.layoutVersion,2);assert.equal(value.dataRoot,f.root);
 assert.deepEqual(value.privateConnection.certificate,{provider:'caddy-internal'});assert.equal(value.privateConnection.storeId,store.storeId);
 assert.doesNotThrow(()=>parsePrivateConnection(value.privateConnection,true));
});

test('RB3-NP C1 Caddyfile: both sites use tls internal from the namespace CA; no PEM, no https_port, no redirect server',async t=>{
 const {loaded,caddyfile,f}=await publishedPreview(t);
 assert.equal(loaded.transport.internalTls,true);assert.equal('certificate' in loaded.transport,false);assert.equal(loaded.transport.association,true);
 assert.equal(loaded.transport.caDirectory,path.join(f.base,'private-ca'),'same CA directory the legacy :8443 site uses');
 assert.equal(caddyfile.match(/^ tls internal$/gm)?.length,2,'two sites, both tls internal');
 assert.doesNotMatch(caddyfile,/\.pem|ocsp_stapling|https_port|auto_https off/);
 assert.match(caddyfile,/^ auto_https disable_redirects$/m);
 const web=block(caddyfile,`${RP}:8443`),aasa=block(caddyfile,RP);
 for(const b of [web,aasa])assert.match(b,new RegExp(`^ bind ${loaded.transport.address.replaceAll('.','\\.')}$`,'m'),'C1 keeps the single profile bind on both sites');
 assert.match(aasa,/header_up X-ZeroOS-Site association/);assert.match(web,/header_up X-ZeroOS-Site web/);
});

test('RB3-NP C1 :8443 unchanged: the web site equals the legacy preview site except the narrowing marker',async t=>{
 const {caddyfile,legacy}=await publishedPreview(t);
 assert.equal(block(caddyfile,`${RP}:8443`).replace('  header_up X-ZeroOS-Site web\n',''),block(legacy,`${RP}:8443`));
 assert.equal(legacy.match(/^https:\/\//gm)?.length,1,'legacy has no 443 site');
});

test('RB3-NP C1 passkeys: profile authority equals legacy, so :8443 enrollments carry over',async t=>{
 const {loaded}=await publishedPreview(t);
 assert.equal(loaded.authority.origin,LEGACY_PRIVATE_AUTHORITY.origin);assert.equal(loaded.authority.rpId,LEGACY_PRIVATE_AUTHORITY.rpId);
 // Both clientDataJSON origins (web :8443 + native portless) are pinned by server/ios04bOrigin.test.ts (webauthn.ts:12).
 assert.equal(loaded.authority.mode,'stored-profile');
});

test('RB3-NP C1 secrecy: the app id/team prefix never appears in Caddyfile, transport settings or any process output',async t=>{
 const {caddyfile,loaded,writes}=await publishedPreview(t);
 for(const [label,text] of [['caddyfile',caddyfile],['transport',JSON.stringify(loaded.transport)],['stdout/stderr',writes.join('')]] as const)assert.equal(text.includes(TEAM_PREFIX),false,label);
});

test('RB3-NP C1 guard: caddy-internal is stored-profile only; never a host-UI proposal; exact keys',()=>{
 const p=internalProfile('6b0a3f6e-2b1c-4d5e-8f90-1a2b3c4d5e6f');const {storeId:_s,associatedApps:_a,...proposal}=p;void _s;void _a;
 assert.throws(()=>parsePrivateConnection(proposal),/PEM/,'host-UI proposal refused');
 assert.doesNotThrow(()=>parsePrivateConnection(p,true));
 for(const certificate of [{provider:'caddy-internal',certificate:'leaf.pem'},{provider:'caddy-internal',privateKey:'key.pem'},{provider:'Caddy-Internal'},{provider:'acme'},{}])
  assert.throws(()=>parsePrivateConnection({...p,certificate},true),/PEM/,JSON.stringify(certificate));
});

test('RB3-NP C1 guard: transport has exactly one TLS source; a missing PEM never falls back to internal TLS',async t=>{
 const {loaded}=await publishedPreview(t);const {internalTls:_i,...noSource}=loaded.transport;void _i;
 assert.throws(()=>privateCaddyfile(noSource),/certificate source/,'stored profile with neither source');
 assert.throws(()=>privateCaddyfile({...loaded.transport,certificate:{certificate:'/x/leaf.pem',privateKey:'/x/key.pem'}}),/certificate source/,'both sources');
 assert.throws(()=>privateCaddyfile({...loaded.transport,internalTls:false as unknown as true}),/certificate source/,'non-true flag');
 assert.throws(()=>privateCaddyfile({address:'127.0.0.1',socket:'/tmp/zx/listener.sock',caDirectory:'/tmp/zy/private-ca',internalTls:true}),/certificate source/,'legacy never takes the flag');
});

test('RB3-NP C1 guard: no PEM custody path is derived for a caddy-internal profile',async t=>{
 const {binding,store}=await publishedPreview(t);
 assert.throws(()=>privateConnectionCertificatePaths(binding,internalProfile(store.storeId)),/no PEM custody/i);
});

test('RB3-NP C1 443 site: AASA only, exact bytes and application/json, RP Host only; everything else 403',async t=>{
 const f=await privateListenerFixture(t),server=createPrivateServer(f.identity,f.binding,{'/':'Personal test page','/personal.js':'//','/personal.css':''},undefined,dummyApps());
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));
 const port=(server.address() as AddressInfo).port;
 const send=(target:string,headers:Record<string,string>,method='GET')=>new Promise<{status:number;headers:http.IncomingHttpHeaders;body:Buffer}>((resolve,reject)=>{const q=http.request({host:'127.0.0.1',port,method,path:target,headers,agent:false},res=>{const c:Buffer[]=[];res.on('data',d=>c.push(d));res.on('end',()=>resolve({status:res.statusCode!,headers:res.headers,body:Buffer.concat(c)}));});q.on('error',reject);q.end();});
 const site={'x-zeroos-site':'association'};
 const ok=await send(AASA,{host:RP,...site});assert.equal(ok.status,200);assert.equal(ok.headers['content-type'],'application/json');assert.equal(sha(ok.body),DUMMY_SHA);assert.equal(ok.headers.location,undefined);
 for(const [label,target,headers,method] of [
  ['root','/',{host:RP,...site}],['Personal API','/identity/session',{host:RP,...site}],['context','/context',{host:RP,...site}],['asset','/personal.js',{host:RP,...site}],
  ['AASA trailing slash',AASA+'/',{host:RP,...site}],['AASA query',AASA+'?x=1',{host:RP,...site}],['AASA .json',AASA+'.json',{host:RP,...site}],
  ['web Host',AASA,{host:`${RP}:8443`,...site}],['other Host',AASA,{host:'evil.example',...site}],['POST',AASA,{host:RP,...site},'POST'],['HEAD-less PUT',AASA,{host:RP,...site},'PUT'],
 ] as [string,string,Record<string,string>,string?][]){const r=await send(target,headers,method);assert.equal(r.status,403,label);assert.deepEqual(JSON.parse(r.body.toString()),GENERIC,label);assert.equal(r.headers.location,undefined,label);}
});
