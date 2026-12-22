// QS qualification: production Semantic Recall routing with disposable data and fake embeddings only.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

const previous = {
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
  XDG_DATA_HOME: process.env.XDG_DATA_HOME,
  ZEROOS_RECALL_EMBEDDING_MODEL_DIR: process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR,
};
const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "zeroos-qs-"));
process.env.HOME = root;
process.env.TMPDIR = root;
process.env.XDG_CONFIG_HOME = path.join(root, "config");
process.env.XDG_CACHE_HOME = path.join(root, "cache");
process.env.XDG_DATA_HOME = path.join(root, "data");
process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = path.join(root, "ZeroOS", "models", "recall", "synthetic-model");

type Access = "user" | "advanced" | "admin";
type Conversation = {
  id: string;
  title: string;
  projectId?: string;
  messages: Array<{ id: string; role: "user" | "assistant"; content: string; createdAt: number }>;
};
type EmbedResponse = { id: number; ok: true; vectors: number[][]; dimension: number; embeddingDurationMs: number };

function unit(dimension: number): number[] {
  const vector = Array<number>(384).fill(0);
  vector[dimension] = 1;
  return vector;
}

function atSimilarity(dimension: number, similarity: number, remainderDimension: number): number[] {
  const vector = Array<number>(384).fill(0);
  vector[dimension] = similarity;
  vector[remainderDimension] = Math.sqrt(1 - similarity * similarity);
  return vector;
}

// 205 S6: every synthetic score is placed relative to the single floor constant (semanticRecall.ts), never a copied number.
const floorScore = () => semantic.SEMANTIC_RELEVANCE_FLOOR;
const belowFloorScore = () => floorScore() - 0.01;
const justUnderFloorScore = () => floorScore() - 0.001;
const aboveFloorScore = (share: number) => floorScore() + (1 - floorScore()) * share;

function fakeVector(text: string): number[] {
  const value = text.toLowerCase();
  if (value.includes("scarlet contingency") || value.includes("laboratory computer")) return unit(0);
  if (value.includes("hybrid-8787")) return unit(1);
  if (value.includes("violet zeppelin")) return unit(2);
  if (value.includes("rainfall near the harbor")) return atSimilarity(2, belowFloorScore(), 20);
  if (value.includes("marginal criterion")) return unit(3);
  if (value.includes("rests at the acceptance edge")) return atSimilarity(3, floorScore(), 21);
  if (value.includes("just outside acceptance")) return atSimilarity(3, justUnderFloorScore(), 22);
  if (value.includes("remote lab")) return unit(4);
  if (value.includes("distant observatory")) return unit(4);
  if (value.includes("weaker-semantic boundary")) return atSimilarity(4, aboveFloorScore(0.4), 23);
  if (value.includes("lunar safeguard")) return unit(6);
  if (value.includes("moonlit archive")) return atSimilarity(6, aboveFloorScore(0.55), 24);
  if (value.includes("starlit store")) return atSimilarity(6, aboveFloorScore(0.25), 25);
  return unit(383);
}

class FakeSemanticChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly requests: Array<{ id: number; texts: string[]; command?: string }> = [];
  exitCode: number | null = null;
  readonly stdin = new Writable({
    write: (chunk, _encoding, done) => {
      const request = JSON.parse(String(chunk)) as { id: number; texts: string[]; command?: string };
      if (request.command === "ready") {
        done();
        queueMicrotask(() => this.stdout.write(JSON.stringify({ id: request.id, ok: true, ready: true, dimension: 384, maxTokens: semantic.SEMANTIC_MODEL_METADATA.maxSeqLength, encoder: semantic.SEMANTIC_MODEL_METADATA.encoder, vectors: [], embeddingDurationMs: 0 }) + "\n"));
        return;
      }
      this.requests.push(request);
      done();
      queueMicrotask(() => {
        const response: EmbedResponse = {
          id: request.id,
          ok: true,
          vectors: request.texts.map(fakeVector),
          dimension: 384,
          embeddingDurationMs: 0,
        };
        this.stdout.write(`${JSON.stringify(response)}\n`);
      });
    },
  });

  kill(): boolean {
    if (this.exitCode !== null) return true;
    this.exitCode = 0;
    queueMicrotask(() => this.emit("exit", 0, "SIGTERM"));
    return true;
  }
}

const semantic = await import("../server/semanticRecall.js");
const recall = await import("../server/conversationRecall.js");
const { ordinaryOperations } = await import("../server/ordinaryOperations.js");

let modelPresent = false;
const children: FakeSemanticChild[] = [];
const dependencyProbes: string[] = [];
semantic.setSemanticRecallTestHooksForTests({
  existsSync: (candidate) => {
    const resolved = path.resolve(candidate instanceof URL ? candidate.pathname : Buffer.isBuffer(candidate) ? candidate.toString() : String(candidate));
    dependencyProbes.push(resolved);
    assert.ok(resolved === root || resolved.startsWith(`${root}${path.sep}`), `unexpected dependency probe: ${resolved}`);
    return false;
  },
  modelAvailability: async () => modelPresent
    ? { available: true, executionIdentity: "a".repeat(64) }
    : { available: false, reason: "Synthetic qualification keeps the installed model unavailable." },
  spawn: (() => {
    const child = new FakeSemanticChild();
    children.push(child);
    return child as unknown as ChildProcessWithoutNullStreams;
  }),
});

const results: Array<Record<string, unknown>> = [];
function record(caseName: string, status: "PASS" | "UNVERIFIED", evidence: Record<string, unknown>): void {
  const result = { case: caseName, status, ...evidence };
  results.push(result);
  console.log(`QS_RESULT ${JSON.stringify(result)}`);
}

function canonical(result: any): Record<string, unknown> {
  return {
    resultId: result.resultId,
    conversationId: result.conversationId,
    matchedMessageId: result.matchedMessageId,
    sourceMessageIds: result.sourceMessageIds,
    role: result.role,
    access: result.access,
    projectId: result.projectId,
    matchType: result.matchType,
    lexicalScore: result.lexicalScore,
    semanticSimilarity: result.semanticSimilarity,
  };
}

const lexical: Conversation = {
  id: "qs-lexical-conversation",
  title: "QS lexical evidence",
  messages: [{
    id: "qs-lexical-message",
    role: "user",
    content: "The exact fallback routing token is LEXICAL-8787.",
    createdAt: 1_000,
  }],
};

const semanticOnly: Conversation = {
  id: "qs-semantic-conversation",
  title: "QS semantic evidence",
  messages: [{
    id: "qs-semantic-message",
    role: "user",
    content: "A scarlet contingency keeps the research workstation isolated.",
    createdAt: 2_000,
  }],
};

const hybrid: Conversation = {
  id: "qs-hybrid-conversation",
  title: "QS hybrid evidence",
  messages: [{
    id: "qs-hybrid-message",
    role: "user",
    content: "The exact combined routing token is HYBRID-8787.",
    createdAt: 3_000,
  }],
};

const belowFloor: Conversation = {
  id: "qs-below-floor-conversation",
  title: "QS below-floor candidate",
  messages: [{
    id: "qs-below-floor-message",
    role: "user",
    content: "A mundane note discusses rainfall near the harbor.",
    createdAt: 4_000,
  }],
};

const thresholdFloor: Conversation = {
  id: "qs-floor-conversation",
  title: "QS relevance floor candidate",
  messages: [{
    id: "qs-floor-message",
    role: "user",
    content: "The measured boundary candidate rests at the acceptance edge.",
    createdAt: 5_000,
  }],
};

const thresholdBelow: Conversation = {
  id: "qs-under-floor-conversation",
  title: "QS under-floor candidate",
  messages: [{
    id: "qs-under-floor-message",
    role: "user",
    content: "The nearby boundary candidate remains just outside acceptance.",
    createdAt: 5_001,
  }],
};

const outOfScope: Conversation = {
  id: "qs-out-of-scope-conversation",
  title: "QS project distractor",
  projectId: "qs-other-project",
  messages: [{
    id: "qs-out-of-scope-message",
    role: "user",
    content: "An unrelated decoy describes the distant observatory.",
    createdAt: 6_000,
  }],
};

const inScope: Conversation = {
  id: "qs-in-scope-conversation",
  title: "QS project evidence",
  projectId: "qs-target-project",
  messages: [{
    id: "qs-in-scope-message",
    role: "user",
    content: "The weaker-semantic boundary decision remains canonical.",
    createdAt: 6_001,
  }],
};

const ownerUser: Conversation = {
  id: "qs-owner-user-conversation",
  title: "QS owner role evidence",
  messages: [
    {
      id: "qs-owner-user-message",
      role: "user",
      content: "My selected containment rule keeps the moonlit archive isolated.",
      createdAt: 7_000,
    },
    {
      id: "qs-owner-assistant-message",
      role: "assistant",
      content: "The assistant previously proposed a lunar safeguard.",
      createdAt: 7_001,
    },
  ],
};

const ownerAdmin: Conversation = {
  id: "qs-owner-admin-conversation",
  title: "QS admin owner evidence",
  messages: [{
    id: "qs-owner-admin-message",
    role: "user",
    content: "My admin-view choice keeps the starlit store isolated.",
    createdAt: 7_002,
  }],
};

test("QS qualifies Semantic Recall contribution boundaries without a real model", async () => {
  semantic.openSemanticAdmission();
  ordinaryOperations.open("off");

  await recall.rebuildIndex("user", [lexical]);
  const lexicalResult = await recall.search("user", [lexical], "What did I previously say about LEXICAL-8787?", { limit: 1 });
  assert.equal(lexicalResult.results[0]?.matchType, "text");
  assert.equal(lexicalResult.results[0]?.matchedMessageId, "qs-lexical-message");
  assert.equal(lexicalResult.metrics.semanticAvailable, false);
  record("lexical-only", "PASS", {
    returned: canonical(lexicalResult.results[0]),
    metrics: lexicalResult.metrics,
    rejectedCandidates: [],
  });

  modelPresent = true;
  const userConversations = [
    lexical,
    semanticOnly,
    hybrid,
    belowFloor,
    thresholdFloor,
    thresholdBelow,
    outOfScope,
    inScope,
    ownerUser,
  ];
  const workspaces = [
    { access: "user" as Access, conversations: userConversations },
    { access: "admin" as Access, conversations: [ownerAdmin] },
  ];
  await recall.rebuildIndex("user", userConversations);
  await recall.rebuildIndex("admin", [ownerAdmin]);

  const semanticQuery = "What was my rule for separating the laboratory computer?";
  const semanticResult = await recall.search("user", userConversations, semanticQuery, { limit: 1 });
  assert.equal(semanticResult.results[0]?.matchedMessageId, "qs-semantic-message");
  assert.equal(semanticResult.results[0]?.matchType, "semantic");
  assert.equal(semanticResult.results[0]?.lexicalScore, undefined);
  assert.equal(semanticResult.results[0]?.semanticSimilarity, 1);
  record("semantic-only-routing", "PASS", {
    returned: canonical(semanticResult.results[0]),
    metrics: semanticResult.metrics,
    lexicalOverlap: false,
    proofLimit: "Fake vectors prove routing and source selection only.",
  });

  const hybridResult = await recall.search("user", userConversations, "What did I previously say about HYBRID-8787?", { limit: 1 });
  assert.equal(hybridResult.results[0]?.matchedMessageId, "qs-hybrid-message");
  assert.equal(hybridResult.results[0]?.matchType, "hybrid");
  assert.ok((hybridResult.results[0]?.lexicalScore ?? 0) > 0);
  assert.equal(hybridResult.results[0]?.semanticSimilarity, 1);
  record("hybrid", "PASS", {
    returned: canonical(hybridResult.results[0]),
    metrics: hybridResult.metrics,
  });

  const missQuery = "What did I decide about the violet zeppelin?";
  const rawMiss = await semantic.search("user", missQuery);
  const rejectedMiss = rawMiss.hits.find((hit) => hit.messageId === "qs-below-floor-message");
  assert.equal(rejectedMiss?.similarity, belowFloorScore());
  const missResult = await recall.search("user", userConversations, missQuery);
  assert.deepEqual(missResult.results, []);
  assert.equal(missResult.metrics.semanticQualifiedCandidates, 0);
  record("true-miss", "PASS", {
    returned: [],
    metrics: missResult.metrics,
    rejectedCandidates: [{
      conversationId: "qs-below-floor-conversation",
      messageId: "qs-below-floor-message",
      similarity: rejectedMiss?.similarity,
      reason: "below semantic relevance floor",
    }],
  });

  const thresholdQuery = "How was the marginal criterion described?";
  const rawThreshold = await semantic.search("user", thresholdQuery);
  const atFloor = rawThreshold.hits.find((hit) => hit.messageId === "qs-floor-message");
  const underFloor = rawThreshold.hits.find((hit) => hit.messageId === "qs-under-floor-message");
  assert.equal(atFloor?.similarity, semantic.SEMANTIC_RELEVANCE_FLOOR);
  assert.equal(underFloor?.similarity, justUnderFloorScore());
  const thresholdResult = await recall.search("user", userConversations, thresholdQuery, { limit: 4 });
  assert.deepEqual(thresholdResult.results.map((result) => result.matchedMessageId), ["qs-floor-message"]);
  record("threshold-effects", "PASS", {
    relevanceFloor: semantic.SEMANTIC_RELEVANCE_FLOOR,
    admitted: { conversationId: "qs-floor-conversation", messageId: "qs-floor-message", similarity: atFloor?.similarity },
    rejectedCandidates: [{ conversationId: "qs-under-floor-conversation", messageId: "qs-under-floor-message", similarity: underFloor?.similarity, reason: "below semantic relevance floor" }],
    returned: thresholdResult.results.map(canonical),
  });

  const scopeQuery = "What was the containment policy for the remote lab?";
  const rawScope = await semantic.search("user", scopeQuery);
  const rawDistractor = rawScope.hits.find((hit) => hit.messageId === "qs-out-of-scope-message");
  assert.equal(rawDistractor?.similarity, 1);
  const scopedResult = await recall.search("user", userConversations, scopeQuery, {
    scope: "project",
    projectId: "qs-target-project",
    limit: 1,
  });
  assert.equal(scopedResult.results[0]?.matchedMessageId, "qs-in-scope-message");
  assert.equal(scopedResult.results[0]?.semanticSimilarity, aboveFloorScore(0.4));
  assert.equal(scopedResult.results.some((result) => result.matchedMessageId === "qs-out-of-scope-message"), false);
  record("out-of-scope-distractor", "PASS", {
    scope: { type: "project", projectId: "qs-target-project" },
    returned: canonical(scopedResult.results[0]),
    metrics: scopedResult.metrics,
    rejectedCandidates: [{
      conversationId: "qs-out-of-scope-conversation",
      messageId: "qs-out-of-scope-message",
      projectId: "qs-other-project",
      unscopedSimilarity: rawDistractor?.similarity,
      reason: "canonical project scope mismatch before semantic top-K",
    }],
  });

  const ownerQuery = "What did I previously decide about the lunar safeguard?";
  const rawOwner = await semantic.search("user", ownerQuery);
  const assistantHit = rawOwner.hits.find((hit) => hit.messageId === "qs-owner-assistant-message");
  assert.equal(assistantHit?.similarity, 1);
  const accessLimited = await recall.search("user", userConversations, ownerQuery, { scope: "all", limit: 4 });
  assert.deepEqual(accessLimited.results.map((result) => result.matchedMessageId), ["qs-owner-user-message"]);
  assert.ok(accessLimited.results.every((result) => result.access === "user" && result.role === "user"));
  const ownerResult = await recall.search("user", userConversations, ownerQuery, { scope: "all", limit: 4, workspaces });
  assert.deepEqual(ownerResult.results.map((result) => result.matchedMessageId).sort(), ["qs-owner-admin-message", "qs-owner-user-message"]);
  assert.deepEqual(ownerResult.results.map((result) => result.access).sort(), ["admin", "user"]);
  assert.ok(ownerResult.results.every((result) => result.role === "user"));
  const fetched = recall.fetchPassages(
    userConversations,
    ownerResult.results.map((result) => ({
      conversationId: result.conversationId,
      messageIds: result.sourceMessageIds,
      matchedMessageId: result.matchedMessageId,
      access: result.access,
    })),
    workspaces,
  );
  const context = recall.buildRecallContext(fetched.passages);
  assert.match(context, /SOURCE TYPE: CONVERSATION_RECALL/);
  assert.match(context, /conversation_id: qs-owner-user-conversation/);
  assert.match(context, /conversation_id: qs-owner-admin-conversation/);
  assert.match(context, /access: user access view/);
  assert.match(context, /access: admin access view/);
  assert.doesNotMatch(context, /qs-owner-assistant-message/);
  record("strict-owner-access-role", "PASS", {
    accessLimited: accessLimited.results.map(canonical),
    allAuthorizedAccessViews: ownerResult.results.map(canonical),
    provenance: fetched.passages.map((passage) => ({
      conversationId: passage.conversationId,
      matchedMessageId: passage.matchedMessageId,
      messageIds: passage.messages.map((message) => message.id),
      roles: passage.messages.map((message) => message.role),
      access: passage.access,
    })),
    rejectedCandidates: [{
      conversationId: "qs-owner-user-conversation",
      messageId: "qs-owner-assistant-message",
      role: "assistant",
      similarity: assistantHit?.similarity,
      reason: "strict owner-statement role gate",
    }],
  });

  record("real-model-semantic-only-contribution", "UNVERIFIED", {
    pinnedModel: semantic.SEMANTIC_MODEL_METADATA,
    relevanceFloor: semantic.SEMANTIC_RELEVANCE_FLOOR,
    historicalEvidence: {
      originalClaim: "The initial E3 test conditionally claimed a semantic-only Windows result when installed assets were present.",
      laterRecordedScore: 0.409,
      thresholdEffect: `0.409 was measured with the old Recall model and was below that model's relevance floor; the current floor is ${semantic.SEMANTIC_RELEVANCE_FLOOR} (205 S6).`,
      retainedRawModelEvidence: false,
    },
    fakeEmbeddingLimit: "Synthetic scores do not establish real semantic quality.",
  });

  assert.ok(semantic.SEMANTIC_RELEVANCE_FLOOR > 0 && semantic.SEMANTIC_RELEVANCE_FLOOR < 1);
  assert.equal(results.length, 8);
  assert.equal(results.filter((result) => result.status === "PASS").length, 7);
  assert.equal(results.filter((result) => result.status === "UNVERIFIED").length, 1);
  assert.ok(children.length > 0);
  assert.deepEqual(dependencyProbes.every((probe) => probe === root || probe.startsWith(`${root}${path.sep}`)), true);
});

test.after(async () => {
  await recall.flushRecallWrites();
  await semantic.shutdownSemanticRuntime();
  semantic.setSemanticRecallTestHooksForTests();
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await fs.rm(root, { recursive: true, force: true });
});
