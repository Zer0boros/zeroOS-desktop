/** Route orchestration only. Projects stores organization; Coding/PE retain all source authority. */
import {projects,ProjectStateConflict} from './projects.js';
import * as coding from './codingAgent.js';
import * as permissions from './permissions.js';
import {withProjectArchiveBoundary} from './projectArchiveBoundary.js';
import {dispatchCodingDirectoryReveal} from './codingDirectoryReveal.js';
import {readConfig} from './config.js';
import type {InputRef} from '../shared/contracts/conversationExperience.js';
export async function changeProjectSources(input:Record<string,unknown>){
 const root=(await readConfig()).dataRoot;
 const records=(await coding.listStatus()).projects;
 return projects.changeSources(input,async id=>{
  if((await readConfig()).dataRoot!==root)throw new Error('Source root changed.');
  const p=records.find(p=>p.id===id);if(!p||!(await permissions.authorize('coding.task.create',id)).allowed)throw new Error('Current folder grant is required before linking.');
  const inspected=await coding.inspectProject({path:p.realPath});if(inspected.realPath!==p.realPath||inspected.baseBranch!==p.baseBranch)throw new Error('Source repository changed.');
  return {label:p.name};
 });
}
export async function resolveProjectSource(input:InputRef):Promise<string|undefined>{
 const context=input.projectContext;if(!context||!context.selectedSourceIds.length)return undefined;
 if(context.selectedSourceIds.length!==1)throw new Error('Select one approved source.');
 const current=await projects.list(),p=current.projects.find(p=>p.id===context.projectId);
 if(!p||p.state!=='active'||current.revision!==context.projectRevision)throw new ProjectStateConflict('Project sources changed since Send. Send a new turn.');
 const source=p.sourceLinks?.find(l=>l.id===context.selectedSourceIds[0]);if(!source)throw new Error('Selected source was detached or is unavailable.');
 if(!(await permissions.authorize('coding.task.create',source.codingProjectId)).allowed)throw new Error('Current source grant is unavailable.');
 return source.codingProjectId;
}
export async function projectTargetOptions(projectId:string){
 const loaded=await projects.list(),p=loaded.projects.find(p=>p.id===projectId&&p.state==='active');if(!p)throw new Error('Project unavailable.');
 const catalog=(await coding.listStatus()).projects;
 const options=await Promise.all((p.sourceLinks??[]).map(async l=>{const code=catalog.find(c=>c.id===l.codingProjectId);return {...l,path:code?.realPath??'',allowedRoots:code?.allowedRoots??[],approved:!!code&&(await permissions.authorize('coding.task.create',l.codingProjectId)).allowed,primary:l.id===p.primarySourceId};}));
 return {projectId,revision:loaded.revision,options};
}

/** Explicit authenticated UI action. Fixed directory selection, never a file opener. */
export async function revealProjectDirectory(raw:Record<string,unknown>){
 const keys=['version','projectId','sourceId','expectedRevision','confirm'];
 if(raw.version!==1||raw.confirm!==true||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))throw Error('Explicit closed directory reveal request required.');
 const listed=await projects.list(),p=listed.projects.find(p=>p.id===raw.projectId&&p.state==='active');
 if(!p||listed.revision!==raw.expectedRevision)throw new ProjectStateConflict('Project revision changed.');
 const link=p.sourceLinks?.find(s=>s.id===raw.sourceId);if(!link)throw Error('Known source folder required.');
 const code=(await coding.listStatus()).projects.find(p=>p.id===link.codingProjectId);if(!code)throw Error('Known directory required.');
 const authority=permissions.projectAuthoritySignal(code.id);
 if(!(await permissions.authorize('coding.task.create',code.id)).allowed)throw Error('Current directory grant required.');
 const {codingRepositoryIdentity}=await import('./codingCandidate.js'),fs=await import('node:fs/promises');
 const before=await codingRepositoryIdentity(code.realPath),stat=await fs.lstat(code.realPath);
 if(!stat.isDirectory()||stat.isSymbolicLink()||await fs.realpath(code.realPath)!==code.realPath)throw Error('Directory identity is unsafe.');
 const checked=await coding.inspectProject({path:code.realPath},false);
 if(checked.realPath!==code.realPath||checked.baseBranch!==code.baseBranch)throw Error('Directory authority changed.');
 const {isDeepStrictEqual}=await import('node:util');
 if(!isDeepStrictEqual(before,await codingRepositoryIdentity(code.realPath)))throw Error('Directory identity changed.');
 return withProjectArchiveBoundary(async()=>{
  const current=await projects.list(),selected=current.projects.find(p=>p.id===raw.projectId&&p.state==='active');
  if(current.revision!==listed.revision||!selected?.sourceLinks?.some(s=>s.id===raw.sourceId&&s.codingProjectId===code.id))throw new ProjectStateConflict('Project source changed before Reveal.');
  return dispatchCodingDirectoryReveal(before,()=>authority.throwIfAborted());
 });
}
