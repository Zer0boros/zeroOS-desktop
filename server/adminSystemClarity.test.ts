import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = process.cwd();

test("Admin/System surfaces expose truthful status boundaries", async () => {
  const [admin, users, docs, systemViews] = await Promise.all([
    fs.readFile(path.join(root, "src/components/zeroos/admin.tsx"), "utf8"),
    fs.readFile(path.join(root, "src/components/zeroos/users.tsx"), "utf8"),
    fs.readFile(path.join(root, "docs/system-admin-clarity-v0.1.md"), "utf8"),
    Promise.all([
      ["Overview", "Overview.tsx"],
      ["Diagnostics", "Diagnostics.tsx"],
      ["Storage", "Storage.tsx"],
      ["Backup & Recovery", "BackupRecovery.tsx"],
      ["Power", "Power.tsx"],
      ["Security", "Security.tsx"],
      ["Recovery", "Recovery.tsx"],
      ["RAM Police", "RamPolice.tsx"],
      ["Network", "Network.tsx"],
      ["Logs", "Logs.tsx"],
      ["Permissions", "Permissions.tsx"],
    ].map(async ([surface, file]) => ({
      surface,
      source: await fs.readFile(path.join(root, "src/components/zeroos/system", file), "utf8"),
    }))),
  ]);
  const surfaces = systemViews.map(({ surface }) => surface);
  assert.deepEqual(surfaces, [
    "Overview", "Diagnostics", "Storage", "Backup & Recovery", "Power",
    "Security", "Recovery", "RAM Police", "Network", "Logs", "Permissions",
  ]);
  const systemSource = systemViews.map(({ source }) => source).join("\n");
  assert.match(systemSource, /getVolumeInventory/);
  assert.match(systemSource, /External volumes/);
  assert.match(systemSource, /View memory details/);
  assert.match(systemSource, /Available/);
  assert.doesNotMatch(systemSource, /c\.ok \? "Ready"/);
  assert.match(systemSource, /Restart zeroOS/);
  assert.match(systemSource, /restartSupervisor/);
  assert.match(systemSource, /No remote-code or unsafe-pickle loader/);
  assert.doesNotMatch(systemSource, /Not implemented/, "rb1b: the two Not implemented rows are hidden");
  assert.match(admin, /system\/(Overview|Diagnostics|Storage|BackupRecovery|Power)/);
  assert.match(users, /Mac admin session/); // rb3-r6 B5: roles are User, Super and Mac admin
  assert.doesNotMatch(users, /owner/i);
  assert.doesNotMatch(users, /No Supervisor user service is configured/);
  assert.match(docs, /Safe \/ Debug/);
});
