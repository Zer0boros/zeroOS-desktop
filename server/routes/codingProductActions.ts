import {checkIdentityBodyBytes} from '../identityHttp.js';
import type {RouteHandler} from './types.js';
import {validateSessionCredential} from '../requestGuard.js';
import {strictCallerJson} from '../codingCallerProtocol.js';
import {parseProductAction} from '../codingProductActionForms.js';
import {ProductError,productMessages,productMust,productSize,PRODUCT_BYTES} from '../codingProductForms.js';
const paths=new Map(['workspace-selection','workspaces','threads','stop','access-decision','recovery/check','recovery/confirm'].map(p=>['/coding/product/'+p,p]));paths.set('/permissions/coding/grants','grants');paths.set('/permissions/coding/revoke-grant','revoke-grant');
export type ProductActionOwner=(action:string,body:Record<string,unknown>,session:string)=>Promise<unknown>;
export function createProductActionRoute(owner:ProductActionOwner):RouteHandler{return async({req,res,url,sessionSecret,sendJson})=>{
 const action=paths.get(url.pathname);if(req.method!=='POST'||!action)return false;res.setHeader('Cache-Control','no-store');
 if(!validateSessionCredential(req.headers,sessionSecret).ok){sendJson(res,401,{ok:false,code:'AUTHORITY_DENIED',error:{message:productMessages.AUTHORITY_DENIED}});return true;}
 try{productMust(!url.search,'INVALID_REQUEST');productMust(/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type']??'')),'INVALID_REQUEST');const chunks:Buffer[]=[];let bytes=0;for await(const chunk of req){const b=Buffer.from(chunk);bytes+=b.length;productMust(bytes<=65536,'INVALID_REQUEST');chunks.push(b);}checkIdentityBodyBytes(req,Buffer.concat(chunks));let body;try{body=parseProductAction(action,strictCallerJson(Buffer.concat(chunks).toString('utf8')));}catch{throw new ProductError('INVALID_REQUEST');}const data=await owner(action,body,sessionSecret);productMust(productSize(data)<=PRODUCT_BYTES,'CAPACITY');sendJson(res,200,{ok:true,data});}
 catch(error){const code=error instanceof ProductError?error.code:error instanceof Error&&error.message==='not_activated'?'NOT_ACTIVATED':'SOURCE_UNAVAILABLE';sendJson(res,code==='INVALID_REQUEST'?400:code==='AUTHORITY_DENIED'?403:code==='NOT_FOUND'?404:409,{ok:false,code,error:{message:productMessages[code]}});}return true;
};}
// Lazy owner import keeps product GET module evaluation inert.
export const handle=createProductActionRoute(async(action,body,session)=>(await import('../codingProductActions.js')).performProductAction(action,body,session));
