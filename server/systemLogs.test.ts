import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createSystemLogs } from "./systemLogs.ts";

test("system logs read persisted recovery events without browser fixtures", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-system-logs-"));
  await fs.writeFile(
    path.join(root, "recovery.log"),
    [
      "2026-09-08T08:00:00.000Z Recovery checks started",
      "2026-09-08T08:00:01.000Z Recovery failed · invalid marker",
      "2026-09-08T08:00:02.000Z Recovery completed successfully",
    ].join("\n"),
  );

  const entries = await createSystemLogs(async () => root).list();
  assert.equal(entries.length, 3);
  assert.equal(entries[0]?.source, "SUPERVISOR");
  assert.equal(entries[1]?.level, "ERROR");
  assert.equal(entries[2]?.level, "INFO");
});
