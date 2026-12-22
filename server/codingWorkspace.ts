import {productMust} from './codingProductForms.js';
import {productId} from './codingProductActionForms.js';
import {callerHistoryInert} from './codingCallerSettlementForms.js';
import { callerCapacityCharge } from './codingCallerForms.js';
import { assertNoThreadExpiry } from './codingWorkspaceExpiryForms.js';
/** Internal Zer0 workspace entry points. No route, provider, migration or activation. */
import { workspaceRecoverySlot } from './codingWorkspaceRecoveryObservation.js';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ordinaryOperations } from './ordinaryOperations.js';
import { acquireDataRootMutation } from './dataRoot.js';
import { rootIdentity, read } from './lifecycleStoreIO.js';
import * as coding from './codingAgent.js';
import * as permissions from './permissions.js';
import * as supervisor from './supervisor.js';
import { assertWorkspaceRootAllowed } from './codingWorkspaceAuthority.js';
import { openCodingAgentSessions, validateAgentSessions } from './agentSessions.js';
import { isWorkspaceSession, type WorkspaceOrigin, type WorkspaceReceipt } from './agentSessionContracts.js';
import { effectiveWorkspaceDisposition, workspaceRecoveryCompleted, workspaceScopeBlocked, workspaceArtifactFulfilled, workspaceRecoveryHeadroom, type WorkspaceRecoveryFields, workspaceHash, workspaceRelative, workspaceWriteSettled, workspaceWriteNotStarted, WORKSPACE_LIMITS, type WorkspaceNotStarted, type WorkspaceWrite, type WorkspacePrepared, type WorkspaceObserved, type WorkspaceTurn, type WorkspaceFields } from './codingWorkspaceForms.js';
import { runWorkspaceHelper, WorkspaceHelperNotStarted, type WorkspaceHelper, type NativeMessage } from './codingWorkspaceWrite.js';
export { reconcileWorkspaceWrite } from './codingWorkspaceWrite.js';
const workspaceLeases=new Set<import('./ordinaryOperations.js').OrdinaryOperationLease>();
let actualWorkspaceWork=0;
export const workspaceWorkPending=()=>actualWorkspaceWork>0;
export const retainedWorkspaceLeases=()=>new Set(workspaceLeases);
/** Caller and legacy workspace turns share Supervisor's existing retirement
 * classification. This registers ownership, never releases uncertain work. */
export const retainWorkspaceLease=(lease:import('./ordinaryOperations.js').OrdinaryOperationLease)=>workspaceLeases.add(lease);
export const releaseWorkspaceLease=(lease:import('./ordinaryOperations.js').OrdinaryOperationLease)=>workspaceLeases.delete(lease);
async function activated(root: string,managementOnly=false) { const version=await permissions.workspacePermissionVersion(root),store=await coding.readCodingWorkspaceStore(root);if(version!==2&&!(managementOnly&&version===3&&store.schemaVersion===5))throw new Error('not_activated');assertNoThreadExpiry(store);return store; }
async function management<T>(root: string, action: () => Promise<T>) {
 await activated(root,true); const lease = ordinaryOperations.acquire(), release = acquireDataRootMutation();
 if (!lease || !release) { lease?.release(); release?.(); throw new Error('Workspace lifecycle admission closed.'); }
 try { await lease.prepare(); return await action(); } finally { release(); lease.release(); }
}
export async function registerWorkspace(root: string, folder: string) {
 return management(root, async () => {
  const identity = await rootIdentity(folder);
  if (identity.path !== folder) throw new Error('Workspace root is noncanonical.');
  await assertWorkspaceRootAllowed(root, folder);
  const record = { id: `ws_${randomUUID()}`, root: identity, registeredAt: Date.now() };
  await coding.mutateCodingWorkspaceStore(root, s => { s.workspaces.push(record); }, 'prospective'); return record;
 });
}
export async function createWorkspaceThread(root: string, workspaceId: string) {
 return management(root, async () => { const thread = { id: `wt_${randomUUID()}`, workspaceId, revision: 0, turns: [] as WorkspaceTurn[] };
  await coding.mutateCodingWorkspaceStore(root, s => { if (!s.workspaces.some(w => w.id === workspaceId)) throw new Error('Workspace missing.'); s.threads.push(thread); }, 'prospective'); return thread;
 });
}
/** Product management reuses this Coding owner and exact publication fences. */
export async function assertProductWorkspaceSetup(root:string,identity:import('./codingWorkspaceForms.js').WorkspaceRoot,store?:import('./codingAgent.js').CodingStore & WorkspaceFields){
 productMust(supervisor.canAcceptAIRequests(),'LIFECYCLE_UNAVAILABLE');const code=store??await activated(root,true);productMust(code.schemaVersion===5&&await permissions.workspacePermissionVersion(root)===3,'NOT_ACTIVATED');coding.assertWorkspaceDataRoot(await rootIdentity(root));await assertWorkspaceRootAllowed(root,identity.path);productMust(isDeepStrictEqual(identity,await rootIdentity(identity.path)),'STALE_VIEW');productMust(!workspaceScopeBlocked(code,identity),'WORKSPACE_BLOCKED');
}
export async function provisionProductWorkspace(root:string,identity:import('./codingWorkspaceForms.js').WorkspaceRoot,recheck:()=>Promise<void>){
 return management(root,async()=>{let result!:{workspaceId:string;created:boolean};await coding.mutateCodingWorkspaceStore(root,async s=>{await recheck();await assertProductWorkspaceSetup(root,identity,s);const matches=s.workspaces.filter(w=>isDeepStrictEqual(w.root,identity));productMust(matches.length<=1,'SOURCE_UNAVAILABLE');if(matches.length){result={workspaceId:matches[0].id,created:false};return false;}const record={id:`ws_${randomUUID()}`,root:identity,registeredAt:Date.now()};s.workspaces.push(record);result={workspaceId:record.id,created:true};},'prospective');return result;});
}
export async function provisionProductThread(root:string,workspaceId:string,threadId:string){
 productId(workspaceId,'ws');productId(threadId,'wt');return management(root,async()=>{let result!:{threadId:string;workspaceId:string;revision:number;created:boolean};await coding.mutateCodingWorkspaceStore(root,async s=>{const w=s.workspaces.find(w=>w.id===workspaceId);productMust(w,'NOT_FOUND');await assertProductWorkspaceSetup(root,w.root,s);const prior=s.threads.find(t=>t.id===threadId);if(prior){productMust(prior.workspaceId===workspaceId,'STALE_VIEW');result={threadId,workspaceId,revision:prior.revision,created:false};return false;}s.threads.push({id:threadId,workspaceId,revision:0,turns:[]});result={threadId,workspaceId,revision:0,created:true};},'prospective');return result;});
}
export async function workspaceOriginAvailable(root: string, origin: WorkspaceOrigin) {
 const bytes = await read(root, 'coding/store.json'); if (!bytes) return false;
 const store = coding.parseCodingStore(JSON.parse(bytes)); if (store.schemaVersion === 1 || store.threadExpiry) return false;
 const thread = store.threads!.find(t => t.id === origin.threadId && t.workspaceId === origin.workspaceId), turn = thread?.turns.find(t => t.id === origin.turnId);
 return !!turn && turn.requestSha === origin.requestSha && isDeepStrictEqual(await rootIdentity(root), origin.dataRoot);
}
export async function validateWorkspaceArtifacts(root: string) {
 const bytes = await read(root, 'coding/store.json'); if (!bytes) return;
 const store = coding.parseCodingStore(JSON.parse(bytes)); if (store.schemaVersion === 1) return;assertNoThreadExpiry(store);
 if(store.schemaVersion===5)await (await import('./codingCallerFoundation.js')).validateCallerFoundation(root);
 if(store.schemaVersion>=3){const recovery=await import('./codingWorkspaceRecovery.js');await recovery.validateWorkspaceRecoveryBindings(root,store as WorkspaceFields & WorkspaceRecoveryFields);const metadata=Buffer.byteLength(JSON.stringify(coding.encodeCodingStore(store),null,2)+'\n');const caller=callerCapacityCharge(store.caller,store as WorkspaceFields);if(2*(metadata+caller.metadataBytes)+caller.artifactBytes+caller.recoveryBytes+store.artifacts!.reduce((n,a)=>n+a.bytes,0)+workspaceRecoveryHeadroom(store as WorkspaceFields)+await recovery.workspaceCanonicalExtraBytes(root,store as WorkspaceFields)+4096>WORKSPACE_LIMITS.canonicalBytes)throw new Error('Workspace actual retained/publication capacity reached.');}
 for(const a of store.artifacts!) {
  const historical=a.allocation?.state==='reserved'&&!workspaceArtifactFulfilled(store as WorkspaceFields,a.sha256);
  if(historical&&!effectiveWorkspaceDisposition(store as WorkspaceFields,a.allocation!.turnId))throw new Error('Workspace canonical artifact allocation unresolved.');
  const text=await read(root,a.relative);if(text===null&&historical)continue;
  if(text===null||Buffer.byteLength(text)!==a.bytes||workspaceHash(text)!==a.sha256)throw new Error('Workspace canonical artifact failed integrity validation.');
 }
}
/** Quiescence, separate from parsing historical content/reference integrity. */
export async function assertWorkspaceQuiescent(root: string) {
 await (await import('./codingCallerFoundation.js')).validateCallerFoundation(root,true);
 const bytes = await read(root, 'coding/store.json'); if (!bytes) return;
 const store = coding.parseCodingStore(JSON.parse(bytes)); if (store.schemaVersion === 1) return;assertNoThreadExpiry(store);
 if(store.schemaVersion===5)await (await import('./codingCallerFoundation.js')).validateCallerFoundation(root);
 if(store.schemaVersion>=3)await (await import('./codingWorkspaceRecovery.js')).validateWorkspaceRecoveryBindings(root,store as WorkspaceFields & WorkspaceRecoveryFields,true);
 await (await import('./codingDjobRecovery.js')).validateDjobRecoveryBindings(root,store as import('./codingAgent.js').CodingStore & WorkspaceFields,true,true);
 const disposed=(id:string)=>!!effectiveWorkspaceDisposition(store as WorkspaceFields,id)||!!store.caller?.executions.some(e=>e.turnId===id&&callerHistoryInert(store.caller,e.id,store as WorkspaceFields)&&store.writes!.every(w=>w.turnId!==id||workspaceWriteSettled(w)));
 if (store.artifacts!.some(a => a.allocation?.state === 'reserved'&&!workspaceArtifactFulfilled(store as WorkspaceFields,a.sha256)&&!disposed(a.allocation.turnId)) || store.reservations!.some(r => r.state === 'active'&&!disposed(r.turnId)) || store.writes!.some(w => !disposed(w.turnId)&&(!workspaceWriteSettled(w) || ['intended', 'prepared', 'authorized', 'unknown'].includes(w.state)))) throw new Error('Workspace completion unconfirmed; seal/capture refused without replay.');
}
function assertWorkspaceTurnSettled(store: WorkspaceFields, turnId: string) {
 if(effectiveWorkspaceDisposition(store,turnId)?.action==='continue_from_verified_current_files')return;
 if (store.writes.some(w => w.turnId === turnId && (!workspaceWriteSettled(w) || ['intended', 'prepared', 'authorized', 'unknown'].includes(w.state))) || store.artifacts.some(a => a.allocation?.turnId === turnId && a.allocation.state === 'reserved')) throw new Error('Workspace outcome or helper settlement unconfirmed; leases retained.');
}
/** Substantive read-only proof, independent of dispositions and stale reserve state.
 * Recovery binds the immutable historical origin/session via decision source hashes;
 * copied roots need content/source validation, never the old data-root inode. */
export async function assertWorkspaceCompletionEvidence(root:string,store:WorkspaceFields,threadId:string,turn:WorkspaceTurn,historicalRoot=false) {
 if('caller' in store && (store as import('./codingAgent.js').CodingStore).caller?.executions.some(e=>e.turnId===turn.id)){await (await import('./codingCallerFoundation.js')).validateCallerFoundation(root);const execution=(store as import('./codingAgent.js').CodingStore).caller!.executions.find(e=>e.turnId===turn.id)!;if(execution.outcome!=='completed')throw new Error('CALLER_COMPLETION_UNCONFIRMED');return;}
 if(turn.state!=='completed'||store.reservations.find(r=>r.turnId===turn.id)?.state==='blocked'||store.writes.some(w=>w.turnId===turn.id&&(!workspaceWriteSettled(w)||['intended','prepared','authorized','unknown'].includes(w.state)))||store.artifacts.some(a=>a.allocation?.turnId===turn.id&&a.allocation.state==='reserved'))throw new Error('Workspace completion not confirmed.');
 const runtime=await validateAgentSessions(root),session=runtime?.sessions.find(s=>s.id===turn.sessionId);
 if(!session||!isWorkspaceSession(session)||session.lifecycle!=='completed'||session.origin.threadId!==threadId||session.origin.turnId!==turn.id||session.origin.requestSha!==turn.requestSha||session.origin.workspaceId!==store.threads.find(t=>t.id===threadId)?.workspaceId||!isDeepStrictEqual(session.envelope.capabilities[0].maximum.root,store.workspaces.find(w=>w.id===session.origin.workspaceId)?.root)||!historicalRoot&&!isDeepStrictEqual(session.origin.dataRoot,await rootIdentity(root))||session.calls.some(c=>['not_attempted','attempted','unknown'].includes(c.outcome)))throw new Error('Workspace completion not confirmed.');
 const receipt=session.terminalResult,event=session.events.find(e=>e.kind==='SESSION_COMPLETED');
 if(!receipt||!('kind' in receipt)||receipt.kind!=='workspace-evidence'||receipt.referenceId!==turn.id||receipt.turnId!==turn.id||receipt.sha256!==workspaceHash(JSON.stringify(turn))||!event||!isDeepStrictEqual(event.result,receipt))throw new Error('Workspace completion not confirmed.');
 for(const w of store.writes.filter(w=>w.turnId===turn.id)){const call=session.calls.find(c=>c.id===w.callId);if(!call||!workspaceWriteNotStarted(w)&&(call.outcome!=='completed'||!call.result||!('kind' in call.result)||call.result.kind!=='workspace-evidence'||call.result.referenceId!==w.id||call.result.sha256!==workspaceHash(JSON.stringify(w))))throw new Error('Workspace completion not confirmed.');}
 for(const call of session.calls.filter(c=>c.outcome==='completed')){const r=call.result;if(!r||!('kind' in r)||r.kind!=='workspace-evidence')throw new Error('Workspace completion not confirmed.');if(store.writes.some(w=>w.id===r.referenceId&&w.turnId===turn.id))continue;const a=store.artifacts.find(a=>a.sha256===r.referenceId&&a.sha256===r.sha256);if(!a)throw new Error('Workspace completion not confirmed.');const bytes=await read(root,a.relative);if(bytes===null||Buffer.byteLength(bytes)!==a.bytes||workspaceHash(bytes)!==a.sha256)throw new Error('Workspace canonical artifact failed integrity validation.');}
 for(const a of store.artifacts.filter(a=>a.allocation?.turnId===turn.id)){const bytes=await read(root,a.relative);if(bytes===null||Buffer.byteLength(bytes)!==a.bytes||workspaceHash(bytes)!==a.sha256)throw new Error('Workspace canonical artifact failed integrity validation.');}
 return receipt;
}
async function assertCompletedWorkspaceTurn(root:string,store:WorkspaceFields,threadId:string,turn:WorkspaceTurn) {
 if(store.reservations.find(r=>r.turnId===turn.id)?.state!=='released')throw new Error('Workspace completion not confirmed.');
 await assertWorkspaceCompletionEvidence(root,store,threadId,turn);
}
export async function verifyWorkspaceRuntimeReceipt(root: string, origin: WorkspaceOrigin, receipt: WorkspaceReceipt) {
 const s = await coding.readCodingWorkspaceStore(root);
 if (!await workspaceOriginAvailable(root, origin) || receipt.turnId !== origin.turnId) throw new Error('Workspace receipt origin unavailable.');
 const write = s.writes.find(w => w.id === receipt.referenceId && w.turnId === origin.turnId);
 if (write) { if (workspaceHash(JSON.stringify(write)) !== receipt.sha256 || !workspaceWriteSettled(write) || ['intended', 'prepared', 'authorized', 'unknown'].includes(write.state)) throw new Error('Workspace write receipt not confirmed.'); return; }
 if (receipt.referenceId === origin.turnId) { const turn = s.threads.find(t => t.id === origin.threadId)?.turns.find(t => t.id === origin.turnId); if (!turn || turn.state !== 'completed' || workspaceHash(JSON.stringify(turn)) !== receipt.sha256) throw new Error('Workspace turn result unavailable.'); assertWorkspaceTurnSettled(s, origin.turnId); return; }
 const artifact = s.artifacts.find(a => a.sha256 === receipt.referenceId && a.sha256 === receipt.sha256); if (!artifact || artifact.allocation?.state === 'reserved'&&!workspaceArtifactFulfilled(s,artifact.sha256)) throw new Error('Workspace read artifact unavailable.');
 const text = await read(root, artifact.relative); if (text === null || workspaceHash(text) !== receipt.sha256) throw new Error('Workspace read bytes changed.');
}
export type WorkspaceRead = { text: string; sha256: string; dev: number; ino: number; mode: number; size: number };
type TurnInput = { root: string; threadId: string; expectedRevision: number; idempotencyId: string; requestText: string; grantId: string; helper: WorkspaceHelper; observe?: (message: NativeMessage) => Promise<void> };
export async function beginWorkspaceTurn(input: TurnInput) {
 const { root } = input; await activated(root);
 if (!supervisor.canAcceptAIRequests()) throw new Error('Supervisor is not READY.');
 const before = await coding.readCodingWorkspaceStore(root), thread = before.threads.find(t => t.id === input.threadId); if (!thread) throw new Error('Workspace thread missing.');
 const duplicate = thread.turns.find(t => t.idempotencyId === input.idempotencyId);
 if (duplicate) { const disposition=effectiveWorkspaceDisposition(before,duplicate.id);if(disposition){await (await import('./codingWorkspaceRecovery.js')).validateWorkspaceRecoveryBindings(root,before as WorkspaceFields & WorkspaceRecoveryFields,true);if(disposition.action==='keep_workspace_isolated')throw new Error('Workspace remains isolated.');if(duplicate.requestText!==input.requestText)throw new Error('Idempotency request differs.');if(workspaceRecoveryCompleted(disposition)){const result=await assertWorkspaceCompletionEvidence(root,before,thread.id,duplicate,true);return {duplicate:true as const,turn:duplicate,result,recovery:disposition.action,recoveryId:disposition.idempotencyId};}return {duplicate:true as const,turn:{...duplicate,state:'unknown' as const},historicalTurn:duplicate,recovery:disposition.action};} if (duplicate.requestText !== input.requestText) throw new Error('Idempotency request differs.'); if (duplicate.state === 'completed') await assertCompletedWorkspaceTurn(root, before, thread.id, duplicate); return { duplicate: true as const, turn: duplicate }; }
 const slotId = `wu_${randomUUID()}`;
 const recoverySlot = before.schemaVersion >= 3 ? await workspaceRecoverySlot(slotId, input.helper) : undefined;
 const dataRoot = await rootIdentity(root), maximum = await permissions.freezeWorkspaceGrant(root, thread.workspaceId, input.grantId);
 let permissionFence: (() => void) | undefined; const controller = new AbortController();
 const owner = await openCodingAgentSessions(root); let sessionId: string | undefined;
 const lease = ordinaryOperations.acquire(), release = acquireDataRootMutation(); if (!lease || !release) { lease?.release(); release?.(); throw new Error('Workspace lifecycle admission closed.'); }
 workspaceLeases.add(lease);
 let released = false; const finishLease = () => { if (!released) { released = true;workspaceLeases.delete(lease); release(); lease.release(); } };
 const fence = () => { controller.signal.throwIfAborted(); permissionFence?.(); if (released || owner.isClosing || sessionId && owner.executionSignal(sessionId).aborted) throw new Error('Workspace turn fenced.'); coding.assertWorkspaceDataRoot(dataRoot); };
 const turn: WorkspaceTurn = { id: slotId, requestText: input.requestText, requestSha: workspaceHash(input.requestText), idempotencyId: input.idempotencyId, sessionId: null, state: 'admitted' };
 const origin: WorkspaceOrigin = { kind: 'coding-workspace-turn', version: 1, workspaceId: thread.workspaceId, threadId: thread!.id, turnId: turn.id, requestSha: turn.requestSha, dataRoot };
 let settlement: Promise<void> | undefined;
 const settle = () => {
  if (released) return Promise.resolve();
  return settlement ??= (async () => {
   controller.abort();
   await coding.mutateCodingWorkspaceStore(root, s => {
    assertWorkspaceTurnSettled(s, turn.id);
    s.threads.find(t => t.id === thread!.id)!.turns.find(t => t.id === turn.id)!.state = 'stopped';
    const r = s.reservations.find(r => r.turnId === turn.id)!; if (r.state !== 'blocked') r.state = 'released';
   });
   finishLease();
  })();
 };
 try {
  await lease.prepare(); fence();
  await coding.mutateCodingWorkspaceStore(root, s => { const t = s.threads.find(t => t.id === thread!.id)!; if (t.revision !== input.expectedRevision) throw new Error('Workspace thread revision is stale.');
   if (workspaceScopeBlocked(s,maximum.root,thread.workspaceId)) throw new Error('Workspace has an unresolved/active reservation.');
   t.turns.push(turn); t.revision++; if (recoverySlot) s.recoverySlots!.push(recoverySlot); s.reservations.push({ workspaceId: thread.workspaceId, turnId: turn.id, writeIds: [], state: 'active' });
  }, 'prospective');
  const session = await owner.admitWorkspace({ origin, envelope: { principal: 'local-owner', approval: 'unenabled', capabilities: [{ capability: 'coding.workspace', operation: 'turn', version: 1, maximum }] } }, { fence, settle, check: async () => { fence(); if (!await workspaceOriginAvailable(root, origin)) throw new Error('Workspace origin missing.'); const current = await permissions.freezeWorkspaceGrant(root, maximum.workspaceId, maximum.grantId); if (!isDeepStrictEqual(current.root, maximum.root)) throw new Error('Workspace root approval changed.'); fence(); } });
  sessionId = session.id; turn.sessionId = sessionId;
  await coding.mutateCodingWorkspaceStore(root, s => { const t = s.threads.find(t => t.id === thread!.id)!.turns.find(t => t.id === turn.id)!; t.sessionId = sessionId!; t.state = 'running'; });
  await owner.startWorkspace(session.id);
 } catch (error) { finishLease(); throw error; }
 const id = sessionId!; let busy = false;
 async function owned<T>(action: () => Promise<T>): Promise<T> {
  if (busy) throw new Error('Workspace turn already owns a call.'); busy = true;actualWorkspaceWork++;
  const work = owner.trackWork(id, action);
  try { return await work; } finally { busy = false;actualWorkspaceWork--; }
 }
 async function checkpoint(op: 'read' | 'create' | 'edit', relative: string) { workspaceRelative(relative); fence(); permissionFence = await permissions.authorizeWorkspaceEffect(root, maximum, op, relative); fence(); }
 const {readFile,writeFile}=nativeWorkspaceIO({root,turn,maximum,owner,id,controller,input,fence,checkpoint,owned,recoverySlot});
 async function stop() {
  controller.abort(); const snapshot = await owner.snapshot(); const session = snapshot!.sessions.find(s => s.id === id)!;
  await owner.stop({ sessionId: id, incarnation: session.incarnation });
 }
 return { duplicate: false as const, turn, read: readFile, edit: (relative: string, before: WorkspaceRead, text: string) => writeFile('edit', relative, text, before), create: (relative: string, text: string) => writeFile('create', relative, text), stop,
  complete: async () => {
   fence(); if (busy) throw new Error('Workspace call still in flight.'); busy = true;actualWorkspaceWork++;
   try {
    await owner.checkWorkspaceCompletion(id); fence();
    await coding.mutateCodingWorkspaceStore(root, s => { fence(); assertWorkspaceTurnSettled(s, turn.id); const r = s.reservations.find(r => r.turnId === turn.id)!; if (r.state === 'blocked') throw new Error('Workspace outcome unresolved.'); s.threads.find(t => t.id === thread!.id)!.turns.find(t => t.id === turn.id)!.state = 'completed'; });
    const t = (await coding.readCodingWorkspaceStore(root)).threads.find(t => t.id === thread!.id)!.turns.find(t => t.id === turn.id)!;
    fence(); await owner.completeWorkspace(id, { kind: 'workspace-evidence', version: 1, turnId: turn.id, referenceId: turn.id, sha256: workspaceHash(JSON.stringify(t)) });
    await coding.mutateCodingWorkspaceStore(root, s => { s.reservations.find(r => r.turnId === turn.id)!.state = 'released'; }); finishLease();
   } finally { busy = false;actualWorkspaceWork--; }
  } };
}

/** One native write implementation, shared by the legacy workspace turn and the
 * caller role. The adapter supplies owned Runtime receipts and PE fences. */
export function nativeWorkspaceIO(context:{
 root:string;turn:WorkspaceTurn;maximum:{root:import('./codingWorkspaceForms.js').WorkspaceRoot};
 owner:Pick<Awaited<ReturnType<typeof openCodingAgentSessions>>,'checkWorkspaceCallAdmission'|'requestWorkspaceCall'|'attemptWorkspaceCall'|'settleWorkspaceCall'>;
 id:string;controller:AbortController;input:Pick<TurnInput,'helper'|'observe'>;fence:()=>void;
 checkpoint:(op:'read'|'create'|'edit',relative:string)=>Promise<void>;
 owned:<T>(action:()=>Promise<T>)=>Promise<T>;recoverySlot:unknown;
 charge?:(s:import('./codingAgent.js').CodingStore & WorkspaceFields,artifacts:import('./codingWorkspaceForms.js').WorkspaceArtifact[])=>void;
}){
 const {root,turn,maximum,owner,id,controller,input,fence,checkpoint,owned,recoverySlot}=context;
 async function readFile(relative: string) {
  return owned(async () => { await checkpoint('read', relative); const callId = `ac_${randomUUID()}`;
   await owner.requestWorkspaceCall(id, callId, 'read', workspaceHash(relative)); await owner.attemptWorkspaceCall(id, callId);
   const result = await runWorkspaceHelper(input.helper, ['read', maximum.root.path, String(maximum.root.dev), String(maximum.root.ino), relative, `.zer0-${randomUUID()}`, '-', '-', '0', '0', '-', randomUUID()], fence, async message => { await input.observe?.(message); });
   const m = result.messages.find(m => m.type === 'read'); if (!m || result.failure || result.exit.code !== 0 || typeof m.hex !== 'string' || !/^(?:[a-f0-9]{2})*$/.test(m.hex)) { await owner.settleWorkspaceCall(id, callId, null); throw new Error('Workspace read unavailable.'); }
   const bytes = Buffer.from(m.hex, 'hex'); const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); if (workspaceHash(bytes) !== m.sha256 || /\0/.test(text)) throw new Error('Workspace source is not bounded UTF-8.');
   await checkpoint('read', relative); const [a] = await coding.allocateCodingWorkspaceArtifacts(root, turn.id, [{ text, kind: 'read' }]);
   await owner.settleWorkspaceCall(id, callId, { kind: 'workspace-evidence', version: 1, turnId: turn.id, referenceId: a.sha256, sha256: a.sha256 });
   return { text, sha256: a.sha256, dev: Number(m.dev), ino: Number(m.ino), mode: Number(m.mode), size: bytes.length } satisfies WorkspaceRead;
  });
 }
 async function writeFile(op: 'create' | 'edit', relative: string, text: string, prior?: WorkspaceRead) {
  return owned(async () => { await checkpoint(op, relative);
   if (op === 'edit' && (!prior || workspaceHash(prior.text) !== prior.sha256)) throw new Error('Exact before-image required.');
   const newArtifact = { sha256: workspaceHash(text), relative: `coding/tasks/workspace-artifacts/${workspaceHash(text)}`, bytes: Buffer.byteLength(text) };
   const writeId = `ww_${randomUUID()}`, callId = `ac_${randomUUID()}`, parent = path.dirname(path.join(maximum.root.path, relative));
   const write: WorkspaceWrite = { id: writeId, turnId: turn.id, callId, op, relative, root: maximum.root, parent, expected: prior ? { dev: prior.dev, ino: prior.ino, mode: prior.mode, size: prior.size, sha256: prior.sha256 } : { absent: true }, newSha256: newArtifact.sha256, handoff: path.join(parent, `.zer0-${writeId.slice(3)}`), prepared: null, helper: null, state: 'intended', observed: null, dispositions: [] };
   await owner.checkWorkspaceCallAdmission(id);
   await coding.allocateCodingWorkspaceArtifacts(root, turn.id, [{ text, kind: 'new' }, ...(prior ? [{ text: prior.text, kind: 'before' as const }] : [])], (s,artifacts) => { context.charge?.(s,artifacts); const retained = s.writes.filter(w => w.root.path === maximum.root.path && w.state !== 'no_change'); const bytes = retained.reduce((n, w) => n + ('size' in w.expected ? w.expected.size : 0) + (s.artifacts.find(a => a.sha256 === w.newSha256)?.bytes ?? 0), 0);
    if (retained.length >= WORKSPACE_LIMITS.handoffs || bytes + newArtifact.bytes + (prior?.size ?? 0) > WORKSPACE_LIMITS.handoffBytes) throw new Error('Workspace retained-handoff capacity reached; nothing deleted.');
    s.writes.push(write); s.reservations.find(r => r.turnId === turn.id)!.writeIds.push(writeId);
   });
   let authorized = false, dispatchEntered = false, attempted = false, notStarted: WorkspaceNotStarted | undefined, native: Awaited<ReturnType<typeof runWorkspaceHelper>> | undefined;
   try {
    await owner.requestWorkspaceCall(id, callId, op, workspaceHash(writeId)); await owner.attemptWorkspaceCall(id, callId); attempted = true;
    await checkpoint(op, relative);
    if (recoverySlot) await coding.mutateCodingWorkspaceStore(root, s => { const slot = s.recoverySlots!.find(slot => slot.turnId === turn.id)!; if (slot.claims.some(c => c.writeId === writeId)) throw new Error('Duplicate dispatch claim.'); slot.claims.push({ writeId }); });
    dispatchEntered = true;
    native = await runWorkspaceHelper(input.helper, [op, maximum.root.path, String(maximum.root.dev), String(maximum.root.ino), relative, path.basename(write.handoff), path.join(root, newArtifact.relative), newArtifact.sha256, String(prior?.dev ?? 0), String(prior?.ino ?? 0), prior?.sha256 ?? '-', writeId.slice(3)], fence, async (message, child) => {
     if (message.type === 'started') {
      if (message.pid !== child.pid) throw new Error('Helper process binding mismatch.');
      await coding.mutateCodingWorkspaceStore(root, s => { s.writes.find(w => w.id === writeId)!.helper = { pid: Number(message.pid), sec: Number(message.sec), usec: Number(message.usec), exit: null, signal: null, settled: false }; });
      await input.observe?.(message);
     } else if (message.type === 'prepared') {
      await coding.mutateCodingWorkspaceStore(root, s => { const w = s.writes.find(w => w.id === writeId)!; w.prepared = message as unknown as WorkspacePrepared; w.helper = { pid: Number(message.pid), sec: Number(message.sec), usec: Number(message.usec), exit: null, signal: null, settled: false }; w.state = 'prepared'; });
      await input.observe?.(message); await checkpoint(op, relative);
      await coding.mutateCodingWorkspaceStore(root, s => { s.writes.find(w => w.id === writeId)!.state = 'authorized'; });
      await checkpoint(op, relative); fence();
      // Synchronous current-authority/Stop fence is adjacent to publication message.
      child.stdin.write(`PUBLISH ${writeId.slice(3)} ${message.dev} ${message.ino}\n`); authorized = true;
     } else if (message.type === 'pause') { await input.observe?.(message); child.stdin.write(`CONTINUE ${writeId.slice(3)} ${message.stage}\n`); }
     else await input.observe?.(message);
    });
   } catch (error) {
    if (authorized) throw error;
    if (!dispatchEntered) notStarted = new WorkspaceHelperNotStarted('fence', error).evidence;
    else if (error instanceof WorkspaceHelperNotStarted) notStarted = error.evidence;
   }
   const observed = native?.messages.slice().reverse().find(m => m.type === 'outcome') as WorkspaceObserved | undefined;
   const state = notStarted ? 'not_applied' : native ? observed?.state ?? 'unknown' : 'unknown';
   await coding.mutateCodingWorkspaceStore(root, s => { const w = s.writes.find(w => w.id === writeId)!; w.state = state; w.observed = observed ?? { type: 'outcome', state, reason: notStarted ? `Helper not started (${notStarted.stage}): ${notStarted.reason}. Canonical artifacts retained; no helper workspace effect.` : authorized ? 'Authorized effect lacks observation; no replay.' : 'No publication authorization dispatched; preparation effects may be incomplete.', created: w.prepared?.created ?? [] };
    if (notStarted) { w.notStarted = notStarted; controller.abort(); }
    if (native && w.helper) w.helper = { ...w.helper, exit: native.exit.code, signal: native.exit.signal, settled: true };
    if (state === 'unknown' || state === 'conflict') { s.reservations.find(r => r.turnId === turn.id)!.state = 'blocked'; controller.abort(); }
   });
   const record = (await coding.readCodingWorkspaceStore(root)).writes.find(w => w.id === writeId)!;
   if (attempted) await owner.settleWorkspaceCall(id, callId, state === 'unknown' ? null : { kind: 'workspace-evidence', version: 1, turnId: turn.id, referenceId: writeId, sha256: workspaceHash(JSON.stringify(record)) }, !!notStarted); return record;
  });
 }
 return {readFile,writeFile};
}
