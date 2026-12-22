/** Closed, non-authorizing product read forms. No canonical writes. */
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {callerHash,parseCallerId} from './callerContracts.js';
export const PRODUCT_BYTES=131072;
export type ProductCode='INVALID_REQUEST'|'AUTHORITY_DENIED'|'NOT_FOUND'|'NOT_ACTIVATED'|'STALE_VIEW'|'SOURCE_UNAVAILABLE'|'WORKSPACE_BLOCKED'|'LIFECYCLE_UNAVAILABLE'|'CAPACITY'|'PROFILE_UNAVAILABLE'|'OWNER_REVIEW_REQUIRED';
export class ProductError extends Error {constructor(readonly code:ProductCode){super(code);}}
export function productMust(ok:unknown,code:ProductCode='SOURCE_UNAVAILABLE'):asserts ok {if(!ok)throw new ProductError(code);}
export const productMessages:Record<ProductCode,string>={INVALID_REQUEST:'The product read request is invalid.',AUTHORITY_DENIED:'A local Mac admin session is required.',NOT_FOUND:'The requested record is unavailable in this scope.',NOT_ACTIVATED:'Coding product history requires the accepted Coding and permission versions.',STALE_VIEW:'The source changed. Refresh this view.',SOURCE_UNAVAILABLE:'The retained source cannot be verified.',WORKSPACE_BLOCKED:'This workspace is blocked.',LIFECYCLE_UNAVAILABLE:'The lifecycle does not permit this operation.',CAPACITY:'The bounded view cannot be delivered.',PROFILE_UNAVAILABLE:'The fixed CHECK profile is unavailable.',OWNER_REVIEW_REQUIRED:'An explicit Mac admin review is required.'};
export type ProductRoute='workspaces'|'threads'|'executions'|'execution'|'activity'|'evidence'|'writes'|'checks'|'permissions';
export type ProductQuery={workspaceId?:string;threadId?:string;executionId?:string;evidenceId?:string;writeId?:string;jobId?:string;content?:'pair';limit:number;cursor:string|null};
export function parseProductQuery(route:ProductRoute,params:URLSearchParams):ProductQuery {
 const v=Object.fromEntries(params),keys=[...params.keys()];productMust(new Set(keys).size===keys.length,'INVALID_REQUEST');
 const detail=route==='evidence'&&v.evidenceId!==undefined||route==='writes'&&v.writeId!==undefined||route==='checks'&&v.jobId!==undefined;
 const required=route==='workspaces'?[]:route==='threads'||route==='permissions'?['workspaceId']:route==='executions'?['threadId']:['executionId'];
 if(detail)required.push(route==='evidence'?'evidenceId':route==='writes'?'writeId':'jobId');
 const optional=route==='execution'||detail?route==='writes'?['content']:[]:route==='activity'?['cursor']:['limit','cursor'];
 productMust(required.every(k=>Object.hasOwn(v,k))&&keys.every(k=>required.includes(k)||optional.includes(k)),'INVALID_REQUEST');
 const prefixes:Record<string,string>={workspaceId:'ws',threadId:'wt',executionId:'ce',evidenceId:'ev',writeId:'ww',jobId:'cj'};
 for(const k of required){try{parseCallerId(v[k]);}catch{throw new ProductError('INVALID_REQUEST');}productMust(v[k].startsWith(prefixes[k]+'_'),'INVALID_REQUEST');}
 let limit=25;if(v.limit!==undefined){productMust(/^[1-9]\d*$/.test(v.limit),'INVALID_REQUEST');limit=Number(v.limit);productMust(Number.isSafeInteger(limit)&&limit<=50,'INVALID_REQUEST');}
 const cursor=v.cursor??null;productMust(cursor===null||cursor.length>0&&Buffer.byteLength(cursor)<=1024,'INVALID_REQUEST');
 if(v.content!==undefined)productMust(v.content==='pair','INVALID_REQUEST');
 return {...v,limit,cursor} as ProductQuery;
}
export function productSize(data:unknown){return Buffer.byteLength(JSON.stringify({ok:true,data}));}
export function clipProductText(text:string,max:number){let value=text;while(Buffer.byteLength(value)>max)value=value.slice(0,-1);if(value.length&&/[\ud800-\udbff]$/.test(value))value=value.slice(0,-1);return value;}
const cursorKey=randomBytes(32);
const signature=(payload:string)=>createHmac('sha256',cursorKey).update(payload).digest('base64url');
export function productPage<T>(rows:T[],query:ProductQuery,binding:{route:string;filter:unknown;root:string;collection?:unknown},wrap:(page:{items:T[];nextCursor:string|null})=>unknown=p=>p){
 const filter=callerHash(binding.filter),collection=callerHash(binding.collection??rows);let start=0;
 if(query.cursor!==null){
  const parts=query.cursor.split('.');productMust(parts.length===2,'INVALID_REQUEST');
  const a=Buffer.from(parts[1]),b=Buffer.from(signature(parts[0]));productMust(a.length===b.length&&timingSafeEqual(a,b),'INVALID_REQUEST');
  let raw:unknown;try{raw=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));}catch{throw new ProductError('INVALID_REQUEST');}
  productMust(Array.isArray(raw)&&raw.length===6&&raw[0]===1&&raw[1]===binding.route&&raw[2]===filter,'INVALID_REQUEST');
  productMust(raw[3]===binding.root&&raw[4]===collection,'STALE_VIEW');start=raw[5];productMust(Number.isSafeInteger(start)&&start>=0&&start<=rows.length,'INVALID_REQUEST');
 }
 const next=(end:number)=>{if(end===rows.length)return null;const p=Buffer.from(JSON.stringify([1,binding.route,filter,binding.root,collection,end])).toString('base64url');return p+'.'+signature(p);};
 let end=Math.min(rows.length,start+query.limit);let page={items:rows.slice(start,end),nextCursor:next(end)};
 while(productSize(wrap(page))>PRODUCT_BYTES&&end>start){end--;page={items:rows.slice(start,end),nextCursor:next(end)};}
 productMust(end>start||start===rows.length,'CAPACITY');productMust(productSize(wrap(page))<=PRODUCT_BYTES,'CAPACITY');return page;
}
