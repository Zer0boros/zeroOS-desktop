/** Pure new-mobile wire boundary. No route, store, provider, session or approval authority. */
import {deviceBytes, deviceCount, deviceDigest, deviceHash, deviceLP, devicePeer, deviceRawKey, deviceService, verifyDeviceSignature} from './deviceKeyCrypto.js';
import {parseP3Json} from './p3HttpProtocol.js';
import {P3_MOBILE_LIMITS, type MobileRequests, type MobileEnrollmentIntent, type MobileApprovalIntent} from '../shared/contracts/p3Mobile.js';

export class MobileProtocolError extends Error {
  readonly code = 'MOBILE_INVALID';
  constructor() { super('Mobile request unavailable.'); this.name = 'MobileProtocolError'; }
}
function must(value: unknown): asserts value { if (!value) throw new MobileProtocolError(); }
function boundary<T>(run: () => T): T { try { return run(); } catch { throw new MobileProtocolError(); } }
function closed(value: unknown, names: readonly string[]): asserts value is Record<string, unknown> {
  must(value && typeof value === 'object' && !Array.isArray(value));
  const keys = Object.keys(value);
  must(keys.length === names.length && names.every(name => Object.hasOwn(value, name)));
}
function count(value: unknown, positive = false): void { must(deviceCount(value) && !Object.is(value, -0) && (!positive || value > 0)); }
function person(value: unknown): void { must(typeof value === 'string' && /^person_[a-f0-9]{32}$/.test(value)); }
function fingerprint(value: unknown): void { must(typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value)); }
function name(value: unknown): void {
  must(typeof value === 'string' && value.length >= 1 && value.length <= 80 && value === value.trim() && !/[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(value));
}
function approvalKey(value: unknown): void {
  closed(value, ['profile', 'publicKey']); must(value.profile === 'p256-biometry-current-set-v1'); deviceRawKey(value.publicKey);
}
function keys(value: Record<string, unknown>): void {
  deviceRawKey(value.browserKey); deviceRawKey(value.publicKey); approvalKey(value.approvalKey);
  const key = value.approvalKey as {publicKey: string};
  must(new Set([value.browserKey, value.publicKey, key.publicKey]).size === 3);
}

/** Only plain data is accepted. Charge output before traversal can expand shared object graphs. */
function canonical(value: unknown, limit: number = P3_MOBILE_LIMITS.responseBytes): string {
  let remaining = limit, nodes = 0;
  const charge = (text: string): string => { remaining -= Buffer.byteLength(text); must(remaining >= 0); return text; };
  const quoted = (text: string): string => {
    must(text.length <= remaining && !/[\ud800-\udfff]/u.test(text));
    return charge(JSON.stringify(text));
  };
  const visit = (item: unknown, depth: number): string => {
    must(depth <= P3_MOBILE_LIMITS.depth && ++nodes <= limit && remaining > 0);
    if (item === null || typeof item === 'boolean') return charge(JSON.stringify(item));
    if (typeof item === 'number') { count(item); return charge(String(item)); }
    if (typeof item === 'string') return quoted(item);
    must(item && typeof item === 'object' && (Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null));
    // No current mobile request/intent schema contains arrays. Never invoke object accessors.
    const names = Reflect.ownKeys(item);
    must(names.length <= remaining && names.every(key => typeof key === 'string' && key.length <= remaining && /^[\x20-\x7e]+$/.test(key)));
    const parts = [charge('{')];
    for (const [index, key] of (names as string[]).sort().entries()) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
      must(descriptor.enumerable && Object.hasOwn(descriptor, 'value'));
      if (index) parts.push(charge(','));
      parts.push(quoted(key), charge(':'), visit(descriptor.value, depth + 1));
    }
    parts.push(charge('}')); return parts.join('');
  };
  return visit(value, 1);
}
function encoded(value: unknown, limit: number): string { return canonical(value, limit); }
function freeze(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  for (const child of Object.values(value)) freeze(child);
  Object.freeze(value);
}
function snapshot(value: unknown, limit = P3_MOBILE_LIMITS.responseBytes): unknown { return JSON.parse(encoded(value, limit)); }
const targetNames = ['targetId', 'accountRevision', 'remoteRevision', 'credentialId', 'readBack'] as const;
function targetFields(target: Record<string, unknown>): void {
  person(target.targetId); count(target.accountRevision); count(target.remoteRevision); deviceBytes(target.credentialId, 16); must(deviceDigest(target.readBack));
}
function request(path: keyof MobileRequests, value: unknown): void {
  switch (path) {
    case '/enroll/begin':
      closed(value, ['kind', 'invitation', 'browserKey', 'publicKey', 'approvalKey']); must(value.kind === 'device-key-v2'); deviceBytes(value.invitation, 32); keys(value); return;
    case '/enroll/finish':
      closed(value, ['kind', 'id', 'signature', 'approvalSignature']); must(value.kind === 'device-key-v2'); deviceBytes(value.id, 16); deviceBytes(value.signature, 64); deviceBytes(value.approvalSignature, 64); return;
    case '/users/phone-invitations':
      closed(value, ['version', 'requestId', 'displayName', 'expectedRevision', 'grantRevision']); must(value.version === 1); deviceBytes(value.requestId, 16); name(value.displayName); count(value.expectedRevision); count(value.grantRevision, true); return;
    case '/users/phone-invitations/status':
      closed(value, ['version', 'requestId']); must(value.version === 1); deviceBytes(value.requestId, 16); return;
    case '/users/approvals/challenge':
      closed(value, ['version', 'requestId', 'grantRevision', 'target']); must(value.version === 1); deviceBytes(value.requestId, 16); count(value.grantRevision, true); closed(value.target, targetNames); targetFields(value.target); return;
    case '/users/approvals/complete':
      closed(value, ['version', 'challengeId', 'signature']); must(value.version === 1); deviceBytes(value.challengeId, 16); deviceBytes(value.signature, 64); return;
    case '/users/approvals/status':
      closed(value, ['version', 'challengeId']); must(value.version === 1); deviceBytes(value.challengeId, 16); return;
    default: throw new MobileProtocolError();
  }
}

/** Ingress must still authenticate the ACTUAL body, session and trusted peer before any effect. */
export function parseMobileRequest<P extends keyof MobileRequests>(path: P, bytes: Uint8Array): MobileRequests[P] {
  return boundary(() => {
    const value = parseP3Json(bytes, P3_MOBILE_LIMITS.bodyBytes, true);
    const text = encoded(value, P3_MOBILE_LIMITS.bodyBytes); request(path, value);
    if (path === '/enroll/begin') must(Buffer.from(bytes).equals(Buffer.from(text)));
    freeze(value); return value as MobileRequests[P];
  });
}
function commonIntent(value: Record<string, unknown>, lifetime: number): string {
  const service = deviceService({serverId: value.serverId, origin: value.origin});
  must(typeof value.storeId === 'string' && value.storeId.length > 0 && value.storeId.length <= 80);
  count(value.epoch); count(value.generation); count(value.issuedAt); count(value.expiresAt);
  must((value.expiresAt as number) > (value.issuedAt as number) && (value.expiresAt as number) - (value.issuedAt as number) <= lifetime);
  return service.serverId;
}
export function validateMobileEnrollmentIntent(input: unknown): MobileEnrollmentIntent {
  return boundary(() => {
    const value = snapshot(input);
    closed(value, ['version', 'serverId', 'origin', 'storeId', 'epoch', 'generation', 'targetId', 'accountRevision', 'invitationId', 'ceremonyId', 'credentialId', 'challenge', 'issuedAt', 'expiresAt', 'peer', 'browserKey', 'publicKey', 'approvalKey', 'displayName']);
    must(value.version === 2); const serverId = commonIntent(value, P3_MOBILE_LIMITS.enrollmentMs);
    person(value.targetId); count(value.accountRevision); name(value.displayName);
    for (const id of [value.invitationId, value.ceremonyId, value.credentialId]) deviceBytes(id, 16);
    deviceBytes(value.challenge, 32); devicePeer(value.peer, serverId); keys(value);
    freeze(value); return value as unknown as MobileEnrollmentIntent;
  });
}
export function validateMobileApprovalIntent(input: unknown): MobileApprovalIntent {
  return boundary(() => {
    const value = snapshot(input);
    closed(value, ['version', 'requestId', 'challengeId', 'nonce', 'issuedAt', 'expiresAt', 'serverId', 'origin', 'storeId', 'epoch', 'generation', 'configurationSha256', 'actor', 'target']);
    must(value.version === 1); const serverId = commonIntent(value, P3_MOBILE_LIMITS.approvalMs);
    deviceBytes(value.requestId, 16); deviceBytes(value.challengeId, 16); deviceBytes(value.nonce, 32); must(deviceDigest(value.configurationSha256));
    const actor = value.actor;
    closed(actor, ['accountId', 'accountRevision', 'sessionId', 'credentialId', 'credentialRevision', 'approvalKeyId', 'approvalKeyRevision', 'grantRevision', 'rolesRevision', 'peer']);
    person(actor.accountId); count(actor.accountRevision); count(actor.rolesRevision);
    must(typeof actor.sessionId === 'string' && /^s_[A-Za-z0-9_-]{12}$/.test(actor.sessionId)); deviceBytes(actor.credentialId, 16);
    count(actor.credentialRevision, true); count(actor.approvalKeyRevision, true); count(actor.grantRevision, true); fingerprint(actor.approvalKeyId); devicePeer(actor.peer, serverId);
    const target = value.target;
    closed(target, [...targetNames, 'invitationId', 'credentialRevision', 'approvalKeyId', 'displayName']); targetFields(target);
    deviceBytes(target.invitationId, 16); count(target.credentialRevision, true); name(target.displayName);
    if (target.approvalKeyId !== null) fingerprint(target.approvalKeyId);
    freeze(value); return value as unknown as MobileApprovalIntent;
  });
}
export function mobileKeyId(spki: unknown): string { return boundary(() => { deviceRawKey(spki); return 'sha256:' + deviceHash(deviceBytes(spki, 91)); }); }
export function mobileEnrollmentTranscript(intent: unknown): Buffer { return deviceLP(['zeroos-enrol-v2', canonical(validateMobileEnrollmentIntent(intent))]); }
export function mobilePossessionTranscript(intent: unknown): Buffer { return deviceLP(['zeroos-approval-key-pop-v1', canonical(validateMobileEnrollmentIntent(intent))]); }
export function mobileApprovalTranscript(intent: unknown): Buffer { return deviceLP(['zeroos-mobile-approve-v1', canonical(validateMobileApprovalIntent(intent))]); }
export function mobileApprovalIntentHash(intent: unknown): string { return deviceHash(canonical(validateMobileApprovalIntent(intent))); }
export function mobileEnrollmentReadBack(intent: unknown): string {
  const value = validateMobileEnrollmentIntent(intent);
  return deviceHash(deviceLP(['zeroos-device-readback-v2', canonical(value), Buffer.from(deviceHash(mobileEnrollmentTranscript(value)), 'hex'), Buffer.from(deviceHash(mobilePossessionTranscript(value)), 'hex')]));
}
export function mobileCompareCode(readBack: unknown): string {
  return boundary(() => { must(deviceDigest(readBack)); return readBack.slice(0, 12).toUpperCase().match(/.{4}/g)!.join('–'); });
}
/** Signature checks ONLY. Identity must consume the attempt and recheck current authority at publication. */
export function verifyMobileEnrollment(intent: unknown, finish: unknown): boolean {
  try {
    const value = validateMobileEnrollmentIntent(intent), proof = parseMobileRequest('/enroll/finish', Buffer.from(encoded(finish, P3_MOBILE_LIMITS.bodyBytes)));
    return proof.id === value.ceremonyId && verifyDeviceSignature(value.publicKey, proof.signature, mobileEnrollmentTranscript(value)) && verifyDeviceSignature(value.approvalKey.publicKey, proof.approvalSignature, mobilePossessionTranscript(value));
  } catch { return false; }
}
export function verifyMobileApproval(intent: unknown, complete: unknown, enrolledPublicKey: string): boolean {
  try {
    const value = validateMobileApprovalIntent(intent), proof = parseMobileRequest('/users/approvals/complete', Buffer.from(encoded(complete, P3_MOBILE_LIMITS.bodyBytes)));
    return proof.challengeId === value.challengeId && mobileKeyId(enrolledPublicKey) === value.actor.approvalKeyId && verifyDeviceSignature(enrolledPublicKey, proof.signature, mobileApprovalTranscript(value));
  } catch { return false; }
}
/** NEW admissions only: the owner must look up durable receipts before invoking this expiry predicate. */
export function mobileRequestTimeValid(requestId: unknown, now: number): boolean {
  try { count(now); const time = deviceBytes(requestId, 16).readUIntBE(0, 6); return time >= now - 120000 && time <= now + 30000; } catch { return false; }
}
