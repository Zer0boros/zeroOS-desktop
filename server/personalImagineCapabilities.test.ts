import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PERSONAL_IMAGINE_LIMITS } from '../shared/contracts/personalImagine.js';
import { parsePersonalToolRoute } from '../shared/contracts/personalToolRoute.js';
import { legacyPersonalRenderer, personalImagineOffer, preparePersonalImagineIntent,
  type PersonalImagineSnapshot, type OwnedImageRef } from './personalImagineCapabilities.js';

const alice = 'person_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const bob = 'person_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const GiB = 1024 ** 3;
const square = { width: 512, height: 512 };
const wide = { width: 1024, height: 576 };
const portrait = { width: 576, height: 1024 };
const largerRenderer = { maxSide: 4096, maxRgbBytes: 4096 ** 2 * 3 };
function host(): PersonalImagineSnapshot {
  return {
    principal: alice, grantRevision: 1, profile: 'flux2-klein-4b-4bit-mlx',
    selectionRevision: randomUUID(), availableBytes: 24 * GiB,
    remainingPngBytes: PERSONAL_IMAGINE_LIMITS.pngBytes, renderer: largerRenderer,
  };
}
function offer(state: PersonalImagineSnapshot) {
  const result = personalImagineOffer(() => state);
  assert.equal(result.ok, true);
  return result.capabilities;
}
function create(state: PersonalImagineSnapshot) {
  const id = randomUUID();
  return { version: 2, revision: offer(state).revision, kind: 'create',
    requestId: id, userMessageId: id, conversationId: randomUUID(), ...square };
}
function editor(resolveOwned: (id: string) => Promise<OwnedImageRef | null>) {
  return { ...largerRenderer, editing: { resolveOwned,
    async renderCopy(): Promise<Buffer> { return assert.fail('Planning must never render or write'); } } };
}

test('V2 has no registered routes and the existing personal renderer stays 512 square', () => {
  assert.equal(parsePersonalToolRoute('GET', '/imagine/v2/capabilities?grant=1'), null);
  assert.equal(parsePersonalToolRoute('POST', '/imagine/v2/generate?grant=1'), null);
  assert.equal(parsePersonalToolRoute('POST', '/imagine/generate?grant=1')?.tool, 'imagine');
  const result = offer({ ...host(), renderer: legacyPersonalRenderer });
  assert.deepEqual(result.sizes, [square]);
  assert.deepEqual(result.defaultSize, square);
  assert.equal(result.canEdit, false);
});

test('only active profile presets fitting the host, RGB channel and worst case PNG budget are offered', () => {
  const state = host();
  const result = offer(state);
  assert.deepEqual(result.sizes, [square, wide, portrait]);
  assert.deepEqual(offer({ ...state, availableBytes: 10 * GiB }).sizes, [square]);
  assert.deepEqual(offer({ ...state, remainingPngBytes: 1024 ** 2 }).sizes, [square]);
  assert.deepEqual(offer({ ...state, renderer: { ...largerRenderer, maxRgbBytes: 512 ** 2 * 3 } }).sizes, [square]);
  const zImage = { ...state, profile: 'z-image-turbo-4bit-mflux' };
  assert.deepEqual(offer({ ...zImage, availableBytes: 11 * GiB }).sizes, [square]);
  assert.deepEqual(offer({ ...state, availableBytes: 256 * GiB, remainingPngBytes: 8 * GiB }).sizes, result.sizes);
  for (const secret of [state.principal, state.selectionRevision, state.profile]) {
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
});

test('unavailable host, unknown profile, absent local revision and invalid budgets fail closed', () => {
  const state = host();
  for (const value of [null, { ...state, profile: 'unknown' }, { ...state, selectionRevision: '' },
    { ...state, availableBytes: Infinity }, { ...state, remainingPngBytes: 100 },
    { ...state, availableBytes: 8 * GiB }, { ...state, grantRevision: -1 }]) {
    assert.deepEqual(personalImagineOffer(() => value), { ok: false, reason: 'unavailable' });
  }
  assert.deepEqual(personalImagineOffer(() => { throw Error('private detail'); }), { ok: false, reason: 'unavailable' });
});

test('exact V2 intent requires an offered width and height pair and a matching turn', async () => {
  const state = host(), intent = create(state);
  const valid = await preparePersonalImagineIntent(() => state, { ...intent, ...wide });
  assert.equal(valid.ok, true);
  assert.equal(valid.check(), true);
  assert.deepEqual(valid.intent, { ...intent, ...wide });
  for (const extra of [{ version: 1 }, { kind: 'erase' }, { sourceImageId: randomUUID() },
    { width: '512' }, { height: 0 }, { height: 512.5 }, { requestId: randomUUID() },
    { conversationId: 'other' }, { prompt: 'override' }, { principal: bob }, { path: '/tmp/test' },
    { url: 'https://example.invalid' }, { profile: state.profile }, { revision: 'bad' }]) {
    assert.deepEqual(await preparePersonalImagineIntent(() => state, { ...intent, ...extra }),
      { ok: false, reason: 'invalid' });
  }
  for (const pair of [{ width: 1024, height: 1024 }, { width: 512, height: 576 }, { width: 256, height: 256 }]) {
    assert.deepEqual(await preparePersonalImagineIntent(() => state, { ...intent, ...pair }),
      { ok: false, reason: 'size-unavailable' });
  }
});

test('a new selection of the same profile, grant, principal, profile or capacity invalidates the old offer', async () => {
  const state = host(), intent = create(state);
  for (const change of [{ selectionRevision: randomUUID() }, { grantRevision: 2 }, { principal: bob } as const,
    { profile: 'z-image-turbo-4bit-mflux' }, { remainingPngBytes: 1024 ** 2 }]) {
    let current = state;
    const valid = await preparePersonalImagineIntent(() => current, intent);
    assert.equal(valid.ok, true);
    current = { ...state, ...change };
    assert.equal(valid.check(), false);
    assert.deepEqual(await preparePersonalImagineIntent(() => current, intent), { ok: false, reason: 'stale' });
  }
});

test('edits require a copy renderer, opaque image UUID and live owned source', async () => {
  const state = host(), id = randomUUID();
  const edit = () => ({ ...create(state), kind: 'edit', sourceImageId: id });
  assert.deepEqual(await preparePersonalImagineIntent(() => state, edit()), { ok: false, reason: 'edit-unavailable' });
  let calls = 0;
  state.renderer = editor(async () => { calls++; return null; });
  for (const bad of ['file:///tmp/photo', 'https://example.invalid', '../file.png', '', null]) {
    assert.deepEqual(await preparePersonalImagineIntent(() => state, { ...edit(), sourceImageId: bad }),
      { ok: false, reason: 'invalid' });
  }
  assert.equal(calls, 0);
  for (const item of [null, { id, principal: bob, isCurrent: () => true } as const,
    { id: randomUUID(), principal: alice, isCurrent: () => true } as const,
    { id, principal: alice, isCurrent: () => false } as const]) {
    state.renderer = editor(async () => item);
    assert.deepEqual(await preparePersonalImagineIntent(() => state, edit()), { ok: false, reason: 'source-unavailable' });
  }
  state.renderer = editor(async () => { throw Error('private path'); });
  assert.deepEqual(await preparePersonalImagineIntent(() => state, edit()), { ok: false, reason: 'source-unavailable' });
});

test('source lookup and publication recheck current authorization and deletion without changing the original', async () => {
  const state = host(), id = randomUUID();
  let allowed = true, live = true;
  const source = Object.freeze({ id, principal: alice, isCurrent: () => live });
  const current = () => allowed ? state : null;
  state.renderer = editor(async () => { allowed = false; return source; });
  const intent = { ...create(state), kind: 'edit', sourceImageId: id };
  assert.deepEqual(await preparePersonalImagineIntent(current, intent), { ok: false, reason: 'unavailable' });
  allowed = true;
  state.renderer = editor(async () => source);
  const result = await preparePersonalImagineIntent(current, intent);
  assert.equal(result.ok, true);
  intent.sourceImageId = randomUUID();
  assert.equal(result.intent.kind, 'edit');
  assert.equal(result.intent.sourceImageId, id);
  assert.equal(result.check(), true);
  live = false;
  assert.equal(result.check(), false);
});

test('The preview loader budget also limits offers, even at the smallest image size', () => {
  const profile = 'flux2-klein-9b-8bit-mlx';
  const base = { ...host(), profile, availableBytes: 12 * GiB };
  assert.equal(personalImagineOffer(() => base).ok, false);
  assert.ok(offer({ ...base, availableBytes: 200 * GiB }).sizes.some(s => s.width === 512));
});
