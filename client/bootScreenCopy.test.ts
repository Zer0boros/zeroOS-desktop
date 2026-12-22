import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const source = fs.readFileSync(
  fileURLToPath(new URL("../src/components/zeroos/BootScreen.tsx", import.meta.url)),
  "utf8",
);

test("startup screen omits redundant copy and retains status, progress, and recovery", () => {
  assert.doesNotMatch(source, /Waking up your private AI\./);
  assert.doesNotMatch(
    source,
    /The Supervisor owns startup\. This screen only reports its state\./,
  );

  assert.match(source, /<h1[^>]*>\s*Starting zeroOS…\s*<\/h1>/);
  assert.match(source, /Startup checklist/);
  assert.match(source, /<Progress value=\{pct\}/);
  assert.match(source, /BOOT_STAGES_LIST\.map/);
  assert.doesNotMatch(source, /if \(index <= completedIndex\) return "ready"/);
  assert.doesNotMatch(source, /finishedCount = stages\.filter/);
  assert.match(source, /\{detail\}/);
  assert.match(source, /Startup failed/);
  assert.match(source, /Retry startup/);
  assert.match(source, /inspect the failed stage before retrying/);
});
