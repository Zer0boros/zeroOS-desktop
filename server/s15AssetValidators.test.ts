import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createAssetsService } from './assets.js';
import { validateLifecycleIntegrity } from './lifecycleIntegrity.js';
import { inventory, validateDestination } from './relocationValidation.js';
import { qualifyRestoredRoot } from './restoreQualification.js';

for (const state of ['active-v1', 'active-v2', 'deletion_pending', 'deleted'] as const) {
  test(`all owning validators accept ${state} identity without rewriting canonical bytes`, async () => {
    const temporaryPath = await fs.mkdtemp('/private/tmp/zeroos-s15-validator-');
    const root = path.join(temporaryPath, 'ZeroOS');
    for (const name of ['assets/generated', 'biovault', 'coding', 'continuity', 'conversations', 'deployment', 'knowledge', 'library', 'memory', 'permissions', 'projects']) await fs.mkdir(path.join(root, name), { recursive: true });
    const write = async (file: string, value: unknown) => fs.writeFile(path.join(root, file), JSON.stringify(value));
    await fs.writeFile(path.join(root, '.zeroos-root'), '');
    await write('.zeroos-root.json', { product: 'zeroOS', layoutVersion: 1, createdAt: '2026-09-21T00:00:00Z' });
    await write('conversations/admin.json', { schemaVersion: 1, access: 'admin', revision: 0, currentId: '', savedAt: 1, conversations: [] });
    await write('memory/memories.json', { schemaVersion: 1, memories: [], savedAt: 1 });
    const id = 'asset_img_validator'; const filename = 'generated/asset_img_validator.png';
    await fs.writeFile(path.join(root, 'assets', filename), 'synthetic bytes');
    const service = createAssetsService(async () => root);
    const asset = await service.recordGenerated({ id, filename, prompt: 'synthetic' });
    const record = { id, filename, sha256: asset.sha256, committedAt: asset.createdAt };
    const store = state.startsWith('active') ? { schemaVersion: state === 'active-v1' ? 1 : 2, assets: [asset] }
      : { schemaVersion: 2, assets: [], pendingDeletes: state === 'deletion_pending' ? [{ ...record, state }] : [], history: state === 'deleted' ? [{ ...record, state, deletedAt: asset.createdAt }] : [] };
    await write('assets/index.json', store);
    if (!state.startsWith('active')) await fs.unlink(path.join(root, 'assets', filename));
    await write('conversations/user.json', { schemaVersion: 1, access: 'user', revision: 1, currentId: 'c', savedAt: 1, conversations: [{ id: 'c', title: 'Synthetic', createdAt: 1, updatedAt: 1, messages: [{ id: 'm', role: 'assistant', content: 'Historical image', createdAt: 1, assetId: id }] }] });
    const before = await inventory(root);
    await assert.doesNotReject(validateLifecycleIntegrity(root));
    await assert.doesNotReject(validateDestination(root, before));
    const qualification = await qualifyRestoredRoot({ temporaryPath, root, backupName: 'zeroOS-data-backup-20260921-000000', recoveryPoint: { backupSchemaVersion: '2', createdAt: '2026-09-21T00:00:00Z', includedRuntime: false, runtimeExcludedByDefault: true, modelsExcluded: true, lifecycleMarkerExcluded: true } });
    assert.equal(qualification.overall, 'PASS', JSON.stringify(qualification.services));
    assert.deepEqual(await inventory(root), before);
  });
}
