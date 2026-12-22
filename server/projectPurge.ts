import {projectTransitionFiles,projectIntentName,currentConversationSection,withConversationSection} from './conversationSection.js';
import {nextProjectRevision} from './projects.js';
import { createHash, randomUUID } from 'node:crypto';
import { read, rootIdentity, durableWrite } from './lifecycleStoreIO.js';
import { sameRoot, stableIdentity } from './fsIdentity.js';
import { identityKeys, parseRootDataVolume } from '../shared/contracts/fsIdentity.js';
import { withProjectArchiveBoundary } from './projectArchiveBoundary.js';
import { withAssetReferenceMutation } from './assetReferenceMutation.js';
import { purgeClock, type PurgeClock, type ClockAuthority } from './purgeClock.js';
import type { ConversationAccess, StoredConversation } from './conversations.js';
import { PROJECT_RECOVERY_MS } from './projects.js';
const validVolume=(r:object)=>{if(!('volume'in r))return true;try{parseRootDataVolume((r as {volume:unknown}).volume);return true;}catch{return false;}};

const accesses=['user','advanced','admin'] as const;


const memoryFile='memory/memories.json';
const hash=(s:string|null)=>s===null?null:createHash('sha256').update(s).digest('hex');
const encode=(v:unknown)=>JSON.stringify(v,null,2)+'\n';
const valid=(n:number)=>Number.isSafeInteger(n)&&n>=0;
const uuid=(s:unknown)=>typeof s==='string'&&/^[0-9a-f-]{36}$/.test(s);
const digest=(s:unknown)=>s===null||typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const exact=(v:object,keys:string[])=>Object.keys(v).sort().join(',')===keys.sort().join(',');
type Due={id:string;deletedAt:number;purgeAfter:number};
type DueChat=Due & {access:ConversationAccess};
export type PurgeIntent={schemaVersion:3;kind:'expiry-purge';id:string;root:Awaited<ReturnType<typeof rootIdentity>>&{volume?:import('../shared/contracts/fsIdentity.js').RootDataVolume};
 clock:ClockAuthority;selected:DueChat[];projects:Due[];memory:string|null;
 files:{file:string;before:string|null;after:string|null;version:string|null}[];
 token:string;progress:number;state:'in_progress'|'completed'};
const proof=(v:PurgeIntent)=>hash(JSON.stringify({root:v.root,clock:v.clock,selected:v.selected,projects:v.projects,memory:v.memory,files:v.files}));
function due(v:Due,at:number){return typeof v.id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(v.id)
 &&valid(v.deletedAt)&&valid(v.purgeAfter)&&v.purgeAfter===v.deletedAt+PROJECT_RECOVERY_MS&&v.purgeAfter<=at;}
export function parsePurgeIntent(value:unknown):PurgeIntent{
 if(!value||typeof value!=='object')throw Error('Purge intent is malformed.');
 const v=value as PurgeIntent;
 if(!exact(v,['schemaVersion','kind','id','root','clock','selected','projects','memory','files','token','progress','state'])
  ||v.schemaVersion!==3||v.kind!=='expiry-purge'||!uuid(v.id)||!v.root
  ||!exact(v.root,identityKeys(v.root,['path','dev','ino']))||typeof v.root.path!=='string'||!valid(v.root.dev)||!valid(v.root.ino)||!validVolume(v.root)
  ||!v.clock||!exact(v.clock,['runtime','confirmation','anchor','elapsed','eligibleAt'])
  ||!uuid(v.clock.runtime)||!uuid(v.clock.confirmation)||!valid(v.clock.anchor)||!valid(v.clock.elapsed)
  ||!valid(v.clock.eligibleAt)||v.clock.eligibleAt!==v.clock.anchor+v.clock.elapsed
  ||!Array.isArray(v.selected)||v.selected.length>100||!Array.isArray(v.projects)||v.projects.length>100
  ||!digest(v.memory)||!Array.isArray(v.files)||v.files.length!==4||!valid(v.progress)||v.progress>4
  ||!['in_progress','completed'].includes(v.state)||v.state==='completed'&&v.progress!==4)
  throw Error('Purge intent authorization is malformed.');
 const keys=new Set<string>();
 for(const item of v.selected){const key=JSON.stringify([item.access,item.id]);
  if(!exact(item,['access','id','deletedAt','purgeAfter'])||!accesses.includes(item.access)||!due(item,v.clock.eligibleAt)||keys.has(key))throw Error('Purge chat authority is malformed.');keys.add(key);}
 const ids=new Set<string>();
 for(const p of v.projects){if(!exact(p,['id','deletedAt','purgeAfter'])||!due(p,v.clock.eligibleAt)||ids.has(p.id))throw Error('Purge Project authority is malformed.');ids.add(p.id);}
 for(const [i,f] of v.files.entries())if(!f||!exact(f,['file','before','after','version'])||f.file!==projectTransitionFiles()[i]||![f.before,f.after,f.version].every(digest))throw Error('Purge file proof is malformed.');
 if(v.token!==proof(v))throw Error('Purge authority proof differs.');return v;
}
async function target(v:PurgeIntent,index:number,source:string|null):Promise<string|null>{
 if(source===null)return null;
 const raw=JSON.parse(source);
 if(index<3){
  const {parseStoredWorkspace}=await import('./conversations.js');const workspace=parseStoredWorkspace(accesses[index],raw);
  const selected=v.selected.filter(c=>c.access===accesses[index]);if(!selected.length)return source;
  for(const c of selected){const actual=workspace.conversations.find(x=>x.id===c.id);
   if(!actual||actual.state!=='deleted'||actual.deletedAt!==c.deletedAt||actual.purgeAfter!==c.purgeAfter)throw Error('Purge eligibility changed.');}
  if(workspace.revision===Number.MAX_SAFE_INTEGER)throw Error('Workspace revision exhausted.');
  const ids=new Set(selected.map(c=>c.id));
  const next={...raw,revision:workspace.revision+1,savedAt:v.clock.eligibleAt,
   conversations:raw.conversations.filter((c:StoredConversation)=>!ids.has(c.id)),currentId:ids.has(raw.currentId)?'':raw.currentId};
  parseStoredWorkspace(accesses[index],next);return encode(next);
 }
 const {parseProjectsStore}=await import('./projects.js');const store=parseProjectsStore(raw);
 for(const p of v.projects){const actual=store.projects.find(x=>x.id===p.id);
  if(!actual||actual.state!=='deleted'||actual.deletedAt!==p.deletedAt||actual.purgeAfter!==p.purgeAfter)throw Error('Purge Project eligibility changed.');}
 let changed=v.projects.length>0;
 const projects=raw.projects.filter((p:{id:string})=>!v.projects.some(x=>x.id===p.id)).map((p:{deletionReceipt?:{members:{access:ConversationAccess;id:string;disposition:string}[]}})=>{
  if(!p.deletionReceipt)return p;
  const members=p.deletionReceipt.members.map(m=>{
   if(m.disposition!=='purged'&&v.selected.some(c=>c.access===m.access&&c.id===m.id)){changed=true;return {...m,disposition:'purged'};}
   return m;
  });return {...p,deletionReceipt:{members}};
 });
 if(!changed)return source;
 const next={...raw,...nextProjectRevision(raw),savedAt:v.clock.eligibleAt,projects};parseProjectsStore(next);return encode(next);
}
/** Caller owns Project then Asset boundary, with ordinary admission drained. */
async function replayLocked(root:string,v:PurgeIntent,afterStep?:(s:string)=>Promise<void>){
 parsePurgeIntent(v);
 // New intents tolerate only a legitimate same-volume reboot renumbering; legacy v1 stays exact.
 if(!sameRoot(v.root,await rootIdentity(root)))throw Error('Purge root identity changed.');
 if(hash((currentConversationSection()==='zer0'?null:await read(root,memoryFile)))!==v.memory)throw Error('Purge reference proof changed.');
 const {parseStoredWorkspace}=await import('./conversations.js');
 const {parseProjectsStore}=await import('./projects.js');
 for(const [i,f] of v.files.entries()){
  const bytes=await read(root,f.file),h=hash(bytes);
  if(i<v.progress?h!==f.after:h!==f.before&&h!==f.after)throw Error('Purge canonical frontier differs.');
  if(bytes!==null){
   if(i===3)parseProjectsStore(JSON.parse(bytes));else{
    const w=parseStoredWorkspace(accesses[i],JSON.parse(bytes));
    const done=h===f.after&&f.after!==f.before;
    for(const c of v.selected.filter(x=>x.access===accesses[i])){
     const actual=w.conversations.find(x=>x.id===c.id);
     if(done?Boolean(actual):!actual||actual.state!=='deleted'||actual.deletedAt!==c.deletedAt||actual.purgeAfter!==c.purgeAfter)
      throw Error('Purge source eligibility proof differs.');
    }
    if(w.conversations.some(c=>c.projectId&&v.projects.some(p=>p.id===c.projectId)&&!v.selected.some(x=>x.access===accesses[i]&&x.id===c.id)))throw Error('Surviving chat still references Project.');
   }
  }
 }
 for(let i=v.progress;i<4;i++){
  const f=v.files[i],source=await read(root,f.file);
  if(hash(source)!==f.after){const next=await target(v,i,source);
   if(next===null||hash(next)!==f.after)throw Error('Purge target proof differs.');
   await durableWrite(root,f.file,next);await afterStep?.(`write:${i}`);}
  v.progress=i+1;await durableWrite(root,projectIntentName(),encode(v));await afterStep?.(`progress:${i}`);
 }
 v.state='completed';await durableWrite(root,projectIntentName(),encode(v));await afterStep?.('completed');
}
export async function replayPurge(root:string,v:PurgeIntent,afterStep?:(s:string)=>Promise<void>){
 return withAssetReferenceMutation(()=>replayLocked(root,v,afterStep));
}
/** Caller must pin root and close/drain ordinary admission before calling. */
async function commitSectionExpiryPurge(root:string,clock:PurgeClock=purgeClock,afterStep?:(s:string)=>Promise<void>){
 return withProjectArchiveBoundary(()=>withAssetReferenceMutation(async()=>{
  const {assertProjectArchiveSettled}=await import('./projectArchiveTransition.js');await assertProjectArchiveSettled(root);
  const authority=await clock.authority(root);
  if(!authority)return {chats:0,projects:0,confirmationRequired:true};
  const {parseStoredWorkspace}=await import('./conversations.js');const {parseProjectsStore}=await import('./projects.js');
  const {effectiveConversationState}=await import('./conversationLifecycle.js');const {parseMemoryStore}=await import('./memory.js');
  const bytes=await Promise.all(projectTransitionFiles().map(f=>read(root,f)));
  const projectStore=bytes[3]===null?{projects:[]}:parseProjectsStore(JSON.parse(bytes[3]));
  const workspaces=accesses.map((access,i)=>bytes[i]===null?undefined:parseStoredWorkspace(access,JSON.parse(bytes[i]!)));
  const memory=(currentConversationSection()==='zer0'?null:await read(root,memoryFile));const memories=memory===null?[]:parseMemoryStore(JSON.parse(memory)).memories;
  for(const w of workspaces)for(const c of w?.conversations??[])effectiveConversationState(c,projectStore.projects);
  const selected:DueChat[]=[];
  for(const [i,w]of workspaces.entries())for(const c of w?.conversations??[])
   if(c.state==='deleted'&&c.purgeAfter!<=authority.eligibleAt&&selected.length<100)selected.push({access:accesses[i],id:c.id,deletedAt:c.deletedAt!,purgeAfter:c.purgeAfter!});
  const projects=projectStore.projects.filter(p=>p.state==='deleted'&&p.purgeAfter!<=authority.eligibleAt
   &&!memories.some(m=>m.projectId===p.id)
   &&!workspaces.some((w,i)=>w?.conversations.some(c=>c.projectId===p.id&&!selected.some(x=>x.access===accesses[i]&&x.id===c.id))))
   .slice(0,100).map(p=>({id:p.id,deletedAt:p.deletedAt!,purgeAfter:p.purgeAfter!}));
  if(!selected.length&&!projects.length)return {chats:0,projects:0,confirmationRequired:false};
  // Clock is sampled again after inventory awaits, inside the same mutation boundary.
  const fresh=await clock.authority(root);if(!fresh||fresh.confirmation!==authority.confirmation)return {chats:0,projects:0,confirmationRequired:true};
  const v:PurgeIntent={schemaVersion:3,kind:'expiry-purge',id:randomUUID(),root:stableIdentity(await rootIdentity(root)),clock:authority,
   selected,projects,memory:hash(memory),files:[],token:'',progress:0,state:'in_progress'};
  v.files=await Promise.all(projectTransitionFiles().map(async(file,i)=>({file,before:hash(bytes[i]),after:hash(await target(v,i,bytes[i])),version:null})));
  v.token=proof(v)!;parsePurgeIntent(v);await durableWrite(root,projectIntentName(),encode(v));await afterStep?.('intent');
  await replayLocked(root,v,afterStep);
  return {chats:selected.length,projects:projects.length,confirmationRequired:false};
 }));
}

/** Same clock/root and journal owner, independent namespace frontiers. */
export async function commitExpiryPurge(root:string,clock:PurgeClock=purgeClock,afterStep?:(s:string)=>Promise<void>){
 const normal=await withConversationSection('zeroos',()=>commitSectionExpiryPurge(root,clock,afterStep));
 const anchor=await read(root,'projects/index.json');
 const coding=anchor&&JSON.parse(anchor).schemaVersion===5?await withConversationSection('zer0',()=>commitSectionExpiryPurge(root,clock,afterStep)):{chats:0,projects:0,confirmationRequired:false};
 return {chats:normal.chats+coding.chats,projects:normal.projects+coding.projects,confirmationRequired:normal.confirmationRequired||coding.confirmationRequired};
}
