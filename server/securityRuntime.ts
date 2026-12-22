import { isDeepStrictEqual } from 'node:util';
import { readConfig } from './config.js';
import { rootIdentity } from './lifecycleStoreIO.js';
import { acquireDataRootMutation } from './dataRoot.js';
import { ordinaryOperations } from './ordinaryOperations.js';
import * as supervisor from './supervisor.js';
import { projectAuthoritySignal } from './permissions.js';
import { prepareCandidateInspection, readCandidateInspection } from './codingAgent.js';
import { inspectSecuritySnapshot } from './codingCandidate.js';
import { openResearchAgentSessions } from './agentSessions.js';
import { parseMessageReference, type MessageReference } from './agentSessionContracts.js';
import { readCandidateSnapshot } from './agentBroker.js';

export type SecurityRequest = { origin: MessageReference; taskId: string; projectId: string; bindingDigest: string };
/** Explicit internal Owner-request entry. No routes, startup execution or model. */
export async function runSecurity(raw: SecurityRequest) {
  if (!raw || Object.keys(raw).sort().join(',') !== 'bindingDigest,origin,projectId,taskId')
    throw new Error('Security request fields unavailable.');
  const input = structuredClone(raw);
  parseMessageReference(input.origin);
  if (!supervisor.canAcceptAIRequests()) throw new Error('Security Supervisor unavailable.');
  const ordinary = ordinaryOperations.acquire();
  if (!ordinary) throw new Error('Security ordinary admission closed.');
  const releaseRoot = acquireDataRootMutation();
  if (!releaseRoot) { ordinary.release(); throw new Error('Security root transition unavailable.'); }
  let began = false, owner: Awaited<ReturnType<typeof openResearchAgentSessions>> | undefined, sessionId: string | undefined;
  let detach = () => {};
  try {
    await ordinary.prepare();
    if (!supervisor.beginAIRequest('Local Security')) throw new Error('Security Supervisor closed.');
    began = true;
    const root = await rootIdentity((await readConfig()).dataRoot);
    const preflight = async () => { if (!supervisor.canAcceptAIRequests()) throw new Error('Security Supervisor closed.'); };
    const scope = await prepareCandidateInspection(root, input, preflight);
    const grant = { capability: 'coding.candidate.snapshot' as const, operation: 'read' as const,
      version: 1 as const, policyRef: 'coding.candidate.inspect' as const, scope };
    owner = await openResearchAgentSessions(root.path);
    const policySignal = projectAuthoritySignal(scope.projectId);
    function fence() {
      if (!supervisor.canAcceptAIRequests()) throw new Error('Security Supervisor closed.');
      policySignal.throwIfAborted();
      if (sessionId) owner!.executionSignal(sessionId).throwIfAborted();
    }
    async function current() {
      fence();
      await readCandidateInspection(scope, async () => fence());
      if (!isDeepStrictEqual(await rootIdentity((await readConfig()).dataRoot), root)) throw new Error('Security captured root changed.');
      fence();
    }
    const session = await owner.admitSecurity({ origin: input.origin, grant }, { check: current, fence });
    sessionId = session.id;
    const onRevoke = () => { void owner!.cancel(session.id).catch(() => owner!.markWorkUnconfirmed(session.id)); };
    policySignal.addEventListener('abort', onRevoke, { once: true });
    detach = () => policySignal.removeEventListener('abort', onRevoke);
    await owner.startPhase(session.id);
    const activeOwner = owner;
    await activeOwner.trackWork(session.id, async () => {
      await activeOwner.requirePhaseRunnable(session.id);
      const snapshot = await readCandidateSnapshot(activeOwner, session.id,
        { taskId: input.taskId, projectId: input.projectId, bindingDigest: input.bindingDigest }, current);
      await current();
      const signal = AbortSignal.any([activeOwner.executionSignal(session.id), policySignal]);
      const report = await inspectSecuritySnapshot(snapshot.candidate, signal);
      await current();
      await activeOwner.recordSecurityFindings(session.id, report);
      fence();
    });
    await current();
    const completed = await owner.completePhase(session.id);
    // Terminal completion is final; later project revocation cannot rewrite history.
    detach();
    return completed;
  } catch (error) {
    if (owner && sessionId) {
      const session = (await owner.snapshot())?.sessions.find(s => s.id === sessionId);
      if (session && ['admitted', 'running', 'cancelling'].includes(session.lifecycle)) {
        if (owner.executionSignal(sessionId).aborted) await owner.stop({ sessionId, incarnation: session.incarnation });
        else await owner.failPhase(sessionId);
      }
    }
    throw error;
  } finally {
    detach();
    if (began) supervisor.endAIRequest();
    releaseRoot();
    ordinary.release();
  }
}

/** Awaited scoped adapter. Its caller already owns dispatcher/root and Coding control. */
export async function runScopedSecurity(input:Awaited<ReturnType<typeof import('./codingAgent.js').buildCodingSecurityInput>>,signal:AbortSignal,publicationCheck:()=>Promise<void>){
 const {buildCodingSecurityInput}=await import('./codingAgent.js');
 const {readScopedCandidateSnapshot}=await import('./agentBroker.js');
 const {inspectScopedSecuritySnapshot}=await import('./codingSecurity.js');
 const {SECURITY_REFUSAL,SecurityFailure}=await import('../shared/codingSecurity.js');
 const scope=input.grant.scope,policy=projectAuthoritySignal(scope.projectId);
 const owner=await openResearchAgentSessions(scope.dataRoot.path);
 let id:string|undefined;const combined=AbortSignal.any([signal,policy]);
 const fence=()=>{combined.throwIfAborted();if(id)owner.executionSignal(id).throwIfAborted();if(!supervisor.canAcceptAIRequests())throw Error(SECURITY_REFUSAL);};
 const current=async()=>{fence();await publicationCheck();const fresh=await buildCodingSecurityInput(scope.taskId);if(!isDeepStrictEqual(fresh,input))throw Error(SECURITY_REFUSAL);fence();};
 const cancel=()=>{if(id)void owner.cancel(id).catch(()=>owner.markWorkUnconfirmed(id!));};
 try{
  await current();const origin={access:scope.origin.access,conversationId:scope.origin.conversationId,messageId:scope.origin.userMessageId,sha256:scope.origin.userTextSha256};
  const admitted=await owner.admitScopedSecurity({origin,grant:input.grant},{check:current,fence});id=admitted.id;
  combined.addEventListener('abort',cancel,{once:true});fence();await owner.startPhase(id);
  await owner.trackWork(id,async()=>{const candidate=await readScopedCandidateSnapshot(owner,id!,current);const report=await inspectScopedSecuritySnapshot(candidate,AbortSignal.any([combined,owner.executionSignal(id!)]));await current();await owner.recordScopedSecurityFindings(id!,report,candidate);fence();});
  await current();const completed=await owner.completePhase(id);await current();
  if(completed.findings?.version!==2)throw Error(SECURITY_REFUSAL);
  return {sessionId:id,report:completed.findings};
 }catch(error){
  if(id){const session=(await owner.snapshot())?.sessions.find(s=>s.id===id);
   if(session&&['admitted','running','cancelling'].includes(session.lifecycle)){
    if(combined.aborted||owner.executionSignal(id).aborted){await owner.cancel(id);await owner.stop({sessionId:id,incarnation:session.incarnation});}
    else await owner.failPhase(id);
   }
  }
  if(error instanceof SecurityFailure)throw error;
  throw Error(SECURITY_REFUSAL);
 }finally{combined.removeEventListener('abort',cancel);}
}
