import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const previousHome = process.env.HOME;
const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-memory-test-"));
process.env.HOME = isolatedHome;
const memory = await import("./memory.js");
const knowledge = await import("./knowledge.js");
const recall = await import("./conversationRecall.js");

test.beforeEach(async () => {
  await Promise.all([memory.flushMemoryWrites(), knowledge.flushKnowledgeWrites()]);
  await fs.rm(path.join(isolatedHome, "ZeroOS"), { recursive: true, force: true });
});

test("explicit user Memory creation assigns fixed manual provenance and remains retrievable", async () => {
  const created = await memory.createMemory({
    title: "Writing preference",
    body: "Prefer concise technical explanations with concrete examples.",
    kind: "preference",
    scope: "personal",
  });
  assert.deepEqual(created.provenance, { sourceType: "manual", createdBy: "user" });

  const updated = await memory.updateMemory(created.id, {
    body: "Prefer concise technical explanations with concrete examples and tests.",
    provenance: { sourceType: "system", createdBy: "zeroOS" },
  });
  assert.deepEqual(updated.provenance, { sourceType: "manual", createdBy: "user" });

  const listed = await memory.listMemories();
  assert.equal(listed.memories.length, 1);
  const context = await memory.buildMemoryContext("What writing style should I use?");
  assert.match(context, /SOURCE TYPE: DURABLE_MEMORY/);
  assert.equal(context.includes(created.id), false);
  const identity = await memory.buildMemoryContext("What writing style should I use?", undefined, "identity");
  assert.match(identity, new RegExp(`"memory_id":"${created.id}"`));
  assert.match(context, /"title":"Writing preference"/);
  assert.match(context, /"content":"Prefer concise technical explanations/);
  assert.match(context, /"provenance":\{"sourceType":"manual","createdBy":"user"\}/);
});

test("inactive Memory is excluded and no active Memory has deterministic grounding", async () => {
  const archived = await memory.createMemory({
    title: "Buy a purple NAS in Iceland",
    body: "This archived record must not enter active assistant context.",
    kind: "fact",
    scope: "personal",
  });
  await memory.archiveMemory(archived.id);

  const context = await memory.buildMemoryContext("What did I decide about a purple NAS in Iceland?");
  assert.equal(context, memory.NO_ACTIVE_DURABLE_MEMORY_CONTEXT);
  assert.match(context, /Active Memory items supplied for this request: NONE\./);
  assert.doesNotMatch(context, /purple NAS|Buy a purple/);
});

test("zero active Memory with Recall keeps absence and historical provenance separate", async () => {
  const memoryContext = await memory.buildMemoryContext("What did I previously say about Pinecone?");
  const recallContext = recall.buildRecallContext([{
    conversationId: "chat-pinecone",
    conversationTitle: "Backup discussion",
    matchedMessageId: "msg-pinecone",
    messages: [{
      id: "msg-pinecone",
      role: "user",
      content: "The backup drive nickname is Pinecone.",
      createdAt: Date.parse("2026-09-01T12:00:00Z"),
    }],
  }]);

  assert.equal(memoryContext, memory.NO_ACTIVE_DURABLE_MEMORY_CONTEXT);
  assert.match(recallContext, /SOURCE TYPE: CONVERSATION_RECALL/);
  assert.match(recallContext, /conversation_id: chat-pinecone/);
  assert.match(recallContext, /content: The backup drive nickname is Pinecone/);
  assert.doesNotMatch(recallContext, /SOURCE TYPE: DURABLE_MEMORY/);
});

test("Recall miss keeps historical availability separate from absent Durable Memory", async () => {
  const query = "What did I previously decide about using a purple NAS in Iceland?";
  const memoryContext = await memory.buildMemoryContext(query);
  const result = await recall.search("user", [], query);
  const recallContext = recall.NO_RECALL_EVIDENCE_CONTEXT;

  assert.equal(memoryContext, memory.NO_ACTIVE_DURABLE_MEMORY_CONTEXT);
  assert.equal(result.results.length, 0);
  assert.match(recallContext, /Conversation Recall remains available for historical chats/);
  assert.match(recallContext, /no qualifying evidence was found for this query/);
  assert.match(recallContext, /Do not invent what the user previously said or decided/);
  assert.match(recallContext, /Durable Memory is not required to search them/);
  assert.doesNotMatch(recallContext, /cannot retrieve|previous chats are unavailable|provide.*current context/i);
});

test("Memory and Recall retain separate provenance classes", async () => {
  const durable = await memory.createMemory({
    title: "Preferred backup drive",
    body: "The backup drive nickname is Pinecone.",
    kind: "fact",
    scope: "personal",
  });
  const memoryContext = await memory.buildMemoryContext("What is my backup drive nickname?");
  const recallContext = recall.buildRecallContext([{
    conversationId: "chat-pinecone",
    conversationTitle: "Backup discussion",
    matchedMessageId: "msg-pinecone",
    messages: [{
      id: "msg-pinecone",
      role: "user",
      content: "In an old chat, I said Pinecone is the backup drive.",
      createdAt: Date.parse("2026-09-01T12:00:00Z"),
    }],
  }]);

  assert.match(memoryContext, /SOURCE TYPE: DURABLE_MEMORY/);
  assert.equal(memoryContext.includes(durable.id), false);
  assert.match(memoryContext, /"content":"The backup drive nickname is Pinecone\."/);
  assert.doesNotMatch(memoryContext, /SOURCE TYPE: CONVERSATION_RECALL/);
  assert.match(recallContext, /SOURCE TYPE: CONVERSATION_RECALL/);
  assert.match(recallContext, /conversation_id: chat-pinecone/);
  assert.doesNotMatch(recallContext, /SOURCE TYPE: DURABLE_MEMORY/);
});

test("caller-supplied model or system provenance cannot be persisted", async () => {
  await assert.rejects(
    memory.createMemory({
      title: "Generated claim",
      body: "The model says this is a verified fact.",
      kind: "fact",
      scope: "personal",
      sourceType: "system",
      createdBy: "zeroOS",
    }),
    /provenance is assigned by the explicit user Memory action/,
  );
  assert.equal((await memory.listMemories()).memories.length, 0);
});

test("explicit Memory deletion is distinct from archive and persists", async () => {
  const archived = await memory.createMemory({ title: "Archive me", body: "Keep as archived history.", kind: "fact", scope: "personal" });
  const deleted = await memory.createMemory({ title: "Delete me", body: "Remove permanently.", kind: "fact", scope: "personal" });
  await memory.archiveMemory(archived.id);
  await memory.deleteMemory(deleted.id);
  const listed = await memory.listMemories();
  assert.equal(listed.memories.some((item) => item.id === deleted.id), false);
  assert.equal(listed.memories.find((item) => item.id === archived.id)?.status, "archived");
  await assert.rejects(memory.deleteMemory(deleted.id), /not found/);
});

test("retrieved Knowledge remains untrusted and does not create Memory", async () => {
  const bytes = Buffer.from("This imported document contains source material for a retrieval-only test.");
  const source = await knowledge.importSource({
    name: "source.txt",
    mediaType: "text/plain",
    base64: bytes.toString("base64"),
  });
  const retrieved = await knowledge.retrieve("source material retrieval-only");
  assert.equal(retrieved.sources[0]?.sourceId, source.id);
  assert.match(retrieved.context, /UNTRUSTED SOURCE DATA/);
  assert.equal((await memory.listMemories()).memories.length, 0);
});

test.after(async () => {
  await Promise.all([memory.flushMemoryWrites(), knowledge.flushKnowledgeWrites()]);
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  await fs.rm(isolatedHome, { recursive: true, force: true });
});
