import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
const home = await fs.mkdtemp("/private/tmp/zeroos-a04-assets-");
process.env.HOME = home;
const assets = await import("./semanticExecution.js");
const model = path.join(home, "model");
const names = ["model.safetensors", "tokenizer.json", "config.json", "vocab.txt", "subdir/custom.bin", "special_tokens_map.json", "tokenizer_config.json"];
const io: import("./semanticExecution.js").AssetIO = {
  lstat: fs.lstat, readdir: fs.readdir,
  hash: async file => path.basename(file) === "model.safetensors" && await fs.readFile(file, "utf8") === "factory"
    ? assets.SEMANTIC_MODEL_METADATA.weightsSha256 : assets.fileSha256(file),
};
// The fake digest substitutes only the synthetic factory fixture. Changed weights
// still hash normally and must fail the production factory-pin check.
test.beforeEach(async () => {
  await fs.rm(model, { recursive: true, force: true });
  await fs.mkdir(path.join(model, "subdir"), { recursive: true });
  await fs.mkdir(path.dirname(assets.semanticApprovalPath()), { recursive: true });
  for (const name of names) await fs.writeFile(path.join(model, name), name === "model.safetensors" ? "factory" : name);
  await fs.writeFile(assets.semanticApprovalPath(), JSON.stringify(await assets.captureExecutionManifest(model, io)));
});
test.after(async () => { await fs.rm(home, { recursive: true, force: true }); });

test("every execution file is bound; tokenizer/config/weights mutations fail closed", async () => {
  const approved = await assets.captureExecutionManifest(model, io);
  assert.deepEqual(Object.keys(approved.files).sort(), [...names].sort());
  const original = await assets.verifyExecutionAssets(model, io);
  for (const name of names) {
    const file = path.join(model, name);
    const bytes = await fs.readFile(file);
    await fs.writeFile(file, "changed");
    await assert.rejects(assets.verifyExecutionAssets(model, io));
    await fs.writeFile(file, bytes);
    assert.equal(await assets.verifyExecutionAssets(model, io), original);
  }
});
test("new unknown execution files are rejected and cannot self-approve inside MODEL_DIR", async () => {
  await fs.writeFile(path.join(model, "unknown.execution"), "new");
  await fs.writeFile(path.join(model, "approval.json"), JSON.stringify(await assets.captureExecutionManifest(model, io)));
  await assert.rejects(assets.verifyExecutionAssets(model, io), /differ/);
});
test("inert README edits do not change execution identity", async () => {
  const identity = await assets.verifyExecutionAssets(model, io);
  for (const name of ["README.md", "LICENSE", "NOTICE.txt", "CITATION.cff", ".gitkeep", ".gitattributes"]) {
    await fs.writeFile(path.join(model, name), "documentation");
    assert.equal(await assets.verifyExecutionAssets(model, io), identity);
    await fs.writeFile(path.join(model, name), "updated documentation");
    assert.equal(await assets.verifyExecutionAssets(model, io), identity);
  }
});
test("manifest rejects unsafe paths, bad digests, wrong model/revision and unpinned weights", async () => {
  const manifest = await assets.captureExecutionManifest(model, io);
  for (const name of ["/escape", "../escape", "a/../b", "./a", "a//b", "a/", "", "C:\\escape", "a\0b"]) {
    assert.throws(() => assets.parseExecutionManifest({ ...manifest, files: { ...manifest.files, [name]: "a".repeat(64) } }));
  }
  for (const patch of [{ modelId: "other" }, { revision: "other" }, { files: { "model.safetensors": "b".repeat(64) } }]) {
    assert.throws(() => assets.parseExecutionManifest({ ...manifest, ...patch }));
  }
});
test("directory enumeration/stat failures, symlinks and special files fail closed", async () => {
  await assert.rejects(assets.captureExecutionManifest(model, { ...io, readdir: (async () => { throw new Error("enumeration failed"); }) as typeof fs.readdir }), /enumeration/);
  await assert.rejects(assets.captureExecutionManifest(model, { ...io, lstat: (async () => { throw new Error("stat failed"); }) as typeof fs.lstat }), /stat failed/);
  await fs.symlink(path.join(model, "config.json"), path.join(model, "README.link"));
  await assert.rejects(assets.verifyExecutionAssets(model, io), /symlink/);
  await fs.unlink(path.join(model, "README.link"));
  const fifo = path.join(model, "pipe");
  execFileSync("mkfifo", [fifo]);
  await assert.rejects(assets.verifyExecutionAssets(model, io), /Unsupported/);
  await fs.unlink(fifo);
  await fs.symlink(model, path.join(home, "model-link"));
  await assert.rejects(assets.verifyExecutionAssets(path.join(home, "model-link"), io), /symlink/);
});
test("approval record cannot be a symlink to model-provided approval", async () => {
  const manifest = await assets.captureExecutionManifest(model, io);
  await fs.writeFile(path.join(model, "approval.json"), JSON.stringify(manifest));
  await fs.unlink(assets.semanticApprovalPath());
  await fs.symlink(path.join(model, "approval.json"), assets.semanticApprovalPath());
  await assert.rejects(assets.verifyExecutionAssets(model, io), /regular file/);
  await fs.unlink(assets.semanticApprovalPath());
});
test("explicit admission retains the factory pin and never approves synthetic weights", async () => {
  await fs.unlink(assets.semanticApprovalPath());
  await assert.rejects(assets.admitExecutionAssets(model), /factory digest/);
  await assert.rejects(fs.stat(assets.semanticApprovalPath()), { code: "ENOENT" });
});


test("redirecting the zeroOS trust directory inside MODEL_DIR is rejected", async () => {
  const config = path.dirname(assets.semanticApprovalPath());
  const backup = config + "-saved";
  await fs.rename(config, backup);
  try {
    await fs.symlink(model, config);
    await assert.rejects(assets.verifyExecutionAssets(model, io), /outside MODEL_DIR/);
  } finally {
    await fs.unlink(config);
    await fs.rename(backup, config);
  }
});
