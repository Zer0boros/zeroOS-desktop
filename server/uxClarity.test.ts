import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SourceDisclosure } from "../src/components/zeroos/SourceDisclosure";
import type { KnowledgeCitation } from "../src/lib/zeroos/types";
import {
  buildTimeline,
  formatTimestamp,
  formatWhen,
  recentTimelineChanges,
  sortTimeline,
  type Measurement,
} from "../src/lib/zeroos/biovault.js";

const historical: Measurement = {
  id: "manual-historical",
  type: "weight",
  values: { kg: 82.3 },
  unit: "kg",
  date: "2026-09-07",
  time: "08:15:42",
  source: "manual",
  origin: "entered",
  createdAt: Date.parse("2026-09-09T18:00:00Z"),
};

test("BioVault keeps event time separate from mutation time", () => {
  const item = buildTimeline([historical], [], [], [])[0];
  assert.equal(item?.date, "2026-09-07");
  assert.equal(item?.eventTime, "08:15:42");
  assert.equal(item?.changedAt, Date.parse("2026-09-09T18:00:00Z"));
  assert.equal(formatWhen(item!.date, item!.eventTime), "7 Sept 2026 08:15:42");
  assert.match(formatTimestamp(item!.changedAt) ?? "", /\d{2}:\d{2}:\d{2}/);
});

test("Recent Changes uses persisted mutation time and leaves date-only events date-only", () => {
  const dateOnly = buildTimeline([{
    ...historical,
    id: "manual-date-only",
    date: "2026-09-08",
    time: undefined,
    createdAt: Date.parse("2026-09-09T19:00:00Z"),
  }], [], [], [])[0];
  assert.equal(formatWhen(dateOnly!.date, dateOnly!.eventTime), "8 Sept 2026");
  const now = Date.parse("2026-09-09T20:00:00Z");
  const changes = recentTimelineChanges([
    dateOnly!,
    { ...dateOnly!, id: "older-change", date: "2026-01-01", changedAt: Date.parse("2026-01-02T10:00:00Z") },
  ], now, 365);
  assert.deepEqual(changes.map((item) => item.id), ["tl_manual-date-only", "older-change"]);
  assert.equal(changes[0]?.date, "2026-09-08");
});

test("Timeline ordering follows event precision, not import order", () => {
  const items = sortTimeline([
    { ...historical, id: "later-event", time: "09:00:00" },
    { ...historical, id: "earlier-event", time: "07:00:00", createdAt: historical.createdAt + 1000 },
  ].map((measurement) => buildTimeline([measurement], [], [], [])[0]!));
  assert.deepEqual(items.map((item) => item.id), ["tl_later-event", "tl_earlier-event"]);
});

test("Chat source metadata is retained behind an accessible collapsed disclosure", () => {
  const citation: KnowledgeCitation = {
    ref: "K1", sourceId: "source-1", name: "synthetic.txt", path: "synthetic.txt",
    chunkId: "source-1_c1", ordinal: 1, score: 1,
    excerpt: "Synthetic preserved excerpt", sha256: "abcdef1234567890",
  };
  const html = renderToStaticMarkup(createElement(SourceDisclosure, {
    messageId: "synthetic-answer", sources: [citation],
  }));
  assert.match(html, /<details\b/);
  assert.match(html, /<summary\b/);
  assert.match(html, /Sources \(1\)/);
  assert.match(html, /version abcdef123456/);
  assert.match(html, /Synthetic preserved excerpt/);
  assert.doesNotMatch(html, /<details[^>]+\bopen[=\s>]/);
  assert.equal(renderToStaticMarkup(createElement(SourceDisclosure, { messageId: "empty" })), "");
});
