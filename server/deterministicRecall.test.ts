import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";

test("the explicit Recall miss response returns before model generation", async () => {
  const source = await fs.readFile(new URL("./routes/aiRuntime.ts", import.meta.url), "utf8");
  const decision = source.indexOf("conversationRecall.isDeterministicRecallMiss(");
  const modelGeneration = source.indexOf("const result = await provider.chat(", decision);

  assert.ok(decision >= 0, "the AI route must contain the deterministic Recall miss gate");
  assert.ok(modelGeneration > decision, "the model path must remain after the deterministic Recall miss gate");
  const missBranch = source.slice(decision, modelGeneration);
  assert.match(missBranch, /RECALL_MISS_RESPONSE/);
  assert.match(missBranch, /sources: \[\]/);
  assert.match(missBranch, /sendJson\(res, 200/);
  assert.match(missBranch, /return true/);
});
