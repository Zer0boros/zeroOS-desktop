import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";

let promotionCount = 0;
let failPromotionAt = 0;
let unlinkFailures = 0;
let heldPromotion: { entered: () => void; wait: Promise<void> } | undefined;

mock.module("node:fs/promises", {
  defaultExport: {
    ...fs,
    rename: async (from: string, to: string) => {
      if (to.endsWith("/assets/index.json")) {
        promotionCount += 1;
        const candidate = JSON.parse(await fs.readFile(from, "utf8")) as { pendingDeletes?: unknown[] };
        if (candidate.pendingDeletes?.length && heldPromotion) {
          heldPromotion.entered();
          await heldPromotion.wait;
        }
        if (promotionCount === failPromotionAt) throw new Error("synthetic asset promotion failure");
      }
      return fs.rename(from, to);
    },
    unlink: async (file: string) => {
      if (unlinkFailures > 0) {
        unlinkFailures -= 1;
        throw Object.assign(new Error("synthetic asset unlink failure"), { code: "EACCES" });
      }
      return fs.unlink(file);
    },
  },
});

const { createAssetsService } = await import("./assets.js");

async function fixture(t: test.TestContext, id = "asset_img_fixture", bytes = "fixture bytes") {
  failPromotionAt = 0;
  unlinkFailures = 0;
  heldPromotion = undefined;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-x09-2-assets-"));
  t.after(async () => {
    failPromotionAt = 0;
    unlinkFailures = 0;
    heldPromotion = undefined;
    await fs.rm(root, { recursive: true, force: true });
  });
  const filename = `generated/${id}.png`;
  const file = path.join(root, "assets", filename);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, bytes);
  const service = createAssetsService(async () => root);
  await service.recordGenerated({ id, prompt: id, filename });
  return { root, file, filename, service, id, bytes };
}

async function store(root: string) {
  return JSON.parse(await fs.readFile(path.join(root, "assets", "index.json"), "utf8")) as {
    assets: Array<{ id: string; filename: string; sha256: string }>;
    pendingDeletes?: Array<{ id: string; filename: string; sha256: string }>;
  };
}

test("delete promotion failure preserves both canonical metadata and verified bytes", async (t) => {
  const item = await fixture(t, "asset_img_promotion");
  const before = await fs.readFile(path.join(item.root, "assets", "index.json"));
  failPromotionAt = promotionCount + 1;
  await assert.rejects(item.service.remove(item.id), /synthetic asset promotion failure/);
  assert.deepEqual(await fs.readFile(path.join(item.root, "assets", "index.json")), before);
  assert.equal(await fs.readFile(item.file, "utf8"), item.bytes);
  assert.deepEqual((await item.service.list()).map((asset) => asset.id), [item.id]);
  await assert.rejects(item.service.flush(), /synthetic asset promotion failure/);

  failPromotionAt = 0;
  assert.deepEqual(await item.service.remove(item.id), { id: item.id, cleanupPending: false });
  await item.service.flush();
});

test("a failed byte cleanup leaves a durable logical deletion and a truthful retry path", async (t) => {
  const item = await fixture(t, "asset_img_pending");
  unlinkFailures = 1;
  const deleted = await item.service.remove(item.id);
  assert.equal(deleted.cleanupPending, true);
  assert.match(deleted.message ?? "", /cleanup is pending/);
  assert.deepEqual((await store(item.root)).assets, []);
  assert.equal((await store(item.root)).pendingDeletes?.[0]?.id, item.id);
  assert.deepEqual((await item.service.pendingCleanups()).map((pending) => pending.id), [item.id]);
  assert.deepEqual(await item.service.list(), []);
  await assert.rejects(item.service.file(item.id), /not found/i);
  assert.equal(await fs.readFile(item.file, "utf8"), item.bytes);
  await item.service.flush();

  assert.deepEqual(await item.service.remove(item.id), { id: item.id, cleanupPending: false });
  await assert.rejects(fs.lstat(item.file), /ENOENT/);
  assert.deepEqual((await store(item.root)).pendingDeletes, []);
  assert.deepEqual(await item.service.pendingCleanups(), []);
});

test("cleanup retry never removes bytes that no longer match the committed proof", async (t) => {
  const item = await fixture(t, "asset_img_proof", "original bytes");
  unlinkFailures = 1;
  await item.service.remove(item.id);
  await fs.writeFile(item.file, "replacement bytes");
  const mismatch = await item.service.remove(item.id);
  assert.equal(mismatch.cleanupPending, true);
  assert.match(mismatch.message ?? "", /does not match/);
  assert.equal(await fs.readFile(item.file, "utf8"), "replacement bytes");
  assert.equal((await store(item.root)).pendingDeletes?.[0]?.id, item.id);
  assert.equal((await item.service.pendingCleanups())[0]?.status, "manual-review-required");

  await fs.writeFile(item.file, item.bytes);
  assert.equal((await item.service.remove(item.id)).cleanupPending, false);
  await assert.rejects(fs.lstat(item.file), /ENOENT/);
});

test("reads and records cannot overtake an admitted delete", async (t) => {
  const item = await fixture(t, "asset_img_ordered");
  let entered!: () => void;
  let release!: () => void;
  const atPromotion = new Promise<void>((resolve) => { entered = resolve; });
  const wait = new Promise<void>((resolve) => { release = resolve; });
  heldPromotion = { entered, wait };
  const deleting = item.service.remove(item.id);
  await atPromotion;
  let listSettled = false;
  const listing = item.service.list().finally(() => { listSettled = true; });
  const reading = item.service.file(item.id);
  await fs.writeFile(item.file, "replacement admitted during delete");
  const recording = item.service.recordGenerated({ id: item.id, prompt: "replacement", filename: item.filename });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(listSettled, false);
  heldPromotion = undefined;
  release();
  assert.equal((await deleting).cleanupPending, true);
  assert.deepEqual(await listing, []);
  await assert.rejects(reading, /not found/i);
  await assert.rejects(recording, /cleanup is pending/i);
  assert.equal(await fs.readFile(item.file, "utf8"), "replacement admitted during delete");
  await fs.writeFile(item.file, item.bytes);
  assert.equal((await item.service.remove(item.id)).cleanupPending, false);

  const replacement = await fixture(t, "asset_img_replaced", "old bytes");
  await fs.writeFile(replacement.file, "new bytes");
  const recorded = replacement.service.recordGenerated({ id: replacement.id, prompt: "new", filename: replacement.filename });
  const removed = replacement.service.remove(replacement.id);
  await recorded;
  assert.equal((await removed).cleanupPending, false);
  await assert.rejects(fs.lstat(replacement.file), /ENOENT/);
});

test("missing, mismatched, corrupt, and shared records fail before mutation", async (t) => {
  const missing = await fixture(t, "asset_img_missing");
  await fs.unlink(missing.file);
  await assert.rejects(missing.service.remove(missing.id), /unavailable/i);
  assert.equal((await store(missing.root)).assets[0]?.id, missing.id);

  const mismatch = await fixture(t, "asset_img_mismatch", "expected bytes");
  await fs.writeFile(mismatch.file, "changed bytes");
  await assert.rejects(mismatch.service.remove(mismatch.id), /integrity/i);
  assert.equal((await store(mismatch.root)).assets[0]?.id, mismatch.id);

  const corrupt = await fixture(t, "asset_img_corrupt");
  await fs.writeFile(path.join(corrupt.root, "assets", "index.json"), "{broken");
  await assert.rejects(corrupt.service.remove(corrupt.id));
  assert.equal(await fs.readFile(corrupt.file, "utf8"), corrupt.bytes);

  const shared = await fixture(t, "asset_img_shared");
  await assert.rejects(
    shared.service.recordGenerated({ id: "asset_img_second", prompt: "second", filename: shared.filename }),
    /already belongs/i,
  );
  const sharedStore = await store(shared.root);
  sharedStore.assets.push({ ...sharedStore.assets[0]!, id: "asset_img_second" });
  await fs.writeFile(path.join(shared.root, "assets", "index.json"), `${JSON.stringify(sharedStore, null, 2)}\n`);
  await assert.rejects(shared.service.remove(shared.id), /shared/i);
  assert.equal(await fs.readFile(shared.file, "utf8"), shared.bytes);
});

test("failure after byte removal keeps canonical cleanup proof until finalization succeeds", async (t) => {
  const item = await fixture(t, "asset_img_finalize");
  failPromotionAt = promotionCount + 2;
  await assert.rejects(item.service.remove(item.id), /deletion committed, but cleanup finalization failed/i);
  const retained = await store(item.root);
  assert.deepEqual(retained.assets, []);
  assert.equal(retained.pendingDeletes?.[0]?.id, item.id);
  await assert.rejects(fs.lstat(item.file), /ENOENT/);
  await assert.rejects(item.service.flush(), /synthetic asset promotion failure/);

  failPromotionAt = 0;
  assert.equal((await item.service.remove(item.id)).cleanupPending, false);
  await item.service.flush();
  assert.deepEqual((await store(item.root)).pendingDeletes, []);
});

test("repeated failed deletes leave a usable queue and no unhandled rejection", async (t) => {
  const item = await fixture(t, "asset_img_repeated");
  const unhandled: unknown[] = [];
  const onUnhandled = (error: unknown) => unhandled.push(error);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));
  for (let index = 0; index < 6; index += 1) {
    failPromotionAt = promotionCount + 1;
    await assert.rejects(item.service.remove(item.id), /synthetic asset promotion failure/);
    assert.equal(await fs.readFile(item.file, "utf8"), item.bytes);
  }
  failPromotionAt = 0;
  assert.equal((await item.service.remove(item.id)).cleanupPending, false);
  await item.service.flush();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
  assert.equal((await fs.readdir(path.join(item.root, "assets"))).some((name) => name.includes(".tmp-")), false);
});
