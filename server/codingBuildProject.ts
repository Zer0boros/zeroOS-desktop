import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {runCodingGit as codingGit,codingGitWithIndex} from './codingGit.js';
import {assertCodingPrimaryIndex,selectCodingCandidateFiles,assertCodingPrimaryClean,candidateBetweenSeedFiles,captureCodingPrimary,codingCandidateContentDigest,codingRepositoryIdentity,persistedCodingCandidate,type CodingCandidate} from './codingCandidate.js';

type Checkpoint=()=>Promise<void>;
export const BUILD_SCAFFOLD_README = '# App\n\nCreated by ZER0 Build.\n';
const identity=['-c','user.name=ZER0','-c','user.email=zer0@localhost','-c','commit.gpgSign=false'];
const blocked=new Set(['.git','node_modules','.zeroos-backups','.env','.ssh','.gnupg','Library']);
const within=(root:string,value:string)=>{const rel=path.relative(root,value);return rel===''||(!rel.startsWith('..')&&!path.isAbsolute(rel));};
const git=async(root:string,args:string[])=>(await codingGit(root,args)).stdout.toString('utf8').trim();
export class BuildProjectEffectError extends Error {
  constructor(readonly projectPath:string,readonly phase:string,readonly commit:string|undefined,cause:unknown){
    super(`Build project partial state at ${phase}: ${cause instanceof Error?cause.message:String(cause)}${commit?`; local commit ${commit} exists`:''}`,{cause});
  }
}
export async function canonicalDirectory(directory:string){
  if(!path.isAbsolute(directory)||await fs.realpath(directory)!==directory)throw new Error('Build destination must be an existing canonical absolute directory.');
  let current=path.parse(directory).root;
  for(const part of directory.slice(current.length).split(path.sep).filter(Boolean)){
    current=path.join(current,part);const s=await fs.lstat(current);
    if(!s.isDirectory()||s.isSymbolicLink()||blocked.has(part))throw new Error('Build destination enters a blocked or noncanonical location.');
  }
  const s=await fs.stat(directory);return {dev:s.dev,ino:s.ino};
}
async function unchangedDirectory(directory:string,expected:{dev:number;ino:number}){
  const value=await canonicalDirectory(directory);if(value.dev!==expected.dev||value.ino!==expected.ino)throw new Error('Build directory identity changed.');
}
/** Called only inside authenticated Owner creation control; grants remain Coding/PE-owned. */
export async function createBuildProject(input:{destination:string;name:string;dataRoot:string;checkpoint?:Checkpoint}){
  if(!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,99}$/.test(input.name)||input.name.endsWith('.')||blocked.has(input.name))throw new Error('Invalid Build child name.');
  const parent=await canonicalDirectory(input.destination),root=path.join(input.destination,input.name);
  const data=await fs.realpath(input.dataRoot).catch(()=>path.resolve(input.dataRoot));
  const home=await fs.realpath(os.homedir());
  if(root===home||root==='/'||within(root,data)||within(data,root))throw new Error('Build project overlaps a blocked data root.');
  await input.checkpoint?.();await unchangedDirectory(input.destination,parent);
  // EEXIST is deliberately returned without claiming ownership of any existing path.
  await fs.mkdir(root,{mode:0o700});let phase='directory-created';let commit:string|undefined;
  try{
    const own=await canonicalDirectory(root);
    const check=async()=>{await input.checkpoint?.();await unchangedDirectory(input.destination,parent);await unchangedDirectory(root,own);};
    await check();await git(root,['--git-dir',path.join(root,'.git'),'init','--template=','-b','main']);phase='git-initialized';
    await check();await fs.mkdir(path.join(root,'app'),{mode:0o755});
    await fs.writeFile(path.join(root,'app/README.md'),BUILD_SCAFFOLD_README,{flag:'wx',mode:0o644});phase='scaffold-created';
    await check();
    const blob=await git(root,['hash-object','-w','--no-filters','--','app/README.md']);
    await git(root,['update-index','--add','--cacheinfo',`100644,${blob},app/README.md`]);
    const tree=await git(root,['write-tree']);
    commit=await git(root,[...identity,'commit-tree',tree,'-m','ZER0 Build initial scaffold']);phase='scaffold-commit-created';
    await check();await git(root,['update-ref','refs/heads/main',commit,'0'.repeat(commit.length)]);phase='initialized';
    await assertCodingPrimaryClean(root,commit);const repository=await codingRepositoryIdentity(root);await check();
    return {path:root,initialCommit:commit,repository};
  }catch(error){throw new BuildProjectEffectError(root,phase,commit,error);}
}

/** Caller has applied the exact human-approved candidate and verified created-project provenance. */
type VersionInput = {root:string;baseCommit:string;candidate:CodingCandidate;checkpoint?:Checkpoint;fence?:()=>void};
export async function saveBuildProjectVersion(input:VersionInput){
  return publishVersion(input,false);
}
async function publishVersion(input:VersionInput,inverseOnly:boolean){
  const {root,baseCommit}=input,candidate=persistedCodingCandidate(input.candidate);
  if(!/^[a-f0-9]{40,64}$/.test(baseCommit))throw new Error('Full saved-version base required.');
  const repository=await codingRepositoryIdentity(root),branch=await git(root,['symbolic-ref','HEAD']);
  if(!branch.startsWith('refs/heads/'))throw new Error('Saved version requires a named branch.');
  const baseTree=await git(root,['rev-parse',`${baseCommit}^{tree}`]);
  const verify=async()=>{
    await input.checkpoint?.();
    if(JSON.stringify(await codingRepositoryIdentity(root))!==JSON.stringify(repository)||await git(root,['symbolic-ref','HEAD'])!==branch||await git(root,['rev-parse','HEAD'])!==baseCommit)throw new Error('Saved-version repository/base changed.');
    if(await git(root,['write-tree'])!==baseTree)throw new Error('Saved version refuses unrelated staged changes.');
    const working=await captureCodingPrimary(root,baseCommit);
    // The temporary index starts at baseCommit and receives only candidate paths.
    // Unrelated working files never enter this commit. Keep normal Apply strict.
    if(inverseOnly){
      const changed=new Set(working.entries.map(entry=>entry.path));
      if(candidate.entries.some(entry=>!changed.has(entry.path))) throw new Error('Saved version differs from approved inverse.');
    }
    const current=inverseOnly ? selectCodingCandidateFiles(working,candidate.entries.map(e=>e.path)) : working;
    if(codingCandidateContentDigest(current)!==codingCandidateContentDigest(candidate)||current.review!==candidate.review)throw new Error('Saved version differs from approved complete candidate.');
  };
  await verify();input.fence?.();const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-save-version-'));let phase='preparing-version';let commit:string|undefined;
  try{
    const index=path.join(temporary,'index');
    const indexed=async(args:string[])=>{input.fence?.();return (await codingGitWithIndex(root,args,index)).stdout.toString('utf8').trim();};
    await indexed(['read-tree',baseCommit]);
    for(const entry of candidate.entries){
      await input.checkpoint?.();
      if(!entry.after){await indexed(['update-index','--force-remove','--',entry.path]);continue;}
      const blobFile=path.join(temporary,'blob');input.fence?.();await fs.writeFile(blobFile,entry.after.text,{mode:0o600});
      input.fence?.();const blob=await git(root,['hash-object','-w','--no-filters','--',blobFile]);
      await indexed(['update-index','--add','--cacheinfo',`${entry.after.mode},${blob},${entry.path}`]);
    }
    const tree=await indexed(['write-tree']);await verify();
    input.fence?.();commit=await git(root,[...identity,'commit-tree',tree,'-p',baseCommit,'-m','ZER0 Build saved version']);phase='commit-created';
    await verify();input.fence?.();await git(root,['update-ref',branch,commit,baseCommit]);phase='head-updated';
    // A committed version is never retried. Failure here reports the actual commit.
    if(await git(root,['write-tree'])!==baseTree)throw new Error('Primary index changed after version publication.');
    if(input.fence){if(JSON.stringify(await codingRepositoryIdentity(root))!==JSON.stringify(repository)||await git(root,['symbolic-ref','HEAD'])!==branch||await git(root,['rev-parse','HEAD'])!==commit)throw new Error('Published version identity changed.');if(await git(root,['write-tree'])!==baseTree)throw new Error('Primary index changed before version publication.');}
    input.fence?.();await git(root,['read-tree',commit]);phase='index-updated';
    if(inverseOnly){
      await assertCodingPrimaryIndex(root,commit);
      const paths=new Set(candidate.entries.map(e=>e.path));
      if((await captureCodingPrimary(root,commit)).entries.some(e=>paths.has(e.path))) throw new Error('An undone path changed.');
    }else await assertCodingPrimaryClean(root,commit);
    input.fence?.();
    return {commit,parent:baseCommit,tree};
  }catch(error){throw new BuildProjectEffectError(root,phase,commit,error);}
  finally{await fs.rm(temporary,{recursive:true,force:true}).catch(error=>Promise.reject(new BuildProjectEffectError(root,`${phase}:private-index-cleanup-failed`,commit,error)));}
}

/** B16 Undo Apply: the exact inverse (after -> before) of an applied candidate. Its after-images are the
 * pre-Apply snapshot: the bound candidate's before-images, persisted before Apply and verified byte-exact
 * against the folder by Apply's own before-image check. Paths are exactly the applied paths. */
export function invertCodingCandidate(input:CodingCandidate,paths?:readonly string[]):CodingCandidate{
  const candidate=persistedCodingCandidate(input),only=paths?new Set(paths):null;
  // B16 follow-up: `paths` restricts the inverse to the still-applied paths of an interrupted Undo (resume).
  const entries=only?candidate.entries.filter(entry=>only.has(entry.path)):candidate.entries;
  if(only&&(entries.length!==only.size||!entries.length))throw new Error('Undo inverse paths are not applied paths.');
  const side=(key:'before'|'after')=>entries.flatMap(entry=>{const image=entry[key];return image?[{path:entry.path,mode:image.mode,text:image.text}]:[];});
  const inverse=candidateBetweenSeedFiles(side('after'),side('before'));
  if(inverse.entries.length!==entries.length)throw new Error('Undo inverse is not exact.');
  return inverse;
}

/** B16 Undo API on saveBuildProjectVersion. The caller has applied invertCodingCandidate(applied) to the
 * primary (explicit owner control only). This records the undo as a new local version on top of the saved
 * one: history is never reset or rewritten, and the new tree must equal the pre-Apply version's tree. */
export async function saveBuildProjectUndoVersion(input:{root:string;saved:{commit:string;parent:string;tree:string};applied:CodingCandidate;checkpoint?:Checkpoint;fence?:()=>void}){
  const {root,saved}=input;
  for(const value of [saved.commit,saved.parent,saved.tree])if(!/^[a-f0-9]{40,64}$/.test(value))throw new Error('Full saved-version identity required for Undo.');
  if(await git(root,['rev-parse',`${saved.commit}^{tree}`])!==saved.tree||await git(root,['rev-parse',`${saved.commit}^1`])!==saved.parent)throw new Error('Saved version identity changed; Undo refused.');
  const preApplyTree=await git(root,['rev-parse',`${saved.parent}^{tree}`]);
  const version=await publishVersion({root,baseCommit:saved.commit,candidate:invertCodingCandidate(input.applied),checkpoint:input.checkpoint,fence:input.fence},true);
  if(version.tree!==preApplyTree)throw new BuildProjectEffectError(root,'undo-tree-mismatch',version.commit,new Error('Undo version differs from the pre-Apply version.'));
  return version;
}
