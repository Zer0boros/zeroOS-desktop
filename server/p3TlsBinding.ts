/** Supplied-material binding. No file custody, CA generation or trust discovery; option A renewals are only adopted. */
import {createHash,createPrivateKey,X509Certificate} from 'node:crypto';
import tls from 'node:tls';
import type {P3TlsMaterial} from './p3UnixIngress.js';

export type P3TlsProvider=P3TlsMaterial & Readonly<{caCertificate:string}>;
const unavailable=()=>Error('P3 TLS binding unavailable.');
const MAX_TIMER=2_147_483_647;
function blocks(text:unknown,label:string,max:number,count:number):string[]{
 if(typeof text!=='string'||Buffer.byteLength(text)>max)throw unavailable();
 const pattern=new RegExp('-----BEGIN '+label+'-----\\r?\\n[A-Za-z0-9+/=\\r\\n]+-----END '+label+'-----','g');
 const found=[...text.matchAll(pattern)].map(m=>m[0]);
 if(!found.length||found.length>count||text.replace(pattern,'').trim()!=='')throw unavailable();return found;
}
type Pair=Readonly<{certificate:string;privateKey:string;from:number;until:number}>;
/** One leaf + key, issued directly by `ca` for `hostname`. Returns the [leaf, CA] chain the phone expects. */
function verifiedPair(certificateInput:unknown,keyInput:unknown,ca:X509Certificate,caText:string,hostname:string):Pair{
 const certificates=blocks(certificateInput,'CERTIFICATE',65536,2);blocks(keyInput,'PRIVATE KEY',16384,1);const privateKey=keyInput as string;
 const leaf=new X509Certificate(certificates[0]);
 if(leaf.ca||leaf.raw.equals(ca.raw)||leaf.checkHost(hostname,{wildcards:false,subject:'never'})!==hostname||!leaf.checkPrivateKey(createPrivateKey({key:privateKey,format:'pem'}))||!leaf.checkIssued(ca)||!leaf.verify(ca.publicKey))throw unavailable();
 if(certificates.length===2&&!new X509Certificate(certificates[1]).raw.equals(ca.raw))throw unavailable();
 const dates=[leaf.validFrom,ca.validFrom,leaf.validTo,ca.validTo].map(Date.parse);
 if(dates.some(n=>!Number.isFinite(n)))throw unavailable();
 // Fresh clients possess only the CA SPKI pin, so always deliver its verified certificate.
 const certificate=certificates[0]+'\n'+caText+'\n';if(Buffer.byteLength(certificate)>65536)throw unavailable();
 return Object.freeze({certificate,privateKey,from:Math.max(dates[0],dates[1]),until:Math.min(dates[2],dates[3])});
}
/** The pin is a direct issuing root/intermediate CA, never a caller's independent string. Option A: an optional
 *  provider current() may hand over a renewed leaf; it is adopted only if it verifies against the SAME CA (same pin). */
export function bindP3Tls(source:P3TlsProvider,hostname:string):Readonly<{pin:string;tls:P3TlsMaterial}>{
 let pair:Pair,pin:string,ca:X509Certificate,caText:string,seen:unknown;
 let sourceValid:()=>boolean,sourceSubscribe:P3TlsProvider['onInvalidated'],sourceCurrent:P3TlsProvider['current'];
 try {
  const keys=Object.keys(source??{}).sort().join(',');
  if(!source||typeof source!=='object'||Array.isArray(source)||(keys!=='caCertificate,certificate,onInvalidated,privateKey,valid'&&keys!=='caCertificate,certificate,current,onInvalidated,privateKey,valid'))throw unavailable();
  const {certificate:certificateInput,privateKey:keyInput,caCertificate:caInput,valid:validInput,onInvalidated:subscribeInput,current:currentInput}=source;
  if(typeof validInput!=='function'||typeof subscribeInput!=='function'||(currentInput!==undefined&&typeof currentInput!=='function'))throw unavailable();
  caText=blocks(caInput,'CERTIFICATE',65536,1)[0];ca=new X509Certificate(caText);if(!ca.ca)throw unavailable();
  pair=verifiedPair(certificateInput,keyInput,ca,caText,hostname);seen=certificateInput;
  pin='sha256:'+createHash('sha256').update(ca.publicKey.export({format:'der',type:'spki'})).digest('hex');
  sourceValid=validInput.bind(source);sourceSubscribe=subscribeInput.bind(source);sourceCurrent=currentInput?.bind(source);
  if(Date.now()<pair.from||Date.now()>=pair.until||sourceValid()!==true)throw unavailable();
 }catch{throw unavailable();}
 /** Adopt a renewal only when it is a later leaf from the same CA; otherwise keep serving the current one. */
 const refresh=()=>{
  if(!sourceCurrent)return;
  try{const next=sourceCurrent();if(!next||next.certificate===seen)return;seen=next.certificate;
   const candidate=verifiedPair(next.certificate,next.privateKey,ca,caText,hostname);
   if(candidate.until>pair.until&&Date.now()>=candidate.from&&Date.now()<candidate.until){pair=candidate;if(timer){clearTimeout(timer);timer=undefined;arm();}}
  }catch{/* A refused renewal never replaces or invalidates the current leaf. */}
 };
 let terminal=false,subscribed=false,listener:(()=>void)|undefined,timer:ReturnType<typeof setTimeout>|undefined;
 const invalidate=()=>{if(terminal)return;terminal=true;clearTimeout(timer);timer=undefined;listener?.();};
 const valid=()=>{if(terminal)return false;try{refresh();const now=Date.now();if(now>=pair.from&&now<pair.until&&sourceValid()===true)return true;}catch{/* Supplied provider refusal is terminal. */}invalidate();return false;};
 const arm=()=>{if(!valid())return;timer=setTimeout(()=>{timer=undefined;arm();},Math.min(MAX_TIMER,Math.max(1,pair.until-Date.now())));timer.unref?.();};
 const tls:P3TlsMaterial=Object.freeze({certificate:pair.certificate,privateKey:pair.privateKey,valid,
  ...(sourceCurrent?{current:()=>{refresh();return Object.freeze({certificate:pair.certificate,privateKey:pair.privateKey});}}:{}),
  onInvalidated(callback:()=>void){
  if(subscribed||typeof callback!=='function')throw unavailable();subscribed=true;listener=callback;
  let detach:(()=>void)|undefined,removed=false,removalFailure:Error|undefined;
  const remove=()=>{
   if(removed){if(removalFailure)throw removalFailure;return;}
   removed=true;terminal=true;listener=undefined;clearTimeout(timer);timer=undefined;
   try{detach?.();}catch{removalFailure=unavailable();throw removalFailure;}
  };
  // Already-lost material still notifies the new subscriber exactly once.
  if(terminal){callback();return remove;}
  try{if(valid()){detach=sourceSubscribe(invalidate);if(typeof detach!=='function')throw unavailable();if(valid())arm();}return remove;}
  catch{remove();throw unavailable();}
 }});
 return Object.freeze({pin,tls});
}
/** The listener's serving context (p3UnixIngress). start() is the generation's first leaf and refuses an invalid one;
 *  context() hands new handshakes a renewed leaf (option A hot swap, no listener restart). Live connections keep theirs;
 *  any refusal keeps serving the current leaf. */
export function createP3ServingContext(material:P3TlsMaterial,hostname:string,options:Readonly<{minVersion:'TLSv1.3'}>){
 const minVersion=options.minVersion;if(minVersion!=='TLSv1.3')throw unavailable();
 const current=typeof material.current==='function'?material.current.bind(material):undefined;
 let served:string|undefined,context:tls.SecureContext|undefined;
 const build=(pair:Readonly<{certificate:string;privateKey:string}>)=>{
  if(typeof pair?.certificate!=='string'||typeof pair.privateKey!=='string'||pair.certificate.length>65536||pair.privateKey.length>16384)throw unavailable();
  const leaf=new X509Certificate(pair.certificate),key=createPrivateKey(pair.privateKey);
  if(leaf.ca||leaf.checkHost(hostname,{wildcards:false,subject:'never'})!==hostname||!leaf.checkPrivateKey(key)||Date.now()<Date.parse(leaf.validFrom)||Date.now()>=Date.parse(leaf.validTo))throw unavailable();
  context=tls.createSecureContext({cert:pair.certificate,key:pair.privateKey,minVersion});served=pair.certificate;return context;
 };
 return Object.freeze({
  start:()=>build(current?current():{certificate:material.certificate,privateKey:material.privateKey}),
  context:():tls.SecureContext=>{
   if(!context)throw unavailable();
   if(current)try{const next=current();if(next.certificate!==served)build(next);}catch{/* keep the current leaf */}
   return context;
  },
 });
}
