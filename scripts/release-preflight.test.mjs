import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";

// Fail before subprocess imports/cleanup if routine-safe isolation is absent.
assert.match(os.homedir(), /^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/);
assert.ok(process.env.XDG_CONFIG_HOME?.startsWith(path.dirname(os.homedir()) + "/"));
assert.equal(fs.realpathSync(process.env.TMPDIR), path.join(path.dirname(os.homedir()), "tmp"));
test("release preflight synthetic Python trust-boundary regressions", async () => {
  const result = await promisify(execFile)("/usr/bin/python3", ["-B", "scripts/release-preflight.test.py", "-v"], {
    cwd: path.resolve(import.meta.dirname, ".."), env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, timeout: 60000,
  });
  assert.match(result.stderr, /Ran \d+ tests/);
  assert.match(result.stderr, /\nOK\n/);
});
