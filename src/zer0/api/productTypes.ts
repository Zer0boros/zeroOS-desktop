import type { RuntimeAvailabilityV2 } from '../../../shared/contracts/runtimeAvailability';
/** Explicit P1–P3 client projections from codingProductRead/Execution/Provisioning.
 * IDs, bindings, flags and historical receipts are server observations, never authority. */
export type ProductCode = 'INVALID_REQUEST' | 'AUTHORITY_DENIED' | 'NOT_FOUND' | 'NOT_ACTIVATED' | 'STALE_VIEW' | 'SOURCE_UNAVAILABLE' | 'WORKSPACE_BLOCKED' | 'LIFECYCLE_UNAVAILABLE' | 'CAPACITY' | 'PROFILE_UNAVAILABLE' | 'OWNER_REVIEW_REQUIRED';
export interface ProductPage<T> { items: T[]; nextCursor: string | null }
export interface RegisteredWorkspace {
  kind: 'workspace'; id: string; label: string; registeredAt: number; rootBinding: string;
  matchingCodingProjectIds: string[]; grantIds: string[]; grantCount: number; grantIdsTruncated: boolean;
  authorityState: 'active' | 'revoked' | 'none'; workState: 'available' | 'blocked' | 'isolated';
}
export interface CodingProject {
  kind: 'coding-project'; id: string; label: string; registeredAt: number;
  allowedRoots: string[]; approvalBinding: string; workState: 'unverified';
}
export type WorkspaceItem = RegisteredWorkspace | CodingProject;
export interface ProductThread {
  id: string; workspaceId: string; revision: number; turnCount: number; lastTurnId: string | null; lastExecutionId: string | null;
}
export interface ExecutionRow {
  turnId: string; executionId: string | null; threadId: string; turnState: string; phase: string | null;
  outcome: string | null; publicationAcknowledged: boolean; previousExecutionId: string | null;
  requestPreview: string; requestPreviewTruncated: boolean;
}
export interface ExecutionDetail {
  executionId: string; threadId: string; turnId: string; threadRevision: number; requestText: string;
  phase: string; outcome: string | null; publicationAcknowledged: boolean; previousExecutionId: string | null;
  selection: { provider: string; model: string; runtime: string; mode: 'chat' | 'coding'; maxTokens: number; temperature: number };
  budget: { generations: number; tools: number; checks: number; pendingAccess: number; dispatchDeadline: number };
  answer: string | null; pause: { reason: string; summary: string | null; nextAction: string } | null;
  live: boolean; stopTarget: { executionId: string; sessionId: string; incarnation: string } | null;
  historyInert: boolean; workspaceIsolated: boolean; scopeBlocked: boolean;
  recovery: { callerSettled: boolean; workspaceAction: string | null; checkBlocked: boolean; requiresOwnerReview: boolean };
  pendingAccess: unknown;
}
export interface WorkspaceReview {
  cancelled: false; selectionId: string; expiresAt: number; label: string; canonicalPath: string;
  rootBinding: string; existingWorkspaceId: string | null; suggestedScopes: { kind: 'subtree'; path: string }[];
}
export type WorkspaceSelection = { cancelled: true } | WorkspaceReview;
export interface WorkspacePublication { workspaceId: string; created: boolean }
export interface ThreadPublication { threadId: string; workspaceId: string; revision: number; created: boolean }
export interface RuntimeConnectionObservation {
  lifecycle: RuntimeAvailabilityV2['service']['lifecycle'];
  /** Ordinary Chat can submit to a ready or eligible cold model. Coding uses service admission. */
  acceptingAIRequests: boolean;
  serviceAdmissionOpen: boolean;
  codingReadiness: RuntimeAvailabilityV2['coding']['readiness'];
  /** Invalidate read-only status when the displayed model changes without affecting admission. */
  modelStatusKey?: string;
}
export interface ConnectionObservation extends RuntimeConnectionObservation { sessionChanged: boolean }

export type StopTarget = NonNullable<ExecutionDetail['stopTarget']>;
export interface ActivityEvent { id: string; order: number; at: number | null; kind: string; event: string; callId: string | null; readOutcome?: { version: 1; outcome: 'ok' | 'denied' | 'cancelled' | 'stale' | 'unknown' } }
export interface ActivityPage { executionId: string; activities: ActivityEvent[]; cursor: string }

/** Exact retained projections from codingProductReceipts; no current filesystem truth. */
export interface EvidenceRow {
  id: string; turnId: string; relativePath: string; sourceSha256: string; sourceBytes: number;
  extractionKind: 'text' | 'html' | 'pdf' | 'docx'; extractionSha256: string;
  coverage: { kind: 'byte-range' | 'text-lines' | 'pdf-pages' | 'docx-paragraphs' | 'directory-page'; start: number; end: number; total: number | null; complete: boolean };
  limitations: string[]; createdAt: number;
}
export interface EvidenceDetail extends EvidenceRow {
  content: { kind: 'text' | 'directory'; text: string | null; entries: { name: string; kind: string }[] | null };
  contentSha256: string;
}
export interface RetainedComparison {
  kind: 'before-after'; beforeText: string | null; afterText: string | null; beforeAbsent: boolean;
  complete: boolean; unavailableReason: null | 'missing' | 'too_large' | 'invalid_text';
}
export interface WriteRow {
  id: string; turnId: string; callId: string; operation: string; relativePath: string; historicalState: string;
  result: string; helperSettled: boolean; notStarted: boolean; beforeSha256: string | null;
  proposedAfterSha256: string; observedAfterSha256: string | null; recoveryDisposition: string | null; comparisonAvailable: boolean;
}
export interface WriteDetail extends WriteRow { comparison: RetainedComparison }
export type CheckResult = 'PASS' | 'FAIL' | 'CANCELLED' | 'NOT_STARTED' | 'UNAVAILABLE' | 'UNKNOWN' | null;
export interface CheckRow {
  jobId: string; executionId: string; turnId: string; callId: string | null; profileId: string; checkKind: 'typecheck' | 'tests';
  historicalState: string; originalResult: CheckResult; effectiveResult: CheckResult; progress: 'unknown' | 'pending' | 'terminal';
  recovery: { phase: string; outcome: string; cleanup: string } | null; checkBlocked: boolean; freshness: 'unverified'; runnable: false;
}
export interface CheckStream { text: string; bytes: number; retainedBytes: number; omittedBytes: number; sha256: string; redacted: boolean }
export interface CheckDetail extends CheckRow {
  output: { exitCode: number | null; exitSignal: string | null; startedAt: number | null; finishedAt: number | null; durationMs: number | null; reasonCode: string; stdout: CheckStream; stderr: CheckStream; limitations: string[] } | null;
}

export type PermissionOperation = 'read' | 'edit' | 'create' | 'check';
export interface PermissionScope { id: string | null; kind: 'root' | 'file' | 'subtree'; path: string }
export interface FixedCheckProfile { id: string; revision: number; sha256: string; checkKind: 'typecheck' | 'tests'; available: boolean }
export interface GrantProfile { id: string; revision: number; sha256: string; inputScopeIds: string[] }
export interface PermissionGrant { id: string; source: 'caller' | 'workspace'; revision: number; operations: PermissionOperation[]; scopes: PermissionScope[]; checkProfiles: GrantProfile[]; grantedAt: number; revokedAt: number | null }
export interface PermissionView { workspaceId: string; peRevision: number; rootBinding: string; profiles: FixedCheckProfile[]; profileAvailability: 'available' | 'unavailable'; grants: ProductPage<PermissionGrant> }
export interface GrantDraft { operations: PermissionOperation[]; scopes: { id: string; kind: 'file' | 'subtree'; path: string }[]; checkProfiles: GrantProfile[] }
export interface GrantBody extends GrantDraft { workspaceId: string; grantId: string; expectedRevision: number; rootBinding: string; confirm: true }
export interface RevokeBody { workspaceId: string; grantId: string; expectedRevision: number; confirm: true }
export interface AccessBody { requestId: string; decision: 'accept' | 'decline'; expectedRevision: number; previewDigest: string | null; confirm: true }
export interface GrantReceipt { workspaceId: string; grantId: string; revision: number; peRevision: number; created: boolean }
export interface RevokeReceipt { workspaceId: string; grantId: string; revision: number; peRevision: number; revokedAt: number }
export interface AccessReceipt { requestId: string; decision: 'accept' | 'decline'; state: 'accepted' | 'declined'; grantId: string | null; peRevision: number; acknowledged: true }
export interface PendingAccess {
  requestId: string; executionId: string; relativePath: string; operation: PermissionOperation; extent: 'file' | 'subtree'; profileId: string | null; reason: string;
  sourcePeRevision: number; state: 'pending' | 'accepted' | 'declined'; acknowledged: boolean; peRevision: number; decision: 'accept' | 'decline' | null;
  acknowledgementPending: boolean; completionPending: boolean;
  decisionPreview: { peRevision: number; operations: PermissionOperation[]; scopes: {id:string;kind:string;path:string}[]; checkProfiles: GrantProfile[]; previewDigest: string } | null;
}

/** P12 product projection. The underlying recovery ticket/source proof stays server-owned. */
export type RecoveryKind = 'workspace' | 'check-job' | 'caller';
export interface RecoveryCheck { kind: RecoveryKind; targetId: string; consent: true }
export interface RecoveryConfirm { reviewId: string; action: string; idempotencyId: string; consent: true }
export interface RecoveryTicket {
  reviewId: string; kind: RecoveryKind; targetId: string; expiresAt: number; actions: string[];
  summary: {originalState:string;effectiveState:string;live:boolean|null;workspaceIsolated:boolean;checkBlocked:boolean};
  consequences: string[];
}
export interface RecoveryReceipt { kind:RecoveryKind;targetId:string;action:string;duplicate:boolean;state:'applied'|'pending';effectiveState:string }
