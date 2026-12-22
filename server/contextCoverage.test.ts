import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ContextMessage } from "./context.js";

const previousHome = process.env.HOME;
const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-r13-context-"));
process.env.HOME = isolatedHome;

const context = await import("./context.js");
const conversations = await import("./conversations.js");

type Message = ContextMessage & { id: string };

function markedMessages(count: number, prefix = "m"): Message[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${String(index).padStart(2, "0")}`,
    role: index % 2 === 0 ? "user" as const : "assistant" as const,
    content: `MARKER ${prefix}-${String(index).padStart(2, "0")} ${"content ".repeat(8)}`,
  }));
}

function runtimeForUsableTokens(usableTokens: number, maxTokens: number) {
  return {
    model: "r13-fake-model",
    contextWindowTokens:
      usableTokens +
      maxTokens +
      context.CONTEXT_POLICY.reservedSystemTokens +
      context.CONTEXT_POLICY.reservedToolTokens +
      context.CONTEXT_POLICY.reservedInputTokens,
  };
}

function weightedCounter(options: { baseSystem: number; compactedSystem: number; message: number }) {
  const calls: ContextMessage[][] = [];
  return {
    calls,
    count: async (messages: ContextMessage[]) => {
      calls.push(structuredClone(messages));
      return messages.reduce((total, message) => total + (
        message.role === "system"
          ? message.content.includes("DERIVED CONVERSATION COMPACTION")
            ? options.compactedSystem
            : options.baseSystem
          : options.message
      ), 0);
    },
  };
}

function assertExactPartition(
  canonical: Message[],
  result: Awaited<ReturnType<typeof context.assembleActiveContext>>,
): void {
  const retained = result.messages.slice(1);
  const omittedCount = canonical.length - retained.length;
  const omitted = canonical.slice(0, omittedCount);
  assert.deepEqual(result.summary?.sourceMessageIds ?? [], omitted.map((message) => message.id));
  assert.deepEqual(retained, canonical.slice(omittedCount));
  assert.deepEqual(
    [...(result.summary?.sourceMessageIds ?? []), ...retained.map((message) => message.id)],
    canonical.map((message) => message.id),
  );
  assert.equal(new Set([
    ...(result.summary?.sourceMessageIds ?? []),
    ...retained.map((message) => message.id),
  ]).size, canonical.length);
}

test("repeated reduction expands summary coverage through the final retained boundary", async () => {
  const messages = markedMessages(10);
  const original = structuredClone(messages);
  const counter = weightedCounter({ baseSystem: 450, compactedSystem: 700, message: 100 });
  const result = await context.assembleActiveContext({
    baseSystemContext: "required system and retrieval context",
    messages,
    mode: "chat",
    maxTokens: 100,
    runtime: runtimeForUsableTokens(1_000, 100),
    countTokens: counter.count,
  });

  assert.ok(counter.calls.filter((call) => call[0]?.content.includes("DERIVED CONVERSATION COMPACTION")).length >= 2);
  assert.deepEqual(result.messages.slice(1).map((message) => message.id), ["m-08", "m-09"]);
  assertExactPartition(messages, result);
  assert.deepEqual(messages, original);
  assert.equal(result.summary?.provenance.authoritative, false);
  assert.equal(result.summary?.provenance.derived, true);
});

test("larger system and retrieval context expands coverage when the retained boundary moves", async () => {
  const messages = markedMessages(10);
  const firstCounter = weightedCounter({ baseSystem: 100, compactedSystem: 300, message: 100 });
  const first = await context.assembleActiveContext({
    baseSystemContext: "small system context",
    messages,
    mode: "chat",
    maxTokens: 100,
    runtime: runtimeForUsableTokens(1_000, 100),
    countTokens: firstCounter.count,
  });
  const secondCounter = weightedCounter({ baseSystem: 450, compactedSystem: 700, message: 100 });
  const second = await context.assembleActiveContext({
    baseSystemContext: `larger system and retrieval context ${"retrieval ".repeat(100)}`,
    messages,
    mode: "chat",
    maxTokens: 100,
    runtime: runtimeForUsableTokens(1_000, 100),
    countTokens: secondCounter.count,
  });

  assert.deepEqual(first.summary?.sourceMessageIds, messages.slice(0, 5).map((message) => message.id));
  assert.deepEqual(second.summary?.sourceMessageIds, messages.slice(0, 8).map((message) => message.id));
  assert.deepEqual(second.summary?.sourceMessageIds.slice(0, 5), first.summary?.sourceMessageIds);
  assertExactPartition(messages, first);
  assertExactPartition(messages, second);
});

test("output reserve and usable input variations never create an uncovered gap", async () => {
  const messages = markedMessages(12, "budget");
  for (const scenario of [
    { usable: 800, maxTokens: 128 },
    { usable: 568, maxTokens: 512 },
  ]) {
    const counter = weightedCounter({ baseSystem: 100, compactedSystem: 250, message: 80 });
    const result = await context.assembleActiveContext({
      baseSystemContext: "required system context",
      messages,
      mode: "reasoning",
      maxTokens: scenario.maxTokens,
      runtime: runtimeForUsableTokens(scenario.usable, scenario.maxTokens),
      countTokens: counter.count,
    });
    assertExactPartition(messages, result);
    assert.ok((result.metrics.contextTokensUsed ?? Infinity) <= scenario.usable);
  }
});

test("the retained boundary represents each canonical message exactly once", async () => {
  const messages = markedMessages(6, "boundary");
  const counter = weightedCounter({ baseSystem: 100, compactedSystem: 200, message: 100 });
  const result = await context.assembleActiveContext({
    baseSystemContext: "required system context",
    messages,
    mode: "chat",
    maxTokens: 100,
    runtime: runtimeForUsableTokens(700, 100),
    countTokens: counter.count,
  });
  assert.deepEqual(result.summary?.sourceMessageIds, ["boundary-00", "boundary-01", "boundary-02"]);
  assert.deepEqual(result.messages.slice(1).map((message) => message.id), ["boundary-03", "boundary-04", "boundary-05"]);
  assertExactPartition(messages, result);
});

test("empty and short conversations retain their canonical messages without summary state", async () => {
  const exactCount = async (messages: ContextMessage[]) =>
    messages.reduce((total, message) => total + message.content.length, 0);
  for (const messages of [[], markedMessages(1, "short"), markedMessages(2, "short")]) {
    const result = await context.assembleActiveContext({
      baseSystemContext: "system",
      messages,
      mode: "chat",
      maxTokens: 100,
      runtime: runtimeForUsableTokens(2_000, 100),
      countTokens: exactCount,
    });
    assert.equal(result.summary, undefined);
    assert.deepEqual(result.messages.slice(1), messages);
  }
});

test("an impossible minimum prompt fails without dropping the newest request or system context", async () => {
  const messages = markedMessages(3, "required").map((message, index) => ({
    ...message,
    content: index === 2 ? "NEWEST REQUIRED REQUEST" : message.content,
  }));
  const original = structuredClone(messages);
  const counter = weightedCounter({ baseSystem: 400, compactedSystem: 400, message: 200 });
  await assert.rejects(context.assembleActiveContext({
    baseSystemContext: "REQUIRED SYSTEM MATERIAL",
    messages,
    mode: "chat",
    maxTokens: 100,
    runtime: runtimeForUsableTokens(500, 100),
    countTokens: counter.count,
  }), /too large/);

  const compactedCalls = counter.calls.filter((call) =>
    call[0]?.content.includes("DERIVED CONVERSATION COMPACTION"),
  );
  assert.ok(compactedCalls.length > 0);
  assert.ok(compactedCalls.every((call) => call[0]?.content.includes("REQUIRED SYSTEM MATERIAL")));
  assert.ok(compactedCalls.every((call) => call.some((message) => message.id === "required-02" && message.content === "NEWEST REQUIRED REQUEST")));
  assert.deepEqual(messages, original);
});

test("persisted continuation coverage stays complete and cannot hide newly omitted current turns", async () => {
  const sourceMessages = markedMessages(16, "source");
  sourceMessages[15] = {
    ...sourceMessages[15],
    content: `normalized   continuation   excerpt ${"x".repeat(1_200)}`,
  };
  const packet = context.createContinuationPacket({
    id: "source-conversation",
    title: "Source",
    messages: sourceMessages,
  }, 10);
  const parsed = conversations.parseStoredWorkspace("user", {
    schemaVersion: 1,
    revision: 4,
    access: "user",
    currentId: "continued-conversation",
    savedAt: 11,
    conversations: [{
      id: "continued-conversation",
      title: "Continued",
      createdAt: 10,
      updatedAt: 11,
      continuation: packet,
      messages: [],
    }],
  });
  const restoredPacket = parsed.conversations[0]?.continuation;
  assert.deepEqual(restoredPacket?.summary.sourceMessageIds, sourceMessages.map((message) => message.id));

  const currentMessages = markedMessages(10, "current");
  const counter = weightedCounter({ baseSystem: 450, compactedSystem: 700, message: 100 });
  const result = await context.assembleActiveContext({
    baseSystemContext: "required system context",
    messages: currentMessages,
    mode: "chat",
    maxTokens: 100,
    runtime: runtimeForUsableTokens(1_000, 100),
    countTokens: counter.count,
    continuation: restoredPacket,
  });

  assertExactPartition(currentMessages, result);
  assert.ok(result.summary?.sourceMessageIds.every((id) => id.startsWith("current-")));
  assert.match(result.messages[0]?.content ?? "", /Recent normalized excerpts:/);
  assert.doesNotMatch(result.messages[0]?.content ?? "", /Recent verbatim turns:/);
  assert.deepEqual(currentMessages, markedMessages(10, "current"));
});

test.after(async () => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  await fs.rm(isolatedHome, { recursive: true, force: true });
});
