/** Closed synthetic WRITE history for CHECK conflict/re-confirm regressions.
 * No WRITE helper is launched and no live file is changed. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseCodingStore } from './codingAgent.ts';
import { rootIdentity } from './lifecycleStoreIO.ts';
import { workspaceHash, recoverySourceObjects, type WorkspaceFields, type WorkspaceRecoveryFields, type WorkspaceRecoveryDecision } from './codingWorkspaceForms.ts';
import { validateWorkspaceRecoveryBindings } from './codingWorkspaceRecovery.ts';
const id=(prefix:string)=>prefix+'_'+randomUUID();
export async function seedRepairWrite(root:string,scope:'same'|'nested'|'unrelated',disposition:'none'|'isolate'|'resolved') {
 const file=path.join(root,'coding/store.json'),store=parseCodingStore(JSON.parse(await fs.readFile(file,'utf8'))) as ReturnType<typeof parseCodingStore>&WorkspaceFields&WorkspaceRecoveryFields;
 const checkWs=store.workspaces.find(w=>w.id===store.caller!.checkJobs[0].workspaceId)!;
 let workspace=checkWs;
 if(scope!=='same'){const folder=scope==='nested'?path.join(checkWs.root.path,'nested-repair'):root+'-unrelated-write';await fs.mkdir(folder,{recursive:true});workspace={id:id('ws'),root:await rootIdentity(folder),registeredAt:1};store.workspaces.push(workspace);}
 const turnId=id('wu'),threadId=id('wt'),writeId=id('ww');
 store.threads.push({id:threadId,workspaceId:workspace.id,revision:1,turns:[{id:turnId,idempotencyId:'repair-write',requestText:'synthetic intended WRITE incident',requestSha:workspaceHash('synthetic intended WRITE incident'),sessionId:null,state:'unknown'}]});
 const text='Synthetic new WRITE content that was never published to the workspace',sha=workspaceHash(text),relative='coding/tasks/workspace-artifacts/'+sha;
 if(!store.artifacts.some(a=>a.sha256===sha)){await fs.writeFile(path.join(root,relative),text);store.artifacts.push({sha256:sha,relative,bytes:Buffer.byteLength(text),kind:'new',allocation:{turnId,state:'reserved'}});}
 store.writes.push({id:writeId,turnId,callId:id('ac'),op:'create',relative:'never-created.txt',root:workspace.root,parent:workspace.root.path,expected:{absent:true},newSha256:sha,handoff:path.join(workspace.root.path,'.zer0-'+writeId.slice(3)),prepared:null,helper:null,state:'intended',observed:null,dispositions:[]});
 store.reservations.push({workspaceId:workspace.id,turnId,writeIds:[writeId],state:'active'});
 const original=store.recoverySlots[0];store.recoverySlots.push({...structuredClone(original),turnId,claims:[{writeId}],fulfilments:[]});
 const facts=[JSON.stringify(['group',original.producer.pgid,'empty']),JSON.stringify(['producer',0,'absent',original.producer.pid,original.producer.sec,original.producer.usec]),JSON.stringify(['artifact',0,'file',...(await fs.stat(path.join(root,relative)).then(s=>[s.dev,s.ino])),Buffer.byteLength(text),sha])];
 const sources=recoverySourceObjects(store,turnId,workspaceHash('null'));
 const decision=(action:WorkspaceRecoveryDecision['action'],at:number):WorkspaceRecoveryDecision=>{const bound=action==='keep_workspace_isolated'?facts:[...facts,JSON.stringify(['root',0,workspace.root.dev,workspace.root.ino]),JSON.stringify(['target',0,'absent']),JSON.stringify(['handoff',0,'absent']),JSON.stringify(['dirs',0,'']),JSON.stringify(['publication',0,'not_authorized'])];return {idempotencyId:action+'-'+turnId,turnId,action,principal:'local-owner',at,reason:action==='keep_workspace_isolated'?'Owner kept workspace isolated':'Owner confirmed verified current files',publisher:original.producer,sources,facts:bound,evidenceSha:workspaceHash(JSON.stringify(bound)),retainedBytes:0};};
 if(disposition!=='none')store.resolutions.push(decision('keep_workspace_isolated',2));
 if(disposition==='resolved')store.resolutions.push(decision('continue_from_verified_current_files',3));
 parseCodingStore(store);await validateWorkspaceRecoveryBindings(root,store);await fs.writeFile(file,JSON.stringify(store,null,2)+'\n');return {workspace,turnId,writeId,rawWrite:store.writes.at(-1)!,decisions:store.resolutions.filter(d=>d.turnId===turnId)};
}
