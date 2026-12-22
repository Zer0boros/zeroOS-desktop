import assert from "node:assert/strict";
import test, { mock } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RouteContext } from "./routes/types.js";

let cleanupPending = false;
let pendingRows: Array<{ id: string; committedAt: string; status: "pending"; message: string }> = [];
let assetStore: Record<string, unknown> = { schemaVersion: 2, assets: [], pendingDeletes: [], history: [] };
mock.module(new URL("./assets.ts", import.meta.url).href, {
  namedExports: {
    assets: {
      snapshot: async () => assetStore,
      list: async () => [],
      pendingCleanups: async () => pendingRows,
      file: async () => { throw new Error("unused"); },
      remove: async (id: string) => ({ id, cleanupPending, ...(cleanupPending ? { message: "verified cleanup pending" } : {}) }),
    },
  },
});
mock.module(new URL("./conversations.ts", import.meta.url).href, {
  namedExports: {
    loadWorkspace: async (access: string) => ({ workspace: { access, conversations: [] } }),
  },
});

const { handle } = await import("./routes/assets.js");

async function removeRequest() {
  let sent!: { status: number; value: unknown };
  const context: RouteContext = {
    req: { method: "POST" } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL("http://synthetic/assets/delete"),
    sessionSecret: "synthetic",
    readJson: async () => ({ id: "asset_img_route", confirm: true }),
    streamUpload: async () => 0,
    sendJson: (_res, status, value) => { sent = { status, value }; },
  };
  assert.equal(await handle(context), true);
  return sent;
}

async function pendingRequest() {
  let sent!: { status: number; value: unknown };
  const context: RouteContext = {
    req: { method: "GET" } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL("http://synthetic/assets/pending-cleanup"),
    sessionSecret: "synthetic",
    readJson: async () => ({}),
    streamUpload: async () => 0,
    sendJson: (_res, status, value) => { sent = { status, value }; },
  };
  assert.equal(await handle(context), true);
  return sent;
}

test("asset route distinguishes complete deletion from pending physical cleanup", async () => {
  cleanupPending = false;
  assert.deepEqual(await removeRequest(), {
    status: 200,
    value: { ok: true, data: { id: "asset_img_route", cleanupPending: false } },
  });
  cleanupPending = true;
  assert.deepEqual(await removeRequest(), {
    status: 202,
    value: { ok: true, data: { id: "asset_img_route", cleanupPending: true, message: "verified cleanup pending" } },
  });
});

test("asset route exposes sanitized pending cleanup rows before the asset-file fallback", async () => {
  pendingRows = [{ id: "asset_img_pending", committedAt: "2026-09-13T07:00:00.000Z", status: "pending", message: "Retry cleanup." }];
  assert.deepEqual(await pendingRequest(), { status: 200, value: { ok: true, data: pendingRows } });
});

test("asset state read exposes only bounded active, pending, deleted and unknown identity", async () => {
  assetStore = {
    schemaVersion: 2,
    assets: [{ id: "asset_img_active", prompt: "private prompt", filename: "generated/private.png", sha256: "private-hash" }],
    pendingDeletes: [{ id: "asset_img_pending", filename: "generated/pending.png", sha256: "private-hash", state: "deletion_pending" }],
    history: [{ id: "asset_img_deleted", filename: "generated/deleted.png", sha256: "private-hash", state: "deleted" }],
  };
  let sent!: { status: number; value: unknown };
  const context: RouteContext = {
    req: { method: "POST" } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL("http://synthetic/assets/states"),
    sessionSecret: "synthetic",
    readJson: async () => ({ ids: ["asset_img_active", "asset_img_pending", "asset_img_deleted", "asset_img_unknown"] }),
    streamUpload: async () => 0,
    sendJson: (_res, status, value) => { sent = { status, value }; },
  };
  assert.equal(await handle(context), true);
  assert.deepEqual(sent, { status: 200, value: { ok: true, data: [
    { id: "asset_img_active", state: "active" },
    { id: "asset_img_pending", state: "deletion_pending" },
    { id: "asset_img_deleted", state: "deleted" },
    { id: "asset_img_unknown", state: "unknown" },
  ] } });
  assert.doesNotMatch(JSON.stringify(sent), /private prompt|private-hash|generated\//);
});

test("asset state read rejects oversized or invalid requests before metadata inspection", async () => {
  const requests: unknown[] = [["asset_img_valid", "../../owner"], ["asset_img_" + "a".repeat(1000)],
    Array.from({ length: 129 }, () => "asset_img_valid")];
  for (const ids of requests) {
    let sent!: { status: number; value: unknown };
    const context: RouteContext = {
      req: { method: "POST" } as IncomingMessage, res: {} as ServerResponse,
      url: new URL("http://synthetic/assets/states"), sessionSecret: "synthetic",
      readJson: async () => ({ ids }), streamUpload: async () => 0,
      sendJson: (_res, status, value) => { sent = { status, value }; },
    };
    assert.equal(await handle(context), true);
    assert.equal(sent.status, 400);
    assert.doesNotMatch(JSON.stringify(sent.value), /private prompt|private-hash/);
  }
});
