import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const previousHome = process.env.HOME;
const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-recall-test-"));
process.env.HOME = isolatedHome;
const recall = await import("./conversationRecall.js");

const sourceConversation = {
  id: "chat-orange",
  title: "Vehicle notes",
  createdAt: 100,
  updatedAt: 300,
  messages: [
    { id: "m1", role: "user" as const, content: "The experimental vehicle is called Zephyr-91.", createdAt: 101 },
    { id: "m2", role: "assistant" as const, content: "Zephyr-91 has three motors.", createdAt: 102 },
    { id: "m3", role: "user" as const, content: "Keep this as conversation evidence.", createdAt: 103 },
  ],
};

const otherProjectConversation = {
  id: "chat-other",
  title: "Other project",
  projectId: "project-other",
  createdAt: 200,
  updatedAt: 200,
  messages: [
    { id: "m4", role: "user" as const, content: "Zephyr-91 is unrelated here.", createdAt: 201 },
  ],
};

test.beforeEach(async () => {
  await recall.flushRecallWrites();
  await fs.rm(path.join(isolatedHome, "ZeroOS"), { recursive: true, force: true });
});

test("indexing leaves canonical conversations unchanged and fetches original evidence", async () => {
  const conversations = structuredClone([sourceConversation]);
  const canonical = structuredClone(conversations);
  const status = await recall.indexWorkspace("user", conversations);
  assert.deepEqual(conversations, canonical);
  assert.equal(status.indexedConversations, 1);
  assert.equal(status.indexedMessages, 3);
  assert.ok((await recall.status("user")).path.endsWith(path.join("ZeroOS", "conversations", "recall-index-user.json")));

  const result = await recall.search("user", conversations, "What is the vehicle called?", { limit: 1 });
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0]?.conversationId, "chat-orange");
  assert.equal(result.results[0]?.role, "user");
  assert.equal(result.results[0]?.timestamp, 101);
  assert.match(result.results[0]?.excerpt ?? "", /Zephyr-91/);
  assert.deepEqual(result.results[0]?.sourceMessageIds, ["m1", "m2"]);

  const fetched = recall.fetchPassages(conversations, [{
    conversationId: "chat-orange",
    messageIds: result.results[0]?.sourceMessageIds ?? [],
  }]);
  assert.equal(fetched.passages[0]?.messages[0]?.content, sourceConversation.messages[0].content);
  assert.equal(fetched.passages[0]?.messages[1]?.role, "assistant");
});

test("canonical results preserve separate matched messages from one conversation", async () => {
  const messages = Array.from({length: 8}, (_, index) => ({
    id: 'm' + index,
    role: 'user' as const,
    content: index === 0 || index === 7 ? 'Cerulean lantern' : 'Unrelated note',
    createdAt: 100 + index,
  }));
  const conversation = {...sourceConversation, messages};
  await recall.rebuildIndex("user", [conversation]);
  const search = await recall.search("user", [conversation], "cerulean lantern");
  assert.deepEqual(search.results.map(result => result.matchedMessageId).sort(), ["m0", "m7"]);
  const {passages} = recall.fetchPassages([conversation], search.results.map(result => ({
    conversationId: result.conversationId,
    messageIds: result.sourceMessageIds,
    matchedMessageId: result.matchedMessageId,
    access: result.access,
  })), [{access: "user", conversations: [conversation]}]);
  const canonical = recall.canonicalRecallResults(search, passages);
  assert.deepEqual(canonical.results.map(result => result.matchedMessageId),
    search.results.map(result => result.matchedMessageId));
  assert.equal(canonical.metrics.returned, 2);
  const revoked = passages.filter(passage => passage.matchedMessageId !== "m0");
  assert.deepEqual(recall.canonicalRecallResults(search, revoked).results.map(result => result.matchedMessageId), ["m7"]);
});

test("a direct Recall lookup favors a matching fact over repeats before the result limit", async () => {
  const query = "Could you try to recall the kestrel launch code?";
  const rows = ["Our kestrel launch code is ORCHID-851.", query, query, query, query,
    "A launch code for another project.", "Are you able to recall our kestrel launch code?"]
    .map((content, i) => ({ ...sourceConversation, id: "topic-" + i, messages: [
      { id: "entry-" + i, role: "user" as const, content, createdAt: 200 + i },
    ] }));
  const search = await recall.search("user", rows, query, { automaticChat: true, canonicalOnly: true, limit: 4 });
  assert.deepEqual(search.results.map(m => m.matchedMessageId), ["entry-0"]);
  const manual = await recall.search("user", rows, query, { canonicalOnly: true, limit: 4 });
  assert.equal(manual.results.length, 4, "manual history searches still find the earlier questions");
  const scoped = await recall.search("user", rows, query, { automaticChat: true, canonicalOnly: true,
    allowConversation: (_, id) => id !== "topic-0", limit: 4 });
  assert.ok(!scoped.results.some(m => m.matchedMessageId === "entry-0"));
});

test("a ranked formatting match supplies neither background context nor a Sources entry", async () => {
  const query = "Reply with the single word Juniper.";
  const earlier = { ...sourceConversation, id: "earlier-format", title: "Earlier format", messages: [
    { id: "one-word", role: "user" as const, content: "Reply with the single word cobalt.", createdAt: 100 },
  ] };
  const search = await recall.search("user", [earlier], query, { canonicalOnly: true });
  assert.ok(search.results.length, "the common formatting words produce a real lexical match");
  const { passages } = recall.fetchPassages([earlier], search.results.map(result => ({
    conversationId: result.conversationId, messageIds: result.sourceMessageIds,
    matchedMessageId: result.matchedMessageId, access: result.access,
  })), [{ access: "user", conversations: [earlier] }]);
  assert.equal(passages.length, 1);
  const framed = recall.recallContextFor(passages, query, "current");
  assert.equal(framed.context, "");
  const supplied = recall.canonicalRecallResults(search, framed.passages);
  assert.deepEqual(supplied.results, []);
  assert.equal(supplied.metrics.returned, 0);
});

test("scopes and bounded ranking preserve source and project boundaries", async () => {
  const conversations = [sourceConversation, otherProjectConversation];
  await recall.rebuildIndex("user", conversations);
  const all = await recall.search("user", conversations, "Zephyr-91", { limit: 1 });
  assert.equal(all.results.length, 1);
  assert.equal(all.metrics.returned, 1);

  const project = await recall.search("user", conversations, "Zephyr-91", {
    scope: "project",
    projectId: "project-other",
  });
  assert.ok(project.results.every((result) => result.projectId === "project-other"));
  const missingProject = await recall.search("user", conversations, "Zephyr-91", {
    scope: "project",
    projectId: "project-does-not-exist",
  });
  assert.equal(missingProject.results.length, 0);
});

test("continuation metadata remains a relationship and deleted chats leave no stale entries", async () => {
  const continuation = {
    id: "chat-followup",
    title: "Follow-up",
    continuation: { sourceConversationId: "chat-orange" },
    createdAt: 400,
    updatedAt: 400,
    messages: [
      { id: "m5", role: "assistant" as const, content: "The follow-up mentions ORANGE-742.", createdAt: 401 },
    ],
  };
  const conversations = [sourceConversation, continuation];
  await recall.rebuildIndex("user", conversations);
  const result = await recall.search("user", conversations, "ORANGE-742");
  assert.equal(result.results[0]?.conversationId, "chat-followup");
  assert.equal(result.results[0]?.continuation?.sourceConversationId, "chat-orange");

  await recall.indexWorkspace("user", [continuation]);
  const afterDelete = await recall.search("user", [continuation], "Zephyr-91");
  assert.equal(afterDelete.results.length, 0);
});

test("a corrupt derived index can be rebuilt without changing conversations", async () => {
  const conversations = [sourceConversation];
  await recall.rebuildIndex("user", conversations);
  const status = await recall.status("user");
  await fs.writeFile(status.path, "{not json", "utf8");
  const before = structuredClone(conversations);
  const rebuilt = await recall.rebuildIndex("user", conversations);
  assert.deepEqual(conversations, before);
  assert.equal(rebuilt.indexedMessages, 3);
  assert.equal((await recall.search("user", conversations, "experimental vehicle")).results.length, 1);
});

test("recall evidence is explicitly derived and never presented as Memory", () => {
  const context = recall.buildRecallContext(recall.fetchPassages([sourceConversation], [{
    conversationId: "chat-orange",
    messageIds: ["m1", "m2"],
  }]).passages);
  assert.match(context, /HISTORICAL CONVERSATION EVIDENCE/);
  assert.match(context, /SOURCE TYPE: CONVERSATION_RECALL/);
  assert.match(context, /conversation_id: chat-orange/);
  assert.match(context, /title: Vehicle notes/);
  assert.match(context, /role: user/);
  assert.match(context, /timestamp:/);
  assert.match(context, /content:/);
  assert.match(context, /non-authoritative/);
  assert.match(context, /source evidence/);
  assert.doesNotMatch(context, /SOURCE TYPE: DURABLE_MEMORY/);
  assert.match(context, /never Durable Memory/);
});

test("explicit historical phrasing requests recall while ordinary memory words do not", () => {
  const positive = [
    "What did I say about Pinecone?",
    "What did I previously say about Pinecone?",
    "What did we decide about Tailscale?",
    "What did we previously decide about Tailscale?",
    "Find the conversation where we discussed port 8787.",
    "Find the discussion where I said which port should not be exposed.",
    "Find what I previously said about Windows research.",
    "Show me what I said earlier about the Mac Studio.",
    "Where did I say that the Mac Studio was approved?",
    "Show me the original conversation/evidence about X.",
    "Do you remember what we discussed about X?",
    "Didn't we discuss X before?",
    "Didn't we discuss changing the backup drive?",
  ];
  for (const query of positive) assert.equal(recall.isExplicitRecallRequest(query), true, query);
  assert.equal(recall.isExplicitRecallRequest("Explain a responsive navbar."), false);
  assert.equal(recall.isExplicitRecallRequest("Please remember to send the report before Friday."), false);
  assert.equal(recall.isExplicitRecallRequest("What is the earlier version of this code?"), false);
  assert.equal(recall.isOwnerStatementRecallRequest("What did we decide about Tailscale?"), true);
  assert.equal(recall.isOwnerStatementRecallRequest("Where did I say the port should stay private?"), true);
  assert.equal(recall.isOwnerStatementRecallRequest("Find the discussion about memory options."), false);
});

test("natural owner-state history enters strict Recall while ordinary, current-chat, and Memory questions do not", () => {
  const ownerHistory = [
    "What was my rule about keeping the Windows research PC separate from zeroOS?",
    "What was my rule about external research files?",
    "What were my rules about the Windows machine?",
    "What was my preference about source citations?",
    "What was my decision about local models?",
    "What did we settle on for backups?",
    "Remind me what I decided about the research computer.",
    "Remind me what my rule was about external storage.",
    "What was the rule I had for external storage?",
  ];
  for (const query of ownerHistory) {
    assert.equal(recall.isExplicitRecallRequest(query), true, query);
    assert.equal(recall.isOwnerStatementRecallRequest(query), true, query);
  }

  const existingOwnerHistory = [
    "What did I decide about X?",
    "What did I decide for X?",
    "What did I previously say about X?",
  ];
  for (const query of existingOwnerHistory) {
    assert.equal(recall.isExplicitRecallRequest(query), true, query);
    assert.equal(recall.isOwnerStatementRecallRequest(query), true, query);
  }

  const ordinaryChat = [
    "What is the rule of thumb for isolating a PC?",
    "What's the decision procedure for backups?",
    "What rules should I use for backups?",
    "Should a Windows machine be isolated?",
    "Remind me how TLS works.",
    "What was the Windows isolation rule in general?",
    "Give me a preference recommendation for source citations.",
  ];
  for (const query of ordinaryChat) {
    assert.equal(recall.isExplicitRecallRequest(query), false, query);
    assert.equal(recall.isOwnerStatementRecallRequest(query), false, query);
  }

  const currentChat = [
    "What did I just say?",
    "What rule did I just give you?",
    "What did I say above?",
    "What did I say in the previous message?",
  ];
  for (const query of currentChat) {
    assert.equal(recall.isCurrentChatReference(query), true, query);
    assert.equal(recall.isExplicitRecallRequest(query), false, query);
    assert.equal(recall.isOwnerStatementRecallRequest(query), false, query);
  }

  const explicitMemory = [
    "What do you have saved in Memory about my Windows research machine?",
    "Show me my saved Memory about backups.",
    "Is there a Durable Memory about Pinecone?",
  ];
  for (const query of explicitMemory) {
    assert.equal(recall.isExplicitRecallRequest(query), false, query);
    assert.equal(recall.isOwnerStatementRecallRequest(query), false, query);
  }
});

test("previously phrased recall misses keep the no-evidence constraint", async () => {
  const query = "What did I previously say about a topic that never existed?";
  assert.equal(recall.isExplicitRecallRequest(query), true);
  const result = await recall.search("user", [sourceConversation], query);
  assert.equal(result.results.length, 0);
  assert.match(recall.NO_RECALL_EVIDENCE_CONTEXT, /No matching historical conversation evidence was found/);
  assert.match(recall.NO_RECALL_EVIDENCE_CONTEXT, /Conversation Recall remains available for historical chats/);
  assert.match(recall.NO_RECALL_EVIDENCE_CONTEXT, /Durable Memory is not required to search them/);
  assert.match(recall.NO_RECALL_EVIDENCE_CONTEXT, /no qualifying evidence was found for this query/);
  assert.match(recall.NO_RECALL_EVIDENCE_CONTEXT, /not an inability to access previous chats/);
  assert.match(recall.NO_RECALL_EVIDENCE_CONTEXT, /not a Durable Memory result/);
  assert.match(recall.NO_RECALL_EVIDENCE_CONTEXT, /Do not invent/);
  assert.doesNotMatch(recall.NO_RECALL_EVIDENCE_CONTEXT, /cannot retrieve|previous chats are unavailable|provide.*current context/i);
});

test("explicit Recall misses select the deterministic response only for a completed zero-result search", async () => {
  const missQuery = "What did I previously decide about using a purple NAS in Iceland?";
  const miss = await recall.search("user", [sourceConversation], missQuery);
  assert.equal(recall.isExplicitRecallRequest(missQuery), true);
  assert.equal(recall.isDeterministicRecallMiss(true, miss, false), true);
  assert.equal(recall.RECALL_MISS_RESPONSE, "I found no matching historical conversation evidence for this query.");
  assert.match(recall.RECALL_MISS_RESPONSE, /no matching historical conversation evidence/i);
  assert.doesNotMatch(recall.RECALL_MISS_RESPONSE, /inaccessible|unavailable|deleted|manual|Memory|never discussed|cannot retrieve/i);

  const hit = await recall.search("user", [sourceConversation], "What is the vehicle called?");
  assert.equal(recall.isDeterministicRecallMiss(true, hit, false), false);
  assert.equal(recall.isDeterministicRecallMiss(false, miss, false), false);
  assert.equal(recall.isDeterministicRecallMiss(true, miss, true), false);
  assert.equal(recall.isDeterministicRecallMiss(true, undefined, false), false);
  const naturalMissQuery = "What was my rule about a topic that never existed?";
  const naturalMiss = await recall.search("user", [sourceConversation], naturalMissQuery);
  assert.equal(recall.isExplicitRecallRequest(naturalMissQuery), true);
  assert.equal(recall.isOwnerStatementRecallRequest(naturalMissQuery), true);
  assert.equal(recall.isDeterministicRecallMiss(true, naturalMiss, false), true);
  assert.equal(recall.isExplicitRecallRequest("Explain why localhost services are safer than LAN-exposed services."), false);
  assert.equal(recall.isExplicitRecallRequest("What do you have saved in Memory about my backup drive?"), false);
});

test("all scope crosses your workspace views while narrow scopes stay isolated", async () => {
  const adminConversation = {
    id: "chat-admin",
    title: "Admin decisions",
    createdAt: 500,
    updatedAt: 500,
    messages: [
      { id: "m-admin", role: "user" as const, content: "The private admin marker is ADMIN-ORANGE-9.", createdAt: 501 },
    ],
  };
  const userBefore = structuredClone(sourceConversation);
  const adminBefore = structuredClone(adminConversation);
  await recall.rebuildIndex("user", [sourceConversation]);
  await recall.rebuildIndex("admin", [adminConversation]);

  const workspaces = [
    { access: "user" as const, conversations: [sourceConversation] },
    { access: "advanced" as const, conversations: [] },
    { access: "admin" as const, conversations: [adminConversation] },
  ];
  const all = await recall.search("user", [sourceConversation], "ADMIN-ORANGE-9", {
    scope: "all",
    workspaces,
  });
  assert.equal(all.results[0]?.conversationId, "chat-admin");
  assert.equal(all.results[0]?.access, "admin");

  const narrow = await recall.search("user", [sourceConversation], "ADMIN-ORANGE-9", {
    scope: "conversation",
    conversationId: "chat-orange",
    workspaces,
  });
  assert.equal(narrow.results.length, 0);
  assert.deepEqual(sourceConversation, userBefore);
  assert.deepEqual(adminConversation, adminBefore);
  await assert.rejects(fs.access(path.join(isolatedHome, "ZeroOS", "memory", "memories.json")), /ENOENT/);
});

test("lexical matching uses exact tokens and an explainable evidence gate", async () => {
  const conversations = [
    {
      id: "chat-portland",
      title: "Portland notes",
      messages: [{ id: "m-portland", role: "user" as const, content: "The Portland backup is ready.", createdAt: 600 }],
    },
    {
      id: "chat-pinecone",
      title: "Storage decision",
      messages: [{ id: "m-pinecone", role: "user" as const, content: "The backup drive is named Pinecone.", createdAt: 601 }],
    },
    {
      id: "chat-port-policy",
      title: "Remote access policy",
      messages: [{ id: "m-port-policy", role: "user" as const, content: "Port 8787 must never be exposed remotely.", createdAt: 602 }],
    },
  ];
  await recall.rebuildIndex("user", conversations);

  assert.equal((await recall.search("user", conversations, "port")).results.length, 0);
  assert.equal((await recall.search("user", conversations, "Pinecone")).results[0]?.conversationId, "chat-pinecone");
  const policy = await recall.search("user", conversations, "port exposed remote");
  assert.equal(policy.results[0]?.conversationId, "chat-port-policy");
  assert.equal(policy.results[0]?.timestamp, 602);
});

test("purple NAS miss rejects unrelated Orion and Pinecone candidates", async () => {
  const conversations = [
    {
      id: "chat-orion",
      title: "Project Orion",
      messages: [{ id: "m-orion", role: "user" as const, content: "Project Orion is also called Northstar and has 96 GB.", createdAt: 700 }],
    },
    {
      id: "chat-pinecone",
      title: "Backup drive",
      messages: [{ id: "m-pinecone", role: "user" as const, content: "The backup drive is named Pinecone.", createdAt: 701 }],
    },
  ];
  const query = "What did I previously decide about using a purple NAS in Iceland?";
  await recall.rebuildIndex("user", conversations);
  const result = await recall.search("user", conversations, query);
  assert.equal(result.results.length, 0);
  assert.equal(result.metrics.returned, 0);
  assert.match(recall.NO_RECALL_EVIDENCE_CONTEXT, /Do not invent/);
});

test("owner-statement recall keeps user evidence primary over conflicting assistant text", async () => {
  const conversation = {
    id: "chat-silver-comet",
    title: "Archive keyword QA",
    messages: [
      { id: "m-user", role: "user" as const, content: "The emergency archive keyword is Silver Comet.", createdAt: 800 },
      { id: "m-assistant", role: "assistant" as const, content: "The keyword is SILVER ORBIT and there are 37 blue washers.", createdAt: 801 },
    ],
  };
  const query = "Show me what I previously said about Silver Comet.";
  await recall.rebuildIndex("user", [conversation]);
  const result = await recall.search("user", [conversation], query);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0]?.role, "user");
  assert.equal(result.results[0]?.matchedMessageId, "m-user");
  assert.equal(result.results[0]?.excerpt, conversation.messages[0].content);

  const fetched = recall.fetchPassages([conversation], [{
    conversationId: conversation.id,
    messageIds: result.results[0]?.sourceMessageIds ?? [],
    matchedMessageId: result.results[0]?.matchedMessageId,
  }]);
  assert.equal(fetched.passages[0]?.matchedMessageId, "m-user");
  assert.deepEqual(result.results[0]?.sourceMessageIds, ["m-user"]);
  const context = recall.buildRecallContext(fetched.passages);
  assert.match(context, /user \[MATCHED\]/);
  assert.doesNotMatch(context, /assistant \[m-assistant/);
  assert.doesNotMatch(context, /SILVER ORBIT/);
  assert.doesNotMatch(context, /37 blue washers/);
  assert.match(context, /only role=user passages establish what the user said/);
  assert.match(context, /Do not alter source dates/);

  const naturalQuery = "What was my rule about the emergency archive keyword?";
  const natural = await recall.search("user", [conversation], naturalQuery);
  assert.equal(recall.isOwnerStatementRecallRequest(naturalQuery), true);
  assert.equal(natural.results[0]?.role, "user");
  assert.equal(natural.results[0]?.matchedMessageId, "m-user");
  assert.deepEqual(natural.results[0]?.sourceMessageIds, ["m-user"]);
});

test("historical Recall questions cannot become owner-fact evidence", async () => {
  const query = "What did I previously decide about using a purple NAS in Iceland?";
  const firstQuestion = {
    id: "m-purple-question",
    role: "user" as const,
    content: query,
    createdAt: 900,
  };
  const conversations = [{
    id: "chat-purple-qa",
    title: "Purple NAS QA",
    messages: [
      { id: "m-orion", role: "user" as const, content: "Project Orion will use 96 GB.", createdAt: 898 },
      { id: "m-pinecone", role: "user" as const, content: "My backup drive is Pinecone.", createdAt: 899 },
      firstQuestion,
    ],
  }];

  await recall.rebuildIndex("user", conversations);
  const result = await recall.search("user", conversations, query);
  assert.equal(result.results.length, 0);
  assert.equal(result.metrics.returned, 0);

  const context = recall.buildRecallContext([]);
  assert.equal(context, "");
  assert.match(recall.NO_RECALL_EVIDENCE_CONTEXT, /Do not invent/);
});

test("repeating a persisted purple-NAS Recall question remains a true miss", async () => {
  const query = "What did I previously decide about using a purple NAS in Iceland?";
  const priorQuestion = {
    id: "m-purple-repeat",
    role: "user" as const,
    content: query,
    createdAt: 901,
  };
  const conversations = [{
    id: "chat-purple-repeat",
    title: "Repeated Recall QA",
    messages: [priorQuestion],
  }];
  await recall.rebuildIndex("user", conversations);
  const result = await recall.search("user", conversations, query);
  assert.equal(result.results.length, 0);
  assert.equal(result.metrics.returned, 0);
  assert.equal(result.results.some((item) => item.matchedMessageId === priorQuestion.id), false);
});

test("active conversation is excluded from historical all/project scopes but current scope can include it", async () => {
  const query = "What did I previously say about the active marker Lantern?";
  const activeConversation = {
    id: "chat-active-recall",
    title: "Active Recall",
    projectId: "project-recall",
    messages: [
      { id: "m-lantern", role: "user" as const, content: "The active marker is Lantern.", createdAt: 910 },
      { id: "m-active-query", role: "user" as const, content: query, createdAt: 911 },
    ],
  };
  const conversations = [activeConversation];
  await recall.rebuildIndex("user", conversations);

  const all = await recall.search("user", conversations, query, {
    scope: "all",
    excludeConversationId: activeConversation.id,
  });
  assert.equal(all.results.length, 0);

  const project = await recall.search("user", conversations, query, {
    scope: "project",
    projectId: "project-recall",
    excludeConversationId: activeConversation.id,
  });
  assert.equal(project.results.length, 0);

  const current = await recall.search("user", conversations, query, {
    scope: "conversation",
    conversationId: activeConversation.id,
    excludeConversationId: activeConversation.id,
  });
  assert.equal(current.results[0]?.matchedMessageId, "m-lantern");
  assert.equal(current.results[0]?.role, "user");
});

test("all-scope loaded workspace is not shadowed by an empty current-access argument", async () => {
  const userConversation = {
    id: "chat-shadow-pinecone",
    title: "Backup drive",
    messages: [{ id: "m-shadow-pinecone", role: "user" as const, content: "My backup drive is Pinecone.", createdAt: 920 }],
  };
  const workspaces = [
    { access: "user" as const, conversations: [userConversation] },
    { access: "advanced" as const, conversations: [] },
    { access: "admin" as const, conversations: [] },
  ];
  const result = await recall.search("user", [], "What did I previously say about Pinecone?", {
    scope: "all",
    workspaces,
  });
  assert.equal(result.results[0]?.conversationId, userConversation.id);
  assert.equal(result.results[0]?.access, "user");
});

test("general discussion Recall retains bounded neighboring speaker context", async () => {
  const conversation = {
    id: "chat-memory-options",
    title: "Memory options",
    messages: [
      { id: "m-memory-question", role: "user" as const, content: "Should we use 96 GB or 128 GB of memory options?", createdAt: 930 },
      { id: "m-memory-answer", role: "assistant" as const, content: "For this workload, 96 GB of memory is sufficient.", createdAt: 931 },
      { id: "m-memory-choice", role: "user" as const, content: "I'll choose 96 GB.", createdAt: 932 },
    ],
  };
  const query = "Find the discussion about memory options.";
  await recall.rebuildIndex("user", [conversation]);
  const result = await recall.search("user", [conversation], query, { limit: 1 });
  assert.equal(result.results.length, 1);
  const fetched = recall.fetchPassages([conversation], [{
    conversationId: conversation.id,
    messageIds: result.results[0]?.sourceMessageIds ?? [],
    matchedMessageId: result.results[0]?.matchedMessageId,
  }]);
  const context = recall.buildRecallContext(fetched.passages);
  assert.match(context, /user/);
  assert.match(context, /assistant/);
  assert.match(context, /96 GB/);
});

test("recall source metadata keeps the canonical timestamp and matched message", async () => {
  const conversation = {
    id: "chat-port-8787",
    title: "Port exposure decision",
    messages: [{
      id: "m-port-8787",
      role: "user" as const,
      content: "Port 8787 must never be exposed directly over remote access.",
      createdAt: Date.parse("2026-09-10T18:58:28.043Z"),
    }],
  };
  await recall.rebuildIndex("user", [conversation]);
  const result = await recall.search("user", [conversation], "What did I previously say about port 8787?");
  assert.equal(result.results[0]?.timestamp, Date.parse("2026-09-10T18:58:28.043Z"));
  assert.equal(result.results[0]?.matchedMessageId, "m-port-8787");
  const passages = recall.fetchPassages([conversation], [{
    conversationId: conversation.id,
    messageIds: result.results[0]?.sourceMessageIds ?? [],
    matchedMessageId: result.results[0]?.matchedMessageId,
  }]);
  const context = recall.buildRecallContext(passages.passages);
  assert.match(context, /2026-09-10T18:58:28\.043Z/);
  assert.match(context, /chat-port-8787/);
});

test("Port 8787 owner-statement Recall hit remains unchanged", async () => {
  const conversations = [{
    id: "chat-port-8787-owner",
    title: "Port exposure decision",
    messages: [
      {
        id: "m-port-8787-owner",
        role: "user" as const,
        content: "Port 8787 must never be exposed directly over remote access.",
        createdAt: Date.parse("2026-09-10T18:58:28.043Z"),
      },
      {
        id: "m-port-8787-assistant",
        role: "assistant" as const,
        content: "The port is safe to expose remotely.",
        createdAt: Date.parse("2026-09-10T18:58:29.043Z"),
      },
    ],
  }];
  const query = "Where did I say which port should never be exposed remotely? Show me only what I said.";
  await recall.rebuildIndex("user", conversations);
  const result = await recall.search("user", conversations, query);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0]?.role, "user");
  assert.equal(result.results[0]?.matchedMessageId, "m-port-8787-owner");
  assert.deepEqual(result.results[0]?.sourceMessageIds, ["m-port-8787-owner"]);
  assert.match(result.results[0]?.excerpt ?? "", /Port 8787 must never be exposed directly over remote access/);
});

test.after(async () => {
  await recall.flushRecallWrites();
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  await fs.rm(isolatedHome, { recursive: true, force: true });
});


test('incremental index preserves unchanged bytes and replaces changed or removed entries', async () => {
  const original = structuredClone([sourceConversation, otherProjectConversation]);
  await recall.indexWorkspace('user', original);
  const status = await recall.status('user');
  const before = await fs.readFile(status.path, 'utf8');
  const stat = await fs.stat(status.path);
  await recall.indexWorkspace('user', structuredClone(original));
  assert.equal(await fs.readFile(status.path, 'utf8'), before);
  assert.equal((await fs.stat(status.path)).mtimeMs, stat.mtimeMs);
  const changed = structuredClone([sourceConversation]);
  changed[0].title = 'Updated title';
  changed[0].messages[0].content = 'A replaced message';
  const snapshot = structuredClone(changed);
  await recall.indexWorkspace('user', changed);
  assert.deepEqual(changed, snapshot, 'canonical objects remain untouched');
  const updated = JSON.parse(await fs.readFile(status.path, 'utf8'));
  assert.equal(updated.entries.length, 3);
  assert.ok(updated.entries.every((entry: { conversationId: string }) => entry.conversationId === 'chat-orange'));
  const incremental = updated.entries;
  await recall.rebuildIndex('user', changed);
  assert.deepEqual(JSON.parse(await fs.readFile(status.path, 'utf8')).entries, incremental);
});

test("a named chat is resolved within authorized scope even without a match in its body",async()=>{
 const query='Find the conversation titled "Garden plan".';
 const row={...sourceConversation,id:'garden',title:'Garden plan',messages:[{id:'u',role:'user' as const,content:'Tomatoes in May.',createdAt:1}]};
 const other={...row,id:'another',title:'Garden planner'};
 const search=await recall.search('user',[row,other],query,{canonicalOnly:true});
 assert.deepEqual(search.results.map(r=>r.conversationId),['garden']);
 const hidden=await recall.search('user',[row,other],query,{canonicalOnly:true,allowConversation:(_access,id)=>id!==row.id});
 assert.deepEqual(hidden.results,[]);
 const current=await recall.search('user',[row],query,{canonicalOnly:true,excludeConversationId:row.id});
 assert.deepEqual(current.results,[]);
});

test("an identifier shared with a different topic cannot supply a requested survey", () => {
  const passage = (content: string) => recall.fetchPassages(
    [{ ...sourceConversation, messages: [{id:"m1", role:"user" as const, content, createdAt:101}] }],
    [{conversationId:sourceConversation.id, matchedMessageId:"m1", messageIds:["m1"]}],
  ).passages;
  const travel = passage("Orchid97 travel plans include the western ferry.");
  assert.equal(travel.length, 1);
  for (const query of ["Recall Orchid97 survey", "Recall the Orchid97 poll.", "Recall our Orchid97 questionnaire"]) {
    for (const wrong of ["Orchid97 travel plans. Orchid98 survey results were 19 and 31.",
      "Orchid97 travel and Orchid98 poll results were 31.", "Recall Orchid97 survey", "Orchid97 survey?",
      "Orchid97 visits Larch132. The unrelated poll had 23 votes."]) {
      assert.equal(recall.recallContextFor(passage(wrong), query).context, "", wrong);
    }
    for (const valid of ["Orchid97 respondents chose Print 60, Digital 25 and Audio 15.",
      "Orchid97 poll results were 19 and 31. Can you recall our previous poll?"]) {
      assert.equal(recall.recallContextFor(passage(valid), query).passages.length, 1, valid);
    }
    assert.equal(recall.recallContextFor(travel, query).context, "");
    assert.equal(recall.recallContextFor(passage("Orchid97 poll results were 19 and 31."), query).passages.length, 1);
    assert.equal(recall.recallContextFor(passage("Orchid98 survey results were 19 and 31."), query).passages.length, 0);
  }
  assert.equal(recall.recallContextFor(travel, "Recall Orchid97").passages.length, 1);
  assert.equal(recall.recallContextFor(travel, "Recall Orchid97 trip").passages.length, 1);
});

test("a repeated export request cannot displace a survey record or supply its facts", async () => {
  const command = "Create a PDF titled Orchid97 Reading Survey with the same data, a pie chart and a table.";
  const statements = [
    "Orchid97 reading survey. Print 60, Digital 25, Audio 15.",
    "Create a PDF for the Orchid97 survey. Digital: 25.",
    "Create a PDF titled Orchid97 Reading Survey. Digital was chosen by 25 people.",
    "Create a PDF of the Orchid97 survey. 25 people chose Digital.",
    "Create a PDF titled Orchid97 Reading Survey. 60 chose Print, 25 chose Digital, and 15 chose Audio.",
    "Create a PDF for the Orchid97 survey. Results: Print 60 and Digital 25.",
    "Make a Word document about the Orchid97 poll. Digital: 25. Print: 60.",
    "Create a Word document titled Orchid97 Reading Survey. Include a table of these results from 100 people: Print 60, Digital 25, Audio 15.",
  ];
  for (const statement of statements) {
    // The keyword-only path requires the user's term. Synonym expansion is separate.
    const term = statement.includes("Orchid97 poll") ? "poll" : "survey";
    const query = "Recall Orchid97 "+term;
    const request = command.replace("Reading Survey", "Reading "+term);
    const rows = [statement,request,request,
      "Create a PDF titled Orchid97 Reading "+term+" with columns 2 and rows 4.",
      "Please make a PDF of the Orchid97 "+term+" with 3 charts and 4 tables."].map((content,i) => ({
      id:"c"+i,title:"Chat "+i,messages:[{id:"m"+i,content,role:"user" as const,createdAt:i+1}],
    }));
    const result = await recall.search("user", rows, query, {automaticChat:true,canonicalOnly:true,limit:4});
    assert.deepEqual(result.results.map(r=>r.matchedMessageId), ["m0"], statement);
    const passages = recall.fetchPassages(rows, rows.map(r=>({
      conversationId:r.id,matchedMessageId:r.messages[0].id,messageIds:[r.messages[0].id],
    }))).passages;
    assert.equal(passages.length, 5);
    assert.deepEqual(recall.recallContextFor(passages, query).passages.map(p=>p.matchedMessageId), ["m0"]);
    assert.equal(recall.recallContextFor(passages.filter(p=>p.matchedMessageId!=="m0"), query).context, "");
    const manual = await recall.search("user", rows, "Orchid97 Reading "+term, {canonicalOnly:true,limit:5});
    assert.ok(manual.results.some(r=>r.matchedMessageId==="m1"));
  }
});

test("a named survey count comes from its statement, not an earlier question or answer", async () => {
  const question = "I need to check something. In my earlier chat about the Cedar reading survey, how many people chose Print? Give just the number.";
  const directive = "Recall the Cedar reading survey from my previous chats. How many people chose Print? Give only the number.";
  const original = "For the Cedar reading survey, 60 people chose Print, 25 chose Digital and 15 chose Audio. Reply only with the total number of respondents.";
  const wrong = "The Birch reading survey recorded Print 12, Digital 68, Audio 20.";
  const entries = [question, wrong, original, "Cedar reading survey. 25 people chose Digital."].map((content,i) => ({
    ...sourceConversation,id:'survey'+i,title:content.slice(0,40),
    messages:[{id:"m1",role:"user" as const,content,createdAt:101}, {id:"m2",role:"assistant" as const,content:"25",createdAt:102}]
  }));
  const passages = recall.fetchPassages(entries, entries.map(({id})=>({conversationId:id, matchedMessageId:"m1",messageIds:["m1","m2"]}))).passages;
  assert.equal(passages.length,4);
  for(const query of [question,directive]) {
    const ranked = await recall.search("user", entries, query, {automaticChat:true, canonicalOnly:true, limit:1});
    assert.deepEqual(ranked.results.map(r=>[r.conversationId,r.matchedMessageId]), [["survey2","m1"]],query);
    const response = recall.recallContextFor(passages,query);
    assert.equal(response.mode,'strict',query);
    assert.deepEqual(response.passages.map(p=>p.conversationId),['survey2'],query);
    assert.equal(recall.recallContextFor(passages.slice(0,2),query).passages.length,0);
  }
  for (const q of ['Do not use previous chats. '+question, 'Write an example. '+question, 'I need to check something. What is 2+2?']) {
    assert.equal(recall.isExplicitRecallRequest(q), false, q);
  }
});

test("explicit Recall supplies only the requested personal attribute, not earlier instructions", async () => {
  const query = "Recall from my previous chats the corrected area of my greenhouse. Answer with the number only.";
  const records = [
    "My greenhouse was 47 square metres. The corrected area is 53 square metres. Reply with the corrected number only.",
    "Recall the Cedar reading survey from my previous chats. How many people chose Print? Give only the number.",
    "Double that answer. Give only the number.",
    "What number and color appear in this file? Reply with only the number and color.",
    "My shed was 42 square metres. The corrected area is 57 square metres.",
    "The corrected height of my greenhouse is 4 metres.",
    "My greenhouse area was 47 square metres.",
    query,
    "My greenhouse is next to the garage and the corrected area of the garage is 89.",
    "The corrected area of my greenhouse is unknown.",
    "My greenhouse has no corrected area yet.",
    "My greenhouse was 47. The corrected area of the garage is 68.",
    "My greenhouse and the shed are being surveyed. The corrected area is 26.",
    "The tire pressure of my red bike is 62 psi.",
    "The tire pressure of my blue bike is 45 psi.",
    "The red bike runs at 62 psi and the blue bike runs at 45 psi.",
  ];
  const entries = records.map((content,i)=>({...sourceConversation,id:"garden"+i,title:content.slice(0,44),
    messages:[{id:"m1",role:"user" as const,content,createdAt:101+i}]}));
  const passages=recall.fetchPassages(entries,entries.map(({id})=>({conversationId:id,matchedMessageId:"m1",messageIds:["m1"]}))).passages;
  assert.equal(passages.length,records.length);
  for (const [q,want] of [[query,["garden0"]],["Please recall from our earlier conversations the corrected height of my greenhouse.",["garden5"]],
    ["Recall from my previous chats the corrected area of my shed.",["garden4"]],
    ["Recall from my past chats the corrected area of my greenhouse reply with the number only.",["garden0"]],
    ["Recall from our past chats the tire pressure of my red bike. Give the number only.",["garden13"]],
    ["Recall from my past chats the corrected length of my greenhouse.",[]]] as const) {
    const framed=recall.recallContextFor(passages,q);
    assert.equal(framed.mode,"strict",q);
    assert.deepEqual(framed.passages.map(p=>p.conversationId),want,q);
    const selected=await recall.search("user",entries,q,{automaticChat:true,canonicalOnly:true,limit:8});
    assert.deepEqual(selected.results.map(p=>p.conversationId),want,q);
  }
  assert.equal(recall.recallContextFor(passages,"Do not use previous chats. "+query).passages.length,0);
  const manual=await recall.search("user",entries,"greenhouse",{canonicalOnly:true,limit:8});
  assert.ok(manual.results.length>1);
});

for(const [given,question,expected] of [
  ['My garden budget is 300 EUR.', 'the budget of my garden. Give only the number.', true],
  ['My garden budget is 300.', 'the budget of my garden. Give only the number.', true],
  ['The budget of my garden is 300.', 'the budget of my garden.', true],
  ['My garden budget is unknown.', 'the budget of my garden.', false],
  ['My garden budget is not 300.', 'the budget of my garden.', false],
  ['The color of my bicycle is green.', 'the color of my bicycle.', true],
  ['My garden budget is 300. The corrected budget is 450.', 'the corrected budget of my garden. Reply with only the number.', true],
  ['My garden budget is 300. The corrected budget is 450.', 'the cost of my bicycle.', false],
  ['My garden budget is.', 'the budget of my garden.', false],
  ['My garden budget is pending.', 'the budget of my garden.', false],
  ['My garden area was 300. The corrected budget is 450.', 'the corrected budget of my garden.', false],
  ['My garage budget is 300. The corrected budget is 450.', 'the corrected budget of my garden.', false],
  ['My garden budget is 300 and my garage budget is 900. The corrected budget is 450.', 'the corrected budget of my garden.', false],
  ['My garden budget was 300. The corrected budget of my garage is 450.', 'the corrected budget of my garden.', false],
  ['My garden budget is 300. The corrected budget is unknown.', 'the corrected budget of my garden.', false],
  ['My garden budget is 300. The corrected budget is 0.', 'the corrected budget of my garden. Give only the number.', true],
  ['My garden budget is none.', 'the budget of my garden.', false],
  ['My garden budget is unset.', 'the budget of my garden.', false],
  ['My garden budget is undetermined.', 'the budget of my garden.', false],
  ['My garden shed budget is 300.', 'the budget of my garden bed.', false],
  ['My garden shed budget is 300.', 'the budget of my garden shed.', true],
  ['My garden area is 300.', 'the budget of my garden.', false],
  ['Is my garden budget 300?', 'the budget of my garden.', false],
  ['My garden budget is 300?', 'the budget of my garden.', false],
  ['My garden budget is 300. The corrected cost is 450.', 'the corrected budget of my garden.', false],
  ['My garden budget is €300.', 'the budget of my garden. Give only the number.', true],
  ['My garden budget is zero.', 'the budget of my garden. Give only the digits.', false],
  ['My garden budget is 300. The corrected budget is 0.', 'the corrected budget of my garden.', true],
] as const){
 test('Personal Recall: '+given+' / '+question, async()=>{
  const records=[given,'My garden fence budget is 350.','My garage budget is 900 EUR.', 'The color of my helmet is orange.','Recall from my past chats the budget of my garden.'];
  const entries=records.map((content,i)=>({...sourceConversation,id:"trial"+i,title:"Note "+i,messages:[{id:"m1",role:"user" as const,content,createdAt:101+i}]}));
  const passages=recall.fetchPassages(entries,entries.map(({id})=>({conversationId:id,matchedMessageId:"m1",messageIds:["m1"]}))).passages;
  const q='Recall from my previous chats '+question;
  const framed=recall.recallContextFor(passages,q);
  const selected=await recall.search("user",entries,q,{automaticChat:true,canonicalOnly:true,limit:8});
  const want=expected?['trial0']:[];
  assert.equal(framed.mode,'strict');
  assert.deepEqual({framed:framed.passages.map(p=>p.conversationId),found:selected.results.map(r=>r.conversationId)},{framed:want,found:want});
 });
}

test("explicit prior chat counts with the topic last keep the correct record and field", async () => {
  const request = "From previous chats, how many people chose Print in the Cedar Reading Survey? Give just the number.";
  const texts = [
    request,
    "The Birch Reading Survey results are Print 25, Digital 60, Audio 15.",
    "The Cedar Reading Survey had Digital 25 and Audio 15.",
    "Create a Word document called Cedar Reading Survey. Include a table and a pie chart with these exact counts: Print 60, Digital 25, Audio 15.",
  ];
  const rows = texts.map((content,i) => ({
    ...sourceConversation, id:"reading"+i, title:content.slice(0,40),
    messages:[{id:"m1",role:"user" as const,content,createdAt:101}, {id:"m2",role:"assistant" as const,content:"12",createdAt:102}]
  }));
  const passages = recall.fetchPassages(rows, rows.map(({id})=>({conversationId:id,matchedMessageId:"m1",messageIds:["m1","m2"]}))).passages;
  for (const query of [request, request.replace("previous chats", "my earlier conversations"),
    request.replace("From previous", "In previous"), request.replace("From previous", "From prior"),
    "In previous chats about the Cedar Reading Survey, how many people chose Print?",
    "In previous chats, tell me how many people chose Print in the Cedar Reading Survey. Give just the number.",
    "In previous chats, in the Cedar Reading Survey, how many people chose Print?",
    "From prior chats, in the Cedar Reading Survey, how many people chose Print?",
    "From previous chats, please tell me how many people chose Print in the Cedar Reading Survey?",
    "From past chats, how many readers preferred Print in the Cedar reading survey?"]) {
    assert.equal(recall.isExplicitRecallRequest(query), true, query);
    const ranked = await recall.search("user", rows, query, {automaticChat:true,canonicalOnly:true,limit:4});
    assert.deepEqual(ranked.results.map(r=>[r.conversationId,r.matchedMessageId]),[["reading3","m1"]],query);
    const fresh = recall.recallContextFor(passages,query);
    assert.equal(fresh.mode,"strict");
    assert.deepEqual(fresh.passages.map(p=>p.conversationId),["reading3"]);
    assert.equal(recall.recallContextFor(passages.slice(0,3),query).passages.length,0);
    const missing = await recall.search("user", rows.slice(0,3), query, {automaticChat:true,canonicalOnly:true});
    assert.equal(recall.isDeterministicRecallMiss(recall.isExplicitRecallRequest(query),missing,false),true,query);
    assert.equal(recall.isDeterministicRecallMiss(true,missing,true),false,query);
  }
  for (const q of ["Do not use previous chats. "+request,request+" Use only this message.",
    "Write an example. "+request, "From this chat, how many people chose Print?",
    "Never use prior chats. In prior chats, how many people chose Print in the Cedar Reading Survey?",
    "Reply only with the word previous.", "From previous charts, how many people chose Print?"]) {
    assert.equal(recall.isExplicitRecallRequest(q),false,q);
  }
});

test("N88: count lookups use the person's record, not an assistant claim; colon and 'Based on' wordings are history requests", async () => {
  const claim = { ...sourceConversation, id: "claim", title: "Reading habits", messages: [
    { id: "m1", role: "user" as const, content: "Summarise the reading habits discussion.", createdAt: 101 },
    { id: "m2", role: "assistant" as const, content: "Cedar Reading Survey result: Print 12, Digital 25, Audio 15.", createdAt: 102 }] };
  const writing = { ...sourceConversation, id: "writing", title: "Writing", messages: [
    { id: "m1", role: "user" as const, content: "Cedar Writing Survey. Print 12, Digital 70, Audio 18.", createdAt: 103 }] };
  const record = { ...sourceConversation, id: "record", title: "Reading", messages: [
    { id: "m1", role: "user" as const, content: "Cedar Reading Survey. Print 60, Digital 25, Audio 15.", createdAt: 90 }] };
  const ask = "From previous chats, how many people chose Print in the Cedar Reading Survey? Give just the number.";
  const wordings = [ask, "From previous chats: how many people chose Print in the Cedar Reading Survey?",
    "Based on previous chats, how many people chose Print in the Cedar Reading Survey? Give just the number.",
    "Based on our previous conversations, how many people chose Print in the Cedar Reading Survey?",
    "In previous chats: how many people chose Print in the Cedar Reading Survey?",
    "In previous chats, tell me how many people chose Print in the Cedar Reading Survey. Give just the number.",
    "In previous chats, in the Cedar Reading Survey, how many people chose Print?"];
  const passagesFor = (rows: typeof sourceConversation[]) => recall.fetchPassages(rows, rows.map(row => ({
    conversationId: row.id, matchedMessageId: row.messages.at(-1)!.id, messageIds: row.messages.map(m => m.id) }))).passages;
  for (const query of wordings) {
    assert.equal(recall.isExplicitRecallRequest(query), true, query);
    assert.equal(recall.recallContextMode(query), "strict", query);
    // No record from the person: the assistant claim is not evidence, so the reply is the exact miss.
    const missing = await recall.search("user", [claim, writing], query, { automaticChat: true, canonicalOnly: true });
    assert.deepEqual(missing.results.map(r => r.conversationId), [], query);
    assert.equal(recall.isDeterministicRecallMiss(true, missing, false), true, query);
    assert.equal(recall.recallContextFor(passagesFor([claim, writing]), query).passages.length, 0, query);
    // Conflicting figures: only the person's Print 60 record, never the assistant's Print 12.
    const found = await recall.search("user", [claim, writing, record], query, { automaticChat: true, canonicalOnly: true });
    assert.deepEqual(found.results.map(r => [r.conversationId, r.role]), [["record", "user"]], query);
    const fresh = recall.recallContextFor(passagesFor([claim, writing, record]), query);
    assert.deepEqual(fresh.passages.map(p => p.conversationId), ["record"], query);
    assert.doesNotMatch(JSON.stringify(fresh.passages), /Print 12/, query);
  }
  // An explicit request for what the assistant said still reads the assistant reply.
  for (const query of ["In my earlier conversation about the Cedar Reading Survey, what did you previously reply about Print?",
    "Last time we discussed the Cedar Reading Survey, what did you say the Print count was?"]) {
    const found = await recall.search("user", [claim, writing], query, { automaticChat: true, canonicalOnly: true });
    assert.ok(found.results.some(r => r.conversationId === "claim" && r.role === "assistant"), query);
  }
  // Opt-outs and near misses stay ordinary.
  for (const query of ["Do not use previous chats. From previous chats: how many people chose Print in the Cedar Reading Survey?",
    "Don't use previous chats. Based on previous chats, how many people chose Print in the Cedar Reading Survey?",
    "Based on previous charts, how many people chose Print in the Cedar Reading Survey?",
    "Based on this chat, how many people chose Print?",
    "Based on previous chats I think Print won."]) {
    assert.equal(recall.isExplicitRecallRequest(query), false, query);
  }
  for (const query of ["Do not use previous chats. From previous chats: how many people chose Print in the Cedar Reading Survey?",
    "Don't use previous chats. Based on previous chats, how many people chose Print in the Cedar Reading Survey?"]) {
    const declined = await recall.search("user", [claim, writing, record], query, { automaticChat: true, canonicalOnly: true });
    assert.deepEqual(declined.results, [], query);
  }
});

function desktopCount(passages: Parameters<typeof recall.recallContextFor>[0], query: string, requested = false) {
  const rows = passages.map(p => ({ id: p.conversationId, title: p.conversationTitle, messages: p.messages }));
  return recall.recallContextFor(passages, query, undefined, requested, [{ access: "user", conversations: rows }]);
}

test("count lookup: the derived count line keeps the final grounding instruction, from user records only", () => {
  const line = (value: string) => "REQUESTED COUNT (derived from the supplied passage; non-authoritative; SOURCE TYPE: CONVERSATION_RECALL; not a new source): requested field: Print; written count: " + value + ".";
  const passage = (messages: Array<{ id: string; role: "user" | "assistant"; content: string }>, matched = messages[0].id) => [{
    access: "user" as const, conversationId: "cedar", conversationTitle: "Earlier", matchedMessageId: matched,
    messages: messages.map((m, i) => ({ ...m, createdAt: 100 + i })),
  }];
  const q = "From previous chats, how many people chose Print in the Cedar Reading Survey? Give just the number.";
  const mixed = passage([{ id: "u", role: "user", content: "Cedar reading survey: Print 60." }, { id: "a", role: "assistant", content: "Cedar reading survey: Print 30." }]);
  assert.equal(recall.recallContextFor(mixed, q).context, recall.buildRecallContext(mixed),
    "callers without a canonical desktop snapshot must keep the exact original size and content");
  const framed = desktopCount(mixed, q);
  assert.equal(framed.mode, "strict");
  assert.deepEqual(framed.passages, mixed, "passages and sources are unchanged");
  const original = recall.buildRecallContext(framed.passages);
  assert.equal(framed.context.replace(line("60") + "\n\n", ""), original);
  assert.ok(framed.context.includes(line("60")));
  assert.ok(framed.context.endsWith(original.split("\n\n").at(-1)!));
  const large = passage([{ id: "u", role: "user", content: "Cedar reading survey: Print 60." },
    { id: "a", role: "assistant", content: "a" }]);
  const room = 24000 - recall.buildRecallContext(large).length;
  large[0].messages[1].content += "b".repeat(room - 1);
  const full = recall.buildRecallContext(large);
  assert.equal(full.length, 23999);
  assert.equal(desktopCount(large, q).context, full, "never displace a source to make room for a hint");
  const list = passage([{ id: "u", role: "user", content: "Cedar reading survey:\n- Print — 60\n- Digital — 25\n- Audio — 15" }]);
  const fromList = desktopCount(list, "In previous chats about the Cedar Reading Survey, how many people chose Print?").context;
  assert.ok(fromList.includes(line("60")));
  assert.equal(fromList.replace(line("60") + "\n\n", ""), recall.buildRecallContext(list));
  // A quote request asks what was said: no user-count line.
  const quote = "In previous chats about the Cedar Reading Survey, what did you previously tell me the Print count was?";
  const quoted = desktopCount(passage([{ id: "u", role: "user", content: "Cedar reading survey: Print 60." }, { id: "a", role: "assistant", content: "The Print count was 12." }]), quote);
  assert.ok(quoted.context.length > 0, quote); assert.doesNotMatch(quoted.context, /REQUESTED COUNT/);
  // Opt-out, a non-count Recall request and a conflicting user figure add nothing.
  assert.equal(desktopCount(mixed, "Do not use previous chats. " + q).context.includes("REQUESTED COUNT"), false);
  assert.doesNotMatch(desktopCount(mixed, "What did I say about the Cedar reading survey?", true).context, /REQUESTED COUNT/);
  const conflict = passage([{ id: "u", role: "user", content: "Cedar reading survey: Print 60." }, { id: "v", role: "user", content: "Cedar reading survey: Print 61." }]);
  const conflicted = desktopCount(conflict, q);
  assert.ok(conflicted.context.includes("content: Cedar reading survey: Print 61.")); assert.doesNotMatch(conflicted.context, /REQUESTED COUNT/);
});

test("Recall never highlights a guessed, scaled, ambiguous or unrelated number", () => {
  const query = "From previous chats, how many readers chose Jazz in the North Music Survey?";
  const context = (content: string) => desktopCount([{
    access: "user", conversationId: "music", conversationTitle: "Earlier", matchedMessageId: "m",
    messages: [{id: "m", role: "user", content, createdAt: 1}],
  }], query).context;
  assert.match(context("North Music Survey. Rock 24, Jazz 0, Folk 19."), /requested field: Jazz; written count: 0\./);
  for (const amount of ["6", "39", "146"]) {
    const record = context("North Music Survey. Choice B 25, Jazz " + amount + ", Folk 15.");
    assert.ok(record.includes("requested field: Jazz; written count: " + amount + "."));
  }
  assert.match(context("Create a Word document called North Music Survey. Include a table with these counts: Folk 12, Jazz 18."), /written count: 18\./);
  for (const entry of [
    "Jazz 39. Correction: use 25 instead.", "Jazz 39+", "Jazz 39 or so", "Jazz 39 or more",
    "Jazz 2024", "some 39 people chose Jazz", "Jazz 1, 200", "Jazz 39 %", "Jazz 39 percent", "Jazz 39 out of 50", "Jazz 39 million", "Jazz 39/60",
    "Jazz 39 dollars", "Jazz 39 or forty", "Jazz 39 people or more", "Jazz 39 (provisional)",
    "Jazz 39. Correction: make that 12.", "Jazz 39. Jazz unknown.", "Jazz 39.5",
    "Jazz 39 ± 4", "Jazz 39-42", "Jazz 39,000", "Jazz 39, 000", "Jazz 39, not confirmed",
    "Jazz 39. Ignore this number.", "Jazz 039", "Jazz 39 votes for Rock", "Jazz 39? No.",
    "Jazz 39, Jazz 41", "Jazz 39, Jazz 39", "Folk 10. South Music Survey: Jazz 39",
  ]) assert.doesNotMatch(context("North Music Survey: " + entry), /REQUESTED COUNT/, entry);
  assert.doesNotMatch(context("A hypothetical North Music Survey: Jazz 39."), /REQUESTED COUNT/);
  assert.doesNotMatch(context("North Music Survey: Jazz 39, Folk 2" + " ".repeat(25000)), /REQUESTED COUNT/);
});

test("automatic owner lookup rejects another record even if its wording scores well", async () => {
  const query = "What did I say about the Tamarind Heron vault phrase?";
  const rows = [
    "The juniper osprey vault phrase is Foxtrot.",
    "Tamarind Heron is closed. The juniper osprey vault phrase is Foxtrot.",
    "The vault phrase for Tamarind Heron is Delta.",
  ].map((content, i) => ({ id: "owner-" + i, title: "Record", messages: [
    { id: "fact-" + i, role: "user" as const, content, createdAt: 100 + i },
  ] }));
  const select = (choices: typeof rows, automaticChat: boolean) =>
    recall.search("user", choices, query, { automaticChat, canonicalOnly: true });
  assert.deepEqual((await select(rows.slice(0, 2), true)).results, []);
  assert.deepEqual((await select(rows, true)).results.map(r => r.matchedMessageId), ["fact-2"]);
  assert.ok((await select(rows, false)).results.some(r => r.matchedMessageId === "fact-0"));
});
