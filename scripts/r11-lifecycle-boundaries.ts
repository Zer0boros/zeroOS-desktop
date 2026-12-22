import { assert, boot, supervisor, request, fs, root, path } from "./r09-3-fixture.js";

const knowledge = await import("../server/knowledge.js");
const integrity = await import("../server/stateIntegrity.js");
const projectRoot = path.join(path.dirname(root), `${path.basename(root)}-r11-project`);

try {
  await fs.mkdir(projectRoot, { recursive: true });
  const sourceFile = path.join(projectRoot, "README.md");
  await fs.writeFile(sourceFile, "# Project\n\nThe optional violet lifecycle source can be unavailable while owner-disabled.\n");
  await knowledge.syncProjectKnowledge(projectRoot, ["README.md"]);
  const source = (await knowledge.listSources()).sources.find((item) => item.sourceType === "project")!;
  await knowledge.setSourceActive(source.id, false);
  await fs.unlink(sourceFile);
  await assert.rejects(knowledge.reindexAll(), knowledge.KnowledgeUnavailableError);
  const validation = await knowledge.validateKnowledgeStore();
  assert.equal(validation.ok, true);
  assert.equal(validation.degraded, true);
  assert.deepEqual(validation.unavailableSourceIds, [source.id]);

  await boot();
  assert.equal(supervisor.status().lifecycle, "ready");
  const stop = await request("/lifecycle/stop");
  assert.equal(stop.status, 202);
  await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, "off");
  assert.equal((await integrity.inspectPreviousSession()).kind, "clean");
  console.log("PASS 1: inactive unavailable optional Project Knowledge degrades validation and permits a truthful clean shutdown seal");
} finally {
  await fs.rm(projectRoot, { recursive: true, force: true });
  await fs.rm(root, { recursive: true, force: true });
}
