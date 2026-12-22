/** Launcher-only fixed tool binding. HTTP and provider requests cannot configure
 * executables. Missing binding allows inert observation, never a fallback. */
import fs from 'node:fs/promises';
import {callerObject,callerRequire as must} from './callerContracts.js';
import {workspaceHash} from './codingWorkspaceForms.js';
import {parseImage} from './codingDjobForms.js';
import {verifyWorkspaceHelper} from './codingWorkspaceWrite.js';
import {resolveWorkspaceCheckProfile,type WorkspaceCheckTools} from './codingWorkspaceCheckSnapshot.js';
import {initializeWorkspaceRecoveryObserver} from './codingWorkspaceRecoveryObservation.js';
import {createCodingCallerBackend,type CallerProvider,type CodingCallerBackend,type CallerTools} from './codingCaller.js';
/** N106 A: no fixed-worker fallback. Until the Caller carries a per-request Coding role receipt (gate REV2 §5.1),
 * its inference stays closed: admission refuses with PROVIDER_UNAVAILABLE. No shipped launcher binds Caller tools. */
export const closedCallerProvider:CallerProvider={id:'coding-role-unbound',status:()=>({state:'stopped',runtime:'mlx-lm',model:'',loaded:false,
 reasoningAvailable:false,visionAvailable:false,imageAvailable:false,error:'The Coding model is not bound to the structured Caller.'})};
const backends=new Map<string,CodingCallerBackend>();
let binding:Promise<CallerTools>|undefined;
async function launcherTools(){
 const file=process.env.ZEROOS_CALLER_TOOLS_PATH,digest=process.env.ZEROOS_CALLER_TOOLS_SHA256;
 must(file&&digest&&/^[a-f0-9]{64}$/.test(digest),'CALLER_TOOLS_UNAVAILABLE');
 const stat=await fs.lstat(file);must(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=1048576,'CALLER_TOOLS_MANIFEST');const bytes=await fs.readFile(file);must(workspaceHash(bytes)===digest,'CALLER_TOOLS_BINDING');
 const value=callerObject(JSON.parse(bytes.toString('utf8')),['kind','version','writer','check']);must(value.kind==='zer0.caller-tools'&&value.version===1,'CALLER_TOOLS_VERSION');
 const writer=parseImage(value.writer),check=value.check as WorkspaceCheckTools;await verifyWorkspaceHelper(writer);await resolveWorkspaceCheckProfile(check,'typecheck');await resolveWorkspaceCheckProfile(check,'tests');await initializeWorkspaceRecoveryObserver(check.observer);return {writer,check};
}
export function existingCodingCallerBackend(root:string){return backends.get(root);}
export async function codingCallerBackend(root:string){
 let backend=backends.get(root);if(backend)return backend;
 binding??=launcherTools();const tools=await binding;backend=backends.get(root);if(!backend){backend=createCodingCallerBackend(root,closedCallerProvider,tools);backends.set(root,backend);}return backend;
}
