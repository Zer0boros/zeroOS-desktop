// Helper2 b06 review L4 (A directive: no MLX on visible surfaces): pin the server stage-label lists
// (supervisor.ts BOOT_STAGES / STOP_STAGES, bootstrap.ts BOOT_STAGES) exactly, as client/b06NoMlxCopy.test.tsx
// pins the client lists. These labels are wire values (stageMap keys); renaming or dropping one must fail here.
// Test only: the server files are not modified. No network.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { BOOT_STAGES as SUPERVISOR_BOOT, STOP_STAGES as SUPERVISOR_STOP } from "./supervisor.js";
import { BOOT_STAGES as BOOTSTRAP_BOOT } from "./bootstrap.js";

const clientList = (name: string) => {
  const source = fs.readFileSync(new URL("../src/lib/zeroos/store/index.ts", import.meta.url), "utf8");
  const body = source.match(new RegExp(`export const ${name} = \\[([^\\]]*)\\]`))?.[1];
  assert.ok(body, name);
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
};

test("L4: supervisor boot and stop stage labels are unchanged", () => {
  assert.deepEqual([...SUPERVISOR_BOOT], ["Supervisor", "System", "Critical storage", "State integrity", "Security", "Core services", "RAM Police", "AI runtime", "Main Assistant", "Reasoning"]);
  assert.deepEqual([...SUPERVISOR_STOP], ["GATE · Stop new work", "DRAIN · Park active tasks", "DRAIN · Save state", "RELEASE · Flush writes", "RELEASE · Close services", "RELEASE · Unload models", "SEAL · Mark clean shutdown"]);
});

test("L4: bootstrap boot stage labels are unchanged", () => {
  assert.deepEqual([...BOOTSTRAP_BOOT], ["Supervisor", "System", "Critical storage", "Database", "Security", "Core services", "AI runtime", "Main Assistant", "Reasoning"]);
});

test("L4: server stage labels stay neutral and match the client checklist keys", () => {
  for (const label of [...SUPERVISOR_BOOT, ...SUPERVISOR_STOP, ...BOOTSTRAP_BOOT]) assert.doesNotMatch(label, /MLX/i, label);
  assert.deepEqual(clientList("BOOT_STAGES_LIST"), SUPERVISOR_BOOT.filter((label) => label !== "Security"));
  assert.deepEqual(clientList("STOP_STAGES_LIST"), [...SUPERVISOR_STOP]);
});
