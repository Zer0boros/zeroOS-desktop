// 205 S6 R9 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md section 13, D4, D7). Index metadata names the
// encoder ("zeroos-mlx-bert-v1"), and an index is reused only while that name matches. So the bytes that compute the
// vectors are pinned to that name here: a change to the worker or the encoder must either keep the vectors (new parity
// run M1, then update these hashes) or rename the encoder, which rebuilds every index.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import test from "node:test";
import { SEMANTIC_MODEL_METADATA } from "./semanticExecution.js";

const PINNED: Record<string, Record<string, string>> = {
  "zeroos-mlx-bert-v1": {
    "semanticRecallWorker.py": "e3c35a5e5f9c1c72978d30ce02e8d97dabe5cc7ee3eee72b6a9dee4790b00565",
    "semanticRecallEncoder.py": "c05780bc773f4dd816b7c8020555aed63d564e6fc712378ddc20e6281bbda3a8",
  },
};

test("worker and encoder bytes match the pinned hashes for encoder zeroos-mlx-bert-v1", async () => {
  assert.equal(SEMANTIC_MODEL_METADATA.encoder, "zeroos-mlx-bert-v1");
  const pinned = PINNED[SEMANTIC_MODEL_METADATA.encoder];
  assert.ok(pinned, `no pinned worker and encoder bytes for encoder ${SEMANTIC_MODEL_METADATA.encoder}`);
  for (const [name, expected] of Object.entries(pinned)) {
    const bytes = await fs.readFile(new URL("./" + name, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expected,
      `${name} changed: run the M1 parity test and update this pin, or rename the encoder (rebuilds every index)`);
  }
  const encoder = await fs.readFile(new URL("./semanticRecallEncoder.py", import.meta.url), "utf8");
  assert.match(encoder, /^ENCODER = "zeroos-mlx-bert-v1"$/m);
});
