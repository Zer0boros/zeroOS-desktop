import type { PersonalImagineGenerate } from './personalImagine.js';
import { isPartitionId } from './registeredPrincipals.js';

/** Draft V2 only. Existing personal requests and stored images keep their fixed 512 schema. */
export type PersonalImagineSize = Readonly<{ width: number; height: number }>;
export type PersonalImagineCapabilitiesV2 = Readonly<{
  version: 2;
  revision: string;
  sizes: readonly PersonalImagineSize[];
  defaultSize: PersonalImagineSize;
  canEdit: boolean;
}>;
export type PersonalImagineIntentV2 = Readonly<PersonalImagineGenerate & PersonalImagineSize & {
  version: 2;
  revision: string;
} & ({ kind: 'create' } | { kind: 'edit'; sourceImageId: string })>;
export type PersonalImagineRefusalV2 = {
  ok: false;
  reason: 'invalid' | 'unavailable' | 'stale' | 'size-unavailable' | 'edit-unavailable' | 'source-unavailable';
};

const common = ['version', 'revision', 'kind', 'width', 'height', 'requestId', 'conversationId', 'userMessageId'];
function validSide(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Only the exact JSON shape is accepted. The prompt comes from the server-owned turn. */
export function parsePersonalImagineIntent(input: unknown): PersonalImagineIntentV2 | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  const fields = value.kind === 'edit' ? [...common, 'sourceImageId'] : common;
  if (Object.keys(value).length !== fields.length || !fields.every(key => Object.hasOwn(value, key))) return null;
  const { version, revision, kind, width, height, requestId, conversationId, userMessageId, sourceImageId } = value;
  if (version !== 2 || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision) ||
      !validSide(width) || !validSide(height) || !isPartitionId(conversationId) ||
      !isPartitionId(userMessageId) || userMessageId !== requestId) return null;
  const base = { version, revision, width, height, requestId, conversationId, userMessageId } as const;
  if (kind === 'create') return Object.freeze({ ...base, kind });
  if (kind !== 'edit' || !isPartitionId(sourceImageId)) return null;
  return Object.freeze({ ...base, kind, sourceImageId });
}
