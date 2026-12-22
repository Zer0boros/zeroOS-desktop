/** Option A: renew the 90-day phone-link leaf under the existing CA; hot-swap it; keep pin and bundle.json.
 *  On this Linux box the darwin setup helper cannot run, so the leaf is signed by the local OpenSSL fixture with the
 *  slot's own CA (the helper's job; its signing is tested in native/p3-tsnet-adapter/setup/renew_test.go).
 *  TLS runs over an in-process stream pair only: no listener, no port. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import sync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import tls from 'node:tls';
import {duplexPair} from 'node:stream';
import {createHash,randomBytes,X509Certificate} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {custodyFixture} from './p3Custody.fixture.js';
import {loadP3Artifacts} from './p3Artifacts.js';
import {readP3Custody} from './p3Custody.js';
import {bindP3Tls,createP3ServingContext} from './p3TlsBinding.js';
import {createP3LeafRenewal,P3_LEAF_RENEWAL,P3_LEAF_RENEWAL_TEMP,P3_LEAF_RENEWAL_POLICY,type P3LeafRenewalEvent} from './p3LeafRenewal.js';
import {p3LinkLogLine} from './p3LinkHealth.js';
import {p3NetworkStatus} from './p3NetworkStatus.js';

const HOST='zeroos.home.arpa',DAY=24*60*60_000;
const sha=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
/** Stand-in for `zeroos-p3-setup renew-leaf`: same CA, same SAN/EKU, new key, atomic temp+rename in the slot. */
async function signRenewal(slot:string,ca='ca',bad:{ext?:string;san?:string;eku?:string;otherKey?:boolean;notAfter?:Date;at?:Date}={}){
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'p3-renew-'));
 try{
  const run=(args:string[])=>execFileSync('/usr/bin/openssl',args,{cwd:dir,stdio:'ignore',timeout:10000});
  run(['genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-pkeyopt','ec_param_enc:named_curve','-out','r.key']);
  run(['req','-new','-sha256','-key','r.key','-subj','/CN=Synthetic P3 renewed','-out','r.csr']);
  await fs.writeFile(path.join(dir,'r.ext'),bad.ext??'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage='+(bad.eku??'serverAuth')+'\nsubjectAltName='+(bad.san??'DNS:'+HOST)+'\n');
  const stamp=(d:Date)=>d.toISOString().replace(/[-:T]/g,'').slice(0,14)+'Z';
  const caPem=ca==='ca'?path.join(slot,'ca.pem'):path.join(ca,'ca.pem'),caKey=ca==='ca'?path.join(slot,'ca-key.pem'):path.join(ca,'ca.key');
  const dated=bad.at?[new Date(bad.at.getTime()-5*60_000),new Date(bad.at.getTime()+90*DAY)]:bad.notAfter?[new Date(Date.now()-60*60_000),bad.notAfter]:null;
  if(!dated)run(['x509','-req','-sha256','-in','r.csr','-CA',caPem,'-CAkey',caKey,'-set_serial','0x'+randomBytes(15).toString('hex'),'-days','90','-extfile','r.ext','-out','r.pem']);
  else{
   // macOS LibreSSL `x509` has no -not_before/-not_after; `openssl ca` sets explicit dates with OpenSSL and LibreSSL alike.
   await fs.writeFile(path.join(dir,'index.txt'),'');await fs.writeFile(path.join(dir,'serial'),'7f'+randomBytes(14).toString('hex')+'\n');
   await fs.writeFile(path.join(dir,'ca.cnf'),'[ca]\ndefault_ca=d\n[d]\ndatabase=index.txt\nserial=serial\nnew_certs_dir=.\ndefault_md=sha256\npolicy=p\nunique_subject=no\n[p]\ncommonName=supplied\n');
   run(['ca','-batch','-config','ca.cnf','-notext','-in','r.csr','-cert',caPem,'-keyfile',caKey,'-startdate',stamp(dated[0]).slice(2),'-enddate',stamp(dated[1]).slice(2),'-extfile','r.ext','-out','r.pem']);
  }
  if(bad.otherKey)run(['genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-pkeyopt','ec_param_enc:named_curve','-out','r.key']);
  const pair=Buffer.concat([await fs.readFile(path.join(dir,'r.pem')),await fs.readFile(path.join(dir,'r.key'))]);
  const temp=path.join(slot,P3_LEAF_RENEWAL_TEMP);await fs.writeFile(temp,pair,{mode:0o600,flag:'wx'});await fs.rename(temp,path.join(slot,P3_LEAF_RENEWAL));pair.fill(0);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
}
/** The shared fixture CA lasts 3 days; setup's CA lasts 10 years. Re-issue the slot as setup would (10-year CA,
 *  leaf near its end) and re-record bundle.json's material hashes, before anything reads custody. */
async function tenYearCa(slot:string){
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'p3-ca10-'));
 try{
  const run=(args:string[])=>execFileSync('/usr/bin/openssl',args,{cwd:dir,stdio:'ignore',timeout:10000});
  run(['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-keyout','ca.key','-out','ca.pem','-days','3650','-subj','/CN=Synthetic P3 CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign']);
  run(['genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-pkeyopt','ec_param_enc:named_curve','-out','leaf.key']);
  run(['req','-new','-sha256','-key','leaf.key','-subj','/CN=Synthetic P3 leaf','-out','leaf.csr']);
  await fs.writeFile(path.join(dir,'leaf.ext'),'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:'+HOST+'\n');
  run(['x509','-req','-sha256','-in','leaf.csr','-CA','ca.pem','-CAkey','ca.key','-set_serial','0x'+randomBytes(15).toString('hex'),'-days','1','-extfile','leaf.ext','-out','leaf.pem']);
  const material:Record<string,Buffer>={'ca.pem':await fs.readFile(path.join(dir,'ca.pem')),'ca-key.pem':await fs.readFile(path.join(dir,'ca.key')),'leaf.pem':await fs.readFile(path.join(dir,'leaf.pem')),'leaf-key.pem':await fs.readFile(path.join(dir,'leaf.key'))};
  for(const [n,b]of Object.entries(material)){await fs.rm(path.join(slot,n));await fs.writeFile(path.join(slot,n),b,{mode:0o600});}
  const bundleFile=path.join(slot,'bundle.json'),bundle=JSON.parse(await fs.readFile(bundleFile,'utf8'));bundle.material=Object.fromEntries(Object.entries(material).map(([n,b])=>[n,sha(b)]));
  await fs.rm(bundleFile);await fs.writeFile(bundleFile,JSON.stringify(bundle),{mode:0o600});
 }finally{await fs.rm(dir,{recursive:true,force:true});}
}
async function configured(t:test.TestContext){
 const f=await custodyFixture(t,'configured');await tenYearCa(f.paths.slot);const artifacts=(await loadP3Artifacts(f.binding,f.release))!;
 const read=()=>readP3Custody(f.binding,f.storeId,artifacts)!;return {...f,artifacts,read};
}
/** A phone-shaped client: SNI zeroos.home.arpa, TLS 1.3, exactly [leaf, CA], CA-SPKI pin only. */
function handshake(context:tls.SecureContext,pin:string):Promise<{serial:string}>{
 const [serverSide,clientSide]=duplexPair();
 const server=new tls.TLSSocket(serverSide,{isServer:true,secureContext:context,minVersion:'TLSv1.3',ALPNProtocols:['http/1.1']});
 server.on('error',()=>{});
 return new Promise((resolve,reject)=>{
  const client=tls.connect({socket:clientSide,servername:HOST,minVersion:'TLSv1.3',ALPNProtocols:['http/1.1'],rejectUnauthorized:false},()=>{
   try{
    // On the pinned Node, getPeerX509Certificate() leaves a later getPeerCertificate(true) empty; read the chain once and derive the leaf from it.
    const chain=client.getPeerCertificate(true),peer=new X509Certificate(chain.raw);const issuer=new X509Certificate(chain.issuerCertificate.raw);
    assert.equal('sha256:'+sha(issuer.publicKey.export({format:'der',type:'spki'})),pin,'issuer SPKI must equal the enrolled pin');
    assert.ok(peer.checkIssued(issuer)&&peer.verify(issuer.publicKey)&&peer.checkHost(HOST)===HOST);
    resolve({serial:peer.serialNumber});
   }catch(e){reject(e);}finally{client.destroy();server.destroy();}
  });
  client.on('error',reject);
 });
}

test('near expiry renews once under the same CA; far from expiry is a no-op',async t=>{
 const f=await configured(t);let calls=0;const lines:string[]=[];
 const renewal=createP3LeafRenewal({slot:f.paths.slot,renew:async()=>{calls++;await signRenewal(f.paths.slot);},console:l=>lines.push(l)});
 const first=await renewal.check();assert.equal(calls,1,'the 1-day fixture leaf is inside the 30-day window');assert.equal(first?.state,'ok');
 assert.ok(Date.parse(first!.expiresAt!)-Date.now()>80*DAY,'served end moves to the renewed leaf');
 assert.equal((await renewal.check())?.state,'ok');assert.equal(calls,1,'a fresh 90-day leaf is not renewed again');
 const far=createP3LeafRenewal({slot:f.paths.slot,renew:async()=>{calls++;},now:()=>Date.parse(first!.expiresAt!)-P3_LEAF_RENEWAL_POLICY.renewBeforeMs-DAY,console:()=>{}});
 assert.equal((await far.check())?.state,'ok');assert.equal(calls,1,'31 days left: no-op');
 const due=createP3LeafRenewal({slot:f.paths.slot,renew:async()=>{calls++;},now:()=>Date.parse(first!.expiresAt!)-P3_LEAF_RENEWAL_POLICY.renewBeforeMs+DAY,console:()=>{}});
 await due.check();assert.equal(calls,2,'29 days left: renewal is attempted');
 assert.deepEqual(lines,['[private] phone link certificate-renewed']);
});

test('renewed leaf chains to the pinned CA; bundle.json, custody hash and pin are unchanged (no re-invite)',async t=>{
 const f=await configured(t),before=f.read(),bundle=await fs.readFile(path.join(f.paths.slot,'bundle.json'));
 const files=Object.fromEntries(await Promise.all(['ca.pem','ca-key.pem','leaf.pem','leaf-key.pem','intent.json'].map(async n=>[n,sha(await fs.readFile(path.join(f.paths.slot,n)))])));
 await signRenewal(f.paths.slot);const after=f.read();
 assert.equal(after.view.recordSha256,before.view.recordSha256,'custodySha256 (invite + self-delete bindings) is stable');
 assert.equal(after.view.caPin,before.view.caPin,'CA pin is stable');assert.equal(after.view.serverId,before.view.serverId);assert.equal(after.view.generation,before.view.generation);
 assert.ok((await fs.readFile(path.join(f.paths.slot,'bundle.json'))).equals(bundle),'bundle.json bytes unchanged');
 for(const [n,h]of Object.entries(files))assert.equal(sha(await fs.readFile(path.join(f.paths.slot,n))),h,n+' unchanged');
 assert.ok(after.view.state==='configured'&&before.view.state==='configured'&&Date.parse(after.view.expiresAt)>Date.parse(before.view.expiresAt)+80*DAY);
 const pin=bindP3Tls(after.input!.tls,HOST).pin;assert.equal(pin,before.view.caPin,'served chain pins to the enrolled CA');
 // Other ancillary file the helper may leave after a crash: custody still reads.
 await fs.writeFile(path.join(f.paths.slot,P3_LEAF_RENEWAL_TEMP),'partial',{mode:0o600});assert.equal(f.read().view.recordSha256,before.view.recordSha256);
});

test('renew and reconnect: the same pinned client reconnects to the hot-swapped leaf without a restart',async t=>{
 const f=await configured(t),custody=f.read(),material=bindP3Tls(custody.input!.tls,HOST);
 const serving=createP3ServingContext(material.tls,HOST,{minVersion:'TLSv1.3'});serving.start();
 const pin=custody.view.state==='configured'?custody.view.caPin:'';
 const one=await handshake(serving.context(),pin);
 await signRenewal(f.paths.slot);
 const two=await handshake(serving.context(),pin);
 assert.notEqual(two.serial,one.serial,'the new handshake gets the renewed leaf');
 assert.equal(two.serial,new X509Certificate(sync.readFileSync(path.join(f.paths.slot,P3_LEAF_RENEWAL))).serialNumber);
 assert.equal(material.tls.valid(),true,'custody stays valid across the swap (no invalidation, no listener restart)');
 assert.equal(f.read().view.recordSha256,custody.view.recordSha256);
 // A pair from another CA is never adopted: the next handshake keeps the renewed leaf.
 const other=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'p3-other-ca-'));t.after(()=>fs.rm(other,{recursive:true,force:true}));
 execFileSync('/usr/bin/openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-keyout',path.join(other,'ca.key'),'-out',path.join(other,'ca.pem'),'-days','3','-subj','/CN=Other CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign'],{stdio:'ignore'});
 await signRenewal(f.paths.slot,other);
 const three=await handshake(serving.context(),pin);assert.equal(three.serial,two.serial,'foreign-CA renewal is refused; current leaf kept');
 assert.equal(material.tls.valid(),true);
});

test('failure keeps serving the current leaf and raises the Mac warning; logs carry no key material',async t=>{
 const f=await configured(t),custody=f.read(),material=bindP3Tls(custody.input!.tls,HOST);
 const serving=createP3ServingContext(material.tls,HOST,{minVersion:'TLSv1.3'});serving.start();const pin=custody.view.state==='configured'?custody.view.caPin:'';
 const before=await handshake(serving.context(),pin);
 const lines:string[]=[],events:P3LeafRenewalEvent[]=[];
 const renewal=createP3LeafRenewal({slot:f.paths.slot,renew:async()=>{throw Error('helper refused: -----BEGIN PRIVATE KEY----- must never surface');},console:l=>lines.push(l)});
 const state=await renewal.check();assert.equal(state?.state,'failed');
 renewal.start(e=>events.push(e));t.after(()=>renewal.stop());
 assert.deepEqual(events,['certificate-renewal-failed'],'a startup failure reaches the phone-link log once it is attached');
 assert.equal((await handshake(serving.context(),pin)).serial,before.serial,'current leaf still served');assert.equal(material.tls.valid(),true);
 assert.equal(sync.existsSync(path.join(f.paths.slot,P3_LEAF_RENEWAL)),false);
 const status=p3NetworkStatus({resource:()=>undefined,custody:()=>custody.view,provider:()=>undefined,invitesReady:()=>false,removalCleanup:()=>false,runState:()=>'off',certificateRenewal:()=>renewal.state()});
 assert.equal(status.phoneLink.certificateRenewal,'failed','Mac Network status carries the warning');
 // Success path lines too; every line is a closed phone-link log line with no PEM, key or certificate bytes.
 await signRenewal(f.paths.slot);const ok=createP3LeafRenewal({slot:f.paths.slot,renew:async()=>{},now:()=>Date.now()+70*DAY,console:l=>lines.push(l)});await ok.check();
 const material64=[...['ca-key.pem','leaf-key.pem'].map(n=>sync.readFileSync(path.join(f.paths.slot,n),'utf8')),sync.readFileSync(path.join(f.paths.slot,P3_LEAF_RENEWAL),'utf8')].flatMap(s=>s.split('\n').filter(l=>l.length>40));
 for(const line of lines){assert.ok(p3LinkLogLine(line),line);assert.doesNotMatch(line,/BEGIN|PRIVATE|KEY-----/);for(const chunk of material64)assert.ok(!line.includes(chunk));}
 assert.ok(lines.includes('[private] phone link certificate-renewal-failed'));
});

// R20 (C-N1, BA AUDIT-B1-CERT-db2fa9f): this test used to assert fail-closed for a bad renewal while setup's leaf was
// still valid. The Nov 16 follow-up brief (relayed by the Coordinator; not a quote from Owner): fall back to setup's leaf, keep the link up, report 'failed', move the file aside.
// Fail-closed remains when setup's leaf is also unusable (test below). Control: on db2fa9f custody throws here.
test('a bad renewal file never takes the link down while setup\'s leaf is valid (cert-only file)',async t=>{
 const f=await configured(t),before=f.read();
 await fs.writeFile(path.join(f.paths.slot,P3_LEAF_RENEWAL),sync.readFileSync(path.join(f.paths.slot,'leaf.pem')),{mode:0o600});
 const read=f.read();assert.equal(read.view.recordSha256,before.view.recordSha256);assert.equal(read.view.state==='configured'&&read.view.expiresAt,before.view.state==='configured'&&before.view.expiresAt,'setup\'s leaf is served');
 assert.equal(linkUp(f),true);
});

/** BA's planted shapes (AUDIT-B1-CERT-db2fa9f §4) plus a foreign CA and a certificate-only file. */
const BAD:Record<string,(slot:string,t:test.TestContext)=>Promise<void>>={
 'ca-true-same-ca':s=>signRenewal(s,'ca',{ext:'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyCertSign\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:'+HOST+'\n'}),
 'wrong-san':s=>signRenewal(s,'ca',{san:'DNS:other.home.arpa'}),
 'extra-san':s=>signRenewal(s,'ca',{san:'DNS:'+HOST+',DNS:extra.home.arpa'}),
 'extra-client-auth-eku':s=>signRenewal(s,'ca',{eku:'serverAuth,clientAuth'}),
 'key-mismatch':s=>signRenewal(s,'ca',{otherKey:true}),
 'mode-0644':async s=>{await signRenewal(s);await fs.chmod(path.join(s,P3_LEAF_RENEWAL),0o644);},
 'symlink':async(s,t)=>{const other=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'p3-link-'));t.after(()=>fs.rm(other,{recursive:true,force:true}));
  await signRenewal(s);await fs.rename(path.join(s,P3_LEAF_RENEWAL),path.join(other,'pair.pem'));await fs.symlink(path.join(other,'pair.pem'),path.join(s,P3_LEAF_RENEWAL));},
 'older-than-current':s=>signRenewal(s,'ca',{notAfter:new Date(Date.parse(new X509Certificate(sync.readFileSync(path.join(s,'leaf.pem'))).validTo)-60*60_000)}),
 'foreign-ca':async(s,t)=>{const other=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'p3-foreign-'));t.after(()=>fs.rm(other,{recursive:true,force:true}));
  execFileSync('/usr/bin/openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-keyout',path.join(other,'ca.key'),'-out',path.join(other,'ca.pem'),'-days','3650','-subj','/CN=Other CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign'],{stdio:'ignore'});
  await signRenewal(s,other);},
 'certificate-only':async s=>{await fs.writeFile(path.join(s,P3_LEAF_RENEWAL),sync.readFileSync(path.join(s,'leaf.pem')),{mode:0o600});},
};
function linkUp(f:{read:()=>ReturnType<typeof readP3Custody>}){try{const c=f.read()!;return bindP3Tls(c.input!.tls,HOST).tls.valid();}catch{return false;}}
function fingerprint(file:string){const s=sync.lstatSync(file);return s.isSymbolicLink()?'link:'+sync.readlinkSync(file):sha(sync.readFileSync(file));}
const aside=(slot:string)=>sync.readdirSync(slot).filter(n=>/^leaf-renewal\.rejected-\d{13}\.pem$/.test(n));

for(const [kind,plant]of Object.entries(BAD))test(`C-N1 ${kind}: setup's leaf is served, link stays up, status 'failed', file moved aside (never deleted)`,async t=>{
 const f=await configured(t),before=f.read();const original=new X509Certificate(sync.readFileSync(path.join(f.paths.slot,'leaf.pem'))).serialNumber;
 await plant(f.paths.slot,t);const planted=fingerprint(path.join(f.paths.slot,P3_LEAF_RENEWAL));
 // Startup order: renewal check, then custody. The helper is unavailable here (fails), so nothing replaces the file.
 const lines:string[]=[],renewal=createP3LeafRenewal({slot:f.paths.slot,renew:async()=>{throw Error('helper unavailable');},console:l=>lines.push(l)});
 const state=await renewal.check();assert.equal(state?.state,'failed',kind+': never ok');
 assert.equal(sync.existsSync(path.join(f.paths.slot,P3_LEAF_RENEWAL))||sync.lstatSync(path.join(f.paths.slot,P3_LEAF_RENEWAL),{throwIfNoEntry:false})!==undefined,false,'moved out of the served name');
 const moved=aside(f.paths.slot);assert.equal(moved.length,1);assert.equal(fingerprint(path.join(f.paths.slot,moved[0])),planted,'same bytes (or same link), kept');
 const custody=f.read();assert.equal(custody.view.recordSha256,before.view.recordSha256);assert.equal(linkUp(f),true,'link up');
 const serving=createP3ServingContext(bindP3Tls(custody.input!.tls,HOST).tls,HOST,{minVersion:'TLSv1.3'});serving.start();
 assert.equal((await handshake(serving.context(),custody.view.state==='configured'?custody.view.caPin:'')).serial,original,'setup\'s leaf is served');
 const status=p3NetworkStatus({resource:()=>undefined,custody:()=>custody.view,provider:()=>undefined,invitesReady:()=>false,removalCleanup:()=>false,runState:()=>'off',certificateRenewal:()=>renewal.state()});
 assert.equal(status.phoneLink.certificateRenewal,'failed');
 assert.equal((await renewal.check())?.state,'failed','still failed on the next periodic check');
 assert.deepEqual([...new Set(lines)],['[private] phone link certificate-renewal-failed']);for(const l of lines)assert.ok(p3LinkLogLine(l));
});

test('C-N1: custody alone (file planted after the check) also falls back for every bad shape',async t=>{
 for(const [kind,plant]of Object.entries(BAD)){const f=await configured(t);await plant(f.paths.slot,t);assert.equal(linkUp(f),true,kind);}
});

test('C-N1: a bad renewal never reports ok, even far from expiry; a later good renewal clears it and the aside file stays',async t=>{
 const f=await configured(t);await BAD['key-mismatch'](f.paths.slot,t);
 let clock=Date.now()-P3_LEAF_RENEWAL_POLICY.renewBeforeMs*2,helper:()=>Promise<unknown>=async()=>{throw Error('not due');};
 const renewal=createP3LeafRenewal({slot:f.paths.slot,renew:()=>helper(),now:()=>clock,console:()=>{}});
 assert.equal((await renewal.check())?.state,'failed','old code: ok (certificate block alone was accepted)');assert.equal(aside(f.paths.slot).length,1);
 assert.equal((await renewal.check())?.state,'failed','sticky: the next far-from-expiry check still says failed');
 // The OpenSSL stand-in starts the leaf at signing time (the Go helper backdates 5 min); read it a minute later.
 helper=async()=>{await signRenewal(f.paths.slot);clock=Date.now()+60_000;};clock=Date.now();
 assert.equal((await renewal.check())?.state,'ok','once due, a fresh valid renewal from the same CA is installed and served');assert.equal(aside(f.paths.slot).length,1,'the rejected file is kept');
 assert.equal(linkUp(f),true);
});

test('C-N1: at most four files are kept aside; beyond that the bad file stays in place, unserved and never overwritten',async t=>{
 const f=await configured(t);let renews=0;const lines:string[]=[],events:P3LeafRenewalEvent[]=[];
 for(let i=0;i<5;i++){await BAD['wrong-san'](f.paths.slot,t);const r=createP3LeafRenewal({slot:f.paths.slot,renew:async()=>{renews++;throw Error('x');},console:l=>lines.push(l)});r.start(e=>events.push(e));t.after(()=>r.stop());assert.equal((await r.check())?.state,'failed');}
 assert.equal(aside(f.paths.slot).length,4);assert.ok(sync.existsSync(path.join(f.paths.slot,P3_LEAF_RENEWAL)),'fifth stays in place');assert.equal(renews,4,'no renewal over an unmoved bad file');
 // D-2: the fifth bad file asks for manual cleanup in the Mac phone-link log (a closed log line; no paths, no keys).
 assert.equal(lines.filter(l=>l==='[private] phone link certificate-renewal-cleanup-needed').length,1);assert.ok(p3LinkLogLine('[private] phone link certificate-renewal-cleanup-needed'));
 assert.ok(events.includes('certificate-renewal-cleanup-needed'),'reaches the phone-link log the Mac Network status shows');
 assert.equal(linkUp(f),true,'link still up on setup\'s leaf');
});

test('C-N1: with setup\'s leaf also expired, a bad renewal keeps the link closed (fail closed)',async t=>{
 const f=await configured(t);await BAD['key-mismatch'](f.paths.slot,t);
 t.mock.timers.enable({apis:['Date'],now:Date.now()+2*DAY});
 assert.throws(()=>f.read(),'custody refuses: no valid leaf to serve');assert.equal(linkUp(f),false);
 const r=createP3LeafRenewal({slot:f.paths.slot,renew:async()=>{throw Error('x');},console:()=>{}});assert.equal((await r.check())?.state,'failed');
 assert.equal(linkUp(f),false,'still closed after the bad file is moved aside');
});

// D-1: the renewal status uses custody's exact file rule (0600). Control: on c1130f5 a 0400/0700 renewal reported
// 'ok' (status said fine) while custody silently served setup's leaf and no renewal was ever attempted.
for(const mode of [0o400,0o700])test(`D-1 mode ${mode.toString(8)}: reported 'failed', moved aside, custody serves setup's leaf`,async t=>{
 const f=await configured(t);const original=new X509Certificate(sync.readFileSync(path.join(f.paths.slot,'leaf.pem'))).serialNumber;
 await signRenewal(f.paths.slot);await fs.chmod(path.join(f.paths.slot,P3_LEAF_RENEWAL),mode);let renews=0;
 const r=createP3LeafRenewal({slot:f.paths.slot,renew:async()=>{renews++;throw Error('helper unavailable');},console:()=>{}});
 assert.equal((await r.check())?.state,'failed');assert.equal(aside(f.paths.slot).length,1);assert.equal(renews,1,'a renewal is attempted again');
 assert.equal((sync.statSync(path.join(f.paths.slot,aside(f.paths.slot)[0])).mode&0o777),mode,'moved as is');
 const custody=f.read(),serving=createP3ServingContext(bindP3Tls(custody.input!.tls,HOST).tls,HOST,{minVersion:'TLSv1.3'});serving.start();
 assert.equal((await handshake(serving.context(),custody.view.state==='configured'?custody.view.caPin:'')).serial,original);
});
test('D-1: a 0600 renewal is accepted and served (no renewal, no aside)',async t=>{
 const f=await configured(t);await signRenewal(f.paths.slot);let renews=0;
 const r=createP3LeafRenewal({slot:f.paths.slot,renew:async()=>{renews++;},console:()=>{}});
 assert.equal((await r.check())?.state,'ok');assert.equal(renews,0);assert.equal(aside(f.paths.slot).length,0);
 const custody=f.read(),serving=createP3ServingContext(bindP3Tls(custody.input!.tls,HOST).tls,HOST,{minVersion:'TLSv1.3'});serving.start();
 assert.equal((await handshake(serving.context(),custody.view.state==='configured'?custody.view.caPin:'')).serial,new X509Certificate(sync.readFileSync(path.join(f.paths.slot,P3_LEAF_RENEWAL))).serialNumber);
});

// D-2: an expired or not-yet-valid renewal from this CA is superseded, not tampered: it is replaced in place and never
// uses an aside slot. Control: on c1130f5 each one was moved aside, so the 4 slots ran out after 4 such events.
test('D-2: six renewal cycles with the Mac off past each end keep renewing and use no aside slot',async t=>{
 const f=await configured(t),start=Date.now(),lines:string[]=[];let clock=start;
 const r=createP3LeafRenewal({slot:f.paths.slot,renew:()=>signRenewal(f.paths.slot,'ca',{at:new Date(clock)}),now:()=>clock,console:l=>lines.push(l)});
 for(let i=1;i<=6;i++){clock=start+i*100*DAY;const s=await r.check();assert.equal(s?.state,'ok',`cycle ${i}`);assert.ok(Date.parse(s!.expiresAt!)>clock+80*DAY);assert.equal(aside(f.paths.slot).length,0,`cycle ${i}: no aside slot used`);}
 assert.deepEqual(lines,['[private] phone link certificate-renewed',...Array(5).fill('[private] phone link certificate-renewal-stale-replaced')]);
 for(const l of lines){assert.ok(p3LinkLogLine(l));assert.doesNotMatch(l,/BEGIN|PRIVATE|KEY/);}
});
test('D-2: a not-yet-valid renewal (clock stepped back) is replaced; until then setup\'s leaf is served',async t=>{
 const f=await configured(t);await signRenewal(f.paths.slot,'ca',{at:new Date(Date.now()+30*DAY)});const planted=sha(sync.readFileSync(path.join(f.paths.slot,P3_LEAF_RENEWAL)));
 assert.equal(linkUp(f),true,'custody serves setup\'s leaf meanwhile');
 const lines:string[]=[],r=createP3LeafRenewal({slot:f.paths.slot,renew:()=>signRenewal(f.paths.slot),console:l=>lines.push(l)});
 assert.equal((await r.check())?.state,'ok');assert.equal(aside(f.paths.slot).length,0,'no aside slot used');
 assert.notEqual(sha(sync.readFileSync(path.join(f.paths.slot,P3_LEAF_RENEWAL))),planted,'replaced in place');
 assert.deepEqual(lines,['[private] phone link certificate-renewal-stale-replaced']);assert.equal(linkUp(f),true);
});
test('D-2: with all four aside slots full, an expired or not-yet-valid renewal still renews',async t=>{
 const f=await configured(t);
 for(let i=0;i<4;i++){await BAD['key-mismatch'](f.paths.slot,t);await createP3LeafRenewal({slot:f.paths.slot,renew:async()=>{throw Error('x');},console:()=>{}}).check();}
 assert.equal(aside(f.paths.slot).length,4);assert.equal(sync.existsSync(path.join(f.paths.slot,P3_LEAF_RENEWAL)),false);
 await signRenewal(f.paths.slot,'ca',{at:new Date(Date.now()+30*DAY)});
 const r=createP3LeafRenewal({slot:f.paths.slot,renew:()=>signRenewal(f.paths.slot),console:()=>{}});
 assert.equal((await r.check())?.state,'ok','the cap never blocks a fresh renewal');assert.equal(aside(f.paths.slot).length,4,'the rejected files are kept, none added');
 assert.equal(linkUp(f),true);
});
