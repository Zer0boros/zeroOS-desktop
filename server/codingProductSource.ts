/** Request-scoped canonical reads. Never opens execution/storage owners. */
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {rootIdentity} from './lifecycleStoreIO.js';
import {parseCodingStore,type CodingStore} from './codingAgent.js';
import {parsePermissionStore,permissionVariant,type PermissionStore} from './permissions.js';
import {parseAgentSessionStore} from './agentSessionContracts.js';
import {isCallerSession,type CallerRuntimeSession} from './codingCallerRuntimeForms.js';
import {callerHash,type CallerRef} from './callerContracts.js';
import type {WorkspaceFields,WorkspaceRecoveryFields} from './codingWorkspaceForms.js';
import type {CallerFields} from './codingCallerForms.js';
import {ProductError,productMust} from './codingProductForms.js';
export type ProductCoding=CodingStore&WorkspaceFields&WorkspaceRecoveryFields&{caller:CallerFields};
export type ProductSnapshot={code:ProductCoding;pe:PermissionStore;sessions:CallerRuntimeSession[];runtime:ReturnType<typeof parseAgentSessionStore>|null};
export type ProductIO={readBytes:typeof readProductBytes;identity:typeof rootIdentity};
/** Only canonical fixed store/artifact names enter this reader, never HTTP paths. */
export async function readProductBytes(root:string,relative:string,max:number):Promise<Buffer|null>{
 let current=root;
 try{
  for(const part of relative.split('/')){productMust(part!==''&&part!=='.'&&part!=='..');current=path.join(current,part);productMust(!(await fs.lstat(current)).isSymbolicLink());}
  const handle=await fs.open(current,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{const before=await handle.stat();productMust(before.isFile()&&before.size<=max);const bytes=await handle.readFile(),after=await handle.stat();productMust(before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs&&bytes.length===after.size,'STALE_VIEW');return bytes;}finally{await handle.close();}
 }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
}
export function productUtf8(bytes:Buffer){try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw new ProductError('SOURCE_UNAVAILABLE');}}
async function snapshot(root:string,io:ProductIO):Promise<ProductSnapshot>{
 const [c,p,r]=await Promise.all([io.readBytes(root,'coding/store.json',67108864),io.readBytes(root,'permissions/store.json',67108864),io.readBytes(root,'agent-sessions/store.json',67108864)]);
 productMust(c&&p,'NOT_ACTIVATED');const cr=JSON.parse(productUtf8(c)),pr=JSON.parse(productUtf8(p));const pe=parsePermissionStore(pr),code=parseCodingStore(cr) as ProductCoding;productMust(code.schemaVersion===5&&permissionVariant(pe)===3,'NOT_ACTIVATED');
 const runtime=r?parseAgentSessionStore(JSON.parse(productUtf8(r))):null;
 productMust(runtime?.schemaVersion===2||!code.caller.executions.length);return {code,pe,runtime,sessions:(runtime?.sessions??[]).filter(isCallerSession)};
}
export async function openProductSource(root:string,io:ProductIO={readBytes:readProductBytes,identity:rootIdentity}){
 const identity=await io.identity(root),initial=await snapshot(root,io);productMust(equal(identity,await io.identity(root)),'STALE_VIEW');
 const watched:Array<{pick:(s:ProductSnapshot)=>unknown;sha:string}>=[];
 const watch=(pick:(s:ProductSnapshot)=>unknown)=>{watched.push({pick,sha:callerHash(pick(initial))});};
 async function content(ref:CallerRef,max=262144){productMust(ref.owner==='coding'&&ref.id===ref.sha256);const artifact=initial.code.artifacts.find(a=>a.sha256===ref.sha256);productMust(artifact&&artifact.allocation?.state!=='reserved');watch(s=>s.code.artifacts.find(a=>a.sha256===ref.sha256)??null);const bytes=await io.readBytes(root,artifact.relative,262144);productMust(bytes&&bytes.length===artifact.bytes&&callerHashBytes(bytes)===artifact.sha256);productMust(bytes.length<=max);return bytes;}
 async function finish(){let fresh:ProductSnapshot;try{productMust(equal(identity,await io.identity(root)),'STALE_VIEW');fresh=await snapshot(root,io);}catch(error){if(error instanceof ProductError&&error.code==='STALE_VIEW')throw error;throw new ProductError('STALE_VIEW');}for(const row of watched)productMust(row.sha===callerHash(row.pick(fresh)),'STALE_VIEW');productMust(equal(identity,await io.identity(root)),'STALE_VIEW');}
 return {root,identity,...initial,watch,content,finish};
}
import {workspaceHash as callerHashBytes} from './codingWorkspaceForms.js';
export type ProductSource=Awaited<ReturnType<typeof openProductSource>>;
