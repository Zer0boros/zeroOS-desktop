/**
 * B20: read-only "Check my folder" after an Apply whose outcome is unknown.
 * Compares each candidate target in the person's folder with the approved
 * (after) image and with the base (before) image, and asks captureCodingPrimary
 * whether anything outside the candidate changed. It writes NOTHING: no store,
 * sidecar, audit, index or file. It never restores an approval or retries Apply.
 */
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {CANDIDATE_LIMITS,captureCodingPrimary,type CodingCandidate} from './codingCandidate.js';
import {runCodingGit as codingGit} from './codingGit.js';

export type FolderFileState='approved'|'base'|'other';
export type FolderCheckState='applied-confirmed'|'not-applied'|'partly-applied'|'changed-outside';
export type FolderCheckFile={path:string;change:'create'|'modify'|'delete';folder:FolderFileState;reason?:'symlink'|'not-a-file'|'too-large'|'unreadable'|'content'};
export type FolderCheckResult={
 version:1;state:FolderCheckState;
 files:FolderCheckFile[];filesOmitted:number;
 applied:number;notApplied:number;other:number;
 outside:{checked:boolean;paths:string[];pathsOmitted:number;reason?:string};
};
export const FOLDER_CHECK_LIMITS=Object.freeze({listedFiles:500,listedOutside:100});
type Image=CodingCandidate['entries'][number]['before'];
type Seen={kind:'absent'}|{kind:'file';bytes:Buffer;mode:'100644'|'100755'}|{kind:'unsafe';reason:NonNullable<FolderCheckFile['reason']>};

/** The person's folder must still be the exact canonical directory; otherwise nothing is checked. */
export async function assertCheckableFolder(root:string){
 let real:string;try{real=await fs.realpath(root);}catch{throw new FolderCheckUnavailable('The project folder is missing or was moved; nothing was checked.');}
 const s=await fs.lstat(root).catch(()=>null);
 if(real!==path.resolve(root)||!s?.isDirectory()||s.isSymbolicLink())throw new FolderCheckUnavailable('The project folder is not the same folder any more; nothing was checked.');
}
export class FolderCheckUnavailable extends Error {}

/** Never follows a symlink at any component; never opens for writing; never reads past the cap. */
async function observe(root:string,rel:string):Promise<Seen>{
 const parts=rel.split('/');let current=root;
 for(const [i,part] of parts.entries()){
  if(!part||part==='.'||part==='..'||part==='.git')return {kind:'unsafe',reason:'not-a-file'};
  current=path.join(current,part);
  // CR L-2 (91c9a3e): a component we may not inspect marks this one file unreadable; the rest of the check continues.
  let s:import('node:fs').Stats|null;
  try{s=await fs.lstat(current);}catch(e){const code=(e as NodeJS.ErrnoException).code;if(code==='ENOENT'||code==='ENOTDIR')s=null;else if(code==='EACCES'||code==='EPERM')return {kind:'unsafe',reason:'unreadable'};else throw e;}
  if(!s)return {kind:'absent'};
  if(s.isSymbolicLink())return {kind:'unsafe',reason:'symlink'};
  if(i<parts.length-1){if(!s.isDirectory())return {kind:'unsafe',reason:'not-a-file'};continue;}
  if(!s.isFile()||(s.mode&0o7000))return {kind:'unsafe',reason:'not-a-file'};
  if(s.size>CANDIDATE_LIMITS.textFileBytes)return {kind:'unsafe',reason:'too-large'};
  // The parent chain is re-verified after the read: a swap during the check is reported, never followed.
  let handle:fs.FileHandle;
  try{handle=await fs.open(current,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}catch{return {kind:'unsafe',reason:'unreadable'};}
  try{
   const opened=await handle.stat();
   if(!opened.isFile()||opened.ino!==s.ino||opened.dev!==s.dev)return {kind:'unsafe',reason:'unreadable'};
   const buffer=Buffer.alloc(CANDIDATE_LIMITS.textFileBytes+1);let length=0;
   for(;;){const {bytesRead}=await handle.read(buffer,length,buffer.length-length,length);if(!bytesRead)break;length+=bytesRead;if(length>=buffer.length)break;}
   if(length>CANDIDATE_LIMITS.textFileBytes)return {kind:'unsafe',reason:'too-large'};
   if(await fs.realpath(path.dirname(current))!==path.dirname(current))return {kind:'unsafe',reason:'symlink'};
   return {kind:'file',bytes:Buffer.from(buffer.subarray(0,length)),mode:opened.mode&0o111?'100755':'100644'};
  }finally{await handle.close();}
 }
 return {kind:'unsafe',reason:'not-a-file'};
}
const same=(seen:Seen,image:Image)=>image===null?seen.kind==='absent':seen.kind==='file'&&seen.mode===image.mode&&seen.bytes.equals(Buffer.from(image.text));

/** Pure classification of per-file states plus the outside-the-candidate result. */
export function classifyFolder(files:FolderCheckFile[],outside:{checked:boolean;paths:string[]}):FolderCheckState{
 if(files.some(f=>f.folder==='other')||outside.paths.length)return 'changed-outside';
 if(files.every(f=>f.folder==='approved'))return 'applied-confirmed';
 if(files.every(f=>f.folder==='base'))return 'not-applied';
 return 'partly-applied';
}

export async function checkCodingFolder(root:string,baseCommit:string,candidate:CodingCandidate):Promise<FolderCheckResult>{
 if(!/^[a-f0-9]{40,64}$/.test(baseCommit))throw new Error('Folder check requires the full task base.');
 await assertCheckableFolder(root);
 const files:FolderCheckFile[]=[];
 for(const entry of candidate.entries){
  const seen=await observe(root,entry.path),change=!entry.before?'create':!entry.after?'delete':'modify' as const;
  const folder:FolderFileState=seen.kind==='unsafe'?'other':same(seen,entry.after)?'approved':same(seen,entry.before)?'base':'other';
  files.push({path:entry.path,change,folder,...(seen.kind==='unsafe'?{reason:seen.reason}:folder==='other'?{reason:'content' as const}:{})});
 }
 // Outside the candidate: the existing read-only primary capture against the task base, when HEAD still is the base.
 const targets=new Set(candidate.entries.map(e=>e.path));let outside:{checked:boolean;paths:string[];reason?:string};
 try{
  const head=(await codingGit(root,['rev-parse','--verify','HEAD^{commit}'])).stdout.toString('utf8').trim();
  if(head!==baseCommit)outside={checked:false,paths:[],reason:'The folder is on a different version than the task base; only the changed files were compared.'};
  else{const current=await captureCodingPrimary(root,baseCommit);outside={checked:true,paths:current.entries.map(e=>e.path).filter(p=>!targets.has(p))};}
 }catch{outside={checked:false,paths:[],reason:'The rest of the folder could not be compared; only the changed files were compared.'};}
 await assertCheckableFolder(root);
 const state=classifyFolder(files,outside);
 const count=(s:FolderFileState)=>files.filter(f=>f.folder===s).length;
 return {version:1,state,files:files.slice(0,FOLDER_CHECK_LIMITS.listedFiles),filesOmitted:Math.max(0,files.length-FOLDER_CHECK_LIMITS.listedFiles),
  applied:count('approved'),notApplied:count('base'),other:count('other'),
  outside:{checked:outside.checked,paths:outside.paths.slice(0,FOLDER_CHECK_LIMITS.listedOutside),pathsOmitted:Math.max(0,outside.paths.length-FOLDER_CHECK_LIMITS.listedOutside),...(outside.reason?{reason:outside.reason}:{})}};
}
