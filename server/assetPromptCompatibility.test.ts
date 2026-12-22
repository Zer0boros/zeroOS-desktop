import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { createAssetsService } from "./assets.js";

async function legacyFixture(t: TestContext, prompt: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "x06a-assets-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bytes = Buffer.from("legacy synthetic PNG");
  await fs.mkdir(path.join(root, "assets", "generated"), { recursive: true });
  await fs.writeFile(path.join(root, "assets", "generated", "legacy.png"), bytes);
  const store = {
    schemaVersion: 1,
    assets: [{
      id: "asset_img_legacy",
      createdAt: "2026-09-12T00:00:00.000Z",
      prompt,
      filename: "generated/legacy.png",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      width: 512,
      height: 512,
      source: "image-generation",
    }],
    pendingDeletes: [],
  };
  const index = path.join(root, "assets", "index.json");
  await fs.writeFile(index, `${JSON.stringify(store, null, 2)}\n`);
  return { root, index };
}

test("pre-X06 schema-v1 DEL/C1 prompts load without normalization or read-time rewrite", async (t) => {
  const prompt = "legacy\u007f\u0085prompt";
  const fixture = await legacyFixture(t, prompt);
  const before = await fs.readFile(fixture.index);
  const listed = await createAssetsService(async () => fixture.root).list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].prompt, prompt);
  assert.deepEqual(await fs.readFile(fixture.index), before);
});

test("a new valid asset persists while the exact legacy prompt remains", async (t) => {
  const legacyPrompt = "legacy\u007f\u0085prompt";
  const fixture = await legacyFixture(t, legacyPrompt);
  const service = createAssetsService(async () => fixture.root);
  const generated = path.join(fixture.root, "assets", "generated", "new.png");
  await fs.writeFile(generated, "new synthetic PNG");
  const newPrompt = "new\nUnicode prompt 雪";
  await service.recordGenerated({
    id: "asset_img_new",
    prompt: newPrompt,
    filename: "generated/new.png",
  });

  const reloaded = await createAssetsService(async () => fixture.root).list();
  assert.equal(reloaded.find((asset) => asset.id === "asset_img_legacy")?.prompt, legacyPrompt);
  assert.equal(reloaded.find((asset) => asset.id === "asset_img_new")?.prompt, newPrompt);
});

test("new asset records still reject DEL/C1 prompts", async (t) => {
  const fixture = await legacyFixture(t, "legacy prompt");
  await fs.writeFile(path.join(fixture.root, "assets", "generated", "strict.png"), "strict synthetic PNG");
  const service = createAssetsService(async () => fixture.root);
  for (const prompt of ["new\u007fprompt", "new\u0085prompt"]) {
    await assert.rejects(service.recordGenerated({
      id: `asset_img_${prompt.codePointAt(3)?.toString(16)}`,
      prompt,
      filename: "generated/strict.png",
    }), /Invalid asset prompt/);
  }
});

test("schema-v1 prompts containing historically forbidden C0 controls remain invalid", async (t) => {
  for (const prompt of ["legacy\u0000prompt", "legacy\u0001prompt", "legacy\u000bprompt"]) {
    const fixture = await legacyFixture(t, prompt);
    await assert.rejects(createAssetsService(async () => fixture.root).list(), /Invalid asset prompt/);
  }
});
