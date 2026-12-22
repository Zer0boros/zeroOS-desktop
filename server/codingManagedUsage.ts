/** Read-only accounting helper; Coding holds the control lease. No retained index. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {qualificationConfigurationDirectory} from './qualification.js';
import {codingRepositoryIdentity} from './codingCandidate.js';
import {runCodingGit as codingGit} from './codingGit.js';
import {canonicalDirectory} from './codingBuildProject.js';
import {managedHeadroom,type ManagedArea} from '../shared/contracts/managedCoding.js';
import {sameDirectory} from './fsIdentity.js';
export type ManagedUsage={bytes:number;locations:number;incomplete:string[];worktrees:{path:string;bytes:number}[];byLocation:{path:string;bytes:number}[]};
/** Bound each visit and the final validation step, before any new filesystem work. */
export function assertManagedUsageStep(steps: number, startedAt: number) {
  if (steps > 1_000_000) throw new Error('The storage check reached its 1,000,000-step limit. For a new chat, choose a smaller working location in Settings.');
  if (performance.now() - startedAt > 10_000) throw new Error('The storage check took longer than 10 seconds. Try again when the Mac is less busy.');
}
export async function measureManagedUsage(area:ManagedArea,primaries:string[],capture=false):Promise<ManagedUsage>{
 const start=performance.now();let entries=0;const seen=new Set<string>();
 const check = () => assertManagedUsageStep(++entries, start);
 const walk=async(location:string,unrepresentable=false):Promise<number>=>{
  check();const stat=await fs.lstat(location);if(!unrepresentable&&(stat.isSymbolicLink()||!stat.isDirectory()&&!stat.isFile()))throw new Error("Usage couldn't be measured: unsafe entry.");
  const key=`${stat.dev}:${stat.ino}`;if(seen.has(key))return 0;seen.add(key);
  let bytes=stat.size;if(stat.isDirectory()){for(const name of await fs.readdir(location))bytes+=await walk(path.join(location,name),unrepresentable);}
  const after=await fs.lstat(location);if(after.dev!==stat.dev||after.ino!==stat.ino||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw new Error("Usage couldn't be measured: source changed.");return bytes;
 };
 const identity=await canonicalDirectory(area.path);if(!sameDirectory(area,identity))throw new Error('Managed area identity changed.');
 const names=await fs.readdir(area.path),usage:ManagedUsage={bytes:0,locations:0,incomplete:[],worktrees:[],byLocation:[]};
 for(const name of names){const location=path.join(area.path,name);if(capture&&!primaries.includes(location)){usage.incomplete.push(location);continue;}const bytes=await walk(location);usage.bytes+=bytes;usage.byLocation.push({path:location,bytes});if(primaries.includes(location))usage.locations++;else usage.incomplete.push(location);}
 for(const primary of primaries){
  if(!names.includes(path.basename(primary)))continue;
  const {stdout}=await codingGit(primary,['worktree','list','--porcelain','-z']);
  for(const field of stdout.toString('utf8').split('\0'))if(field.startsWith('worktree ')){
   const target=field.slice(9);if(target===primary)continue;
   if(path.dirname(target)!==path.join(qualificationConfigurationDirectory(),'coding-worktrees')||!/^task_[a-f0-9-]{36}$/.test(path.basename(target)))throw new Error("Usage couldn't be measured: unowned worktree path.");
   await canonicalDirectory(target);const primaryIdentity=await codingRepositoryIdentity(primary),targetIdentity=await codingRepositoryIdentity(target);if(targetIdentity.commonPath!==primaryIdentity.commonPath||targetIdentity.commonDevice!==primaryIdentity.commonDevice||targetIdentity.commonInode!==primaryIdentity.commonInode)throw new Error("Usage couldn't be measured: changed worktree identity.");const bytes=await walk(target,capture);usage.worktrees.push({path:target,bytes});usage.bytes+=bytes;
  }
 }
 check();const after=await canonicalDirectory(area.path);if(!sameDirectory(area,after))throw new Error('Managed area changed during usage measurement.');
 usage.byLocation.sort((a,b)=>b.bytes-a.bytes);return usage;
}
export class ManagedCapacityRefusal extends Error{constructor(readonly usage:ManagedUsage,readonly area:ManagedArea,readonly canRaise:boolean){super('Workspace space is full. No files were deleted; send a new turn after resolving capacity.');}}
export async function checkManagedCapacity(area:ManagedArea,primaries:string[],newLocation:boolean){
 const usage=await measureManagedUsage(area,primaries),volume=await (await import('./dataRoot.js')).readUsage(area.path);if(!volume)throw new Error("Usage couldn't be measured: volume unavailable.");
 if(usage.bytes+managedHeadroom>area.limits.budgetBytes||volume.freeBytes-managedHeadroom<area.limits.freeFloorBytes||newLocation&&usage.locations>=area.limits.maxLocations)throw new ManagedCapacityRefusal(usage,area,usage.bytes+managedHeadroom>area.limits.budgetBytes&&volume.freeBytes-managedHeadroom>=area.limits.freeFloorBytes&&(!newLocation||usage.locations<area.limits.maxLocations)&&volume.freeBytes-area.limits.freeFloorBytes>=usage.bytes+managedHeadroom);
 return usage;
}
