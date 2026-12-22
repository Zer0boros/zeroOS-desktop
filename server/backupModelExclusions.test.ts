import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { captureDataRoot } from "./backupCapture.js";

const run = promisify(execFile);
const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));

test("backup preserves nested models and ordinary binary files while disclosing actual exclusions", async (t) => {
  const disposable = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-backup-policy-")));
  t.after(() => fs.rm(disposable, { recursive: true, force: true }));
  const data = path.join(disposable, "data");
  const staging = path.join(disposable, "staging");
  const backup = path.join(disposable, "backup");
  const restored = path.join(disposable, "restored");
  const preserved = {
    "assets/sample.bin": "binary asset",
    "projects/models/retained.model": "project input",
    "library/archive.safetensors": "library input",
    "knowledge/catalog.gguf": "knowledge input",
    "assets/node_modules": "ordinary file with a dependency-like name",
  };
  for (const directory of ["assets", "biovault", "coding", "continuity", "conversations", "deployment", "knowledge", "library", "memory", "permissions", "projects"]) {
    await fs.mkdir(path.join(data, directory), { recursive: true });
  }
  for (const [relative, content] of Object.entries({
    ...preserved,
    ".zeroos-root": "synthetic root",
    ".zeroos-root.json": '{"product":"zeroOS","layoutVersion":1,"createdAt":"2026-11-24T00:00:00Z"}',
    "conversations/admin.json": "{}",
    "memory/memories.json": "{}",
    "models/uncopied-weights.safetensors": "model weight",
    "projects/node_modules/uncopied-module": "dependency cache",
    "runtime/uncopied-state": "machine-local state",
    "assets/.DS_Store": "Finder metadata",
    "projects/.DS_Store": "Finder metadata",
  })) {
    const file = path.join(data, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }

  const capture = await captureDataRoot(data, { temporaryRoot: staging });
  for (const [relative, content] of Object.entries(preserved)) {
    assert.equal(await fs.readFile(path.join(capture.dataRoot, relative), "utf8"), content);
  }
  const env = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: disposable, TMPDIR: disposable, PYTHONDONTWRITEBYTECODE: "1",
    ZEROOS_DATA_ROOT: capture.dataRoot, ZEROOS_BACKUP_ORIGINAL_ROOT: data,
    ZEROOS_BACKUP_STAGING_ROOT: capture.stagingRoot, ZEROOS_BACKUP_CAPTURED_AT: capture.capturedAt,
  };
  await run("/bin/bash", [path.join(scripts, "backup-zeroos-data.sh"), "--output", backup], { env });
  const info = await fs.readFile(path.join(backup, "BACKUP-INFO.txt"), "utf8");
  const receipt = info.split("\n").find(line => line.startsWith("excludedPaths="));
  assert.equal(receipt, "excludedPaths=desktop-metadata:2;models:1;node_modules:1;runtime:1");
  assert.doesNotMatch(receipt, /uncopied|sample|archive|catalog|retained/);
  for (const relative of ["models", "projects/node_modules", "runtime", "assets/.DS_Store", "projects/.DS_Store"]) {
    await assert.rejects(fs.lstat(path.join(backup, "ZeroOS", relative)), { code: "ENOENT" });
  }
  await run("/usr/bin/python3", ["-B", path.join(scripts, "backup_inventory.py"), "restore", backup, restored], { env });
  for (const [relative, content] of Object.entries(preserved)) {
    assert.equal(await fs.readFile(path.join(restored, "ZeroOS", relative), "utf8"), content);
  }
  const comparison = await run("/usr/bin/python3", ["-B", "-c", `
import json, sys
sys.path.insert(0, sys.argv[1])
from checkpoint_binding import payload
source, captured = (payload(value, omit_runtime=True) for value in sys.argv[2:])
assert source == captured
print(json.dumps([row[0] for row in source]))
`, scripts, data, path.join(backup, "ZeroOS")], { env });
  const checkpointFiles: string[] = JSON.parse(comparison.stdout);
  assert.ok(Object.keys(preserved).every(relative => checkpointFiles.includes(relative)));
  await fs.mkdir(path.join(backup, "ZeroOS/models"));
  await assert.rejects(run("/usr/bin/python3", ["-B", path.join(scripts, "backup_inventory.py"), "verify", backup], { env }), /forbidden dependency\/model directory/);
});
