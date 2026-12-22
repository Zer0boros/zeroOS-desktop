import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import type { ChildProcess, ExecFileOptionsWithStringEncoding } from "node:child_process";

const previousHome = process.env.HOME;
const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-x041-knowledge-"));
process.env.HOME = isolatedHome;

type ExtractionMode = "valid" | "oversize" | "stall" | "failure";
let extractionMode: ExtractionMode = "valid";
let extractionFiles: string[] = [];
let extractionOptions: ExecFileOptionsWithStringEncoding[] = [];

function fakeExecFile(
  _command: string,
  args: readonly string[],
  options: ExecFileOptionsWithStringEncoding,
  callback: (error: Error | null, stdout: string, stderr: string) => void,
): ChildProcess {
  const file = args[0] === "-p" ? args[1]! : args.at(-1)!;
  extractionFiles.push(file);
  extractionOptions.push(options);
  setImmediate(() => {
    if (extractionMode === "oversize") {
      callback(null, "X".repeat(65), "");
      return;
    }
    if (extractionMode === "stall") {
      const error = Object.assign(new Error("synthetic extraction timeout"), { killed: true, signal: "SIGKILL" });
      callback(error, "", "");
      return;
    }
    if (extractionMode === "failure") {
      callback(new Error("synthetic extraction failure"), "", "");
      return;
    }
    callback(null, "<w:p>Bounded synthetic extraction remains valid and publishes only after completion.</w:p>", "");
  });
  return {} as ChildProcess;
}

const unexpectedProcess = () => assert.fail("Unexpected native process in isolated extraction bounds test.");
mock.module("node:child_process", { namedExports: { execFile: fakeExecFile, execFileSync: unexpectedProcess, spawn: unexpectedProcess, spawnSync: unexpectedProcess } });
const knowledge = await import("./knowledge.js");

async function projectFile(name: string, text: string): Promise<{ root: string; file: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `zeroos-x041-${name}-`));
  const file = path.join(root, "README.md");
  await fs.writeFile(file, text);
  return { root, file };
}

async function expectGone(file: string): Promise<void> {
  await assert.rejects(fs.access(file), (error: NodeJS.ErrnoException) => error.code === "ENOENT");
}

test.beforeEach(async () => {
  knowledge.setKnowledgeTestHooksForTests();
  await knowledge.flushKnowledgeWrites();
  await fs.rm(path.join(isolatedHome, "ZeroOS"), { recursive: true, force: true });
  extractionMode = "valid";
  extractionFiles = [];
  extractionOptions = [];
});

test("an exactly-at-limit document succeeds while an above-limit import rejects before storage or extraction", async () => {
  knowledge.setKnowledgeTestHooksForTests({ sourceByteLimit: 128 });
  const exact = Buffer.from("A bounded exact-limit Knowledge document remains valid. ".padEnd(128, "x"));
  const source = await knowledge.importSource({ name: "exact.txt", base64: exact.toString("base64") });
  assert.equal(source.sizeBytes, 128);
  assert.equal((await knowledge.listSources()).sources.length, 1);

  await fs.rm(path.join(isolatedHome, "ZeroOS"), { recursive: true, force: true });
  knowledge.setKnowledgeTestHooksForTests({ sourceByteLimit: 64 });
  const oversized = Buffer.alloc(65, 0x61).toString("base64");
  await assert.rejects(knowledge.importSource({ name: "oversized.txt", base64: oversized }), /limited to 25 MB/);
  await expectGone(path.join(isolatedHome, "ZeroOS", "knowledge"));
  assert.deepEqual(extractionFiles, []);
});

test("a source that grows after its stable handle opens is rejected by the bounded sentinel read", async () => {
  const fixture = await projectFile("grow", "G".repeat(80));
  let changed = false;
  knowledge.setKnowledgeTestHooksForTests({
    sourceByteLimit: 128,
    afterSourceOpen: async ({ file }) => {
      if (changed || file !== fixture.file) return;
      changed = true;
      await fs.appendFile(file, "H".repeat(60));
    },
  });
  await assert.rejects(knowledge.syncProjectKnowledge(fixture.root, ["README.md"]), /changed while reading/);
  assert.equal((await knowledge.listSources()).sources.length, 0);
  await fs.rm(fixture.root, { recursive: true, force: true });
});

test("replacement after open cannot publish the stale opened-file result", async () => {
  const fixture = await projectFile("replace", "Original stable source text remains long enough to index safely.");
  let changed = false;
  knowledge.setKnowledgeTestHooksForTests({
    afterSourceOpen: async ({ file }) => {
      if (changed || file !== fixture.file) return;
      changed = true;
      await fs.rename(file, `${file}.old`);
      await fs.writeFile(file, "Replacement source text has the same purpose but a different inode.");
    },
  });
  await assert.rejects(knowledge.syncProjectKnowledge(fixture.root, ["README.md"]), /changed while reading/);
  assert.equal((await knowledge.listSources()).sources.length, 0);
  await fs.rm(fixture.root, { recursive: true, force: true });
});

test("current containment accepts contained links and rejects escaping links, special objects and unsupported paths", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-x041-objects-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-x041-outside-"));
  await fs.writeFile(path.join(root, "real.md"), "Contained symbolic link content remains approved and bounded for Knowledge.");
  await fs.symlink("real.md", path.join(root, "README.md"));
  assert.equal((await knowledge.syncProjectKnowledge(root, ["README.md"])).sources, 1);

  await fs.rm(path.join(isolatedHome, "ZeroOS"), { recursive: true, force: true });
  await fs.unlink(path.join(root, "README.md"));
  await fs.writeFile(path.join(outside, "outside.md"), "Escaping symbolic link content must not enter Knowledge retrieval.");
  await fs.symlink(path.join(outside, "outside.md"), path.join(root, "README.md"));
  await assert.rejects(knowledge.syncProjectKnowledge(root, ["README.md"]), /symlink escapes/);
  await fs.unlink(path.join(root, "README.md"));
  await fs.mkdir(path.join(root, "README.md"));
  await assert.rejects(knowledge.syncProjectKnowledge(root, ["README.md"]), /not a regular file/);
  await assert.rejects(knowledge.syncProjectKnowledge(root, ["unsupported.pdf"]), /only accepts Markdown and text/);
  await assert.rejects(knowledge.importSource({ name: "unsupported.exe", base64: "YQ==" }), /Unsupported Library source type/);
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(outside, { recursive: true, force: true });
});

test("oversized extraction output fails and removes temporary and partial source state", async () => {
  extractionMode = "oversize";
  knowledge.setKnowledgeTestHooksForTests({ extractedCharLimit: 64, extractionTimeoutMs: 10 });
  await assert.rejects(
    knowledge.importSource({ name: "oversize.docx", base64: Buffer.from("synthetic docx").toString("base64") }),
    /exceeds the 8,000,000-character output limit/,
  );
  assert.equal((await knowledge.listSources()).sources.length, 0);
  assert.equal(extractionOptions[0]?.maxBuffer, 257);
  assert.equal(extractionOptions[0]?.timeout, 10);
  assert.equal(extractionOptions[0]?.killSignal, "SIGKILL");
  await expectGone(path.dirname(extractionFiles[0]!));
});

test("timed-out and failed extraction settle and clean up before a later valid import", async () => {
  knowledge.setKnowledgeTestHooksForTests({ extractedCharLimit: 128, extractionTimeoutMs: 5 });
  extractionMode = "stall";
  await assert.rejects(
    knowledge.importSource({ name: "stall.docx", base64: Buffer.from("stall").toString("base64") }),
    /did not finish before the timeout/,
  );
  await expectGone(path.dirname(extractionFiles[0]!));
  assert.equal((await knowledge.listSources()).sources.length, 0);

  extractionMode = "failure";
  await assert.rejects(
    knowledge.importSource({ name: "failure.docx", base64: Buffer.from("failure").toString("base64") }),
    /synthetic extraction failure/,
  );
  await expectGone(path.dirname(extractionFiles[1]!));
  assert.equal((await knowledge.listSources()).sources.length, 0);

  extractionMode = "valid";
  const recovered = await knowledge.importSource({ name: "valid.docx", base64: Buffer.from("valid").toString("base64") });
  assert.equal(recovered.chunks, 1);
  assert.equal((await knowledge.listSources()).sources.length, 1);
  await expectGone(path.dirname(extractionFiles[2]!));
});

test("ordinary imported and Project Knowledge remain bounded and retrievable", async () => {
  const imported = await knowledge.importSource({
    name: "ordinary.txt",
    base64: Buffer.from("Ordinary imported Knowledge remains available after bounded read enforcement.").toString("base64"),
  });
  const fixture = await projectFile("ordinary", "Ordinary Project Knowledge remains externally sourced and retrievable.");
  await knowledge.syncProjectKnowledge(fixture.root, ["README.md"]);
  assert.equal((await knowledge.retrieve("bounded read enforcement")).sources[0]?.sourceId, imported.id);
  assert.match((await knowledge.retrieve("externally sourced retrievable")).sources[0]?.excerpt ?? "", /Ordinary Project Knowledge/);
  await fs.rm(fixture.root, { recursive: true, force: true });
});

test.after(async () => {
  knowledge.setKnowledgeTestHooksForTests();
  await knowledge.flushKnowledgeWrites();
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  await fs.rm(isolatedHome, { recursive: true, force: true });
});
