// Single HTTP proof boundary, composed before every protected route. No session owner.
import type {IncomingMessage} from 'node:http';
import {createHash} from 'node:crypto';
import type {IdentityRuntime} from './identity.js';
import {classifyIdentityRoute} from './identityAdmission.js';
import {cookieValue,identityCookieName,CONTENT_UI_ORIGIN,trustedFrontendOrigin} from './requestGuard.js';
import {IDENTITY_PROOF_HEADER} from '../shared/contracts/identityProof.js';
import {parseBrowserProof} from './identityBrowserProof.js';
const bodies=new WeakMap<IncomingMessage,string>();
const EMPTY=createHash('sha256').update('').digest('hex');
/** A closed recovery shell can learn its fixed state before any cookie exists. */
export function closedIdentityContext(runtime:IdentityRuntime,req:IncomingMessage,url:URL) {
  if(req.method!=='GET'||url.pathname!=='/identity/context'||(url.search&&url.search!=='?scope=content')||
     !trustedFrontendOrigin(req.headers.origin)||runtime.state==='disabled')return;
  const reason=runtime.unavailableReason();
  if(reason)return {ok:true,data:{status:'unavailable' as const,reason,state:runtime.state}};
}
export function guardIdentityHttp(runtime:IdentityRuntime,req:IncomingMessage,url:URL):boolean {
  if(runtime.state==='disabled')return true;
  const scope=classifyIdentityRoute(req.method??'',url.pathname);
  if(scope==='bootstrap'||scope==='safety')return true;
  if(scope==='identity'&&runtime.unavailableReason())return true; // Closed N1 metadata only; no session/content.
  const header=req.headers[IDENTITY_PROOF_HEADER],encoded=typeof header==='string'?header:undefined;
  const proof=parseBrowserProof(encoded);if(!proof)return false;
  if((req.method==='GET'||req.method==='HEAD'||(!req.headers['transfer-encoding']&&(!req.headers['content-length']||req.headers['content-length']==='0')))&&proof.body!==EMPTY)return false;
  if(!runtime.verifyBrowserRequest(cookieValue(req.headers.cookie,identityCookieName(req.headers.origin)),encoded,{method:req.method??'',url:url.href,contentType:req.headers['content-type']??'',filename:typeof req.headers['x-filename']==='string'?req.headers['x-filename']:''},req.headers.origin===CONTENT_UI_ORIGIN?'content':'admin'))return false;
  bodies.set(req,proof.body);return true;
}
/** Called by existing JSON/stream readers before parsed input or upload can be published. */
export function checkIdentityBody(req:IncomingMessage,sha256:string) {
  const expected=bodies.get(req);if(expected!==undefined&&expected!==sha256)throw new Error('Identity request body proof does not match.');
}

export function checkIdentityBodyBytes(req:IncomingMessage,bytes:Buffer) {checkIdentityBody(req,createHash('sha256').update(bytes).digest('hex'));}

/** After local request, surface and launcher session checks. Never issues an admission ticket. */
export function identityProofFailure(runtime:IdentityRuntime,req:IncomingMessage,url:URL,identityPath:boolean) {
  if(guardIdentityHttp(runtime,req,url))return;
  // closeOnce marks Identity closed before ending sessions and awaiting in-flight work.
  // A late ZER0 poll cannot verify access at that point. Return no content and do not
  // tell the pane that its user was rejected. Live denials still invalidate drafts.
  if(runtime.state==='closed' && req.method==='GET' && req.headers.origin===CONTENT_UI_ORIGIN &&
      !identityPath && classifyIdentityRoute(req.method,url.pathname)==='content'){
    return {status:503,body:{ok:false,code:'ZEROOS-SERVICE-CLOSED',
      error:{message:'zeroOS is shutting down.'}}};
  }
  return {status:401,body:{ok:false,code:identityPath?'ZEROOS-IDENTITY-001':'ZEROOS-IDENTITY-CONTENT',
    error:{message:'Trusted browser proof is absent or ended. Use Open zeroOS on this computer.'}}};
}
