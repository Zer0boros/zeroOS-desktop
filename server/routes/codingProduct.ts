import type {RouteHandler} from './types.js';
import {validateSessionCredential} from '../requestGuard.js';
import {readConfig} from '../config.js';
import {parseProductQuery,ProductError,productMessages,type ProductRoute} from '../codingProductForms.js';
import {createProductRead,type CodingProductRead} from '../codingProductRead.js';
import {existingCodingCallerBackend} from '../codingCallerBootstrap.js';
const paths=new Map<string,ProductRoute>(['workspaces','threads','executions','execution','activity','evidence','writes','checks'].map(p=>['/coding/product/'+p,p as ProductRoute]));paths.set('/permissions/coding','permissions');
export function createProductReadRoute(read:CodingProductRead,root:()=>Promise<string>):RouteHandler{return async context=>{
 const {req,res,url,sessionSecret,sendJson}=context,route=paths.get(url.pathname);if(req.method!=='GET'||!route)return false;
 res.setHeader('Cache-Control','no-store');
 if(!validateSessionCredential(req.headers,sessionSecret).ok){sendJson(res,401,{ok:false,code:'AUTHORITY_DENIED',error:{message:productMessages.AUTHORITY_DENIED}});return true;}
 try{const q=parseProductQuery(route,url.searchParams),data=await read(await root(),route,q);sendJson(res,200,{ok:true,data});}
 catch(error){const code=error instanceof ProductError?error.code:'SOURCE_UNAVAILABLE';const status=code==='INVALID_REQUEST'?400:code==='AUTHORITY_DENIED'?403:code==='NOT_FOUND'?404:409;sendJson(res,status,{ok:false,code,error:{message:productMessages[code]}});}return true;
};}
export const handle=createProductReadRoute(createProductRead({liveTarget:(root,id)=>existingCodingCallerBackend(root)?.liveTarget(id)??null}),async()=>(await readConfig()).dataRoot);
