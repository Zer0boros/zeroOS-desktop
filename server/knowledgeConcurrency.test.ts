import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";

const previousHome = process.env.HOME;
const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-r12-knowledge-"));
process.env.HOME = isolatedHome;

const knowledge = await import("./knowledge.js");
const { ordinaryOperations } = await import("./ordinaryOperations.js");
const { dispatchRoutes } = await import("./routes/dispatch.js");
const { handle: knowledgeRoute } = await import("./routes/knowledge.js");
import type { RouteContext } from "./routes/types.js";

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

async function importText(name: string, text: string) {
  return knowledge.importSource({ name, mediaType: "text/plain", base64: Buffer.from(text).toString("base64") });
}

async function writeProject(root: string, text: string): Promise<void> {
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, "README.md"), text);
}

async function indexBytes(): Promise<Buffer> {
  return fs.readFile(path.join(isolatedHome, "ZeroOS", "knowledge", "index.json"));
}

function pause(operation: "import" | "reindex" | "project-sync") {
  const entered = barrier();
  const release = barrier();
  knowledge.setKnowledgeTestHooksForTests({
    afterPreparation: async (event) => {
      if (event.operation !== operation) return;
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
  ordinaryOperations.open("off");
});

test("paused reindex cannot resurrect a source removed by a newer commit", async () => {
  const source = await importText("remove-a.txt", "Source A contains enough unique amber material for a checked rebuild and retrieval test.");
  const held = pause("reindex");
  const rebuilding = knowledge.reindexAll();
  await held.entered.promise;
  await knowledge.removeSource(source.id);
  held.release.release();
  await assert.rejects(rebuilding, knowledge.KnowledgeStaleCommitError);
  assert.equal((await knowledge.listSources()).sources.some((item) => item.id === source.id), false);
  assert.equal((await knowledge.retrieve("unique amber material")).sources.length, 0);
});

test("paused reindex cannot reverse a newer deactivation", async () => {
  const source = await importText("deactivate-a.txt", "Source A records a distinctive cobalt statement for the deactivation concurrency case.");
  const held = pause("reindex");
  const rebuilding = knowledge.reindexAll();
  await held.entered.promise;
  await knowledge.setSourceActive(source.id, false);
  held.release.release();
  await assert.rejects(rebuilding, knowledge.KnowledgeStaleCommitError);
  assert.equal((await knowledge.listSources()).sources.find((item) => item.id === source.id)?.state, "inactive");
  assert.equal((await knowledge.retrieve("distinctive cobalt statement")).sources.length, 0);
});

test("paused reindex cannot reverse a newer activation", async () => {
  const source = await importText("activate-a.txt", "Source A records a distinctive silver statement for the activation concurrency case.");
  await knowledge.setSourceActive(source.id, false);
  const held = pause("reindex");
  const rebuilding = knowledge.reindexAll();
  await held.entered.promise;
  await knowledge.setSourceActive(source.id, true);
  held.release.release();
  await assert.rejects(rebuilding, knowledge.KnowledgeStaleCommitError);
  assert.equal((await knowledge.listSources()).sources.find((item) => item.id === source.id)?.state, "active");
});

test("an unrelated import survives an older rebuild commit", async () => {
  const first = await importText("first.txt", "First source has durable violet material that can be rebuilt without replacing unrelated records.");
  const held = pause("reindex");
  const rebuilding = knowledge.reindexAll();
  await held.entered.promise;
  const second = await importText("second.txt", "Second source is imported after the older rebuild snapshot and must remain canonical.");
  held.release.release();
  await rebuilding;
  const ids = new Set((await knowledge.listSources()).sources.map((item) => item.id));
  assert.equal(ids.has(first.id), true);
  assert.equal(ids.has(second.id), true);
});

test("a paused import cannot attach old extraction to replaced source bytes", async () => {
  const held = pause("import");
  let originalPath = "";
  knowledge.setKnowledgeTestHooksForTests({
    afterPreparation: async (event) => {
      if (event.operation !== "import") return;
      originalPath = event.originalPaths[0]!;
      held.entered.release();
      await held.release.promise;
    },
  });
  const importing = importText("changed.txt", "Original source bytes contain a trustworthy orange extraction before the barrier.");
  await held.entered.promise;
  await fs.writeFile(originalPath, "Replacement bytes must never receive the extraction from the prior source version.");
  held.release.release();
  await assert.rejects(importing, knowledge.KnowledgeStaleCommitError);
  assert.equal((await knowledge.listSources()).sources.length, 0);
});

test("two rebuilds from one source version allow only the current checked result", async () => {
  await importText("double.txt", "Two concurrent rebuilds share this source version, but only a current result may publish.");
  const entered = [barrier(), barrier()];
  const releases = [barrier(), barrier()];
  let count = 0;
  knowledge.setKnowledgeTestHooksForTests({
    afterPreparation: async (event) => {
      if (event.operation !== "reindex") return;
      const index = count++;
      entered[index]!.release();
      await releases[index]!.promise;
    },
  });
  const first = knowledge.reindexAll();
  await entered[0]!.promise;
  const second = knowledge.reindexAll();
  await entered[1]!.promise;
  releases[0]!.release();
  await first;
  releases[1]!.release();
  await assert.rejects(second, knowledge.KnowledgeStaleCommitError);
  assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
});

test("a valid source rebuild can commit while a different source's newer state wins", async () => {
  const first = await importText("first.txt", "First source has repairable indigo content independent from the second source toggle.");
  const second = await importText("second.txt", "Second source has durable teal content whose newer inactive state must survive.");
  await fs.unlink(first.extractedPath);
  const held = pause("reindex");
  const rebuilding = knowledge.reindexAll();
  await held.entered.promise;
  await knowledge.setSourceActive(second.id, false);
  held.release.release();
  await assert.rejects(rebuilding, knowledge.KnowledgeStaleCommitError);
  assert.equal(await fs.readFile(first.extractedPath, "utf8").then((text) => text.includes("indigo")), true);
  assert.equal((await knowledge.listSources()).sources.find((item) => item.id === second.id)?.state, "inactive");
});

test("paused Project Knowledge sync cannot overwrite newer project state", async () => {
  const projectRoot = path.join(isolatedHome, "project-state");
  await writeProject(projectRoot, "# Project\n\nVersion one contains the canonical bronze project statement for retrieval.\n");
  await knowledge.syncProjectKnowledge(projectRoot, ["README.md"]);
  const source = (await knowledge.listSources()).sources.find((item) => item.sourceType === "project")!;
  const beforeExtraction = await fs.readFile(source.extractedPath);
  await writeProject(projectRoot, "# Project\n\nVersion two contains a changed gold project statement for the stale sync.\n");
  const held = pause("project-sync");
  const syncing = knowledge.syncProjectKnowledge(projectRoot, ["README.md"]);
  await held.entered.promise;
  await knowledge.setSourceActive(source.id, false);
  held.release.release();
  await assert.rejects(syncing, knowledge.KnowledgeStaleCommitError);
  assert.equal((await knowledge.listSources()).sources.find((item) => item.id === source.id)?.state, "inactive");
  assert.deepEqual(await fs.readFile(source.extractedPath), beforeExtraction);
});

test("an older Project Knowledge sync cannot overwrite a newer sync", async () => {
  const projectRoot = path.join(isolatedHome, "project-sync-order");
  await writeProject(projectRoot, "# Project\n\nVersion one provides the initial green project synchronization record.\n");
  await knowledge.syncProjectKnowledge(projectRoot, ["README.md"]);
  await writeProject(projectRoot, "# Project\n\nVersion two belongs only to the older paused synchronization result.\n");
  const entered = barrier();
  const release = barrier();
  let held = false;
  knowledge.setKnowledgeTestHooksForTests({
    afterPreparation: async (event) => {
      if (event.operation !== "project-sync" || held) return;
      held = true;
      entered.release();
      await release.promise;
    },
  });
  const older = knowledge.syncProjectKnowledge(projectRoot, ["README.md"]);
  await entered.promise;
  await writeProject(projectRoot, "# Project\n\nVersion three is the newer canonical magenta synchronization result.\n");
  knowledge.setKnowledgeTestHooksForTests();
  await knowledge.syncProjectKnowledge(projectRoot, ["README.md"]);
  release.release();
  await assert.rejects(older, knowledge.KnowledgeStaleCommitError);
  assert.match((await knowledge.retrieve("canonical magenta synchronization")).sources[0]?.excerpt ?? "", /Version three/);
  const source = (await knowledge.listSources()).sources.find((item) => item.sourceType === "project")!;
  const extracted = await fs.readFile(source.extractedPath, "utf8");
  assert.match(extracted, /Version three/);
  assert.doesNotMatch(extracted, /Version two/);
});

test("extraction failure leaves canonical index and extraction intact", async () => {
  const source = await importText("failure.txt", "The prior canonical maroon extraction must survive a later extraction failure unchanged.");
  const beforeIndex = await indexBytes();
  const beforeExtraction = await fs.readFile(source.extractedPath);
  await fs.writeFile(source.originalPath, "short");
  await assert.rejects(knowledge.reindexAll(), /no extractable text/);
  assert.deepEqual(await indexBytes(), beforeIndex);
  assert.deepEqual(await fs.readFile(source.extractedPath), beforeExtraction);
});

test("checked store persistence failure rolls extracted text back", async () => {
  const source = await importText("persistence.txt", "The prior canonical crimson extraction remains intact if index promotion fails.");
  const beforeIndex = await indexBytes();
  const beforeExtraction = await fs.readFile(source.extractedPath);
  await fs.writeFile(source.originalPath, "A newer valid crimson source version is prepared but its store promotion will fail.");
  knowledge.setKnowledgeTestHooksForTests({
    beforeIndexPromotion: async () => {
      throw new Error("synthetic checked store persistence failure");
    },
  });
  await assert.rejects(knowledge.reindexAll(), /synthetic checked store persistence failure/);
  assert.deepEqual(await indexBytes(), beforeIndex);
  assert.deepEqual(await fs.readFile(source.extractedPath), beforeExtraction);
});

test("failed rollback restoration retains the prior extraction backup", async () => {
  const source = await importText("rollback-retention.txt", "The prior canonical amber extraction must remain retained if rollback restoration fails.");
  const beforeIndex = await indexBytes();
  const beforeExtraction = await fs.readFile(source.extractedPath);
  await fs.writeFile(source.originalPath, "A newer amber extraction is prepared, but both index promotion and restoration will fail.");
  knowledge.setKnowledgeTestHooksForTests({
    beforeIndexPromotion: async () => {
      throw new Error("synthetic checked store persistence failure");
    },
    beforeRollbackRestore: async () => {
      throw new Error("synthetic rollback restoration failure");
    },
  });
  await assert.rejects(knowledge.reindexAll(), /checked commit and extracted-text rollback failed/i);
  assert.deepEqual(await indexBytes(), beforeIndex);
  await assert.rejects(fs.readFile(source.extractedPath), { code: "ENOENT" });
  const directory = path.dirname(source.extractedPath);
  const retained = (await fs.readdir(directory)).filter((name) => name.includes(".r12-old-"));
  assert.equal(retained.length, 1);
  assert.deepEqual(await fs.readFile(path.join(directory, retained[0]!)), beforeExtraction);
});

test("project recreation waits for remove cleanup and keeps its new extraction", async () => {
  const projectRoot = path.join(isolatedHome, "remove-recreate-project");
  await writeProject(projectRoot, "# Project\n\nThe initial violet project source exists before deterministic removal and recreation.\n");
  await knowledge.syncProjectKnowledge(projectRoot, ["README.md"]);
  const source = (await knowledge.listSources()).sources.find((item) => item.sourceType === "project")!;
  const cleanupEntered = barrier();
  const releaseCleanup = barrier();
  const syncPrepared = barrier();
  knowledge.setKnowledgeTestHooksForTests({
    beforeDerivedCleanup: async (event) => {
      if (event.operation !== "remove" || event.sourceId !== source.id) return;
      cleanupEntered.release();
      await releaseCleanup.promise;
    },
    afterPreparation: async (event) => {
      if (event.operation === "project-sync") syncPrepared.release();
    },
  });
  const removing = knowledge.removeSource(source.id);
  await cleanupEntered.promise;
  await writeProject(projectRoot, "# Project\n\nThe recreated green project source and extraction must survive the older cleanup.\n");
  let syncSettled = false;
  const syncing = knowledge.syncProjectKnowledge(projectRoot, ["README.md"]).finally(() => { syncSettled = true; });
  await syncPrepared.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(syncSettled, false);
  releaseCleanup.release();
  await removing;
  await syncing;
  const recreated = (await knowledge.listSources()).sources.find((item) => item.id === source.id)!;
  assert.match(await fs.readFile(recreated.extractedPath, "utf8"), /recreated green/);
});

test("newer project sync waits for older sync cleanup and keeps the reused source ID", async () => {
  const projectRoot = path.join(isolatedHome, "sync-remove-recreate-project");
  await fs.mkdir(projectRoot, { recursive: true });
  await fs.writeFile(path.join(projectRoot, "README.md"), "# Project\n\nThe stable README remains in both project synchronization operations.\n");
  await fs.writeFile(path.join(projectRoot, "CHANGELOG.md"), "# Changes\n\nThe initial copper changelog source exists before removal.\n");
  await knowledge.syncProjectKnowledge(projectRoot, ["README.md", "CHANGELOG.md"]);
  const removed = (await knowledge.listSources()).sources.find((item) => item.relativePath === "CHANGELOG.md")!;
  const cleanupEntered = barrier();
  const releaseCleanup = barrier();
  const newerPrepared = barrier();
  let preparations = 0;
  knowledge.setKnowledgeTestHooksForTests({
    beforeDerivedCleanup: async (event) => {
      if (event.operation !== "project-sync-cleanup" || event.sourceId !== removed.id) return;
      cleanupEntered.release();
      await releaseCleanup.promise;
    },
    afterPreparation: async (event) => {
      if (event.operation === "project-sync" && ++preparations === 2) newerPrepared.release();
    },
  });
  const older = knowledge.syncProjectKnowledge(projectRoot, ["README.md"]);
  await cleanupEntered.promise;
  await fs.writeFile(path.join(projectRoot, "CHANGELOG.md"), "# Changes\n\nThe newer silver changelog extraction must survive older sync cleanup.\n");
  let newerSettled = false;
  const newer = knowledge.syncProjectKnowledge(projectRoot, ["README.md", "CHANGELOG.md"]).finally(() => { newerSettled = true; });
  await newerPrepared.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(newerSettled, false);
  releaseCleanup.release();
  await older;
  await newer;
  const recreated = (await knowledge.listSources()).sources.find((item) => item.id === removed.id)!;
  assert.match(await fs.readFile(recreated.extractedPath, "utf8"), /newer silver/);
});

test("derived cleanup failure reports after logical removal without harming later recreation", async () => {
  const projectRoot = path.join(isolatedHome, "cleanup-failure-project");
  await writeProject(projectRoot, "# Project\n\nThe original bronze project source will be removed before cleanup fails.\n");
  await knowledge.syncProjectKnowledge(projectRoot, ["README.md"]);
  const source = (await knowledge.listSources()).sources.find((item) => item.sourceType === "project")!;
  const unrelated = await importText("unrelated.txt", "An unrelated indigo imported source remains intact through cleanup failure and recovery.");
  knowledge.setKnowledgeTestHooksForTests({
    beforeDerivedCleanup: async (event) => {
      if (event.operation === "remove" && event.sourceId === source.id) throw new Error("synthetic derived cleanup failure");
    },
  });
  await assert.rejects(knowledge.removeSource(source.id), /synthetic derived cleanup failure/);
  const afterFailure = await knowledge.listSources();
  assert.equal(afterFailure.sources.some((item) => item.id === source.id), false);
  assert.equal(afterFailure.sources.some((item) => item.id === unrelated.id), true);
  assert.match(await fs.readFile(source.extractedPath, "utf8"), /original bronze/);
  knowledge.setKnowledgeTestHooksForTests();
  await writeProject(projectRoot, "# Project\n\nThe later cyan recreation remains intact after the failed cleanup operation settled.\n");
  await knowledge.syncProjectKnowledge(projectRoot, ["README.md"]);
  const recreated = (await knowledge.listSources()).sources.find((item) => item.id === source.id)!;
  assert.match(await fs.readFile(recreated.extractedPath, "utf8"), /later cyan/);
  assert.equal((await knowledge.listSources()).sources.some((item) => item.id === unrelated.id), true);
});

test("project cleanup failure waits for every owned cleanup attempt before queue release", async () => {
  const projectRoot = path.join(isolatedHome, "cleanup-settlement-project");
  await fs.mkdir(projectRoot, { recursive: true });
  await fs.writeFile(path.join(projectRoot, "README.md"), "# Project\n\nThe crimson README cleanup fails after its logical removal commits.\n");
  await fs.writeFile(path.join(projectRoot, "CHANGELOG.md"), "# Changes\n\nThe ochre changelog cleanup remains pending until its deterministic barrier releases.\n");
  await knowledge.syncProjectKnowledge(projectRoot, ["README.md", "CHANGELOG.md"]);
  const projectSources = (await knowledge.listSources()).sources.filter((item) => item.sourceType === "project");
  const failed = projectSources.find((item) => item.relativePath === "README.md")!;
  const held = projectSources.find((item) => item.relativePath === "CHANGELOG.md")!;
  const cleanupEntered = barrier();
  const releaseCleanup = barrier();
  knowledge.setKnowledgeTestHooksForTests({
    beforeDerivedCleanup: async (event) => {
      if (event.operation !== "project-sync-cleanup") return;
      if (event.sourceId === failed.id) throw new Error("synthetic project cleanup failure");
      if (event.sourceId === held.id) {
        cleanupEntered.release();
        await releaseCleanup.promise;
      }
    },
  });
  let settled = false;
  const syncing = knowledge.syncProjectKnowledge(projectRoot, []).finally(() => { settled = true; });
  await cleanupEntered.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  releaseCleanup.release();
  await assert.rejects(syncing, /derived cleanup failed after the checked index commit/i);
  assert.equal((await knowledge.listSources()).sources.some((item) => item.sourceType === "project"), false);
  assert.match(await fs.readFile(failed.extractedPath, "utf8"), /crimson README/);
  await assert.rejects(fs.readFile(held.extractedPath), { code: "ENOENT" });
});

test("a routed removal retains R09 ownership through derived cleanup", async () => {
  const source = await importText("owned-cleanup.txt", "A routed Knowledge removal retains ordinary operation ownership until derived cleanup settles.");
  ordinaryOperations.open("running");
  const cleanupEntered = barrier();
  const releaseCleanup = barrier();
  knowledge.setKnowledgeTestHooksForTests({
    beforeDerivedCleanup: async (event) => {
      if (event.operation !== "remove" || event.sourceId !== source.id) return;
      cleanupEntered.release();
      await releaseCleanup.promise;
    },
  });
  const sent: Array<{ status: number; body: unknown }> = [];
  const context: RouteContext = {
    req: { method: "POST", headers: {} } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL("http://synthetic/knowledge/remove"),
    sessionSecret: "synthetic",
    streamUpload: async () => 0,
    readJson: async () => ({ id: source.id }),
    sendJson: (_response, status, body) => { sent.push({ status, body }); },
  };
  const request = dispatchRoutes(context, [knowledgeRoute]);
  await cleanupEntered.promise;
  assert.equal(ordinaryOperations.hasWork(), true);
  let drained = false;
  const draining = ordinaryOperations.drain(1_000).then(() => { drained = true; });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(drained, false);
  releaseCleanup.release();
  await request;
  await draining;
  assert.equal(sent.at(-1)?.status, 200);
  assert.equal(ordinaryOperations.hasWork(), false);
  ordinaryOperations.open("off");
});

test("a paused routed rebuild retains R09 ownership until it settles", async () => {
  await importText("owned.txt", "A routed Knowledge rebuild retains ordinary operation ownership through its final checked commit.");
  ordinaryOperations.open("running");
  const held = pause("reindex");
  const sent: Array<{ status: number; body: unknown }> = [];
  const context: RouteContext = {
    req: { method: "POST", headers: {} } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL("http://synthetic/knowledge/reindex"),
    sessionSecret: "synthetic",
    streamUpload: async () => 0,
    readJson: async () => ({}),
    sendJson: (_response, status, body) => { sent.push({ status, body }); },
  };
  const request = dispatchRoutes(context, [knowledgeRoute]);
  await held.entered.promise;
  assert.equal(ordinaryOperations.hasWork(), true);
  let drained = false;
  const draining = ordinaryOperations.drain(1_000).then(() => { drained = true; });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(drained, false);
  held.release.release();
  await request;
  await draining;
  assert.equal(sent.at(-1)?.status, 200);
  assert.equal(ordinaryOperations.hasWork(), false);
  ordinaryOperations.open("off");
});

test("retry after stale rejection starts from the newer canonical state", async () => {
  const source = await importText("retry.txt", "A stale first rebuild is followed by a fresh retry from the newer inactive canonical state.");
  const held = pause("reindex");
  const first = knowledge.reindexAll();
  await held.entered.promise;
  await knowledge.setSourceActive(source.id, false);
  held.release.release();
  await assert.rejects(first, knowledge.KnowledgeStaleCommitError);
  knowledge.setKnowledgeTestHooksForTests();
  await knowledge.reindexAll();
  assert.equal((await knowledge.listSources()).sources.find((item) => item.id === source.id)?.state, "inactive");
  assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
});

test.after(async () => {
  knowledge.setKnowledgeTestHooksForTests();
  await knowledge.flushKnowledgeWrites();
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  await fs.rm(isolatedHome, { recursive: true, force: true });
});
