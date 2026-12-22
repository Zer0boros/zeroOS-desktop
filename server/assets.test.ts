import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createAssetsService } from "./assets.js";
import { assetIsReferenced } from "./assetLifecycle.js";

test("generated asset metadata survives service reload and filters missing files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-assets-test-"));
  try {
    await fs.mkdir(path.join(root, "assets", "generated"), { recursive: true });
    const bytes = Buffer.from("PNG test bytes\n");
    await fs.writeFile(path.join(root, "assets", "generated", "asset_img_test.png"), bytes);
    const service = createAssetsService(async () => root);
    const created = await service.recordGenerated({
      id: "asset_img_test",
      prompt: "A test image",
      filename: "generated/asset_img_test.png",
      width: 256,
      height: 128,
    });
    assert.equal(created.sha256, createHash("sha256").update(bytes).digest("hex"));
    assert.equal((await createAssetsService(async () => root).list()).length, 1);
    assert.deepEqual((await createAssetsService(async () => root).file("asset_img_test")).bytes, bytes);
    await fs.unlink(path.join(root, "assets", "generated", "asset_img_test.png"));
    assert.equal((await createAssetsService(async () => root).list()).length, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("asset metadata rejects paths outside generated assets", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-assets-link-test-"));
  try {
    const service = createAssetsService(async () => root);
    await assert.rejects(
      service.recordGenerated({ id: "asset_img_bad", prompt: "bad", filename: "../outside.png" }),
      /generated/,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("asset removal deletes verified file and metadata", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-assets-delete-test-"));
  try {
    await fs.mkdir(path.join(root, "assets", "generated"), { recursive: true });
    const file = path.join(root, "assets", "generated", "asset_img_delete.png");
    await fs.writeFile(file, Buffer.from("delete me"));
    const service = createAssetsService(async () => root);
    await service.recordGenerated({ id: "asset_img_delete", prompt: "Delete test", filename: "generated/asset_img_delete.png" });
    await service.remove("asset_img_delete");
    assert.equal((await service.list()).length, 0);
    await assert.rejects(fs.stat(file), /ENOENT/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("asset references are detected across authoritative conversation workspaces", () => {
  const workspace = {
    schemaVersion: 1 as const,
    revision: 0,
    access: "user" as const,
    currentId: "c1",
    savedAt: 1,
    conversations: [{ id: "c1", title: "", createdAt: 1, updatedAt: 1, messages: [{ id: "m1", role: "assistant" as const, content: "", createdAt: 1, assetId: "asset_img_keep" }] }],
  };
  assert.equal(assetIsReferenced([workspace], "asset_img_keep"), true);
  assert.equal(assetIsReferenced([workspace], "asset_img_other"), false);
});

test('losing media selection before metadata publication keeps shutdown available', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-asset-selection-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const service = createAssetsService(async () => root);
  const filename = 'generated/asset_img_expired.png';
  await fs.mkdir(path.join(root,'assets/generated'), {recursive:true});
  await fs.writeFile(path.join(root,'assets',filename),'fixture');
  await assert.rejects(service.recordGenerated({id:'asset_img_expired',filename,prompt:'fixture'}, () => {
    throw Error('Model choice expired.');
  }), /Model choice expired/);
  assert.deepEqual(await service.list(), []);
  await service.flush();
});
