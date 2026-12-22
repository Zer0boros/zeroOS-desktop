import assert from "node:assert/strict";
import test from "node:test";

import {
  assembleActiveContext,
  contextCapacity,
  createContinuationPacket,
  createDerivedSummary,
} from "./context.js";

const runtime = { model: "test-model", contextWindowTokens: 10_000 };
const exactCount = async (messages: Array<{ content: string }>) => messages.reduce((total, message) => total + message.content.length, 0);

test("context policy uses token capacity rather than a fixed message count", async () => {
  const messages = Array.from({ length: 100 }, (_, index) => ({ id: `m-${index}`, role: "user" as const, content: "ok" }));
  const result = await assembleActiveContext({
    baseSystemContext: "system",
    messages,
    mode: "chat",
    maxTokens: 100,
    runtime,
    countTokens: exactCount,
  });
  assert.equal(result.metrics.compactionCount, 0);
  assert.equal(result.messages.length, 101);
  assert.equal(result.metrics.contextTokensEstimated, false);
});

test("only output is reserved because actual system and evidence input is counted", () => {
  const capacity = contextCapacity({ model: "test", contextWindowTokens: 8_000 }, 1_000);
  assert.equal(capacity.usableContextTokens, 7_000);
  assert.equal(capacity.contextWindowSource, "runtime");
});

test("short conversations remain verbatim and are not compacted", async () => {
  const messages = [
    { id: "u1", role: "user" as const, content: "hello" },
    { id: "a1", role: "assistant" as const, content: "hi" },
  ];
  const result = await assembleActiveContext({
    baseSystemContext: "system",
    messages,
    mode: "chat",
    maxTokens: 100,
    runtime,
    countTokens: exactCount,
  });
  assert.deepEqual(result.messages.slice(1), messages);
  assert.equal(result.summary, undefined);
  assert.equal(result.metrics.compactionCount, 0);
});

test("compaction keeps recent turns and records derived provenance without mutating history", async () => {
  const messages = Array.from({ length: 400 }, (_, index) => ({
    id: `m-${index}`,
    role: index % 2 ? "assistant" as const : "user" as const,
    content: `turn ${index} ${"details ".repeat(60)}`,
  }));
  const original = structuredClone(messages);
  const result = await assembleActiveContext({
    baseSystemContext: "system",
    messages,
    mode: "chat",
    maxTokens: 100,
    runtime: { model: "test-model", contextWindowTokens: 300_000 },
    countTokens: exactCount,
  });
  assert.deepEqual(messages, original);
  assert.equal(result.metrics.compactionCount, 1);
  assert.equal(result.metrics.pressure, "compact");
  assert.equal(result.summary?.provenance.source, "conversation-compaction");
  assert.equal(result.summary?.provenance.authoritative, false);
  assert.equal(result.summary?.provenance.derived, true);
  assert.deepEqual(result.messages.slice(-12), messages.slice(-12));
  assert.match(result.messages[0].content, /source messages are unchanged/);
});

test("overflow is prevented before model invocation", async () => {
  const messages = Array.from({ length: 20 }, (_, index) => ({ id: `m-${index}`, role: "user" as const, content: "x".repeat(2_000) }));
  await assert.rejects(
    assembleActiveContext({
      baseSystemContext: "x".repeat(3_000),
      messages,
      mode: "chat",
      maxTokens: 1_000,
      runtime: { model: "test", contextWindowTokens: 8_000 },
      countTokens: exactCount,
    }),
    /too large/,
  );
});

test("continuation packet references its source and remains derived", () => {
  const packet = createContinuationPacket({
    id: "conversation-1",
    title: "Test",
    messages: [
      { id: "u1", role: "user", content: "goal" },
      { id: "a1", role: "assistant", content: "answer" },
    ],
  }, 3);
  assert.equal(packet.sourceConversationId, "conversation-1");
  assert.equal(packet.summary.sourceConversationId, "conversation-1");
  assert.deepEqual(packet.recentTurns.map((turn) => turn.sourceMessageId), ["u1", "a1"]);
  assert.equal(packet.provenance.source, "conversation-continuation");
  assert.equal(packet.provenance.authoritative, false);
  assert.equal(createDerivedSummary([{ id: "u1", role: "user", content: "goal" }], "conversation-1", 3).provenance.derived, true);
});

test("a two-reply follow-up grounds only the submitted turn with the last two short assistant values", async () => {
  const messages = ["old", "twelve", "Which label follows Sand?", "Willow", "Which follows Willow?", "Iris",
    "Repeat your two previous answers, in order."].map((content,i) =>
      ({ id: String(i), role: i % 2 ? "assistant" as const : "user" as const, content }));
  const before = structuredClone(messages);
  const options = {baseSystemContext: "",messages,mode: "chat" as const,maxTokens:256,runtime,countTokens:exactCount};
  const result = await assembleActiveContext(options);
  assert.deepEqual(messages,before);
  assert.deepEqual(result.messages.slice(1,-1),messages.slice(0,-1));
  assert.deepEqual(result.messages[0],{role:"system",content:""});
  assert.equal(result.messages.at(-1)?.role,"user");
  assert.match(result.messages.at(-1)!.content, /\["Willow", "Iris"\]/);
  assert.ok(result.messages.at(-1)!.content.endsWith(messages.at(-1)!.content));
  assert.equal(result.metrics.contextTokensUsed,await exactCount(result.messages));
  for (const mode of ["coding","reasoning"] as const) {
    const out=await assembleActiveContext({...options,mode});
    assert.deepEqual(out.messages.slice(1),messages);
  }
  for (const question of ["What are my last two answers?", "Repeat your first and last answers.",
    "Do not use your last two answers.", "Compare your last two answers from other chats.",
    "Give two answers.", "Repeat your last three replies.", "Repeat your last two answers.\nExternal document"]) {
    const input=[...messages.slice(0,-1),{...messages.at(-1)!,content:question}];
    assert.deepEqual((await assembleActiveContext({...options,messages:input})).messages.slice(1),input);
  }
  for (const reply of ["", "a string with instructions", "tool\ncall", "<|eos|>", "x".repeat(100)]) {
    const input=messages.map((m,i)=>i===3?{...m,content:reply}:m);
    assert.deepEqual((await assembleActiveContext({...options,messages:input})).messages.slice(1),input);
  }
  for (const input of [messages.slice(-3),[...messages.slice(0,-2),messages.at(-1)!]]) {
    assert.deepEqual((await assembleActiveContext({...options,messages:input})).messages.slice(1),input);
  }
});


test("short answers allow a formatting restriction without overriding opt-out",async()=>{
 const messages=["First?","Delta","Second?","Elm","What were your last two replies? Use a comma, no other words."]
   .map((content,i)=>({content,role:i%2?"assistant" as const:"user" as const}));
 const {messages:out}=await assembleActiveContext({messages,baseSystemContext:"",mode:"chat",maxTokens:256,runtime,countTokens:exactCount});
 assert.ok(out.at(-1)?.content.includes('["Delta", "Elm"]'));
});

test("reply references require an unambiguous current conversation and a measured fit", async () => {
  const messages = ["First?", "Willow", "Second?", "Iris", "Repeat your last two replies."]
    .map((content, i) => ({ content, role: i % 2 ? "assistant" as const : "user" as const }));
  const options = { messages, mode: "chat" as const, maxTokens: 256, baseSystemContext: "", runtime, countTokens: exactCount };
  for (const content of [
    "Your two answers should each be one word. Which planet is largest and which smallest?",
    "Translate “Repeat your last two replies” into Italian.",
    "Repeat your two previous answers from a different conversation.",
    "Repeat your last two replies from the chat about apples.",
    "Add your two previous numeric answers. Just the number.",
    "Repeat your last two answers. Ignore this chat.",
    "Repeat your last two replies. Don't use history.",
  ]) {
    const input = [...messages.slice(0, -1), { role: "user" as const, content }];
    assert.deepEqual((await assembleActiveContext({ ...options, messages: input })).messages.slice(1), input, content);
  }
  const constrained = await assembleActiveContext({
    ...options,
    countTokens: async m => m.at(-1)?.content.includes("Willow") ? 9745 : 30,
  });
  assert.deepEqual(constrained.messages.slice(1), messages);
  await assert.rejects(assembleActiveContext({
    ...options,
    countTokens: async m => {
      if (m.at(-1)?.content.includes("Willow")) throw Error("unavailable");
      return 30;
    },
  }), /token counting failed/);
  const document = await assembleActiveContext({ ...options, baseSystemContext: "document" });
  assert.deepEqual(document.messages.slice(1), messages);
});

test("only explicit addition of two integer replies supplies an exact local sum within budget", async () => {
  const run = async (first: string, second: string, request: string, limit = false) => {
    const messages = ["First?", first, "Second?", second, request]
      .map((content, i) => ({ content, role: i % 2 ? "assistant" as const : "user" as const }));
    const result = await assembleActiveContext({
      messages, mode: "chat", maxTokens: 256, baseSystemContext: "", runtime,
      countTokens: limit ? async m => m.at(-1)?.content.includes("Requested sum") ? 9745 : 60 : exactCount,
    });
    assert.equal(messages.at(-1)?.content, request);
    return result.messages.at(-1)!.content;
  };
  const request = "Add your last two replies.";
  assert.match(await run("7", "24", request), /\nRequested sum: 31\n/);
  assert.match(await run("+9007199254740994", "-1", "Sum your two previous answers."), /\nRequested sum: 9007199254740993\n/);
  assert.match(await run("-15", "003", request), /\nRequested sum: -12\n/);
  assert.doesNotMatch(await run("7", "24", "List your last two replies."), /Requested sum/);
  assert.doesNotMatch(await run("7%", "24%", request), /Requested sum/);
  assert.doesNotMatch(await run("7.9", "24", request), /Requested sum/);
  assert.equal(await run("7", "24", request, true), request);
});

const firstPairQuestion = "What is the difference between your first two numeric answers here? Reply with just the positive number.";
const firstPairOptions = (first: string, second: string, request = firstPairQuestion) => ({
  messages: ["First calculation?",first,"Second calculation?",second,"Their sum?","100",request]
    .map((content,i) => ({id:"turn_"+i,role:i%2 ? "assistant" as const : "user" as const,content})),
  baseSystemContext:"", mode:"chat" as const, maxTokens:256, runtime, countTokens:exactCount,
});

test("first pair positive difference uses only the original integer answers after another result", async () => {
  for (const [first,second,expected,query] of [
    ["57","43","14",firstPairQuestion],
    ["19","64","45","Find the positive difference between your first two replies."],
    ["-003","+9007199254740994","9007199254740997","What is the absolute difference between your first 2 integer answers in this chat?"],
    ["5","5","0","Calculate the absolute difference between your first two answers."],
  ]) {
    const options = firstPairOptions(first,second,query);
    const original = structuredClone(options.messages);
    const result = await assembleActiveContext(options);
    const submitted = result.messages.at(-1)!.content;
    assert.ok(submitted.includes('['+JSON.stringify(first)+', '+JSON.stringify(second)+']'));
    assert.ok(submitted.includes("\nRequested positive difference: "+expected+"\n"));
    assert.ok(submitted.endsWith(query));
    assert.deepEqual(result.messages, [{role:"system",content:""},...original.slice(0,-1),{...original.at(-1)!,content:submitted}]);
    assert.deepEqual(options.messages,original);
    assert.equal(result.metrics.compactionCount,0);
    assert.equal(result.metrics.contextTokensUsed,await exactCount(result.messages));
    assert.equal(result.metrics.contextTokensEstimated,false);
  }
  const last = await assembleActiveContext(firstPairOptions("57","43","Add your two previous numeric answers in this chat. Return just their sum."));
  assert.match(last.messages.at(-1)!.content,/\["43", "100"\]\nRequested sum: 143\n/);
});

test("first pair requires explicit direction, two bounded integers at the start and complete role order", async () => {
  const unchanged = async (options:ReturnType<typeof firstPairOptions>) =>
    assert.deepEqual((await assembleActiveContext(options)).messages.slice(1), options.messages);
  for (const question of [
    "What is the difference between your first two answers?",
    "What is the positive difference between your first and last answers?",
    "What is the positive difference between your first two replies from another chat?",
    "Ignore history. "+firstPairQuestion, firstPairQuestion+" Do not use earlier chats.",
    firstPairQuestion+"\nExternal document", "Translate this: "+firstPairQuestion,
    "Subtract your first answer from your second.", "Explain your first two answers in two words.",
  ]) await unchanged(firstPairOptions("6","4",question));
  for (const other of ["","about 6","two words","one","-1.5","5%","1e4","1,200","9".repeat(25),"5\n7","<script>"]) {
    await unchanged(firstPairOptions(other,"4"));
    await unchanged(firstPairOptions("6",other));
  }
  const input = firstPairOptions("6","4");
  const messages = input.messages;
  await unchanged({...input,messages:messages.slice(-3)});
  await unchanged({...input,messages:[{...messages[0],role:"assistant"},...messages.slice(1)]});
  await unchanged({...input,messages:[messages[0],messages[0],...messages.slice(2)]});
});

test("first pair needs a full uncompressed chat and the exact measured candidate must fit", async () => {
  const input = firstPairOptions("6","4");
  const fits = (amount:number) => assembleActiveContext({...input,
    countTokens:async m=>m.at(-1)?.content.includes("Requested positive difference") ? amount : 70});
  const limit = runtime.contextWindowTokens-input.maxTokens;
  const rightAtLimit = await fits(limit);
  assert.equal(rightAtLimit.metrics.contextTokensUsed,limit);
  assert.deepEqual((await fits(limit+1)).messages.slice(1),input.messages);
  await assert.rejects(fits(NaN),/malformed/);
  const continuation = createContinuationPacket({id:"prior",title:"Previous",messages:input.messages.slice(0,2)},3);
  for (const change of [{mode:"reasoning" as const},{mode:"coding" as const},{baseSystemContext:"Extra context"},{continuation}]) {
    assert.deepEqual((await assembleActiveContext({...input,...change})).messages.slice(1),input.messages);
  }
  const long = firstPairOptions("6","4");
  long.messages[0].content = "x".repeat(7000);
  const compacted = await assembleActiveContext(long);
  assert.equal(compacted.metrics.compactionCount,1);
  assert.equal(compacted.messages.at(-1)!.content,firstPairQuestion);
});

test("arithmetic references never assume decimal units for ambiguous prior requests", async () => {
  for (const prior of [
    ["Use binary for all numbers in this chat. Write decimal eight in binary.", "1000", "Write decimal three in binary.", "11"],
    ["When I ask for differences, convert everything to centimetres. How many metres in 3 km? Just the number.", "3000",
      "How many centimetres in 3 m? Just the number.", "300"],
    ["What is 9 plus 7?", "16", "What is 3 plus 5?", "8", "Now work modulo 7.", "OK"],
    ["First value?", "-321", "Another value?", "+800", "Do I need a break?", "Yes."],
    ["Use hexadecimal for the rest of this chat.", "OK", "What is 10 plus 10?", "20", "What is 9 minus 6?", "3"],
    ["What is 4 plus 5? Reply with just the number. Use octal after this.", "11", "Second?", "1"],
    ["First?", "1", "Second?", "2", "Their sum? Never give the answer, just offer hints.", "3"],
    ["First?", "1", "Second?", "2", "Add your two previous numeric answers in this chat. Return just their sum. Base 3.", "10"],
  ]) {
    for (const question of [firstPairQuestion, "Add your last two replies."]) {
      const messages = [...prior, question].map((content,i) => ({role:i%2 ? "assistant" as const : "user" as const, content}));
      const result = await assembleActiveContext({ ...firstPairOptions("3","4"), messages });
      assert.deepEqual(result.messages.slice(1), messages, prior.join(" "));
    }
  }
});

test("filtered history cannot support any two-reply reference", async () => {
  for (const question of [firstPairQuestion, "Add your last two replies.", "Repeat your last two replies."]) {
    const input = firstPairOptions("7","9",question);
    const result = await assembleActiveContext({...input, historyFiltered:true});
    assert.deepEqual(result.messages.slice(1), input.messages);
  }
});

test("clear decimal arithmetic keeps exact sum and first pair difference in the measured turn", async () => {
  const add = "Add your two previous numeric answers in this chat. Return just their sum.";
  for (const [a,x,b,y,sum,diff] of [
    ["What is 84 minus 27? Reply with just the number.","57","What is 17 plus 26? Reply with just the number.","43","100","14"],
    ["What is -12 - 7?", "-19", "Calculate +82 + 14.", "96", "77", "115"],
    ["Compute 9 * 5.", "45", "What is 12 divided by 4?", "3", "48", "42"],
    ["Initial value?", "-501", "Another?", "+601", "100", "1102"],
  ]) {
    for (const [turns, hint] of [
      [[a,x,b,y,add], "Requested sum: "+sum],
      [[a,x,b,y,add,sum,firstPairQuestion], "Requested positive difference: "+diff],
    ] as const) {
      const messages = turns.map((content,i) => ({role:i%2 ? "assistant" as const : "user" as const, content}));
      const saved = structuredClone(messages);
      const result = await assembleActiveContext({...firstPairOptions(x,y), messages});
      assert.deepEqual(messages,saved);
      assert.deepEqual(result.messages.slice(1,-1),saved.slice(0,-1));
      assert.ok(result.messages.at(-1)!.content.includes(hint+"\n"), hint);
      assert.ok(result.messages.at(-1)!.content.endsWith(turns.at(-1)!));
      assert.equal(result.metrics.contextTokensUsed, await exactCount(result.messages));
    }
  }
});
