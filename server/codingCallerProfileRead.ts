/** Inspect the existing launcher binding without initializing its tool/observer owner. */
import fs from 'node:fs/promises';
import {isDeepStrictEqual as equal} from 'node:util';
import {callerObject,callerHash} from './callerContracts.js';
import {workspaceHash} from './codingWorkspaceForms.js';
import {resolveWorkspaceCheckProfile,type WorkspaceCheckTools} from './codingWorkspaceCheckSnapshot.js';
import {productMust} from './codingProductForms.js';
export type ProductProfile={id:string;revision:number;sha256:string;checkKind:'typecheck'|'tests';available:boolean};
export async function readCallerProfileBinding(){
 const file=process.env.ZEROOS_CALLER_TOOLS_PATH,digest=process.env.ZEROOS_CALLER_TOOLS_SHA256;
 if(!file||!digest)return null;
 try{
  productMust(/^[a-f0-9]{64}$/.test(digest));const st=await fs.lstat(file);productMust(st.isFile()&&!st.isSymbolicLink()&&st.size<=1048576);
  const bytes=await fs.readFile(file);productMust(bytes.length===st.size&&workspaceHash(bytes)===digest);
  const v=callerObject(JSON.parse(bytes.toString('utf8')),['kind','version','writer','check']);productMust(v.kind==='zer0.caller-tools'&&v.version===1);
  const descriptors=await Promise.all((['typecheck','tests'] as const).map(k=>resolveWorkspaceCheckProfile(v.check as WorkspaceCheckTools,k)));
  const after=await fs.lstat(file);productMust(after.dev===st.dev&&after.ino===st.ino&&after.size===st.size&&after.mtimeMs===st.mtimeMs&&after.ctimeMs===st.ctimeMs&&equal(bytes,await fs.readFile(file)));
  const dependencyApprovalRefs=(v.check as WorkspaceCheckTools).installation.approvalRefs;const {callerRefs}=await import('./callerContracts.js');callerRefs(dependencyApprovalRefs,64,'pe');return {profiles:descriptors.map(d=>({id:d.id,revision:d.revision,sha256:callerHash(d),checkKind:d.checkKind,available:true})),dependencyApprovalRefs};
 }catch{return null;}
}

export async function readCallerProfileDescriptions():Promise<ProductProfile[]>{return(await readCallerProfileBinding())?.profiles??[];}
