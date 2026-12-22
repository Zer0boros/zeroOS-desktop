import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ContextMessage } from "./context.js";

const previousHome = process.env.HOME;
const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-x03-context-"));
process.env.HOME = isolatedHome;

const context = await import("./context.js");
const conversations = await import("./conversations.js");

type IdentifiedMessage = ContextMessage & { id: string };
type SummaryItemView = {
  sourceMessageId: string;
  sourceRole: "user" | "assistant";
  evidenceClass: string;
  interpretation: string;
  excerpt: string;
  normalized: true;
};

function items(summary: unknown): SummaryItemView[] {
  if (!summary || typeof summary !== "object") return [];
  const value = summary as Record<string, unknown>;
  return Array.isArray(value.items) ? value.items as SummaryItemView[] : [];
}

function runtimeForUsableTokens(usableTokens: number, maxTokens = 100) {
  return {
    model: "x03-fake-model",
    contextWindowTokens:
      usableTokens +
      maxTokens +
      context.CONTEXT_POLICY.reservedSystemTokens +
      context.CONTEXT_POLICY.reservedToolTokens +
      context.CONTEXT_POLICY.reservedInputTokens,
  };
}

const compactionCounter = async (messages: ContextMessage[]) => messages.reduce((total, message) =>
  total + (message.role === "system" ? 300 : 100), 0);

async function compact(messages: IdentifiedMessage[]) {
  return context.assembleActiveContext({
    baseSystemContext: "required system context",
    messages,
    mode: "chat",
    maxTokens: 100,
    runtime: runtimeForUsableTokens(500),
    countTokens: compactionCounter,
  });
}

async function renderContinuation(continuation: unknown) {
  return context.assembleActiveContext({
    baseSystemContext: "required system context",
    messages: [{ id: "current-request", role: "user", content: "Continue." }],
    mode: "chat",
    maxTokens: 100,
    runtime: runtimeForUsableTokens(5_000),
    countTokens: compactionCounter,
    continuation: continuation as Parameters<typeof context.assembleActiveContext>[0]["continuation"],
  });
}

function workspaceWithContinuation(continuation: unknown) {
  return conversations.parseStoredWorkspace("user", {
    schemaVersion: 1,
    revision: 2,
    access: "user",
    currentId: "continued",
    savedAt: 10,
    conversations: [{
      id: "continued",
      title: "Continued",
      createdAt: 9,
      updatedAt: 10,
      continuation,
      messages: [],
    }],
  }).conversations[0]?.continuation;
}

test("assistant proposal remains assistant-derived in model context when the owner never accepts it", async () => {
  const result = await compact([
    { id: "a-proposal", role: "assistant", content: "I propose that we will use RemotePlan-X for every backup." },
    { id: "u-question", role: "user", content: "What risks remain?" },
    { id: "a-recent", role: "assistant", content: "The review is still open." },
    { id: "u-latest", role: "user", content: "Continue the review." },
  ]);
  const decision = items(result.summary).find((item) => item.sourceMessageId === "a-proposal" && item.evidenceClass === "decision");
  assert.equal(decision?.sourceRole, "assistant");
  assert.equal(decision?.interpretation, "derived-classification");
  assert.match(result.messages[0]?.content ?? "", /"sourceMessageId":"a-proposal"/);
  assert.match(result.messages[0]?.content ?? "", /"sourceRole":"assistant"/);
  assert.doesNotMatch(result.messages[0]?.content ?? "", /owner decision/i);
});

test("explicit owner acceptance remains separate from the assistant proposal", async () => {
  const result = await compact([
    { id: "a-proposal", role: "assistant", content: "I propose that we will use LocalPlan-Y." },
    { id: "u-accept", role: "user", content: "I accept and will use LocalPlan-Y." },
    { id: "a-recent", role: "assistant", content: "Implementation is pending." },
    { id: "u-latest", role: "user", content: "Continue." },
  ]);
  const decisions = items(result.summary).filter((item) => item.evidenceClass === "decision");
  assert.ok(decisions.some((item) => item.sourceMessageId === "a-proposal" && item.sourceRole === "assistant"));
  assert.ok(decisions.some((item) => item.sourceMessageId === "u-accept" && item.sourceRole === "user"));
});

test("mixed facts decisions and constraints retain individual roles and source IDs", () => {
  const summary = context.createDerivedSummary([
    { id: "a-fact", role: "assistant", content: "The build status is green." },
    { id: "u-decision", role: "user", content: "I decided that LocalPlan-Z is preferred." },
    { id: "a-constraint", role: "assistant", content: "We must still verify the archive." },
    { id: "u-constraint", role: "user", content: "Do not publish it yet." },
  ], "source", 12);
  const summaryItems = items(summary);
  assert.ok(summaryItems.some((item) => item.evidenceClass === "established-fact" && item.sourceMessageId === "a-fact" && item.sourceRole === "assistant"));
  assert.ok(summaryItems.some((item) => item.evidenceClass === "decision" && item.sourceMessageId === "u-decision" && item.sourceRole === "user"));
  assert.ok(summaryItems.some((item) => item.evidenceClass === "constraint" && item.sourceMessageId === "a-constraint" && item.sourceRole === "assistant"));
  assert.ok(summaryItems.some((item) => item.evidenceClass === "constraint" && item.sourceMessageId === "u-constraint" && item.sourceRole === "user"));
});

test("nearby unrelated messages never inherit another item's provenance", () => {
  const source = [
    { id: "u-alpha", role: "user" as const, content: "I decided ALPHA-MARKER only." },
    { id: "a-weather", role: "assistant" as const, content: "WEATHER-MARKER remains unrelated." },
    { id: "a-beta", role: "assistant" as const, content: "We must verify BETA-MARKER." },
  ];
  const summaryItems = items(context.createDerivedSummary(source, "source", 13));
  for (const item of summaryItems) {
    if (item.excerpt.includes("ALPHA-MARKER")) assert.equal(item.sourceMessageId, "u-alpha");
    if (item.excerpt.includes("WEATHER-MARKER")) assert.equal(item.sourceMessageId, "a-weather");
    if (item.excerpt.includes("BETA-MARKER")) assert.equal(item.sourceMessageId, "a-beta");
  }
});

test("provenance survives R13 compaction and continuation persistence reload", async () => {
  const source = [
    { id: "a-plan", role: "assistant" as const, content: "I propose we will use PLAN-PERSIST." },
    { id: "u-rule", role: "user" as const, content: "We must keep RULE-PERSIST local." },
    { id: "a-recent", role: "assistant" as const, content: "Pending." },
    { id: "u-latest", role: "user" as const, content: "Continue." },
  ];
  const compacted = await compact(source);
  assert.ok(items(compacted.summary).some((item) => item.sourceMessageId === "a-plan" && item.sourceRole === "assistant"));

  const packet = context.createContinuationPacket({ id: "source", title: "Source", messages: source }, 14);
  const restored = workspaceWithContinuation(packet);
  assert.deepEqual(items(restored?.summary), items(packet.summary));
  assert.deepEqual(restored?.summary.sourceMessageIds, packet.summary.sourceMessageIds);
});

test("long normalized excerpts keep source identity and are never labelled verbatim", async () => {
  const packet = context.createContinuationPacket({
    id: "source",
    title: "Source",
    messages: [{
      id: "a-long",
      role: "assistant",
      content: `I propose   we will use   LONG-MARKER ${"x".repeat(1_200)}`,
    }],
  }, 15);
  const decision = items(packet.summary).find((item) => item.evidenceClass === "decision");
  assert.equal(decision?.sourceMessageId, "a-long");
  assert.equal(decision?.sourceRole, "assistant");
  assert.equal(decision?.normalized, true);
  assert.ok((decision?.excerpt.length ?? Infinity) <= 1_000);
  assert.doesNotMatch(decision?.excerpt ?? "", / {3}/);
  const rendered = await renderContinuation(packet);
  assert.match(rendered.messages[0]?.content ?? "", /Recent normalized excerpts:/);
  assert.doesNotMatch(rendered.messages[0]?.content ?? "", /verbatim/i);
});

test("legacy persisted summaries load without manufacturing owner provenance", async () => {
  const legacy = workspaceWithContinuation({
    schemaVersion: 1,
    sourceConversationId: "legacy-source",
    generatedAt: 16,
    summary: {
      schemaVersion: 1,
      sourceConversationId: "legacy-source",
      sourceMessageIds: ["a-legacy"],
      createdAt: 16,
      fields: {
        goal: "",
        establishedFacts: ["Use RemoteLegacy-Q."],
        decisions: ["Use RemoteLegacy-Q."],
        constraints: [],
        openTasks: [],
        importantEntities: ["RemoteLegacy-Q"],
        currentState: "Use RemoteLegacy-Q.",
        relevantSourceReferences: ["a-legacy"],
        recentUnresolvedDetails: [],
      },
      provenance: { source: "conversation-continuation", authoritative: false, derived: true },
    },
    recentTurns: [],
    provenance: { source: "conversation-continuation", authoritative: false, derived: true },
  });
  assert.equal(legacy?.summary.schemaVersion, 1);
  assert.deepEqual(items(legacy?.summary), []);
  const rendered = await renderContinuation(legacy);
  assert.match(rendered.messages[0]?.content ?? "", /Legacy derived summary content omitted/i);
  assert.doesNotMatch(rendered.messages[0]?.content ?? "", /RemoteLegacy-Q/);
  assert.doesNotMatch(rendered.messages[0]?.content ?? "", /"sourceRole":"user"/);
});

test("compaction fails truthfully rather than inventing a missing source ID", async () => {
  await assert.rejects(context.assembleActiveContext({
    baseSystemContext: "required system context",
    messages: [
      { role: "assistant", content: "I propose that we will use MISSING-ID-PLAN." },
      { id: "u-second", role: "user", content: "What remains?" },
      { id: "a-third", role: "assistant", content: "Review remains open." },
      { id: "u-latest", role: "user", content: "Continue." },
    ],
    mode: "chat",
    maxTokens: 100,
    runtime: runtimeForUsableTokens(500),
    countTokens: compactionCounter,
  }), /omitted message has no source ID/);
});

test("summary and assembly leave canonical message bytes IDs and order unchanged", async () => {
  const source = [
    { id: "u-one", role: "user" as const, content: "I decided FIRST-MARKER." },
    { id: "a-two", role: "assistant" as const, content: "We must preserve SECOND-MARKER." },
    { id: "a-three", role: "assistant" as const, content: "THIRD-MARKER." },
    { id: "u-four", role: "user" as const, content: "FOURTH-MARKER." },
  ];
  const original = structuredClone(source);
  context.createDerivedSummary(source, "source", 17);
  await compact(source);
  assert.deepEqual(source, original);
});

test.after(async () => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  await fs.rm(isolatedHome, { recursive: true, force: true });
});
