/** Wire and receipt validation. IdentityRuntime alone issues deletion authority and writes receipts. */
import {deviceBytes, deviceCount, deviceDigest, deviceExact, deviceHash, deviceLP, deviceRawKey, deviceService, type DeviceBinding, type DeviceService} from './deviceKeyCrypto.js';
import type {InvitationProviderBinding} from './p3InvitationProvider.js';
import {isRegisteredPrincipal, type RegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {parseP3Json} from './p3HttpProtocol.js';

export const SELF_DELETE_LIMITS = Object.freeze({
  bodyBytes: 1024, preparations: 64, records: 128, challengeMs: 120_000,
  graceMs: 120_000, retentionMs: 7 * 86_400_000, statusWindowMs: 30_000,
  attempts: 8, totalAttempts: 128, inFlightStatus: 4, pollSeconds: 5, nodeRetryMs: 30_000,
});
export const SELF_DELETE_ERRORS = {
  invalid: [400, 'PERSONAL_ACCOUNT_DELETE_INVALID', 'Check the account deletion request and try again.'],
  session: [401, 'PERSONAL_SESSION_INVALID', 'Sign in again or check the deletion receipt.'],
  unavailable: [403, 'PERSONAL_ACCOUNT_DELETE_UNAVAILABLE', 'Account deletion or its status is unavailable.'],
  changed: [409, 'PERSONAL_ACCOUNT_DELETE_CHANGED', 'Prepare a new account deletion confirmation.'],
  busy: [409, 'PERSONAL_ACCOUNT_DELETE_BUSY', 'Finish other account operations or try again shortly.'],
  held: [409, 'PERSONAL_ACCOUNT_DELETE_HELD', 'Ask your Admin to resolve the account recovery hold.'],
  limited: [429, 'PERSONAL_ACCOUNT_DELETE_LIMIT', 'Too many account deletion requests. Try again shortly.'],
  ready: [503, 'PERSONAL_NOT_READY', 'The server cannot accept account deletion right now. Try again or contact your Admin.'],
  uncertain: [503, 'PERSONAL_ACCOUNT_DELETE_UNCERTAIN', 'Check your deletion receipt before attempting a new deletion.'],
} as const;
export class SelfDeleteError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(reason: keyof typeof SELF_DELETE_ERRORS) {
    const [status, code, message] = SELF_DELETE_ERRORS[reason];
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Begin = {operationId: string};
type Finish = Begin & {challengeId: string; signature: string};
type Status = Begin & {receipt: string; at: number; nonce: string; signature: string};
type Requests = {begin: Begin; finish: Finish; status: Status};
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const count = (v: unknown): v is number => deviceCount(v) && !Object.is(v, -0);
const nodeId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);

export function selfDeleteBody<K extends keyof Requests>(kind: K, raw: Uint8Array): Requests[K] {
  const fields = {begin: ['operationId'], finish: ['operationId','challengeId','signature'], status: ['operationId','receipt','at','nonce','signature']};
  try {
    const v = parseP3Json(raw, SELF_DELETE_LIMITS.bodyBytes, true);
    if (!deviceExact(v, fields[kind]) || !uuid(v.operationId)) throw Error('form');
    if (kind === 'finish') deviceBytes(v.challengeId, 16);
    if (kind === 'status') {
      if (!count(v.at)) throw Error('time');
      deviceBytes(v.receipt, 32);
      deviceBytes(v.nonce, 16);
    }
    if (kind !== 'begin') deviceBytes(v.signature, 64);
    return v as Requests[K];
  } catch { throw new SelfDeleteError('invalid'); }
}

export function selfDeletePeerHash(peer: DeviceBinding) {
  return deviceHash(deviceLP([peer.serverId, peer.origin, peer.stableId, peer.nodeKey, peer.tag]));
}
export function selfDeleteProviderHash(binding: InvitationProviderBinding) {
  return deviceHash(deviceLP([binding.storeId, binding.serverId, binding.origin, binding.tailnetId,
    binding.caPin, binding.custodySha256, binding.configurationSha256]));
}
export function selfDeleteStatusMessage(service: DeviceService, request: Omit<Status,'signature'>) {
  return deviceLP(['zeroos-personal-delete-status-v1', service.serverId, service.origin, request.operationId,
    deviceHash(request.receipt), String(request.at), deviceBytes(request.nonce, 16)]);
}

export type SelfDeleteReceipt = {
  operationId: string;
  receiptHash: string;
  statusKey: string;
  peerHash: string;
  service: DeviceService;
  epoch: number;
  acceptedAt: number;
  account: RegisteredPrincipal | null;
  localAt: number | null;
  completedAt: number | null;
  network: {providerHash: string; nodes: string[]; initiator: string | null} | null;
};

export function parseSelfDeleteReceipts(value: unknown, epoch: number, pending: ReadonlySet<string>): SelfDeleteReceipt[] {
  if (!Array.isArray(value) || !value.length || value.length > SELF_DELETE_LIMITS.records) throw Error('self-deletion records');
  const operations = new Set(), accounts = new Set(), nodes = new Set();
  return value.map(row => {
    if (!deviceExact(row, ['operationId','receiptHash','statusKey','peerHash','service','epoch','acceptedAt','account','localAt','completedAt','network'])
      || !uuid(row.operationId) || operations.has(row.operationId) || !deviceDigest(row.receiptHash) || !deviceDigest(row.peerHash)
      || !count(row.epoch) || row.epoch < 1 || row.epoch > epoch || !count(row.acceptedAt) || row.acceptedAt < 1
      || (row.account === null ? !count(row.localAt) || row.localAt < row.acceptedAt
        : !isRegisteredPrincipal(row.account) || !pending.has(row.account) || accounts.has(row.account) || row.localAt !== null)
      || (row.completedAt === null ? row.account === null && row.network === null
        : !count(row.completedAt) || !count(row.localAt) || row.completedAt < row.localAt || row.network !== null)) throw Error('self-deletion receipt');
    const service = deviceService(row.service);
    deviceRawKey(row.statusKey);
    if (row.network !== null) {
      const n = row.network;
      if (!deviceExact(n, ['providerHash','nodes','initiator']) || !deviceDigest(n.providerHash)
        || !Array.isArray(n.nodes) || !n.nodes.length || n.nodes.length > 64
        || n.nodes.some(id => !nodeId(id) || nodes.has(id)) || new Set(n.nodes).size !== n.nodes.length
        || (n.initiator !== null && !n.nodes.includes(n.initiator))) throw Error('self-deletion network');
      for (const id of n.nodes) nodes.add(id);
    }
    operations.add(row.operationId);
    if (row.account !== null) accounts.add(row.account);
    return {...row, service} as SelfDeleteReceipt;
  });
}

export function selfDeleteNodeId(value: string) { return nodeId(value); }
