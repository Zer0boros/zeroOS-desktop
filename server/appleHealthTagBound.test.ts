import assert from "node:assert/strict";
import test from "node:test";

import { parseAppleHealthStream } from "./appleHealth.js";
import { APPLE_HEALTH_IMPORT_LIMITS } from "./appleHealthResources.js";

const prefix = '<Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Synthetic" unit="kg" value="80" startDate="2026-09-11 10:00:00 +0200" padding="';
const suffix = '"/>';

function tagWithBytes(bytes: number) {
  const padding = bytes - Buffer.byteLength(prefix) - Buffer.byteLength(suffix);
  assert.ok(padding >= 0);
  const tag = `${prefix}${"x".repeat(padding)}${suffix}`;
  assert.equal(Buffer.byteLength(tag), bytes);
  return tag;
}

test("a complete target tag succeeds exactly at the retained-tag byte limit", async () => {
  const tagBytes = APPLE_HEALTH_IMPORT_LIMITS.xmlTagBytes;
  const tag = tagWithBytes(tagBytes);
  const result = await parseAppleHealthStream((async function* () {
    yield `<HealthData>${tag.slice(0, 200)}`;
    yield `${tag.slice(200)}</HealthData>`;
  })());
  assert.equal(result.recordCount, 1);
  assert.equal(result.latestWeightKg, 80);
});

test("a complete target tag one byte over the limit fails with a content-free error", async () => {
  const tagBytes = APPLE_HEALTH_IMPORT_LIMITS.xmlTagBytes;
  const tag = tagWithBytes(tagBytes + 1);
  await assert.rejects(parseAppleHealthStream((async function* () {
    yield `<HealthData>${tag.slice(0, 200)}`;
    yield `${tag.slice(200)}</HealthData>`;
  })()), (error: Error) => {
    assert.equal(error.message, "Apple Health XML tag exceeds its byte limit.");
    assert.equal(error.message.includes("xxxx"), false);
    return true;
  });
});

test("a long unterminated target tag stops at the retained-tag limit and destroys the direct stream", async () => {
  let yielded = 0;
  let destroyed = false;
  const chunks = ["<HealthData><Record ", ...Array.from({ length: 100 }, () => "x".repeat(32))];
  const stream = {
    [Symbol.asyncIterator]() { return this; },
    async next() {
      if (destroyed || yielded >= chunks.length) return { done: true as const, value: undefined };
      const value = chunks[yielded];
      yielded += 1;
      return { done: false as const, value };
    },
    destroy() { destroyed = true; },
  };

  await assert.rejects(parseAppleHealthStream(stream, {
    limits: { xmlTagBytes: 128, expandedXmlBytes: 16 * 1024 },
  }), /XML tag exceeds its byte limit/);
  assert.equal(destroyed, true);
  assert.ok(yielded < chunks.length);
});
