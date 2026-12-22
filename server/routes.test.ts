import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { test } from "node:test";

import { dispatchRoutes } from "./routes/dispatch.js";
import type { RouteContext, RouteHandler } from "./routes/types.js";

function context(sent: Array<{ status: number; body: unknown }>): RouteContext {
  return {
    req: { method: "GET", headers: {} } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL("http://127.0.0.1:8787/test"),
    sessionSecret: "test-session",
    sendJson: (_response, status, body) => sent.push({ status, body }),
    readJson: async () => ({}),
    streamUpload: async () => 0,
  };
}

test("route dispatch preserves declared precedence and stops after a match", async () => {
  const sent: Array<{ status: number; body: unknown }> = [];
  const called: string[] = [];
  const first: RouteHandler = async () => {
    called.push("first");
    return false;
  };
  const matching: RouteHandler = async () => {
    called.push("matching");
    return true;
  };
  const later: RouteHandler = async () => {
    called.push("later");
    return true;
  };

  assert.equal(await dispatchRoutes(context(sent), [first, matching, later]), true);
  assert.deepEqual(called, ["first", "matching"]);
  assert.deepEqual(sent, []);
});

test("route dispatch preserves the existing not-found response", async () => {
  const sent: Array<{ status: number; body: unknown }> = [];
  const unmatched: RouteHandler = async () => false;

  assert.equal(await dispatchRoutes(context(sent), [unmatched]), false);
  assert.deepEqual(sent, [{ status: 404, body: { ok: false, error: { message: "Not found" } } }]);
});
