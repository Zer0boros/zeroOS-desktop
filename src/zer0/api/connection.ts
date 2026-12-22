import { parseRuntimeAvailabilityV2, runtimeAvailabilityPresentation, type RuntimeAvailability } from '../../../shared/contracts/runtimeAvailability';
import { boundedJsonRead } from '../../lib/zeroos/boundedJsonRead';
import type { ExecutionDetail } from './productTypes';
import { localBackendTransport } from './localTransport';
const API = localBackendTransport.origin;
export type CallerSelection = ExecutionDetail['selection'];
export interface SubmitBody { threadId: string; expectedRevision: number; idempotencyId: string; requestText: string; selection: CallerSelection; grantIds: string[]; priorEvidenceIds: string[]; previousExecutionId: string | null }
export type RuntimeObservation = RuntimeAvailability['runtime'];
export interface AdmissionReadiness { eligible: boolean; reason: string; selection: CallerSelection | null; model: string | null; observation?: RuntimeObservation }
export interface ReadinessSource { read(): Promise<AdmissionReadiness> }
/** P13 is residency observation only. No installed qualification API exists. */
export class ConnectionClient implements ReadinessSource {
  constructor(private readonly requestFetch: typeof fetch = (...args) => fetch(...args)) {}
  async read(): Promise<AdmissionReadiness> {
    const read = <T>(route: string) => boundedJsonRead<T>(`${API}${route}`, { method: 'GET', credentials: 'include', cache: 'no-store' }, { timeoutMs: 15000 }, 'ZER0 readiness read', this.requestFetch);
    const result = await read<unknown>('/runtime/availability?schema=2');
    if (!result.response.ok) throw new Error('Model status unavailable');
    const view = parseRuntimeAvailabilityV2(result.body);
    const observation = runtimeAvailabilityPresentation(view);
    return { eligible: false, selection: null, model: observation.model, observation,
      reason: view.coding.readiness === 'ready' ? 'ZER0 Coding qualification pending — this computer' : 'Coding model unavailable · qualification pending — this computer' };
  }
}
export class CallerRefusal extends Error {
  constructor(readonly definite: boolean, message: string) { super(message); }
}
const refusals: Record<string, string> = {
  CONTINUE_STATE: 'This task is not eligible for Continue.', ACCESS_DECISION_PENDING: 'The recorded ACCESS decision must be resolved and acknowledged first.',
  THREAD_REVISION: 'The thread changed. Refresh its history before a new Send.', FOLLOWUP_STATE: 'This task is not eligible for a follow-up.',
  PROVIDER_SELECTION: 'The selected coding model is unavailable.', PROVIDER_UNAVAILABLE: 'The coding provider is unavailable.', SUPERVISOR_NOT_READY: 'The backend is not ready for admission.',
  OWNER_REQUEST: 'The request exceeds the accepted limits.', IDEMPOTENCY: 'The request identity is invalid.', WORKSPACE_BLOCKED: 'This Project is blocked or isolated.',
  ACTIVATION_PAIR: 'Coding admission is not enabled for this data root.', FROZEN_COUNT: 'Existing Project grants are required for admission.', CALLER_TOOLS_UNAVAILABLE: 'The trusted caller tools are unavailable.',
};
export class CallerClient {
  constructor(private readonly requestFetch: typeof fetch = (...args) => fetch(...args)) {}
  submit(body: SubmitBody): Promise<string> { return this.admit('submit', body); }
  continue(body: SubmitBody): Promise<string> { return this.admit('continue', body); }
  private async admit(action: 'submit' | 'continue', body: SubmitBody): Promise<string> {
    const result = await boundedJsonRead<{ ok: boolean; code?: string; error?: { message?: string }; data?: { duplicate: boolean; executionId?: string; stored?: { executionId?: string } } }>(`${API}/coding/caller/${action}`, { method: 'POST', credentials: 'include', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, { timeoutMs: 15000 }, 'ZER0 admission', this.requestFetch);
    if (!result.response.ok || !result.body.ok) {
      // RB3 clean A9 (Ruling 13): only a 401 asks for a reconnect; a 403 is a refusal like any other.
      if (result.response.status === 401) throw new CallerRefusal(true, 'An Admin session is required. Reconnect first.');
      const reason = result.body.error?.message;
      throw new CallerRefusal(!!reason && Object.hasOwn(refusals, reason), reason && Object.hasOwn(refusals, reason) ? refusals[reason] : 'The caller could not confirm admission.');
    }
    const id = result.body.data?.duplicate ? result.body.data.stored?.executionId : result.body.data?.executionId;
    if (typeof id !== 'string' || !id.startsWith('ce_')) throw new Error('Admission receipt unavailable');
    // POST answer/status text is not the P3 verified public presentation source.
    return id;
  }
}
