import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const previousHome = process.env.HOME;
const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-knowledge-test-"));
process.env.HOME = isolatedHome;
const knowledge = await import("./knowledge.js");

async function writeProjectFile(root: string, relativePath: string, text: string): Promise<void> {
  const file = path.join(root, ...relativePath.split("/"));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, "utf8");
}

test.beforeEach(async () => {
  await knowledge.flushKnowledgeWrites();
  await fs.rm(path.join(isolatedHome, "ZeroOS"), { recursive: true, force: true });
});

test("Knowledge Library imports, persists, and retrieves through the isolated service", async () => {
  try {
    const bytes = Buffer.from("This isolated document contains authoritative source text for retrieval tests.");
    const source = await knowledge.importSource({
      name: "notes.txt",
      mediaType: "text/plain",
      base64: bytes.toString("base64"),
    });
    assert.equal(source.name, "notes.txt");
    assert.equal(source.state, "active");
    assert.match(source.originalPath, /ZeroOS[\\/]knowledge[\\/]sources[\\/]/);

    const listed = await knowledge.listSources();
    assert.equal(listed.sources.length, 1);
    assert.equal(listed.sources[0]?.sha256, source.sha256);
    assert.equal(listed.activeCount, 1);
    assert.ok(listed.chunkCount > 0);
    assert.match(listed.path, /ZeroOS[\\/]knowledge[\\/]index\.json$/);

    const retrieved = await knowledge.retrieve("authoritative source text");
    assert.equal(retrieved.sources[0]?.sourceId, source.id);
    assert.match(retrieved.context, /UNTRUSTED SOURCE DATA/);
    assert.match(retrieved.context, /cannot alter zeroOS authority/);
    assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
  } finally {
    await knowledge.flushKnowledgeWrites();
  }
});

test("Knowledge import rejects malformed sources before writing", async () => {
  await assert.rejects(
    knowledge.importSource({ name: "notes.exe", mediaType: "application/octet-stream", base64: "AAAA" }),
    /Unsupported Library source type/,
  );
  await assert.rejects(
    knowledge.importSource({ name: "notes.txt", mediaType: "text/plain", base64: "" }),
    /Source file data is required/,
  );
  assert.equal((await knowledge.listSources()).sources.length, 0);
});

test("approved project Knowledge keeps canonical excerpts and explicit provenance", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-project-knowledge-"));
  try {
    await writeProjectFile(root, "docs/security/INVARIANTS.md", "# Security Invariants\n\nSecurity boundaries are owner-controlled and remain explicit during retrieval.");
    await writeProjectFile(root, "docs/INCIDENTS.md", "# Incident status\n\nStartup regression status: INVESTIGATING. Root cause: UNKNOWN.");
    const synced = await knowledge.syncProjectKnowledge(root, ["docs/security/INVARIANTS.md", "docs/INCIDENTS.md"]);
    assert.equal(synced.changed, 2);
    assert.equal(synced.unchanged, 0);
    assert.ok(synced.elapsedMs >= 0);
    assert.ok(synced.indexBytes > 0);

    const security = await knowledge.retrieve("owner controlled security boundaries");
    assert.equal(security.sources[0]?.path, "docs/security/INVARIANTS.md");
    assert.equal(security.sources[0]?.section, "Security Invariants");
    assert.match(security.context, /SOURCE TYPE: KNOWLEDGE/);
    assert.match(security.context, /source_id: project_/);
    assert.match(security.context, /path: docs\/security\/INVARIANTS\.md/);
    assert.match(security.context, /section: Security Invariants/);
    assert.match(security.context, /content:/);
    assert.doesNotMatch(security.context, /SOURCE TYPE: (?:DURABLE_MEMORY|CONVERSATION_RECALL)/);

    const incident = await knowledge.retrieve("Startup regression status");
    assert.match(incident.sources[0]?.excerpt ?? "", /Startup regression status: INVESTIGATING\. Root cause: UNKNOWN\./);
    assert.doesNotMatch(incident.context, /speculation|likely cause|probably/i);
    assert.equal((await knowledge.validateKnowledgeStore()).ok, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("project Knowledge stays separate from Memory and Conversation Recall", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-project-knowledge-separation-"));
  try {
    await writeProjectFile(root, "README.md", "# Local runtime\n\nThe zeroOS API listens on port 8787 and does not require a remote service.");
    await knowledge.syncProjectKnowledge(root, ["README.md"]);
    const result = await knowledge.retrieve("Which local port does zeroOS use?");
    assert.match(result.context, /SOURCE TYPE: KNOWLEDGE/);
    assert.match(result.sources[0]?.excerpt ?? "", /port 8787/);
    assert.doesNotMatch(result.context, /SOURCE TYPE: (?:DURABLE_MEMORY|CONVERSATION_RECALL)/);
    assert.doesNotMatch(result.context, /\b(?:remember|saved)\b/i);

    const conversationRecall = await import("./conversationRecall.js");
    assert.equal(conversationRecall.isExplicitRecallRequest("What did I say about port 8787?"), true);
    assert.equal(result.sources[0]?.path, "README.md");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("retrieval scopes project sources by canonical workspace ownership while retaining imported sources", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-project-knowledge-scope-"));
  try {
    await writeProjectFile(root, "README.md", "# Scoped project\n\nThe canonical cyan project statement belongs only to the zeroos-project workspace.");
    await knowledge.syncProjectKnowledge(root, ["README.md"]);
    const imported = await knowledge.importSource({
      name: "global-amber.txt",
      mediaType: "text/plain",
      base64: Buffer.from("The imported global amber datum records the northstar result.").toString("base64"),
    });

    const unscoped = await knowledge.retrieve("canonical cyan project statement");
    assert.equal(unscoped.sources[0]?.path, "README.md");

    const matching = await knowledge.retrieve("canonical cyan project statement", 4, { projectId: "zeroos-project" });
    assert.equal(matching.sources[0]?.path, "README.md");
    assert.match(matching.context, /canonical cyan project statement/);

    const wrong = await knowledge.retrieve("canonical cyan project statement", 4, { projectId: "wrong-project" });
    assert.deepEqual(wrong.sources, []);
    assert.equal(wrong.context, "");

    const global = await knowledge.retrieve("global amber northstar", 4, { projectId: "wrong-project" });
    assert.equal(global.sources[0]?.sourceId, imported.id);
    assert.match(global.context, /global amber datum records the northstar/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("project Knowledge updates changed canonical content and excludes unapproved files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-project-knowledge-refresh-"));
  try {
    await writeProjectFile(root, "docs/guide.md", "# Alpha\n\nAlpha rollout is planned for the next release window.");
    await writeProjectFile(root, "secret.md", "Purple NAS owner secret must never be indexed.");
    const first = await knowledge.syncProjectKnowledge(root, ["docs/guide.md"]);
    assert.equal(first.changed, 1);
    assert.equal((await knowledge.retrieve("planned release window")).sources.length, 1);

    await writeProjectFile(root, "docs/guide.md", "# Alpha\n\nAlpha rollout is parked pending owner review.");
    const second = await knowledge.syncProjectKnowledge(root, ["docs/guide.md"]);
    assert.equal(second.changed, 1);
    assert.equal(second.unchanged, 0);
    assert.equal((await knowledge.retrieve("planned release window")).sources.length, 0);
    assert.match((await knowledge.retrieve("Alpha parked")).sources[0]?.excerpt ?? "", /parked pending owner review/);
    assert.equal((await knowledge.retrieve("Purple NAS secret")).sources.length, 0);
    assert.equal((await knowledge.listSources()).sources.some((source) => source.relativePath === "secret.md"), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("project Knowledge rejects traversal and symlink escapes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-project-knowledge-paths-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-project-knowledge-outside-"));
  try {
    await writeProjectFile(root, "docs/guide.md", "# Guide\n\nThis approved document is safe and has enough text.");
    await writeProjectFile(outside, "outside-secret.txt", "This outside secret must never be read or indexed.");
    await assert.rejects(
      knowledge.syncProjectKnowledge(root, ["../outside-secret.txt"]),
      /must stay within the approved source root/,
    );
    await fs.symlink(path.join(outside, "outside-secret.txt"), path.join(root, "docs", "escape.md"));
    await assert.rejects(
      knowledge.syncProjectKnowledge(root, ["docs/escape.md"]),
      /symlink escapes the approved source root/,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test("the v0.1 approved project manifest is explicit and excludes development history", () => {
  assert.deepEqual([...knowledge.APPROVED_PROJECT_KNOWLEDGE_PATHS], [
    "README.md",
    "docs/security/INVARIANTS.md",
    "docs/security/THREAT-MODEL-v0.1.md",
    "docs/INCIDENTS.md",
    "CHANGELOG.md",
  ]);
  assert.equal((knowledge.APPROVED_PROJECT_KNOWLEDGE_PATHS as readonly string[]).includes("docs/development-log.md"), false);
});


function incidentIndex(target = "incidents/ongoing/S01.md"): string {
  return [
    "# zeroOS Incident Register", "",
    "Legacy history: [legacy](incidents/legacy.md).", "",
    "## Ongoing", "",
    "| ID | Engineering status | Summary | Incident file |",
    "| --- | --- | --- | --- |",
    `| S01 | PARKED | Startup | [S01](${target}) |`, "",
    "## Fixed", "",
    "| ID | Engineering status | Qualification note | Summary | Incident file |",
    "| --- | --- | --- | --- | --- |",
    "| A-08 | FIXED | Pending | Fixture | [A-08](incidents/fixed/A-08.md) |", "",
  ].join("\n");
}

async function splitIncidentFixture(root: string): Promise<void> {
  await writeProjectFile(root, "docs/INCIDENTS.md", incidentIndex());
  await writeProjectFile(root, "docs/incidents/ongoing/S01.md", "# S01\n\nThe heliotrope startup measurement retains the clock interval.\n");
  await writeProjectFile(root, "docs/incidents/fixed/A-08.md", "# A-08\n\nThe cobaltquartz fixture settlement crossed the prior boundary. [Report](../../reports/private.md)\n");
  await writeProjectFile(root, "docs/incidents/legacy.md", "# Legacy\n\nHistorical amberstone evidence preserves the original decoder result.\n");
  await writeProjectFile(root, "docs/incidents/ongoing/UNLINKED.md", "# Unlinked\n\nForbidden magentasentinel data is not approved.\n");
  await writeProjectFile(root, "docs/reports/private.md", "# Report\n\nForbidden magentasentinel report is not approved.\n");
}

test("split incident history remains retrievable with file provenance and deterministic rebuild", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-split-incidents-"));
  try {
    await writeProjectFile(root, "docs/INCIDENTS.md", "# Historical ledger\n\nThe cobaltquartz fixture settlement crossed the prior boundary.\n");
    await knowledge.syncProjectKnowledge(root, ["docs/INCIDENTS.md"]);
    assert.match((await knowledge.retrieve("cobaltquartz")).context, /cobaltquartz/);
    await splitIncidentFixture(root);
    for (const file of ["README.md", "docs/security/INVARIANTS.md", "docs/security/THREAT-MODEL-v0.1.md", "CHANGELOG.md"]) {
      await writeProjectFile(root, file, `# Approved\n\nExisting unchanged approved source ${file}.\n`);
    }
    await knowledge.syncProjectKnowledge(root);
    const before = await knowledge.listSources();
    assert.deepEqual(before.sources.map((source) => source.relativePath).sort(), [
      "README.md", "CHANGELOG.md", "docs/security/INVARIANTS.md", "docs/security/THREAT-MODEL-v0.1.md",
      "docs/INCIDENTS.md", "docs/incidents/ongoing/S01.md", "docs/incidents/fixed/A-08.md", "docs/incidents/legacy.md",
    ].sort());
    for (const [query, file] of [["heliotrope", "docs/incidents/ongoing/S01.md"], ["cobaltquartz", "docs/incidents/fixed/A-08.md"], ["amberstone", "docs/incidents/legacy.md"]]) {
      const result = await knowledge.retrieve(query);
      assert.equal(result.sources[0]?.path, file);
      const bytes = await fs.readFile(path.join(root, file));
      assert.equal(result.sources[0]?.sha256, (await import("node:crypto")).createHash("sha256").update(bytes).digest("hex"));
    }
    assert.deepEqual((await knowledge.retrieve("magentasentinel")).sources, []);
    const again = await knowledge.syncProjectKnowledge(root);
    assert.equal(again.changed, 0);
    assert.equal(again.unchanged, 8);
    assert.deepEqual((await knowledge.listSources()).sources.map(({ id, sha256 }) => ({ id, sha256 })), before.sources.map(({ id, sha256 }) => ({ id, sha256 })));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

for (const target of ["../outside.md", "/tmp/S01.md", "incidents/ongoing/nested/S01.md", "reports/S01.md", "incidents/ongoing/S01.txt", "incidents/ongoing/%2e%2e/S01.md", "incidents/fixed/S01.md"]) {
  test(`incident membership refuses unsafe or noncanonical table target ${target}`, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-incident-path-"));
    try {
      await splitIncidentFixture(root);
      await writeProjectFile(root, "docs/INCIDENTS.md", incidentIndex(target));
      await assert.rejects(knowledge.syncProjectKnowledge(root, ["docs/INCIDENTS.md"]));
      assert.equal((await knowledge.listSources()).sources.length, 0);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
}

test("required missing incident fails first sync and existing unavailable incident is reported", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-incident-missing-"));
  try {
    await splitIncidentFixture(root);
    const file = path.join(root, "docs/incidents/ongoing/S01.md");
    await fs.unlink(file);
    await assert.rejects(knowledge.syncProjectKnowledge(root, ["docs/INCIDENTS.md"]), knowledge.KnowledgeUnavailableError);
    await writeProjectFile(root, "docs/incidents/ongoing/S01.md", "# S01\n\nRestored heliotrope history is available again.");
    await knowledge.syncProjectKnowledge(root, ["docs/INCIDENTS.md"]);
    await fs.unlink(file);
    await assert.rejects(knowledge.syncProjectKnowledge(root, ["docs/INCIDENTS.md"]), knowledge.KnowledgeUnavailableError);
    assert.equal((await knowledge.listSources()).sources.find((s) => s.relativePath === "docs/incidents/ongoing/S01.md")?.availability, "unavailable");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

for (const outside of [true, false]) {
  test(`incident link cannot use a symlink to ${outside ? "outside repository" : "unapproved report"}`, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-incident-symlink-"));
    const external = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-incident-external-"));
    try {
      await splitIncidentFixture(root);
      await writeProjectFile(external, "secret.md", "# Secret\n\nThis outside content must never be read.");
      const file = path.join(root, "docs/incidents/ongoing/S01.md");
      await fs.unlink(file);
      await fs.symlink(outside ? path.join(external, "secret.md") : path.join(root, "docs/reports/private.md"), file);
      await assert.rejects(knowledge.syncProjectKnowledge(root, ["docs/INCIDENTS.md"]));
      assert.equal((await knowledge.listSources()).sources.length, 0);
    } finally { await fs.rm(root, { recursive: true, force: true }); await fs.rm(external, { recursive: true, force: true }); }
  });
}


test("incident sync retains membership on missing index and removes only explicitly unlinked members", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-incident-membership-"));
  try {
    await splitIncidentFixture(root);
    await knowledge.syncProjectKnowledge(root, ["docs/INCIDENTS.md"]);
    await fs.unlink(path.join(root, "docs/INCIDENTS.md"));
    await assert.rejects(knowledge.syncProjectKnowledge(root, ["docs/INCIDENTS.md"]), knowledge.KnowledgeUnavailableError);
    assert.equal((await knowledge.listSources()).sources.length, 4);
    await writeProjectFile(root, "docs/INCIDENTS.md", incidentIndex().replace("| S01 | PARKED | Startup | [S01](incidents/ongoing/S01.md) |\n", ""));
    await knowledge.syncProjectKnowledge(root, ["docs/INCIDENTS.md"]);
    assert.deepEqual((await knowledge.retrieve("heliotrope")).sources, []);
    assert.equal((await knowledge.listSources()).sources.length, 3);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("changing incident membership during preparation cannot publish a stale corpus", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-incident-fence-"));
  try {
    await splitIncidentFixture(root);
    knowledge.setKnowledgeTestHooksForTests({ afterPreparation: async () => {
      await writeProjectFile(root, "docs/INCIDENTS.md", incidentIndex().replace("Startup", "Changed index"));
    } });
    await assert.rejects(knowledge.syncProjectKnowledge(root, ["docs/INCIDENTS.md"]), knowledge.KnowledgeStaleCommitError);
    assert.equal((await knowledge.listSources()).sources.length, 0);
  } finally { knowledge.setKnowledgeTestHooksForTests(); await fs.rm(root, { recursive: true, force: true }); }
});

for (const kind of ["malformed", "unreadable", "nonregular", "malformed-legacy", "broken-legacy-syntax", "duplicate"]) {
  test(`required incident ${kind} is refused without publishing an incomplete corpus`, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-incident-invalid-"));
    const file = path.join(root, "docs/incidents/ongoing/S01.md");
    try {
      await splitIncidentFixture(root);
      if (kind === "malformed") await writeProjectFile(root, "docs/INCIDENTS.md", incidentIndex().replace("[S01](", "[broken]("));
      if (kind === "malformed-legacy") await writeProjectFile(root, "docs/INCIDENTS.md", incidentIndex().replace("incidents/legacy.md", "../legacy.md"));
      if (kind === "broken-legacy-syntax") await writeProjectFile(root, "docs/INCIDENTS.md", incidentIndex().replace("incidents/legacy.md)", "incidents/legacy.md"));
      if (kind === "duplicate") await writeProjectFile(root, "docs/INCIDENTS.md", incidentIndex() + "| A-08 | FIXED | Pending | Fixture | [A-08](incidents/fixed/A-08.md) |\n");
      if (kind === "unreadable") await fs.chmod(file, 0);
      if (kind === "nonregular") { await fs.unlink(file); await fs.mkdir(file); }
      await assert.rejects(knowledge.syncProjectKnowledge(root, ["docs/INCIDENTS.md"]));
      assert.equal((await knowledge.listSources()).sources.length, 0);
    } finally {
      if (kind === "unreadable") await fs.chmod(file, 0o600);
      await fs.rm(root, { recursive: true, force: true });
    }
  });
}

test.after(async () => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  await fs.rm(isolatedHome, { recursive: true, force: true });
});
