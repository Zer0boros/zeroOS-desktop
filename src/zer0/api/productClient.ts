import { parseRuntimeAvailabilityV2 } from '../../../shared/contracts/runtimeAvailability';
import { boundedJsonRead } from '../../lib/zeroos/boundedJsonRead';
import type { RecoveryCheck, RecoveryConfirm, RecoveryTicket, RecoveryReceipt, PermissionView, GrantBody, RevokeBody, AccessBody, GrantReceipt, RevokeReceipt, AccessReceipt, EvidenceRow, EvidenceDetail, WriteRow, WriteDetail, CheckRow, CheckDetail, ActivityPage, StopTarget, ConnectionObservation, RuntimeConnectionObservation, ExecutionDetail, ExecutionRow, ProductCode, ProductPage, ProductThread, ThreadPublication, WorkspaceItem, WorkspacePublication, WorkspaceSelection } from './productTypes';
import { localBackendTransport } from './localTransport';
import type {ConnectionProgress} from '../state/connectionDiagnostics';
const API = localBackendTransport.origin;
const AVAILABILITY_PATH = '/runtime/availability?schema=2';
const messages: Record<ProductCode, string> = {
  INVALID_REQUEST: 'The product request is invalid. Refresh this view.',
  AUTHORITY_DENIED: 'A current Mac admin session is required. Reconnect to read again.',
  NOT_FOUND: 'The requested record is unavailable in this scope.',
  NOT_ACTIVATED: 'ZER0 project support is not enabled for this data root.',
  STALE_VIEW: 'The source changed. Refresh this view.',
  SOURCE_UNAVAILABLE: 'The retained source could not be verified.',
  WORKSPACE_BLOCKED: 'This Project is blocked. History remains available for review.',
  LIFECYCLE_UNAVAILABLE: 'The lifecycle does not permit this operation.',
  CAPACITY: 'The bounded view cannot be delivered.',
  PROFILE_UNAVAILABLE: 'The fixed CHECK profile is unavailable.',
  OWNER_REVIEW_REQUIRED: 'An explicit Mac admin review is required.',
};
export class ProductClientError extends Error {
  constructor(readonly code: ProductCode | 'OFFLINE' | 'UNKNOWN_SERVICE' | 'CONNECTION_ERROR', message?: string, readonly httpStatus:number|null=null) {
    super(message ?? (code === 'OFFLINE' ? 'Local backend unavailable. Showing last verified history.' : code === 'UNKNOWN_SERVICE' ? 'Port 8787 did not identify the expected zeroOS service. No session was requested.' : code === 'CONNECTION_ERROR' ? 'Connection could not be verified. Reconnect can retry.' : messages[code]));
  }
}
export function productFailure(error: unknown): ProductClientError {
  return error instanceof ProductClientError ? error : new ProductClientError(error instanceof TypeError ? 'OFFLINE' : 'CONNECTION_ERROR');
}
function responseError(status: number, code?: string): ProductClientError {
  return new ProductClientError(status === 401 || status === 403 ? 'AUTHORITY_DENIED' : code && Object.hasOwn(messages, code) ? code as ProductCode : 'SOURCE_UNAVAILABLE',undefined,status);
}
function checkedAvailability(value: unknown): RuntimeConnectionObservation {
  try {
    const view = parseRuntimeAvailabilityV2(value);
    const { chat } = view;
    // A cold approved selection gets its live memory check when the server opens it for this request.
    const canWakeChat = chat.selection === 'assigned' && chat.compatibility === 'supported' && chat.fit === 'fits'
      && chat.residency === 'cold' && chat.readiness === 'waiting' && chat.admission === 'unknown';
    return {
      lifecycle: view.service.lifecycle,
      acceptingAIRequests: view.service.admission === 'open' && (chat.readiness === 'ready' || canWakeChat),
      serviceAdmissionOpen: view.service.admission === 'open',
      codingReadiness: view.coding.readiness,
      modelStatusKey: JSON.stringify([chat.model, chat.residency, view.coding.model, view.coding.residency, view.codingSharesChat]),
    };
  } catch {
    throw new ProductClientError('SOURCE_UNAVAILABLE');
  }
}
export class ProductClient {
  constructor(private readonly requestFetch: typeof fetch = (...args) => fetch(...args)) {}
  private async product<T>(path: string, body?: object, timeoutMs = 15000, signal?: AbortSignal): Promise<T> {
    const { response, body: envelope } = await boundedJsonRead<{ ok?: boolean; data?: T; code?: string }>(`${API}${path.startsWith('/permissions/coding') ? path : `/coding/product/${path}`}`, {
      method: body ? 'POST' : 'GET', cache: 'no-store', credentials: 'include',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    }, { timeoutMs, signal }, 'ZER0 product request', this.requestFetch);
    if (!response.ok || envelope.ok !== true || !Object.hasOwn(envelope, 'data')) throw responseError(response.status, envelope.code);
    return envelope.data as T;
  }
  private async page<T>(path: string, filter: Record<string, string>, cursor: string | null, signal?: AbortSignal): Promise<ProductPage<T>> {
    const query = new URLSearchParams({ ...filter, limit: '25', ...(cursor === null ? {} : { cursor }) });
    const result = await this.product<ProductPage<T>>(`${path}?${query}`, undefined, 15000, signal);
    if (!Array.isArray(result.items) || !(result.nextCursor === null || typeof result.nextCursor === 'string')) throw new ProductClientError('SOURCE_UNAVAILABLE');
    return result;
  }
  async connect(signal?: AbortSignal,onProgress?:(value:ConnectionProgress)=>void): Promise<ConnectionObservation> {
    onProgress?.({stage:'health',verified:'none'});
    const read = <T>(path: string) => boundedJsonRead<T>(`${API}${path}`, { method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'error' }, { timeoutMs: 15000, signal }, 'ZER0 connection read', this.requestFetch);
    let health;
    try { health = await read<{ ok: boolean; service: string; launcherSessionValid: boolean }>('/health'); }
    catch (error) { if (error instanceof SyntaxError) throw new ProductClientError('UNKNOWN_SERVICE'); throw error; }
    if (!health.response.ok) throw new ProductClientError('CONNECTION_ERROR',undefined,health.response.status);
    if (!health.body || health.body.ok !== true || health.body.service !== localBackendTransport.service || typeof health.body.launcherSessionValid !== 'boolean') throw new ProductClientError('UNKNOWN_SERVICE');
    onProgress?.({stage:'session',verified:'api'});
    // GET /session returns 204 and installs only the existing HttpOnly cookie.
    const controller = new AbortController();
    let rejectBoundary!: (error: Error) => void;
    const boundary = new Promise<never>((_resolve, reject) => { rejectBoundary = reject; });
    const cancel = () => { controller.abort(); rejectBoundary(new DOMException('Connection cancelled.', 'AbortError')); };
    if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => { controller.abort(); rejectBoundary(new ProductClientError('CONNECTION_ERROR')); }, 15000);
    try {
      const requestFetch = this.requestFetch;
      const session = await Promise.race([requestFetch(`${API}/session`, { method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'error', signal: controller.signal }), boundary]);
      if (!session.ok) throw responseError(session.status);
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
    onProgress?.({stage:'lifecycle',verified:'session'});
    const status = await read<unknown>(AVAILABILITY_PATH);
    if (!status.response.ok) throw responseError(status.response.status);
    const availability = checkedAvailability(status.body);
    onProgress?.({stage:'lifecycle',verified:'authenticated'});
    return { ...availability, sessionChanged: !health.body.launcherSessionValid };
  }
  workspaces(cursor: string | null = null) { return this.page<WorkspaceItem>('workspaces', {}, cursor); }
  threads(workspaceId: string, cursor: string | null = null) { return this.page<ProductThread>('threads', { workspaceId }, cursor); }
  executions(threadId: string, cursor: string | null = null) { return this.page<ExecutionRow>('executions', { threadId }, cursor); }
  execution(executionId: string, signal?: AbortSignal) { return this.product<ExecutionDetail>(`execution?${new URLSearchParams({ executionId })}`, undefined, 15000, signal); }
  activity(executionId: string, cursor: string | null = null, signal?: AbortSignal) { return this.product<ActivityPage>(`activity?${new URLSearchParams({ executionId, ...(cursor === null ? {} : { cursor }) })}`, undefined, 15000, signal); }
  evidence(executionId: string, cursor: string | null = null, signal?: AbortSignal) { return this.page<EvidenceRow>('evidence', { executionId }, cursor, signal); }
  evidenceDetail(executionId: string, evidenceId: string, signal?: AbortSignal) { return this.product<EvidenceDetail>(`evidence?${new URLSearchParams({ executionId, evidenceId })}`, undefined, 15000, signal); }
  writes(executionId: string, cursor: string | null = null, signal?: AbortSignal) { return this.page<WriteRow>('writes', { executionId }, cursor, signal); }
  writeDetail(executionId: string, writeId: string, signal?: AbortSignal) { return this.product<WriteDetail>(`writes?${new URLSearchParams({ executionId, writeId, content: 'pair' })}`, undefined, 15000, signal); }
  checks(executionId: string, cursor: string | null = null, signal?: AbortSignal) { return this.page<CheckRow>('checks', { executionId }, cursor, signal); }
  checkDetail(executionId: string, jobId: string, signal?: AbortSignal) { return this.product<CheckDetail>(`checks?${new URLSearchParams({ executionId, jobId })}`, undefined, 15000, signal); }
  stop(target: StopTarget) { return this.product<ExecutionDetail>('stop', { executionId: target.executionId, sessionId: target.sessionId, incarnation: target.incarnation }); }
  async lifecycle(signal?: AbortSignal) {
    const { response, body } = await boundedJsonRead<unknown>(`${API}${AVAILABILITY_PATH}`, { method: 'GET', credentials: 'include', cache: 'no-store' }, { timeoutMs: 15000, signal }, 'ZER0 lifecycle read', this.requestFetch);
    if (!response.ok) throw responseError(response.status);
    return checkedAvailability(body);
  }
  permissions(workspaceId: string, cursor: string | null = null, signal?: AbortSignal) {
    return this.product<PermissionView>(`/permissions/coding?${new URLSearchParams({ workspaceId, limit: '25', ...(cursor === null ? {} : { cursor }) })}`, undefined, 15000, signal);
  }
  grant(body: GrantBody) { return this.product<GrantReceipt>('/permissions/coding/grants', { workspaceId: body.workspaceId, grantId: body.grantId, expectedRevision: body.expectedRevision, rootBinding: body.rootBinding, operations: body.operations, scopes: body.scopes, checkProfiles: body.checkProfiles, confirm: true }); }
  revoke(body: RevokeBody) { return this.product<RevokeReceipt>('/permissions/coding/revoke-grant', { workspaceId: body.workspaceId, grantId: body.grantId, expectedRevision: body.expectedRevision, confirm: true }); }
  accessDecision(body: AccessBody) { return this.product<AccessReceipt>('access-decision', { requestId: body.requestId, decision: body.decision, expectedRevision: body.expectedRevision, previewDigest: body.previewDigest, confirm: true }); }
  recoveryCheck(body: RecoveryCheck) { return this.product<RecoveryTicket>('recovery/check', { kind: body.kind, targetId: body.targetId, consent: true }); }
  recoveryConfirm(body: RecoveryConfirm) { return this.product<RecoveryReceipt>('recovery/confirm', { reviewId: body.reviewId, action: body.action, idempotencyId: body.idempotencyId, consent: true }); }
  selectWorkspace(projectId: string | null) { return this.product<WorkspaceSelection>('workspace-selection', { projectId }, 130000); }
  publishWorkspace(selectionId: string) { return this.product<WorkspacePublication>('workspaces', { selectionId, confirm: true }); }
  createThread(workspaceId: string, threadId: string) { return this.product<ThreadPublication>('threads', { workspaceId, threadId, confirm: true }); }
}
