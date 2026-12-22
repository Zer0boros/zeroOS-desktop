/**
 * B20 (BE 8ca6c01): read-only "Check my folder" after an Apply whose outcome is unknown.
 *  - Product ruling: it NEVER runs by itself; only a press calls check(). One request per press, never two at once.
 *  - The result unlocks nothing (BE notes: Apply never comes back on that approval; a new Apply needs a fresh draft and review).
 *  - Any failure (refusal, transport, malformed or mismatched reply) is one fixed line; server text is never shown.
 */
import {FOLDER_CHECK_COPY as T} from './folderCheckCopy';
export type FolderCheckState='applied-confirmed'|'not-applied'|'partly-applied'|'changed-outside';
/** `reason` is kept only to choose a fixed label; it is never shown. */
export type FolderCheckFile={path:string;change:'create'|'modify'|'delete';folder:'approved'|'base'|'other';reason?:string};
export interface FolderCheckView{state:FolderCheckState;files:FolderCheckFile[];filesOmitted:number;outside:{checked:boolean;paths:string[];pathsOmitted:number;reason?:string}}
export type FolderCheckEntry={phase:'idle'}|{phase:'checking'}|{phase:'done';view:FolderCheckView}|{phase:'failed'};
const STATES=['applied-confirmed','not-applied','partly-applied','changed-outside'];
const count=(v:unknown)=>Number.isSafeInteger(v)&&(v as number)>=0;
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
/** Strict read of BE's v1 reply for exactly this task and draft version; anything else is a failure. */
export function parseFolderCheck(raw:unknown,taskId:string,digest:string):FolderCheckView|null{
 if(!obj(raw)||raw.version!==1||raw.taskId!==taskId||raw.candidateDigest!==digest||!STATES.includes(raw.state as string))return null;
 if(!Array.isArray(raw.files)||!count(raw.filesOmitted)||!obj(raw.outside))return null;
 const files:FolderCheckFile[]=[];
 for(const f of raw.files){if(!obj(f)||typeof f.path!=='string'||!['create','modify','delete'].includes(f.change as string)||!['approved','base','other'].includes(f.folder as string)||(f.reason!==undefined&&typeof f.reason!=='string'))return null;files.push({path:f.path,change:f.change as FolderCheckFile['change'],folder:f.folder as FolderCheckFile['folder'],...(typeof f.reason==='string'?{reason:f.reason}:{})});}
 const o=raw.outside;if(typeof o.checked!=='boolean'||!Array.isArray(o.paths)||!o.paths.every(p=>typeof p==='string')||!count(o.pathsOmitted)||(o.reason!==undefined&&typeof o.reason!=='string'))return null;
 return {state:raw.state as FolderCheckState,files,filesOmitted:raw.filesOmitted as number,outside:{checked:o.checked,paths:o.paths as string[],pathsOmitted:o.pathsOmitted as number,...(typeof o.reason==='string'?{reason:o.reason}:{})}};
}
/** BE's two fixed reasons map to fixed client lines; any other reason gets the generic line (server text never shows). */
const REASONS:Record<string,string>={
 'The folder is on a different version than the task base; only the changed files were compared.':T.outsideNotChecked.headMoved,
 'The rest of the folder could not be compared; only the changed files were compared.':T.outsideNotChecked.rest,
};
export function outsideReasonLine(view:FolderCheckView){return view.outside.checked?null:REASONS[view.outside.reason??'']??T.outsideNotChecked.generic;}
export const FOLDER_CHECK_LABEL:Record<FolderCheckState,string>={'applied-confirmed':T.appliedConfirmed,'not-applied':T.notApplied,'partly-applied':T.partlyApplied,'changed-outside':T.changedOutside};
export const FOLDER_FILE_LABEL:Record<FolderCheckFile['folder'],string>={approved:T.fileApplied,base:T.fileNotApplied,other:T.fileOther};
/** r2 (Design): 'content' → changed outside; symlink, not-a-file, too-large, unreadable and ANY other or missing reason on a non-matching file → couldn't be checked (fail honest). */
export function fileUnchecked(file:FolderCheckFile){return file.reason!==undefined?file.reason!=='content':file.folder==='other';}
export function folderFileLabel(file:FolderCheckFile){return fileUnchecked(file)?T.fileUnchecked:file.reason==='content'?T.fileOther:FOLDER_FILE_LABEL[file.folder];}
/** r2 summary guard (Design + CR): if any file couldn't be checked, the summary is 'Apply not confirmed' whatever the state; it never says Applied. */
export function folderSummary(view:FolderCheckView,unconfirmedTitle:string){return view.files.some(fileUnchecked)?unconfirmedTitle:FOLDER_CHECK_LABEL[view.state];}
/** Bound draft version: 64 lowercase hex. */
export const BOUND_DIGEST=/^[a-f0-9]{64}$/;
export function boundDigest(task:{bindingDigest?:string|null}|null|undefined){const d=task?.bindingDigest;return typeof d==='string'&&BOUND_DIGEST.test(d)?d:null;}
/**
 * ONE predicate for the post-reload "Check my folder" offer (BE 5ace57d applyUnresolved).
 * Always requires status ∈ {applying, failed}, a bound 64-hex digest, and no live Apply run — so undo-incomplete
 * (which sets applyUnresolved but the route refuses) never shows the button by itself.
 * Prefer applyUnresolved when the server sends it; older servers omit it → fall back to the previous status keying
 * (treat missing as "unknown", same as optional undo?). Typed here only; shared/ is not edited in this lane.
 */
export type FolderCheckOfferTask={status:string;active:boolean;bindingDigest?:string|null;applyUnresolved?:boolean}|null|undefined;
export function folderCheckAfterReload(task:FolderCheckOfferTask){
 if(!task||task.active||!boundDigest(task))return false;
 if(task.status!=='applying'&&task.status!=='failed')return false;
 if(task.applyUnresolved===true)return true;
 if(task.applyUnresolved===false)return false;
 return true;// flag missing: previous status-based fallback
}
type Checker={checkFolder?:(id:string,candidateDigest:string)=>Promise<unknown>};
export class FolderCheckFlow{
 private entries=new Map<string,FolderCheckEntry>();private running=false;private version=0;private listeners=new Set<()=>void>();
 constructor(private readonly build:Checker){}
 subscribe=(l:()=>void)=>{this.listeners.add(l);return ()=>{this.listeners.delete(l);};};
 getSnapshot=()=>this.version;
 entry(taskId:string,digest:string):FolderCheckEntry{return this.entries.get(`${taskId}\u0000${digest}`)??{phase:'idle'};}
 private set(key:string,entry:FolderCheckEntry){this.entries.set(key,entry);this.version++;this.listeners.forEach(l=>l());}
 /** The only entry point; called by the button press. */
 async check(taskId:string,digest:string){
  if(this.running)return;const key=`${taskId}\u0000${digest}`;this.running=true;this.set(key,{phase:'checking'});
  try{if(!this.build.checkFolder)throw new Error('unavailable');const view=parseFolderCheck(await this.build.checkFolder(taskId,digest),taskId,digest);this.set(key,view?{phase:'done',view}:{phase:'failed'});}
  catch{this.set(key,{phase:'failed'});}
  finally{this.running=false;}
 }
}
