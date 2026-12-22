import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PurgeClock } from "./purgeClock.js";
import { RESTORE_CLOCK_REFUSAL } from "../src/lib/zeroos/restoreGuidance.js";

/** DE 217 MED 2: the server clock refusal (purgeClock.ts:87) must equal the client constant it is translated by. */
test("purgeClock :87 refusal equals RESTORE_CLOCK_REFUSAL in src/lib/zeroos/restoreGuidance.ts", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "de217-pair-"));
  await fs.mkdir(path.join(root, "projects"), { recursive: true });
  try {
    const clock = new PurgeClock(() => ({ wall: 100_000, mono: 1_000, continuous: true }));
    let server = "";
    await assert.rejects(() => clock.requireTime(root), (e: unknown) => { server = e instanceof Error ? e.message : String(e); return true; });
    assert.strictEqual(server, RESTORE_CLOCK_REFUSAL, "server purgeClock.ts:87 and client RESTORE_CLOCK_REFUSAL must match exactly");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
