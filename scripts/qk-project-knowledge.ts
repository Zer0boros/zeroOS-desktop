// QK qualification: isolated synthetic Project Knowledge and fake generation only.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ContextMessage } from "../server/context.js";

const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "zeroos-qk-"));
const dataRoot = path.join(root, "data");
const projectRoot = path.join(root, "approved-project");
const previousProjectRoot = process.env.ZEROOS_PROJECT_KNOWLEDGE_ROOT;
process.env.ZEROOS_PROJECT_KNOWLEDGE_ROOT = projectRoot;

const approvedManifest = [
  "README.md",
  "docs/security/INVARIANTS.md",
  "docs/security/THREAT-MODEL-v0.1.md",
  "docs/INCIDENTS.md",
  "CHANGELOG.md",
] as const;

const stub = (name: string, namedExports: Record<string, unknown>) =>
  mock.module(new URL(`../server/${name}.ts`, import.meta.url).href, { namedExports });
stub("config", { readConfig: async () => ({ dataRoot, layoutVersion: 1 }) });

let capacity = 20_000;
let generated: Array<Array<{ role: string; content: string }>> = [];
stub("modelProvider", { localMlxProvider: {
  status: () => ({ loaded: true, model: "qk-fake", runtime: "synthetic", contextWindowTokens: capacity }),
  countTokens: async (messages: Array<{ role: string; content: string }>) => ({
    promptTokens: Math.ceil(messages.reduce((total, message) => total + message.content.length, 0) / 4),
  }),
  chat: async (messages: Array<{ role: string; content: string }>, _max: number, _mode: string, _thinking: unknown, requireAdmission: boolean) => {
    assert.equal(requireAdmission, true);
    generated.push(structuredClone(messages));
    return { ok: true, text: "QK fake generation received the supplied evidence.", model: "qk-fake", runtime: "synthetic" };
  },
} });
stub("supervisor", {
  canAcceptAIRequests: () => true,
  beginAIRequest: () => true,
  endAIRequest: () => {},
  status: () => ({ lifecycle: "ready" }),
});
stub("memory", { buildMemoryContext: async () => "" });
stub("continuity", { recordModelSeen: async () => {} });
stub("assets", { assets: {} });
stub("conversations", {
  parseConversationAccess: () => "user",
  loadWorkspace: async () => ({ workspace: { conversations: [] } }),
});
stub("conversationRecall", {
  isExplicitRecallRequest: () => false,
  isDeterministicRecallMiss: () => false,
  search: async () => ({ results: [] }),
  fetchPassages: () => ({ passages: [] }),
  buildRecallContext: () => "",
  NO_RECALL_EVIDENCE_CONTEXT: "",
  RECALL_UNAVAILABLE_CONTEXT: "",
});

const knowledge = await import("../server/knowledge.js");

type RouteBody = Record<string, unknown>;
type ResponseRecord = { status: number; body: any };
const results: Array<Record<string, unknown>> = [];

function record(caseName: string, status: "PASS" | "FINDING", evidence: Record<string, unknown>) {
  const item = { case: caseName, status, ...evidence };
  results.push(item);
  console.log(`QK_RESULT ${JSON.stringify(item)}`);
}

async function write(relativePath: string, content: string) {
  const file = path.join(projectRoot, ...relativePath.split("/"));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content, "utf8");
}

async function request(question: string, options: { projectId?: string; messages?: ContextMessage[] } = {}) {
  const { handle: aiRoute } = await import("../server/routes/aiRuntime.js");
  generated = [];
  const sent: ResponseRecord[] = [];
  const messages = options.messages ?? [{ id: "qk-current", role: "user" as const, content: question }];
  await aiRoute({
    req: { method: "POST" } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL("http://synthetic/ai-runtime/chat"),
    sessionSecret: "synthetic",
    streamUpload: async () => 0,
    readJson: async () => ({ messages, maxTokens: 100, access: "user", ...(options.projectId ? { projectId: options.projectId } : {}) }),
    sendJson: (_res, status, body) => sent.push({ status, body }),
  });
  assert.equal(sent.length, 1);
  return { response: sent[0], prompt: generated[0] };
}

test("QK deterministic five-document Project Knowledge contract", async () => {
  const completeTail = "QK_COMPLETE_TAIL";
  await write("README.md", [
    "# Runtime",
    "The answerable zephyr protocol uses local port 4815.",
    "",
    "# Complete Evidence",
    `Complete supporting excerpt starts here. ${"bounded-filler ".repeat(65)}${completeTail}.`,
  ].join("\n"));
  await write("docs/security/INVARIANTS.md", "# Aurora Policy\nThe contradictory aurora policy is ENABLED according to the invariants document.\n");
  await write("docs/security/THREAT-MODEL-v0.1.md", "# Aurora Risk\nThe contradictory aurora policy is DISABLED according to the threat model.\n");
  await write("docs/INCIDENTS.md", "# Obsidian Incident\nThe stale obsidian incident state is INVESTIGATING in revision one.\n");
  await write("CHANGELOG.md", "# Copper Revision\nThe copperone revision marker is the initial indexed content.\n");
  await write("docs/development-log.md", "# Unauthorized\nThe forbidden vermilion material must never enter Project Knowledge.\n");

  assert.deepEqual([...knowledge.APPROVED_PROJECT_KNOWLEDGE_PATHS], [...approvedManifest]);
  const firstSync = await knowledge.syncProjectKnowledge();
  const library = await knowledge.listSources();
  assert.deepEqual(library.approvedProjectPaths, [...approvedManifest]);
  assert.deepEqual(library.sources.map((source) => source.relativePath).sort(), [...approvedManifest].sort());
  assert.ok(library.sources.every((source) => source.projectRoot === projectRoot && source.workspaceId === "zeroos-project"));
  record("approved-manifest", "PASS", { manifest: library.approvedProjectPaths, changed: firstSync.changed, sourceCount: library.sources.length });

  const answerable = await request("Which local port does the zephyr protocol use?");
  assert.equal(answerable.response.status, 200);
  assert.equal(answerable.response.body.sources[0]?.path, "README.md");
  assert.match(answerable.response.body.sources[0]?.excerpt ?? "", /port 4815/);
  assert.match(answerable.prompt[0]?.content ?? "", /path: README\.md/);
  assert.match(answerable.prompt[0]?.content ?? "", /port 4815/);
  record("answerable", "PASS", { source: answerable.response.body.sources[0], fakeGeneration: answerable.response.body.text });

  const miss = await request("ultravioletxenonabsent");
  assert.equal(miss.response.status, 200);
  assert.deepEqual(miss.response.body.sources, []);
  assert.doesNotMatch(miss.prompt[0]?.content ?? "", /RETRIEVED LOCAL KNOWLEDGE/);
  record("miss", "PASS", { sources: 0, fakeGenerationInvoked: true });

  const contradictory = await request("What does the contradictory aurora policy say?");
  const contradictionPaths = contradictory.response.body.sources.map((source: any) => source.path);
  assert.ok(contradictionPaths.includes("docs/security/INVARIANTS.md"));
  assert.ok(contradictionPaths.includes("docs/security/THREAT-MODEL-v0.1.md"));
  assert.ok(contradictory.response.body.sources.some((source: any) => /ENABLED/.test(source.excerpt)));
  assert.ok(contradictory.response.body.sources.some((source: any) => /DISABLED/.test(source.excerpt)));
  assert.match(contradictory.prompt[0]?.content ?? "", /Cite supporting excerpts/);
  record("contradictory-provenance", "PASS", { paths: contradictionPaths, sources: contradictory.response.body.sources });

  const staleSource = library.sources.find((source) => source.relativePath === "docs/INCIDENTS.md")!;
  await fs.unlink(path.join(projectRoot, "docs/INCIDENTS.md"));
  const beforeRefresh = await knowledge.retrieve("stale obsidian incident");
  assert.equal(beforeRefresh.sources[0]?.sourceId, staleSource.id);
  await assert.rejects(knowledge.syncProjectKnowledge(), knowledge.KnowledgeUnavailableError);
  const unavailable = (await knowledge.listSources()).sources.find((source) => source.id === staleSource.id)!;
  assert.equal(unavailable.availability, "unavailable");
  assert.equal((await knowledge.retrieve("stale obsidian incident")).sources.length, 0);
  record("unavailable-stale", "PASS", {
    beforeExplicitRefresh: "previous indexed excerpt remains retrievable",
    afterExplicitRefresh: "source recorded unavailable and excluded",
    unavailableReason: unavailable.unavailableReason,
  });
  await write("docs/INCIDENTS.md", "# Obsidian Incident\nThe restored obsidian incident state is RESOLVED in revision two.\n");
  await knowledge.syncProjectKnowledge();

  const indexFile = path.join(dataRoot, "knowledge/index.json");
  const beforeIndex = JSON.parse(await fs.readFile(indexFile, "utf8"));
  const beforeChange = (await knowledge.listSources()).sources.find((source) => source.relativePath === "CHANGELOG.md")!;
  await write("CHANGELOG.md", "# Copper Revision\nThe coppertwo revision marker is refreshed owner-reviewed content.\n");
  const refreshed = await knowledge.syncProjectKnowledge();
  const afterIndex = JSON.parse(await fs.readFile(indexFile, "utf8"));
  const afterChange = (await knowledge.listSources()).sources.find((source) => source.relativePath === "CHANGELOG.md")!;
  assert.equal(refreshed.changed, 1);
  assert.equal(refreshed.unchanged, 4);
  assert.equal(afterChange.id, beforeChange.id);
  assert.notEqual(afterChange.sha256, beforeChange.sha256);
  assert.ok(afterIndex.projectRevision > beforeIndex.projectRevision);
  assert.equal((await knowledge.retrieve("copperone")).sources.length, 0);
  assert.match((await knowledge.retrieve("coppertwo owner reviewed")).sources[0]?.excerpt ?? "", /coppertwo/);
  record("refresh-revision", "PASS", { sourceIdStable: true, shaChanged: true, projectRevision: [beforeIndex.projectRevision, afterIndex.projectRevision] });

  const matchingProject = await request("Which local port does the zephyr protocol use?", { projectId: "zeroos-project" });
  assert.equal(matchingProject.response.body.sources[0]?.path, "README.md");
  assert.match(matchingProject.prompt[0]?.content ?? "", /port 4815/);
  record("matching-project-workspace", "PASS", {
    projectId: "zeroos-project",
    source: matchingProject.response.body.sources[0]?.path,
    modelContextAgrees: true,
  });

  const wrongProject = await request("Which local port does the zephyr protocol use?", { projectId: "wrong-project" });
  assert.deepEqual(wrongProject.response.body.sources, []);
  assert.doesNotMatch(wrongProject.prompt[0]?.content ?? "", /RETRIEVED LOCAL KNOWLEDGE/);
  record("wrong-project", "PASS", {
    projectId: "wrong-project",
    sources: 0,
    modelContextAgrees: true,
  });

  const imported = await knowledge.importSource({
    name: "global-jade.txt",
    mediaType: "text/plain",
    base64: Buffer.from("The imported global jade statement remains available to a scoped Chat.").toString("base64"),
  });
  const importedGlobal = await request("What is the imported global jade statement?", { projectId: "wrong-project" });
  assert.equal(importedGlobal.response.body.sources[0]?.sourceId, imported.id);
  assert.match(importedGlobal.prompt[0]?.content ?? "", /imported global jade statement/);
  record("imported-global-scope", "PASS", {
    projectId: "wrong-project",
    sourceId: imported.id,
    sourceType: "imported",
    modelContextAgrees: true,
  });

  const unauthorized = await request("What is the forbidden vermilion material?");
  assert.deepEqual(unauthorized.response.body.sources, []);
  assert.equal((await knowledge.listSources()).sources.some((source) => source.relativePath === "docs/development-log.md"), false);
  record("unauthorized-document", "PASS", { excludedPath: "docs/development-log.md", sources: 0 });

  const complete = await knowledge.retrieve("complete supporting excerpt", 4);
  const completeSource = complete.sources.find((source) => source.path === "README.md")!;
  assert.equal(completeSource.excerptKind, "complete");
  assert.ok(completeSource.excerpt.endsWith(`${completeTail}.`));
  assert.ok(complete.context.includes(`<untrusted_source>\n${completeSource.excerpt}\n</untrusted_source>`));
  record("complete-supporting-excerpt", "PASS", { chars: completeSource.excerpt.length, tail: completeTail, excerptKind: completeSource.excerptKind });

  capacity = 2_500;
  const history: ContextMessage[] = Array.from({ length: 12 }, (_, index) => ({
    id: `history-${index}`,
    role: index % 2 ? "assistant" as const : "user" as const,
    content: `Historical turn ${index}. ${"conversation-filler ".repeat(28)}`,
  }));
  history.push({ id: "budget-query", role: "user", content: "Show the complete supporting excerpt." });
  const budget = await request("Show the complete supporting excerpt.", { messages: history });
  assert.equal(budget.response.status, 200);
  assert.equal(budget.response.body.context.compactionCount, 1);
  assert.ok(budget.prompt.slice(1).length < history.length);
  assert.match(budget.prompt[0]?.content ?? "", /DERIVED CONVERSATION COMPACTION/);
  assert.match(budget.prompt[0]?.content ?? "", /history-0/);
  assert.match(budget.prompt[0]?.content ?? "", new RegExp(completeTail));
  assert.ok(budget.prompt[0]?.content.includes(completeSource.excerpt));
  assert.equal(budget.prompt.at(-1)?.content, "Show the complete supporting excerpt.");
  record("context-budget-trimming", "PASS", {
    compactionCount: budget.response.body.context.compactionCount,
    compactedTokenAmount: budget.response.body.context.compactedTokenAmount,
    rawMessagesRetained: budget.prompt.slice(1).length,
    sourceMessages: history.length,
    omittedTurnsCoveredByDerivedProvenance: true,
    completeKnowledgeExcerptRetained: true,
    newestOwnerTurnRetained: true,
  });

  assert.equal(results.length, 12);
});


test("QK indexed incident corpus uses production admission and excludes unlinked history", async () => {
  const index = [
    "# zeroOS Incident Register", "", "Legacy history: [legacy](incidents/legacy.md).", "",
    "## Ongoing", "| ID | Engineering status | Summary | Incident file |", "| --- | --- | --- | --- |",
    "| S01 | PARKED | Startup | [S01](incidents/ongoing/S01.md) |", "",
    "## Fixed", "| ID | Engineering status | Qualification note | Summary | Incident file |", "| --- | --- | --- | --- | --- |",
    "| A-08 | FIXED | Pending | Fixture | [A-08](incidents/fixed/A-08.md) |", "",
  ].join("\n");
  for (const relativePath of approvedManifest) await write(relativePath, `# Approved\n\nUnchanged approved root ${relativePath}.\n`);
  await write("docs/INCIDENTS.md", index);
  const details = ["docs/incidents/ongoing/S01.md", "docs/incidents/fixed/A-08.md", "docs/incidents/legacy.md"];
  for (const relativePath of details) await write(relativePath, `# Historical evidence\n\nQualamethyst detailed incident history at ${relativePath}.\n`);
  await write("docs/incidents/ongoing/UNLINKED.md", "# Forbidden\n\nQualunlinked evidence must never become a source.\n");
  await knowledge.syncProjectKnowledge();
  const sources = (await knowledge.listSources()).sources.filter((source) => source.sourceType === "project");
  assert.deepEqual(sources.map((source) => source.relativePath).sort(), [...approvedManifest, ...details].sort());
  assert.equal((await knowledge.retrieve("qualamethyst")).sources.length, 3);
  assert.equal((await knowledge.retrieve("qualunlinked")).sources.length, 0);
  const repeat = await knowledge.syncProjectKnowledge();
  assert.equal(repeat.changed, 0);
  await fs.unlink(path.join(projectRoot, details[0]));
  await assert.rejects(knowledge.syncProjectKnowledge(), knowledge.KnowledgeUnavailableError);
  console.log("QK_INCIDENT_ADMISSION PASS: linked ongoing/fixed/legacy, detailed retrieval, exclusion, rebuild and missing-source reporting");
});

test.after(async () => {
  await knowledge.flushKnowledgeWrites();
  if (previousProjectRoot === undefined) delete process.env.ZEROOS_PROJECT_KNOWLEDGE_ROOT;
  else process.env.ZEROOS_PROJECT_KNOWLEDGE_ROOT = previousProjectRoot;
  await fs.rm(root, { recursive: true, force: true });
});
