/** External-PEM qualification for a stored private-connection profile. Reads custody files; never logs, returns or copies key bytes. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {X509Certificate,createPrivateKey} from 'node:crypto';
import tls,{type PeerCertificate} from 'node:tls';
import type {PrivateAuthority} from '../shared/contracts/privateConnection.js';
export type ExternalPemPaths=Readonly<{certificate:string;privateKey:string}>;
export type QualifiedPem=Readonly<{fingerprint256:string;notAfter:string;chain:readonly string[]}>;
const refuse=(why:string):never=>{throw Error(`External certificate refused: ${why}.`);};
/** Absolute, normalized, conservative path alphabet so Caddyfile rendering needs no quoting. */
export function pemPathSafe(file:unknown):file is string {return typeof file==='string'&&file.length<=1024&&/^\/[A-Za-z0-9/_.-]+\.pem$/.test(file)&&path.resolve(file)===file&&!file.split('/').includes('..');}
async function custody(file:string,key:boolean,max:number){
 if(!pemPathSafe(file))refuse('path');
 const dir=await fs.lstat(path.dirname(file)).catch(()=>refuse('custody'));
 if(!dir.isDirectory()||dir.isSymbolicLink()||(dir.mode&0o077)!==0||dir.uid!==process.getuid?.()||await fs.realpath(path.dirname(file))!==path.dirname(file))refuse('custody');
 const s=await fs.lstat(file).catch(()=>refuse('custody'));
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid?.()||await fs.realpath(file)!==file||(key?(s.mode&0o077)!==0:(s.mode&0o022)!==0)||s.size<64||s.size>max)refuse('custody');
 return (await fs.readFile(file)).toString('ascii');
}
const blocks=(text:string)=>[...text.matchAll(/-----BEGIN ([A-Z0-9 ]+)-----\r?\n[A-Za-z0-9+/=\r\n]+-----END \1-----/g)];
/** Source-qualifies an operator-supplied leaf (+ optional chain) for exactly the selected RP host, with a matching unencrypted key. */
export async function qualifyExternalPem(paths:ExternalPemPaths,authority:PrivateAuthority,now=Date.now()):Promise<QualifiedPem>{
 if(authority.mode!=='stored-profile')refuse('mode');
 if(paths.certificate===paths.privateKey||path.dirname(paths.certificate)!==path.dirname(paths.privateKey))refuse('custody');
 const certText=await custody(paths.certificate,false,65536),keyText=await custody(paths.privateKey,true,16384);
 const certs=blocks(certText),keys=blocks(keyText);
 if(!certs.length||certs.length>4||certs.some(b=>b[1]!=='CERTIFICATE')||certText.replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,'').trim()!=='')refuse('certificate format');
 if(keys.length!==1||keys[0][1]!=='PRIVATE KEY'||keyText.trim()!==keys[0][0].trim())refuse('private key format');
 let chain:X509Certificate[];try{chain=certs.map(b=>new X509Certificate(b[0]));}catch{return refuse('certificate parse');}
 const leaf=chain[0];
 if(leaf.ca)refuse('leaf is a CA');
 const from=Date.parse(leaf.validFrom),to=Date.parse(leaf.validTo);
 if(!Number.isFinite(from)||!Number.isFinite(to)||now<from||now>=to)refuse('validity');
 if(leaf.checkHost(authority.rpId,{wildcards:false,subject:'never'})!==authority.rpId)refuse('host');
 let key;try{key=createPrivateKey({key:keyText,format:'pem'});}catch{return refuse('private key parse');}
 if(!leaf.checkPrivateKey(key))refuse('key mismatch');
 for(let i=1;i<chain.length;i++){if(!chain[i].ca||!chain[i-1].checkIssued(chain[i])||!chain[i-1].verify(chain[i].publicKey))refuse('chain');}
 return Object.freeze({fingerprint256:leaf.fingerprint256,notAfter:new Date(to).toISOString(),chain:Object.freeze(certs.map(b=>b[0]))});
}
/** Startup-probe trust for a qualified external PEM: only the file's own chain is trusted (partial chain, so a leaf-only file from a private CA works), the leaf fingerprint is pinned and the RP name is still checked. Never accept-any. */
export function profileProbeTrust(pem:QualifiedPem):{ca:string[];allowPartialTrustChain:true;checkServerIdentity:(host:string,cert:PeerCertificate)=>Error|undefined}{
 return {ca:[...pem.chain],allowPartialTrustChain:true,checkServerIdentity:(host,cert)=>cert.fingerprint256!==pem.fingerprint256?Error('Private certificate differs.'):tls.checkServerIdentity(host,cert)};
}
/** Connection05 (D04-3): bounded, read-only expiry report for an already-qualified PEM. Pure: no file, network, renewal or restart; the Owner renews the external PEM and restarts deliberately. */
export const CERTIFICATE_RENEW_SOON_MS=30*24*60*60*1000;
export function certificateExpiryNotice(pem:Pick<QualifiedPem,'notAfter'>,now=Date.now(),renewSoonMs=CERTIFICATE_RENEW_SOON_MS):Readonly<{notAfter:string;remainingMs:number;level:'ok'|'renew-soon'|'expired'}>{
 const to=Date.parse(pem.notAfter);if(!Number.isFinite(to)||!Number.isFinite(now)||!(renewSoonMs>=0))throw Error('Certificate expiry unavailable.');
 const remainingMs=to-now;return Object.freeze({notAfter:new Date(to).toISOString(),remainingMs,level:remainingMs<=0?'expired':remainingMs<=renewSoonMs?'renew-soon':'ok'});
}
