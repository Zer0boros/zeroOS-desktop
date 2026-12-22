import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createLifecycleAudit } from "./lifecycleAudit.ts";

test("lifecycle audit appends and reloads model operations", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-lifecycle-audit-"));
  const audit = createLifecycleAudit(async () => root);

  await audit.append({
    at: "2026-09-08T10:00:00.000Z",
    capability: "vision",
    action: "load",
    outcome: "completed",
    durationMs: 1_200,
    resident: true,
    message: "Vision load completed.",
  });
  await audit.append({
    at: "2026-09-08T10:02:00.000Z",
    capability: "vision",
    action: "unload",
    outcome: "completed",
    durationMs: 300,
    resident: false,
    message: "Vision unload completed.",
  });

  const reloaded = createLifecycleAudit(async () => root);
  assert.deepEqual((await reloaded.list()).map((event) => [event.action, event.resident]), [["unload", false], ["load", true]]);
  assert.equal(path.basename(await reloaded.path()), "lifecycle-audit.log");
});
