import {validateRetirementPlan,type DraftRetirement} from './codingDraftRetirement.js';
/**
 * 69202 one-confirmation Delete for an individual ZER0 Coding session
 * (docs/architecture-gates/2026-11-28-coding-session-delete.md).
 *
 * Order: admit → confirm → intent → [Trash move → verify identity → trashed → retire grant] → remove row → removed.
 * The journal records each step before its effect, so a retry after any interruption finishes exactly once.
 * Conversations owns the row and the journal file; Coding owns live-work classification and its barrier;
 * Permissions owns the grant. This module re-derives eligibility at confirmation and never trusts the client.
 */
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as conversations from './conversations.js';
import * as coding from './codingAgent.js';
import * as permissions from './permissions.js';
import {conversationProjectRecords,ProjectStateConflict} from './projects.js';
import {readConfig} from './config.js';
import {read,durableWriteChecked,rootIdentity} from './lifecycleStoreIO.js';
import {withProjectArchiveBoundary} from './projectArchiveBoundary.js';
import {codingRepositoryIdentity,assertCodingPrimaryClean} from './codingCandidate.js';
import {currentDirectoryDevice,sameRepositoryObserved,sameDirectory,sameRoot,stableIdentity} from './fsIdentity.js';
import {parseRootDataVolume,type RootDataVolume} from '../shared/contracts/fsIdentity.js';
import {runCodingGit as codingGit} from './codingGit.js';
import {canonicalDirectory} from './codingBuildProject.js';
import {isConversationBuild} from './codingBuild.js';
import {nativeCodingSessionTrash,type CodingSessionTrash} from './codingSessionTrash.js';

type Access=conversations.ConversationAccess;
export type CodingDeleteFiles='keep'|'trash';
export type TrashRefusal='no-folder'|'picked'|'shared'|'dirty'|'changed'|'unconfirmed'|'unavailable';
export type CodingDeleteOutcome={files:'none'|'kept'|'trashed'|'moved-elsewhere'|'replaced'|'unconfirmed';location?:string;folderName?:string;message:string};
type Folder={codingProjectId:string;path:string;name:string;dev:number;ino:number;volume?:RootDataVolume;head:string|null};
type RootRecord={path:string;dev:number;ino:number;volume?:RootDataVolume};
type Phase='intent'|'trash-started'|'trashed'|'removed'|'failed';
type TrashResult={location:string|null;result:'trashed'|'moved-elsewhere'|'replaced'|'unconfirmed'};
type Entry={operationId:string;access:Access;conversationId:string;root:RootRecord;files:CodingDeleteFiles;
 drafts?:DraftRetirement;draftsRetired?:true;rowDigest:string;codingProjectId:string|null;folder:Folder|null;phase:Phase;trash:TrashResult|null;outcome:CodingDeleteOutcome|null;createdAt:number;updatedAt:number};
type Journal={version:1;entries:Entry[]};

export const CODING_DELETE_MESSAGES={
 'no-folder':'This session has no folder, so there are no files to move.',
 picked:'You chose this folder yourself, so its files stay.',
 shared:'Another chat or Project uses these files, so they stay.',
 dirty:'This folder has changes ZER0 didn’t make, so its files stay.',
 changed:'This folder moved or changed outside ZER0, so ZER0 left it alone.',
 unconfirmed:'ZER0 can’t confirm it made this folder for this session, so its files stay.',
 unavailable:'Moving files to the Trash isn’t available right now, so the files stay.',
 trashFailed:'Couldn’t move the files to the Trash, so nothing was deleted. Try again, or choose Keep its files.',
 changedSinceChoice:'This folder changed since you chose Delete, so nothing was deleted. Look at the Delete choice again.',
 pendingLimit:'Finish a pending Coding session deletion before starting another.',
 volumeUnavailable:'ZER0 can’t verify the original folder on this volume. The delete is still pending.',
 busy:'Another delete is still finishing. Try again in a moment.',
 stale:'This session changed. Look at the Delete choice again.',
 missing:'This session no longer exists.',
 notCoding:'Only a ZER0 Coding session can be deleted here.',
 recentlyDeleted:'This session is in Recently Deleted and follows its existing recovery rules.',
 working:'ZER0 is still working in this session. Stop it, then delete.',
 saving:'A save or undo in this session hasn’t finished. Open the session to finish it, then delete.',
 projectInactive:'This session’s Project is archived or deleted. Restore the Project first, then delete.',
 rootChanged:'zeroOS data moved since this delete started, so nothing was moved. Choose Delete again to look at the choice again.',
 journalUnreadable:'ZER0 can’t read its record of unfinished deletes, so nothing was changed. Ask for help before deleting Coding sessions.',
} as const;

export function codingDeleteOutcomeMessage(o:{files:CodingDeleteOutcome['files'];folderName?:string}){
 switch(o.files){
  case 'none':return 'Session deleted.';
  case 'kept':return o.folderName?`Session deleted. Its files are still in “${o.folderName}”.`:'Session deleted. Its files were kept.';
  case 'trashed':return 'Session deleted. Its folder is in the Trash. Open the Trash in Finder to get it back before the Trash is emptied.';
  case 'moved-elsewhere':return 'Session deleted. Its folder had already moved, so ZER0 didn’t move it to the Trash.';
  case 'replaced':return 'Session deleted. The folder now at its old location isn’t the one ZER0 made, so ZER0 left it alone.';
  case 'unconfirmed':return 'Session deleted. ZER0 couldn’t confirm where its folder went.';
 }
}

const JOURNAL='conversations/coding-session-deletions.json';
const MAX_ENTRIES=64;
const LIVE=['queued','preparing','generating','applying','testing'];
let trash:CodingSessionTrash=nativeCodingSessionTrash;
let fault:((step:string)=>void|Promise<void>)|null=null;
let inFlight=false;
export function setCodingSessionTrashForTests(adapter:CodingSessionTrash|null){trash=adapter??nativeCodingSessionTrash;}
export function setCodingSessionDeleteFaultForTests(f:((step:string)=>void|Promise<void>)|null){fault=f;}
/** Simulates a relaunch: in-memory admission is gone; only the journal and stores remain. */
export function resetCodingSessionDeleteForTests(){inFlight=false;conversations.resetCodingSessionRemovalFencesForTests();}
const step=async(name:string)=>{await fault?.(name);};
const refuse=(message:string)=>new ProjectStateConflict(message);
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const lstat=async(location:string)=>{try{return await fs.lstat(location);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}};
// Durable identity: the device number is boot-scoped, so a root-data record compares by volume UUID and inode (fsIdentity.ts).
const sameItem=(s:Awaited<ReturnType<typeof lstat>>,f:{dev:number;ino:number;volume?:RootDataVolume})=>!!s&&s.isDirectory()&&!s.isSymbolicLink()&&sameDirectory(f,{dev:s.dev,ino:s.ino});

function closed(raw:unknown,keys:string[]):Record<string,unknown>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))throw new Error('Invalid Coding session Delete fields.');
 const value=raw as Record<string,unknown>;if(value.version!==1)throw new Error('Unsupported Coding session Delete version.');
 if(typeof value.conversationId!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(value.conversationId))throw new Error('Conversation identity is required.');
 return value;
}

async function journalRoot(){const root=(await readConfig()).dataRoot;const id=await rootIdentity(root);return {root,identity:stableIdentity({path:id.path,dev:id.dev,ino:id.ino}) as RootRecord};}
async function readJournal(root:string):Promise<Journal>{
 const bytes=await read(root,JOURNAL);if(bytes===null)return {version:1,entries:[]};
 let value:Journal;try{value=JSON.parse(bytes) as Journal;}catch{throw new Error(CODING_DELETE_MESSAGES.journalUnreadable);}
 const volume=(v:unknown)=>{if(v===undefined)return true;try{parseRootDataVolume(v);return true;}catch{return false;}};
 if(!value||value.version!==1||!Array.isArray(value.entries)||value.entries.length>MAX_ENTRIES+2)throw new Error(CODING_DELETE_MESSAGES.journalUnreadable);
 for(const e of value.entries)if(!e||typeof e.operationId!=='string'||!['user','advanced','admin'].includes(e.access)||typeof e.conversationId!=='string'
  ||!['keep','trash'].includes(e.files)||!['intent','trash-started','trashed','removed','failed'].includes(e.phase)||e.files==='trash'&&!e.folder
  ||!e.root||typeof e.root.path!=='string'||!Number.isSafeInteger(e.root.dev)||!Number.isSafeInteger(e.root.ino)||!volume(e.root.volume)||!!e.folder&&!volume(e.folder.volume))
  throw new Error(CODING_DELETE_MESSAGES.journalUnreadable);
 // The previous reader accepted 65, then its writer could append a 66th open intent.
 // While that historical excess drains, keep one terminal receipt for a lost response.
 if(value.entries.length>MAX_ENTRIES&&value.entries.filter(e=>e.phase==='removed'||e.phase==='failed').length>1)throw new Error(CODING_DELETE_MESSAGES.journalUnreadable);
 for(const e of value.entries){
  if(e.drafts!==undefined)validateRetirementPlan(e.drafts,e.access,e.conversationId);
  if(e.draftsRetired!==undefined&&(e.draftsRetired!==true||!e.drafts?.tasks.length||['failed','removed'].includes(e.phase)))throw refuse(CODING_DELETE_MESSAGES.stale);
 }
 return value;
}
async function writeJournal(root:string,journal:Journal,appendOrRefresh?:Entry,caller?:()=>void){
 const drainingLegacyOverflow=journal.entries.length>MAX_ENTRIES;
 if(appendOrRefresh)journal.entries=[...journal.entries.filter(e=>e!==appendOrRefresh),appendOrRefresh];
 const open=journal.entries.filter(e=>e.phase!=='removed'&&e.phase!=='failed');
 const finished=journal.entries.filter(e=>e.phase==='removed'||e.phase==='failed');
 const receiptSlots=Math.max(drainingLegacyOverflow?1:0,MAX_ENTRIES-open.length);
 const done=finished.slice(Math.max(0,finished.length-receiptSlots));
 journal.entries=journal.entries.filter(e=>open.includes(e)||done.includes(e));
 await durableWriteChecked(root,JOURNAL,JSON.stringify(journal,null,2)+'\n',undefined,caller);
}
const pendingFor=(journal:Journal,access:Access,id:string)=>journal.entries.find(e=>e.access===access&&e.conversationId===id&&['intent','trash-started','trashed'].includes(e.phase));

/** Called inside the canonical reference writer's Project boundary, before any new attachment is published. */
export async function assertCodingFolderCanLink(root:string,projectId:string){
 const {entries}=await readJournal(root);
 const matching=entries.filter(e=>e.files==='trash'&&e.folder?.codingProjectId===projectId);
 if(matching.some(e=>e.phase==='intent'||e.phase==='trash-started'||e.phase==='trashed'))
  throw refuse('This folder is being deleted. Choose another folder or try again.');
 if(matching.some(e=>e.phase==='removed')&&!(await permissions.authorizeAtRoot(root,'coding.task.create',projectId)).allowed)
  throw refuse('This folder is no longer available after Delete. Choose a current folder.');
}

async function codingRow(access:Access,id:string){
 const {workspace}=await conversations.withConversationSection('zer0',()=>conversations.loadWorkspace(access));
 return {workspace,row:workspace.conversations.find(c=>c.id===id)};
}
function checkRow(row:conversations.StoredConversation|undefined):asserts row is conversations.StoredConversation{
 if(!row)throw refuse(CODING_DELETE_MESSAGES.missing);
 if(row.experience!=='zer0'||row.personalKind)throw refuse(CODING_DELETE_MESSAGES.notCoding);
 if(row.state==='deleted')throw refuse(CODING_DELETE_MESSAGES.recentlyDeleted);
}
function linkedTasks(tasks:coding.CodingTask[],access:Access,id:string,row:conversations.StoredConversation){
 const referenced=new Set(row.messages.flatMap(m=>m.workRef?[m.workRef.taskId]:[]));
 return tasks.filter(t=>referenced.has(t.id)||isConversationBuild(t.build)&&t.build.origin.access===access&&t.build.origin.conversationId===id);
}
const taskIdsOf=(row:conversations.StoredConversation|undefined)=>row?row.messages.flatMap(m=>m.workRef?[m.workRef.taskId]:[]):[];

type Availability={available:true}|{available:false;reason:TrashRefusal;message:string};
const unavailable=(reason:TrashRefusal):Availability=>({available:false,reason,message:CODING_DELETE_MESSAGES[reason]});

/** Mirrors codingAgent.ts assertNotRestoredProject (read-only). An unreadable manifest fails closed. */
async function restoredProject(projectId:string){
 const bytes=await read((await readConfig()).dataRoot,'coding/managed-capture/manifest.json').catch(()=>'unreadable');if(bytes===null)return false;
 try{const m=(await import('./managedCapture.js')).parseManagedCapture(JSON.parse(bytes));
  return m.locations.some(l=>l.codingProjectId===projectId)||('unavailableLocations' in m&&m.unavailableLocations.some(l=>l.codingProjectId===projectId));}
 catch{return true;}
}
/** Re-derives the folder and whether only this session provably owns it. Read-only. */
async function folderEligibility(access:Access,id:string,row:conversations.StoredConversation,status:Awaited<ReturnType<typeof coding.listStatus>>):Promise<{folder:Folder|null;trash:Availability}>{
 const ref=row.codingProjectRef;if(!ref)return {folder:null,trash:unavailable('no-folder')};
 const project=status.projects.find(p=>p.id===ref.codingProjectId);if(!project)return {folder:null,trash:unavailable('unconfirmed')};
 const here=await lstat(project.realPath);
 const observed=stableIdentity({path:project.realPath,dev:here?.dev??0,ino:here?.ino??0});
 const folder:Folder={codingProjectId:project.id,path:project.realPath,name:path.basename(project.realPath),dev:observed.dev,ino:observed.ino,...(observed.volume?{volume:observed.volume}:{}),head:null};
 const created=project.buildCreated,managed=created?.version===2?created.managed:undefined;
 if(!created||!managed)return {folder,trash:unavailable('picked')};
 const key=createHash('sha256').update('zer0-managed-v1\0'+access+'\0'+id).digest('hex');
 if(managed.allocationKey!==key||path.basename(project.realPath)!=='zer0-'+key.slice(0,12)||project.path!==project.realPath)return {folder,trash:unavailable('unconfirmed')};
 // Exclusive: no other row in any access or state, no foreign task and no Project source link.
 for(const other of ['user','advanced','admin'] as const){
  const {workspace}=await conversations.loadWorkspace(other);
  if(workspace.conversations.some(c=>!(other===access&&c.id===id)&&c.codingProjectRef?.codingProjectId===project.id))return {folder,trash:unavailable('shared')};
 }
 if(status.tasks.some(t=>t.projectId===project.id&&!(isConversationBuild(t.build)&&t.build.origin.access===access&&t.build.origin.conversationId===id)))return {folder,trash:unavailable('shared')};
 if((await conversationProjectRecords()).some(p=>p.sourceLinks?.some(s=>s.codingProjectId===project.id)))return {folder,trash:unavailable('shared')};
 // Same proof Coding uses for every managed-folder effect: current, unrevoked area bound to THIS data root,
 // and never a folder restored from a backup capture ("Restored work — read only").
 const area=(await permissions.readManagedArea(undefined,managed.areaId).catch(()=>null))?.area;
 if(!area||area.id!==managed.areaId||path.dirname(project.realPath)!==area.path)return {folder,trash:unavailable('unconfirmed')};
 try{await permissions.verifyManagedArea(area);}catch{return {folder,trash:unavailable('unconfirmed')};}
 if(await restoredProject(project.id))return {folder,trash:unavailable('unconfirmed')};
 try{
  if(!sameDirectory(area,await canonicalDirectory(area.path)))throw new Error('area identity');
  if(!here||!here.isDirectory()||here.isSymbolicLink()||await fs.realpath(project.realPath)!==project.realPath)throw new Error('folder');
  if(!sameRepositoryObserved(created.repository,await codingRepositoryIdentity(project.realPath)))throw new Error('repository');
  if((await codingGit(project.realPath,['rev-parse','--abbrev-ref','HEAD'])).stdout.toString('utf8').trim()!=='main')throw new Error('branch');
  folder.head=(await codingGit(project.realPath,['rev-parse','HEAD'])).stdout.toString('utf8').trim();
  await codingGit(project.realPath,['merge-base','--is-ancestor',created.initialCommit,folder.head]);
 }catch{return {folder,trash:unavailable('changed')};}
 try{await assertCodingPrimaryClean(project.realPath,folder.head);}catch{return {folder,trash:unavailable('dirty')};}
 if(!(await permissions.authorize('coding.project.approve')).allowed)return {folder,trash:unavailable('unavailable')};
 return {folder,trash:{available:true}};
}

async function observe(access:Access,id:string,row:conversations.StoredConversation){
 const status=await coding.listStatus(),tasks=linkedTasks(status.tasks,access,id,row);
 const live=tasks.some(t=>LIVE.includes(t.status))||!!status.activeTaskId&&tasks.some(t=>t.id===status.activeTaskId);
 let working=live;
 if(!working)try{await coding.assertConversationCodingLifecycle(taskIdsOf(row),{access,conversationId:id});}catch{working=true;}
 const saving=tasks.some(t=>coding.hasUnresolvedApplication(t)||coding.nonterminalSaveAttempt(t)||coding.undoIncomplete(t));
 // Checked before any effect: the final row removal would refuse a member of an inactive Project.
 const projectInactive=!!row.projectId&&!(await conversationProjectRecords()).some(p=>p.id===row.projectId&&(!p.experience||p.experience==='zer0')&&p.state==='active');
 const {folder,trash:availability}=await folderEligibility(access,id,row,status);
 const confirmation=digest({version:1,access,id,row,folder,trash:availability.available?'available':availability.reason});
 const stoppedDraft=!live&&tasks.some(t=>!t.savedVersion&&(t.status==='cancelled'||!!t.cancelledAt||!!t.interruption));
 return {working,saving,projectInactive,stoppedDraft,folder,trash:availability,confirmation};
}

export async function previewCodingSessionDelete(raw:unknown){
 const input=closed(raw,['version','access','conversationId']),access=conversations.parseConversationAccess(input.access),id=input.conversationId as string;
 const {root}=await journalRoot(),pending=pendingFor(await readJournal(root),access,id);
 const {row}=await codingRow(access,id);
 if(!row&&pending)return {version:1 as const,conversationId:id,title:null,blockedReason:undefined,working:false,saving:false,projectInactive:false,pending:{files:pending.files,phase:pending.phase},
  folder:pending.folder?{name:pending.folder.name,path:pending.folder.path}:null,trash:unavailable(pending.folder?'unavailable':'no-folder'),confirmation:digest({version:1,access,id,pending:pending.operationId})};
 checkRow(row);
 const o=await observe(access,id,row);
 const blockedReason=!pending&&!o.saving&&!o.projectInactive&&o.stoppedDraft?await coding.stoppedSessionDeleteReason({access,conversationId:id}):null;
 return {version:1 as const,conversationId:id,title:row.title,...(blockedReason?{blockedReason}:{}),working:o.working,saving:o.saving,projectInactive:o.projectInactive,pending:pending?{files:pending.files,phase:pending.phase}:null,
  folder:o.folder?{name:o.folder.name,path:o.folder.path}:null,trash:o.trash,confirmation:pending?digest({version:1,access,id,pending:pending.operationId}):o.confirmation};
}

function outcomeOf(entry:Entry):CodingDeleteOutcome{
 if(entry.files==='keep'){
  if(!entry.codingProjectId)return {files:'none',message:codingDeleteOutcomeMessage({files:'none'})};
  const folderName=entry.folder?.name;return {files:'kept',...(folderName?{folderName}:{}),message:codingDeleteOutcomeMessage({files:'kept',folderName})};
 }
 const t=entry.trash!;
 return {files:t.result,...(t.location?{location:t.location}:{}),folderName:entry.folder!.name,message:codingDeleteOutcomeMessage({files:t.result})};
}

/** Moves the one recorded folder, verifying identity before and after; reconciles a move whose result was not recorded. */
async function trashFolder(root:string,journal:Journal,entry:Entry,access:Access,id:string,allowMove:boolean,caller?:()=>void){
 const folder=entry.folder!;
 if(entry.phase==='intent'){entry.phase='trash-started';entry.updatedAt=Date.now();await writeJournal(root,journal);await step('after-trash-started');}
 // Before this fix a lost native reply could be recorded as inconclusive, leaving the draft pending.
 const reconcile=entry.phase==='trashed'&&!!folder.volume&&entry.trash?.location===null;
 if(entry.phase!=='trash-started'&&!reconcile)return;
 const fail=async(message:string)=>{entry.phase='failed';entry.updatedAt=Date.now();await writeJournal(root,journal);throw refuse(message);};
 let moved:string|null=null;
 if(!reconcile&&sameItem(await lstat(folder.path),folder)){
  // A different data root never moves anything; the entry ends so a fresh Delete re-derives everything.
  if(!allowMove)await fail(CODING_DELETE_MESSAGES.rootChanged);
  // Revalidate exclusive ownership and the exact tree right before the only file effect.
  // The durable intent now excludes new links. Finish any link which passed its check before
  // that intent, then classify ownership again. The native move never holds the Project lock.
  await withProjectArchiveBoundary(async()=>{});
  const {row}=await codingRow(access,id);checkRow(row);
  const current=await folderEligibility(access,id,row,await coding.listStatus());
  if(!current.trash.available||!current.folder||!sameDirectory(folder,current.folder)||current.folder.head!==folder.head||current.folder.codingProjectId!==folder.codingProjectId)
   await fail(CODING_DELETE_MESSAGES.changedSinceChoice);
  caller?.();
  let failure:unknown=null;
  try{moved=await trash.move(folder.path);}catch(error){failure=error;}
  if(failure&&sameItem(await lstat(folder.path),folder))await fail(CODING_DELETE_MESSAGES.trashFailed);
  await step('after-move');
  if(moved&&sameItem(await lstat(moved),folder)&&!sameItem(await lstat(folder.path),folder))entry.trash={location:moved,result:'trashed'};
 }
 if(!entry.trash||reconcile){
  // Locate the exact inode on the verified current mount, without enumerating any Trash.
  const device=currentDirectoryDevice(folder);
  if(device===null||(folder.volume&&!allowMove))throw refuse(CODING_DELETE_MESSAGES.volumeUnavailable);
  const located=await trash.locate(device,folder.ino);
  if(located&&located!==folder.path&&sameItem(await lstat(located),folder))entry.trash={location:located,result:trash.inTrash(located)?'trashed':'moved-elsewhere'};
  else if(reconcile)return; // No new proof. Preserve the prior observation and the draft safeguards.
  else if(located===folder.path&&sameItem(await lstat(folder.path),folder))await fail(CODING_DELETE_MESSAGES.trashFailed);
  else{
   // The same inode still at the path with an unconfirmable device number (renumbered after a remount, or another root)
   // means nothing moved: end the entry so a fresh Delete re-derives everything, rather than calling it replaced.
   const present=await lstat(folder.path);
   if(present&&present.isDirectory()&&!present.isSymbolicLink()&&present.ino===folder.ino)await fail(allowMove?CODING_DELETE_MESSAGES.changedSinceChoice:CODING_DELETE_MESSAGES.rootChanged);
   entry.trash={location:null,result:present?'replaced':'unconfirmed'};
  }
 }
 entry.phase='trashed';entry.updatedAt=Date.now();await writeJournal(root,journal);await step('after-trashed');
}

async function retireGrant(codingProjectId:string){
 const grants=(await permissions.status()).grants;
 if(grants.some(g=>g.projectId===codingProjectId&&g.revokedAt===undefined))await permissions.revokeProject(codingProjectId);
}

export async function deleteCodingSession(raw:unknown,caller?:()=>void){
 caller?.();
 const input=closed(raw,['version','access','conversationId','files','confirmation','operationId']);
 const access=conversations.parseConversationAccess(input.access),id=input.conversationId as string;
 if(input.files!=='keep'&&input.files!=='trash')throw new Error('Choose Keep its files or Move its files to the Trash.');
 if(typeof input.confirmation!=='string'||!/^[a-f0-9]{64}$/.test(input.confirmation))throw new Error('Delete confirmation is required.');
 if(typeof input.operationId!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(input.operationId))throw new Error('Delete operation identity is required.');
 const files=input.files as CodingDeleteFiles,operationId=input.operationId;
 if(inFlight)throw refuse(CODING_DELETE_MESSAGES.busy);
 inFlight=true;
 try{
  const {root,identity}=await journalRoot(),journal=await readJournal(root);
  const finished=journal.entries.find(e=>e.operationId===operationId&&e.access===access&&e.conversationId===id&&e.phase==='removed');
  if(finished){const {workspace}=await codingRow(access,id);return {version:1 as const,conversationId:id,workspace:conversations.sectionWorkspace(workspace,'zer0'),outcome:finished.outcome!};}
  const release=conversations.fenceCodingSessionRemoval(access,id);
  try{
   const before=await codingRow(access,id),scope={access,conversationId:id};
   const prior=pendingFor(journal,access,id);
   // An untouched copied intent has no custody over the original Mac folder or draft.
   // End only the local intent before trying to acquire the copied tasks' unavailable Runtime.
   if(prior?.drafts&&prior.phase==='intent'&&!prior.draftsRetired&&!sameRoot(prior.drafts.root,identity)
    &&await coding.foreignDraftIntentUnstarted(prior.drafts)){
    prior.phase='failed';prior.updatedAt=Date.now();delete prior.drafts;await writeJournal(root,journal);
    throw refuse(CODING_DELETE_MESSAGES.rootChanged);
   }
   return await coding.withConversationLifecycleAdmission(taskIdsOf(before.row),async()=>{
    let entry=pendingFor(journal,access,id);
    let allowMove=true;
    if(entry){
     allowMove=sameRoot(entry.root,identity);
     // Re-check before the remaining effects (grant, row) so a retry never revokes and then refuses.
     const {row}=await codingRow(access,id);
     if(row){
      checkRow(row);
      if(row.projectId&&!(await conversationProjectRecords()).some(p=>p.id===row.projectId&&(!p.experience||p.experience==='zer0')&&p.state==='active'))throw refuse(CODING_DELETE_MESSAGES.projectInactive);
     }
    }else{
     const {row}=await codingRow(access,id);checkRow(row);
     const o=await observe(access,id,row);
     if(o.confirmation!==input.confirmation)throw refuse(CODING_DELETE_MESSAGES.stale);
     if(o.working)throw refuse(CODING_DELETE_MESSAGES.working);
     if(o.saving)throw refuse(CODING_DELETE_MESSAGES.saving);
     if(o.projectInactive)throw refuse(CODING_DELETE_MESSAGES.projectInactive);
     if(files==='trash'&&!o.trash.available)throw refuse(o.trash.message);
     if(journal.entries.filter(e=>e.phase!=='removed'&&e.phase!=='failed').length>=MAX_ENTRIES)throw refuse(CODING_DELETE_MESSAGES.pendingLimit);
     const at=Date.now();
     const drafts=await coding.prepareSessionDraftRetirement(scope);
     entry={operationId,access,conversationId:id,root:identity,files,drafts,rowDigest:digest(row),codingProjectId:row.codingProjectRef?.codingProjectId??null,
      folder:o.folder,phase:'intent',trash:null,outcome:null,createdAt:at,updatedAt:at};
     await writeJournal(root,journal,entry,caller);await step('after-intent');
    }
    const current=entry;
    if(!current.drafts)throw refuse('The pending session deletion needs review. Its remaining files were kept.');
    if(current.files==='trash'){
     if(allowMove&&['intent','trash-started'].includes(current.phase)&&sameItem(await lstat(current.folder!.path),current.folder!)){
      await coding.verifyPreparedSessionRetirement(scope,current.drafts);
     }
     await trashFolder(root,journal,current,access,id,allowMove,caller);
    }
    const moved=current.files==='trash'?{id:current.folder!.codingProjectId,path:current.trash?.result==='trashed'?current.trash.location:null}:undefined;
    if(!current.draftsRetired){
     await coding.retireSessionDrafts(scope,current.drafts,moved,step,caller);
     if(current.drafts.tasks.length){current.draftsRetired=true;await writeJournal(root,journal);}
    }
    await coding.assertSessionDraftsRetired(scope,current.drafts,!before.row);
    if(current.files==='trash'){await retireGrant(current.folder!.codingProjectId);await step('after-revoke');}
    const result=await conversations.removeCodingSession(access,id,row=>{
     if(current.files==='trash'&&row.codingProjectRef?.codingProjectId!==current.folder!.codingProjectId)throw refuse(CODING_DELETE_MESSAGES.stale);
    },()=>coding.assertConversationCodingLifecycle(taskIdsOf(before.row),scope),caller);
    await step('after-remove');
    await coding.finishSessionDraftRetirement(current.drafts);
    delete current.drafts;delete current.draftsRetired;current.phase='removed';current.outcome=outcomeOf(current);current.updatedAt=Date.now();await writeJournal(root,journal,current);
    return {version:1 as const,conversationId:id,workspace:conversations.sectionWorkspace(result,'zer0'),outcome:current.outcome};
   },scope);
  }finally{release();}
 }finally{inFlight=false;}
}
