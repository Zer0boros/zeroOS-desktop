/** Connection09 W61: developer-mode webcredentials association route on the private listener socket.
 * One exact request shape (GET, exact path, exactly one Host equal to the process RP host) returns the AASA bytes rendered
 * from the host-selected stored profile slot. Everything else on this route is the generic 403. No session lookup, no cookie,
 * no redirect, no CORS, no compression. Cookie, Origin and X-Forwarded-* never participate. This is not Apple retrieval proof. */
import type http from 'node:http';
import {AASA_PATH,aasaBody,parseAssociatedApps,type AssociatedApps} from '../shared/contracts/associatedDomains.js';
import type {PrivateAuthority} from '../shared/contracts/privateConnection.js';
import {privateSecurityHeaders,type PrivateRequest} from './privateRequestGuard.js';
export type AssociationHandler=(req:http.IncomingMessage,res:http.ServerResponse)=>void|Promise<void>;
/** Set (overwritten) by the generated Caddy sites only when association is configured: 'association' on the RP-host 443 site,
 * 'web' on the web-origin site. It can only narrow a request (AASA-or-403, or never-AASA), so a client copy grants nothing. */
export const ASSOCIATION_SITE_HEADER='X-ZeroOS-Site';
const GENERIC=JSON.stringify({ok:false,error:{message:'Personal request unavailable.'}});
/** Never throws. True only for method exactly GET, target exactly AASA_PATH and exactly one Host exactly equal to the RP host. */
export function associationRequestGuard(req:PrivateRequest,authority:PrivateAuthority):boolean{
 try{
  if(req.method!=='GET'||req.url!==AASA_PATH)return false;
  const raw=Array.isArray(req.rawHeaders)?req.rawHeaders:[];let hosts=0,host:unknown;
  for(let i=0;i<raw.length;i+=2)if(String(raw[i]).toLowerCase()==='host'){hosts++;host=raw[i+1];}
  return hosts===1&&typeof host==='string'&&!/[\r\n\0]/.test(host)&&typeof authority?.rpId==='string'&&host===authority.rpId;
 }catch{return false;}
}
const refuse=(req:http.IncomingMessage,res:http.ServerResponse)=>{
 if(res.headersSent){res.destroy();return;}
 res.writeHead(403,{...privateSecurityHeaders,'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(GENERIC))});
 res.end(req.method==='HEAD'?undefined:GENERIC);
};
function associationResponder(authority:PrivateAuthority,apps:AssociatedApps){
 const body=aasaBody(parseAssociatedApps(apps)),length=String(Buffer.byteLength(body,'utf8'));
 return (req:http.IncomingMessage,res:http.ServerResponse,allowed:boolean)=>{
  try{
   if(!allowed||!associationRequestGuard(req,authority))return refuse(req,res);
   res.writeHead(200,{...privateSecurityHeaders,'Content-Type':'application/json','Content-Length':length});res.end(body);
  }catch{try{refuse(req,res);}catch{res.destroy();}}
 };
}
/** Throws at construction on invalid apps; the served bytes are fixed for the life of the handler. */
export function createAssociationHandler(authority:PrivateAuthority,apps:AssociatedApps):AssociationHandler{
 const respond=associationResponder(authority,apps);return (req,res)=>respond(req,res,true);
}
const aasaTarget=(req:http.IncomingMessage)=>typeof req.url==='string'&&req.url.startsWith(AASA_PATH);
function siteMarker(req:http.IncomingMessage):'none'|'association'|'web'|'invalid'{
 const raw=req.rawHeaders,values:string[]=[];
 for(let i=0;i<raw.length;i+=2)if(raw[i].toLowerCase()===ASSOCIATION_SITE_HEADER.toLowerCase())values.push(raw[i+1]);
 if(values.length===0)return 'none';
 return values.length===1&&(values[0]==='association'||values[0]==='web')?values[0]:'invalid';
}
/** No slot: next itself (no AASA route at all). With a slot: every request whose target starts with the AASA path is answered
 * here (the exact AASA request gets 200, anything else the generic 403); other targets go to next unchanged, except that a
 * request marked by the association site is never delegated (AASA-or-403) and a request marked by the web site is never served
 * the AASA. */
export function withAssociation(next:AssociationHandler,authority:PrivateAuthority,apps:AssociatedApps|undefined):AssociationHandler{
 if(apps===undefined)return next;
 const respond=associationResponder(authority,apps);
 return (req,res)=>{
  const marker=siteMarker(req);
  // Every request for the AASA path (any method, Host, query or suffix) is answered here, so its refusal always carries the
  // association wire rules (exact Content-Type, no charset); the web site's marker only ever refuses it.
  if(aasaTarget(req))return respond(req,res,marker==='none'||marker==='association');
  if(marker==='web')return next(req,res);
  if(marker==='association'||marker==='invalid')return respond(req,res,false);
  return next(req,res);
 };
}
