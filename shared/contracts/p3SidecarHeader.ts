import {P3CodecError, p3Require, p3Utf8} from './p3Wire.js';
/** Parsed fields remain UNTRUSTED. No peer authentication, replay, TLS or policy admission occurs here. */
export type UntrustedP3SidecarIdentity = Readonly<{connectionId: Uint8Array; stableNodeId: string; nodeKey: string; tags: readonly string[]}>;
export type P3SidecarParse = {status: 'incomplete'; neededBytes: number} | {status: 'complete'; untrustedIdentity: UntrustedP3SidecarIdentity; bytesRead: number};
export const P3_SIDECAR_MAX_PAYLOAD = 1024;
const signature = Uint8Array.of(13, 10, 13, 10, 0, 13, 10, 81, 85, 73, 84, 10);
const error = 'sidecarHeaderInvalid' as const;
const utf8 = new TextEncoder();
function text(value: unknown, max: number): Uint8Array {
  p3Require(typeof value === 'string' && value.length > 0 && value.length <= max, error);
  const bytes = utf8.encode(value); p3Require(bytes.byteLength <= max && p3Utf8(bytes, error) === value, error); return bytes;
}
function checked(value: UntrustedP3SidecarIdentity): readonly Uint8Array[] {
  p3Require(value && typeof value === 'object' && Object.keys(value).sort().join(',') === 'connectionId,nodeKey,stableNodeId,tags', error);
  p3Require(value.connectionId instanceof Uint8Array && value.connectionId.byteLength === 16, error);
  const stable = text(value.stableNodeId, 64);
  p3Require(!/[\u0000-\u001f\u007f-\u009f]/u.test(value.stableNodeId), error);
  const node = text(value.nodeKey, 72); p3Require(/^nodekey:[a-f0-9]{64}$/.test(value.nodeKey), error);
  p3Require(Array.isArray(value.tags) && value.tags.length > 0 && value.tags.length <= 102 && new Set(value.tags).size === value.tags.length, error);
  p3Require(value.tags.every(tag => typeof tag === 'string' && /^tag:[a-z0-9-]{1,64}$/.test(tag)), error);
  return [value.connectionId, stable, node, text(value.tags.join(','), 512)];
}
export function encodeP3SidecarHeader(value: UntrustedP3SidecarIdentity): Uint8Array {
  const values = checked(value), payload = values.reduce((n, bytes) => n + bytes.byteLength + 3, 0);
  p3Require(payload <= P3_SIDECAR_MAX_PAYLOAD, error);
  const result = new Uint8Array(16 + payload); result.set(signature); result[12] = 0x21; result[13] = 0;
  const view = new DataView(result.buffer); view.setUint16(14, payload, false);
  let offset = 16;
  values.forEach((bytes, i) => { result[offset] = 0xe0 + i; view.setUint16(offset + 1, bytes.byteLength, false); result.set(bytes, offset + 3); offset += bytes.byteLength + 3; });
  return result;
}
/** Stateless prefix decoder: caller retains bounded fragments and enforces deadline, custody and per-boot replay. */
export function decodeP3SidecarHeader(bytes: Uint8Array): P3SidecarParse {
  p3Require(bytes instanceof Uint8Array, error);
  for (let i = 0; i < Math.min(bytes.byteLength, 12); i++) p3Require(bytes[i] === signature[i], error);
  if (bytes.byteLength < 12) return {status: 'incomplete', neededBytes: 12};
  if (bytes.byteLength > 12) p3Require(bytes[12] === 0x21, error);
  if (bytes.byteLength > 13) p3Require(bytes[13] === 0, error);
  if (bytes.byteLength < 16) return {status: 'incomplete', neededBytes: 16};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), length = view.getUint16(14, false), end = 16 + length;
  p3Require(length <= P3_SIDECAR_MAX_PAYLOAD, error);
  if (bytes.byteLength < end) return {status: 'incomplete', neededBytes: end};
  const values: Uint8Array[] = []; let offset = 16;
  for (let i = 0; i < 4; i++) {
    p3Require(offset + 3 <= end && bytes[offset] === 0xe0 + i, error);
    const size = view.getUint16(offset + 1, false); offset += 3;
    p3Require(offset + size <= end, error); values.push(Uint8Array.from(bytes.subarray(offset, offset + size))); offset += size;
  }
  p3Require(offset === end, error);
  const tags = p3Utf8(values[3], error).split(',');
  const untrustedIdentity: UntrustedP3SidecarIdentity = {connectionId: values[0], stableNodeId: p3Utf8(values[1], error), nodeKey: p3Utf8(values[2], error), tags};
  try { checked(untrustedIdentity); } catch { throw new P3CodecError(error); }
  return {status: 'complete', untrustedIdentity: Object.freeze({...untrustedIdentity, tags: Object.freeze(tags)}), bytesRead: end};
}
