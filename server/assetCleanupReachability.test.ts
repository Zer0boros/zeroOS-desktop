import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RouteContext } from "./routes/types.js";

let unlinkFailures = 0;
mock.module("node:fs/promises", {
  defaultExport: {
    ...fs,
    unlink: async (file: string) => {
      if (unlinkFailures > 0) {
        unlinkFailures -= 1;
        throw Object.assign(new Error("synthetic unlink failure"), { code: "EACCES" });
      }
      return fs.unlink(file);
    },
  },
});

const { createAssetsService } = await import("./assets.js");
type Service = ReturnType<typeof createAssetsService>;
let current!: Service;
const assets = {
  snapshot: () => current.snapshot(),
  list: () => current.list(),
  pendingCleanups: () => current.pendingCleanups(),
  file: (id: string) => current.file(id),
  remove: (...args: Parameters<Service["remove"]>) => current.remove(...args),
};
mock.module(new URL("./assets.ts", import.meta.url).href, { namedExports: { assets } });
mock.module(new URL("./conversations.ts", import.meta.url).href, {
  namedExports: { loadWorkspace: async (access: string) => ({ workspace: { access, conversations: [] } }) },
});

const { handle } = await import("./routes/assets.js");
const client = await import("../src/lib/zeroos/assetsApi.js");

globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  let sent: { status: number; value: unknown } | undefined;
  const context: RouteContext = {
    req: { method: init?.method ?? "GET" } as IncomingMessage,
    res: {
      writeHead: (status: number) => { sent = { status, value: undefined }; },
      end: () => undefined,
    } as unknown as ServerResponse,
    url,
    sessionSecret: "synthetic",
    readJson: async () => JSON.parse(String(init?.body ?? "{}")),
    streamUpload: async () => 0,
    sendJson: (_res, status, value) => { sent = { status, value }; },
  };
  try {
    await handle(context);
  } catch (error) {
    sent = { status: 500, value: { ok: false, error: { message: error instanceof Error ? error.message : "Internal server error" } } };
  }
  assert.ok(sent);
  return new Response(sent.value === undefined ? null : JSON.stringify(sent.value), {
    status: sent.status,
    headers: { "Content-Type": "application/json" },
  });
};

async function fixture(t: test.TestContext, id: string, bytes = "reachability bytes") {
  unlinkFailures = 0;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-x09-2a-reachability-"));
  t.after(async () => {
    unlinkFailures = 0;
    await fs.rm(root, { recursive: true, force: true });
  });
  const filename = `generated/${id}.png`;
  const file = path.join(root, "assets", filename);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, bytes);
  current = createAssetsService(async () => root);
  await current.recordGenerated({ id, prompt: "reachability", filename });
  return { root, id, file, bytes };
}

test("pending cleanup survives service recreation and remains owner-reachable until retry succeeds", async (t) => {
  const item = await fixture(t, "asset_img_reachable");
  unlinkFailures = 1;
  const deleted = await client.deleteAsset(item.id);
  assert.equal(deleted.cleanupPending, true);
  assert.deepEqual(await client.listAssets(), []);
  assert.deepEqual((await client.listPendingAssetCleanups()).map((pending) => pending.id), [item.id]);

  current = createAssetsService(async () => item.root);
  const reloaded = await client.listPendingAssetCleanups();
  assert.equal(reloaded[0]?.id, item.id);
  assert.equal(reloaded[0]?.status, "pending");
  assert.equal("filename" in reloaded[0]!, false);
  assert.equal("sha256" in reloaded[0]!, false);
  assert.equal((await globalThis.fetch(client.assetUrl(item.id))).ok, false);

  assert.equal((await client.deleteAsset(item.id)).cleanupPending, false);
  assert.deepEqual(await client.listPendingAssetCleanups(), []);
  current = createAssetsService(async () => item.root);
  assert.deepEqual(await client.listPendingAssetCleanups(), []);
  await assert.rejects(fs.lstat(item.file), /ENOENT/);

  const workspaceSource = await fs.readFile(new URL("../src/components/zeroos/workspace.tsx", import.meta.url), "utf8");
  assert.match(workspaceSource, /pendingCleanups\.map/);
  assert.match(workspaceSource, /"Retry cleanup"/);
  // The themed review captures the row identity before the unchanged retry API.
  assert.match(workspaceSource, /retryCleanup\(intent\.id\)/);
  assert.match(workspaceSource, /deleteAsset\(id\)/);
});

test("a mismatching replacement stays untouched and visible for manual review", async (t) => {
  const item = await fixture(t, "asset_img_manual", "original proof bytes");
  unlinkFailures = 1;
  await client.deleteAsset(item.id);
  await fs.writeFile(item.file, "replacement bytes");

  const retried = await client.deleteAsset(item.id);
  assert.equal(retried.cleanupPending, true);
  const pending = await client.listPendingAssetCleanups();
  assert.equal(pending[0]?.id, item.id);
  assert.equal(pending[0]?.status, "manual-review-required");
  assert.match(pending[0]?.message ?? "", /manual review/i);
  assert.equal(await fs.readFile(item.file, "utf8"), "replacement bytes");
  assert.deepEqual(await client.listAssets(), []);
  assert.equal((await globalThis.fetch(client.assetUrl(item.id))).ok, false);
});

test("a completed deletion creates no pending owner row", async (t) => {
  const item = await fixture(t, "asset_img_complete");
  assert.equal((await client.deleteAsset(item.id)).cleanupPending, false);
  assert.deepEqual(await client.listAssets(), []);
  assert.deepEqual(await client.listPendingAssetCleanups(), []);
  await assert.rejects(fs.lstat(item.file), /ENOENT/);
});
