// 205 S6 R8 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md section 9, K3; lead 26 option E). Routine guard of
// the Recall relevance floor against its recorded check (server/fixtures/recall-e5/floor-result.json). Option E is a rule
// change made after two measured sets ended in STOP: a FIXED floor, accepted only on a third, held-out set frozen before
// measurement, if at least 90 % of its relevant pairs are at or above the floor and at most 10 % of its unrelated pairs are.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import test from "node:test";
import { SEMANTIC_MODEL_METADATA } from "./semanticExecution.js";
import { SEMANTIC_RELEVANCE_FLOOR } from "./semanticRecall.js";

type Pair = { id: string; label: "relevant" | "irrelevant"; kind: string; language: string; lang: string; passageChars: number; lengthClass: "short" | "long"; similarity: number };
type Counts = { relevantPass: number; relevantTotal: number; unrelatedLeak: number; unrelatedTotal: number };
type EarlierSet = { file: string; commit: string; sha256: string; freeze: string; rule: string; outcome: string; Rmin: number; Imax: number };
type FloorResult = {
  rule: string;
  decidedBy: string;
  decidedOn: string;
  ruleChangedAfterMeasuring: { statement: string; sets: EarlierSet[] };
  floor: number;
  thresholds: { relevantPassMin: number; unrelatedLeakMax: number };
  heldoutSet: { file: string; sha256: string; commit: string; freeze: string };
  model: { modelId: string; revision: string; encoder: string };
  lengthClass: string;
  pairs: Pair[];
  result: { relevant: { pass: number; total: number; failing: string[] }; unrelated: { leak: number; total: number; leaking: string[] }; verdict: string };
  perCategory: Record<"CJK" | "short" | "non-CJK" | "long", Counts>;
};

const HELDOUT_SET = "server/fixtures/recall-e5/floor-heldout-set.json";
const HELDOUT_SET_SHA256 = "584de7ecec13acd5413478885525b1b4cb7a189774c999d562480c64f68a6d82";
// The two sets measured before the rule change (both ended in STOP); their record must stay in floor-result.json.
const EARLIER_SETS = [
  { file: "server/fixtures/recall-e5/floor-set.json", commit: "d7cc774", sha256: "2458534edc7350e406e121c974a8497d0a69f855d157361dc7c55a983f4d3f10" },
  { file: "server/fixtures/recall-e5/floor-unrelated-set.json", commit: "bbc58ea", sha256: "0aac8c512836cf09b1ccbd96cec58297980942ec81d94a769782a81e02b720cd" },
];
// The previous Recall model's floor (gate section 9 step 5): never kept for e5.
const OLD_MODEL_FLOOR = 0.67;
const PASS_MIN = 0.9;
const LEAK_MAX = 0.1;

const url = (file: string) => new URL("../" + file, import.meta.url);
const sha256 = async (file: string) => createHash("sha256").update(await fs.readFile(url(file))).digest("hex");
const units = (value: number) => Math.round(value * 10_000);
const isCjk = (pair: { lang: string }) => pair.lang === "zh" || pair.lang === "ja";
// Length class: short = passage of at most 100 characters (Unicode code points), or at most 30 for Chinese and Japanese.
const lengthClass = (pair: { lang: string; passageChars: number }) => pair.passageChars <= (isCjk(pair) ? 30 : 100) ? "short" : "long";

async function recorded(): Promise<FloorResult> {
  return JSON.parse(await fs.readFile(url("server/fixtures/recall-e5/floor-result.json"), "utf8")) as FloorResult;
}

/** Option E at a fixed floor: relevant pairs pass at or above it, unrelated pairs leak at or above it. */
export function optionE(pairs: Array<{ id: string; label: string; similarity: number }>, floor: number) {
  const at = units(floor);
  const relevant = pairs.filter(pair => pair.label === "relevant");
  const unrelated = pairs.filter(pair => pair.label === "irrelevant");
  const failing = relevant.filter(pair => units(pair.similarity) < at).map(pair => pair.id);
  const leaking = unrelated.filter(pair => units(pair.similarity) >= at).map(pair => pair.id);
  const pass = relevant.length - failing.length;
  const ship = relevant.length > 0 && unrelated.length > 0 && pass / relevant.length >= PASS_MIN && leaking.length / unrelated.length <= LEAK_MAX;
  return { relevant: { pass, total: relevant.length, failing }, unrelated: { leak: leaking.length, total: unrelated.length, leaking }, verdict: ship ? "SHIP" : "STOP" };
}

test("floor equals the recorded floor", async () => {
  const result = await recorded();
  assert.equal(SEMANTIC_RELEVANCE_FLOOR, result.floor);
  assert.equal(result.rule, "option E: fixed 0.811 accepted on a held-out set (relevant pass >= 90 %, unrelated leak <= 10 %)");
  assert.deepEqual(result.thresholds, { relevantPassMin: PASS_MIN, unrelatedLeakMax: LEAK_MAX });
  assert.deepEqual({ modelId: result.model.modelId, revision: result.model.revision, encoder: result.model.encoder },
    { modelId: SEMANTIC_MODEL_METADATA.modelId, revision: SEMANTIC_MODEL_METADATA.revision, encoder: SEMANTIC_MODEL_METADATA.encoder });
});

test("recorded held-out numbers meet option E at the recorded floor and match the recorded counts", async () => {
  const result = await recorded();
  const set = JSON.parse(await fs.readFile(url(HELDOUT_SET), "utf8")) as { pairs: Array<{ id: string; label: string; kind: string; language: string; lang: string; passage: string }> };
  // Exactly the pairs of the held-out set, each once, with the set's own labels, categories and passage lengths.
  assert.deepEqual(result.pairs.map(pair => [pair.id, pair.label, pair.kind, pair.language, pair.lang, pair.passageChars]),
    set.pairs.map(pair => [pair.id, pair.label, pair.kind, pair.language, pair.lang, [...pair.passage].length]));
  for (const pair of result.pairs) {
    assert.equal(pair.similarity, Number(pair.similarity.toFixed(4)), pair.id);
    assert.equal(pair.lengthClass, lengthClass(pair), pair.id);
  }
  const outcome = optionE(result.pairs, result.floor);
  assert.equal(outcome.verdict, "SHIP", `relevant ${outcome.relevant.pass}/${outcome.relevant.total}, leak ${outcome.unrelated.leak}/${outcome.unrelated.total}`);
  assert.deepEqual(result.result, outcome);
  const counts = (keep: (pair: Pair) => boolean): Counts => {
    const subset = result.pairs.filter(keep);
    const inner = optionE(subset, result.floor);
    return { relevantPass: inner.relevant.pass, relevantTotal: inner.relevant.total, unrelatedLeak: inner.unrelated.leak, unrelatedTotal: inner.unrelated.total };
  };
  assert.deepEqual(result.perCategory, {
    CJK: counts(isCjk), short: counts(pair => pair.lengthClass === "short"),
    "non-CJK": counts(pair => !isCjk(pair)), long: counts(pair => pair.lengthClass === "long"),
  });
  assert.match(result.lengthClass, /100 characters.*30 characters/);
});

test("held-out set hash matches the frozen hash in the result record", async () => {
  const result = await recorded();
  assert.equal(result.heldoutSet.file, HELDOUT_SET);
  assert.equal(await sha256(HELDOUT_SET), HELDOUT_SET_SHA256);
  assert.equal(result.heldoutSet.sha256, HELDOUT_SET_SHA256);
  assert.equal(result.heldoutSet.commit, "49131aa");
  assert.match(result.heldoutSet.freeze, /2026-12-07 10:49:34/);
});

test("the result records that the rule was changed after measuring two sets", async () => {
  const result = await recorded();
  assert.deepEqual([result.decidedBy, result.decidedOn], ["lead 26", "2026-12-07"]);
  const change = result.ruleChangedAfterMeasuring;
  assert.ok(change && /after/i.test(change.statement), "floor-result.json lacks the rule-change record");
  assert.deepEqual(change.sets.map(set => ({ file: set.file, commit: set.commit, sha256: set.sha256 })), EARLIER_SETS);
  for (const set of change.sets) {
    assert.equal(set.outcome, "STOP", set.file);
    assert.ok(set.freeze && set.rule && Number.isFinite(set.Rmin) && Number.isFinite(set.Imax) && set.Rmin < set.Imax, set.file);
    assert.equal(await sha256(set.file), set.sha256, set.file);
  }
});

test("the old model's floor is never kept for e5", () => {
  assert.equal(SEMANTIC_MODEL_METADATA.encoder, "zeroos-mlx-bert-v1");
  assert.notEqual(SEMANTIC_RELEVANCE_FLOOR, OLD_MODEL_FLOOR);
});

test("option E stops when too few relevant pairs pass or too many unrelated pairs leak", () => {
  const relevant = (id: string, similarity: number) => ({ id, label: "relevant", similarity });
  const unrelated = (id: string, similarity: number) => ({ id, label: "irrelevant", similarity });
  const nine = Array.from({ length: 9 }, (_, i) => relevant("r" + i, 0.9));
  const clean = Array.from({ length: 10 }, (_, i) => unrelated("u" + i, 0.7));
  assert.equal(optionE([...nine, relevant("r9", 0.8109), ...clean], 0.811).verdict, "SHIP"); // 9/10 = 90 %
  assert.equal(optionE([...nine.slice(1), relevant("a", 0.8), relevant("b", 0.8), ...clean], 0.811).verdict, "STOP"); // 8/10
  assert.deepEqual(optionE([...nine, ...clean.slice(1), unrelated("x", 0.811)], 0.811).unrelated, { leak: 1, total: 10, leaking: ["x"] }); // 10 %
  assert.equal(optionE([...nine, ...clean.slice(2), unrelated("x", 0.811), unrelated("y", 0.9)], 0.811).verdict, "STOP"); // 20 %
  assert.equal(optionE(clean, 0.811).verdict, "STOP");
});
