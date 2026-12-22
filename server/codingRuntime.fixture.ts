import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mock } from 'node:test';
const home=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'coding-runtime-')));
mock.module('node:os',{namedExports:{...os,homedir:()=>home},defaultExport:{...os,homedir:()=>home}});
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(new URL(`./${name}.ts`,import.meta.url).href,{namedExports});
export const controls = { providerCalls: 0, worktreeAdds: 0, patchEffects: 0, providerHold: undefined as (()=>Promise<void>)|undefined, beforeGit: undefined as ((args:string[])=>Promise<void>)|undefined, afterGit: undefined as ((cwd:string,args:string[])=>Promise<void>)|undefined, ramSample: undefined as (()=>Promise<void>)|undefined };
export const response = { patch:'diff --git a/src/new.js b/src/new.js\nnew file mode 100644\n--- /dev/null\n+++ b/src/new.js\n@@ -0,0 +1 @@\n+export const value = 2;\n' };
stub('supervisor',{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'}),withWorkspaceRecovery:async()=>{throw new Error('Recovery route is outside this migrated-product fixture');}});
stub('ramPolice',{sample:async()=>{await controls.ramSample?.();return {pressureLevel:'normal'};}});
stub('modelProvider',{localMlxProvider:{chat:async()=>{controls.providerCalls++;await controls.providerHold?.();return{text:response.patch,model:'fixture',runtime:'fixture'};}}});
const actualGit = await import('./codingGit.js');
stub('codingGit', { ...actualGit, runCodingGit: async (...args: Parameters<typeof actualGit.runCodingGit>) => {
 await controls.beforeGit?.(args[1]);
 if (args[1][0] === 'worktree' && args[1][1] === 'add') controls.worktreeAdds++;
 if (args[1][0] === 'apply' && !args[1].includes('--check')) controls.patchEffects++;
 const result=await actualGit.runCodingGit(...args);
 await controls.afterGit?.(args[0],args[1]);
 return result;
} });
export const coding=await import('./codingAgent.js');export const permissions=await import('./permissions.js');
export const config=await import('./config.js');export const sessions=await import('./agentSessions.js');
const exec=promisify(execFile);
export const git=async(repo:string,...args:string[])=>(await exec('/usr/bin/git',['-C',repo,'-c','user.name=fixture','-c','user.email=fixture@invalid',...args])).stdout.trim();
export async function fixture(){
 controls.providerCalls=0;controls.worktreeAdds=0;controls.patchEffects=0;controls.providerHold=undefined;controls.beforeGit=undefined;controls.afterGit=undefined;controls.ramSample=undefined;
 const root=await fs.mkdtemp(path.join(home,'data-'));await config.writeConfig({dataRoot:root,layoutVersion:1});
 const repo=await fs.mkdtemp(path.join(home,'repo-'));await fs.mkdir(path.join(repo,'src'));await fs.writeFile(path.join(repo,'src/base.txt'),'base\n');
 await git(repo,'init','-b','main');await git(repo,'add','.');await git(repo,'commit','-m','fixture');
 const project=await coding.registerProject({path:repo,allowedRoots:['src']});await permissions.grantProject({projectId:project.id,path:repo,allowedRoots:['src']});
 return{root,repo,project};
}

export function barrier(){let release!:()=>void;const promise=new Promise<void>(r=>{release=r;});return{promise,release};}
export async function runtimeState(root:string){const store=await sessions.validateAgentSessions(root);return store!.sessions[0];}
export async function stop(root:string){const owner=await sessions.openCodingAgentSessions(root);const s=await runtimeState(root);return owner.stop({sessionId:s.id,incarnation:s.incarnation});}
export { fs, path, home };
