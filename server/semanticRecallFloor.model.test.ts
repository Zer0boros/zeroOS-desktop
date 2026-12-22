// 205 S6 M2 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md section 9, K3; lead 26 option E). Opt-in model test:
// the frozen held-out set floor-heldout-set.json embedded through the shipped Recall path (queries "query: ", passages
// "passage: "), dot product of the returned vectors, checked at the FIXED floor 0.811: at least 90 % of relevant pairs at or
// above it, at most 10 % of unrelated pairs at or above it. The measurement is written to ZEROOS_RECALL_E5_EVIDENCE_DIR with
// the fields of floor-result.json; it must reproduce floor-result.json within 0.001 per pair and give the same counts.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { notRun, modelHarness, dot, sha256File, writeEvidence } from "./semanticRecallE5Model.fixture.js";

type Pair = { id: string; label: "relevant" | "irrelevant"; kind: string; language: string; lang: string; query: string; passage: string };
type Measured = { id: string; label: string; kind: string; language: string; lang: string; passageChars: number; lengthClass: string; similarity: number };
const heldoutSetFile = new URL("./fixtures/recall-e5/floor-heldout-set.json", import.meta.url);
const resultFile = new URL("./fixtures/recall-e5/floor-result.json", import.meta.url);
const units = (value: number) => Math.round(value * 10_000);
const isCjk = (pair: { lang: string }) => pair.lang === "zh" || pair.lang === "ja";

function optionE(pairs: Measured[], floor: number) {
  const relevant = pairs.filter(pair => pair.label === "relevant");
  const unrelated = pairs.filter(pair => pair.label === "irrelevant");
  const failing = relevant.filter(pair => units(pair.similarity) < units(floor)).map(pair => pair.id);
  const leaking = unrelated.filter(pair => units(pair.similarity) >= units(floor)).map(pair => pair.id);
  const pass = relevant.length - failing.length;
  const ship = relevant.length > 0 && unrelated.length > 0 && pass / relevant.length >= 0.9 && leaking.length / unrelated.length <= 0.1;
  return { relevant: { pass, total: relevant.length, failing }, unrelated: { leak: leaking.length, total: unrelated.length, leaking }, verdict: ship ? "SHIP" : "STOP" };
}

test("e5 floor checked at the fixed floor on the held-out set (option E)", { skip: notRun }, async (t) => {
  const set = JSON.parse(await fs.readFile(heldoutSetFile, "utf8")) as { pairs: Pair[] };
  assert.equal(new Set(set.pairs.map(pair => pair.id)).size, set.pairs.length, "pair ids are unique");
  const harness = await modelHarness();
  t.after(harness.cleanup);
  const { semantic } = harness;
  const floor = semantic.SEMANTIC_RELEVANCE_FLOOR;
  const status = await semantic.indexWorkspace("user", set.pairs.map((pair, index) => ({ conversationId: "floor", conversationTitle: "Floor held-out set",
    messageId: pair.id, role: "user" as const, content: pair.passage, createdAt: index, fingerprint: "floor-" + pair.id })));
  assert.equal(status.available, true, status.unavailableReason);
  assert.equal(status.indexedMessages, set.pairs.length);
  const stored = await harness.indexVectors();
  const queries = new Map<string, number[]>();
  for (const pair of set.pairs) {
    if (queries.has(pair.query)) continue;
    const found = await semantic.search("user", pair.query);
    assert.equal(found.status.available, true, found.status.unavailableReason);
    queries.set(pair.query, harness.lastQueryVector());
  }
  const pairs: Measured[] = set.pairs.map(pair => {
    const passageChars = [...pair.passage].length;
    return { id: pair.id, label: pair.label, kind: pair.kind, language: pair.language, lang: pair.lang, passageChars,
      lengthClass: passageChars <= (isCjk(pair) ? 30 : 100) ? "short" : "long", similarity: dot(queries.get(pair.query)!, stored.byId.get(pair.id)!) };
  });
  const rounded = pairs.map(pair => ({ ...pair, similarity: Number(pair.similarity.toFixed(4)) }));
  const counts = (keep: (pair: Measured) => boolean) => {
    const inner = optionE(rounded.filter(keep), floor);
    return { relevantPass: inner.relevant.pass, relevantTotal: inner.relevant.total, unrelatedLeak: inner.unrelated.leak, unrelatedTotal: inner.unrelated.total };
  };
  const result = optionE(rounded, floor);
  const perCategory = { CJK: counts(isCjk), short: counts(pair => pair.lengthClass === "short"), "non-CJK": counts(pair => !isCjk(pair)), long: counts(pair => pair.lengthClass === "long") };
  await writeEvidence("M2-floor-measurement-E.json", { test: "M2 (lead 26 option E)", date: new Date().toISOString(), floor,
    heldoutSetSha256: await sha256File(heldoutSetFile),
    components: { "semanticRecallWorker.py": await sha256File(new URL("./semanticRecallWorker.py", import.meta.url)),
      "semanticRecallEncoder.py": await sha256File(new URL("./semanticRecallEncoder.py", import.meta.url)),
      "mlx-offline-component.json": await sha256File(new URL("./mlx-offline-component.json", import.meta.url)) },
    runtime: harness.runtime(), model: { ...semantic.SEMANTIC_MODEL_METADATA }, pairs, result, perCategory });
  assert.equal(result.verdict, "SHIP", `relevant ${result.relevant.pass}/${result.relevant.total}, leak ${result.unrelated.leak}/${result.unrelated.total}`);
  const recorded = JSON.parse(await fs.readFile(resultFile, "utf8")) as
    { floor: number; heldoutSet: { sha256: string }; pairs: Array<{ id: string; similarity: number }>; result: unknown; perCategory: unknown };
  assert.equal(recorded.floor, floor);
  assert.equal(recorded.heldoutSet.sha256, await sha256File(heldoutSetFile));
  const byId = new Map(recorded.pairs.map(pair => [pair.id, pair.similarity]));
  assert.equal(byId.size, pairs.length);
  for (const pair of pairs) assert.ok(Math.abs(pair.similarity - byId.get(pair.id)!) <= 0.001, `${pair.id}: ${pair.similarity} vs ${byId.get(pair.id)}`);
  assert.deepEqual(result, recorded.result);
  assert.deepEqual(perCategory, recorded.perCategory);
});
