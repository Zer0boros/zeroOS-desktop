import assert from "node:assert/strict";
import test from "node:test";

import { isUnauthenticatedBootstrapRead, requiresJsonContentType, requiresSession, validateLocalRequest } from "./requestGuard.js";

const host = "127.0.0.1:8787";

test("request guard accepts the zeroOS UI and local CLI requests", () => {
  assert.deepEqual(validateLocalRequest({ host, origin: "http://127.0.0.1:8080" }, host), { ok: true });
  assert.deepEqual(validateLocalRequest({ host }, host), { ok: true });
});

test("request guard rejects a cross-origin browser request", () => {
  const result = validateLocalRequest({ host, origin: "https://evil.example" }, host);
  assert.equal(result.ok, false);
});

test("request guard rejects a wrong host and cross-site fetch", () => {
  assert.equal(validateLocalRequest({ host: "localhost:8787" }, host).ok, false);
  assert.equal(validateLocalRequest({ host, "sec-fetch-site": "cross-site" }, host).ok, false);
});

test("JSON validation covers mutating JSON routes but not streamed uploads", () => {
  for (const action of ["create", "cancel", "review", "merge", "discard"]) {
    assert.equal(requiresJsonContentType(`/coding/tasks/${action}`, "POST"), true);
    assert.equal(requiresSession(`/coding/tasks/${action}`, "POST"), true);
  }
  assert.equal(requiresJsonContentType("/coding/tasks/merge", "POST"), true);
  assert.equal(requiresJsonContentType("/biovault/apple-health", "POST"), false);
  assert.equal(requiresJsonContentType("/lifecycle/stop", "POST"), false);
  assert.equal(requiresJsonContentType("/ai-runtime/capabilities/vision/load", "POST"), false);
  assert.equal(requiresJsonContentType("/backup/start", "POST"), true);
  assert.equal(requiresJsonContentType("/backup/verify", "POST"), true);
  assert.equal(requiresJsonContentType("/backup/restore", "POST"), true);
  assert.equal(requiresJsonContentType("/projects/p_demo", "PATCH"), true);
  assert.equal(requiresJsonContentType("/projects/p_demo/archive", "POST"), true);
  assert.equal(requiresJsonContentType("/projects/p_demo/restore", "POST"), true);
  assert.equal(requiresJsonContentType("/lifecycle/restart", "POST"), false);
  assert.equal(requiresJsonContentType("/storage/volumes/eject", "POST"), true);
});

test("restart and session status remain session guarded", () => {
  assert.equal(requiresSession("/lifecycle/restart", "POST"), true);
  assert.equal(requiresSession("/session/status", "GET"), true);
  assert.equal(requiresSession("/storage/volumes/eject", "POST"), true);
});

test("only the explicit health and session bootstrap GETs are public", () => {
  assert.equal(requiresSession("/health", "GET"), false);
  assert.equal(requiresSession("/session", "GET"), true);
  assert.equal(isUnauthenticatedBootstrapRead("/health", "GET"), true);
  assert.equal(isUnauthenticatedBootstrapRead("/session", "GET"), false);
  assert.equal(requiresSession("/config", "GET"), true);
  assert.equal(requiresSession("/conversations", "GET"), true);
  assert.equal(requiresSession("/memory", "GET"), true);
  assert.equal(requiresSession("/biovault", "GET"), true);
  assert.equal(requiresSession("/knowledge", "GET"), true);
  assert.equal(requiresSession("/assets", "GET"), true);
  assert.equal(requiresSession("/projects", "GET"), true);
  assert.equal(requiresSession("/storage/volumes", "GET"), true);
  assert.equal(requiresSession("/lifecycle/status", "GET"), true);
  assert.equal(requiresSession("/coding/status", "GET"), true);
  assert.equal(requiresSession("/health", "POST"), true);
  assert.equal(requiresSession("/session", "POST"), true);
});
