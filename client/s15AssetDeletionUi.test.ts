import assert from 'node:assert/strict';
import test from 'node:test';
import * as api from '../src/lib/zeroos/assetsApi';

test('S15 owner prepare and confirm use backend token and explicit confirmation, with no browser inventory', async () => {
  assert.equal(typeof (api as Record<string, unknown>).prepareAssetDeletion, 'function');
  const calls: Array<{ path: string; body: unknown }> = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    const body: unknown = JSON.parse(String(init?.body));
    calls.push({ path, body });
    return Response.json({ ok: true, data: path.endsWith('/prepare')
      ? { token: 'a'.repeat(64), expiresAt: 1_800_000_000_000, asset: { id: 'asset_img_a', filename: 'generated/a.png' },
          references: [{ access: 'user', conversationId: 'c1', conversationTitle: 'Chat', projectId: 'p1', messageId: 'm1', occurrence: 2, role: 'assistant' }] }
      : { id: 'asset_img_a', cleanupPending: false } });
  };
  try {
    const prepared = await api.prepareAssetDeletion('asset_img_a');
    assert.equal(prepared.references.length, 1);
    assert.deepEqual(await api.confirmAssetDeletion(prepared.token), { id: 'asset_img_a', cleanupPending: false });
    assert.deepEqual(calls, [
      { path: '/assets/delete/prepare', body: { id: 'asset_img_a' } },
      { path: '/assets/delete/confirm', body: { token: 'a'.repeat(64), confirm: true } },
    ]);
  } finally { globalThis.fetch = previous; }
});

test('S15 stale preparation remains an error and never becomes terminal success', async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ ok: false, error: { message: 'Asset or reference inventory changed. Prepare again.' } }, { status: 409 });
  try {
    await assert.rejects(api.confirmAssetDeletion('a'.repeat(64)), (error: unknown) =>
      error instanceof api.AssetRequestError && error.status === 409 && /Prepare again/.test(error.message));
  } finally { globalThis.fetch = previous; }
});

test('S15 incomplete backend inventory is refused rather than presented as exact', async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ ok: true, data: {
    token: 'a'.repeat(64), expiresAt: 1_800_000_000_000, asset: { id: 'asset_img_a', filename: 'generated/a.png' },
    references: [{ conversationId: 'c1' }],
  } });
  try {
    await assert.rejects(api.prepareAssetDeletion('asset_img_a'), /incomplete/);
  } finally { globalThis.fetch = previous; }
});

test('S15 same-session reload re-reads bounded authoritative states without inferring deletion', async () => {
  const previous = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_input, init) => {
    calls += 1;
    const ids = (JSON.parse(String(init?.body)) as { ids: string[] }).ids;
    return Response.json({ ok: true, data: ids.map(id => ({ id, state: id === 'asset_img_deleted' ? 'deleted' : 'active' })) });
  };
  try {
    const ids = Array.from({ length: 129 }, (_, i) => `asset_img_${i.toString(36)}`);
    ids[0] = 'asset_img_deleted';
    const first = await api.getAssetStates(ids);
    assert.equal(first.asset_img_deleted, 'deleted');
    assert.equal(first.asset_img_1, 'active');
    assert.equal(calls, 2, 'requests are bounded to 128 IDs');
    assert.equal((await api.getAssetStates(['asset_img_deleted'])).asset_img_deleted, 'deleted');
    assert.equal(calls, 3, 'rejoin reads server state again');
  } finally { globalThis.fetch = previous; }
});
