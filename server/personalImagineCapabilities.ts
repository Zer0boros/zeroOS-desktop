import { createHash } from 'node:crypto';
import { PERSONAL_IMAGINE_LIMITS as limits } from '../shared/contracts/personalImagine.js';
import { parsePersonalImagineIntent, type PersonalImagineCapabilitiesV2, type PersonalImagineIntentV2,
  type PersonalImagineRefusalV2, type PersonalImagineSize } from '../shared/contracts/personalImagineCapabilities.js';
import { isRegisteredPrincipal, type RegisteredPrincipal } from '../shared/contracts/registeredPrincipals.js';
import { imageSizesForProfile, previewImageMemoryBytes } from './imageSizes.js';

/** Host-only references. isCurrent rechecks the exact live, unmodified, readable source. */
export type OwnedImageRef = Readonly<{ id: string; principal: RegisteredPrincipal; isCurrent(): boolean }>;
type PersonalRenderer = {
  readonly maxSide: number;
  readonly maxRgbBytes: number;
  readonly fixedSize?: PersonalImagineSize;
  readonly editing?: {
    resolveOwned(id: string): Promise<OwnedImageRef | null>;
    renderCopy(source: OwnedImageRef, output: PersonalImagineSize, prompt: string,
      signal: AbortSignal, check: () => void): Promise<Buffer>;
  };
};
const legacySize = Object.freeze({ width: limits.width, height: limits.height });
export const legacyPersonalRenderer: PersonalRenderer = Object.freeze({
  maxSide: Math.max(limits.width, limits.height), maxRgbBytes: limits.width * limits.height * 3, fixedSize: legacySize,
});

/** Trusted host adapter inputs, never phone claims. See the V2 integration note. */
export type PersonalImagineSnapshot = {
  principal: RegisteredPrincipal;
  grantRevision: number;
  profile: string;
  /** Changes on every model/file identity or selection generation change, including A → B → A. */
  selectionRevision: string;
  /** Host budget for this model after reserves. The adapter must also apply actual runtime admission. */
  availableBytes: number;
  /** Remaining media allowance for the next PNG, after quota and envelope limits. */
  remainingPngBytes: number;
  renderer: PersonalRenderer;
};
/** Must reacquire current permission, partition, selection and capacity or return null. */
type Current = () => PersonalImagineSnapshot | null;
type Offer = { ok: true; capabilities: PersonalImagineCapabilitiesV2 } | PersonalImagineRefusalV2;
type Plan = { ok: true; intent: PersonalImagineIntentV2; check(): boolean } | PersonalImagineRefusalV2;
const unavailable = { ok: false, reason: 'unavailable' } as const;
const missingSource = { ok: false, reason: 'source-unavailable' } as const;
const sameSize = (a: PersonalImagineSize, b: PersonalImagineSize) => a.width === b.width && a.height === b.height;

// personalPng uses RGB8, a filter byte per row, default zlib deflate and a single IDAT chunk.
// Reserve more than compressBound plus the 57 framing bytes. Never rely on compressible artwork.
function pngUpperBound(width: number, height: number): number {
  const bytes = (3 * width + 1) * height;
  return bytes + Math.ceil(bytes / 1000) + 128;
}

function buildOffer(state: PersonalImagineSnapshot): Offer {
  const { principal, grantRevision, profile, selectionRevision, availableBytes, remainingPngBytes, renderer } = state;
  if (!isRegisteredPrincipal(principal) || !Number.isSafeInteger(grantRevision) || grantRevision < 0 ||
      typeof selectionRevision !== 'string' || !selectionRevision.trim() ||
      ![availableBytes, remainingPngBytes, renderer.maxSide, renderer.maxRgbBytes].every(n => Number.isSafeInteger(n) && n > 0))
    return unavailable;
  const model = imageSizesForProfile(profile);
  // The preview loader reserves space for the entire model even at 512 square.
  if (model.profile !== profile || (previewImageMemoryBytes(profile) ?? 0) > availableBytes) return unavailable;
  const sizes: PersonalImagineSize[] = [];
  for (const { width, height } of model.presets) {
    if (![width, height].every(n => Number.isSafeInteger(n) && n >= model.minSide &&
      n <= Math.min(model.maxSide, renderer.maxSide) && n % model.alignment === 0)) continue;
    const size = { width, height };
    if (renderer.fixedSize && !sameSize(renderer.fixedSize, size)) continue;
    if (width * height * 3 > renderer.maxRgbBytes ||
        pngUpperBound(width, height) > Math.min(limits.pngBytes, remainingPngBytes)) continue;
    const gib = Math.ceil(model.estimatedBaseGiB + model.estimatedGiBPerMebiPixel * width * height / 1024 ** 2);
    if (!Number.isSafeInteger(gib) || gib <= 0 || gib * 1024 ** 3 > availableBytes) continue;
    sizes.push(size);
  }
  if (!sizes.length) return unavailable;
  const defaultSize = sizes.find(size => sameSize(size, legacySize)) ?? sizes[0];
  const canEdit = typeof renderer.editing?.resolveOwned === 'function' && typeof renderer.editing.renderCopy === 'function';
  // A freshness check only, never an authorization token. Do not expose filenames, model IDs or account data.
  const revision = createHash('sha256').update(JSON.stringify([2, principal, grantRevision, profile,
    selectionRevision, sizes, canEdit])).digest('hex');
  return { ok: true, capabilities: { version: 2, revision, sizes, defaultSize, canEdit } };
}

export function personalImagineOffer(current: Current): Offer {
  try {
    const state = current();
    return state ? buildOffer(state) : unavailable;
  } catch { return unavailable; }
}

/** Validation only. No registered route, renderer call, persistence, or grant. */
export async function preparePersonalImagineIntent(current: Current, input: unknown): Promise<Plan> {
  const intent = parsePersonalImagineIntent(input);
  if (!intent) return { ok: false, reason: 'invalid' };
  try {
    const state = current();
    if (!state) return unavailable;
    const offer = buildOffer(state);
    if (!offer.ok) return offer;
    const { revision, sizes, canEdit } = offer.capabilities;
    if (intent.revision !== revision) return { ok: false, reason: 'stale' };
    if (!sizes.some(size => sameSize(size, intent))) return { ok: false, reason: 'size-unavailable' };
    const { principal } = state;
    let source: OwnedImageRef | null = null;
    if (intent.kind === 'edit') {
      if (!canEdit || !state.renderer.editing) return { ok: false, reason: 'edit-unavailable' };
      try { source = await state.renderer.editing.resolveOwned(intent.sourceImageId); }
      catch { return missingSource; }
    }
    const recheck = (): PersonalImagineRefusalV2 | null => {
      const next = personalImagineOffer(current);
      if (!next.ok) return next;
      if (next.capabilities.revision !== revision) return { ok: false, reason: 'stale' };
      if (intent.kind === 'edit') {
        try {
          if (!source || source.principal !== principal || source.id !== intent.sourceImageId ||
              source.isCurrent() !== true) return missingSource;
        } catch { return missingSource; }
      }
      return null;
    };
    return recheck() ?? { ok: true, intent, check: () => recheck() === null };
  } catch { return unavailable; }
}
