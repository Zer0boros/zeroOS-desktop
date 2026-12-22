import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const previousHome = process.env.HOME;
const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-r11-knowledge-"));
process.env.HOME = isolatedHome;

const knowledge = await import("./knowledge.js");

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

async function projectSource(name: string, text: string) {
  const root = path.join(isolatedHome, name);
  await fs.mkdir(root, { recursive: true });
  const file = path.join(root, "README.md");
  await fs.writeFile(file, `# Project\n\n${text}\n`);
  await knowledge.syncProjectKnowledge(root, ["README.md"]);
  const source = (await knowledge.listSources()).sources.find((item) => item.sourceType === "project")!;
  return { root, file, source };
}

function pauseUnavailableReindex() {
  const entered = barrier();
  const release = barrier();
  knowledge.setKnowledgeTestHooksForTests({
    afterPreparation: async (event) => {
      if (event.operation !== "reindex") return;
      entered.release();
      await release.promise;
    },
  });
  return { entered, release };
}

test.beforeEach(async () => {
  knowledge.setKnowledgeTestHooksForTests();
  await knowledge.flushKnowledgeWrites();
  await fs.rm(path.join(isolatedHome, "ZeroOS"), { recursive: true, force: true });
});

test("failed explicit reindex marks an active missing source unavailable and successful reindex restores it", async () => {
  const fixture = await projectSource("reindex-restore", "The unique sapphire grounding statement is initially available for retrieval.");
  assert.equal((await knowledge.retrieve("unique sapphire grounding")).sources.length, 1);
  await fs.unlink(fixture.file);
  await assert.rejects(knowledge.reindexAll(), knowledge.KnowledgeUnavailableError);
  const unavailable = (await knowledge.listSources()).sources.find((item) => item.id === fixture.source.id)!;
  assert.equal(unavailable.state, "active");
  assert.equal(unavailable.availability, "unavailable");
  assert.equal(unavailable.unavailableReason, "missing");
  assert.equal((await knowledge.retrieve("unique sapphire grounding")).sources.length, 0);
  const degraded = await knowledge.validateKnowledgeStore();
  assert.equal(degraded.ok, true);
  assert.equal(degraded.degraded, true);
  assert.deepEqual(degraded.unavailableSourceIds, [fixture.source.id]);

  await fs.writeFile(fixture.file, "# Project\n\nThe restored sapphire grounding statement is current after explicit refresh.\n");
  await knowledge.reindexAll();
  const restored = (await knowledge.listSources()).sources.find((item) => item.id === fixture.source.id)!;
  assert.equal(restored.state, "active");
  assert.equal(restored.availability, "available");
  assert.equal(restored.unavailableReason, undefined);
  assert.match((await knowledge.retrieve("restored sapphire grounding")).sources[0]?.excerpt ?? "", /restored sapphire/);
});

test("Project Knowledge sync records and then restores external source availability", async () => {
  const fixture = await projectSource("sync-restore", "The first teal project statement is available before sync failure.");
  await fs.unlink(fixture.file);
  await assert.rejects(knowledge.syncProjectKnowledge(fixture.root, ["README.md"]), knowledge.KnowledgeUnavailableError);
  assert.equal((await knowledge.listSources()).sources[0]?.availability, "unavailable");
  assert.equal((await knowledge.retrieve("first teal project statement")).sources.length, 0);
  await fs.writeFile(fixture.file, "# Project\n\nThe returned teal project statement becomes available through a successful sync.\n");
  await knowledge.syncProjectKnowledge(fixture.root, ["README.md"]);
  const restored = (await knowledge.listSources()).sources[0]!;
  assert.equal(restored.availability, "available");
  assert.match((await knowledge.retrieve("returned teal project")).sources[0]?.excerpt ?? "", /returned teal/);
});

test("stale failed refresh cannot overwrite a newer owner toggle", async () => {
  const fixture = await projectSource("stale-toggle", "The bronze source begins active before its material disappears.");
  await fs.unlink(fixture.file);
  const held = pauseUnavailableReindex();
  const refreshing = knowledge.reindexAll();
  await held.entered.promise;
  await knowledge.setSourceActive(fixture.source.id, false);
  held.release.release();
  await assert.rejects(refreshing, knowledge.KnowledgeStaleCommitError);
  const current = (await knowledge.listSources()).sources.find((item) => item.id === fixture.source.id)!;
  assert.equal(current.state, "inactive");
  assert.equal(current.availability, "available");
});

test("stale failed refresh cannot overwrite a newer remove and same-ID Project recreation", async () => {
  const fixture = await projectSource("stale-recreate", "The old magenta source disappears while an explicit refresh is preparing.");
  await fs.unlink(fixture.file);
  const held = pauseUnavailableReindex();
  const refreshing = knowledge.reindexAll();
  await held.entered.promise;
  await knowledge.removeSource(fixture.source.id);
  await fs.writeFile(fixture.file, "# Project\n\nThe old magenta source disappears while an explicit refresh is preparing.\n");
  await knowledge.syncProjectKnowledge(fixture.root, ["README.md"]);
  held.release.release();
  await assert.rejects(refreshing, knowledge.KnowledgeStaleCommitError);
  const recreated = (await knowledge.listSources()).sources.find((item) => item.id === fixture.source.id)!;
  assert.equal(recreated.availability, "available");
  assert.match((await knowledge.retrieve("old magenta source")).sources[0]?.excerpt ?? "", /old magenta/);
});

test("malformed canonical availability metadata remains a hard validation failure", async () => {
  await projectSource("malformed", "A valid ochre source precedes deliberate canonical metadata corruption.");
  const indexFile = path.join(isolatedHome, "ZeroOS", "knowledge", "index.json");
  const store = JSON.parse(await fs.readFile(indexFile, "utf8"));
  store.sources[0].availability = "unknown-state";
  await fs.writeFile(indexFile, `${JSON.stringify(store, null, 2)}\n`);
  const validation = await knowledge.validateKnowledgeStore();
  assert.equal(validation.ok, false);
  assert.equal(validation.degraded, false);
  assert.match(validation.message, /availability is invalid/);
  await assert.rejects(knowledge.reindexAll(), /availability is invalid/);
});

test("inactive unavailable external source remains degraded without becoming canonical corruption", async () => {
  const fixture = await projectSource("inactive-degraded", "The optional silver source can become unavailable while owner-disabled.");
  await knowledge.setSourceActive(fixture.source.id, false);
  await fs.unlink(fixture.file);
  await assert.rejects(knowledge.reindexAll(), knowledge.KnowledgeUnavailableError);
  const current = (await knowledge.listSources()).sources[0]!;
  assert.equal(current.state, "inactive");
  assert.equal(current.availability, "unavailable");
  const validation = await knowledge.validateKnowledgeStore();
  assert.equal(validation.ok, true);
  assert.equal(validation.degraded, true);
});

test.after(async () => {
  knowledge.setKnowledgeTestHooksForTests();
  await knowledge.flushKnowledgeWrites();
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  await fs.rm(isolatedHome, { recursive: true, force: true });
});
