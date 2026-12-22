// 205 S6 R2 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md D2, R-c, lead 25 .DS_Store decision).
// The mapped-release model check runs against an in-memory folder through the AssetIO boundary; no model is loaded.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const home = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-s6-pin-"));
process.env.HOME = home;
test.after(() => fs.rm(home, { recursive: true, force: true }));
const pin = await import("./semanticExecution.js");
type AssetIO = import("./semanticExecution.js").AssetIO;

type Entry = { kind: "file"; size: number; digest: string } | { kind: "dir" } | { kind: "link" } | { kind: "fifo" };
const MODEL = "/virtual/release/models/recall/" + pin.SEMANTIC_MODEL_DIRECTORY;

/** A folder holding exactly the pinned nine files (sizes and digests from the pin). */
function pinnedFolder(): Map<string, Entry> {
  const tree = new Map<string, Entry>([["", { kind: "dir" }]]);
  for (const [name, file] of Object.entries(pin.SEMANTIC_MODEL_FILES)) {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++) tree.set(parts.slice(0, i).join("/"), { kind: "dir" });
    tree.set(name, { kind: "file", size: file.bytes, digest: file.sha256 });
  }
  return tree;
}
function io(tree: Map<string, Entry>, hashed: string[] = []): AssetIO {
  const relative = (full: string) => full === MODEL ? "" : path.relative(MODEL, full);
  const entry = (full: string) => {
    const found = tree.get(relative(String(full)));
    if (!found) throw Object.assign(new Error("ENOENT " + full), { code: "ENOENT" });
    return found;
  };
  return {
    lstat: (async (full: string) => {
      const e = entry(full);
      return { isSymbolicLink: () => e.kind === "link", isDirectory: () => e.kind === "dir", isFile: () => e.kind === "file",
        size: e.kind === "file" ? e.size : 0 };
    }) as unknown as AssetIO["lstat"],
    readdir: (async (full: string) => {
      const base = relative(String(full));
      return [...tree.keys()].filter(name => name && path.posix.dirname(name) === (base || ".")).map(name => path.posix.basename(name));
    }) as unknown as AssetIO["readdir"],
    hash: async (full: string) => {
      hashed.push(relative(full));
      const e = entry(full);
      return e.kind === "file" ? e.digest : "";
    },
  };
}

test("release model: the exact pinned nine files verify", async () => {
  assert.equal(Object.keys(pin.SEMANTIC_MODEL_FILES).length, 9);
  const hashed: string[] = [];
  const identity = await pin.verifyReleaseModelAssets(MODEL, io(pinnedFolder(), hashed));
  assert.equal(identity, pin.SEMANTIC_RELEASE_EXECUTION_IDENTITY);
  assert.ok(pin.isExecutionIdentity(identity));
  assert.deepEqual(hashed.sort(), Object.keys(pin.SEMANTIC_MODEL_FILES).sort(), "every pinned file is hashed");
  // The identity is the canonical pinned manifest, so the development route over the same bytes gives the same identity.
  const files = Object.fromEntries(Object.entries(pin.SEMANTIC_MODEL_FILES).map(([name, file]) => [name, file.sha256]));
  assert.equal(identity, pin.executionIdentity({ schemaVersion: 1, modelId: pin.SEMANTIC_MODEL_METADATA.modelId, revision: pin.SEMANTIC_MODEL_METADATA.revision, files }));
});

test("extra file, missing file, symlink, changed size or changed digest refuses", async () => {
  const cases: Array<[string, (tree: Map<string, Entry>) => void, RegExp]> = [
    ["extra file", tree => tree.set("extra.bin", { kind: "file", size: 1, digest: "c".repeat(64) }), /not part of the release \(extra\.bin\)/],
    ["extra nested file", tree => tree.set("1_Pooling/extra.json", { kind: "file", size: 1, digest: "c".repeat(64) }), /not part of the release/],
    ["extra directory", tree => tree.set("onnx", { kind: "dir" }), /not part of the release \(onnx\)/],
    ["missing file", tree => tree.delete("tokenizer.json"), /missing tokenizer\.json/],
    ["missing folder", tree => { tree.delete("1_Pooling/config.json"); tree.delete("1_Pooling"); }, /missing 1_Pooling\/config\.json/],
    ["symlinked file", tree => tree.set("config.json", { kind: "link" }), /link \(config\.json\)/],
    ["symlinked root", tree => tree.set("", { kind: "link" }), /link/],
    ["special file", tree => tree.set("modules.json", { kind: "fifo" }), /unsupported item/],
    ["changed size", tree => tree.set("config.json", { kind: "file", size: 656, digest: pin.SEMANTIC_MODEL_FILES["config.json"].sha256 }), /config\.json differs/],
    ["changed digest", tree => tree.set("model.safetensors", { kind: "file", size: pin.SEMANTIC_MODEL_FILES["model.safetensors"].bytes, digest: "d".repeat(64) }), /model\.safetensors differs/],
    [".DS_Store that is a link", tree => tree.set(".DS_Store", { kind: "link" }), /link \(\.DS_Store\)/],
    [".DS_Store that is a folder", tree => tree.set(".DS_Store", { kind: "dir" }), /not part of the release \(\.DS_Store\)/],
  ];
  for (const [name, change, reason] of cases) {
    const tree = pinnedFolder();
    change(tree);
    await assert.rejects(pin.verifyReleaseModelAssets(MODEL, io(tree)), reason, name);
  }
  await assert.rejects(pin.verifyReleaseModelAssets(MODEL, io(new Map())), /not part of this release/, "absent folder");
});

test("README, LICENSE or any other extra name in the release model folder refuses with a plain reason; a regular .DS_Store is ignored, any other .DS_Store refuses", async () => {
  // R-c: the development route's inert names count as extra files here.
  for (const name of ["README.md", "LICENSE", "NOTICE", "CITATION.cff", ".gitattributes", ".gitkeep", "README", "1_Pooling/README.md"]) {
    const tree = pinnedFolder();
    tree.set(name, { kind: "file", size: 10, digest: "e".repeat(64) });
    await assert.rejects(pin.verifyReleaseModelAssets(MODEL, io(tree)),
      new RegExp("^Error: The built-in Recall model folder contains a file that is not part of the release \\(" + name.replace(/\./g, "\\.") + "\\)\\.$"), name);
  }
  // Lead 25: Finder's .DS_Store (a regular file) never disables Recall, at the top or in a subfolder, and is never hashed.
  const tree = pinnedFolder();
  tree.set(".DS_Store", { kind: "file", size: 6148, digest: "f".repeat(64) });
  tree.set("1_Pooling/.DS_Store", { kind: "file", size: 6148, digest: "f".repeat(64) });
  const hashed: string[] = [];
  assert.equal(await pin.verifyReleaseModelAssets(MODEL, io(tree, hashed)), pin.SEMANTIC_RELEASE_EXECUTION_IDENTITY);
  assert.equal(hashed.filter(name => name.endsWith(".DS_Store")).length, 0);
  // Only a regular file is ignored: a linked, folder or special .DS_Store refuses.
  for (const [kind, reason] of [["link", /contains a link \(\.DS_Store\)/], ["dir", /not part of the release \(\.DS_Store\)/], ["fifo", /unsupported item \(\.DS_Store\)/]] as const) {
    const odd = pinnedFolder();
    odd.set(".DS_Store", { kind } as Entry);
    await assert.rejects(pin.verifyReleaseModelAssets(MODEL, io(odd)), reason, kind);
  }
});

test("pin equals the recorded download list", async () => {
  const record = await fs.readFile(new URL("./fixtures/recall-e5/SHA256-SIZE.txt", import.meta.url), "utf8");
  const rows = record.trim().split("\n").map(line => {
    const match = /^([a-f0-9]{64}) {2}(\d+) {2}(\S+)$/.exec(line);
    assert.ok(match, line);
    return { name: match[3], sha256: match[1], bytes: Number(match[2]) };
  });
  assert.equal(rows.length, 10);
  const shipped = rows.filter(row => row.name !== "README.md");
  assert.deepEqual(Object.fromEntries(shipped.map(row => [row.name, { sha256: row.sha256, bytes: row.bytes }])),
    JSON.parse(JSON.stringify(pin.SEMANTIC_MODEL_FILES)));
  assert.equal(pin.SEMANTIC_MODEL_FILES["model.safetensors"].sha256, pin.SEMANTIC_MODEL_METADATA.weightsSha256);
  assert.equal(pin.SEMANTIC_MODEL_DIRECTORY, "multilingual-e5-small-" + pin.SEMANTIC_MODEL_METADATA.revision);
});

test("an old-model approval manifest is refused on the development route", async () => {
  // The approval file an earlier build wrote: model id, revision and weights digest of the previous built-in model.
  const { model } = JSON.parse(await fs.readFile(new URL("./fixtures/recall-e5/pre-s6-model.json", import.meta.url), "utf8"));
  const old = { schemaVersion: 1, modelId: model.modelId, revision: model.revision, files: { "model.safetensors": model.weightsSha256 } };
  assert.throws(() => pin.parseExecutionManifest(old), /Incompatible semantic approval manifest/);
  // The same manifest relabelled with the new id but the old weights also refuses (factory pin).
  assert.throws(() => pin.parseExecutionManifest({ ...old, modelId: pin.SEMANTIC_MODEL_METADATA.modelId, revision: pin.SEMANTIC_MODEL_METADATA.revision }),
    /factory digest pin/);
});
