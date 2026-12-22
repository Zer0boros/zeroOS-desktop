/** Connection05 (D04-3, D04-4): pinned trust anchor — hostname, expiry, chain/trust and renewal compatibility; read-only expiry report. Synthetic PEMs, loopback TLS only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {profileAuthority,type PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import {qualifyExternalPem,profileProbeTrust,certificateExpiryNotice,CERTIFICATE_RENEW_SOON_MS} from './privateCertificate.js';

const profile=(origin:string,rpId:string):PrivateConnectionProfile=>({version:1,origin,rpId,bindAddress:'100.64.12.3',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'},storeId:randomUUID()});
const A=profileAuthority(profile('https://alpha.example.test:8443','alpha.example.test'));
async function pemDir(t:test.TestContext){
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'c05-pem-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const run=(args:string[])=>execFileSync('openssl',args,{cwd:dir,stdio:'ignore'});
 const key=async(name:string)=>{run(['genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-pkeyopt','ec_param_enc:named_curve','-out',name]);await fs.chmod(path.join(dir,name),0o600);return path.join(dir,name);};
 const ca=(name:string,keyFile:string)=>{run(['req','-x509','-sha256','-new','-key',keyFile,'-out',name,'-days','2','-subj','/CN=synthetic-ca','-addext','basicConstraints=critical,CA:TRUE']);return path.join(dir,name);};
 const issued=async(name:string,keyFile:string,san:string,caCert:string,caKey:string)=>{await fs.writeFile(path.join(dir,name+'.ext'),`subjectAltName=${san}\nbasicConstraints=critical,CA:FALSE\n`);run(['req','-new','-sha256','-key',keyFile,'-subj','/CN=synthetic','-out',name+'.csr']);run(['x509','-req','-sha256','-in',name+'.csr','-CA',caCert,'-CAkey',caKey,'-CAcreateserial','-days','2','-out',name,'-extfile',name+'.ext']);return path.join(dir,name);};
 return {dir,key,ca,issued};
}
async function serve(t:test.TestContext,cert:string,key:string){
 const server=tls.createServer({cert:readFileSync(cert),key:readFileSync(key)},s=>s.end('ok'));await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>server.close(()=>r())));
 const port=(server.address() as {port:number}).port;
 return (opts:Record<string,unknown>)=>new Promise<string>(resolve=>{const s=tls.connect({host:'127.0.0.1',port,...opts});s.once('secureConnect',()=>{s.destroy();resolve('ok');});s.once('error',e=>resolve((e as NodeJS.ErrnoException).code??e.message));});
}

test('renewal compatibility: a renewed leaf (same key or new key) re-qualifies and is trusted after the deliberate restart; the old pin refuses it',async t=>{
 const p=await pemDir(t),caKey=await p.key('ca-key.pem'),caCert=p.ca('ca.pem',caKey),k=await p.key('key.pem'),k2=await p.key('key2.pem');
 const leaf=await p.issued('leaf.pem',k,'DNS:alpha.example.test',caCert,caKey),old=await qualifyExternalPem({certificate:leaf,privateKey:k},A);
 const sameKey=await p.issued('renewed.pem',k,'DNS:alpha.example.test',caCert,caKey),newKey=await p.issued('rekeyed.pem',k2,'DNS:alpha.example.test',caCert,caKey);
 for(const [name,cert,key] of [['same-key',sameKey,k],['new-key',newKey,k2]] as const){
  const renewed=await qualifyExternalPem({certificate:cert,privateKey:key},A);assert.notEqual(renewed.fingerprint256,old.fingerprint256,name);
  const dial=await serve(t,cert,key);
  assert.equal(await dial({servername:A.rpId,...profileProbeTrust(renewed)}),'ok',name+': re-qualified pin');
  const stale=await dial({servername:A.rpId,...profileProbeTrust(old)});assert.notEqual(stale,'ok',name+': stale pin never silently follows a renewal');assert.match(stale,/UNABLE_TO_GET_ISSUER_CERT_LOCALLY|Private certificate differs\./,name);
  assert.equal(await dial({servername:A.rpId,ca:[...old.chain,readFileSync(cert,'utf8')],allowPartialTrustChain:true,checkServerIdentity:profileProbeTrust(old).checkServerIdentity}),'Private certificate differs.',name+': fingerprint pin refuses even when the renewed chain verifies');
 }
 await assert.rejects(qualifyExternalPem({certificate:newKey,privateKey:k},A),/key mismatch/,'renewed leaf with the old key file');
});

test('pinned anchor: hostname, expiry and chain are each checked; trust is only the configured PEM (no system store, no accept-any)',async t=>{
 const p=await pemDir(t),caKey=await p.key('ca-key.pem'),caCert=p.ca('ca.pem',caKey),otherKey=await p.key('other-ca-key.pem'),otherCa=p.ca('other-ca.pem',otherKey),k=await p.key('key.pem');
 const leaf=await p.issued('leaf.pem',k,'DNS:alpha.example.test',caCert,caKey),pem=await qualifyExternalPem({certificate:leaf,privateKey:k},A);
 const wrongHost=await p.issued('wrong-host.pem',k,'DNS:beta.example.test',caCert,caKey);
 await assert.rejects(qualifyExternalPem({certificate:wrongHost,privateKey:k},A),/host/);
 await assert.rejects(qualifyExternalPem({certificate:leaf,privateKey:k},A,Date.parse(pem.notAfter)),/validity/,'expired at notAfter');
 await assert.rejects(qualifyExternalPem({certificate:leaf,privateKey:k},A,Date.now()-3*86400000),/validity/,'not yet valid');
 const trust=profileProbeTrust(pem);
 assert.deepEqual(trust.ca,[...pem.chain]);assert.equal('rejectUnauthorized' in trust,false);
 const impostor=await p.issued('impostor.pem',k,'DNS:alpha.example.test',otherCa,otherKey),dialImpostor=await serve(t,impostor,k);
 assert.notEqual(await dialImpostor({servername:A.rpId,...trust}),'ok','same name, same key, other issuer: refused by the pin');
 assert.notEqual(await dialImpostor({servername:A.rpId,ca:[readFileSync(otherCa,'utf8')],checkServerIdentity:trust.checkServerIdentity}),'ok','even when the impostor chain verifies, the fingerprint pin refuses');
 const dial=await serve(t,leaf,k);
 assert.notEqual(await dial({servername:'beta.example.test',...trust}),'ok','wrong name');
 assert.notEqual(await dial({servername:A.rpId,ca:[readFileSync(otherCa,'utf8')],allowPartialTrustChain:true,checkServerIdentity:trust.checkServerIdentity}),'ok','chain must verify to the configured anchor');
});

test('D04-3: expiry notice is pure and bounded: ok, renew-soon, expired; malformed input refuses',()=>{
 const notAfter='2026-12-01T00:00:00.000Z',to=Date.parse(notAfter);
 assert.deepEqual({...certificateExpiryNotice({notAfter},to-CERTIFICATE_RENEW_SOON_MS-1)},{notAfter,remainingMs:CERTIFICATE_RENEW_SOON_MS+1,level:'ok'});
 assert.equal(certificateExpiryNotice({notAfter},to-CERTIFICATE_RENEW_SOON_MS).level,'renew-soon');
 assert.equal(certificateExpiryNotice({notAfter},to-1).level,'renew-soon');
 assert.equal(certificateExpiryNotice({notAfter},to).level,'expired');
 assert.ok(Object.isFrozen(certificateExpiryNotice({notAfter},to)));
 for(const bad of [{notAfter:'never'},{notAfter:''}])assert.throws(()=>certificateExpiryNotice(bad,to),/Certificate expiry unavailable/);
 assert.throws(()=>certificateExpiryNotice({notAfter},Number.NaN),/unavailable/);assert.throws(()=>certificateExpiryNotice({notAfter},to,-1),/unavailable/);
});
