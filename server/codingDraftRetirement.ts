import fs from 'node:fs/promises';
import {constants,lstatSync,realpathSync,readFileSync,readSync,renameSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {runCodingGit as codingGit} from './codingGit.js';
import {codingRepositoryIdentity,captureCodingCandidate} from './codingCandidate.js';
import {effectiveCheckpointCommit} from './codingBuildCheckpoints.js';
import {sameDirectory,sameRepositoryObserved,stableIdentity} from './fsIdentity.js';
import {parseRootDataVolume,type RootDataVolume} from '../shared/contracts/fsIdentity.js';
import type {CodingCandidateGrant} from './agentSessionContracts.js';
import type {CodingTask,CodingProject} from './codingAgent.js';

type Item = {dev:number;ino:number;volume?:RootDataVolume};
export type PrivateDraftIdentity = {worktree:Item;admin:Item};
type DraftDisk = {worktree:Item|null;admin:Item|null;branch:string|null;checkpoint:string|null};
export type DraftRetirementProof = {id:string;projectId:string;record:string;repository:CodingCandidateGrant['repository'];disk:DraftDisk;emptyStoppedGrant?:string};
export type DraftRetirement = {version:1;root:Item&{path:string};access:string;conversationId:string;tasks:DraftRetirementProof[]};
export type MovedDraftProject = {id:string;path:string|null};
const taskPattern=/^task_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hex=/^[0-9a-f]{40,64}$/;
const refused=()=>new Error('ZER0 could not verify the private draft. Its remaining files were kept.');
export const retirementDigest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Bind the exceptional grant to the canonical source digest as well as the later retirement marker.
export const retirementRecord=(task:CodingTask|null,grant?:string)=>retirementDigest(grant===undefined?task:['empty-stopped',grant,task]);
const branchName=(id:string)=>'zeroos/task-'+id.slice(5,17);
const branchRef=(id:string)=>'refs/heads/'+branchName(id);
const checkpointRef=(id:string)=>'refs/zeroos/build-checkpoints/'+id;
const git=async(root:string,args:string[])=>(await codingGit(root,args)).stdout.toString('utf8').trim();
const stat=async(file:string)=>fs.lstat(file).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return null;throw e;});

const keys=(value:unknown,fields:string[],optional:string[]=[])=>{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>![...fields,...optional].includes(k))||fields.some(k=>!Object.hasOwn(value,k)))throw refused();
 return value as Record<string,unknown>;
};
const integral=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const cleanPath=(v:unknown)=>typeof v==='string'&&path.isAbsolute(v)&&path.resolve(v)===v;
function itemShape(raw:unknown,withPath=false){
 const i=keys(raw,withPath?['path','dev','ino']:['dev','ino'],['volume']);
 if(!integral(i.dev)||!integral(i.ino)||(withPath&&!cleanPath(i.path)))throw refused();
 if(i.volume!==undefined)parseRootDataVolume(i.volume);
}
export function validatePrivateDraftIdentity(raw:unknown){
 const v=keys(raw,['worktree','admin']);itemShape(v.worktree);itemShape(v.admin);
}
export function validateRetirementPlan(raw:unknown,access:string,conversationId:string):asserts raw is DraftRetirement{
 const p=keys(raw,['version','root','access','conversationId','tasks']);
 if(p.version!==1||p.access!==access||p.conversationId!==conversationId||!Array.isArray(p.tasks)||p.tasks.length>80)throw refused();
 itemShape(p.root,true);const seen=new Set<string>();
 for(const entry of p.tasks){
  const t=keys(entry,['id','projectId','record','repository','disk'],['emptyStoppedGrant']);
  if(typeof t.id!=='string'||!taskPattern.test(t.id)||seen.has(t.id)||typeof t.projectId!=='string'||!/^proj_[a-f0-9-]{36}$/.test(t.projectId)||typeof t.record!=='string'||!/^[a-f0-9]{64}$/.test(t.record))throw refused();
  seen.add(t.id);
  const repo=keys(t.repository,['path','device','inode','commonPath','commonDevice','commonInode'],['volume']);
  if(!cleanPath(repo.path)||!cleanPath(repo.commonPath)||['device','inode','commonDevice','commonInode'].some(k=>!integral(repo[k])))throw refused();
  if(repo.volume!==undefined)parseRootDataVolume(repo.volume);
  const disk=keys(t.disk,['worktree','admin','branch','checkpoint']);
  if((disk.worktree===null)!==(disk.admin===null))throw refused();
  if(t.emptyStoppedGrant!==undefined&&(typeof t.emptyStoppedGrant!=='string'||!/^[a-f0-9]{64}$/.test(t.emptyStoppedGrant)
   ||!disk.worktree||!disk.admin||!disk.branch||disk.checkpoint!==null))throw refused();
  if(disk.worktree!==null){itemShape(disk.worktree);itemShape(disk.admin);}
  for(const ref of [disk.branch,disk.checkpoint])if(ref!==null&&(typeof ref!=='string'||!hex.test(ref)))throw refused();
 }
}

async function observedDirectory(file:string):Promise<Item|null>{
 const s=await stat(file);if(!s)return null;
 if(!s.isDirectory()||s.isSymbolicLink()||await fs.realpath(file)!==file)throw refused();
 const {dev,ino,volume}=stableIdentity({path:file,dev:s.dev,ino:s.ino});
 return {dev,ino,...(volume?{volume}:{})};
}
export async function identifyCreatedDraft(work:string):Promise<PrivateDraftIdentity>{
 const [worktree,admin]=await Promise.all([observedDirectory(work),git(work,['rev-parse','--absolute-git-dir']).then(observedDirectory)]);
 if(!worktree||!admin)throw refused();
 return {worktree,admin};
}
async function controlText(file:string){
 const s=await stat(file);
 if(!s?.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>8192||await fs.realpath(file)!==file)throw refused();
 return (await fs.readFile(file,'utf8')).trimEnd();
}
async function taskRefs(repo:string,id:string){
 const heads=new Map<string,string>();
 for(const line of (await git(repo,['for-each-ref','--format=%(refname) %(objectname) %(symref)',branchRef(id),checkpointRef(id)])).split('\n').filter(Boolean)){
  const [name,commit,symbolic]=line.trim().split(/\s+/);if(![branchRef(id),checkpointRef(id)].includes(name)||!hex.test(commit)||symbolic)throw refused();
  heads.set(name,commit);
 }
 return {branch:heads.get(branchRef(id))??null,checkpoint:heads.get(checkpointRef(id))??null};
}
async function worktreeUsers(repo:string,id:string,privateTree:string){
 const listing=await git(repo,['worktree','list','--porcelain','-z']);
 for(const entry of listing.split('\0\0')){
  const fields=entry.split('\0');
  if(fields.includes('branch '+branchRef(id))&&!fields.includes('worktree '+privateTree))throw refused();
 }
}
async function graph(project:CodingProject,repository:DraftRetirementProof['repository'],moved?:MovedDraftProject){
 if(repository.path!==project.realPath)throw refused();
 const isMoved=moved?.id===project.id;
 const repo=isMoved?moved.path:project.realPath;
 if(!repo||!path.isAbsolute(repo))throw refused();
 const now=await codingRepositoryIdentity(repo);
 if(!isMoved){
  if(!sameRepositoryObserved(repository,now))throw refused();
 }else if(repository.commonPath!==path.join(repository.path,'.git')||now.commonPath!==path.join(now.path,'.git')
  ||!sameDirectory({dev:repository.device,ino:repository.inode,volume:repository.volume},{dev:now.device,ino:now.inode})
  ||!sameDirectory({dev:repository.commonDevice,ino:repository.commonInode,volume:repository.volume},{dev:now.commonDevice,ino:now.commonInode}))throw refused();
 return {repo,common:now.commonPath};
}

/** Intra-operation proof at the final effect boundary. Stable persisted identities above
 * survive a remount. These current-mount identities also detect a swap during an async Git read. */
function entryStamp(file:string):string|null {
 const info=lstatSync(file,{throwIfNoEntry:false});
 if(!info)return null;
 if(info.isSymbolicLink()||realpathSync(file)!==file)throw refused();
 if(info.isDirectory())return 'directory '+info.dev+' '+info.ino;
 if(!info.isFile()||info.nlink!==1||info.size>8192)throw refused();
 return 'control '+info.dev+' '+info.ino+' '+readFileSync(file,'utf8');
}
function currentMountFence(repo:string,common:string,work:string,admin:string,repository:DraftRetirementProof['repository'],tree:Item|null,registration:Item|null){
 const bound=[[repo,{dev:repository.device,ino:repository.inode,volume:repository.volume}],
  [common,{dev:repository.commonDevice,ino:repository.commonInode,volume:repository.volume}],[work,tree],[admin,registration]] as const;
 for(const [location,expected] of bound){
  const now=lstatSync(location,{throwIfNoEntry:false});
  if(expected?(!now?.isDirectory()||!sameDirectory(expected,now)):!!now)throw refused();
 }
 const paths=[repo,common,path.join(repo,'.git'),path.dirname(work),work,path.join(work,'.git'),path.dirname(admin),admin,
  path.join(admin,'gitdir'),path.join(admin,'HEAD'),path.join(admin,'commondir')];
 const recorded=paths.map(file=>[file,entryStamp(file)] as const);
 return ()=>{for(const [file,old] of recorded)if(entryStamp(file)!==old)throw refused();};
}

async function diskObservation(project:CodingProject,repository:DraftRetirementProof['repository'],id:string,privateRoot:string,moved?:MovedDraftProject){
 if(!taskPattern.test(id))throw refused();
 const {repo,common}=await graph(project,repository,moved);
 const work=path.join(privateRoot,id),admin=path.join(common,'worktrees',id);
 const oldAdmin=path.join(repository.commonPath,'worktrees',id);
 const [worktree,registration,refs]=await Promise.all([observedDirectory(work),observedDirectory(admin),taskRefs(repo,id)]);
 // Git selects another admin name when the original is occupied. Unknown registrations cannot be retired by path alone.
 if(worktree){
  const ptr=await controlText(path.join(work,'.git'));
  if(ptr!=='gitdir: '+admin&&ptr!=='gitdir: '+oldAdmin)throw refused();
  if(!registration)throw refused();
 }
 if(registration){
  if(await controlText(path.join(admin,'gitdir'))!==path.join(work,'.git')
   ||await controlText(path.join(admin,'HEAD'))!=='ref: '+branchRef(id)
   ||await controlText(path.join(admin,'commondir'))!=='../..')throw refused();
 }
 const mountFence=currentMountFence(repo,common,work,admin,repository,worktree,registration);
 await worktreeUsers(repo,id,work);mountFence();
 return {mountFence,work,admin,oldAdmin,repo,observed:{worktree,admin:registration,...refs}};
}

export async function captureDraftRetirement(task:CodingTask,project:CodingProject,grant:CodingCandidateGrant,privateRoot:string):Promise<DraftRetirementProof>{
 if(grant.taskId!==task.id||grant.projectId!==project.id||grant.projectPath!==project.path
  ||grant.worktreePath!==path.join(privateRoot,task.id)||task.worktreePath&&task.worktreePath!==grant.worktreePath
  ||task.branch&&task.branch!==branchName(task.id))throw refused();
 const {observed}=await diskObservation(project,grant.repository,task.id,privateRoot);
 if(!!observed.worktree!==!!task.worktreePath||!!observed.admin!==!!observed.worktree
  ||observed.branch!==null&&observed.branch!==task.baseCommit||observed.worktree&&!observed.branch)throw refused();
 if(observed.worktree&&observed.admin){
  if(task.privateDraftIdentity){
   if(!sameDirectory(task.privateDraftIdentity.worktree,observed.worktree)||!sameDirectory(task.privateDraftIdentity.admin,observed.admin))throw refused();
  }else{
   // Older writers recorded the reciprocal Git registration and canonical payload but no directory identity.
   // Never claim a legacy draft with unexplained bytes. Capture includes ignored and untracked entries.
   if(!task.baseCommit||!task.worktreePath)throw refused();
   const actual=await captureCodingCandidate(task.worktreePath,task.baseCommit,undefined,true);
   if(task.binding?actual.fingerprint!==task.binding.candidate.fingerprint||actual.review!==task.binding.candidate.review
    :typeof task.diff==='string'?actual.review!==task.diff:actual.entries.length!==0)throw refused();
  }
 }
 const recorded=new Set(task.build?.steps.map(step=>effectiveCheckpointCommit(task.build!,step.n,task.stepCheckpoints)).filter(Boolean));
 if(observed.checkpoint&&!recorded.has(observed.checkpoint))throw refused();
 return {id:task.id,projectId:project.id,record:retirementDigest(task),repository:grant.repository,disk:observed};
}

function matchItem(expected:Item|null,current:Item|null,partial:boolean){
 return current?!!expected&&sameDirectory(expected,current):!expected||partial;
}
export async function verifyRetirementDisk(item:DraftRetirementProof,project:CodingProject,privateRoot:string,moved:MovedDraftProject|undefined,partial:boolean){
 const state=await diskObservation(project,item.repository,item.id,privateRoot,moved),o=state.observed,e=item.disk;
 if(!matchItem(e.worktree,o.worktree,partial)||!matchItem(e.admin,o.admin,partial)
  ||o.branch!==e.branch&&!(partial&&o.branch===null)||o.checkpoint!==e.checkpoint&&!(partial&&o.checkpoint===null))throw refused();
 return state;
}

export async function checkEmptyStoppedDisk(item:DraftRetirementProof,state:Awaited<ReturnType<typeof verifyRetirementDisk>>,guard:()=>void){
 if(!item.emptyStoppedGrant||!state.observed.worktree)return;
 const boundary=()=>{guard();state.mountFence();};
 if(!item.disk.branch)throw refused();
 const candidate=await captureCodingCandidate(state.work,item.disk.branch,async()=>boundary(),true);
 boundary();
 if(candidate.entries.length||candidate.review)throw refused();
}

export async function retireDraftDisk(item:DraftRetirementProof,project:CodingProject,privateRoot:string,moved:MovedDraftProject|undefined,guard:()=>void,signal:AbortSignal,afterDiskCheck?:()=>Promise<void>){
 const verify=async()=>{guard();const state=await verifyRetirementDisk(item,project,privateRoot,moved,true);guard();return state;};
 let state=await verify();
 if(state.observed.worktree&&state.admin!==state.oldAdmin&&await controlText(path.join(state.work,'.git'))==='gitdir: '+state.oldAdmin){
  // Stage outside the candidate. If the caller disappears before publication, a future
  // attempt can start afresh without mistaking our control bytes for a draft file.
  const file=path.join(state.work,'.git'),tmp=path.join(privateRoot,'.git.retire-'+randomUUID());
  const pointer=Buffer.from('gitdir: '+state.admin+'\n');
  await afterDiskCheck?.();guard();state.mountFence();
  if(pointer.length>8192||lstatSync(privateRoot).dev!==state.observed.worktree.dev)throw refused();
  const handle=await fs.open(tmp,'wx+',0o600);
  try{
   const identity=await handle.stat();
   const sameTemporary=(expected:Buffer)=>{
    const current=lstatSync(tmp,{throwIfNoEntry:false});
    if(!current?.isFile()||current.nlink!==1||current.dev!==identity.dev||current.ino!==identity.ino
     ||current.mode!==identity.mode||current.size!==expected.length)return false;
    const content=Buffer.alloc(expected.length);
    return readSync(handle.fd,content,0,content.length,0)===content.length&&content.equals(expected);
   };
   let expected:Buffer=Buffer.alloc(0);
   try{
    guard();state.mountFence();if(!sameTemporary(expected))throw refused();
    await handle.writeFile(pointer);expected=pointer;guard();await handle.sync();
    const current=await verify();guard();state.mountFence();current.mountFence();
    if(!sameTemporary(expected))throw refused();
    renameSync(tmp,file);
   }catch(error){
    if(!signal.aborted){
     guard();state.mountFence();if(sameTemporary(expected))unlinkSync(tmp);
    }
    throw error;
   }
  }finally{await handle.close();}
 }
 state=await verify();
 if(state.observed.worktree&&state.admin!==state.oldAdmin){
  // The rename crosses these two private directories. After an interrupted publish,
  // retry the directory flushes before letting Git remove the linked tree.
  for(const dir of [state.work,privateRoot]){
   guard();state.mountFence();
   const directory=await fs.open(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
   try{
    const opened=await directory.stat();guard();state.mountFence();
    const current=lstatSync(dir);
    if(current.dev!==opened.dev||current.ino!==opened.ino)throw refused();
    await directory.sync();
   }finally{await directory.close();}
  }
 }
 if(state.observed.admin){
  await afterDiskCheck?.();guard();state.mountFence();
  // Ordinary Git removal also removes untracked ignored files. The physical candidate
  // inventory checks these too, after the final awaitable caller checkpoint.
  await checkEmptyStoppedDisk(item,state,guard);
  guard();state.mountFence();
  await codingGit(state.repo,['worktree','remove',...(item.emptyStoppedGrant?[]:['--force']),state.work],45_000,8192,signal);
 }
 state=await verify();
 if(state.observed.worktree||state.observed.admin)throw refused();
 for(const [ref,expected] of [[branchRef(item.id),state.observed.branch],[checkpointRef(item.id),state.observed.checkpoint]] as const){
  if(expected){const current=await verify();guard();current.mountFence();await codingGit(state.repo,['update-ref','--no-deref','-d',ref,expected],45_000,8192,signal);}
 }
 const complete=(await verify()).observed;
 if(complete.worktree||complete.admin||complete.branch||complete.checkpoint)throw refused();
}
