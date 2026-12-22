/** Option A (CERT-90DAY-options.md): keep the phone link's 90-day leaf current under the existing 10-year CA.
 *  About 30 days before the served leaf ends (at startup and every 6 hours) the setup helper signs a fresh leaf with
 *  the same CA (setup/renew.go). The phone pins the CA key, so enrolled phones need no new invite. This module reads
 *  public certificates only; it never opens ca-key.pem, never logs certificate or key bytes, and never creates a CA. */
import fs from 'node:fs';
import path from 'node:path';
import {createPrivateKey,X509Certificate} from 'node:crypto';

/** setup/renew.go LeafRenewalName/LeafRenewalTemp: [leaf, key], replaced atomically by rename in the custody slot. */
export const P3_LEAF_RENEWAL='leaf-renewal.pem',P3_LEAF_RENEWAL_TEMP='leaf-renewal.pem.tmp';
/** C-N1: a bad renewal file is moved aside under this name (never deleted); at most P3_LEAF_RENEWAL_REJECTED_MAX kept. */
export const P3_LEAF_RENEWAL_REJECTED=/^leaf-renewal\.rejected-\d{13}\.pem$/,P3_LEAF_RENEWAL_REJECTED_MAX=4;
const DAY=24*60*60_000;
export const P3_LEAF_RENEWAL_POLICY=Object.freeze({renewBeforeMs:30*DAY,checkEveryMs:6*60*60_000});
/** D-2: 'stale-replaced' = an expired or not-yet-valid renewal from this CA was replaced in place (no aside slot used);
 *  'cleanup-needed' = a bad renewal sits in place because all aside slots are full: someone must remove files by hand. */
export const P3_LEAF_RENEWAL_EVENTS=['certificate-renewed','certificate-renewal-failed','certificate-renewal-stale-replaced','certificate-renewal-cleanup-needed'] as const;
export type P3LeafRenewalEvent=typeof P3_LEAF_RENEWAL_EVENTS[number];
/** ok: more than 30 days left (or just renewed). failed: renewal was due and did not succeed; the current leaf is kept. */
export type P3LeafRenewalState=Readonly<{state:'ok'|'failed';expiresAt:string|null;renewedAt:string|null}>;

function readPublic(file:string,max:number):Buffer{
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 // D-1: exactly custody's file rule (p3Custody.ts stat(): regular, 0600, one link, owner, no symlink anywhere), so the
 // renewal status and custody can never disagree about the same file.
 try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size<1||s.size>max||(s.mode&0o777)!==0o600||s.uid!==process.getuid?.()||fs.realpathSync(file)!==file)throw Error('P3 leaf unavailable.');return fs.readFileSync(fd);}finally{fs.closeSync(fd);}
}
const PAIR=/^(-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n)(-----BEGIN PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PRIVATE KEY-----\r?\n)$/;
export type P3RenewalFile='absent'|'valid'|'stale'|'bad';
/** C-N1: the same pair validation custody applies (p3Custody.ts renewal()), plus: strictly later than setup's leaf and
 *  time-valid now. D-2: a pair that passes everything except the time window (expired: Mac off past its end; not yet
 *  valid: a clock step) is 'stale', not tampered: it is never served, never moved aside, and renew-leaf replaces it.
 *  Anything else (shape, mode, link, CA:TRUE, foreign CA, SAN/EKU drift, key mismatch, older) is 'bad'. */
function inspectRenewal(slot:string,ca:X509Certificate,leaf:X509Certificate,now:number):{file:P3RenewalFile;until?:number}{
 const file=path.join(slot,P3_LEAF_RENEWAL);if(!fs.lstatSync(file,{throwIfNoEntry:false}))return {file:'absent'};
 let bytes:Buffer|undefined;
 try{
  bytes=readPublic(file,65536+16384);const pair=PAIR.exec(bytes.toString('utf8'));if(!pair)return {file:'bad'};
  const renewed=new X509Certificate(pair[1]),from=Date.parse(renewed.validFrom),until=Date.parse(renewed.validTo);
  const ok=!renewed.ca&&!renewed.raw.equals(ca.raw)&&renewed.checkIssued(ca)&&renewed.verify(ca.publicKey)&&renewed.publicKey.asymmetricKeyType==='ec'&&renewed.publicKey.asymmetricKeyDetails?.namedCurve==='prime256v1'
   &&renewed.subjectAltName===leaf.subjectAltName&&JSON.stringify(renewed.keyUsage)===JSON.stringify(leaf.keyUsage)&&renewed.checkHost('zeroos.home.arpa',{wildcards:false,subject:'never'})==='zeroos.home.arpa'
   &&renewed.checkPrivateKey(createPrivateKey(pair[2]))&&until>Date.parse(leaf.validTo);
  return !ok?{file:'bad'}:now>=from&&now<until?{file:'valid',until}:{file:'stale'};
 }catch{return {file:'bad'};}
 finally{bytes?.fill(0);} // the file also holds the leaf key; it is checked against the certificate, never kept or logged
}
/** End of the leaf that would be served (setup's leaf, or a valid later renewal from the same CA), the CA's end, and
 *  the renewal file's verdict. */
export function p3ServedLeafUntil(slot:string,now=Date.now()){
 const ca=new X509Certificate(readPublic(path.join(slot,'ca.pem'),65536)),leaf=new X509Certificate(readPublic(path.join(slot,'leaf.pem'),65536));
 if(!ca.ca||!leaf.checkIssued(ca)||!leaf.verify(ca.publicKey))throw Error('P3 leaf unavailable.');
 const renewal=inspectRenewal(slot,ca,leaf,now),until=renewal.file==='valid'?renewal.until!:Date.parse(leaf.validTo);
 return {until:Math.min(until,Date.parse(ca.validTo)),caUntil:Date.parse(ca.validTo),renewal:renewal.file};
}
/** C-N1: move a bad renewal aside in the slot (rename, never delete). False when the aside limit is reached. */
function moveAside(slot:string):boolean{
 if(fs.readdirSync(slot).filter(n=>P3_LEAF_RENEWAL_REJECTED.test(n)).length>=P3_LEAF_RENEWAL_REJECTED_MAX)return false;
 let at=Date.now(),name:string;for(;;){name=`leaf-renewal.rejected-${String(at).padStart(13,'0')}.pem`;if(!fs.lstatSync(path.join(slot,name),{throwIfNoEntry:false}))break;at++;}
 fs.renameSync(path.join(slot,P3_LEAF_RENEWAL),path.join(slot,name));return true;
}
export function p3RenewalLine(event:P3LeafRenewalEvent){return `[private] phone link ${event}`;}

export function createP3LeafRenewal(input:{slot:string;renew:()=>Promise<unknown>;now?:()=>number;console?:(line:string)=>void}){
 const now=input.now??Date.now,out=input.console??((line:string)=>console.log(line));
 let current:P3LeafRenewalState|undefined,rejected=false,running:Promise<P3LeafRenewalState|undefined>|undefined,timer:ReturnType<typeof setInterval>|undefined;
 let sink:((event:P3LeafRenewalEvent)=>void)|undefined;const pending:P3LeafRenewalEvent[]=[];
 const emit=(event:P3LeafRenewalEvent)=>{out(p3RenewalLine(event));if(sink){try{sink(event);}catch{/* log only */}}else if(pending.length<4)pending.push(event);};
 const iso=(n:number)=>Number.isFinite(n)?new Date(n).toISOString():null;
 async function once():Promise<P3LeafRenewalState|undefined>{
  if(!fs.lstatSync(input.slot,{throwIfNoEntry:false}))return current=undefined;
  let before:ReturnType<typeof p3ServedLeafUntil>;
  let warned=false;
  const failed=(until:number|null)=>current=Object.freeze({state:'failed' as const,expiresAt:until===null?null:iso(until),renewedAt:current?.renewedAt??null});
  try{before=p3ServedLeafUntil(input.slot,now());}catch{emit('certificate-renewal-failed');return failed(null);}
  // C-N1: a bad renewal file is never served and never reported 'ok'. Setup's leaf is served while it is valid
  // (custody falls back); the file is moved aside so a fresh renewal can be installed. 'failed' sticks until one is.
  if(before.renewal==='bad'){
   rejected=true;emit('certificate-renewal-failed');warned=true;
   let moved=false;try{moved=moveAside(input.slot);}catch{moved=false;}
   // Kept in place (aside slots full, or rename refused): never overwritten (renew-leaf refuses it too). Rejected files
   // are never deleted automatically; the Mac log says manual cleanup is needed.
   if(!moved){emit('certificate-renewal-cleanup-needed');return failed(before.until);}
   try{before=p3ServedLeafUntil(input.slot,now());}catch{return failed(null);}
  }
  // D-2: a stale renewal is replaced now (renew-leaf writes over it atomically), whatever setup's leaf has left.
  const stale=before.renewal==='stale';
  if(!stale&&before.until-now()>P3_LEAF_RENEWAL_POLICY.renewBeforeMs)return rejected?failed(before.until):current=Object.freeze({state:'ok',expiresAt:iso(before.until),renewedAt:current?.renewedAt??null});
  // A leaf cannot outlive its CA; a CA this close to its end needs a new setup (option B), never a silent new CA here.
  if(before.caUntil-now()<=P3_LEAF_RENEWAL_POLICY.renewBeforeMs){emit('certificate-renewal-failed');return current=Object.freeze({state:'failed',expiresAt:iso(before.until),renewedAt:current?.renewedAt??null});}
  try{await input.renew();const after=p3ServedLeafUntil(input.slot,now());
   if(after.renewal==='valid'&&after.until>before.until){rejected=false;emit(stale?'certificate-renewal-stale-replaced':'certificate-renewed');return current=Object.freeze({state:'ok',expiresAt:iso(after.until),renewedAt:iso(now())});}
  }catch{/* fall through: keep serving the current leaf */}
  if(!warned)emit('certificate-renewal-failed');return failed(before.until);
 }
 const check=()=>running??=once().catch(()=>current).finally(()=>{running=undefined;});
 return Object.freeze({
  check,state:()=>current,
  /** Periodic check; the timer never keeps the process alive. Events also go to the phone-link log once attached. */
  start(log?:(event:P3LeafRenewalEvent)=>void){if(log){sink=log;for(const e of pending.splice(0))try{log(e);}catch{/* log only */}}if(!timer){timer=setInterval(()=>{void check();},P3_LEAF_RENEWAL_POLICY.checkEveryMs);timer.unref?.();}},
  stop(){clearInterval(timer);timer=undefined;sink=undefined;},
 });
}
