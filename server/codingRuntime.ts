import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { openCodingAgentSessions } from './agentSessions.js';
import { parseCodingCallRequest, type CodingCallRequest, type CodingCandidateResult } from './agentSessionContracts.js';
import { prepareCodingRuntimeAdmission } from './codingAgent.js';

/** One fixed in-process delivery slot. It observes the same promise, never a
 * queue or durable dispatch instruction. Recovered history cannot create it. */
function candidateDelivery(request: CodingCallRequest, execute: () => Promise<CodingCandidateResult | null>) {
  let pending: Promise<CodingCandidateResult | null> | undefined;
  return (delivery: CodingCallRequest) => {
    const parsed = parseCodingCallRequest(delivery);
    if (!isDeepStrictEqual(parsed, request)) return Promise.reject(new Error('Conflicting Coding candidate delivery.'));
    return pending ??= execute();
  };
}

type CodingOwner = Awaited<ReturnType<typeof openCodingAgentSessions>>;
const deliveries = new WeakMap<CodingOwner, Map<string, ReturnType<typeof candidateDelivery>>>();
/** Only a freshly registered server call has a delivery slot. A stored request
 * or new owner alone cannot dispatch anything, including after recovery. */
export function deliverCodingCandidate(owner: CodingOwner, request: CodingCallRequest): Promise<CodingCandidateResult | null> {
  const parsed = parseCodingCallRequest(request);
  const deliver = deliveries.get(owner)?.get(parsed.callId);
  if (!deliver) return Promise.reject(new Error('Coding candidate delivery is unavailable.'));
  return deliver(parsed);
}

/** Trusted internal entry, reachable only while Coding owns a fresh queued
 * submission. Product dispatch owns it in the background; no restart/fallback. */
export async function executeCodingRuntimeTask(taskId: string) {
  const admission = await prepareCodingRuntimeAdmission(taskId);
  const owner = await openCodingAgentSessions(admission.origin.dataRoot.path);
  await admission.check();
  const session = await owner.admitCoding({ origin: admission.origin, envelope: admission.envelope, provider: null });
  admission.bindStop(admission.origin, () => owner.stop({ sessionId: session.id, incarnation: session.incarnation }));
  const onRevoke = () => { void owner.cancel(session.id).catch(() => { owner.markWorkUnconfirmed(session.id); }); };
  admission.authoritySignal.addEventListener('abort', onRevoke, { once: true });
  const request: CodingCallRequest = { callId: `ac_${randomUUID()}`, capability: 'coding.task.candidate', version: 1,
    operation: 'generate', taskId, projectId: admission.origin.projectId, submission: admission.origin.submission };
  const deliver = candidateDelivery(request, () => owner.trackWork(session.id, async () => {
    let attempted = false;
    try {
      await admission.check();
      await owner.startCoding(session.id);
      await admission.check();
      await owner.requestCodingCall(session.id, request);
      await admission.check();
      await owner.attemptCodingCall(session.id, request.callId);
      attempted = true;
      await admission.check();
      await owner.requireCodingRunnable(session.id);
      await admission.check();
      await admission.execute(owner.executionSignal(session.id));
      if (admission.unconfirmed()) { owner.markWorkUnconfirmed(session.id); await owner.interrupt(session.id); return null; }
      await admission.check();
      const receipt = await admission.receipt();
      await admission.check();
      await owner.completeCodingCall(session.id, request.callId, receipt);
      return receipt;
    } catch {
      if (admission.unconfirmed()) { owner.markWorkUnconfirmed(session.id); await owner.interrupt(session.id); return null; }
      if (owner.executionSignal(session.id).aborted) return null;
      if (attempted) await owner.failCodingCall(session.id, request.callId);
      await owner.failCoding(session.id);
      // Existing Coding task status/evidence is canonical; no successful receipt.
      return null;
    }
  }));
  let slots = deliveries.get(owner);
  if (!slots) { slots = new Map(); deliveries.set(owner, slots); }
  slots.set(request.callId, deliver);
  try {
    const receipt = await deliverCodingCandidate(owner, request);
    // trackWork's release handler runs before this continuation. No reciprocal
    // wait on Coding's outer reservation or session completion inside work.
    if (owner.executionSignal(session.id).aborted) {
      if (!admission.unconfirmed() && !owner.isClosing) await owner.stop({ sessionId: session.id, incarnation: session.incarnation });
    } else if (receipt) await owner.completeCoding(session.id, receipt);
    return { sessionId: session.id, receipt };
  } finally { admission.authoritySignal.removeEventListener('abort', onRevoke); }
}
