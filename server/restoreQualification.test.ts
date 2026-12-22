import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";

import { qualifyRestoredRoot, writeQualificationReceipt, type RestoreQualification } from "./restoreQualification.js";

const execute = promisify(execFile);
const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const requiredDirectories = ["assets", "biovault", "coding", "continuity", "conversations", "deployment", "knowledge", "library", "memory", "permissions", "projects"];
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function fixture(t: TestContext) {
  const top = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-r07-2-"));
  const temporaryPath = path.join(top, "zeroos-restore.TEST");
  const root = path.join(temporaryPath, "ZeroOS");
  await Promise.all(requiredDirectories.map((name) => fs.mkdir(path.join(root, name), { recursive: true })));
  await fs.writeFile(path.join(root, ".zeroos-root"), "");
  await writeJson(path.join(root, ".zeroos-root.json"), { product: "zeroOS", layoutVersion: 1, createdAt: "2026-09-13T00:00:00Z" });
  await writeJson(path.join(root, "conversations", "admin.json"), workspace("admin"));
  await writeJson(path.join(root, "memory", "memories.json"), { schemaVersion: 1, memories: [], savedAt: 1 });
  t.after(() => fs.rm(top, { recursive: true, force: true }));
  return { top, temporaryPath, root };
}

function workspace(access: "user" | "advanced" | "admin", conversations: unknown[] = []) {
  return { schemaVersion: 1, revision: 0, access, currentId: conversations.length ? (conversations[0] as { id: string }).id : "", conversations, savedAt: 1 };
}

function conversation(input: { projectId?: string; assetId?: string } = {}) {
  return {
    id: "c_one", title: "Fixture", createdAt: 1, updatedAt: 2,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    messages: [{ id: "m_one", role: "assistant", content: "fixture", createdAt: 2, ...(input.assetId ? { assetId: input.assetId } : {}) }],
  };
}

async function qualify(paths: { temporaryPath: string; root: string }): Promise<RestoreQualification> {
  return qualifyRestoredRoot({
    ...paths,
    backupName: "zeroOS-data-backup-20260913-000000",
    recoveryPoint: {
      backupSchemaVersion: "2", createdAt: "2026-09-13T00:00:00Z", includedRuntime: false,
      runtimeExcludedByDefault: true, modelsExcluded: true, lifecycleMarkerExcluded: true,
    },
    now: () => new Date("2026-09-13T00:01:00Z"),
  });
}

function service(result: RestoreQualification, name: string) {
  const item = result.services.find((candidate) => candidate.service === name);
  assert.ok(item, `missing ${name} result`);
  return item;
}

async function writeKnowledge(root: string, kind: "managed" | "external", missingExtracted = false): Promise<void> {
  const id = kind === "managed" ? "managed_one" : "project_one";
  const recordedRoot = path.join(path.dirname(root), "recorded-root");
  const sourceDir = path.join(root, "knowledge", "sources", id);
  await fs.mkdir(sourceDir, { recursive: true });
  const original = "portable original\n";
  if (kind === "managed") await fs.writeFile(path.join(sourceDir, "original.txt"), original);
  if (!missingExtracted) await fs.writeFile(path.join(sourceDir, "extracted.txt"), "portable extracted text\n");
  const projectRoot = path.join(path.dirname(root), "missing-approved-project");
  const source = {
    id, name: "Portable source", extension: ".txt", mediaType: "text/plain", sha256: digest(original),
    originalPath: kind === "managed" ? path.join(recordedRoot, "knowledge", "sources", id, "original.txt") : path.join(projectRoot, "README.md"),
    extractedPath: path.join(recordedRoot, "knowledge", "sources", id, "extracted.txt"),
    sizeBytes: Buffer.byteLength(original), importedAt: 1, indexedAt: 2, modifiedAt: 1,
    textChars: 23, chunks: 1, state: "active",
    ...(kind === "external" ? { sourceType: "project", projectRoot, relativePath: "README.md", workspaceId: "zeroos-project" } : { sourceType: "imported" }),
  };
  await writeJson(path.join(root, "knowledge", "index.json"), {
    schemaVersion: 1, referenceRoot: recordedRoot, sources: [source],
    chunks: [{ id: `${id}_c0001`, sourceId: id, ordinal: 1, sourceSha256: source.sha256, text: "portable extracted text" }], savedAt: 3,
  });
}

async function writeRemainingCanonicalStores(root: string): Promise<void> {
  await writeJson(path.join(root, "permissions", "store.json"), { schemaVersion: 1, principal: "local-owner", grants: [], savedAt: 1 });
  await writeJson(path.join(root, "deployment", "store.json"), { schemaVersion: 1, artifacts: [], savedAt: 1 });
  await writeJson(path.join(root, "coding", "store.json"), { schemaVersion: 1, projects: [], tasks: [], savedAt: 1 });
  await writeJson(path.join(root, "continuity", "manifest.json"), {
    schemaVersion: 1, updatedAt: 1,
    components: {
      conversationArchive: "../conversations/", memoryStore: "../memory/memories.json", knowledgeIndex: "../knowledge/index.json",
      codingTasks: "../coding/store.json", permissions: "../permissions/store.json", deployment: "../deployment/store.json",
      chronicle: "chronicle.json", modelLedger: "model-ledger.json", evolution: "evolution.json", provenance: "embedded in durable memory records",
    },
  });
  for (const name of ["chronicle.json", "model-ledger.json", "evolution.json"]) {
    await writeJson(path.join(root, "continuity", name), { schemaVersion: 1, entries: [], savedAt: 1 });
  }
}

test("fresh shell report preserves a foreign file and returns the inode it actually issued", async t => {
  const paths = await fixture(t);
  const result = await qualify(paths);
  const file = path.join(paths.temporaryPath, "RESTORE-QUALIFICATION.json");
  await fs.writeFile(file, "foreign sentinel");
  await assert.rejects(writeQualificationReceipt(file, result, true), { code: "EEXIST" });
  assert.equal(await fs.readFile(file, "utf8"), "foreign sentinel");
  await fs.unlink(file);
  const id = await writeQualificationReceipt(file, result, true);
  const issued = await fs.stat(file, { bigint: true });
  assert.equal(id, `${issued.dev}:${issued.ino}`);
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), result);
});

test("valid portable temporary root passes every required service", async (t) => {
  const paths = await fixture(t);
  await writeKnowledge(paths.root, "managed");
  await writeRemainingCanonicalStores(paths.root);
  const result = await qualify(paths);
  assert.equal(result.overall, "PASS");
  assert.equal(result.services.every((item) => item.status === "PASS"), true);
  assert.equal(service(result, "Knowledge").status, "PASS");
});

test("archived Project state and member conversation survive restore qualification without rewriting", async (t) => {
  const paths = await fixture(t);
  await writeRemainingCanonicalStores(paths.root);
  const projectFile = path.join(paths.root, "projects", "index.json");
  const conversationFile = path.join(paths.root, "conversations", "user.json");
  const storedProject = { schemaVersion: 2, projects: [{ id: "p_archive", name: "Archive", note: "retained",
    updatedAt: 20, archivedAt: 20, state: "archived", chats: 1, files: 0, memory: 0, agents: 0, tasks: 0 }], savedAt: 20 };
  await writeJson(projectFile, storedProject);
  await writeJson(conversationFile, workspace("user", [conversation({ projectId: "p_archive" })]));
  const before = await Promise.all([fs.readFile(projectFile), fs.readFile(conversationFile)]);
  const result = await qualify(paths);
  assert.equal(service(result, "Projects").status, "PASS");
  assert.equal(service(result, "Cross-service relationships").status, "PASS");
  assert.deepEqual(await Promise.all([fs.readFile(projectFile), fs.readFile(conversationFile)]), before);
  assert.equal(JSON.parse((await fs.readFile(projectFile)).toString()).projects[0].state, "archived");
});

test("Recently Deleted Project and chat deadlines survive temporary Restore qualification byte-for-byte", async (t) => {
  const paths = await fixture(t);
  await writeRemainingCanonicalStores(paths.root);
  const projectFile = path.join(paths.root, "projects", "index.json");
  const conversationFile = path.join(paths.root, "conversations", "user.json");
  const deletedAt = 1_790_000_000_000;
  const purgeAfter = deletedAt + 30 * 24 * 60 * 60 * 1000;
  await writeJson(projectFile, { schemaVersion: 3, projects: [{ id: "p_deleted", name: "Deleted", note: "retained",
    updatedAt: 20, state: "deleted", deletedAt, purgeAfter, beforeDeleteState: "active",
    deletionReceipt: { members: [{ access: "user", id: "c_one", disposition: "pending" }] },
    chats: 1, files: 0, memory: 0, agents: 0, tasks: 0 }], savedAt: 20 });
  await writeJson(conversationFile, { ...workspace("user", [{ ...conversation({ projectId: "p_deleted" }),
    state: "deleted", deletedAt, purgeAfter, beforeDeleteState: "active" }]), schemaVersion: 3 });
  const before = await Promise.all([fs.readFile(projectFile), fs.readFile(conversationFile)]);
  const result = await qualify(paths);
  assert.equal(service(result, "Projects").status, "PASS");
  assert.equal(service(result, "Conversations").status, "PASS");
  assert.equal(service(result, "Cross-service relationships").status, "PASS");
  assert.deepEqual(await Promise.all([fs.readFile(projectFile), fs.readFile(conversationFile)]), before);
});

test("syntactically valid wrong-shaped canonical JSON is rejected", async (t) => {
  const paths = await fixture(t);
  await writeJson(path.join(paths.root, "conversations", "user.json"), { schemaVersion: 1, access: "user", conversations: {}, revision: 0 });
  const result = await qualify(paths);
  assert.equal(result.overall, "FAIL");
  assert.match(service(result, "Conversations").message, /conversations array/);
});

test("unsupported canonical schema is rejected", async (t) => {
  const paths = await fixture(t);
  await writeJson(path.join(paths.root, "memory", "memories.json"), { schemaVersion: 2, memories: [], savedAt: 1 });
  const result = await qualify(paths);
  assert.equal(result.overall, "FAIL");
  assert.match(service(result, "Memory").message, /unsupported/i);
});

test("duplicate canonical record identities are rejected by the owning parser", async (t) => {
  const paths = await fixture(t);
  const project = { id: "p_one", name: "One", note: "", updatedAt: 1, chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 };
  await writeJson(path.join(paths.root, "projects", "index.json"), { schemaVersion: 1, projects: [project, project], savedAt: 1 });
  const result = await qualify(paths);
  assert.equal(service(result, "Projects").status, "FAIL");
  assert.match(service(result, "Projects").message, /unique/);
});

test("broken active asset and managed Knowledge references are rejected", async (t) => {
  const assetPaths = await fixture(t);
  await writeJson(path.join(assetPaths.root, "assets", "index.json"), {
    schemaVersion: 1,
    assets: [{ id: "asset_img_one", createdAt: "2026-09-13T00:00:00Z", prompt: "fixture", filename: "generated/missing.png", sha256: "a".repeat(64), width: null, height: null, source: "image-generation" }],
    pendingDeletes: [],
  });
  assert.equal(service(await qualify(assetPaths), "Assets").status, "FAIL");

  const knowledgePaths = await fixture(t);
  await writeKnowledge(knowledgePaths.root, "managed", true);
  assert.equal(service(await qualify(knowledgePaths), "Knowledge").status, "FAIL");
});

test("missing required canonical file fails qualification", async (t) => {
  const paths = await fixture(t);
  await fs.unlink(path.join(paths.root, "memory", "memories.json"));
  const result = await qualify(paths);
  assert.equal(service(result, "Memory").status, "FAIL");
  assert.match(service(result, "Memory").message, /Required canonical file is missing/);
});

test("missing approved external Knowledge source is degraded without fabrication", async (t) => {
  const paths = await fixture(t);
  await writeKnowledge(paths.root, "external");
  const index = path.join(paths.root, "knowledge", "index.json");
  const before = await fs.readFile(index);
  const result = await qualify(paths);
  assert.equal(result.overall, "DEGRADED");
  assert.equal(service(result, "Knowledge").status, "DEGRADED");
  assert.deepEqual(await fs.readFile(index), before);
  assert.equal(await fs.stat(path.join(paths.top, "missing-approved-project")).then(() => true, () => false), false);
});

test("inconsistent Conversation, Project, and asset relationships are rejected", async (t) => {
  const paths = await fixture(t);
  await writeJson(path.join(paths.root, "conversations", "user.json"), workspace("user", [conversation({ projectId: "p_missing", assetId: "asset_img_missing" })]));
  const result = await qualify(paths);
  assert.equal(service(result, "Cross-service relationships").status, "FAIL");
  assert.match(service(result, "Cross-service relationships").message, /missing Project/);
});

test("older BioVault without measurements uses the owning read compatibility without mutation", async (t) => {
  const paths = await fixture(t);
  const file = path.join(paths.root, "biovault", "vault.json");
  const legacy = `${JSON.stringify({ schemaVersion: 1, body: { heightCm: null, weightKg: null }, updatedAt: null, documents: [] })}\n`;
  await fs.writeFile(file, legacy);
  const result = await qualify(paths);
  assert.equal(result.overall, "PASS");
  assert.equal(service(result, "BioVault").status, "PASS");
  assert.equal(await fs.readFile(file, "utf8"), legacy);
});

test("Apple Health canonical generation and archive must agree", async (t) => {
  const paths = await fixture(t);
  const bytes = "<HealthData/>\n";
  const info = {
    id: "20260913000000-abcd1234", fileName: "export.xml", importedAt: "2026-09-13T00:00:00Z", sha256: digest(bytes),
    recordCount: 1, skipped: 0, dateStart: "2026-09-13", dateEnd: "2026-09-13", counts: { step_count: 1 }, sources: ["iPhone"], ecgFiles: [],
  };
  const series = path.join(paths.root, "biovault", "series");
  const archive = path.join(paths.root, "biovault", "imports", info.id);
  await writeJson(path.join(series, "meta.json"), info);
  await writeJson(path.join(series, "daily.json"), [{ date: "2026-09-13", steps: 4, sources: ["iPhone"] }]);
  await writeJson(path.join(series, "workouts.json"), []);
  await writeJson(path.join(archive, "meta.json"), info);
  await fs.writeFile(path.join(archive, info.fileName), bytes);
  assert.equal(service(await qualify(paths), "Apple Health").status, "PASS");
  await writeJson(path.join(archive, "meta.json"), { ...info, recordCount: 2 });
  assert.equal(service(await qualify(paths), "Apple Health").status, "FAIL");
});

test("invalid rebuildable Recall state degrades without replacing canonical conversations", async (t) => {
  const paths = await fixture(t);
  const canonical = path.join(paths.root, "conversations", "admin.json");
  const before = await fs.readFile(canonical);
  await writeJson(path.join(paths.root, "conversations", "semantic-index-admin.json"), { schemaVersion: 99, entries: [] });
  const result = await qualify(paths);
  assert.equal(result.overall, "DEGRADED");
  assert.equal(service(result, "Derived Recall").status, "DEGRADED");
  assert.deepEqual(await fs.readFile(canonical), before);
});

test("foreign clean marker fails and inert host-local configuration never supplies authority", async (t) => {
  const paths = await fixture(t);
  const local = path.join(paths.temporaryPath, ".zeroos");
  await writeJson(path.join(local, "config.json"), { dataRoot: "/foreign/root", session: "foreign" });
  const withoutMarker = await qualify(paths);
  assert.equal(withoutMarker.overall, "PASS");
  assert.match(service(withoutMarker, "Machine-local state").message, /not used/);
  await writeJson(path.join(local, "last-session.json"), { state: "clean" });
  const withMarker = await qualify(paths);
  assert.equal(service(withMarker, "Machine-local state").status, "FAIL");
});

test("R07.1 accepts a byte-valid invalid package while integrated restore rejects it without mutation", async (t) => {
  const paths = await fixture(t);
  const source = path.join(paths.top, "source");
  await fs.rename(paths.root, source);
  await writeJson(path.join(source, "conversations", "user.json"), { schemaVersion: 1, access: "user", revision: 0, conversations: {}, currentId: "", savedAt: 1 });
  const sourceFile = path.join(source, "conversations", "user.json");
  const before = digest(await fs.readFile(sourceFile));
  const backup = path.join(paths.top, "byte-valid-backup");
  const staging = path.join(paths.top, "zeroos-backup-capture-test");
  await fs.mkdir(staging);
  await fs.cp(source, path.join(staging, "ZeroOS"), { recursive: true });
  const env = {
    ...process.env,
    HOME: path.join(paths.top, "home"), XDG_CONFIG_HOME: path.join(paths.top, "config"),
    XDG_DATA_HOME: path.join(paths.top, "data"), XDG_CACHE_HOME: path.join(paths.top, "cache"),
    ZEROOS_DATA_ROOT: path.join(staging, "ZeroOS"), ZEROOS_BACKUP_ORIGINAL_ROOT: source,
    ZEROOS_BACKUP_STAGING_ROOT: staging, ZEROOS_BACKUP_CAPTURED_AT: "2026-09-13T12:34:56.000Z",
    ZEROOS_RECALL_EMBEDDING_MODEL_DIR: path.join(paths.top, "models"), TMPDIR: paths.top,
  };
  await fs.mkdir(path.join(env.HOME, "Desktop"), { recursive: true });
  await execute(path.join(repoRoot, "scripts", "backup-zeroos-data.sh"), ["--output", backup], { cwd: repoRoot, env });
  await execute(path.join(repoRoot, "scripts", "verify-zeroos-data-backup.sh"), [backup], { cwd: repoRoot, env });
  await assert.rejects(execute(path.join(repoRoot, "scripts", "restore-zeroos-data.sh"), [backup], { cwd: repoRoot, env }), /service-level qualification/);
  assert.equal(digest(await fs.readFile(sourceFile)), before);
  assert.equal(await fs.stat(path.join(env.HOME, ".zeroos", "config.json")).then(() => true, () => false), false);
});

test("a second fresh temporary root produces the same canonical qualification", async (t) => {
  const first = await fixture(t);
  await writeKnowledge(first.root, "managed");
  const second = await fixture(t);
  await fs.rm(second.root, { recursive: true });
  await fs.cp(first.root, second.root, { recursive: true });
  const [one, two] = await Promise.all([qualify(first), qualify(second)]);
  assert.equal(one.overall, "PASS");
  assert.equal(two.overall, "PASS");
  assert.deepEqual(one.services.map(({ service: name, status }) => ({ name, status })), two.services.map(({ service: name, status }) => ({ name, status })));
});

test('R16 exact backup/restore reconstructs published Health generation and excludes only unfinished staging', async t => {
  const paths = await fixture(t);
  const {createAppleHealthService} = await import('./appleHealth.js');
  const {captureDataRoot} = await import('./backupCapture.js');
  const xmlSource = path.join(paths.top, 'export.xml');
  await fs.writeFile(xmlSource, '<HealthData><Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Synthetic" unit="kg" value="81" startDate="2026-09-11 10:00:00 +0200"/></HealthData>');
  await fs.mkdir(path.join(paths.top, 'electrocardiograms'));
  await fs.writeFile(path.join(paths.top, 'electrocardiograms/ecg_2026-09-11.csv'), 'Recorded Date,2026-09-11T10:00:00Z\nClassification,Sinus Rhythm\n1,2\n');
  const source = path.join(paths.top, 'synthetic.zip');
  await execute('/usr/bin/zip', ['-q', source, 'export.xml', 'electrocardiograms/ecg_2026-09-11.csv'], {cwd: paths.top});
  const expected = (await createAppleHealthService(async () => paths.root).importFile(source, 'export.zip')).data;
  const partial = path.join(paths.root, 'biovault/.health-staging/abandoned/series');
  await fs.mkdir(partial, {recursive: true}); await fs.writeFile(path.join(partial, 'daily.json'), '{');
  await fs.writeFile(path.join(paths.root, 'biovault/.health-current-abandoned.tmp'), '{');
  const captured = await captureDataRoot(paths.root, {temporaryRoot: paths.top});
  await assert.rejects(fs.stat(path.join(captured.dataRoot, 'biovault/.health-staging')), {code: 'ENOENT'});
  // Capture owns filtering. A remnant added afterward must fail the entire package.
  await fs.mkdir(path.join(captured.dataRoot, 'biovault/.health-staging/bad'), {recursive: true});
  await fs.writeFile(path.join(captured.dataRoot, 'biovault/.health-staging/bad/daily.json'), '{');
  const backup = path.join(paths.top, 'backup-r16');
  const env = {...process.env, HOME: path.join(paths.top, 'home'), TMPDIR: paths.top,
    ZEROOS_DATA_ROOT: captured.dataRoot, ZEROOS_BACKUP_ORIGINAL_ROOT: paths.root,
    ZEROOS_BACKUP_STAGING_ROOT: captured.stagingRoot, ZEROOS_BACKUP_CAPTURED_AT: '2026-09-13T12:34:56.000Z'};
  await fs.mkdir(path.join(env.HOME, 'Desktop'), {recursive: true});
  await assert.rejects(execute(path.join(repoRoot, 'scripts/backup-zeroos-data.sh'), ['--output', backup], {cwd: repoRoot, env}), /unpublished Health staging/);
  await assert.rejects(fs.stat(backup), {code: 'ENOENT'});
  await fs.rm(path.join(captured.dataRoot, 'biovault/.health-staging'), {recursive: true});
  await execute(path.join(repoRoot, 'scripts/backup-zeroos-data.sh'), ['--output', backup], {cwd: repoRoot, env});
  await execute(path.join(repoRoot, 'scripts/verify-zeroos-data-backup.sh'), [backup], {cwd: repoRoot, env});
  await assert.rejects(fs.stat(path.join(backup, 'ZeroOS/biovault/.health-staging')), {code: 'ENOENT'});
  const {stdout} = await execute(path.join(repoRoot, 'scripts/restore-zeroos-data.sh'), [backup], {cwd: repoRoot, env});
  const restored = stdout.match(/^Temporary restore: (.+)$/m)?.[1];
  assert.ok(restored, stdout);
  assert.deepEqual(await createAppleHealthService(async () => path.join(restored, 'ZeroOS')).status(), expected);
  const {inventory, validateDestination} = await import('./relocationValidation.js');
  const restoredRoot = path.join(restored, 'ZeroOS');
  await validateDestination(restoredRoot, await inventory(restoredRoot));
  const ecg = await createAppleHealthService(async () => restoredRoot).ecgFile(expected.ecgFiles[0].name);
  assert.match(ecg.bytes.toString(), /Sinus Rhythm/);
  // Corruption remains hard failure in the real service-level temporary validator.
  await fs.unlink(path.join(restored, 'ZeroOS/biovault/health-generations', expected.import!.id, 'series/daily.json'));
  const result = await qualifyRestoredRoot({root: path.join(restored, 'ZeroOS'), temporaryPath: restored, backupName: 'r16',
    recoveryPoint: {backupSchemaVersion: '2', createdAt: '2026-09-13T12:34:56Z', includedRuntime: false, runtimeExcludedByDefault: true, modelsExcluded: true, lifecycleMarkerExcluded: true}});
  assert.equal(service(result, 'Apple Health').status, 'FAIL');
  await assert.rejects(validateDestination(restoredRoot, await inventory(restoredRoot)));
  await captured.cleanup();
});


test("A-04 legacy semantic indexes remain rebuildable in relocation and temporary restore; corrupt Conversations fail", async t => {
  const paths = await fixture(t);
  const { inventory, validateDestination } = await import("./relocationValidation.js");
  const semanticFile = path.join(paths.root, "conversations", "semantic-index-admin.json");
  await writeJson(semanticFile, { schemaVersion: 1, entries: [], model: {} });
  const before = await fs.readFile(semanticFile, "utf8");
  await validateDestination(paths.root, await inventory(paths.root));
  assert.equal(await fs.readFile(semanticFile, "utf8"), before);
  const result = await qualify(paths);
  assert.equal(service(result, "Derived Recall").status, "DEGRADED");
  await writeJson(path.join(paths.root, "conversations", "admin.json"), { schemaVersion: 999 });
  await assert.rejects(validateDestination(paths.root, await inventory(paths.root)));
  const corrupt = await qualify(paths);
  assert.equal(corrupt.overall, "FAIL");
});

// Run45: qualification must use Identity's closed parser, without opening its writer.
for (const value of ['{}', '{"schemaVersion":99}']) test(`Identity invalid metadata fails qualification: ${value}`, async (t) => {
  const paths = await fixture(t);
  await writeRemainingCanonicalStores(paths.root);
  await fs.mkdir(path.join(paths.root, 'identity'));
  await fs.writeFile(path.join(paths.root, 'identity/store.json'), value);
  const result = await qualify(paths);
  assert.equal(result.overall, 'FAIL');
  assert.equal(service(result, 'Identity').status, 'FAIL');
  assert.equal(await fs.readFile(path.join(paths.root, 'identity/store.json'), 'utf8'), value);
});

for (const fault of ['missing-store','missing-evidence','bad-evidence','wrong-store','future-store','symlink-directory','symlink-file','hardlink-file']) {
 test(`Identity qualifier refuses ${fault} without repair`, async t=>{
  const paths=await fixture(t);await writeRemainingCanonicalStores(paths.root);
  const {initializeIdentityStore}=await import('./identity.js');const directory=path.join(paths.root,'identity');await initializeIdentityStore(directory);
  const store=path.join(directory,'store.json'),evidence=path.join(directory,'restore-promotion.json');
  if(fault==='missing-store')await fs.unlink(store);
  if(fault==='missing-evidence')await fs.unlink(evidence);
  if(fault==='bad-evidence')await fs.writeFile(evidence,'{}');
  if(fault==='wrong-store'){const value=JSON.parse(await fs.readFile(evidence,'utf8'));value.storeId='wrong';await writeJson(evidence,value);}
  if(fault==='future-store'){const value=JSON.parse(await fs.readFile(store,'utf8'));value.schemaVersion=99;await writeJson(store,value);}
  if(fault==='symlink-directory'){await fs.rename(directory,directory+'-target');await fs.symlink(directory+'-target',directory);}
  if(fault==='symlink-file'){await fs.rename(store,path.join(paths.top,'target'));await fs.symlink(path.join(paths.top,'target'),store);}
  if(fault==='hardlink-file')await fs.link(store,path.join(paths.top,'alias'));
  const before=await fs.readFile(store).catch(()=>null);const intent=await fs.readFile(evidence).catch(()=>null);
  const result=await qualify(paths);assert.equal(result.overall,'FAIL');assert.equal(service(result,'Identity').status,'FAIL');
  assert.deepEqual(await fs.readFile(store).catch(()=>null),before);assert.deepEqual(await fs.readFile(evidence).catch(()=>null),intent);
 });
}

for (const slow of [false, true]) test(`${slow ? 'slow enabled Identity: ' : ''}actual bound Backup route -> package/verify -> temporary Restore -> Identity qualifier -> replay`,async t=>{
 const paths=await fixture(t);await writeRemainingCanonicalStores(paths.root);
 const {createIdentityRuntime,initializeIdentityStore}=await import('./identity.js');
 const {createBackupService}=await import('./backup.js');const {createBackupRoute}=await import('./routes/backup.js');
 const {OrdinaryOperations}=await import('./ordinaryOperations.js');
 const directory=path.join(paths.root,'identity');await initializeIdentityStore(directory);
 const lifetimes={admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}};
 const identity=createIdentityRuntime({directory,listenerAudience:'host-local',lifetimes});await identity.open();
 const home=path.join(paths.top,'home'),temporary=path.join(paths.top,'tmp');
 await fs.mkdir(path.join(home,'Desktop'),{recursive:true});await fs.mkdir(temporary);
 const operations=new OrdinaryOperations();operations.open('running');
 const calls:string[]=[];
 const bulkDelay = slow ? Number(process.env.ZEROOS_TEST_IDENTITY_BULK_DELAY_MS ?? 350) : 0;
 let captureWork: Promise<unknown> = Promise.resolve();
 const {captureDataRoot} = await import('./backupCapture.js');
 const backup=createBackupService({homeDir:home,repoRoot,stateFile:path.join(home,'status.json'),
  resolveConfig:async()=>({dataRoot:paths.root,layoutVersion:1}),operationCoordinator:operations,
  identityCaptureTimeoutMs: slow ? Number(process.env.ZEROOS_TEST_IDENTITY_DEADLINE_MS ?? 150) : undefined,
  capture: (root, options) => {
   const work = captureDataRoot(root, {...options, temporaryRoot: paths.top, beforeEntry: async relative => {
    if (relative === 'conversations' && slow) {
     assert.equal(operations.acquire(), null, 'ordinary writes stay excluded during bulk copy');
     await new Promise(resolve => setTimeout(resolve, bulkDelay));
    }
   }});
   captureWork = work.catch(() => undefined); return work;
  },
  // Other fixture stores are already durable and idle; no unrelated service initialization.
  flushPersistentWrites:async()=>undefined,audit:{append:async()=>undefined},
  runner:async(command,args,options)=>{
   calls.push(path.basename(args[0]));
   try {const result=await execute(command,args,{...options,env:{...options.env,HOME:home,TMPDIR:args[0].endsWith('restore-zeroos-data.sh') ? os.tmpdir() : temporary},maxBuffer:4*1024*1024});
    console.log(`ACTUAL ${path.basename(args[0])}\n${result.stdout}${result.stderr}`);return {exitCode:0,stdout:result.stdout,stderr:result.stderr};
   }catch(error){const e=error as {code?:number;stdout?:string;stderr?:string};console.log(`ACTUAL FAILED ${path.basename(args[0])}\n${e.stdout??''}${e.stderr??''}`);return {exitCode:e.code??1,stdout:e.stdout??'',stderr:e.stderr??''};}
  }});
 backup.bindIdentity(identity);
 const route=createBackupRoute({service:backup,lifecycle:()=> 'ready'});
 let requested = 0, consumed = 0;
 const before=await Promise.all(['identity/store.json','identity/restore-promotion.json','conversations/admin.json','permissions/store.json','coding/store.json'].map(f=>fs.readFile(path.join(paths.root,f))));
 let statusCode=0;
 const invoke=async(endpoint:string,body:Record<string,unknown>)=>{
  await route({sessionSecret:'synthetic',confirmEffect:async effect=>{
   assert.equal(endpoint,'/backup/restore');
   assert.equal(effect.kind,'backup.restore');
   assert.equal(path.basename(effect.target),'zeroos-restore.data');
   requested++;
   return {consume: current=>{assert.deepEqual(current,effect);consumed++;}};
  },req:{method:'POST'} as never,res:{} as never,url:new URL('http://127.0.0.1:8787'+endpoint),sendJson:(_res,code)=>{statusCode=code;},readJson:async()=>body,streamUpload:async()=>{throw Error('not used');}} as Parameters<typeof route>[0]);
  assert.equal(statusCode,202);
 };
 await invoke('/backup/start',{});await backup.waitForCurrentRun();await captureWork;assert.equal(backup.peek().state,'succeeded',backup.peek().error??'backup');
 const name=backup.peek().backupName!;
 await invoke('/backup/restore',{backupName:name,confirmed:true});await backup.waitForCurrentRestore();assert.equal(backup.peek().restore.state,'succeeded',backup.peek().restore.error??'restore');
 assert.deepEqual([requested,consumed],[1,1]);
 const restored=backup.peek().restore.temporaryPath!;const receipt=JSON.parse(await fs.readFile(path.join(restored,'RESTORE-QUALIFICATION.json'),'utf8')) as RestoreQualification;
 assert.equal(service(receipt,'Identity').status,'PASS');assert.match(service(receipt,'Identity').message,/read-only/);
 assert.equal(receipt.overall,'PASS');
 const captured=path.join(home,'Desktop',name,'ZeroOS');const restoredIdentity=path.join(restored,'ZeroOS','identity');
 assert.deepEqual(await fs.readFile(path.join(captured,'conversations/admin.json')), before[2]);
 assert.deepEqual(await fs.readFile(path.join(restored,'ZeroOS/conversations/admin.json')), before[2]);
 const intent=await fs.readFile(path.join(captured,'identity/restore-promotion.json'),'utf8');
 assert.notEqual(JSON.parse(intent).operationId,null);
 assert.equal(await fs.readFile(path.join(restoredIdentity,'restore-promotion.json'),'utf8'),intent);
 assert.equal(await fs.readFile(path.join(restoredIdentity,'store.json'),'utf8'),before[0].toString());
 const fresh=createIdentityRuntime({directory:restoredIdentity,listenerAudience:'host-local',lifetimes});await fresh.open();
 assert.equal(fresh.state,'ready');assert.ok(fresh.snapshot()?.accounts.every(a=>a.hold?.kind==='restore'));
 assert.equal(fresh.snapshot()?.epoch,identity.snapshot()!.epoch+1);
 assert.equal(await fs.readFile(path.join(captured,'identity/restore-promotion.json'),'utf8'),intent);
 assert.deepEqual(await Promise.all(['identity/store.json','identity/restore-promotion.json','conversations/admin.json','permissions/store.json','coding/store.json'].map(f=>fs.readFile(path.join(paths.root,f)))),before);
 assert.ok(calls.includes('backup-zeroos-data.sh')&&calls.includes('verify-zeroos-data-backup.sh')&&calls.includes('restore-zeroos-data.sh'));
 const composition=await fs.readFile(path.join(repoRoot,'server/index.ts'),'utf8');assert.match(composition,/backup\.bindIdentity\(identity\)/);assert.match(composition,/composeApplicationIdentity\(requiredIdentity, qualification, hostEntry\)/);
 const composer=await fs.readFile(path.join(repoRoot,'server/applicationIdentity.ts'),'utf8');
 assert.ok(composer.includes('directory:binding?`${binding.selection.root}/identity`:qualification?`${qualification.root}/identity`:null'));
});

// The selected Coding files and preserved originals belong to the same qualified checkpoint.
test("selected Coding checkpoint qualifies both modes, records every selected format, and refuses changed originals",async t=>{
 const paths=await fixture(t);await writeRemainingCanonicalStores(paths.root);await writeKnowledge(paths.root,'managed');
 const projectOriginal=JSON.stringify({schemaVersion:3,projects:[],savedAt:1});
 await fs.writeFile(path.join(paths.root,'projects/legacy-index.json'),projectOriginal);
 await writeJson(path.join(paths.root,'projects/coding-index.json'),{schemaVersion:4,revision:0,projects:[],savedAt:1});
 await writeJson(path.join(paths.root,'projects/index.json'),{schemaVersion:5,revision:0,codingSplitVersion:1,codingLegacySha256:digest(projectOriginal),projects:[],savedAt:1});
 for(const access of ['user','advanced','admin'] as const){const original=JSON.stringify(workspace(access));await fs.writeFile(path.join(paths.root,`conversations/legacy-${access}.json`),original);await writeJson(path.join(paths.root,`conversations/coding-${access}.json`),{...workspace(access),schemaVersion:5});await writeJson(path.join(paths.root,`conversations/${access}.json`),{...workspace(access),schemaVersion:8,codingSplitVersion:1,codingLegacySha256:digest(original)});}
 const result=await qualify(paths);assert.equal(result.overall,'PASS',JSON.stringify(result.services));assert.ok(result.offlinePromotion);
 for(const relative of ['projects/coding-index.json','projects/legacy-index.json',...['user','advanced','admin'].flatMap(a=>[`conversations/coding-${a}.json`,`conversations/legacy-${a}.json`])])assert.ok(result.offlinePromotion.storeVersions[relative],relative);
 await fs.appendFile(path.join(paths.root,'conversations/legacy-user.json'),' ');assert.equal(service(await qualify(paths),'Conversations').status,'FAIL');
});
