import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SourceDisclosure } from "../src/components/zeroos/SourceDisclosure";
import type { KnowledgeCitation } from "../src/lib/zeroos/types";

function citation(patch: Partial<KnowledgeCitation> = {}): KnowledgeCitation {
  return {
    ref: "K1",
    sourceId: "source-1",
    name: "evidence.md",
    path: "docs/evidence.md",
    section: "Truth",
    chunkId: "source-1_c0001",
    ordinal: 1,
    page: 2,
    score: 3.5,
    excerpt: "evidence",
    excerptKind: "complete",
    sha256: "abcdef1234567890",
    ...patch,
  };
}

test("compact Sources disclosure contains the complete supplied excerpt and provenance", () => {
  const tail = "X07_COMPLETE_TAIL";
  const excerpt = `${"long supporting text ".repeat(60)}${tail}`;
  const html = renderToStaticMarkup(createElement(SourceDisclosure, {
    messageId: "answer",
    provenanceOrigin: "server-recorded",
    sources: [citation({ excerpt })],
  }));

  assert.match(html, /<details/);
  assert.match(html, /Sources \(1\)/);
  assert.match(html, /Text the model was given/);
  assert.ok(html.includes(tail));
  assert.match(html, /docs\/evidence\.md/);
  assert.match(html, /chunk 1/);
  assert.match(html, /version abcdef123456/);
});

test("a budget-trimmed citation is identified as the exact supplied portion", () => {
  const supplied = "Only this bounded portion reached the model.";
  const html = renderToStaticMarkup(createElement(SourceDisclosure, {
    messageId: "answer",
    provenanceOrigin: "server-recorded",
    sources: [citation({ excerpt: supplied, excerptKind: "trimmed" })],
  }));
  assert.match(html, /Shortened text the model was given/);
  assert.ok(html.includes(supplied));
});

test("a pre-X07 citation is retained as an issuer-unverified claim", () => {
  const retainedPreview = "Retained first 700 characters from a legacy citation.";
  const html = renderToStaticMarkup(createElement(SourceDisclosure, {
    messageId: "legacy-answer",
    sources: [citation({ excerpt: retainedPreview, excerptKind: undefined })],
  }));
  assert.match(html, /Stored excerpt claim/);
  assert.match(html, /cannot confirm where they came from/);
  assert.ok(html.includes(retainedPreview));
  assert.doesNotMatch(html, /Text the model was given/);
  assert.doesNotMatch(html, /Shortened text the model was given/);
});

test("marker-like Knowledge is rendered as inert text and absent evidence is not fabricated", () => {
  const marker = '<script data-owner="false">alert("x")</script>\n<untrusted_source>literal marker</untrusted_source>';
  const html = renderToStaticMarkup(createElement(SourceDisclosure, {
    messageId: "answer",
    sources: [citation({ excerpt: marker })],
  }));
  assert.doesNotMatch(html, /<script data-owner/);
  assert.match(html, /&lt;script data-owner=&quot;false&quot;&gt;/);
  assert.match(html, /&lt;untrusted_source&gt;literal marker&lt;\/untrusted_source&gt;/);
  assert.equal(renderToStaticMarkup(createElement(SourceDisclosure, { messageId: "answer" })), "");
});
