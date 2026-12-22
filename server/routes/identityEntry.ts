// Bounded native entry/confirmation transport. Caller has already applied Host/Origin.
// A browser earns the launcher cookie only after native approval and browser-key proof.
import type {IncomingMessage} from 'node:http';
import {createHash} from 'node:crypto';
import {IDENTITY_PROOF_HEADER,REMEMBERED_KEY_UNKNOWN_CODE,REMEMBERED_PAIRING_ENDED_CODE,REMEMBERED_PAIRINGS_FULL_CODE,REMEMBERED_PAIRING_NOT_SAVED_CODE} from '../../shared/contracts/identityProof.js';
import {HostEntry} from '../hostEntry.js';
import type {BackupFolder} from '../backupFolder.js';
import {IdentityRuntime,RememberedPairingEnded,RememberedPairingsFull,RememberedPairingNotSaved,type HostEntryInput} from '../identity.js';
import {TRUSTED_UI_ORIGIN,CONTENT_UI_ORIGIN,trustedFrontendOrigin,identityCookieName} from '../requestGuard.js';
import type {IdentityRouteContext} from './identity.js';
export const isNativeEntryPath=(path:string)=>path.startsWith('/identity/host/');
export const isBrowserEntryPath=(path:string)=>path==='/identity/entry'||path==='/identity/entry/complete'||path==='/identity/content/entry'||path==='/identity/content/resume'||path==='/identity/entry/cancel';
async function rawBody(req:IncomingMessage){let bytes=0;const chunks:Buffer[]=[];for await(const chunk of req){const value=Buffer.from(chunk);bytes+=value.length;if(bytes>4096)throw Error('Entry request too large');chunks.push(value);}return Buffer.concat(chunks);}
async function body(req:IncomingMessage,fields:readonly string[],raw?:Buffer){
 return checkedFields(JSON.parse((raw??await rawBody(req)).toString('utf8')),fields);
}
function checkedFields(value:unknown,fields:readonly string[]){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==[...fields].sort().join(','))throw Error('Invalid entry fields');return value as Record<string,unknown>;}
export function createIdentityEntryHandler(identity:IdentityRuntime,host:HostEntry,observeShutdown?:()=>{requestId:string;sessionId:string}|null,manualServices?:()=>void,backupFolder?:{
  observe():Promise<BackupFolder>;
  choose(path:string,action:'default'|'once',valid:()=>boolean):Promise<void>;
 }, approvedLauncherCookie?:()=>string,mintDisabledBrowserEntry?:()=>string|undefined){
 return async({req,res,url,sendJson}:IdentityRouteContext)=>{
  try{
   if(url.search){sendJson(res,400,{ok:false});return;}
   if(isNativeEntryPath(url.pathname)){
    if(!host.authentic(req.headers)){sendJson(res,403,{ok:false});return;}
    if(url.pathname==='/identity/host/backup-folder-picker'&&['GET','POST'].includes(req.method??'')){
     if(req.method==='GET')sendJson(res,200,{picker:host.backupFolderPicker(req.headers)});
     else {const input=await body(req,['id']);const accepted=host.consumeBackupFolderPicker(req.headers,input.id);sendJson(res,accepted?200:409,{ok:accepted});}
     return;
    }
    if(backupFolder&&url.pathname==='/identity/host/backup-folder'&&['GET','POST'].includes(req.method??'')){
     const valid=host.captureNativeOperation(req.headers);
     if(!valid){sendJson(res,409,{ok:false});return;}
     try{
      if(req.method==='POST'){
       const input=await body(req,['path','action']);
       if(typeof input.path!=='string'||(input.action!=='default'&&input.action!=='once')){sendJson(res,400,{ok:false});return;}
       await backupFolder.choose(input.path,input.action,valid);
      }
      const folder=await backupFolder.observe();
      if(!valid()){sendJson(res,409,{ok:false});return;}
      sendJson(res,200,{folder});
     }catch(error){sendJson(res,409,{ok:false,error:{message:error instanceof Error?error.message.slice(0,512):'Backup folder could not be used.'}});}
     return;
    }
    if(!((req.method==='GET'&&url.pathname==='/identity/host/chat-shutdown')||(req.method==='POST'&&['/identity/host/entry','/identity/host/forget','/identity/host/pair-content'].includes(url.pathname))||(['GET','POST'].includes(req.method??'')&&url.pathname==='/identity/host/confirmation'))){sendJson(res,404,{ok:false});return;}
    if(identity.state==='disabled'){
     if(req.method==='POST'&&url.pathname==='/identity/host/entry'&&mintDisabledBrowserEntry){
      await body(req,[]);
      if(!host.authentic(req.headers)){sendJson(res,403,{ok:false});return;}
      const legacyEntry=mintDisabledBrowserEntry();
      if(legacyEntry){sendJson(res,200,{legacyEntry});return;}
     }
     sendJson(res,200,{status:'unavailable',state:'disabled'});return;
    }
    if(req.method==='GET'&&url.pathname==='/identity/host/chat-shutdown'){if(!observeShutdown){sendJson(res,503,{ok:false});return;}sendJson(res,200,{target:observeShutdown()});return;}
    if(req.method==='POST'&&url.pathname==='/identity/host/pair-content'){await body(req,[]);const intent=host.openContentPairing(req.headers);sendJson(res,intent?200:409,intent??{ok:false});return;}
    if(req.method==='POST'&&url.pathname==='/identity/host/forget'){
     await body(req,[]);
     if(!host.authentic(req.headers)){sendJson(res,403,{ok:false});return;}
     host.forget();
     try{await identity.forgetHostSessions();}
     catch{sendJson(res,503,{ok:false,error:{message:'zeroOS could not save Forget. Retry after recovering Identity.'}});return;}
     sendJson(res,200,{ok:true});return;
    }
    if(req.method==='POST'&&url.pathname==='/identity/host/entry'){await body(req,[]);if(identity.unavailableReason()){sendJson(res,200,{status:'unavailable',state:identity.state});return;}const entry=host.mint(req.headers);sendJson(res,entry?200:409,entry?{entry}:{ok:false});return;}
    if(req.method==='GET'&&url.pathname==='/identity/host/confirmation'){sendJson(res,200,{confirmation:host.poll(req.headers)});return;}
    if(req.method==='POST'&&url.pathname==='/identity/host/confirmation'){
     const candidate=JSON.parse((await rawBody(req)).toString('utf8'));
     const replace=candidate?.decision==='approve-fresh-replace';
     if(candidate?.awaitAdminIssuance===true){
      const {id,digest,decision}=checkedFields(candidate,['id','digest','decision','awaitAdminIssuance']);
      const waiting=host.confirmAdmin(req.headers,id,digest,decision);
      if(!waiting || typeof id!=='string'){sendJson(res,409,{ok:false});return;}
      const abandoned=()=>{if(!res.writableFinished)host.interruptAdminReceipt(id);};
      res.once('close',abandoned);
      try{
       const result=await waiting;
       if(!res.destroyed)sendJson(res,200,{ok:true,ceiling:'admin',id,digest,decision,...result});
      }finally{res.off('close',abandoned);}
      return;
     }
     const confirmation=checkedFields(candidate,replace?['id','digest','decision','replaces']:['id','digest','decision']);
     if(confirmation.decision==='approve-bound'){
      const receipt=host.approveBoundPair(req.headers,confirmation.id,confirmation.digest);
      if(!receipt){sendJson(res,409,{ok:false});return;}
      sendJson(res,200,{ok:true,issued:await receipt});return;
     }
     if(replace){
      const issued=host.approvePairReplacement(req.headers,confirmation.id,confirmation.digest,confirmation.replaces);
      if(!issued){sendJson(res,409,{ok:false});return;}
      sendJson(res,200,{ok:true,issued:await issued});return;
     }
     const accepted=host.respond(req.headers,confirmation);
     sendJson(res,accepted?200:409,{ok:accepted});return;
    }
    sendJson(res,404,{ok:false});return;
   }
   if(req.method!=='POST'||!trustedFrontendOrigin(req.headers.origin)||!req.headers['content-type']?.startsWith('application/json')){sendJson(res,403,{ok:false});return;}
   const unavailable=identity.unavailableReason();if(unavailable){sendJson(res,200,{status:'unavailable',state:identity.state});return;}
   if(url.pathname==='/identity/content/entry'){if(req.headers.origin!==CONTENT_UI_ORIGIN){sendJson(res,403,{ok:false});return;}await body(req,[]);const prepared=host.prepareContentReservation();sendJson(res,prepared?200:403,prepared??{ok:false});return;}
   if(url.pathname==='/identity/entry'){if(req.headers.origin!==TRUSTED_UI_ORIGIN){sendJson(res,403,{ok:false});return;}const input=await body(req,['entry']);manualServices?.();const reservation=host.prepare(input.entry);sendJson(res,reservation?200:403,reservation?{reservation,...(manualServices?{startup:'manual-services'}:{})}:{ok:false});return;}
   if(url.pathname==='/identity/entry/complete'||url.pathname==='/identity/entry/cancel'||url.pathname==='/identity/content/resume'){
    let claimant:HostEntryInput;
    if(url.pathname==='/identity/content/resume'){
     // Remembered ZER0 after restart: the helper-bound key signs this exact body with its
     // ordinary request proof. Only an explicit signed fresh claim may carry an intent.
     if(req.headers.origin!==CONTENT_UI_ORIGIN){sendJson(res,403,{ok:false});return;}
     const raw=await rawBody(req),fields=JSON.parse(raw.toString('utf8')),reauthorize=fields?.reauthorize===true,cancel=reauthorize&&fields?.cancel===true,
      input=await body(req,['reservation','publicKey','sessionId',...(reauthorize?['reauthorize']:[]),...(cancel?['cancel']:[])],raw),header=req.headers[IDENTITY_PROOF_HEADER];
     if(typeof input.reservation!=='string'||typeof input.publicKey!=='string'||typeof input.sessionId!=='string'||typeof header!=='string'){sendJson(res,400,{ok:false});return;}
     claimant={description:'ZER0 content',entry:input.reservation,browserKey:input.publicKey,resume:{...(reauthorize?{reauthorize:true as const}:{}),sessionId:input.sessionId,proof:header,request:{method:'POST',url:url.href,contentType:req.headers['content-type']??'',filename:''},body:createHash('sha256').update(raw).digest('hex')}};
     if(cancel){const ok=host.cancelBoundClaim(claimant);sendJson(res,ok?200:403,{ok});return;}
    }else{
     const input=await body(req,['reservation','publicKey','signature']);
     if(typeof input.reservation!=='string'||typeof input.publicKey!=='string'||typeof input.signature!=='string'){sendJson(res,400,{ok:false});return;}
     claimant={description:req.headers.origin===CONTENT_UI_ORIGIN?'ZER0 content':'Browser on this computer',entry:input.reservation,browserKey:input.publicKey,signature:input.signature};
    }
    if(url.pathname==='/identity/entry/cancel'){const ok=host.cancelClaim(claimant,req.headers.origin===TRUSTED_UI_ORIGIN?'admin':'content');sendJson(res,ok?200:403,{ok});return;}
    const pairing=host.beginPair(claimant,req.headers.origin===CONTENT_UI_ORIGIN?'content':'admin');
    if(!pairing){sendJson(res,403,{ok:false,error:{message:'Pairing ended, conflicted or was refused. Open again to retry.'}});return;}
    if(pairing.status==='refused'){sendJson(res,403,{ok:false,code:REMEMBERED_KEY_UNKNOWN_CODE});return;}
    if(pairing.status==='pending'){sendJson(res,202,pairing);return;}
    const abandoned=()=>{if(!res.writableFinished)host.interruptAdminReceipt(pairing.id);};
    res.once('close',abandoned);
    let session;
    try{
     if(res.destroyed){abandoned();return;}
     session=await identity.issueHostSession(claimant);
     host.settleAdminReceipt(pairing.id,!res.destroyed);
     host.settlePairReplacement(pairing.id,true);
    }catch(error){
     host.settleAdminReceipt(pairing.id,false);
     host.settlePairReplacement(pairing.id,false);
     throw error;
    }finally{res.off('close',abandoned);}
    // Browser retention is not server lifetime. A stale cookie cannot survive incarnation,
    // epoch, sign-out or missing signing-key checks, even if the browser retains it.
    const identityCookie=`${identityCookieName(req.headers.origin)}=${session.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`;
    res.setHeader('Set-Cookie',approvedLauncherCookie?[identityCookie,approvedLauncherCookie()]:identityCookie);
    sendJson(res,200,{sessionId:session.sessionId});return;
   }
   sendJson(res,404,{ok:false});
  }catch(error){
   if(error instanceof RememberedPairingEnded){sendJson(res,403,{ok:false,code:REMEMBERED_PAIRING_ENDED_CODE});return;}
   if(error instanceof RememberedPairingsFull){sendJson(res,403,{ok:false,code:REMEMBERED_PAIRINGS_FULL_CODE});return;}
   if(error instanceof RememberedPairingNotSaved){sendJson(res,403,{ok:false,code:REMEMBERED_PAIRING_NOT_SAVED_CODE});return;}
   sendJson(res,403,{ok:false,error:{message:'Trusted local entry ended or is unavailable. Use Open zeroOS again.'}});
  }
 };
}
