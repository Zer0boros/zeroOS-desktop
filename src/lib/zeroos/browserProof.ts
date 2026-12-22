import {forgetCodingDraft} from './forgetCodingDraft';
import {nativeSigningQueue} from './nativeSigningQueue';
import {digestBlob} from './blobDigest';
import {pairingCodeMessage,pairingCodeFromHash} from '../../../shared/contracts/identityPair';
import {browserProofMessage,browserRegistrationMessage,IDENTITY_PROOF_HEADER,REMEMBERED_KEY_UNKNOWN_CODE,REMEMBERED_PAIRING_ENDED_CODE,REMEMBERED_PAIRINGS_FULL_CODE,REMEMBERED_PAIRING_NOT_SAVED_CODE,type BrowserProof} from '../../../shared/contracts/identityProof';
import {IDENTITY_ENDPOINTS} from '../../../shared/contracts/identity';
const API='http://127.0.0.1:8787';
const DATABASE='zeroos-browser-proof-v1';
const STORE='key';
type BrowserKey={privateKey:CryptoKey;publicKey:string;sessionId?:string};
const base64=(bytes:ArrayBuffer)=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const utf8=(s:string)=>new TextEncoder().encode(s);
const hex=(bytes:ArrayBuffer)=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
async function database(create:boolean):Promise<IDBDatabase|null>{
  if(!create&&(!(await indexedDB.databases()).some(row=>row.name===DATABASE)))return null;
  return new Promise((resolve,reject)=>{const request=indexedDB.open(DATABASE,1);request.onupgradeneeded=()=>request.result.createObjectStore(STORE);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(Error('Browser signing-key storage is unavailable. Use Open zeroOS.'));request.onblocked=()=>reject(Error('Browser signing-key storage is busy. Use Open zeroOS again.'));});
}
async function readKey():Promise<BrowserKey|null>{
  const db=await database(false);if(!db)return null;
  try{return await new Promise((resolve,reject)=>{const req=db.transaction(STORE).objectStore(STORE).get('current');req.onerror=()=>reject(Error('Browser signing key cannot be read.'));req.onsuccess=()=>{const row=req.result as BrowserKey|undefined;
    resolve(row?.privateKey instanceof CryptoKey&&!row.privateKey.extractable&&row.privateKey.type==='private'&&row.privateKey.algorithm.name==='ECDSA'&&(row.privateKey.algorithm as EcKeyAlgorithm).namedCurve==='P-256'&&row.privateKey.usages.length===1&&row.privateKey.usages[0]==='sign'&&(row.sessionId===undefined||/^s_[A-Za-z0-9_-]{12}$/.test(row.sessionId))&&/^[A-Za-z0-9_-]{87}$/.test(row.publicKey)?row:null);};});}finally{db.close();}
}
async function storeKey(record:BrowserKey){const db=await database(true);if(!db)throw Error('Browser signing-key storage is unavailable.');try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).put(record,'current');tx.oncomplete=()=>resolve();tx.onerror=()=>reject(Error('Browser signing key could not be saved. Use Open zeroOS again.'));tx.onabort=()=>reject(Error('Browser signing key was not saved.'));});}finally{db.close();}}
type KeyHandle={publicKey:string;sessionId?:string;native:boolean;sign(message:string):Promise<string>};
type NativeKeyBridge={postMessage(body:unknown):Promise<unknown>};
const PUBLIC_KEY=/^[A-Za-z0-9_-]{87}$/,SESSION_ID=/^s_[A-Za-z0-9_-]{12}$/,SIGNATURE=/^[A-Za-z0-9_-]{86}$/;
/** ZER0 native host only: key held in a keychain item bound to the app's signing requirement; never exposed to JS. */
function nativeKeyBridge():NativeKeyBridge|null{
 const g=globalThis as {location?:{origin?:string};webkit?:{messageHandlers?:{zer0PairingKey?:NativeKeyBridge}}};const bridge=g.webkit?.messageHandlers?.zer0PairingKey;
 return g.location?.origin===CONTENT_ORIGIN&&typeof bridge?.postMessage==='function'?bridge:null;
}
function nativeHandle(bridge:NativeKeyBridge,publicKey:string,sessionId?:string):KeyHandle{
 return {publicKey,sessionId,native:true,sign:async message=>{const reply=await bridge.postMessage({action:'sign',message}) as {signature?:unknown}|null;if(typeof reply?.signature!=='string'||!SIGNATURE.test(reply.signature))throw Error('Native pairing signature is invalid.');return reply.signature;}};
}
function webHandle(key:BrowserKey):KeyHandle{return {publicKey:key.publicKey,sessionId:key.sessionId,native:false,sign:async message=>base64(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key.privateKey,utf8(message)))};}
async function readHandle(bridge=nativeKeyBridge()):Promise<KeyHandle|null>{
 if(bridge){const state=await bridge.postMessage({action:'state'}) as {publicKey?:unknown;sessionId?:unknown}|null;if(state===null||state===undefined)return null;
  if(typeof state.publicKey!=='string'||!PUBLIC_KEY.test(state.publicKey)||(state.sessionId!==undefined&&(typeof state.sessionId!=='string'||!SESSION_ID.test(state.sessionId))))throw Error('Native pairing state is invalid.');
  return nativeHandle(bridge,state.publicKey,state.sessionId as string|undefined);}
 const key=await readKey();return key?webHandle(key):null;
}
export async function signBrowserRequest(request:Request,bodyBlob?:Blob):Promise<Request>{
  if(new URL(request.url).origin!==API||['/health','/session'].includes(new URL(request.url).pathname))return request;
  const bridge=nativeKeyBridge();
  return bridge ? nativeSigningQueue.run(request.signal,()=>signPreparedRequest(request,bodyBlob,bridge)) : signPreparedRequest(request,bodyBlob,null);
}
async function signPreparedRequest(request:Request,bodyBlob:Blob|undefined,bridge:NativeKeyBridge|null):Promise<Request>{
  const key=await readHandle(bridge).catch(error=>{if(bridge)throw error;return null;});
  request.signal.throwIfAborted();
  if(!key?.sessionId)return request; // Truly absent/unbound stays compatible with Identity OFF.
  const body=bodyBlob ? await digestBlob(bodyBlob,request.signal) : hex(await crypto.subtle.digest('SHA-256',await request.clone().arrayBuffer()));
  request.signal.throwIfAborted();
  const proof:Omit<BrowserProof,'signature'>={sessionId:key.sessionId,at:Date.now(),nonce:base64(crypto.getRandomValues(new Uint8Array(16)).buffer),body};
  const signature=await key.sign(browserProofMessage(proof,{method:request.method,url:request.url,contentType:request.headers.get('content-type')??'',filename:request.headers.get('x-filename')??''}));
  request.signal.throwIfAborted();
  const headers=new Headers(request.headers);headers.set(IDENTITY_PROOF_HEADER,base64(utf8(JSON.stringify({...proof,signature})).buffer));
  return new Request(request,{headers,redirect:'error'}); // Never forward proof through a redirect.
}
export function installBrowserProofFetch(target:{fetch:typeof fetch}){
 const original=target.fetch;
 target.fetch=async(input,init)=>{
  const request=new Request(input,init);
  if(new URL(request.url).origin!==API)return original.call(target,input,init);
  // A mounted client may keep polling through transport loss, but a 401 can
  // represent explicit revocation. It must never start another entry ceremony.
  return original.call(target,await signBrowserRequest(request,init?.body instanceof Blob ? init.body : undefined));
 };
}
declare global {interface Window {takeZeroOSEntry?:()=>{entry:string;start:boolean;mode?:'legacy'}|null;}}
const CONTENT_ORIGIN='http://127.0.0.1:8090';
let contentFlight:Promise<void>|null=null,contentBlocked=false;
let entryRefusalNotice:HTMLElement|undefined;
const PAIRING_WINDOW_MESSAGE='Pairing is open only while the Admin session is unlocked in zeroOS. Unlock it in zeroOS, then Reconnect right away. At least 20 seconds must remain. No new key was prepared.';
/** Why ZER0 content pairing stopped. Each reason has one short, plain instruction; native or
 * server error text is never shown on the page. */
export type PairingRefusalReason='pairing-window'|'old-key'|'key-unknown'|'pairing-ended'|'pairings-full'|'not-saved'|'not-approved'|'expired'|'authentication'|'unavailable'|'unconfirmed';
/** One label across the refusal message, its button and the native dialog (MAE-217 copy ruling). */
export const SET_UP_NEW_PAIRING='Set up new pairing';
export const PAIRING_REFUSAL_COPY={
 'pairing-ended':'This ZER0 pairing has ended. Unlock zeroOS, choose Set up new pairing, then approve the new pairing in zeroOS.',
 'key-unknown':'zeroOS does not recognize this ZER0 pairing, for example after a fresh install. Unlock zeroOS, choose Set up new pairing, then approve the new pairing in zeroOS.',
 'pairings-full':'Saved pairings are full. In zeroOS, choose Disconnect all browsers on this computer, then unlock the Admin session. Press Retry in ZER0 and approve in zeroOS.',
 'not-saved':'zeroOS could not save this pairing, so ZER0 is not connected. Restart zeroOS and follow any recovery steps it shows. Then press Retry in ZER0 and approve in zeroOS.',
 'old-key':'ZER0 couldn’t confirm its saved pairing. It has not been cleared. Check that zeroOS is running and unlocked, then press Retry.',
 'not-approved':'Pairing was not approved. Review the request in zeroOS, unlock the admin session if needed, then press Retry and approve in zeroOS.',
 'expired':'The pairing request expired. Unlock the Admin session, press Retry, and approve the new request in zeroOS.',
 'authentication':'Pairing authentication was not accepted. Use the trusted local controller to check access, then press Retry.',
 'unavailable':'The pairing service is unavailable. Check that zeroOS is running, then press Retry. Your saved pairing has not been cleared.',
 'unconfirmed':"Pairing was accepted, but protected access could not be confirmed. Check zeroOS access and the date and time on this computer, then press Retry.",
 other:'ZER0 could not connect to zeroOS. Check that zeroOS is running, then press Retry. Previously delivered content cannot be recalled.',
} as const;
export class PairingRefusal extends Error {constructor(message:string,readonly reason?:PairingRefusalReason){super(message);}}
/** Page text for a ZER0 content refusal: the matching plain instruction, never the raw error. */
export function pairingRefusalText(error?:unknown):string{
 if(!(error instanceof PairingRefusal)||!error.reason)return PAIRING_REFUSAL_COPY.other;
 return error.reason==='pairing-window'?PAIRING_WINDOW_MESSAGE:PAIRING_REFUSAL_COPY[error.reason];
}
export function showEntryRefusal(content:boolean,error?:unknown){
 entryRefusalNotice?.remove();
 // A browser handoff is single-use. Only ZER0 can retry directly on reload.
 const panel=pairingPanel(undefined,content);
 panel.setAttribute('aria-label',content?'ZER0 connection':'zeroOS connection');
 if(content){
  // This notice appears before the ZER0 shell mounts. Keep its actions independent of the text width.
  panel.className='zer0-connection-refusal';
  Object.assign(panel.style,{
   gridTemplateColumns:'min(100%, 30rem)',justifyItems:'center',alignContent:'safe center',
   padding:'clamp(16px, 4vw, 32px)',overflow:'auto',overflowWrap:'anywhere',gap:'12px',
  });
 }
 const heading=panel.querySelector('h2')!;
 heading.textContent=content?'ZER0 could not connect':'zeroOS could not open this session';
 entryRefusalNotice=panel;
 let message='In the zeroOS app, check the status and choose Open zeroOS to try again.';
 if(content)message=pairingRefusalText(error);
 else if(error instanceof PairingRefusal){
  if(error.reason==='pairing-ended'){
   message='This saved pairing has ended. In zeroOS, choose Disconnect all browsers on this computer, then choose Open zeroOS.';
  }else if(error.reason==='pairings-full'){
   message='Saved pairings are full. In zeroOS, choose Disconnect all browsers on this computer, then choose Open zeroOS.';
  }
 }
 panel.querySelector('p')!.textContent=message;
 if(!content){document.body.append(panel);panel.focus();return;}
 const retry=document.createElement('button');
 retry.type='button';
 retry.textContent='Retry';
 retry.onclick=()=>location.reload();
 let initialFocus:HTMLElement=retry;
 if(location.origin===CONTENT_ORIGIN && error instanceof PairingRefusal &&
     (error.reason==='pairing-ended' || error.reason==='key-unknown')) {
  // MAE-217: only a CONFIRMED mismatch (a coded refusal) offers the direct action. It opens the existing native
  // dispatch and fresh approval flow. The page never clears the key. Ambiguous refusals offer Retry only.
  const menu=(globalThis as {webkit?:{messageHandlers?:{zer0Menu?:{postMessage(message:string):void}}}}).webkit?.messageHandlers?.zer0Menu;
  if(menu && typeof menu.postMessage==='function') {
   const setUp=document.createElement('button');
   setUp.type='button';
   setUp.textContent=SET_UP_NEW_PAIRING;
   setUp.onclick=()=>{
    if(typeof window!=='undefined')window.addEventListener('zer0:authorize-pairing',()=>{
     if(entryRefusalNotice!==panel||contentFlight)return;
     retry.disabled=true;
     setUp.disabled=true;
     void startContentEntry(true,true).then(()=>{
      contentBlocked=false;
      announceContentEntry();
     },failure=>showEntryRefusal(true,failure));
    },{once:true});
    menu.postMessage('set-up-new-pairing');
   };
   // Retry repeats a confirmed mismatch. Make setup the first choice but require
   // a deliberate action before dispatching it, even if Return is still held.
   panel.append(setUp);
   heading.tabIndex=-1;
   initialFocus=heading;
  }
 }
 panel.append(retry);
 document.body.append(panel);
 initialFocus.focus();
}
class EntryTransportFailure extends Error {}
function transportFailure(error:unknown):never{
 if(error instanceof TypeError||(error instanceof DOMException&&error.name==='TimeoutError'))throw new EntryTransportFailure('Pairing service is unavailable.');
 throw error;
}
async function entryRequest(path:string,body?:unknown,reason?:PairingRefusalReason,retryTransport=false){
 const response=await fetch(API+path,{method:body===undefined?'GET':'POST',credentials:'include',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000),...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})}).catch((error:unknown)=>{if(retryTransport)transportFailure(error);throw error;});
 if(retryTransport&&response.status>=500)throw new EntryTransportFailure('Pairing service is unavailable.');
 if(response.status===403&&path==='/identity/entry/complete'){
  const refusal=await response.json().catch(()=>null) as {code?:unknown}|null;
  if(refusal?.code===REMEMBERED_PAIRING_ENDED_CODE)throw new PairingRefusal(PAIRING_REFUSAL_COPY['pairing-ended'],'pairing-ended');
  if(refusal?.code===REMEMBERED_PAIRINGS_FULL_CODE)throw new PairingRefusal(PAIRING_REFUSAL_COPY['pairings-full'],'pairings-full');
  if(refusal?.code===REMEMBERED_PAIRING_NOT_SAVED_CODE)throw new PairingRefusal(PAIRING_REFUSAL_COPY['not-saved'],'not-saved');
 }
 if(!response.ok)throw new PairingRefusal('Pairing ended, conflicted or was refused. Use Open zeroOS or Reconnect to retry.',response.status===401?'authentication':response.status>=500?'unavailable':reason);return response;
}
function pairingPanel(code:string|undefined,dialog:boolean){
 const panel=document.createElement('section');
 panel.setAttribute('role',dialog?'dialog':'alert');
 if(dialog)panel.setAttribute('aria-modal','true');
 else panel.tabIndex=-1;
 panel.setAttribute('aria-label',code===undefined?'Connecting to zeroOS':'Verify this client');
 Object.assign(panel.style,{position:'fixed',inset:'0',zIndex:'2147483647',display:'grid',placeContent:'center',gap:'16px',padding:'32px',background:'#111318',color:'#f4f4f5',fontFamily:'system-ui',textAlign:'center'});
 const heading=document.createElement('h2');heading.textContent=code===undefined?'Connecting to zeroOS':'Pair ZER0 · content only';
 const text=document.createElement('p');text.textContent=code===undefined?'Checking this client with the trusted zeroOS controller…':'Compare this code with the trusted zeroOS controller. Approve there only if both match.';
 panel.append(heading,text);
 if(code!==undefined){
  const display=document.createElement('strong');display.textContent=code;display.style.fontSize='36px';display.style.letterSpacing='0.15em';
  panel.append(display);
 }
 return panel;
}
function pairingNotice(code:string|undefined,cancel:()=>void){
 const panel=pairingPanel(code,true);
 const button=document.createElement('button');button.textContent=code===undefined?'Cancel connection':'Cancel pairing';button.onclick=cancel;
 panel.append(button);document.body.append(panel);button.focus();return panel;
}
async function registerPrepared(reservation:string,content:boolean){
 const bridge=nativeKeyBridge();let key:KeyHandle,web:BrowserKey|undefined;
 // Keep the key, clear the old session binding: a denied new entry never falls back.
 if(bridge){const prepared=await bridge.postMessage({action:'prepare'}).catch((error:unknown)=>{throw new PairingRefusal(error instanceof Error&&error.message?error.message:'Native pairing key is unavailable.');}) as {publicKey?:unknown}|null;if(typeof prepared?.publicKey!=='string'||!PUBLIC_KEY.test(prepared.publicKey))throw new PairingRefusal('Native pairing key is unavailable.');key=nativeHandle(bridge,prepared.publicKey);}
 else{let stored=await readKey();
  if(!stored){const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);stored={privateKey:pair.privateKey,publicKey:base64(await crypto.subtle.exportKey('raw',pair.publicKey))};}
  web={privateKey:stored.privateKey,publicKey:stored.publicKey};await storeKey(web);key=webHandle(web);}
 const signature=await key.sign(browserRegistrationMessage(reservation,key.publicKey));
 const body={reservation,publicKey:key.publicKey,signature};
 let notice:HTMLElement|undefined,cancellation:Promise<boolean>|undefined,waiting=false;
 const began=performance.now();
 const cancel=()=>{cancellation??=entryRequest('/identity/entry/cancel',body).then(()=>true,()=>false);};
 const checkCancellation=async()=>{
  if(cancellation&&(!content||await cancellation))throw new PairingRefusal('Pairing cancelled.');
 };
 try {for(;;){
  if(cancellation){await checkCancellation();throw new PairingRefusal('Could not confirm cancellation. Press Retry.');}
  const response=await entryRequest('/identity/entry/complete',body,content?'not-approved':undefined).catch(async error=>{
   if(cancellation)await checkCancellation();
   throw error;
  });
  const result=await response.json() as {sessionId?:string;status?:string;id?:string;expiresAt?:number};
  // A replacement may have committed before the cancellation request reached the Supervisor.
  if(cancellation)await checkCancellation();
  if(response.status===200&&result.sessionId&&/^s_[A-Za-z0-9_-]{12}$/.test(result.sessionId)){if(bridge)await bridge.postMessage({action:'bind',sessionId:result.sessionId});else await storeKey({...web!,sessionId:result.sessionId});return;}
  if(response.status!==202||result.status!=='pending'||!result.id||!/^[A-Za-z0-9_-]{43}$/.test(result.id)||!Number.isSafeInteger(result.expiresAt)||Date.now()>=result.expiresAt!)throw new PairingRefusal('Pairing is unavailable or expired.',content?(typeof result.expiresAt==='number'&&Date.now()>=result.expiresAt?'expired':'unavailable'):undefined);
  if(!notice){
   notice=pairingNotice(undefined,cancel);
   notice.setAttribute('aria-live','polite');
  }
  // Ordinary Mac authorization has no comparison dialog. Only explicit ZER0 reauthorization does.
  if(!waiting&&performance.now()-began>=1200){
   waiting=true;
   notice.setAttribute('aria-label','Waiting for approval');
   notice.querySelector('h2')!.textContent='Waiting for approval';
   notice.querySelector('p')!.textContent=content?'Approve the ZER0 connection on this Mac.':'Approve the zeroOS admin sign-in on this Mac.';
  }
  await new Promise(resolve=>setTimeout(resolve,400));
 }}finally{notice?.remove();}
}
/** Key creation follows verified controller entry; unknown keys never self-authorize. */
export async function initializeBrowserEntry():Promise<void>{
 const handoff=window.takeZeroOSEntry?.();if(!handoff)return;
 if(handoff.mode==='legacy'){
  const response=await fetch(API+'/session',{credentials:'include',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000),headers:{'X-ZeroOS-Launcher-Entry':handoff.entry}});
  if(response.status!==204)throw new PairingRefusal('Trusted local entry is unavailable.');
  return;
 }
 const prepared=await(await entryRequest('/identity/entry',{entry:handoff.entry})).json() as {reservation?:string;status?:string;state?:string;startup?:string};
 // Known unavailable Identity reaches the existing content-denying recovery shell.
 // This does not issue a session or permit the requested automatic Start.
 if(Object.keys(prepared).sort().join(',')==='state,status'&&prepared.status==='unavailable'&&['uninitialized','unreadable','closed'].includes(prepared.state??''))return;
 if(!prepared.reservation||!/^[A-Za-z0-9_-]{43}$/.test(prepared.reservation))throw new PairingRefusal('Trusted local entry is unavailable.');
 await registerPrepared(prepared.reservation,false);
 if(handoff.start&&prepared.startup!=='manual-services'){
  const response=await fetch(await signBrowserRequest(new Request(API+'/lifecycle/start',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(5000)})));
  if(response.ok)return;
  if(response.status===403){
   const denial=await response.json().catch(()=>null) as {code?:unknown;error?:{message?:unknown}}|null;
   // Entry worked. The shell reads the live access and OFF state to show the existing administrator waiting screen.
   if(denial?.code==='ZEROOS-IDENTITY-CONTENT'&&denial.error?.message==='Local Admin authority is required.')return;
  }
  throw Error('Trusted entry succeeded, but Start was refused. Check zeroOS status.');
 }
}
/** The bound helper signs the exact resume request. A refusal stops at the existing
 * pairing controls. A bound helper never prepares a new key as part of Reconnect. */
async function resumeContent(reservation:string,reauthorize=false):Promise<boolean>{
 if(!nativeKeyBridge())return false;
 // An unreadable native key is not evidence of an unpaired client.
 const key=await readHandle().catch(()=>{throw new PairingRefusal(PAIRING_REFUSAL_COPY.unconfirmed,'unconfirmed');});
 if(!key?.native||!key.sessionId)return false;
 const body=JSON.stringify({reservation,publicKey:key.publicKey,sessionId:key.sessionId,...(reauthorize?{reauthorize:true}:{})}),deadline=Date.now()+60000;
 let notice:HTMLElement|undefined,cancellation:Promise<boolean>|undefined;
 const cancel=async()=>{
  const payload=JSON.stringify({...JSON.parse(body),cancel:true});
  const request=await signBrowserRequest(new Request(API+'/identity/content/resume',{method:'POST',credentials:'include',cache:'no-store',headers:{'Content-Type':'application/json'},body:payload,signal:AbortSignal.timeout(5000)}));
  return request.headers.has(IDENTITY_PROOF_HEADER)&&(await fetch(request)).status===200;
 };
 try{
  for(;;){
   if(cancellation){
    const stopped=await cancellation;
    throw new PairingRefusal(stopped?PAIRING_REFUSAL_COPY['not-approved']:PAIRING_REFUSAL_COPY.unconfirmed,stopped?'not-approved':'unconfirmed');
   }
   const request=await signBrowserRequest(new Request(API+'/identity/content/resume',{method:'POST',credentials:'include',cache:'no-store',headers:{'Content-Type':'application/json'},body,signal:AbortSignal.timeout(5000)}));
   if(!request.headers.has(IDENTITY_PROOF_HEADER))throw new PairingRefusal(PAIRING_REFUSAL_COPY.unconfirmed,'unconfirmed');
   // A lost resume response says nothing about the saved key. The existing context poll retries reads.
   const response=await fetch(request).catch(transportFailure);if(response.status>=500)throw new EntryTransportFailure('Pairing service is unavailable.');
   const result=await response.json().catch(()=>({})) as {sessionId?:unknown;status?:unknown;expiresAt?:unknown;code?:unknown;id?:unknown};
   if(response.status===200&&result.sessionId===key.sessionId)return true;
   if(response.status===403||response.status===200){
    // Only a coded refusal is a confirmed mismatch. A codeless 403 stays ambiguous: keep the key, Retry only.
    const reason=result.code===REMEMBERED_PAIRING_ENDED_CODE?'pairing-ended':result.code===REMEMBERED_KEY_UNKNOWN_CODE?'key-unknown':'old-key';
    if(reason!=='old-key')forgetCodingDraft();
    throw new PairingRefusal(PAIRING_REFUSAL_COPY[reason],reason);
   }
   if(response.status!==202||result.status!=='pending'||typeof result.expiresAt!=='number'||Date.now()>=Math.min(result.expiresAt,deadline)){
    throw new PairingRefusal(PAIRING_REFUSAL_COPY.expired,'expired');
   }
   if(reauthorize&&!notice){
    if(typeof result.id!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(result.id))throw new PairingRefusal(PAIRING_REFUSAL_COPY.unconfirmed,'unconfirmed');
    const code=pairingCodeFromHash(new Uint8Array(await crypto.subtle.digest('SHA-256',utf8(pairingCodeMessage(key.publicKey,result.id)))));
    notice=pairingNotice(code,()=>{cancellation??=cancel().catch(()=>false);});
   }
   await new Promise(resolve=>setTimeout(resolve,400));
  }
 }finally{notice?.remove();}
}
function readContentContext() {
 return signBrowserRequest(new Request(API+'/identity/context?scope=content',{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(5000)})).then(request=>fetch(request).catch(transportFailure));
}

export async function initializeContentEntry():Promise<void>{
 return startContentEntry(false);
}
async function startContentEntry(resumeOnly:boolean,reauthorize=false):Promise<void>{
 if(location.origin!==CONTENT_ORIGIN)return;
 if(contentFlight)return contentFlight;
 contentFlight=(async()=>{
 try{await entryRequest('/session',undefined,undefined,true);}
 catch(error){if(!(error instanceof PairingRefusal)||error.reason!=='authentication')throw error;}
 const current=await readContentContext();
 if(current.status>=500)throw new EntryTransportFailure('Pairing service is unavailable.');
 if(current.ok){const projection=await current.json() as {data?:{status?:string;state?:string}};if(projection.data?.status==='ready'||(projection.data?.status==='unavailable'&&projection.data?.state==='disabled'))return;throw Error('Identity is unavailable.');}
 const prepared=await(await entryRequest('/identity/content/entry',{},undefined,true)).json() as {reservation?:string;pairable?:unknown;intent?:unknown;intentExpiresAt?:unknown;expiresAt?:unknown};
 if(!prepared.reservation||!/^[A-Za-z0-9_-]{43}$/.test(prepared.reservation))throw Error('Content pairing is unavailable.');
 if(reauthorize&&(prepared.pairable!==true||typeof prepared.intent!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(prepared.intent)||typeof prepared.intentExpiresAt!=='number'||!Number.isSafeInteger(prepared.intentExpiresAt)||prepared.intentExpiresAt<=Date.now()))throw new PairingRefusal(PAIRING_WINDOW_MESSAGE,'pairing-window');
 if(reauthorize)forgetCodingDraft();
 const resume=await resumeContent(prepared.reservation,reauthorize);
 if(!resume){
  if(resumeOnly)throw new Error('No remembered binding to resume.');
  // Snapshot is advisory, never approval. The controller still checks the bound nonce and expiry.
  // Re-check time AFTER resume awaits; reserve 20 seconds before irreversible key preparation.
  // This is a head start, not a guarantee against expiry or re-arming during authentication.
  if(prepared.pairable!==true||typeof prepared.intent!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(prepared.intent)||typeof prepared.intentExpiresAt!=='number'||!Number.isSafeInteger(prepared.intentExpiresAt)||typeof prepared.expiresAt!=='number'||!Number.isSafeInteger(prepared.expiresAt)||Math.min(prepared.intentExpiresAt,prepared.expiresAt)-Date.now()<20000)throw new PairingRefusal(PAIRING_WINDOW_MESSAGE,'pairing-window');
  forgetCodingDraft();
  await registerPrepared(prepared.reservation,true);
 }
 // Issuance alone does not prove that this client can use the session (for example after clock rollback).
 let verified=await readContentContext();
 if(resume&&verified.status===401) {
  // The remembered-key resume already succeeded. Confirm again after a brief
  // interruption without creating a key, requesting approval or granting access.
  await new Promise(resolve=>setTimeout(resolve,250));
  verified=await readContentContext();
 }
 if(verified.status>=500)throw new EntryTransportFailure('Pairing service is unavailable.');
 if(!verified.ok)throw new PairingRefusal('Fresh content entry could not confirm protected access. Automatic reconnect is paused.','unconfirmed');
 const projection=await verified.json() as {data?:{status?:string}};
 if(projection.data?.status!=='ready')throw new PairingRefusal('Fresh content entry is not ready. Automatic reconnect is paused.','unconfirmed');
 })().catch(error=>{
  if(error instanceof PairingRefusal)contentBlocked=true;
  throw error;
 }).finally(()=>{contentFlight=null;});return contentFlight;
}
function announceContentEntry(){
 entryRefusalNotice?.remove();
 entryRefusalNotice=undefined;
 window.dispatchEvent(new Event('zer0:content-entry-ready'));
}
let queuedReconnect:Promise<void>|null=null;
function queueContentEntry(resumeOnly=false){
 if(contentBlocked)return;
 if(contentFlight){
  // A click during an outage can race a stale request. Coalesce clicks on that
  // request. A successful check or explicit refusal consumes the pending click.
  const pending=contentFlight;
  if(queuedReconnect===pending)return;
  queuedReconnect=pending;
  const finish=(retry:boolean)=>{
   if(queuedReconnect!==pending)return;
   queuedReconnect=null;
   if(retry&&!contentFlight&&!contentBlocked)queueContentEntry(true);
  };
  void pending.then(()=>finish(false),error=>finish(error instanceof EntryTransportFailure));
  return;
 }
 void startContentEntry(resumeOnly).then(announceContentEntry,error=>{if(error instanceof PairingRefusal)showEntryRefusal(true,error);});
}
export function listenForContentEntry(){
 window.addEventListener('zer0:revalidate',()=>{contentBlocked=false;queueContentEntry();});
 // ZER0 native "Clear client pairing" calls this before it clears the key (206 fix 6).
 (window as {zer0EndPairing?:typeof endContentPairing}).zer0EndPairing=endContentPairing;
}
/** 206 fix 6: "Clear client pairing" frees this ZER0's place on zeroOS. It is the existing sign-out of this ZER0's
 * own session (review, then commit), which removes its saved pairing on the server. It never changes the native key.
 * 'ended' only when zeroOS confirmed; 'not-connected' when this ZER0 holds no live session; otherwise 'failed'. */
export async function endContentPairing():Promise<'ended'|'not-connected'|'failed'>{
 try{
  if(location.origin!==CONTENT_ORIGIN)return 'not-connected';
  forgetCodingDraft();
  const key=await readHandle();if(!key?.native||!key.sessionId)return 'not-connected';
  const operation={kind:'sign-out'};
  const post=async(path:string,body:unknown)=>fetch(await signBrowserRequest(new Request(API+path,{method:'POST',credentials:'include',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)})));
  const review=await post(IDENTITY_ENDPOINTS.review,{operation});
  if(review.status===401)return 'not-connected';
  const reviewed=await review.json() as {data?:{status?:unknown;effect?:{operationId?:unknown}}};
  const operationId=reviewed.data?.effect?.operationId;
  if(!review.ok||reviewed.data?.status!=='ready'||typeof operationId!=='string')return 'failed';
  const commit=await post(IDENTITY_ENDPOINTS.commit,{operation,operationId});
  const outcome=await commit.json() as {data?:{status?:unknown}};
  return commit.ok&&outcome.data?.status==='confirmed'?'ended':'failed';
 }catch{return 'failed';}
}
/** Web key only. The ZER0 native key is cleared only from ZER0's Local services (the bridge refuses page clears). */
export async function clearBrowserCredential(){const db=await database(false);if(db){try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).clear();tx.oncomplete=()=>resolve();tx.onerror=()=>reject(Error('Credential clear failed.'));});}finally{db.close();}}contentBlocked=true;}

/** Existing tabs can receive a native fragment without a document navigation. */
export function listenForBrowserEntry(onReady:()=>void,onError:()=>void){
  let pending=false;
  window.addEventListener('zeroos-trusted-entry',()=>{
    if(pending){window.takeZeroOSEntry?.();return;}
    pending=true;
    void initializeBrowserEntry().then(onReady,onError).finally(()=>{pending=false;});
  });
}
