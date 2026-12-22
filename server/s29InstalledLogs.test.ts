import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, mock } from "node:test";

import { createLifecycleAudit, lifecycleAuditPath } from "./lifecycleAudit.ts";
import { sanitizeAuditMessage } from "./auditMessage.ts";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-s29-installed-logs-"));
const originalHome = process.env.HOME;
process.env.HOME = root;
// Import after HOME is isolated: these are the production singleton writer and
// reader used by Supervisor and /logs, with their actual default path wiring.
const stateIntegrity = await import("./stateIntegrity.ts");
const { systemLogs: logs } = await import("./systemLogs.ts");
const recoveryFile = stateIntegrity.recoveryLogPath();
const appendRecoveryLog = stateIntegrity.appendRecoveryLog;
assert.equal(recoveryFile, path.join(root, ".zeroos", "recovery.log"));
await fs.mkdir(path.dirname(recoveryFile), { recursive: true });
after(async () => {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  await fs.rm(root, { recursive: true, force: true });
});

function replace(relative: string, exports: Record<string, unknown>) {
  mock.module(new URL(relative, import.meta.url).href, {
    exports,
  } as unknown as Parameters<typeof mock.module>[1]);
}

await fs.mkdir(path.join(root, "Private Health Vault"));
replace("./projectArchiveTransition.ts", { recoverProjectArchive: async () => undefined });
replace("./codingWorkspaceRecovery.ts", { primeWorkspaceRecoveryDurability: async () => undefined });
replace("./codingCallerSettlement.ts", { primeCallerSettlementDurability: async () => undefined });
replace("./codingDjobRecovery.ts", { primeCheckRecoveryDurability: async () => undefined });
replace("./lifecycleIntegrity.ts", { observeReferencedHash: async () => { throw new Error("Unexpected file inspection"); }, validateLifecycleIntegrity: async () => ({ degraded: false, message: "validated" }) });
replace("./ordinaryOperations.ts", { ordinaryOperations: {
  close: () => undefined, drain: async () => undefined, open: () => undefined,
  openBackground: () => undefined, hasWork: () => false,
} });
replace("./semanticRecall.ts", {
  shutdownSemanticRuntime: async () => undefined,
  closeSemanticAdmission: () => undefined,
  openSemanticAdmission: () => undefined,
});
replace("./biovault.ts", { bioVault: { flush: async () => undefined } });
replace("./assets.ts", { assets: { flush: async () => undefined } });
replace("./appleHealth.ts", { appleHealth: { flush: async () => undefined } });
replace("./config.ts", { configFilePath: () => path.join(root, 'config.json'), readConfig: async () => ({ dataRoot: path.join(root, "Private Health Vault") }) });
replace("./dataRoot.ts", { status: async () => ({ ok: true, data: { status: "available", path: path.join(root, "Private Health Vault") } }) });
replace("./conversations.ts", { adoptCodingWorkspace: async () => undefined, flushConversationWrites: async () => undefined });
replace("./memory.ts", { ensureMemoryService: async () => ({ count: 0 }), flushMemoryWrites: async () => undefined });
replace("./continuity.ts", {
  ensureContinuityService: async () => ({}), recordModelSeen: async () => undefined,
  flushContinuityWrites: async () => undefined,
});
replace("./modelProvider.ts", { localMlxProvider: {
  status: () => ({ state: "ready", loaded: true, model: "synthetic", runtime: "synthetic", reasoningAvailable: true }),
  stop: async () => ({ state: "stopped", loaded: false }),
  start: async () => ({ state: "ready" }),
  load: async () => ({ state: "ready", loaded: true, model: "synthetic", runtime: "synthetic" }),
} });
replace("./ramPolice.ts", {
  stopMonitor: () => undefined,
  ensureMonitor: async () => ({ totalGb: 16, pressureLevel: "normal", swap: { usedGb: 0 } }),
});
replace("./knowledge.ts", { ensureKnowledgeService: async () => ({ sourceCount: 0 }), flushKnowledgeWrites: async () => undefined });
replace("./permissions.ts", { ensurePermissionStore: async () => undefined, flushPermissionWrites: async () => undefined });
replace("./deploymentGate.ts", { ensureDeploymentStore: async () => undefined, flushDeploymentWrites: async () => undefined });
replace("./chatRequests.ts", { beginConfirmedChatShutdown: () => { throw new Error("Unexpected chat shutdown"); } });
replace("./projects.ts", { nextProjectRevision: () => { throw new Error("Unexpected project revision"); }, PROJECT_RECOVERY_MS: 30 * 24 * 60 * 60 * 1000, projects: { flush: async () => undefined } });
// A logging fixture never runs scheduled data deletion.
replace("./purgeMaintenance.ts", { purgeMaintenanceFault: () => null, startPurgeMaintenance: () => undefined, closePurgeMaintenance: async () => undefined });
replace("./lifecycleAudit.ts", { lifecycleAuditPath, lifecycleAudit: { flush: async () => undefined } });
replace("./storageTelemetry.ts", { storageTelemetry: {
  close: () => undefined, stop: async () => undefined, start: async () => undefined,
} });
replace("./codingAgent.ts", { readCodingWorkspaceStore: async () => ({ schemaVersion: 1 }), prepareForShutdown: async () => undefined, flushCodingWrites: async () => undefined });

const supervisor = await import("./supervisor.ts");

for (const [label, message, expected] of [
  ["configured data root with spaces", "Critical storage passed · Configured data root is available and writable · /Users/test-owner/My Health Data", "Critical storage passed · Configured data root is available and writable · [local path]"],
  ["configured data root with an audit separator in its path", "Critical storage passed · Configured data root is available and writable · /Users/test-owner/My · Health Data", "Critical storage passed · Configured data root is available and writable · [local path]"],
  ["generic Users path with spaces", "Vision failed at /Users/test-owner/My Models/model.bin because bad", "Vision failed at [local path] because bad"],
  ["Volumes path with spaces", "Cannot open /Volumes/My Disk/private.db because the volume is unavailable", "Cannot open [local path] because the volume is unavailable"],
  ["Path label with spaces", "Path: /Users/test-owner/foo bar/baz.txt", "Path: [local path]"],
  ["file URL with spaces", "file:///Users/test-owner/My File.txt", "[local path]"],
  ["ambiguous tail after a path", "Vision failed at /Users/test-owner/model.bin because secret/folder", "Vision failed at [local path]"],
  ["quoted Users path", 'Vision failed at "/Users/test-owner/My Models/model.bin" because bad', 'Vision failed at "[local path]" because bad'],
  ["key-value Users path", "Failed path=/Users/test-owner/My File.txt because bad", "Failed path=[local path] because bad"],
  ["audit separator inside a path", "Vision failed at /Users/test-owner/My · Secret/model.bin because bad", "Vision failed at [local path] because bad"],
] as const) {
  test(`${label} is fully redacted without leaving a basename or tail`, () => {
    const sanitized = sanitizeAuditMessage(message);
    assert.equal(sanitized, expected);
    assert.doesNotMatch(sanitized, /Models\/model\.bin|Disk\/private\.db|bar\/baz\.txt|File\.txt|Health Data|secret\/folder|Secret\/model\.bin/);
  });
}

test("messages without local paths retain their exact lifecycle and operation wording", () => {
  for (const message of [
    "Supervisor startup completed · zeroOS READY",
    "Supervisor shutdown completed · zeroOS OFF · clean shutdown recorded",
    "Backup operation succeeded; artifact confirmation and verification passed.",
    "Recovery failed · the volume is unavailable",
  ]) assert.equal(sanitizeAuditMessage(message), message);
});

test("normal Supervisor READY and OFF terminal outcomes persist and are the newest bounded Logs records", async () => {
  const old = Array.from({ length: 520 }, (_, index) =>
    `2026-09-21T12:00:${String(index % 60).padStart(2, "0")}.000Z Recovery historical ${index}\n`).join("");
  await fs.writeFile(recoveryFile, old);

  supervisor.start();
  await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, "ready", supervisor.status().message);
  let entries = await logs.list();
  assert.match(entries[0]?.message ?? "", /startup.*READY/i);
  assert.equal(entries.length, 200);

  supervisor.stop();
  await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, "off", supervisor.status().message);
  assert.ok(supervisor.status().shutdownCompletedAt);
  entries = await logs.list();
  assert.match(entries[0]?.message ?? "", /shutdown.*OFF/i);
  assert.match(entries[1]?.message ?? "", /startup.*READY/i);
  assert.equal(entries.length, 200);
  assert.equal((await logs.list(999)).length, 500);

  const { handleStatus } = await import("./routes/lifecycle.ts");
  let routeStatus = 0;
  let routeBody: unknown;
  assert.equal(await handleStatus({
    req: { method: "GET" }, res: {}, url: new URL("http://127.0.0.1:8787/logs"),
    sendJson: (_res: unknown, status: number, body: unknown) => { routeStatus = status; routeBody = body; },
  } as never), true);
  assert.equal(routeStatus, 200);
  const refreshed = (routeBody as { data: Array<{ message: string }> }).data;
  assert.match(refreshed[0]?.message ?? "", /shutdown.*OFF/i);
  assert.match(refreshed[1]?.message ?? "", /startup.*READY/i);
});

test("owner-visible recovery and model audit redact synthetic absolute paths but preserve event meaning and outcome", async () => {
  await appendRecoveryLog("Writer check · Configured data root is available · /Users/synthetic/Private Health Vault");
  const written = (await fs.readFile(recoveryFile, "utf8")).split("\n").find(line => line.includes("Writer check"));
  assert.match(written ?? "", /Writer check.*\[local path\]/);
  assert.doesNotMatch(written ?? "", /\/Users\/|Private Health Vault/);
  await fs.appendFile(recoveryFile,
    "2026-09-24T12:01:00.000Z Critical storage passed · Configured data root is available and writable · /Users/synthetic/Private Health Vault\n" +
    "2026-09-24T12:01:01.000Z Recovery failed · Cannot open /Volumes/Synthetic/private.db because the volume is unavailable\n");
  const entries = await logs.list(2);
  assert.equal(entries[0]?.level, "ERROR");
  assert.match(entries[0]?.message ?? "", /Recovery failed.*volume is unavailable/);
  assert.doesNotMatch(entries[0]?.message ?? "", /\/Volumes\//);
  assert.match(entries[1]?.message ?? "", /Critical storage passed.*available and writable/);
  assert.doesNotMatch(entries[1]?.message ?? "", /\/Users\//);
  assert.doesNotMatch(entries[1]?.message ?? "", /Private Health Vault/);

  await fs.appendFile(recoveryFile,
    "2026-09-24T12:01:02.000Z Recovery failed · /Volumes/Synthetic/private.db because the volume is unavailable\n");
  const [failure] = await logs.list(1);
  assert.match(failure?.message ?? "", /Recovery failed.*because the volume is unavailable/);
  assert.doesNotMatch(failure?.message ?? "", /\/Volumes\//);

  const audit = createLifecycleAudit(async () => root);
  await audit.append({ at: "2026-09-24T12:02:00.000Z", capability: "vision", action: "load",
    outcome: "failed", durationMs: 3, resident: false,
    message: "Vision load failed at /Users/synthetic/My Models/private-model.bin because unavailable", });
  const [model] = await audit.list();
  assert.equal(model?.outcome, "failed");
  assert.match(model?.message ?? "", /Vision load failed/);
  assert.match(model?.message ?? "", /because unavailable/);
  assert.doesNotMatch(model?.message ?? "", /\/Users\/|Models\/private-model\.bin/);
});

test("audit storage failure cannot change Supervisor terminal result", async () => {
  await fs.rm(recoveryFile);
  await fs.mkdir(recoveryFile);
  supervisor.start();
  await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, "ready", supervisor.status().message);
  supervisor.stop();
  await supervisor.waitForCurrentTransition();
  assert.equal(supervisor.status().lifecycle, "off", supervisor.status().message);
});
