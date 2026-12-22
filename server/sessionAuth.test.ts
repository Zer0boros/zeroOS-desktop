import assert from "node:assert/strict";
import test from "node:test";
import type { IncomingHttpHeaders } from "node:http";

import {
  requiresJsonContentType,
  requiresSession,
  SESSION_COOKIE_NAME,
  SESSION_HEADER_NAME,
  TRUSTED_UI_ORIGIN,
  validateLocalRequest,
  validateSessionCredential,
} from "./requestGuard.js";

const host = "127.0.0.1:8787";
const secret = "session-secret-for-test-only";

function authorize(pathname: string, method: string, headers: IncomingHttpHeaders) {
  const local = validateLocalRequest(headers, host);
  if (!local.ok) return local;
  if (requiresJsonContentType(pathname, method) && !headers["content-type"]?.toLowerCase().startsWith("application/json")) {
    return { ok: false as const, message: "Mutating API requests must use application/json." };
  }
  if (requiresSession(pathname, method)) return validateSessionCredential(headers, secret);
  return { ok: true as const };
}

function trustedHeaders(extra: IncomingHttpHeaders = {}): IncomingHttpHeaders {
  return { host, origin: TRUSTED_UI_ORIGIN, ...extra };
}

test("valid local session reaches representative mutating route handlers", () => {
  const routes = [
    ["/coding/tasks/merge", "POST"],
    ["/lifecycle/stop", "POST"],
    ["/lifecycle/restart", "POST"],
    ["/data-root/move", "POST"],
    ["/biovault/body", "POST"],
    ["/projects/p_demo", "PATCH"],
    ["/permissions/revoke-project", "POST"],
    ["/ai-runtime/capabilities/vision/load", "POST"],
    ["/backup/start", "POST"],
    ["/backup/verify", "POST"],
    ["/backup/restore", "POST"],
    ["/knowledge/import", "POST"],
    ["/memory/create", "POST"],
    ["/conversations/recall/search", "POST"],
    ["/conversations/recall/fetch", "POST"],
  ] as const;
  let handled = 0;
  for (const [pathname, method] of routes) {
    const headers = trustedHeaders({
      [SESSION_HEADER_NAME]: secret,
      ...(requiresJsonContentType(pathname, method) ? { "content-type": "application/json" } : {}),
    });
    if (authorize(pathname, method, headers).ok) handled += 1;
  }
  assert.equal(handled, routes.length);
});

test("missing or invalid session is rejected before a mutating handler", () => {
  for (const headers of [trustedHeaders(), trustedHeaders({ [SESSION_HEADER_NAME]: "wrong" })]) {
    let mutated = false;
    const result = authorize("/backup/restore", "POST", { ...headers, "content-type": "application/json" });
    if (result.ok) mutated = true;
    assert.equal(result.ok, false);
    assert.equal(mutated, false);
    assert.doesNotMatch(result.message, new RegExp(secret));
  }
});

test("the HttpOnly cookie is accepted without exposing the expected credential", () => {
  const headers = trustedHeaders({
    cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(secret)}`,
    "content-type": "application/json",
  });
  assert.deepEqual(validateSessionCredential(headers, secret), { ok: true });
  assert.deepEqual(validateSessionCredential(trustedHeaders({ cookie: `${SESSION_COOKIE_NAME}=wrong` }), secret), {
    ok: false,
    message: "A valid zeroOS UI session is required.",
  });
});

test("foreign Origin remains rejected even with a valid session", () => {
  const result = authorize("/backup/restore", "POST", {
    host,
    origin: "https://evil.example",
    [SESSION_HEADER_NAME]: secret,
    "content-type": "application/json",
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /local zeroOS UI/);

  const read = authorize("/conversations", "GET", {
    host,
    origin: "https://evil.example",
    [SESSION_HEADER_NAME]: secret,
  });
  assert.equal(read.ok, false);
  assert.match(read.message, /local zeroOS UI/);
});

test("invalid content type remains rejected before session authentication", () => {
  const result = authorize("/projects/p_demo", "PATCH", trustedHeaders({
    [SESSION_HEADER_NAME]: secret,
    "content-type": "text/plain",
  }));
  assert.equal(result.ok, false);
  assert.match(result.message, /application\/json/);
});

test("only the bootstrap GET is exempt from the mutation gate", () => {
  assert.equal(requiresSession("/session", "GET"), true);
  assert.equal(requiresSession("/health", "GET"), false);
  const protectedReads = [
    "/config",
    "/conversations",
    "/memory",
    "/biovault",
    "/knowledge",
    "/assets",
    "/projects",
    "/coding/status",
    "/permissions/status",
    "/backup/status",
    "/storage/volumes",
    "/lifecycle/status",
  ];
  for (const pathname of protectedReads) assert.equal(requiresSession(pathname, "GET"), true);
  assert.equal(requiresSession("/session", "POST"), true);
});

test("missing or invalid sessions are rejected for owner-content GETs", () => {
  const protectedReads = [
    "/conversations",
    "/memory",
    "/biovault",
    "/biovault/health",
    "/knowledge",
    "/assets",
    "/assets/asset_img_1",
    "/projects",
    "/coding/status",
    "/permissions/status",
    "/backup/status",
    "/storage/telemetry",
    "/data-root/status",
  ];
  for (const pathname of protectedReads) {
    for (const headers of [trustedHeaders(), trustedHeaders({ [SESSION_HEADER_NAME]: "wrong" })]) {
      const result = authorize(pathname, "GET", headers);
      assert.equal(result.ok, false, pathname);
      assert.equal(result.message, "A valid zeroOS UI session is required.");
    }
  }
});

test("valid sessions reach protected owner-content GETs", () => {
  const protectedReads = [
    "/conversations",
    "/memory",
    "/biovault",
    "/biovault/health",
    "/knowledge",
    "/assets",
    "/assets/asset_img_1",
    "/projects",
    "/coding/status",
    "/permissions/status",
    "/backup/status",
    "/storage/telemetry",
    "/data-root/status",
  ];
  for (const pathname of protectedReads) {
    assert.equal(authorize(pathname, "GET", trustedHeaders({ [SESSION_HEADER_NAME]: secret })).ok, true, pathname);
  }
});

test("only public health remains reachable without a session", () => {
  assert.equal(authorize("/health", "GET", trustedHeaders()).ok, true);
  assert.equal(authorize("/session", "GET", trustedHeaders()).ok, false);
});
