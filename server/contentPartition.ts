import {isPersonalPrincipal,type ContentPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {readContentLayout} from './contentLayout.js';
/** Content path resolution only; Identity and Conversations retain their own authority. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {identityContentProof,type IdentityTicket} from './identity.js';
import type {RequiredRootBinding} from './identitySelection.js';
export type ContentScope=Readonly<{
 principal:ContentPrincipal;partitionId:string;storeId:string;epoch:number;
 accountRevision:number;sessionId:string;ownerKey:string;check():void;
}>;
type Access={root:string;canonicalRoot:string;check():void};
const scopes=new WeakMap<ContentScope,Access>();
const refuse=():never=>{throw Error('Content partition unavailable or changed.');};
function directory(file:string) {
 const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(file)!==file)refuse();
 return `${s.dev}:${s.ino}`;
}
function record(file:string) {
 const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>4096||fs.realpathSync(file)!==file)refuse();
 const bytes=fs.readFileSync(file);return {raw:bytes.toString('utf8'),value:JSON.parse(bytes.toString('utf8')) as Record<string,unknown>,stamp:`${s.dev}:${s.ino}:${createHash('sha256').update(bytes).digest('hex')}`};
}
// RB3 phone-chat isolation: the binding a scope was resolved under, so the phone reply path reads knowledge from that bound root only.
const scopePromptFilters=new WeakMap<ContentScope,()=>boolean>();
export function contentPromptFilterEnabled(scope:ContentScope){
 const policy=scopePromptFilters.get(scope);if(!policy)return refuse();scope.check();return policy();
}
const scopeBindings=new WeakMap<ContentScope,RequiredRootBinding>();
export function contentScopeBinding(scope:ContentScope):RequiredRootBinding|null{return scopeBindings.get(scope)??null;}
function make(metadata:Omit<ContentScope,'check'>,access:Access):ContentScope {
 const scope=Object.freeze({...metadata,check:access.check});scopes.set(scope,access);return scope;
}
/** This is not a request path: possession of an actual opaque scope is required. */
export function conversationPartitionAccess(scope:ContentScope):Readonly<Access> {
 const access=scopes.get(scope);if(!access)return refuse();access.check();return Object.freeze({...access});
}
export async function resolveContentPartition(ticket:IdentityTicket,binding:RequiredRootBinding,signal?:AbortSignal):Promise<ContentScope> {
 const proof=identityContentProof(ticket),root=binding.selection.root;
 if(proof.root!==root||proof.principal==='studio'&&proof.audience!=='host-local'||isPersonalPrincipal(proof.principal)&&proof.audience!=='private-personal')refuse();
 binding.assertRoot(root);const rootStamp=directory(root);
 const configFile=path.join(binding.selection.configurationDirectory,'config.json'),config=record(configFile);
 binding.assertConfigurationFile(configFile,fs.readFileSync(configFile,'utf8'));
 if(config.value.dataRoot!==root)refuse();
 const layout=config.value.layoutVersion===2?readContentLayout(root,2):null;
 let partitionRoot=root,partitionId='studio';
 const checks:Array<()=>void>=[()=>{layout?.check();if(signal?.aborted)refuse();proof.check();binding.assertRoot(root);if(directory(root)!==rootStamp||record(configFile).stamp!==config.stamp)refuse();}];
 if(isPersonalPrincipal(proof.principal)) {
  const markerFile=path.join(root,'.zeroos-root.json'),marker=record(markerFile);
  if(config.value.layoutVersion!==2||marker.value.product!=='zeroOS'||marker.value.layoutVersion!==2)refuse();
  const selected=layout?.partitions?.find(p=>p.principal===proof.principal);if(!selected||selected.partitionId!==proof.partitionId)refuse();
  const parent=path.join(root,'personal');partitionRoot=path.join(root,selected!.relativePath);
  const parentStamp=directory(parent),partitionStamp=directory(partitionRoot);
  const file=path.join(partitionRoot,'partition.json'),manifest=record(file),m=manifest.value;
  if(Object.keys(m).sort().join(',')!=='kind,partitionId,principal,storeId,version'||m.version!==2||m.kind!=='zeroos-content-partition'
    ||m.principal!==proof.principal||m.storeId!==proof.storeId||typeof m.partitionId!=='string'
    ||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(m.partitionId))refuse();
  partitionId=m.partitionId as string;
  checks.push(()=>{if(record(markerFile).stamp!==marker.stamp||directory(parent)!==parentStamp||directory(partitionRoot)!==partitionStamp||record(file).stamp!==manifest.stamp)refuse();});
 }else {
  if(config.value.layoutVersion!==1&&config.value.layoutVersion!==2)refuse();
  checks.push(()=>binding.assertConfigurationFile(configFile,record(configFile).raw));
 }
 const check=()=>{for(const verify of checks)verify();};check();
 const ownerKey=JSON.stringify([root,rootStamp,proof.storeId,proof.epoch,proof.principal,partitionId]);
 const scope=make({principal:proof.principal,partitionId,storeId:proof.storeId,epoch:proof.epoch,accountRevision:proof.accountRevision,sessionId:proof.sessionId,ownerKey},{root:partitionRoot,canonicalRoot:root,check});
 scopeBindings.set(scope,binding);scopePromptFilters.set(scope,proof.promptFilterEnabled);return scope;
}

/** Closed inert slice, checked before any unrelated route or content supplier. */
export function personalConversationRoute(method:string|undefined,url:URL):boolean {
 if(method==='GET'&&url.pathname==='/conversations')return url.searchParams.get('access')==='user'&&([...url.searchParams.keys()].length===1||[...url.searchParams.keys()].length===2&&['active','archived','deleted'].includes(url.searchParams.get('view')??''));
 return method==='POST'&&['/conversations/create','/conversations/save','/conversations/archive','/conversations/delete','/conversations/restore'].includes(url.pathname)&&url.search==='';
}

export function personalProjectRoute(method:string|undefined,url:URL):boolean {
 if(method==='GET'&&url.pathname==='/projects')return url.search==='';
 if(method==='GET'&&url.pathname==='/projects/members')return [...url.searchParams.keys()].length===1&&!!url.searchParams.get('projectId');
 if(url.search!=='')return false;
 return method==='POST'&&url.pathname==='/projects/create'||method==='PATCH'&&/^\/projects\/[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(url.pathname);
}
