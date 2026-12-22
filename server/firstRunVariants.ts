import {createHash} from 'node:crypto';
import {parseP3Json} from './p3HttpProtocol.js';

export type Variant = {
  repository:string; revision:string; name:string; variant:string; layout:'hf-snapshot'|'approved-directory'; runtime:'direct-mlx';
  closureSHA256:string; weightBytes:number; memoryBytes:number; testedMemoryGiB:number;
  chatEvidence:string|null; codingEvidence:string|null; recommendationEvidence:string; instructions:string;
};
const fields = ['repository','revision','name','variant','layout','runtime','closureSHA256','weightBytes',
  'memoryBytes','testedMemoryGiB','chatEvidence','codingEvidence','recommendationEvidence','instructions'];
const hex = (v:unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const display = (v:unknown) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9 ._()+/-]{0,95}$/.test(v);
function requireValue(ok: unknown): asserts ok {
  if (!ok) throw new Error('Unverified release model list.');
}
export function decodeVariantCatalog(bytes:Buffer, pin:string): Variant[] {
  requireValue(bytes.length > 0 && bytes.length <= 32768 && hex(pin) && createHash('sha256').update(bytes).digest('hex') === pin);
  const input = parseP3Json(bytes,32768,true) as {schema:number;variants:Variant[]};
  requireValue(input && Object.keys(input).length === 2 && input.schema === 1 && Array.isArray(input.variants)
    && input.variants.length <= 32);
  const identities = new Set<string>();
  for (const row of input.variants) {
    requireValue(row && typeof row === 'object' && Object.keys(row).length === fields.length && fields.every(k=>Object.hasOwn(row,k))
      && typeof row.repository === 'string' && /^[\w.-]+\/[\w.-]+$/.test(row.repository)
      && typeof row.revision === 'string' && /^[a-f0-9]{40}$/.test(row.revision)
      && display(row.name) && display(row.variant) && (row.layout === 'hf-snapshot' || row.layout === 'approved-directory') && row.runtime === 'direct-mlx'
      && hex(row.closureSHA256) && [row.weightBytes,row.memoryBytes,row.testedMemoryGiB].every(n=>Number.isSafeInteger(n)&&n>0)
      && [row.chatEvidence,row.codingEvidence].every(v=>v === null || hex(v)) && (row.chatEvidence || row.codingEvidence)
      && hex(row.recommendationEvidence) && typeof row.instructions === 'string' && row.instructions.length <= 256
      && /^https:\/\/[^\s]+$/.test(row.instructions));
    const key = row.repository+'@'+row.revision+':'+row.layout;
    requireValue(!identities.has(key));
    identities.add(key);
  }
  return input.variants;
}

export function releaseVariants(): {pin:string; variants:Variant[]} | null {
  try {
    const encoded = process.env.ZEROOS_RELEASE_MODEL_VARIANTS_BYTES, pin = process.env.ZEROOS_RELEASE_MODEL_VARIANTS_SHA256;
    if (!pin) return null;
    // The preceding launcher provided only this exact, known empty-list digest.
    const empty = Buffer.from('{"schema":1,"variants":[]}\n');
    if (!encoded) return {pin,variants:decodeVariantCatalog(empty,pin)};
    if (encoded.length > 43692) return null;
    const raw = Buffer.from(encoded,'base64');
    if (raw.toString('base64') !== encoded) return null;
    return {pin,variants:decodeVariantCatalog(raw,pin)};
  } catch { return null; }
}
