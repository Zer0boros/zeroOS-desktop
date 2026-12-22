import assert from "node:assert/strict";
import test from "node:test";

import { assembleActiveContext, derivedCompactionContext } from "./context.js";
import {
  PHONE_HISTORY_DEFAULTS,
  PHONE_SUMMARY_RESERVE_TOKENS,
  PHONE_SUMMARY_SEPARATOR,
  PhoneHistoryTooLarge,
  buildPhoneHistoryWindow,
  phoneHistoryBudgetTokens,
  tryBuildPhoneHistoryWindow,
  type PhoneHistoryMessage,
} from "./phoneHistoryWindow.js";

const byThree = (text: string) => Math.ceil(text.length / 3);
const chat = (n: number, size = 30): PhoneHistoryMessage[] =>
  Array.from({ length: n }, (_, i) => ({ id: `m${i}`, role: i % 2 === 0 ? "user" : "assistant", content: `${i}`.padEnd(size, "x") }));
const SUMMARY_HEAD = "DERIVED CONVERSATION COMPACTION";
// String.prototype.isWellFormed without the es2024 lib: no lone UTF-16 surrogate.
const wellFormed = (text: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);

test("everything fits: nothing trimmed, nothing summarised, ids in order", () => {
  const messages = chat(5);
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 1000, countTokens: byThree });
  assert.deepEqual(w.messages, messages.map(({ role, content }) => ({ role, content })));
  assert.equal(w.trimmed, false); assert.equal(w.droppedCount, 0); assert.equal(w.summaryIncluded, false);
  assert.equal(w.usedTokens, 50);
  assert.deepEqual(w.includedTurnIds, ["m0", "m1", "m2", "m3", "m4"]);
});

test("boundary: budget exactly equal to the whole chat keeps all; one token less drops the oldest pair", () => {
  const messages = chat(5); // 5 x 10 tokens
  assert.equal(buildPhoneHistoryWindow({ messages, budgetTokens: 50, countTokens: byThree }).droppedCount, 0);
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 49, countTokens: () => 10 });
  // newest-first units: [m4], [m2,m3], [m0,m1]; the oldest pair goes whole.
  assert.equal(w.droppedCount, 2); assert.deepEqual(w.includedTurnIds, ["m2", "m3", "m4"]);
  // With a flat counter the folded first turn still costs 10, so the summary fits.
  assert.equal(w.summaryIncluded, true); assert.ok(w.messages[0].content.startsWith(SUMMARY_HEAD));
  assert.equal(w.usedTokens, 30);
  assert.ok(w.usedTokens <= 49);
});

test("pairs are never split and the window starts with a user turn", () => {
  const messages = chat(9); // u a u a u a u a u
  for (let budget = 10; budget <= 90; budget += 1) {
    const w = buildPhoneHistoryWindow({ messages, budgetTokens: budget, countTokens: () => 10 });
    assert.equal(w.messages[0].role, "user", `budget ${budget}`);
    assert.equal((w.messages.length - 1) % 2, 0, `budget ${budget}: pairs kept whole`);
    assert.ok(w.usedTokens <= budget);
    assert.equal(w.droppedCount + w.messages.length, messages.length);
  }
});

test("window is a contiguous newest suffix: an older small pair is never kept past a pair that didn't fit", () => {
  const messages: PhoneHistoryMessage[] = [
    { role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c".repeat(3000) }, { role: "assistant", content: "d" }, { role: "user", content: "e" },
  ];
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 3, countTokens: byThree });
  assert.deepEqual(w.includedTurnIds, ["idx:4"]); assert.equal(w.droppedCount, 4);
});

test("a leading assistant (no user before it) is dropped so the window starts with user", () => {
  const messages: PhoneHistoryMessage[] = [
    { role: "assistant", content: "welcome" }, { role: "assistant", content: "second" }, { role: "user", content: "hi" },
  ];
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 10_000, countTokens: byThree });
  assert.equal(w.messages[0].role, "user"); assert.equal(w.droppedCount, 2); assert.equal(w.trimmed, true);
  assert.equal(w.summaryIncluded, true);
  assert.ok(w.messages[0].content.startsWith(SUMMARY_HEAD));
  assert.ok(w.messages[0].content.endsWith(`${PHONE_SUMMARY_SEPARATOR}hi`));
  assert.deepEqual(w.includedTurnIds, ["idx:2"]);
});

test("consecutive user turns stay as they are (no merging), unpaired units are whole", () => {
  const messages: PhoneHistoryMessage[] = [
    { role: "user", content: "a".repeat(30) }, { role: "user", content: "b".repeat(30) }, { role: "assistant", content: "c".repeat(30) }, { role: "user", content: "d".repeat(30) },
  ];
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 30, countTokens: byThree });
  assert.deepEqual(w.includedTurnIds, ["idx:1", "idx:2", "idx:3"]);
});

test("a 200k+ character chat (rejected today at mlxRuntime.ts:645) now fits 16000 tokens", () => {
  const messages = chat(501, 500); // 250,500 chars
  assert.ok(messages.reduce((n, m) => n + m.content.length, 0) > 200_000);
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 16_000, countTokens: byThree });
  assert.ok(w.usedTokens <= 16_000);
  // Option B: the 1,500-token reserve carries the summary for ordinary 500-char turns.
  assert.equal(w.trimmed, true); assert.equal(w.summaryIncluded, true);
  assert.ok(w.messages[0].content.startsWith(SUMMARY_HEAD));
  const recent = messages.slice(w.droppedCount).reduce((n, m) => n + byThree(m.content), 0);
  assert.ok(recent <= 16_000 - PHONE_SUMMARY_RESERVE_TOKENS, "recent turns stay out of the reserve");
  assert.deepEqual([w.droppedCount, w.usedTokens], [416, 15_845]);
  // Reserve 0 is the earlier rule: newest turns take everything and no summary fits.
  const old = buildPhoneHistoryWindow({ messages, budgetTokens: 16_000, countTokens: byThree, summaryReserveTokens: 0 });
  assert.equal(old.summaryIncluded, false); assert.deepEqual([old.droppedCount, old.usedTokens], [406, 15_865]);
  assert.equal(w.messages.at(-1)!.content, messages.at(-1)!.content);
  assert.ok(w.messages.reduce((n, m) => n + m.content.length, 0) <= 48_000);
  assert.equal(w.messages[0].role, "user");
  assert.equal(w.droppedCount + w.messages.length, messages.length);
});

test("long chat of large turns: leftover room carries a shrunk summary within 16000", () => {
  const messages = chat(251, 3000); // 753,000 chars
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 16_000, countTokens: byThree, summaryReserveTokens: 0 });
  assert.equal(w.summaryIncluded, true); assert.ok(w.usedTokens <= 16_000);
  const b = buildPhoneHistoryWindow({ messages, budgetTokens: 16_000, countTokens: byThree });
  assert.equal(b.summaryIncluded, true); assert.ok(b.usedTokens <= 16_000); assert.equal(b.includedTurnIds[0], "m238");
  assert.deepEqual(w.includedTurnIds, ["m236", "m237", "m238", "m239", "m240", "m241", "m242", "m243", "m244", "m245", "m246", "m247", "m248", "m249", "m250"]);
  assert.ok(w.messages[0].content.startsWith(SUMMARY_HEAD));
  assert.equal(w.messages.at(-1)!.content, messages.at(-1)!.content);
});

test("newest turn over budget: core throws PhoneHistoryTooLarge without message text; try-entry returns a typed refusal", () => {
  const secret = "private words ".repeat(100);
  const messages: PhoneHistoryMessage[] = [{ role: "user", content: "old" }, { role: "assistant", content: "ok" }, { role: "user", content: secret }];
  assert.throws(() => buildPhoneHistoryWindow({ messages, budgetTokens: 100, countTokens: byThree }), (error: unknown) => {
    assert.ok(error instanceof PhoneHistoryTooLarge); assert.ok(error instanceof Error);
    assert.equal(error.name, "PhoneHistoryTooLarge");
    assert.equal(error.newestTurnTokens, 467); assert.equal(error.budgetTokens, 100);
    assert.ok(!error.message.includes("private"));
    return true;
  });
  const r = tryBuildPhoneHistoryWindow({ messages, countTokens: byThree, budget: { maxPromptTokens: 100, replyCapTokens: 2700 } });
  assert.deepEqual(r, { ok: false, reason: "newest-turn-too-large", newestTurnTokens: 467, budgetTokens: 100 });
});

test("newest turn exactly at the budget is kept alone; older turns dropped and summary omitted", () => {
  const messages = chat(3);
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 10, countTokens: byThree });
  assert.deepEqual(w.includedTurnIds, ["m2"]); assert.equal(w.droppedCount, 2);
  assert.equal(w.summaryIncluded, false); assert.equal(w.messages[0].content, messages[2].content); assert.equal(w.usedTokens, 10);
});

test("one turn, and invalid input (empty, last not user, bad role/count) is a TypeError", () => {
  const w = buildPhoneHistoryWindow({ messages: [{ role: "user", content: "" }], budgetTokens: 0, countTokens: byThree });
  assert.deepEqual(w, { messages: [{ role: "user", content: "" }], trimmed: false, droppedCount: 0, summaryIncluded: false, usedTokens: 0, includedTurnIds: ["idx:0"] });
  assert.throws(() => buildPhoneHistoryWindow({ messages: [], budgetTokens: 10, countTokens: byThree }), TypeError);
  assert.throws(() => buildPhoneHistoryWindow({ messages: [{ role: "assistant", content: "x" }], budgetTokens: 10, countTokens: byThree }), TypeError);
  assert.throws(() => buildPhoneHistoryWindow({ messages: [{ role: "system" as "user", content: "x" }], budgetTokens: 10, countTokens: byThree }), TypeError);
  assert.throws(() => buildPhoneHistoryWindow({ messages: [{ role: "user", content: "x" }], budgetTokens: NaN, countTokens: byThree }), TypeError);
  assert.throws(() => buildPhoneHistoryWindow({ messages: [{ role: "user", content: "x" }], budgetTokens: 10, countTokens: () => -1 }), TypeError);
  assert.throws(() => buildPhoneHistoryWindow({ messages: [{ role: "user", content: "x" }], budgetTokens: 10, countTokens: () => Infinity }), TypeError);
  assert.throws(() => tryBuildPhoneHistoryWindow({ messages: [], countTokens: byThree, budget: { maxPromptTokens: 10, replyCapTokens: 1 } }), TypeError);
});

test("unicode: emoji and surrogate pairs at window boundaries are never split; summary text is well-formed UTF-16", () => {
  const emoji = "😀"; // 2 UTF-16 units
  const messages: PhoneHistoryMessage[] = Array.from({ length: 13 }, (_, i) => ({
    id: `e${i}`, role: i % 2 === 0 ? "user" : "assistant", content: emoji.repeat(i === 0 ? 800 : 15) + "é👍🏽",
  }));
  for (const budget of [20, 33, 47, 120, 600, 900]) {
    const w = buildPhoneHistoryWindow({ messages, budgetTokens: budget, countTokens: byThree });
    for (const [offset, m] of w.messages.entries()) {
      assert.equal(wellFormed(m.content), true, `budget ${budget}`);
      const source = messages[messages.length - w.messages.length + offset].content;
      assert.ok(m.content === source || m.content.endsWith(PHONE_SUMMARY_SEPARATOR + source));
    }
  }
  // The excerpt cut at 1000 UTF-16 units falls inside a surrogate pair; context.ts JSON-escapes it.
  const block = derivedCompactionContext([{ id: "e0", role: "user", content: "a" + emoji.repeat(800) }]);
  assert.equal(wellFormed(block), true);
  assert.equal(wellFormed("a\uD83D"), false); assert.equal(wellFormed("\uDE00a"), false); assert.equal(wellFormed("😀"), true);
});

test("the summary is exactly context.ts's derived compaction for the same older turns (web path parity)", async () => {
  const messages = Array.from({ length: 13 }, (_, i) => ({
    id: `p${i}`, role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
    content: i === 0 ? "Goal: we must decide on `ProjectX` next" : `Turn ${i} we agreed to avoid Foobar and will use Thing${i}`.padEnd(200, "."),
  }));
  // Count only chat turns so the web path's compaction succeeds regardless of its summary size.
  const counter = async (list: Array<{ role: string; content: string }>) => list.reduce((n, m) => n + (m.role === "system" ? 0 : m.content.length), 0);
  const web = await assembleActiveContext({ baseSystemContext: "S", messages, mode: "chat", maxTokens: 100, runtime: { model: "m", contextWindowTokens: 3_000 }, countTokens: counter });
  assert.ok(web.summary, "web path compacted");
  const omitted = messages.filter((m) => web.summary!.sourceMessageIds.includes(m.id));
  const webBlock = web.messages[0].content.slice("S\n\n".length);
  assert.equal(derivedCompactionContext(omitted), webBlock);

  // Phone window over the same chat, sized so the same turns are dropped.
  const kept = messages.length - omitted.length;
  const keptChars = messages.slice(-kept).reduce((n, m) => n + m.content.length, 0);
  assert.equal(messages[omitted.length].role, "user");
  // The summary is made free here so the phone boundary is set by the kept turns alone, like the web path's.
  const free = (t: string) => (t.startsWith(SUMMARY_HEAD) ? t.length - webBlock.length - PHONE_SUMMARY_SEPARATOR.length : t.length);
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: keptChars, countTokens: free, summaryReserveTokens: 0 });
  assert.equal(w.droppedCount, omitted.length);
  assert.equal(w.summaryIncluded, true);
  assert.equal(w.messages[0].content, `${webBlock}${PHONE_SUMMARY_SEPARATOR}${messages[omitted.length].content}`);
});

test("summary shrinks deterministically (newest omitted turns, halving) and kept turns win over it", () => {
  const messages = chat(41, 3000);
  const count = (t: string) => t.length;
  const keptTail = messages.slice(-3).reduce((n, m) => n + m.content.length, 0);
  const roomFor = (take: number, dropped: number) =>
    derivedCompactionContext(messages.slice(0, dropped).map((m, i) => ({ role: m.role, content: m.content, id: m.id ?? `idx:${i}` })).slice(-take)).length + PHONE_SUMMARY_SEPARATOR.length;
  assert.ok(roomFor(2, 38) > roomFor(1, 38) && roomFor(1, 38) < 6000);
  // Budget fits 3 kept turns plus the 1-turn summary only (not 2, not all).
  const budget = keptTail + roomFor(1, 38);
  const tight = buildPhoneHistoryWindow({ messages, budgetTokens: budget, countTokens: count });
  assert.deepEqual(tight.includedTurnIds, ["m38", "m39", "m40"]);
  assert.equal(tight.summaryIncluded, true);
  assert.equal(tight.messages[0].content, derivedCompactionContext([{ ...messages[37], id: "m37" }]) + PHONE_SUMMARY_SEPARATOR + messages[38].content);
  assert.ok(tight.messages[0].content.includes('["m37"]'));
  // One char less: summary omitted, the kept turns stay.
  const none = buildPhoneHistoryWindow({ messages, budgetTokens: budget - 1, countTokens: count });
  assert.deepEqual(none.includedTurnIds, ["m38", "m39", "m40"]); assert.equal(none.summaryIncluded, false);
  assert.equal(none.trimmed, true); assert.equal(none.usedTokens, keptTail);
});

test("deterministic and stateless: equal input gives equal output, input is not mutated, calls don't influence each other", () => {
  const messages = Object.freeze(chat(61, 120).map((m) => Object.freeze({ ...m })));
  const snapshot = JSON.stringify(messages);
  const a = buildPhoneHistoryWindow({ messages, budgetTokens: 900, countTokens: byThree });
  const other = buildPhoneHistoryWindow({ messages: chat(7), budgetTokens: 25, countTokens: () => 5 });
  const b = buildPhoneHistoryWindow({ messages, budgetTokens: 900, countTokens: byThree });
  assert.deepEqual(a, b); assert.notDeepEqual(a, other);
  assert.equal(JSON.stringify(messages), snapshot);
  a.messages[0].content = "mutated"; a.includedTurnIds.push("x");
  assert.deepEqual(buildPhoneHistoryWindow({ messages, budgetTokens: 900, countTokens: byThree }), b);
});

test("never logs: no console output while building", () => {
  const seen: unknown[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const key of Object.keys(saved) as Array<keyof typeof saved>) console[key] = (...args: unknown[]) => { seen.push(args); };
  try {
    buildPhoneHistoryWindow({ messages: chat(301, 300), budgetTokens: 2_000, countTokens: byThree });
    tryBuildPhoneHistoryWindow({ messages: [{ role: "user", content: "x".repeat(99) }], countTokens: byThree, budget: { maxPromptTokens: 1, replyCapTokens: 0 } });
  } finally { Object.assign(console, saved); }
  assert.equal(seen.length, 0);
});

test("budget maths: SE's numbers give a ~24,473-token time limit, so 16000 binds", () => {
  const d = PHONE_HISTORY_DEFAULTS;
  assert.equal(phoneHistoryBudgetTokens({ maxPromptTokens: 1e9, replyCapTokens: d.replyCapTokens, timeBudgetMs: d.timeBudgetMs }), 24_473);
  assert.equal(phoneHistoryBudgetTokens({ maxPromptTokens: 16_000, replyCapTokens: 2_700, timeBudgetMs: 240_000, prefillTokensPerSec: 250, decodeTokensPerSec: 19 }), 16_000);
  assert.equal(phoneHistoryBudgetTokens({ maxPromptTokens: 16_000, replyCapTokens: 2_700 }), 16_000, "no time fields: ceiling only");
  assert.equal(phoneHistoryBudgetTokens({ maxPromptTokens: 16_000, replyCapTokens: 2_700, systemTokens: 500 }), 15_500);
  // 120 s with a 2700 reply leaves negative reading time: clamped at 0.
  assert.equal(phoneHistoryBudgetTokens({ maxPromptTokens: 16_000, replyCapTokens: 2_700, timeBudgetMs: 120_000 }), 0);
  // 120 s at 256 reply: (120 - 256/19) * 250 = 26631.57 -> 26631, ceiling 30000 -> 26631.
  assert.equal(phoneHistoryBudgetTokens({ maxPromptTokens: 30_000, replyCapTokens: 256, timeBudgetMs: 120_000 }), 26_631);
  assert.equal(phoneHistoryBudgetTokens({ maxPromptTokens: 100, replyCapTokens: 0, systemTokens: 500 }), 0);
  assert.equal(phoneHistoryBudgetTokens({ maxPromptTokens: 100.9, replyCapTokens: 0 }), 100);
  for (const bad of [{ maxPromptTokens: -1, replyCapTokens: 1 }, { maxPromptTokens: 1, replyCapTokens: NaN }, { maxPromptTokens: 1, replyCapTokens: 1, timeBudgetMs: 1, prefillTokensPerSec: 0 }, { maxPromptTokens: 1, replyCapTokens: 1, timeBudgetMs: 1, decodeTokensPerSec: 0 }, { maxPromptTokens: 1, replyCapTokens: 1, systemTokens: -5 }]) {
    assert.throws(() => phoneHistoryBudgetTokens(bad), TypeError);
  }
});

test("try-entry: ok result carries budgetTokens and equals the core window at that budget", () => {
  const messages = chat(501, 500);
  const budget = { maxPromptTokens: 16_000, replyCapTokens: 2_700, timeBudgetMs: 240_000 };
  const r = tryBuildPhoneHistoryWindow({ messages, countTokens: byThree, budget });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.budgetTokens, 16_000);
  const { ok: _ok, budgetTokens: _b, ...window } = r;
  assert.deepEqual(window, buildPhoneHistoryWindow({ messages, budgetTokens: 16_000, countTokens: byThree }));
  const zero = tryBuildPhoneHistoryWindow({ messages, countTokens: byThree, budget: { ...budget, timeBudgetMs: 120_000 } });
  assert.deepEqual(zero, { ok: false, reason: "newest-turn-too-large", newestTurnTokens: 167, budgetTokens: 0 });
});

// ---- Option B (Owner ruling t713u): a fixed summary reserve inside the same budget ----

// Flat 10 tokens per turn; the folded first message costs 25, so a summary costs 15 on top.
const flat = (t: string) => (t.startsWith(SUMMARY_HEAD) ? 25 : 10);

test("reserve: default is 1500 and exported; a chat that fits is unchanged whatever the reserve", () => {
  assert.equal(PHONE_SUMMARY_RESERVE_TOKENS, 1_500);
  const messages = chat(21);
  const a = buildPhoneHistoryWindow({ messages, budgetTokens: 210, countTokens: flat });
  assert.deepEqual(a, buildPhoneHistoryWindow({ messages, budgetTokens: 210, countTokens: flat, summaryReserveTokens: 0 }));
  assert.deepEqual(a, buildPhoneHistoryWindow({ messages, budgetTokens: 210, countTokens: flat, summaryReserveTokens: 200 }));
  assert.equal(a.trimmed, false); assert.equal(a.summaryIncluded, false); assert.equal(a.usedTokens, 210);
});

test("reserve honoured exactly: recent turns fill budget - reserve, the summary of all dropped turns goes in the reserve", () => {
  const messages = chat(21); // units newest first: [m20], [m18,m19], ...
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 100, countTokens: flat, summaryReserveTokens: 30 });
  // 100 - 30 = 70 = m20 + three pairs; the summary costs 15, so the refill (limit 85) adds no whole pair.
  assert.deepEqual(w.includedTurnIds, ["m14", "m15", "m16", "m17", "m18", "m19", "m20"]);
  assert.equal(w.summaryIncluded, true); assert.equal(w.usedTokens, 85); assert.equal(w.droppedCount, 14);
  assert.equal(w.messages[0].content, derivedCompactionContext(messages.slice(0, 14).map((m) => ({ ...m, id: m.id! }))) + PHONE_SUMMARY_SEPARATOR + messages[14].content);
  // Without the reserve the same budget keeps more turns and no summary room is held.
  const old = buildPhoneHistoryWindow({ messages, budgetTokens: 100, countTokens: flat, summaryReserveTokens: 0 });
  assert.equal(old.includedTurnIds.length, 9); assert.equal(old.summaryIncluded, false);
});

test("refill: one pass moves unused reserve back to recent turns when the summary is small", () => {
  const messages = chat(21);
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 100, countTokens: flat, summaryReserveTokens: 50 });
  // First pass: 100 - 50 = 50 -> m16..m20; summary 15 -> 65. Refill under 100 - 15 = 85 -> m14..m20, summary again fits.
  assert.deepEqual(w.includedTurnIds, ["m14", "m15", "m16", "m17", "m18", "m19", "m20"]);
  assert.equal(w.usedTokens, 85); assert.equal(w.summaryIncluded, true); assert.ok(w.usedTokens <= 100);
  assert.ok(w.messages[0].content.includes('"m13"') && !w.messages[0].content.includes('"m14"'));
});

test("reserve shrinks for a big newest turn; the newest turn wins and nothing newly refuses", () => {
  const big = { role: "user" as const, content: "z".repeat(45_000) }; // 15,000 tokens by chars/3
  const messages = [...chat(40, 500), big];
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 16_000, countTokens: byThree });
  assert.deepEqual(w.includedTurnIds, ["idx:40"]); assert.equal(w.droppedCount, 40);
  assert.ok(w.usedTokens <= 16_000); assert.equal(w.summaryIncluded, true); // shrunk into the 1,000 left
  assert.ok(w.messages[0].content.endsWith(PHONE_SUMMARY_SEPARATOR + big.content));
  // Newest exactly at the budget: reserve shrinks to 0, still answered (no summary, as before).
  const exact = [...chat(40, 500), { role: "user" as const, content: "z".repeat(48_000) }];
  const e = buildPhoneHistoryWindow({ messages: exact, budgetTokens: 16_000, countTokens: byThree });
  assert.equal(e.usedTokens, 16_000); assert.equal(e.summaryIncluded, false); assert.deepEqual(e.includedTurnIds, ["idx:40"]);
  // Over budget alone: same refusal as before.
  assert.throws(() => buildPhoneHistoryWindow({ messages: [...chat(4), { role: "user", content: "z".repeat(48_003) }], budgetTokens: 16_000, countTokens: byThree }), PhoneHistoryTooLarge);
});

test("reserve: a summary too big for any room falls back to the earlier rule (reserve never wastes turns)", () => {
  const messages = chat(21);
  const huge = (t: string) => (t.startsWith(SUMMARY_HEAD) ? 1_000 : 10);
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 100, countTokens: huge, summaryReserveTokens: 30 });
  assert.deepEqual(w, buildPhoneHistoryWindow({ messages, budgetTokens: 100, countTokens: huge, summaryReserveTokens: 0 }));
  assert.equal(w.summaryIncluded, false); assert.equal(w.includedTurnIds.length, 9);
});

test("reserve: total never exceeds the budget across many sizes; deterministic; try-entry passes the reserve", () => {
  const messages = chat(301, 700);
  for (let budget = 300; budget <= 20_000; budget += 997) {
    for (const reserve of [0, 1, 250, 1_500, 5_000, 50_000]) {
      const w = buildPhoneHistoryWindow({ messages, budgetTokens: budget, countTokens: byThree, summaryReserveTokens: reserve });
      assert.ok(w.usedTokens <= budget, `${budget}/${reserve}`);
      assert.equal(w.messages[0].role, "user");
      assert.deepEqual(w, buildPhoneHistoryWindow({ messages, budgetTokens: budget, countTokens: byThree, summaryReserveTokens: reserve }));
    }
  }
  const r = tryBuildPhoneHistoryWindow({ messages, countTokens: byThree, budget: { maxPromptTokens: 16_000, replyCapTokens: 2_700 }, summaryReserveTokens: 0 });
  assert.ok(r.ok);
  const { ok: _o, budgetTokens: _b, ...rest } = r;
  assert.deepEqual(rest, buildPhoneHistoryWindow({ messages, budgetTokens: 16_000, countTokens: byThree, summaryReserveTokens: 0 }));
  assert.throws(() => buildPhoneHistoryWindow({ messages, budgetTokens: 100, countTokens: byThree, summaryReserveTokens: -1 }), TypeError);
  assert.throws(() => buildPhoneHistoryWindow({ messages, budgetTokens: 100, countTokens: byThree, summaryReserveTokens: NaN }), TypeError);
});

test("refill is kept only when the new summary again covers every dropped turn; otherwise the first pass stands", () => {
  const messages = chat(21);
  // Summary cost depends on how many turns it covers: 14 covered -> 40 (too big for the room), others -> 15.
  const covered = (t: string) => (JSON.parse(/Summary source coverage IDs: (\[.*?\])\n/.exec(t)![1]) as string[]).length;
  const picky = (t: string) => (t.startsWith(SUMMARY_HEAD) ? 10 + (covered(t) % 4 === 2 ? 40 : 15) : 10);
  const w = buildPhoneHistoryWindow({ messages, budgetTokens: 100, countTokens: picky, summaryReserveTokens: 50 });
  // First pass: m16..m20 (50) + summary of all 16 dropped (15) = 65. The refill to m14 would need a
  // 40-token summary of 14 turns (only a 7-turn summary fits), so it is rejected.
  assert.deepEqual(w.includedTurnIds, ["m16", "m17", "m18", "m19", "m20"]);
  assert.equal(w.usedTokens, 65); assert.equal(covered(w.messages[0].content), 16);
});
