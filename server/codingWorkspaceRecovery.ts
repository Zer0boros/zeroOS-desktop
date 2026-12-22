import { assertNoThreadExpiry } from './codingWorkspaceExpiryForms.js';
/** Incident-only read/confirm. Existing Coding/PE/Supervisor remain the owners. */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import * as coding from './codingAgent.js';
import * as permissions from './permissions.js';
import { rootIdentity } from './lifecycleStoreIO.js';
import { validateCallerAgentSessions } from './agentSessions.js';
import { assertWorkspaceRootAllowed } from './codingWorkspaceAuthority.js';
import { inspectPreviousSession } from './stateIntegrity.js';
import { observeWorkspaceIdentities, workspaceKernelAbsent, workspaceRecoveryProducer } from './codingWorkspaceRecoveryObservation.js';
import { effectiveWorkspaceDisposition, workspaceRecoveryCompleted, recoverySourceObjects, recoveryFact, isWorkspaceStoreTempSuffix, workspaceArtifactFulfilled, workspaceHash, WORKSPACE_LIMITS, type WorkspaceRecoveryDecision, type WorkspaceRecoverySources, type WorkspaceRecoveryAction, type WorkspaceFields, type WorkspaceRecoveryFields, type WorkspaceProcessIdentity } from './codingWorkspaceForms.js';
type Store = WorkspaceFields & WorkspaceRecoveryFields;
type Evidence = { sources:WorkspaceRecoverySources;facts:string[];retainedBytes:number;actions:WorkspaceRecoveryAction[]; authority:string };
type Ticket = { root:Awaited<ReturnType<typeof rootIdentity>>;turnId:string;session:string;expires:number;generation:string; evidence:Evidence };
const tickets=new Map<string,Ticket>();
const durable=new Set<string>();
let durabilityPrimed=false;
const decisionKey=(d:WorkspaceRecoveryDecision)=>workspaceHash(JSON.stringify(d));
export function workspaceRecoveryDecisionDurable(d:WorkspaceRecoveryDecision) {return !coding.workspaceRecoveryOwnerFailed()&&durable.has(decisionKey(d));}
export function noteWorkspaceRecoveryDurable(d:WorkspaceRecoveryDecision) {durable.add(decisionKey(d));}
/** Prime the exact current-root decisions before Supervisor dirties its clean
 * marker. A clean marker for a different root never blesses an unsealed record. */
export async function primeWorkspaceRecoveryDurability(root:string) {
 if(durabilityPrimed)return;durabilityPrimed=true;
 if((await inspectPreviousSession()).kind!=='clean')return;
 const store=await coding.readCodingWorkspaceStore(root).catch(error=>{if(String(error).includes('not_activated'))return undefined;throw error;});
 for(const d of store?.resolutions??[])noteWorkspaceRecoveryDurable(d);
}
export async function assertWorkspaceRecoveryDurable(d:WorkspaceRecoveryDecision) {
 if(coding.workspaceRecoveryOwnerFailed())throw new Error('OWNER_REOPEN_REQUIRED');
 if(!durable.has(decisionKey(d)))throw new Error('RECOVERY_CONFIRM_RETRY_REQUIRED: explicit matching-byte confirmation is required after an unsealed publisher restart.');
}
async function runtimeSource(root:string,store:Store,turnId:string) {
 const turn=store.threads.flatMap(t=>t.turns).find(t=>t.id===turnId)!;
 const runtime=await validateCallerAgentSessions(root),session=runtime?.sessions.find(s=>s.id===turn.sessionId);
 return workspaceHash(JSON.stringify(session??null));
}
export async function validateWorkspaceRecoveryBindings(root:string,store:Store,checkDurability=false) {
 for(const slot of store.recoverySlots)for(const fulfilment of slot.fulfilments){for(const row of fulfilment.retained){const f=recoveryFact(row),actual=await fileFact(path.join(root,'coding/tasks/workspace-artifacts',fulfilment.sha256+'.tmp-'+f[2]));if(actual[0]!=='file'||actual[3]!==f[5]||actual[4]!==f[6])throw new Error('Workspace fulfilment retained evidence changed.');}}
 for(const d of store.resolutions) {
  effectiveWorkspaceDisposition(store,d.turnId);
  if(await runtimeSource(root,store,d.turnId)!==d.sources.runtime)throw new Error('Workspace recovery Runtime source changed.');
  if(workspaceRecoveryCompleted(d)){const thread=store.threads.find(t=>t.turns.some(t=>t.id===d.turnId))!,turn=thread.turns.find(t=>t.id===d.turnId)!;await (await import('./codingWorkspace.js')).assertWorkspaceCompletionEvidence(root,store,thread.id,turn,true);}
  if(checkDurability&&effectiveWorkspaceDisposition(store,d.turnId)?.idempotencyId===d.idempotencyId)await assertWorkspaceRecoveryDurable(d);
  for(const row of d.facts){const f=recoveryFact(row);if(f[0]==='temp') {
   const a=store.artifacts.find(a=>a.sha256===d.sources.artifacts[Number(f[1])].sha256)!;
   const actual=await fileFact(path.join(root,a.relative+'.tmp-'+f[2]));
   if(actual[0]!=='file'||actual[3]!==f[5]||actual[4]!==f[6])throw new Error('Workspace retained allocation evidence changed.');
  }else if(f[0]==='store-temp'){const actual=await fileFact(path.join(root,'coding/store.json.tmp-'+f[1]),WORKSPACE_LIMITS.storeBytes);if(actual[0]!=='file'||actual[3]!==f[4]||actual[4]!==f[5])throw new Error('Workspace retained publication evidence changed.');}}
 }
}
/** Strict bounded observation: absent is different from unsafe/unreadable. */
async function fileFact(file:string,limit:number=WORKSPACE_LIMITS.fileBytes):Promise<unknown[]> {
 try {
  // Walk every ancestor so neither a dangling link nor a linked parent becomes absence.
  let current=path.parse(file).root;
  for(const part of file.slice(current.length).split('/')) {current=path.join(current,part);const st=await fs.lstat(current);if(st.isSymbolicLink())throw new Error('RECOVERY_FILE_UNVERIFIED: symbolic link.');}
  const st=await fs.lstat(file);
  if(!st.isFile()||st.nlink!==1||st.size>limit||await fs.realpath(file)!==file)throw new Error('RECOVERY_FILE_UNVERIFIED: nonregular or unbounded file.');
  const fd=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {const before=await fd.stat(),bytes=await fd.readFile(),after=await fd.stat();if(!before.isFile()||before.nlink!==1||before.dev!==st.dev||before.ino!==st.ino||before.size!==bytes.length||bytes.length>limit||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||before.ino!==after.ino)throw new Error('RECOVERY_FILE_CHANGED');return ['file',before.dev,before.ino,bytes.length,workspaceHash(bytes)];}
  finally {await fd.close();}
 }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return ['absent'];throw error;}
}
export async function observeWorkspaceRetirement(observer:{path:string;sha256:string}, producer:WorkspaceProcessIdentity, workers:Array<{pid:number;sec:number;usec:number}>) {
 const pids=[...new Set([producer.pid,...workers.map(w=>w.pid)])];
 const observation=await observeWorkspaceIdentities(observer,producer.pgid,pids);
 if(observation.members.some(p=>p.status!==5))throw new Error('WORKER_UNVERIFIED: producer group is still live.');
 const proof=(p:{pid:number;sec:number;usec:number})=>{
  const actual=observation.identities.find(a=>a.pid===p.pid);
  if(actual) {if(actual.sec!==p.sec||actual.usec!==p.usec)return 'replaced';if(actual.status===5)return 'zombie';throw new Error('WORKER_UNVERIFIED: bound identity is still live.');}
  if(workspaceKernelAbsent(p.pid))return 'absent';throw new Error('WORKER_UNVERIFIED: omission without ESRCH.');
 };
 return {observation,proof};
}
async function observe(root:string,store:Store,turnId:string):Promise<Evidence> {
 const turn=store.threads.flatMap(t=>t.turns).find(t=>t.id===turnId),slot=store.recoverySlots.find(s=>s.turnId===turnId),reservation=store.reservations.find(r=>r.turnId===turnId);
 if(!turn||!slot||!reservation)throw new Error('RECOVERY_INCIDENT_MISSING');
 const existing=effectiveWorkspaceDisposition(store,turnId);
 if(!existing&&reservation.state==='released')throw new Error('RECOVERY_INCIDENT_MISSING: normally settled turn.');
 const consent=await permissions.inspectWorkspaceRecoveryConsent(root,turnId);
 const sources=recoverySourceObjects(store,turnId,await runtimeSource(root,store,turnId)),facts:string[]=[];
 const row=(v:unknown[])=>facts.push(JSON.stringify(v));
 const writes=sources.writes.map(w=>store.writes.find(o=>o.id===w.id)!);
 const retiredGroup=await observeWorkspaceRetirement(slot.observer,slot.producer,writes.flatMap(w=>w.helper?[w.helper]:[]));
 row(['group',slot.producer.pgid,'empty']);
 row(['producer',0,retiredGroup.proof(slot.producer),slot.producer.pid,slot.producer.sec,slot.producer.usec]);
 for(let i=0;i<writes.length;i++)if(writes[i].helper){const p=writes[i].helper!;row(['worker',i,retiredGroup.proof(p),p.pid,p.sec,p.usec]);}
 // Every previous publisher must be positively retired too unless it is this owner.
 const current=await workspaceRecoveryProducer();
 for(const d of store.resolutions.filter(d=>d.turnId===turnId))if(!isDeepStrictEqual(d.publisher,current))await observeWorkspaceRetirement(slot.observer,d.publisher,[]);
 let retainedBytes=0;
 for(const a of store.artifacts) {
  const f=await fileFact(path.join(root,a.relative)),idx=sources.artifacts.findIndex(s=>s.sha256===a.sha256);
  if(f[0]==='file'&&(f[3]!==a.bytes||f[4]!==a.sha256))throw new Error('Workspace canonical artifact failed integrity validation.');
  if(f[0]==='absent'&&(a.allocation?.state!=='reserved'||workspaceArtifactFulfilled(store,a.sha256)))throw new Error('Workspace required canonical artifact missing.');
  if(idx<0) {if(f[0]==='absent'&&!effectiveWorkspaceDisposition(store,a.allocation!.turnId))throw new Error('Another allocation remains unresolved.');continue;}
  row(['artifact',idx,...f]);
  let entries:string[]=[];try{entries=await fs.readdir(path.dirname(path.join(root,a.relative)));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  for(const name of entries.filter(name=>name.startsWith(a.sha256+'.tmp-')).sort()) {
   const suffix=name.slice(a.sha256.length+5);if(!/^[-a-f0-9]{36}$/.test(suffix))throw new Error('RECOVERY_TEMP_UNVERIFIED');
   const temp=await fileFact(path.join(root,path.dirname(a.relative),name));if(temp[0]!=='file')throw new Error('RECOVERY_TEMP_CHANGED');retainedBytes+=Number(temp[3]);row(['temp',idx,suffix,...temp.slice(1)]);
  }
 }
 const codingTemps=(await fs.readdir(path.join(root,'coding'))).filter(name=>name.startsWith('store.json.tmp-')).sort();
 for(const name of codingTemps){const suffix=name.slice('store.json.tmp-'.length);if(!isWorkspaceStoreTempSuffix(suffix))throw new Error('RECOVERY_TEMP_UNVERIFIED');const temp=await fileFact(path.join(root,'coding',name),WORKSPACE_LIMITS.storeBytes);if(temp[0]!=='file')throw new Error('RECOVERY_TEMP_CHANGED');retainedBytes+=Number(temp[3]);row(['store-temp',suffix,...temp.slice(1)]);}
 // Isolation deliberately does not claim verification of unavailable external files.
 const actions:WorkspaceRecoveryAction[]=['keep_workspace_isolated'];
 const thread=store.threads.find(t=>t.turns.some(t=>t.id===turnId))!,workspace=store.workspaces.find(w=>w.id===thread.workspaceId)!;
 let externalFacts:string[]=[];
 try {
  const identity=await rootIdentity(workspace.root.path);if(!isDeepStrictEqual(identity,workspace.root))throw new Error('Workspace physical root changed.');await assertWorkspaceRootAllowed(root,workspace.root.path);
  externalFacts.push(JSON.stringify(['root',0,identity.dev,identity.ino]));
  for(let i=0;i<writes.length;i++) {
   const w=writes[i],parts=w.relative.split('/').slice(0,-1);let cursor=w.root.path,dirs='';
   for(const part of parts){cursor=path.join(cursor,part);try{const st=await fs.lstat(cursor);if(!st.isDirectory()||st.isSymbolicLink()||await fs.realpath(cursor)!==cursor)throw new Error('RECOVERY_DIRECTORY_UNVERIFIED');dirs+='d';}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;dirs+='a';}}
   externalFacts.push(JSON.stringify(['dirs',i,dirs]),JSON.stringify(['publication',i,['intended','prepared'].includes(w.state)?'not_authorized':'historical_outcome']));
   if(!dirs.endsWith('a')){const parent=await rootIdentity(w.parent);if(w.prepared&&(parent.dev!==w.prepared.parentDev||parent.ino!==w.prepared.parentIno))throw new Error('RECOVERY_PARENT_CHANGED');externalFacts.push(JSON.stringify(['parent',i,parent.dev,parent.ino]));}
   const target=await fileFact(path.join(w.root.path,w.relative)),handoff=await fileFact(w.handoff);externalFacts.push(JSON.stringify(['target',i,...target]),JSON.stringify(['handoff',i,...handoff]));
   // Intentionally retain intended/prepared history: absence of durable authorization
   // prevents target publication by this protocol, but preparation can exist.
  }
  actions.unshift('continue_from_verified_current_files');
 } catch {externalFacts=[];}
 facts.push(...externalFacts);
 if(actions.includes('continue_from_verified_current_files')){try{await (await import('./codingWorkspace.js')).assertWorkspaceCompletionEvidence(root,store,thread.id,turn,true);row(['completion',1,'completed_bookkeeping_confirmed']);}catch{ /* Known interruption stays historical; no inference from labels. */ }}
 return {sources,facts,retainedBytes,actions,authority:consent.authority};
}
export async function checkWorkspaceRecovery(root:string,turnId:string,session:string) {
 if(coding.workspaceRecoveryOwnerFailed())throw new Error('OWNER_REOPEN_REQUIRED');
 const store=await coding.readCodingWorkspaceStore(root);assertNoThreadExpiry(store);if(store.schemaVersion<3)throw new Error('RECOVERY_NOT_ACTIVATED');
 await validateWorkspaceRecoveryBindings(root,store as Store);const evidence=await observe(root,store as Store,turnId),id=randomUUID();
 // Bounded ephemeral state: expired checks add no canonical rows and never evict valid tickets.
 for(const [key,t]of tickets)if(t.expires<Date.now())tickets.delete(key);
 if(tickets.size>=128)throw new Error('RECOVERY_CHECK_BUSY');
 tickets.set(id,{root:await rootIdentity(root),turnId,session:workspaceHash(session),expires:Date.now()+60000,generation:workspaceHash(JSON.stringify(store)),evidence});
 return {ticket:id,turnId,actions:evidence.actions,evidenceSha:workspaceHash(JSON.stringify(evidence.facts)),facts:evidence.facts,consequences:{continue_from_verified_current_files:'Release only this verified incident; old request remains historical and is never replayed.',keep_workspace_isolated:'Keep this workspace and overlapping roots blocked; unrelated work remains subject to full recovery validation.'}};
}
export async function confirmWorkspaceRecovery(root:string,input:{ticket:string;action:WorkspaceRecoveryAction;idempotencyId:string},session:string) {
 const ticket=tickets.get(input.ticket);
 if(!ticket||ticket.session!==workspaceHash(session)||ticket.expires<Date.now()||!isDeepStrictEqual(ticket.root,await rootIdentity(root)))throw new Error('RECOVERY_TICKET_STALE');
 const before=await coding.readCodingWorkspaceStore(root);assertNoThreadExpiry(before);if(before.schemaVersion<3)throw new Error('RECOVERY_NOT_ACTIVATED');
 await validateWorkspaceRecoveryBindings(root,before as Store);const prior=before.resolutions!.find(d=>d.idempotencyId===input.idempotencyId);
 if(prior&&(prior.turnId!==ticket.turnId||prior.action!==input.action))throw new Error('RECOVERY_IDEMPOTENCY_CONFLICT');
 if(!prior&&workspaceHash(JSON.stringify(before))!==ticket.generation)throw new Error('RECOVERY_TICKET_STALE');
 const evidence=await observe(root,before as Store,ticket.turnId);
 if(!evidence.actions.includes(input.action)||!isDeepStrictEqual(evidence,ticket.evidence))throw new Error('RECOVERY_TICKET_STALE');
 if(prior&&workspaceRecoveryDecisionDurable(prior))return {decision:prior,duplicate:true};
 const publisher=await workspaceRecoveryProducer();
 // Isolation releases only shared incident blocks. It records no external-file
 // verification claim; those necessary current-file facts belong to resolution.
 const facts=input.action==='keep_workspace_isolated'?evidence.facts.filter(row=>['group','producer','worker','artifact','temp','store-temp'].includes(String(recoveryFact(row)[0]))):evidence.facts;
 const d:WorkspaceRecoveryDecision=prior??{idempotencyId:input.idempotencyId,turnId:ticket.turnId,action:input.action,principal:'local-owner',at:Date.now(),reason:input.action==='continue_from_verified_current_files'?'Owner confirmed verified current files':'Owner kept workspace isolated',publisher,sources:evidence.sources,facts,evidenceSha:workspaceHash(JSON.stringify(facts)),retainedBytes:evidence.retainedBytes};
 await coding.publishWorkspaceRecoveryDecision(root,d,async current=>{
  if(workspaceHash(JSON.stringify(current))!==workspaceHash(JSON.stringify(before)))throw new Error('RECOVERY_TICKET_STALE');
  if(!isDeepStrictEqual(await observe(root,current as Store,ticket.turnId),evidence))throw new Error('RECOVERY_TICKET_STALE');
  coding.assertWorkspaceDataRoot(ticket.root);
 },()=>coding.assertWorkspaceDataRoot(ticket.root),async()=>(await import('./supervisor.js')).prepareWorkspaceRecoveryPublication());
 noteWorkspaceRecoveryDurable(d);return {decision:d,duplicate:!!prior};
}

/** Additional physical bytes remain charged even after a later failed
 * fulfilment/publication. Scope is fixed Coding names + recorded artifact hashes. */
export async function workspaceAllocationRetainedFacts(root:string,sha256:string) {
 const directory=path.join(root,'coding/tasks/workspace-artifacts');let names:string[]=[];
 try{names=await fs.readdir(directory);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 const facts:string[]=[];
 for(const name of names.filter(n=>n.startsWith(sha256+'.tmp-')).sort()){const suffix=name.slice(sha256.length+5);if(!/^[-a-f0-9]{36}$/.test(suffix))throw new Error('RECOVERY_TEMP_UNVERIFIED');const f=await fileFact(path.join(directory,name));if(f[0]!=='file')throw new Error('RECOVERY_TEMP_CHANGED');facts.push(JSON.stringify(['temp',0,suffix,...f.slice(1)]));}
 return facts;
}
export async function workspaceCanonicalExtraBytes(root:string,store:WorkspaceFields) {
 let bytes=0;for(const a of store.artifacts)for(const row of await workspaceAllocationRetainedFacts(root,a.sha256))bytes+=Number(recoveryFact(row)[5]);
 for(const name of (await fs.readdir(path.join(root,'coding'))).filter(n=>n.startsWith('store.json.tmp-'))){const suffix=name.slice('store.json.tmp-'.length);if(!isWorkspaceStoreTempSuffix(suffix))throw new Error('RECOVERY_TEMP_UNVERIFIED');const f=await fileFact(path.join(root,'coding',name),WORKSPACE_LIMITS.storeBytes);if(f[0]!=='file')throw new Error('RECOVERY_TEMP_CHANGED');bytes+=Number(f[3]);}
 return bytes;
}
