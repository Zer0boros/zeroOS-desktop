/** Frozen zeroos-mobile-invitations-v1 wire; presence of these types advertises no runtime capability. */
export const P3_MOBILE_CONTRACT = 'zeroos-mobile-invitations-v1' as const;
export const P3_MOBILE_LIMITS = Object.freeze({bodyBytes: 8192, responseBytes: 32768, depth: 16, enrollmentMs: 120000, approvalMs: 60000});
export type MobileApprovalKey = Readonly<{profile: 'p256-biometry-current-set-v1'; publicKey: string}>;
export type MobilePeer = Readonly<{stableId: string; nodeKey: string; tag: string}>;
export type MobileEnrollBegin = Readonly<{kind: 'device-key-v2'; invitation: string; browserKey: string; publicKey: string; approvalKey: MobileApprovalKey}>;
export type MobileEnrollFinish = Readonly<{kind: 'device-key-v2'; id: string; signature: string; approvalSignature: string}>;
export type MobileInviteCreate = Readonly<{version: 1; requestId: string; displayName: string; expectedRevision: number; grantRevision: number}>;
export type MobileInviteStatus = Readonly<{version: 1; requestId: string}>;
export type MobileInviteReason='none'|'provider-unavailable'|'provider-uncertain'|'publication-uncertain'|'delivery-unavailable'|'permission-changed'|'expired'|'capacity'|'lookup-unavailable';
export type MobileInviteData=Readonly<{version:1;requestId:string;state:'pending'|'prepared'|'not-created'|'person-created'|'unknown';reason:MobileInviteReason;targetId:string|null;invitationId:string|null;checkedAt:number;expiresAt:number|null;delivery:null|Readonly<{text:string;passphrase:string;keyUntil:number}>}>;
export type MobileCapabilities=Readonly<{version:1;contract:typeof P3_MOBILE_CONTRACT;invite:'ready'|'not-permitted'|'provider-unavailable'|'temporarily-unavailable';approve:'ready'|'not-permitted'|'approval-key-unavailable'|'temporarily-unavailable'}>;
export type MobileApprovalTarget = Readonly<{targetId: string; accountRevision: number; remoteRevision: number; credentialId: string; readBack: string}>;
export type MobileApprovalChallenge = Readonly<{version: 1; requestId: string; grantRevision: number; target: MobileApprovalTarget}>;
export type MobileApprovalComplete = Readonly<{version: 1; challengeId: string; signature: string}>;
export type MobileApprovalStatus = Readonly<{version: 1; challengeId: string}>;
export type MobileRequests = {
  '/enroll/begin': MobileEnrollBegin;
  '/enroll/finish': MobileEnrollFinish;
  '/users/phone-invitations': MobileInviteCreate;
  '/users/phone-invitations/status': MobileInviteStatus;
  '/users/approvals/challenge': MobileApprovalChallenge;
  '/users/approvals/complete': MobileApprovalComplete;
  '/users/approvals/status': MobileApprovalStatus;
};
export type MobileEnrollmentIntent = Readonly<{
  version: 2; serverId: string; origin: string; storeId: string; epoch: number; generation: number;
  targetId: string; accountRevision: number; invitationId: string; ceremonyId: string; credentialId: string;
  challenge: string; issuedAt: number; expiresAt: number; peer: MobilePeer;
  browserKey: string; publicKey: string; approvalKey: MobileApprovalKey; displayName: string;
}>;
export type MobileApprovalActor = Readonly<{
  accountId: string; accountRevision: number; sessionId: string; credentialId: string; credentialRevision: number;
  approvalKeyId: string; approvalKeyRevision: number; grantRevision: number; rolesRevision: number; peer: MobilePeer;
}>;
export type MobileApprovalIntentTarget = MobileApprovalTarget & Readonly<{
  invitationId: string; credentialRevision: number; approvalKeyId: string | null; displayName: string;
}>;
export type MobileApprovalIntent = Readonly<{
  version: 1; requestId: string; challengeId: string; nonce: string; issuedAt: number; expiresAt: number;
  serverId: string; origin: string; storeId: string; epoch: number; generation: number; configurationSha256: string;
  actor: MobileApprovalActor; target: MobileApprovalIntentTarget;
}>;
export type MobileApprovalReceipt=Readonly<{challengeId:string;intentSha256:string;targetId:string;credentialId:string;approvedAt:number;accountRevision:number;remoteRevision:number;credentialRevision:number}>;
export type MobileApprovalData=Readonly<{version:1;challengeId:string;state:'pending'|'approved'|'expired'|'stale'|'unknown';checkedAt:number;receipt:MobileApprovalReceipt|null;targetActive:boolean|null}>;
