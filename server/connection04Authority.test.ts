/** Connection04: one stored-profile authority reaches every Personal consumer; legacy preview stays the explicit no-profile path. Synthetic only: no network, no live Caddy. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import {randomBytes,randomUUID,createHash,sign,X509Certificate} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {LEGACY_PRIVATE_AUTHORITY,profileAuthority,sameAuthority,canonicalHttpsOrigin,type PrivateAuthority,type PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import {privateRequestGuard} from './privateRequestGuard.js';
import {verifyPersonalRegistration,verifyPersonalAuthentication} from './webauthn.js';
import {authenticatorFixture} from './webauthn.fixture.js';
import {privateCaddyfile,createPrivateTransport} from './privateTransport.js';
import {qualifyExternalPem} from './privateCertificate.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {browserProofMessage} from '../shared/contracts/identityProof.js';
import {createIdentityRuntime,initializeIdentityStore} from './identity.js';
import {composePrivateAccess} from './privateAccess.js';
import {loadPersonalPreview} from './personalPreview.js';
import {composeApplicationIdentity} from './applicationIdentity.js';
import {previewFixture} from './personalPreview.fixture.js';
import {RequiredRootBinding} from './identitySelection.js';
import {validateLocalRequest,trustedFrontendOrigin} from './requestGuard.js';
import {syntheticHostEntryAuthority} from './identity.fixture.js';
import {personalResume} from '../shared/contracts/personalSession.js';
import {PersonalClient} from '../client/personalClient.js';

const profile=(origin:string,rpId:string,bindAddress='100.64.12.3'):PrivateConnectionProfile=>({version:1,origin,rpId,bindAddress,serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'},storeId:randomUUID()});
const A=profileAuthority(profile('https://alpha.example.test:8443','alpha.example.test'));
const B=profileAuthority(profile('https://beta.example.test','beta.example.test','192.168.7.9'));
const raw=(a:PrivateAuthority,extra:string[]=[])=>['Host',a.host,'Origin',a.origin,...extra];

test('profile authority is one canonical tuple; mismatched origin/RP/port forms refuse',()=>{
 assert.deepEqual({...A},{mode:'stored-profile',origin:'https://alpha.example.test:8443',rpId:'alpha.example.test',host:'alpha.example.test:8443',port:8443});
 assert.deepEqual({...B},{mode:'stored-profile',origin:'https://beta.example.test',rpId:'beta.example.test',host:'beta.example.test',port:443});
 assert.ok(Object.isFrozen(A));assert.equal(sameAuthority(A,B),false);assert.equal(sameAuthority(A,profileAuthority(profile(A.origin,A.rpId))),true);for(const k of ['mode','origin','rpId','host','port'] as const)assert.equal(sameAuthority(A,{...A,[k]:k==='port'?9443:k==='mode'?'legacy-preview':'x'} as PrivateAuthority),false,k);
 for(const [origin,rp] of [['https://alpha.example.test:8443','beta.example.test'],['https://alpha.example.test:8443','example.test'],['http://alpha.example.test','alpha.example.test'],['https://alpha.example.test:443','alpha.example.test'],['https://alpha.example.test/','alpha.example.test'],['https://10.1.2.3','10.1.2.3']])
  assert.throws(()=>profileAuthority(profile(origin,rp)),`${origin} ${rp}`);
 for(const bad of ['https://[::1]','https://alpha.example.test:0','https://ALPHA.example.test','https://localhost:8443','https://a.example.test:8443#x'])assert.equal(canonicalHttpsOrigin(bad),null,bad);
 assert.throws(()=>createIdentityRuntime({listenerAudience:'private-personal',directory:null,privateAuthority:{...A,rpId:'beta.example.test'}}),/Invalid private authority/);
 assert.throws(()=>createIdentityRuntime({listenerAudience:'private-personal',directory:null,privateAuthority:{...A,port:443}}),/Invalid private authority/);
 assert.throws(()=>createIdentityRuntime({listenerAudience:'private-personal',directory:null,privateAuthority:{...A,host:'beta.example.test'}}),/Invalid private authority/);
 assert.equal(createIdentityRuntime({listenerAudience:'private-personal',directory:null}).privateAuthority.origin,LEGACY_PRIVATE_AUTHORITY.origin,'no profile = explicit legacy tuple');
 assert.deepEqual({...createIdentityRuntime({listenerAudience:'private-personal',directory:null,privateAuthority:A}).privateAuthority},{...A});
});

test('request guard: two deployments accept only their own Host/Origin; forwarding headers and host-API origins never confer authority',()=>{
 for(const [mine,other] of [[A,B],[B,A]] as const){
  assert.equal(privateRequestGuard({method:'GET',url:'/context',rawHeaders:raw(mine)},false,mine).kind,'protected');
  assert.throws(()=>privateRequestGuard({method:'GET',url:'/context',rawHeaders:raw(other)},false,mine),'other deployment');
  assert.throws(()=>privateRequestGuard({method:'GET',url:'/context',rawHeaders:['Host',mine.host,'Origin',other.origin]},false,mine),'origin mismatch');
  assert.throws(()=>privateRequestGuard({method:'GET',url:'/context',rawHeaders:['Host',other.host,'Origin',mine.origin]},false,mine),'host mismatch');
  assert.throws(()=>privateRequestGuard({method:'GET',url:'/context',rawHeaders:raw(LEGACY_PRIVATE_AUTHORITY)},false,mine),'legacy tuple refused under a stored profile');
  assert.throws(()=>privateRequestGuard({method:'GET',url:'/context',rawHeaders:['Host',other.host,'X-Forwarded-Host',mine.host,'Forwarded','host='+mine.host,'Origin',mine.origin]},false,mine),'forwarding cannot supply Host');
  for(const origin of ['http://127.0.0.1:8080','http://127.0.0.1:8090','null',mine.origin+'/'])assert.throws(()=>privateRequestGuard({method:'POST',url:'/logout',rawHeaders:['Host',mine.host,'Origin',origin,'Content-Type','application/json','X-Zeroos-Personal','1','Content-Length','2']},false,mine),origin);
  for(const url of ['/identity/private-connection','/bootstrap','/models','/lifecycle/start'])assert.throws(()=>privateRequestGuard({method:'GET',url,rawHeaders:raw(mine)},false,mine),url);
 }
 assert.throws(()=>privateRequestGuard({method:'GET',url:'/context',rawHeaders:['Host','alpha.example.test','Origin',A.origin]},false,A),'port-less Host on :8443 tuple');
 assert.equal(privateRequestGuard({method:'GET',url:'/context',rawHeaders:raw(LEGACY_PRIVATE_AUTHORITY)}).kind,'protected','legacy default unchanged');
 assert.throws(()=>privateRequestGuard({method:'GET',url:'/context',rawHeaders:raw(A)}),'profile tuple is not legacy');
});

test('zeroOS/ZER0 host-API guards are unchanged and never admit a Personal profile origin',()=>{
 assert.equal(trustedFrontendOrigin(A.origin),false);assert.equal(trustedFrontendOrigin(LEGACY_PRIVATE_AUTHORITY.origin),false);
 for(const origin of ['http://127.0.0.1:8080','http://127.0.0.1:8090'])assert.equal(validateLocalRequest({host:'127.0.0.1:3000',origin},'127.0.0.1:3000').ok,true,origin);
 assert.equal(validateLocalRequest({host:'127.0.0.1:3000',origin:A.origin},'127.0.0.1:3000').ok,false);
 assert.equal(validateLocalRequest({host:A.host,origin:'http://127.0.0.1:8080'},'127.0.0.1:3000').ok,false);
});

test('WebAuthn: ceremonies verify only against the selected tuple; cross-deployment and legacy replay refuse; clientData is never rewritten',async()=>{
 const a=authenticatorFixture(undefined,A),b=authenticatorFixture(undefined,B),legacy=authenticatorFixture();
 const c=randomBytes(32).toString('base64url');
 const keyA=await verifyPersonalRegistration(a.registration(c),c,a.userHandle,A);
 assert.equal((await verifyPersonalAuthentication(a.authentication(c),c,keyA,A)).counter,1);
 await assert.rejects(verifyPersonalRegistration(a.registration(c),c,a.userHandle,B),/Passkey refused/);
 await assert.rejects(verifyPersonalRegistration(a.registration(c),c,a.userHandle,LEGACY_PRIVATE_AUTHORITY),/Passkey refused/);
 await assert.rejects(verifyPersonalAuthentication(a.authentication(c,{},2),c,keyA,B),/Passkey refused/,'A assertion replayed on B');
 await assert.rejects(verifyPersonalRegistration(b.registration(c),c,b.userHandle,A),/Passkey refused/);
 await assert.rejects(verifyPersonalRegistration(legacy.registration(c),c,legacy.userHandle,A),/Passkey refused/,'legacy enrollment cannot be replayed onto a profile');
 await assert.rejects(verifyPersonalRegistration(a.registration(c),c,a.userHandle,{origin:A.origin,rpId:B.rpId}),/Passkey refused/,'inconsistent expectation refused before library');
 await assert.rejects(verifyPersonalRegistration(a.registration(c),c,a.userHandle,{origin:A.origin,rpId:A.rpId+'.'}),/Passkey refused/);
 const forged=a.registration(c),client=JSON.parse(Buffer.from(forged.response.clientDataJSON,'base64url').toString());client.origin=B.origin;forged.response.clientDataJSON=Buffer.from(JSON.stringify(client)).toString('base64url');
 await assert.rejects(verifyPersonalRegistration(forged,c,a.userHandle,B),/Passkey refused/,'rewritten clientData fails rpIdHash/signature binding');
 // Correctly signed but split tuples: page origin A with a legacy or foreign RP hash. Only the exact expectation refuses these.
 const mixed=authenticatorFixture(a.userHandle,{origin:A.origin,rpId:LEGACY_PRIVATE_AUTHORITY.rpId});
 await assert.rejects(verifyPersonalRegistration(mixed.registration(c),c,mixed.userHandle,A),/Passkey refused/,'legacy RP hash under profile origin');
 await assert.rejects(verifyPersonalAuthentication(a.authentication(c,{},5,3,LEGACY_PRIVATE_AUTHORITY.rpId),c,keyA,A),/Passkey refused/,'assertion with legacy RP hash under profile origin');
 const split=authenticatorFixture(undefined,{origin:A.origin,rpId:B.rpId});
 await assert.rejects(verifyPersonalRegistration(split.registration(c),c,split.userHandle,{origin:A.origin,rpId:B.rpId}),/Passkey refused/,'inconsistent expectation refused even when the library would accept it');
 assert.equal((await verifyPersonalAuthentication(a.authentication(c,{},5,4),c,keyA,A)).counter,4,'positive control after refusals');
});

test('browser resume, invitation and client proofs are scoped to the page origin',async()=>{
 const key='k'.repeat(87),now=Date.now(),resume={version:1,origin:A.origin,sessionId:'s_'+'a'.repeat(12),expiresAt:now+60_000,browserKey:key};
 assert.ok(personalResume(resume,key,A.origin,now));
 assert.equal(personalResume(resume,key,B.origin,now),null);assert.equal(personalResume(resume,key,LEGACY_PRIVATE_AUTHORITY.origin,now),null);assert.equal(personalResume(resume,key,'',now),null);
 const calls:string[]=[];const client=new PersonalClient(async(url)=>{calls.push(String(url));return new Response(JSON.stringify({ok:true,data:{}}),{status:200,headers:{'content-type':'application/json'}});},B.origin);
 await client.call('/login/begin',{browserKey:key}).catch(()=>{});
 assert.deepEqual(calls,[B.origin+'/login/begin'],'fetch is addressed to the page origin only');
 const bad=new PersonalClient(async(url)=>{calls.push('BAD '+String(url));return new Response('{}');},'');
 await assert.rejects(bad.call('/login/begin',{browserKey:key}),/unavailable/);assert.ok(!calls.some(u=>u.startsWith('BAD')),'no request without an approved page origin');
});

test('listener under a stored profile: enrollment, signed requests, wrong key/cookie, profile-switch replay, revoked and blocked',async t=>{
 const f=await privateListenerFixture(t,{privateAuthority:A}),g=await privateListenerFixture(t,{privateAuthority:B});
 assert.equal(f.identity.privateAuthority.origin,A.origin);
 const begin=await f.request('POST','/login/begin',{browserKey:f.browserKey});assert.equal(begin.status,200,begin.text);assert.equal(begin.value.data.origin,A.origin);assert.equal(begin.value.data.rpId,A.rpId);
 await f.enroll();await g.enroll();
 assert.equal((await f.request('GET','/context',{},{},true)).status,200,'own tuple admitted');
 const signed=(origin:string,method:string,target:string,key=f.keys.privateKey,sessionId=f.getSessionId())=>{const p={sessionId,at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:createHash('sha256').update('').digest('hex')};
  return Buffer.from(JSON.stringify({...p,signature:sign('sha256',Buffer.from(browserProofMessage(p,{method,url:origin+target,contentType:'',filename:''})),{key,dsaEncoding:'ieee-p1363'}).toString('base64url')})).toString('base64url');};
 assert.equal((await f.request('GET','/context',{},{'x-zeroos-proof':signed(A.origin,'GET','/context')})).status,200,'manual proof control');
 for(const origin of [LEGACY_PRIVATE_AUTHORITY.origin,B.origin])assert.equal((await f.request('GET','/context',{},{'x-zeroos-proof':signed(origin,'GET','/context')})).status,401,'proof for '+origin+' replayed on A (bad proof: 401 ZEROOS-IDENTITY-001)');
 assert.equal((await f.request('GET','/context',{},{'x-zeroos-proof':signed(A.origin,'GET','/context',g.keys.privateKey)})).status,401,'wrong signing key');
 const gProofForA=signed(A.origin,'GET','/context',g.keys.privateKey,g.getSessionId());
 assert.equal((await f.request('GET','/context',{},{'x-zeroos-proof':gProofForA})).status,401,'B session proof re-addressed to A');
 f.setCookie('__Host-zeroos_personal='+'Z'.repeat(43));assert.equal((await f.request('GET','/context',{},{},true)).status,401,'wrong cookie');
 assert.equal((await g.request('GET','/context',{},{host:A.host,origin:A.origin},true)).status,403,'A Host/Origin at B');
 assert.equal((await g.request('GET','/context',{},{},true)).status,200,'B unaffected');
 await g.identity.revokeRemoteCredential(g.admin,g.remote().credentials[0].id,undefined,g.principal);assert.equal((await g.request('GET','/context',{},{},true)).status,401,'revoked');
 const h=await privateListenerFixture(t,{privateAuthority:A});await h.enroll();assert.equal((await h.request('GET','/context',{},{},true)).status,200);
 await h.identity.setRemoteBlocked(h.admin,true,undefined,h.principal);assert.equal((await h.request('GET','/context',{},{},true)).status,401,'blocked');
});

test('Caddyfile: legacy bytes unchanged; profile renders one host/port site with source-qualified PEM and no automation or HTTP',()=>{
 const legacy={address:'127.0.0.1',socket:'/private/tmp/example/control/api.sock',caDirectory:'/private/tmp/example/tls'};
 const fixture=readFileSync(new URL('./fixtures/private-caddyfile.txt',import.meta.url),'utf8');
 assert.equal(privateCaddyfile(legacy),fixture);assert.equal(privateCaddyfile({...legacy,authority:LEGACY_PRIVATE_AUTHORITY}),fixture);
 const cert={certificate:'/srv/zp/.zeroos-private-connection/s/leaf.pem',privateKey:'/srv/zp/.zeroos-private-connection/s/key.pem'};
 const text=privateCaddyfile({...legacy,address:'100.64.12.3',authority:A,certificate:cert});
 assert.match(text,/^https:\/\/alpha\.example\.test:8443 \{$/m);assert.match(text,/^ bind 100\.64\.12\.3$/m);
 assert.match(text,new RegExp('^ tls '+cert.certificate.replaceAll('.','\\.')+' '+cert.privateKey.replaceAll('.','\\.')+'$','m'));
 for(const authority of [{...A,port:9443},{...A,port:443},{...A,host:'alpha.example.test'}])assert.throws(()=>privateCaddyfile({...legacy,address:'100.64.12.3',authority,certificate:cert}),/authority invalid/,JSON.stringify(authority));
 assert.match(text,/^ auto_https off$/m);assert.match(text,/^ ocsp_stapling off$/m);assert.match(text,/^ {2}strict_sni_host on$/m);
 for(const h of ['X-Forwarded-For','X-Forwarded-Host','X-Forwarded-Proto'])assert.match(text,new RegExp('header_up -'+h));
 assert.match(text,/^ {2}header_up X-ZeroOS-Client-Addr \{remote_host\}$/m,'W64 S3: Caddy overwrites the grouping header from the TCP peer');assert.doesNotMatch(text,/header_up \+/);
 assert.doesNotMatch(text,/tls internal|disable_redirects|http:\/\/|zeroos\.home\.arpa|8443 \{[\s\S]*https:\/\//);
 const portless=privateCaddyfile({...legacy,address:'192.168.7.9',authority:B,certificate:cert});assert.match(portless,/^https:\/\/beta\.example\.test \{$/m);
 const exact=privateCaddyfile({...legacy,address:'100.64.12.3',authority:A,certificate:{certificate:'/srv/c/leaf.pem',privateKey:'/srv/c/key.pem'}});
 assert.equal(exact,readFileSync(new URL('./fixtures/private-caddyfile-profile.txt',import.meta.url),'utf8'),'exact profile Caddyfile inventory');
 const diff=(x:string,y:string)=>x.split('\n').filter(l=>!y.split('\n').includes(l));
 assert.deepEqual(diff(exact,fixture),[' auto_https off',' ocsp_stapling off','https://alpha.example.test:8443 {',' bind 100.64.12.3',' tls /srv/c/leaf.pem /srv/c/key.pem'],'only tuple, bind and TLS source lines differ');
 assert.deepEqual(diff(fixture,exact),[' auto_https disable_redirects','https://zeroos.home.arpa:8443 {',' bind 127.0.0.1',' tls internal']);
});

test('bind and certificate source policy: 100.64/10 only as explicit profile bind; no IPv6, wildcard, public or unqualified PEM',()=>{
 const base={socket:'/private/tmp/example/control/api.sock',caDirectory:'/private/tmp/example/tls'},cert={certificate:'/srv/c/leaf.pem',privateKey:'/srv/c/key.pem'};
 for(const address of ['100.64.0.1','100.127.255.254','127.0.0.1','10.2.3.4','172.16.0.1','192.168.1.1'])assert.doesNotThrow(()=>privateCaddyfile({...base,address,authority:A,certificate:cert}),address);
 for(const address of ['100.63.255.255','100.128.0.1','0.0.0.0','8.8.8.8','255.255.255.255',''])assert.throws(()=>privateCaddyfile({...base,address,authority:A,certificate:cert}),/bind address/,address);
 assert.throws(()=>privateCaddyfile({...base,address:'100.64.0.1\n admin :2019',authority:A,certificate:cert}),/bind address|IPv6/,'directive injection');
 for(const address of ['::','::1','fd7a:115c:a1e0::1','[::1]'])assert.throws(()=>privateCaddyfile({...base,address,authority:A,certificate:cert}),/IPv6/,address);
 assert.throws(()=>privateCaddyfile({...base,address:'100.64.0.1'}),/bind address/,'legacy preview keeps its pre-04 address set');
 assert.throws(()=>privateCaddyfile({...base,address:'127.0.0.1',authority:A}),/certificate source/,'profile without PEM');
 assert.throws(()=>privateCaddyfile({...base,address:'127.0.0.1',certificate:cert}),/certificate source/,'legacy with PEM');
 for(const bad of [{...cert,certificate:'relative/leaf.pem'},{...cert,privateKey:'/srv/c/../k/key.pem'},{...cert,certificate:'/srv/c/leaf.pem {\n}'},{...cert,privateKey:'/srv/c/key pem.pem'},{...cert,privateKey:cert.certificate},{...cert,certificate:'/srv/c/leaf.crt'}])
  assert.throws(()=>privateCaddyfile({...base,address:'127.0.0.1',authority:A,certificate:bad}),/certificate source/,JSON.stringify(bad));
 assert.throws(()=>privateCaddyfile({...base,address:'127.0.0.1',authority:{...A,mode:'legacy-preview'}}),/authority/,'legacy mode cannot carry a custom tuple');
 assert.throws(()=>privateCaddyfile({...base,address:'127.0.0.1',authority:{...A,host:'beta.example.test:8443'},certificate:cert}),/authority/);
});

/** Synthetic PEM material in a private temp dir; key bytes are never printed. */
async function pemDir(t:test.TestContext){
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'c04-pem-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const run=(args:string[])=>execFileSync('openssl',args,{cwd:dir,stdio:'ignore'});
 const key=(name:string)=>{run(['genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-out',name]);return path.join(dir,name);};
 const self=(name:string,keyFile:string,san:string,ca=false,days='2')=>{run(['req','-x509','-new','-key',keyFile,'-out',name,'-days',days,'-sha256','-subj',ca?'/CN=synthetic-ca':'/CN=synthetic-self-signed','-addext','subjectAltName='+san,'-addext','basicConstraints=critical,CA:'+(ca?'TRUE':'FALSE')]);return path.join(dir,name);};
 const issued=async(name:string,keyFile:string,san:string,caCert:string,caKey:string)=>{await fs.writeFile(path.join(dir,name+'.ext'),`subjectAltName=${san}\nbasicConstraints=critical,CA:FALSE\n`);run(['req','-new','-key',keyFile,'-subj','/CN=synthetic-issued-leaf','-sha256','-out',name+'.csr']);run(['x509','-req','-in',name+'.csr','-CA',caCert,'-CAkey',caKey,'-CAcreateserial','-days','2','-sha256','-out',name,'-extfile',name+'.ext']);return path.join(dir,name);};
 return {dir,key,self,issued};
}
test('external PEM qualification: exact host, unexpired leaf, matching unencrypted key, custody and chain',async t=>{
 const p=await pemDir(t),k=p.key('key.pem'),leaf=p.self('leaf.pem',k,'DNS:alpha.example.test');
 await fs.chmod(k,0o600);
 const ok=await qualifyExternalPem({certificate:leaf,privateKey:k},A);assert.match(ok.fingerprint256,/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);assert.equal(ok.chain.length,1);
 assert.ok(!JSON.stringify(ok).includes('PRIVATE KEY'),'key bytes never returned');
 await assert.rejects(qualifyExternalPem({certificate:leaf,privateKey:k},B),/host/,'other deployment name');
 await assert.rejects(qualifyExternalPem({certificate:leaf,privateKey:k},LEGACY_PRIVATE_AUTHORITY),/mode/);
 await assert.rejects(qualifyExternalPem({certificate:leaf,privateKey:k},A,Date.now()+5*86400_000),/validity/,'expired');
 await assert.rejects(qualifyExternalPem({certificate:leaf,privateKey:k},A,Date.now()-86400_000),/validity/,'not yet valid');
 const other=p.key('other.pem');await fs.chmod(other,0o600);await assert.rejects(qualifyExternalPem({certificate:leaf,privateKey:other},A),/key mismatch/);
 const wild=p.self('wild.pem',k,'DNS:*.example.test');await assert.rejects(qualifyExternalPem({certificate:wild,privateKey:k},A),/host/,'wildcards refused');
 const ca=p.self('ca-leaf.pem',k,'DNS:alpha.example.test',true);await assert.rejects(qualifyExternalPem({certificate:ca,privateKey:k},A),/CA/);
 await fs.chmod(k,0o640);await assert.rejects(qualifyExternalPem({certificate:leaf,privateKey:k},A),/custody/,'group-readable key');await fs.chmod(k,0o600);
 await fs.chmod(leaf,0o666);await assert.rejects(qualifyExternalPem({certificate:leaf,privateKey:k},A),/custody/,'writable cert');await fs.chmod(leaf,0o644);
 await fs.chmod(p.dir,0o750);await assert.rejects(qualifyExternalPem({certificate:leaf,privateKey:k},A),/custody/,'shared directory');await fs.chmod(p.dir,0o700);
 const link=path.join(p.dir,'link.pem');await fs.symlink(leaf,link);await assert.rejects(qualifyExternalPem({certificate:link,privateKey:k},A),/custody/,'symlink');
 const hard=path.join(p.dir,'hard.pem');await fs.link(k,hard);await assert.rejects(qualifyExternalPem({certificate:leaf,privateKey:hard},A),/custody/,'hard link');await fs.unlink(hard);
 const enc=path.join(p.dir,'enc.pem');execFileSync('openssl',['pkcs8','-topk8','-in',k,'-out',enc,'-passout','pass:synthetic-only','-v2','aes-256-cbc'],{stdio:'ignore'});await fs.chmod(enc,0o600);
 await assert.rejects(qualifyExternalPem({certificate:leaf,privateKey:enc},A),/private key format/,'encrypted key');
 const junk=path.join(p.dir,'junk.pem');await fs.writeFile(junk,(await fs.readFile(leaf,'utf8'))+'\nsmuggled\n');await assert.rejects(qualifyExternalPem({certificate:junk,privateKey:k},A),/certificate format/);
 const both=path.join(p.dir,'both.pem');await fs.writeFile(both,(await fs.readFile(leaf,'utf8'))+(await fs.readFile(k,'utf8')),{mode:0o600});await assert.rejects(qualifyExternalPem({certificate:both,privateKey:k},A),/certificate format/,'key inside certificate file');
 await assert.rejects(qualifyExternalPem({certificate:path.join(p.dir,'missing.pem'),privateKey:k},A),/custody/);
 const caKey=p.key('ca-key.pem'),caCert=p.self('ca.pem',caKey,'DNS:synthetic-ca.example.test',true),lk=p.key('lk.pem');await fs.chmod(lk,0o600);
 const child=await p.issued('child.pem',lk,'DNS:alpha.example.test',caCert,caKey);const full=path.join(p.dir,'full.pem');await fs.writeFile(full,(await fs.readFile(child,'utf8'))+(await fs.readFile(caCert,'utf8')));
 assert.equal((await qualifyExternalPem({certificate:full,privateKey:lk},A)).chain.length,2);
 const wrongChain=path.join(p.dir,'wrong-chain.pem');await fs.writeFile(wrongChain,(await fs.readFile(child,'utf8'))+(await fs.readFile(leaf,'utf8')));await assert.rejects(qualifyExternalPem({certificate:wrongChain,privateKey:lk},A),/chain/);
});

test('intended transport shutdown: an unqualified certificate refuses Start before socket, file or child; Stop is clean; no restart',async t=>{
 const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'c04t')),control=path.join(top,'control'),ca=path.join(top,'tls'),pem=path.join(top,'pem');
 t.after(()=>fs.rm(top,{recursive:true,force:true}));for(const d of [control,ca,pem])await fs.mkdir(d,{mode:0o700});
 await fs.writeFile(path.join(pem,'leaf.pem'),'-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n'.padEnd(80,' '));await fs.writeFile(path.join(pem,'key.pem'),'not a key'.padEnd(80,'x'),{mode:0o600});
 const server=http.createServer(),binary=path.join(top,'absent-caddy');
 const transport=createPrivateTransport(server,{address:'100.64.12.3',socket:path.join(control,'api.sock'),caDirectory:ca,binary,authority:A,certificate:{certificate:path.join(pem,'leaf.pem'),privateKey:path.join(pem,'key.pem')}});
 await assert.rejects(transport.start(),/External certificate refused/);
 assert.equal(server.listening,false);assert.equal(transport.running(),false);assert.deepEqual(await fs.readdir(control),[],'no reservation, Caddyfile or socket');
 await transport.stop();assert.deepEqual(await fs.readdir(control),[]);
 assert.throws(()=>transport.start(),/fresh supervised composition/);
});

test('qualified certificate passes source qualification and still stops at binary custody (no substitute Caddy)',async t=>{
 const p=await pemDir(t),k=p.key('key.pem'),leaf=p.self('leaf.pem',k,'DNS:alpha.example.test');await fs.chmod(k,0o600);
 const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'c04q')),control=path.join(top,'control'),ca=path.join(top,'tls');t.after(()=>fs.rm(top,{recursive:true,force:true}));
 for(const d of [control,ca])await fs.mkdir(d,{mode:0o700});await fs.writeFile(path.join(top,'caddy'),'synthetic non-caddy bytes');
 const server=http.createServer(),transport=createPrivateTransport(server,{address:'127.0.0.1',socket:path.join(control,'api.sock'),caDirectory:ca,binary:path.join(top,'caddy'),authority:A,certificate:{certificate:leaf,privateKey:k}});
 await assert.rejects(transport.start(),/binary differs/);assert.equal(server.listening,false);assert.deepEqual(await fs.readdir(control),[]);await transport.stop();
});

test('composition: stored profile threads one tuple into preview target, transport and Identity; mismatch refuses; legacy unchanged',async t=>{
 const f=await previewFixture(t),legacy=loadPersonalPreview(f.binding,f.release)!;
 assert.equal(legacy.authority,LEGACY_PRIVATE_AUTHORITY);assert.equal(legacy.target.origin,'https://zeroos.home.arpa:8443');assert.equal(legacy.transport.address,'127.0.0.1');assert.equal('certificate' in legacy.transport,false);
 const store=await initializeIdentityStore(path.join(f.root,'identity'),{remotePreview:true});
 const stored={...profile(A.origin,A.rpId,'100.64.12.3'),storeId:store.storeId},file=path.join(f.binding.selection.configurationDirectory,'config.json');
 const raw=JSON.stringify({dataRoot:f.root,layoutVersion:1,privateConnection:stored});await fs.writeFile(file,raw);
 const c=await fs.stat(file),r=await fs.stat(f.root),binding=new RequiredRootBinding({...f.binding.selection,rootIdentity:[r.dev,r.ino],configIdentity:[c.dev,c.ino],configSha256:createHash('sha256').update(raw).digest('hex')});
 const preview=loadPersonalPreview(binding,f.release)!;
 assert.deepEqual({...preview.authority},{...A});assert.equal(preview.transport.address,'100.64.12.3');assert.equal(preview.target.origin,A.origin);assert.equal(preview.target.rpId,A.rpId);assert.equal(preview.target.mode,'stored-profile');
 const custody=path.join(f.binding.selection.workspaceParent,'.zeroos-private-connection',store.storeId);
 assert.deepEqual(preview.transport.certificate,{certificate:path.join(custody,'leaf.pem'),privateKey:path.join(custody,'key.pem')});
 assert.ok(privateCaddyfile(preview.transport).includes('https://alpha.example.test:8443 {'));
 const legacyIdentity=createIdentityRuntime({listenerAudience:'private-personal',directory:null});
 assert.throws(()=>composePrivateAccess(legacyIdentity,binding,preview),/authority differs/,'identity left on legacy tuple');
 assert.equal(composePrivateAccess(createIdentityRuntime({listenerAudience:'private-personal',directory:null,privateAuthority:preview.authority}),binding,preview).selected,true);
 assert.throws(()=>composePrivateAccess(createIdentityRuntime({listenerAudience:'private-personal',directory:null,privateAuthority:B}),binding,preview),/authority differs/);
 const composed=await composeApplicationIdentity(binding,null,syntheticHostEntryAuthority as never,f.release);t.after(()=>composed.identity.close({timeoutMs:1000}));
 assert.deepEqual({...composed.identity.privateAuthority},{...A},'entry composition threads the stored profile');
 const other={...stored,origin:B.origin,rpId:B.rpId},raw2=JSON.stringify({dataRoot:f.root,layoutVersion:1,privateConnection:{...other,storeId:randomUUID()}});await fs.writeFile(file,raw2);
 const c2=await fs.stat(file);assert.throws(()=>loadPersonalPreview(new RequiredRootBinding({...binding.selection,configIdentity:[c2.dev,c2.ino],configSha256:createHash('sha256').update(raw2).digest('hex')}),f.release),/store binding/,'profile from another store refuses');
});

test('startup probe trust follows the profile: leaf-only private-CA chain verifies via partial chain + fingerprint pin; wrong name, pin or missing partial chain refuse',async t=>{
 const {profileProbeTrust}=await import('./privateCertificate.js');const tls=await import('node:tls');
 const p=await pemDir(t),caKey=p.key('ca-key.pem'),caCert=p.self('ca-cert.pem',caKey,'DNS:synthetic-ca.invalid',true),k=p.key('key.pem');await fs.chmod(k,0o600);
 const leaf=await p.issued('leaf.pem',k,'DNS:alpha.example.test',caCert,caKey),pem=await qualifyExternalPem({certificate:leaf,privateKey:k},A);
 assert.equal(pem.chain.length,1,'leaf only: the private CA is not part of the profile PEM');
 const issuedCertificate=new X509Certificate(readFileSync(leaf)),issuerCertificate=new X509Certificate(readFileSync(caCert));
 assert.notEqual(issuedCertificate.subject,issuedCertificate.issuer,'fixture must not classify as self-issued');
 assert.equal(issuedCertificate.verify(issuerCertificate.publicKey),true,'actual issuer signature');
 assert.equal(issuedCertificate.verify(issuedCertificate.publicKey),false,'issued fixture is not cryptographically self-signed');
 const dialFor=async(certificate:string,privateKey:string)=>{
  const server=tls.createServer({cert:readFileSync(certificate),key:readFileSync(privateKey)},s=>s.end('ok'));await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>server.close(()=>r())));
  const port=(server.address() as {port:number}).port;
  return (opts:Record<string,unknown>)=>new Promise<string>(resolve=>{const s=tls.connect({host:'127.0.0.1',port,...opts});s.once('secureConnect',()=>{s.destroy();resolve('ok');});s.once('error',e=>resolve((e as NodeJS.ErrnoException).code??e.message));});
 };
 const dial=await dialFor(leaf,k),trust=profileProbeTrust(pem);
 assert.equal(await dial({servername:A.rpId,...trust}),'ok');
 assert.notEqual(await dial({servername:B.rpId,...trust}),'ok','other deployment name');
 assert.notEqual(await dial({servername:A.rpId,...trust,allowPartialTrustChain:false}),'ok','no silent full-chain fallback');
 assert.notEqual(await dial({servername:A.rpId,...profileProbeTrust({...pem,fingerprint256:pem.fingerprint256.replace(/^../,pem.fingerprint256.startsWith('00')?'01':'00')})}),'ok','pinned fingerprint');
 assert.notEqual(await dial({servername:A.rpId,ca:trust.ca}),'ok','default verification alone does not accept a leaf-only private chain');
 assert.equal('rejectUnauthorized' in trust,false,'never accept-any-certificate');
 // Explicitly trusting a real self-signed leaf is valid even without partial-chain mode.
 const selfKey=p.key('self-key.pem'),selfLeaf=p.self('self-leaf.pem',selfKey,'DNS:alpha.example.test');await fs.chmod(selfKey,0o600);
 const selfCertificate=new X509Certificate(readFileSync(selfLeaf));assert.equal(selfCertificate.subject,selfCertificate.issuer);assert.equal(selfCertificate.verify(selfCertificate.publicKey),true);
 const selfPem=await qualifyExternalPem({certificate:selfLeaf,privateKey:selfKey},A),selfTrust=profileProbeTrust(selfPem),selfDial=await dialFor(selfLeaf,selfKey);
 assert.equal(await selfDial({servername:A.rpId,...selfTrust}),'ok','self-signed profile positive control');
 assert.equal(await selfDial({servername:A.rpId,...selfTrust,allowPartialTrustChain:false}),'ok','self-signed explicit anchor needs no partial mode');
 assert.equal(await selfDial({servername:A.rpId,ca:selfTrust.ca}),'ok','default verification accepts explicitly trusted self-signed leaf');
 assert.notEqual(await selfDial({servername:B.rpId,...selfTrust}),'ok','self-signed anchor still checks hostname');
 assert.notEqual(await selfDial({servername:A.rpId,...profileProbeTrust({...selfPem,fingerprint256:pem.fingerprint256})}),'ok','self-signed anchor still checks exact fingerprint');
 const otherKey=p.key('other-server-key.pem'),otherLeaf=await p.issued('other-server-leaf.pem',otherKey,'DNS:alpha.example.test',caCert,caKey),otherDial=await dialFor(otherLeaf,otherKey);
 assert.notEqual(await otherDial({servername:A.rpId,...trust}),'ok','another same-host issued leaf is not the configured leaf');
 assert.notEqual(await otherDial({servername:A.rpId,...selfTrust}),'ok','another same-host issued leaf is not the self-signed anchor');
});

test('personal browser bundle carries no legacy origin/RP constant; origin and RP come from the page and begin responses',async()=>{
 const main=readFileSync('personal/main.ts','utf8');
 assert.doesNotMatch(main,/zeroos\.home\.arpa|8443/);
 assert.match(main,/if\(!ceremonyMatchesPage\(pageOrigin,start\)\)throw/);
 const {ceremonyMatchesPage}=await import('../shared/contracts/privateConnection.js');
 assert.equal(ceremonyMatchesPage('https://alpha.test:8443',{origin:'https://alpha.test:8443',rpId:'alpha.test'}),true);
 for(const [page,start] of [['https://alpha.test:8443',{origin:'https://beta.test:8443',rpId:'beta.test'}],['https://alpha.test:8443',{origin:'https://alpha.test:8443',rpId:'beta.test'}],['https://alpha.test:8443',{origin:'https://alpha.test:9443',rpId:'alpha.test'}],['https://alpha.test:8443',{origin:'https://alpha.test:8443',rpId:'test'}],['https://alpha.test:8443',{}],['',{origin:'',rpId:''}],['http://alpha.test',{origin:'http://alpha.test',rpId:'alpha.test'}],['https://alpha.test:8443/',{origin:'https://alpha.test:8443/',rpId:'alpha.test'}]] as [string,{origin?:string;rpId?:string}][])assert.equal(ceremonyMatchesPage(page,start),false,JSON.stringify([page,start]));
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'c04-bundle-'));
 try{
  const {build}=await import('esbuild');
  await build({entryPoints:['personal/main.ts'],bundle:true,format:'esm',platform:'browser',target:['safari17','chrome120'],minify:true,outfile:path.join(dir,'personal.js'),logLevel:'silent'});
  const js=readFileSync(path.join(dir,'personal.js'),'utf8');assert.ok(js.length>1000);assert.doesNotMatch(js,/zeroos\.home\.arpa|:8443/);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
