// 205 S6 R4 and R5 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md D5, D7): every embed call site sends the
// e5 prefix of its role, and a helper that is not the pinned encoder never becomes ready.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { semantic, children, home, dataRoot, writeIndex, indexFile, source, reset, finish, setReadyReply, pinnedReady, fakeSpawner } from "./semanticRecallE5.fixture.js";

test.beforeEach(reset);
test.after(finish);

// The six embed call sites of semanticRecall.ts, in source order, with the test below that covers each.
const SITES = [
  ["query", "Knowledge query sends 'query: '"],
  ["passage", "Knowledge passages send 'passage: '"],
  ["passage", "incremental index sends 'passage: '"],
  ["passage", "rebuild sends 'passage: '"],
  ["query", "Recall query is sent with 'query: '"],
  ["passage", "Recall fact checks send 'passage: '"],
] as const;

test("Recall query is sent with 'query: '", async () => {
  await writeIndex({ ...semantic.SEMANTIC_MODEL_METADATA });
  const result = await semantic.search("user", "When does the bakery open?");
  assert.equal(result.status.available, true);
  assert.deepEqual(children[0].embedded(), [["query: When does the bakery open?"]]);
});

test("Recall fact checks send 'passage: '", async () => {
  await writeIndex({ ...semantic.SEMANTIC_MODEL_METADATA });
  const result = await semantic.search("user", "What did I say about the bakery?", 4, undefined, () => "It opens at seven.");
  assert.equal(result.status.available, true);
  assert.deepEqual(children[0].embedded(), [["query: What did I say about the bakery?"], ["passage: It opens at seven."]]);
});

test("incremental index sends 'passage: '", async () => {
  await semantic.indexWorkspace("user", [source("m1", "The bakery opens at seven."), source("m2", "Parked in garage P3.")]);
  assert.deepEqual(children[0].embedded(), [["passage: The bakery opens at seven.", "passage: Parked in garage P3."]]);
});

test("rebuild sends 'passage: '", async () => {
  await semantic.rebuildIndex("user", [source("m1", "The bakery opens at seven.")]);
  assert.deepEqual(children[0].embedded(), [["passage: The bakery opens at seven."]]);
});

test("Knowledge query sends 'query: '", async () => {
  const long = "x".repeat(2500);
  const scored = await semantic.scoreKnowledgePassages(dataRoot, long, [{ id: "p1", text: "A passage." }]);
  assert.ok(scored);
  assert.deepEqual(children[0].embedded()[0], ["query: " + long.slice(0, 2000)], "the 2000-character cap applies to the text, not the prefix");
});

test("Knowledge passages send 'passage: '", async () => {
  const passages = [{ id: "p1", text: "First passage." }, { id: "p2", text: "Second passage." }];
  await semantic.scoreKnowledgePassages(dataRoot, "question", passages);
  assert.deepEqual(children[0].embedded()[1], ["passage: First passage.", "passage: Second passage."]);
});

test("every embed call site has a prefix test", async () => {
  const code = await fs.readFile(new URL("./semanticRecall.ts", import.meta.url), "utf8");
  const calls = [...code.matchAll(/\bembed\(owner\b[^)]*/g)].map(match => match[0]).filter(call => !call.startsWith("embed(owner: "));
  const roles = calls.map(call => /^embed\(owner, "(query|passage)", /.exec(call)?.[1] ?? "none: " + call);
  assert.deepEqual(roles, SITES.map(([role]) => role), "a new or changed embed call site needs its own prefix test here");
  assert.match(code, /async function embed\(owner: ReadyHelper, role: EmbedRole, texts: string\[\]\)/);
  // Each SITES entry names a test in this file.
  const self = await fs.readFile(fileURLToPath(import.meta.url), "utf8");
  for (const [, name] of SITES) assert.ok(self.includes("test(" + JSON.stringify(name) + ", async"), name);
});

test("stored text and fingerprints stay unprefixed", async () => {
  const sources = [source("m1", "The bakery opens at seven.")];
  await semantic.indexWorkspace("user", sources);
  const stored = await fs.readFile(indexFile(), "utf8");
  const entries = JSON.stringify(JSON.parse(stored).entries);
  assert.doesNotMatch(entries, /passage: |query: /, "no prefixed text is stored");
  assert.equal(JSON.parse(stored).entries[0].fingerprint, sources[0].fingerprint);
  // Knowledge reuses its cached vector for the same unprefixed passage text: only the query is sent again.
  const passages = [{ id: "p1", text: "Cached passage." }];
  await semantic.scoreKnowledgePassages(dataRoot, "first", passages);
  await semantic.scoreKnowledgePassages(dataRoot, "second", passages);
  assert.deepEqual(children[0].embedded().slice(-3), [["query: first"], ["passage: Cached passage."], ["query: second"]]);
});

test("helper is retired when ready reports another dimension, maxTokens or encoder", async () => {
  const variants: Array<[string, Record<string, unknown>]> = [
    ["dimension", { dimension: 768 }],
    ["maxTokens", { maxTokens: 256 }],
    ["encoder", { encoder: "another-encoder" }],
    ["no maxTokens", { maxTokens: undefined }],
    ["no encoder", { encoder: undefined }],
  ];
  for (const [name, change] of variants) {
    await reset();
    setReadyReply({ ...pinnedReady(), ...change });
    const status = await semantic.status("user");
    assert.equal(status.available, false, name);
    assert.ok(status.unavailableReason, name);
    assert.equal(children.length, 1, name);
    assert.equal(children[0].exitCode, 0, name + ": the helper was retired");
    assert.deepEqual(children[0].embedded(), [], name);
  }
  await reset();
  assert.equal((await semantic.status("user")).available, true, "the pinned ready reply is accepted");
});

test("a ready error (for example a missing tokenizers) leaves Recall unavailable with a plain reason", async (t) => {
  // The real worker runs with a Python that has a stand-in mlx package but no tokenizers.
  const stubs = path.join(home, "stub-site");
  await fs.mkdir(path.join(stubs, "mlx"), { recursive: true });
  await fs.writeFile(path.join(stubs, "mlx", "__init__.py"), "");
  await fs.writeFile(path.join(stubs, "mlx", "core.py"), "");
  const worker = fileURLToPath(new URL("./semanticRecallWorker.py", import.meta.url));
  semantic.setSemanticRecallTestHooksForTests({
    modelAvailability: async () => ({ available: true, executionIdentity: "a".repeat(64) }),
    spawn: (_command, _args, options) => spawn("/usr/bin/python3", ["-s", "-B", worker],
      { stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", HOME: home, PYTHONPATH: stubs,
        ZEROOS_RECALL_EMBEDDING_MODEL_DIR: options.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR } }),
  });
  t.after(() => semantic.setSemanticRecallTestHooksForTests({ modelAvailability: async () => ({ available: true, executionIdentity: "a".repeat(64) }), spawn: fakeSpawner() }));
  const status = await semantic.status("user");
  assert.equal(status.available, false);
  assert.match(status.unavailableReason ?? "", /The Recall model could not be loaded: ModuleNotFoundError: No module named 'tokenizers'/);
  const search = await semantic.search("user", "anything");
  assert.deepEqual(search.hits, []);
  assert.equal(search.status.available, false);
});
