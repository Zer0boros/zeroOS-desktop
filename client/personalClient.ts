import {PROMPT_FILTER_BLOCKED,PROMPT_FILTER_COPY} from '../shared/contracts/promptFilterFeedback.js';
import {parsePersonalToolRoute} from '../shared/contracts/personalToolRoute';
import {PERSONAL_SESSION_POLICY,personalResume,type PersonalResume} from '../shared/contracts/personalSession';
import {PERSONAL_MODEL_SELECTION_COPY,isPersonalModelSelectionCode,PERSONAL_REPLY_LIMITS,PERSONAL_HISTORY_WRITE_FULL} from '../shared/contracts/personalReply';
import {browserProofMessage,IDENTITY_PROOF_WINDOW_MS} from '../shared/contracts/identityProof';
import {canonicalHttpsOrigin} from '../shared/contracts/privateConnection';
export const base64url=(bytes:ArrayBuffer|Uint8Array)=>btoa(String.fromCharCode(...new Uint8Array(bytes instanceof Uint8Array?bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer:bytes))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
export const decode=(value:string)=>Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
const utf8=(v:string)=>new TextEncoder().encode(v);
/** Unsigned ceremony refusals (401/403): stage copy, no cause invented, no automatic retry. Signed refusals keep the sign-in-again copy. */
const LOGIN_REFUSALS:Readonly<Record<string,string>>={
 '/login/begin':'zeroOS could not start passkey sign-in. Ask your admin to check access for this device.',
 '/login/finish':'Your browser sent a passkey response, but zeroOS did not accept sign-in. Ask your admin to check access for this device.',
};
const ENROLLMENT_REFUSED='Enrollment was not accepted. Ask the admin for a fresh device link before trying again.';
/** RB3 I-3: a signed 403 means "not allowed": this text, the session stays. */
export const FORBIDDEN_COPY="You don't have access to this.";
/** RB3 clean A9 (Ruling 13): the one refusal that ends a phone session. Helper1's servers send `code` top-level; a nested
 *  `error.code` of the same name is read too. Anything else is not a sign-out. */
export const IDENTITY_ENDED_CODE='ZEROOS-IDENTITY-001';
export function isIdentityEnded(body:unknown):boolean{
 if(!body||typeof body!=='object'||Array.isArray(body))return false;
 const b=body as {code?:unknown;error?:unknown};const nested=b.error&&typeof b.error==='object'?(b.error as {code?:unknown}).code:undefined;
 return b.code===IDENTITY_ENDED_CODE||nested===IDENTITY_ENDED_CODE;
}
/** RB3 delta5 (X L-2): a signed request that failed for any other reason (5xx, an unknown 4xx, no connection) says only this; an
 *  unreadable answer keeps 'The response could not be confirmed.'; FORBIDDEN_COPY is for a 403 alone. Replies and saved history keep their own "Refresh saved history" text. */
export const GENERIC_FAILURE_COPY='Something went wrong. Try again.';
export type PersonalFailureKind='access'|'forbidden'|'transport'|'malformed'|'session-changed'|'operation'|'uncertain'|'cancelled';
export class PersonalRequestError extends Error {constructor(readonly kind:PersonalFailureKind,message:string){super(message);this.name='PersonalRequestError';}}
/** Connection09: the server's optional enrolment exclusion list (identity.ts D04b-6, at most 16 live credentials per account).
 * Absent or empty means no exclusion and the key stays omitted; each entry is exactly {type:'public-key',id:<base64url>}. */
export function excludeCredentialOptions(start:{excludeCredentials?:unknown}):{excludeCredentials?:{type:'public-key';id:Uint8Array<ArrayBuffer>}[]}{
 const list=start.excludeCredentials;if(list===undefined)return {};
 const bad=()=>new PersonalRequestError('malformed','Enrollment options were malformed. No passkey was used.');
 if(!Array.isArray(list)||list.length>16)throw bad();if(!list.length)return {};
 return {excludeCredentials:(list as unknown[]).map(value=>{
  const entry=value as {type?:unknown;id?:unknown}|null;
  if(!entry||typeof entry!=='object'||Object.keys(entry).sort().join()!=='id,type'||entry.type!=='public-key'||typeof entry.id!=='string'||!/^[A-Za-z0-9_-]{1,1366}$/.test(entry.id)||entry.id.length%4===1)throw bad();
  // Canonical unpadded base64url only (X review C09 L2/I7): decode never throws a raw DOMException and the id round-trips.
  let id:Uint8Array<ArrayBuffer>;try{id=decode(entry.id);}catch{throw bad();}
  if(base64url(id)!==entry.id)throw bad();
  return {type:'public-key' as const,id};
 })};
}
export class PersonalReplyError extends PersonalRequestError {constructor(readonly code:string,message:string,kind:PersonalFailureKind='operation'){super(kind,message);this.name='PersonalReplyError';}}
/** Memory-only session projection; the opaque token exists only in an HttpOnly cookie. */
export class PersonalClient {
 private sessionId='';private generation=0;private key:CryptoKeyPair|undefined;private pending=new Set<AbortController>();
 /** `origin` is the page's own origin, accepted by main only after the server confirmed it; the server still enforces Host/Origin/proof. */
 constructor(private fetcher:typeof fetch=(input,init)=>globalThis.fetch(input,init),readonly origin:string){}
 get signedIn(){return !!this.sessionId;}
 get sessionHandle(){return this.sessionId;}
 matchesSession(id:unknown){return !!this.sessionId&&id===this.sessionId;}
 clear(){this.generation++;this.sessionId='';for(const owned of this.pending)owned.abort();this.pending.clear();}
 acceptSession(id:string){if(!/^s_[A-Za-z0-9_-]{12}$/.test(id))throw Error('Invalid session');this.clear();this.sessionId=id;}
 async useBrowserKey(key:CryptoKeyPair){if(key.privateKey.extractable||key.privateKey.algorithm.name!=='ECDSA')throw Error('Private browser key must be non-exportable');this.clear();this.key=key;}
 async publicKey(){if(!this.key)throw Error('Browser key unavailable');return base64url(await crypto.subtle.exportKey('raw',this.key.publicKey));}
 async call(target:string,body:unknown){return this.request('POST',target,body,false);}
 async read(target:string){return this.request('GET',target,undefined,true);}
 async write(target:string,body:unknown,method='POST',signal?:AbortSignal){return this.request(method,target,body,true,signal);}
 private async request(method:string,target:string,body:unknown,signed:boolean,signal?:AbortSignal){
  const cancelled=()=>new PersonalRequestError('cancelled','Stopped waiting. Refresh this conversation to check whether an image was saved.');
  if(signal?.aborted)throw cancelled();
  const reply=signed&&(method==='POST'&&['/chat','/chat/cancel'].includes(target)||method==='GET'&&/^\/chat\/requests\?requestId=[a-zA-Z0-9_-]{1,200}$/.test(target));
  const chatWrite=signed&&method==='POST'&&(['/conversations/save','/conversations/archive','/conversations/delete','/conversations/restore'].includes(target)||parsePersonalToolRoute(method,target)?.path.startsWith('/imagine/conversations/'));
  const toolRoute=signed?parsePersonalToolRoute(method,target):null;
  const allowed=signed?(reply||toolRoute!==null||method==='GET'&&/^\/users\?cursor=[A-Za-z0-9_-]{1,120}$/.test(target)||method==='GET'&&['/users','/users/devices','/status/telemetry','/settings/ordinary','/context','/context?activity=user','/projects','/conversations?access=user','/conversations?access=user&view=active','/conversations?access=user&view=archived','/conversations?access=user&view=deleted'].includes(target)||method==='POST'&&['/settings/ordinary','/users/actions','/logout','/projects/create','/conversations/create','/conversations/save','/conversations/archive','/conversations/delete','/conversations/restore'].includes(target)||method==='PATCH'&&/^\/projects\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(target)):(method==='POST'&&['/enroll/begin','/enroll/finish','/login/begin','/login/finish'].includes(target));
  if(!allowed||!canonicalHttpsOrigin(this.origin)||signed&&(!this.sessionId||!this.key))throw Error('Personal request unavailable');
  const epoch=this.generation,raw=body===undefined?'':JSON.stringify(body),contentType=method==='GET'?'':'application/json',headers:Record<string,string>={};
  if(contentType){headers['Content-Type']=contentType;headers['X-Zeroos-Personal']='1';}
  if(signed){
   const digest=await crypto.subtle.digest('SHA-256',utf8(raw)),proof={sessionId:this.sessionId,at:Date.now(),nonce:base64url(crypto.getRandomValues(new Uint8Array(16))),body:Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')};
   const signature=base64url(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},this.key!.privateKey,utf8(browserProofMessage(proof,{method,url:this.origin+target,contentType,filename:''}))));
   headers['X-Zeroos-Proof']=base64url(utf8(JSON.stringify({...proof,signature})));
  }
  if(epoch!==this.generation)throw new PersonalRequestError('session-changed','Session changed');
  const stageMessage=target==='/login/begin'?"Sign-in is not available for this device. Ask the admin to check this device's access.":target==='/login/finish'?"Passkey sign-in was not accepted. Try Use passkey again; if it is still refused, ask the admin to check this device's access.":target==='/enroll/finish'?"Enrollment was not confirmed. Ask the admin to check this device's access before trying again.":'Request refused. Refresh status or sign in again before retrying.';
  const owned=new AbortController();this.pending.add(owned);
  const cancel=()=>owned.abort();
  signal?.addEventListener('abort',cancel,{once:true});
  if(signal?.aborted)owned.abort();
  const timeout=setTimeout(()=>owned.abort(),(reply&&target==='/chat'||toolRoute?.path==='/imagine/generate')?PERSONAL_REPLY_LIMITS.clientMs:15000);
  const uncertain=(kind:PersonalFailureKind='uncertain')=>new PersonalReplyError('PERSONAL_UNCERTAIN',chatWrite?'The change was not confirmed. Refresh saved history before trying again.':'The reply was not confirmed. Refresh saved history before sending again.',kind);
  const unavailable=(kind:'transport'|'malformed')=>reply||chatWrite?uncertain(kind):new PersonalRequestError(kind,signed&&kind==='transport'?GENERIC_FAILURE_COPY:kind==='transport'?'Connection is not confirmed. Retry connection.':'The response could not be confirmed. Retry connection.');
  try {
   let response:Response;
   try {
    response=await this.fetcher(this.origin+target,{method,headers,body:method==='GET'?undefined:raw,credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:owned.signal});
   } catch {
    if(epoch!==this.generation)throw new PersonalRequestError('session-changed','Session changed');
    if(signal?.aborted)throw cancelled();
    throw unavailable('transport');
   }
   if(epoch!==this.generation)throw new PersonalRequestError('session-changed','Session changed');
   if(signal?.aborted)throw cancelled();
   // A received refusal is not a transport failure, even if its body is malformed.
   // RB3 I-3 / delta4 (2): a signed 403 is "not allowed" and keeps the session, on every route including GET /context.
   // RB3 clean A9 (Ruling 13): sign out ONLY on a signed 401 whose code is ZEROOS-IDENTITY-001 (Helper1's final name for a
   // session that is over or a bad proof; server/privateListener.ts sends it top-level). Any other 401 (another code, no code,
   // an unreadable body) keeps the session and shows the general failure; a 403 never signs out.
   // Carve-out (Helper2 FINAL, 01:43; X B-3 final): GET /enrollment/status is never sent from here (not in `allowed`); its 401
   // ZEROOS-ENROLL-401 / -401-CLOCK is handled in personal/ui/approvalWait.ts: re-signed with a fresh proof and retried once, then
   // the clock line (-CLOCK, or a Date > 300 s off) or the neutral wait. It never signs out and never ends the wait.
   if(signed&&response.status===403)throw new PersonalRequestError('forbidden',FORBIDDEN_COPY);
   if(signed&&response.status===401){
    let refusal:unknown=null;try{refusal=await response.json();}catch{/* an unreadable 401 is not a sign-out */}
    if(epoch!==this.generation)throw new PersonalRequestError('session-changed','Session changed');
    if(isIdentityEnded(refusal)){this.clear();throw new PersonalRequestError('access','Access was not accepted. Sign in again.');}
    throw reply||chatWrite?uncertain():new PersonalRequestError('uncertain',GENERIC_FAILURE_COPY);
   }
   if(response.status===401||response.status===403)throw new PersonalRequestError('access',LOGIN_REFUSALS[target]??ENROLLMENT_REFUSED);
   let result;
   // RB3 delta5 (X L-2): a refused signed answer (5xx, unknown 4xx) with an unreadable body is still a server error, not "no access" and not a bad answer.
   const unreadable=()=>signed&&!response.ok&&!reply&&!chatWrite?new PersonalRequestError('malformed',GENERIC_FAILURE_COPY):unavailable('malformed');
   try{result=await response.json();}catch{if(epoch!==this.generation)throw new PersonalRequestError('session-changed','Session changed');throw unreadable();}
   if(epoch!==this.generation)throw new PersonalRequestError('session-changed','Session changed');
   if(signal?.aborted)throw cancelled();
   const envelope=result as {ok?:unknown};
   if(!result||typeof result!=='object'||Array.isArray(result)||typeof envelope.ok!=='boolean'||envelope.ok===true&&target!=='/logout'&&!Object.hasOwn(result,'data'))throw unreadable();
   if(!response.ok||!result?.ok){
    if(response.status===422&&result?.error?.code===PROMPT_FILTER_BLOCKED){
     if(reply)throw new PersonalReplyError(PROMPT_FILTER_BLOCKED,PROMPT_FILTER_COPY);
     if(toolRoute?.path==='/imagine/generate')throw new PersonalRequestError('operation',PROMPT_FILTER_COPY);
    }
    if(toolRoute?.path==='/imagine/generate'){
     const code=result?.error?.code;
     if(response.status===503&&code==='PERSONAL_IMAGINE_UNAVAILABLE')throw new PersonalRequestError('operation','Image generation is unavailable. Ask your Admin to check zeroOS and the image model on the Mac.');
     if(response.status===409&&code==='PERSONAL_IMAGINE_CAPACITY')throw new PersonalRequestError('operation','The Mac cannot safely load the image model right now. Try again later, or ask your Admin to check available resources.');
     if(response.status===409&&code==='PERSONAL_IMAGINE_FULL')throw new PersonalRequestError('operation','Your image gallery is full.');
     if(response.status===409&&code==='PERSONAL_IMAGINE_BUSY')throw new PersonalRequestError('operation','Another image is being created. Try again when it finishes.');
     if(response.status===409&&code==='PERSONAL_IMAGINE_SAVED')throw new PersonalRequestError('operation','The image is saved, but its conversation is not confirmed yet. Use Retry image request to finish saving it without creating another image.');
     if(response.status===409&&code==='PERSONAL_IMAGINE_CHANGED')throw new PersonalRequestError('operation','Refresh this conversation before creating another image.');
    }
    if(response.status===409){
     const code=result?.error?.code;
     if(toolRoute?.path==='/library/upload'&&code==='PERSONAL_LIBRARY_FULL')throw new PersonalRequestError('operation','Your Library is full. It holds up to 32 files or 8 MiB in total.');
     if(toolRoute?.tool==='biovault'&&method==='POST'&&code==='PERSONAL_BIOVAULT_FULL')throw new PersonalRequestError('operation','BioVault has reached its storage limit for measurements.');
     if(toolRoute?.tool==='biovault'&&method==='POST'&&code==='PERSONAL_BIOVAULT_CHANGED')throw new PersonalRequestError('operation','Your measurements changed. Refresh BioVault before saving again.');
     if(toolRoute?.tool==='memory'&&method==='POST'&&code==='PERSONAL_MEMORY_FULL')throw new PersonalRequestError('operation','Your Memory is full. It holds up to 256 notes or 1 MiB in total.');
     if(toolRoute?.tool==='memory'&&method==='POST'&&code==='PERSONAL_MEMORY_CHANGED')throw new PersonalRequestError('operation','Your notes changed. Refresh Memory to see the saved version before editing again.');
    }
    if((reply||chatWrite)&&response.status!==401&&response.status!==403){
     const code=result?.error?.code;
     if(target==='/chat'&&response.status===503&&isPersonalModelSelectionCode(code))throw new PersonalReplyError(code,PERSONAL_MODEL_SELECTION_COPY[code]);
     const known:Record<string,{status:number;message:string}>={PERSONAL_HISTORY_FULL:{status:409,message:PERSONAL_HISTORY_WRITE_FULL},PERSONAL_INACTIVE:{status:409,message:'Restore this chat before editing or replying.'},PERSONAL_CLOCK_REQUIRED:{status:409,message:'Ask the admin to confirm the Mac date and time before restoring this chat.'},PERSONAL_RECOVERY_EXPIRED:{status:409,message:'Recovery deadline passed; pending permanent deletion.'},PERSONAL_REVISION_CHANGED:{status:409,message:'Saved history changed. Refresh saved history before sending again.'},PERSONAL_BUSY:{status:409,message:'Another response is in progress. Wait or stop it before sending again.'},PERSONAL_CAPACITY:{status:429,message:'This account has reached its short-term request limit. Try again shortly.'},PERSONAL_NOT_READY:{status:503,message:'The local model is not ready. Start it on the Mac before sending.'},PERSONAL_REQUEST_CHANGED:{status:409,message:'The conversation changed. Refresh saved history before sending again.'}};
     if(typeof code==='string'&&Object.hasOwn(known,code)&&known[code].status===response.status)throw new PersonalReplyError(code,known[code].message);
     throw uncertain();
    }
    throw new PersonalRequestError(signed?'uncertain':'operation',signed?GENERIC_FAILURE_COPY:stageMessage);
   }
   return result.data;
  }finally{clearTimeout(timeout);signal?.removeEventListener('abort',cancel);this.pending.delete(owned);}

 }
}
/** Existing origin-scoped key store; resume is a bounded nonsecret locator, never a credential. */
/** RB3 delta5 (X L-3): "this phone is waiting for approval", kept across a reload so Use passkey stays hidden. Not a credential:
 *  the credential id this browser already keeps, the comparison code shown on screen and, when /enroll/finish sent a
 *  readable one, its review time (display text only; nothing decides on it, X C-6). */
export type PendingApproval={credentialId:string;code:string;reviewBy?:number};
export function pendingApprovalOf(value:unknown):PendingApproval|null{
 const v=value as Partial<PendingApproval>|null;
 if(!v||typeof v!=='object'||Array.isArray(v))return null;
 const keys=Object.keys(v).sort().join();if(keys!=='code,credentialId'&&keys!=='code,credentialId,reviewBy')return null;
 if(typeof v.credentialId!=='string'||!/^[A-Za-z0-9_-]{1,2048}$/.test(v.credentialId)||typeof v.code!=='string'||v.code.length<1||v.code.length>64)return null;
 if(keys==='code,credentialId')return {credentialId:v.credentialId,code:v.code};
 if(typeof v.reviewBy!=='number'||!Number.isFinite(v.reviewBy)||v.reviewBy<0)return null;
 return {credentialId:v.credentialId,code:v.code,reviewBy:v.reviewBy};
}
export async function browserIdentity(origin:string):Promise<{key:CryptoKeyPair;credentialId?:string;saveCredential(id:string):Promise<void>;readResume():Promise<PersonalResume|null>;rememberSession(sessionId:string,expiresAt:number,expectedId:string|null):Promise<boolean>;forgetSession(sessionId:string):Promise<void>;savePendingApproval?(p:PendingApproval):Promise<void>;readPendingApproval?():Promise<PendingApproval|null>;clearPendingApproval?():Promise<void>}>{
 const storageFailure=()=>{
  const error=Error('This browser cannot save the secure key zeroOS needs to sign in. Open this address in a regular browser tab that allows website storage, then reload or reopen your invitation link. Lockdown Mode can block website storage. If your device requires it, ask your admin.');
  error.name='PersonalBrowserStorageError';return error;
 };
 const cryptoFailure=()=>Error('This browser cannot use secure cryptography for sign-in. Open the trusted HTTPS Personal address in a browser that supports secure keys.');
 if(globalThis.isSecureContext===false)throw cryptoFailure();
 const db=await new Promise<IDBDatabase>((resolve,reject)=>{
  const r=globalThis.indexedDB.open('zeroos-personal-browser-v1',1);
  r.onupgradeneeded=()=>r.result.createObjectStore('keys');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
 }).catch(()=>{throw storageFailure();});
 const get=(name:string)=>new Promise<unknown>((resolve,reject)=>{const r=db.transaction('keys').objectStore('keys').get(name);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);}).catch(()=>{throw storageFailure();});
 const put=(name:string,value:unknown)=>new Promise<void>((resolve,reject)=>{const tx=db.transaction('keys','readwrite');tx.objectStore('keys').put(value,name);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);}).catch(()=>{throw storageFailure();});
 const subtle=globalThis.crypto?.subtle;
 if(!subtle)throw cryptoFailure();
 // REVIEW2 L6: two tabs opening an invitation at once must end on one stored key. add() never overwrites, so the
 // loser of a race re-reads the winner's key; Web Locks, where present, also keeps the second tab from generating one.
 const addOnce=(name:string,value:unknown)=>new Promise<boolean>((resolve,reject)=>{const tx=db.transaction('keys','readwrite'),r=tx.objectStore('keys').add(value,name);let added=false;r.onsuccess=()=>{added=true;};r.onerror=(event?:Event)=>{if(r.error?.name==='ConstraintError'){event?.preventDefault();event?.stopPropagation();}};tx.oncomplete=()=>resolve(added);tx.onerror=()=>reject(tx.error);tx.onabort=()=>r.error?.name==='ConstraintError'?resolve(false):reject(tx.error);}).catch(()=>{throw storageFailure();});
 const storedKey=async()=>{
  const existing=await get('signing') as CryptoKeyPair|undefined;
  if(existing)return existing;
  const fresh=await subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']).catch(()=>{throw cryptoFailure();});
  if(await addOnce('signing',fresh))return fresh;
  const winner=await get('signing') as CryptoKeyPair|undefined;
  if(!winner)throw storageFailure();
  return winner;
 };
 const locks=(globalThis.navigator as {locks?:LockManager}|undefined)?.locks;
 const key=typeof locks?.request==='function'?await locks.request('zeroos-personal-browser-key',{mode:'exclusive'},storedKey) as CryptoKeyPair:await storedKey();
 if(!key.privateKey||key.privateKey.extractable||key.privateKey.algorithm?.name!=='ECDSA')throw storageFailure();
 const publicKey=base64url(await subtle.exportKey('raw',key.publicKey).catch(()=>{throw storageFailure();}));
 return {key,credentialId:await get('credentialId') as string|undefined,
  saveCredential:async id=>{if(!/^[A-Za-z0-9_-]{1,2048}$/.test(id))throw Error('Invalid credential');await put('credentialId',id);},
  readResume:async()=>personalResume(await get('resume'),publicKey,origin),
  savePendingApproval:async p=>{const value=pendingApprovalOf(p);if(!value)throw Error('Invalid pending approval');await put('pendingApproval',value);},
  readPendingApproval:async()=>pendingApprovalOf(await get('pendingApproval')),
  clearPendingApproval:()=>new Promise<void>((resolve,reject)=>{const tx=db.transaction('keys','readwrite');tx.objectStore('keys').delete('pendingApproval');tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);}),
  rememberSession:(sessionId,expiresAt,expectedId)=>{
   const now=Date.now(), localLimit=now+PERSONAL_SESSION_POLICY.absoluteMs;
   // Issuance is timed by the Mac. Only shorten its deadline within the existing signed-proof clock window.
   const bounded=Number.isSafeInteger(expiresAt)&&expiresAt<=localLimit+IDENTITY_PROOF_WINDOW_MS?Math.min(expiresAt,localLimit):NaN;
   const value=personalResume({version:1,origin,sessionId,expiresAt:bounded,browserKey:publicKey},publicKey,origin,now);
   if(!value)throw Error('This sign-in could not be remembered. Use your passkey when you reopen Personal.');
   // Compare and publish in one transaction. Another tab may have signed in while the signed context was in flight.
   return new Promise<boolean>((resolve,reject)=>{
    const tx=db.transaction('keys','readwrite'),store=tx.objectStore('keys'),request=store.get('resume');
    let published=false;
    request.onsuccess=()=>{
     const current=personalResume(request.result,publicKey,origin);
     if((current?.sessionId??null)!==expectedId)return;
     store.put(value,'resume');published=true;
    };
    tx.oncomplete=()=>resolve(published);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
   });
  },
  // A stale tab must not delete another tab's newer sign-in descriptor.
  forgetSession:sessionId=>new Promise<void>((resolve,reject)=>{const tx=db.transaction('keys','readwrite'),store=tx.objectStore('keys'),request=store.get('resume');request.onsuccess=()=>{const value:unknown=request.result;if(value&&typeof value==='object'&&'sessionId' in value&&value.sessionId===sessionId)store.delete('resume');};tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);}),
 };

}
