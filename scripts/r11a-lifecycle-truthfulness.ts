import { assert, supervisor, fs, root, path } from "./r09-3-fixture.js";

const knowledge = await import("../server/knowledge.js");
const integrity = await import("../server/stateIntegrity.js");
const projectRoot = path.join(path.dirname(root), `${path.basename(root)}-r11a-project`);

function stage(list: Array<{ name: string; state: string; message: string }>, name: string) {
  const result = list.find((item) => item.name === name);
  assert.ok(result, `missing lifecycle stage: ${name}`);
  return result;
}

async function start() {
  supervisor.start();
  await supervisor.waitForCurrentTransition();
  return supervisor.status();
}

async function stop() {
  supervisor.stop();
  await supervisor.waitForCurrentTransition();
  return supervisor.status();
}

try {
  const healthyStart = await start();
  assert.equal(healthyStart.lifecycle, "ready");
  const healthyStartupStage = stage(healthyStart.bootStages, "State integrity");
  assert.equal(healthyStartupStage.state, "ready");
  assert.match(healthyStartupStage.message, /Knowledge validated/);
  assert.doesNotMatch(healthyStartupStage.message, /degraded/i);

  const healthyStop = await stop();
  assert.equal(healthyStop.lifecycle, "off");
  const healthySeal = stage(healthyStop.stopStages, "SEAL · Mark clean shutdown");
  assert.equal(healthySeal.state, "ready");
  assert.match(healthySeal.message, /Knowledge validated/);
  assert.doesNotMatch(healthySeal.message, /degraded/i);
  console.log("PASS 1: healthy Knowledge remains ordinary ready through startup and shutdown");

  await integrity.markSessionRunning("synthetic recovery trigger with healthy Knowledge");
  const healthyRecovery = await start();
  assert.equal(healthyRecovery.lifecycle, "ready");
  assert.equal(healthyRecovery.recovery.state, "complete");
  const healthyRecoveryStage = stage(healthyRecovery.recovery.checks, "Memory + continuity + knowledge integrity");
  assert.equal(healthyRecoveryStage.state, "ready");
  assert.doesNotMatch(healthyRecoveryStage.message, /degraded/i);
  await stop();
  console.log("PASS 2: healthy Knowledge remains ordinary ready during recovery");

  await fs.mkdir(projectRoot, { recursive: true });
  const sourceFile = path.join(projectRoot, "README.md");
  await fs.writeFile(sourceFile, "# Project\n\nThe optional amber lifecycle source is unavailable while owner-disabled.\n");
  await knowledge.syncProjectKnowledge(projectRoot, ["README.md"]);
  const source = (await knowledge.listSources()).sources.find((item) => item.sourceType === "project")!;
  await knowledge.setSourceActive(source.id, false);
  await fs.unlink(sourceFile);
  await assert.rejects(knowledge.reindexAll(), knowledge.KnowledgeUnavailableError);

  const degradedStart = await start();
  assert.equal(degradedStart.lifecycle, "ready");
  const degradedStartupStage = stage(degradedStart.bootStages, "State integrity");
  assert.equal(degradedStartupStage.state, "optional");
  assert.match(degradedStartupStage.message, /Knowledge degraded/i);
  assert.match(degradedStartupStage.message, /optional source unavailable/i);
  assert.doesNotMatch(degradedStartupStage.message, /Knowledge validated/);
  console.log("PASS 3: unavailable optional Project Knowledge is visibly degraded without blocking startup");

  const degradedStop = await stop();
  assert.equal(degradedStop.lifecycle, "off");
  const degradedSeal = stage(degradedStop.stopStages, "SEAL · Mark clean shutdown");
  assert.equal(degradedSeal.state, "optional");
  assert.match(degradedSeal.message, /Knowledge degraded/i);
  assert.match(degradedSeal.message, /clean-shutdown marker written/i);
  assert.equal((await integrity.inspectPreviousSession()).kind, "clean");
  console.log("PASS 4: degraded Knowledge remains visible while a truthful clean shutdown seal is written");

  await integrity.markSessionRunning("synthetic recovery trigger with degraded Knowledge");
  const degradedRecovery = await start();
  assert.equal(degradedRecovery.lifecycle, "ready");
  assert.equal(degradedRecovery.recovery.state, "complete");
  const degradedRecoveryStage = stage(degradedRecovery.recovery.checks, "Memory + continuity + knowledge integrity");
  assert.equal(degradedRecoveryStage.state, "optional");
  assert.match(degradedRecoveryStage.message, /Knowledge degraded/i);
  assert.match(degradedRecoveryStage.message, /optional source unavailable/i);
  console.log("PASS 5: permitted recovery succeeds and retains the degraded Knowledge stage");

  await stop();
  const indexFile = path.join(root, "knowledge", "index.json");
  const corrupt = JSON.parse(await fs.readFile(indexFile, "utf8"));
  corrupt.sources[0].availability = "malformed";
  await fs.writeFile(indexFile, `${JSON.stringify(corrupt, null, 2)}\n`);
  const corruptedStart = await start();
  assert.equal(corruptedStart.lifecycle, "recovery");
  assert.equal(corruptedStart.recovery.state, "failed");
  const failedRecoveryStage = stage(corruptedStart.recovery.checks, "Memory + continuity + knowledge integrity");
  assert.equal(failedRecoveryStage.state, "failed");
  assert.match(failedRecoveryStage.message, /availability is invalid/i);
  console.log("PASS 6: malformed canonical Knowledge remains a hard startup/recovery failure");
} finally {
  await fs.rm(projectRoot, { recursive: true, force: true });
  await fs.rm(root, { recursive: true, force: true });
}
