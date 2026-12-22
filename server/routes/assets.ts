import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { readConfig } from "../config.js";
import { activeSessionIdentity } from "../stateIntegrity.js";
import path from "node:path";
import * as conversations from "../conversations.js";
import { assets } from "../assets.js";
import { createAssetDeletionAuthority, deriveAssetPresentations } from "../assetLifecycle.js";
import { conversationProjectInventory } from "../projects.js";
import { withProjectArchiveBoundary } from "../projectArchiveBoundary.js";
import { withAssetReferenceMutation } from "../assetReferenceMutation.js";
import { assertProjectArchiveSettled } from "../projectArchiveTransition.js";
import { binaryReplyCorsHeaders } from "../binaryReplyHeaders.js";

import type { RouteHandler } from "./types.js";

// Like canonical request ownership, confirmation authority lasts one Supervisor process.
const processIdentity = randomUUID();
const unavailableInventory = "The image inventory is incomplete. Check the saved chats and Projects, then refresh Library.";
async function readReferences(root: string) {
  try {
    const { records, split } = await conversationProjectInventory(root);
    const workspaces = await Promise.all((["user", "advanced", "admin"] as const)
      .map(async access => (await conversations.loadWorkspace(access, split)).workspace));
    return { projects: records, workspaces };
  } catch {
    // Parser messages can quote saved content, and filesystem errors can include local paths.
    throw Object.assign(new Error(unavailableInventory), { status: 409 });
  }
}
const deletion = createAssetDeletionAuthority({
  assets,
  workspaces: async () => (await readReferences((await readConfig()).dataRoot)).workspaces,
  identity: async () => {
    const root = await fs.realpath((await readConfig()).dataRoot);
    const stat = await fs.stat(root);
    return JSON.stringify([processIdentity, activeSessionIdentity(), root, stat.dev, stat.ino]);
  },
});

export const handle: RouteHandler = async ({ req, res, url, sendJson, readJson, streamUpload }) => {
      if (req.method === "GET" && url.pathname === "/assets") {
        try {
          const result = await withProjectArchiveBoundary(() => withAssetReferenceMutation(async () => {
            const root = (await readConfig()).dataRoot;
            await assertProjectArchiveSettled(root);
            const [custody, listed, references] = await Promise.all([assets.snapshot(), assets.list(), readReferences(root)]);
            if (custody.assets.length !== listed.length ||
              custody.assets.some(asset => !listed.some(item => item.id === asset.id))) {
              throw new Error('Canonical Asset inventory is incomplete.');
            }
            return deriveAssetPresentations({ assets: listed, ...references });
          }));
          if (result.withheld && req.headers?.accept !== "application/vnd.zeroos.verified-images+json") {
            sendJson(res, 409, { ok: false, error: { message: "A linked chat’s Project could not be verified. Check Projects in zeroOS or ZER0, then refresh Library." } });
          } else {
            sendJson(res, 200, { ok: true, data: result.data, ...(result.withheld ? { omitted: "unverified-project" } : {}) });
          }
        } catch {
          sendJson(res, 409, { ok: false, error: { message: unavailableInventory } });
        }
        return true;
      }

      if (req.method === "GET" && url.pathname === "/assets/pending-cleanup") {
        sendJson(res, 200, { ok: true, data: await assets.pendingCleanups() });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/assets/states") {
        const body = await readJson(req);
        const ids = body.ids;
        if (!Array.isArray(ids) || ids.length > 128 || ids.some(id => typeof id !== "string" || id.length > 80 || !/^asset_img_[a-z0-9]+$/.test(id))) {
          sendJson(res, 400, { ok: false, error: { message: "Asset state request requires up to 128 valid IDs." } });
          return true;
        }
        const store = await assets.snapshot();
        const active = new Set(store.assets.map(item => item.id));
        const pending = new Set((store.pendingDeletes ?? []).map(item => item.id));
        const deleted = new Set((store.history ?? []).map(item => item.id));
        sendJson(res, 200, { ok: true, data: ids.map(id => ({ id, state: active.has(id) ? "active"
          : pending.has(id) ? "deletion_pending" : deleted.has(id) ? "deleted" : "unknown" })) });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/assets/delete") {
        const body = await readJson(req);
        if (body.confirm !== true || typeof body.id !== "string") {
          sendJson(res, 400, { ok: false, error: { message: "Asset deletion requires explicit confirmation." } });
          return true;
        }
        let deleted;
        try { deleted = await deletion.removeUnreferenced(body.id); }
        catch (error) {
          if ((error as { status?: number }).status !== 409) throw error;
          sendJson(res, 409, { ok: false, error: { message: (error as Error).message } });
          return true;
        }
        sendJson(res, deleted.cleanupPending ? 202 : 200, { ok: true, data: deleted });
        return true;
      }

      if (req.method === "POST" && ["/assets/delete/prepare", "/assets/delete/confirm"].includes(url.pathname)) {
        const body = await readJson(req);
        const confirming = url.pathname.endsWith("/confirm");
        if (confirming ? body.confirm !== true || typeof body.token !== "string" || !/^[a-f0-9]{64}$/.test(body.token)
          : typeof body.id !== "string" || !/^asset_img_[a-z0-9]+$/.test(body.id)) {
          sendJson(res, 400, { ok: false, error: { message: "Asset preparation requires an identity; confirmation requires an explicit choice and its token." } });
          return true;
        }
        try {
          const data = confirming ? await deletion.confirm(body.token as string) : await deletion.prepare(body.id as string);
          sendJson(res, "cleanupPending" in data && data.cleanupPending ? 202 : 200, { ok: true, data });
        } catch (error) {
          const stale = (error as { status?: number }).status === 409;
          sendJson(res, stale ? 409 : 400, { ok: false, error: { message: stale ? (error as Error).message
            : "Asset deletion could not be prepared or settled. Inspect Asset cleanup state before retrying; no terminal success is claimed." } });
        }
        return true;
      }

      if (req.method === "GET" && url.pathname.startsWith("/assets/")) {
        const id = decodeURIComponent(url.pathname.slice("/assets/".length));
        const { bytes, asset } = await assets.file(id);
        const extension = path.extname(asset.filename).toLowerCase();
        const contentType = extension === ".jpg" || extension === ".jpeg" ? "image/jpeg" : extension === ".webp" ? "image/webp" : "image/png";
        res.writeHead(200, {
          "Content-Type": contentType,
          ...(url.searchParams.get("download") === "1"
            ? {
                "Content-Disposition":
                  "attachment; filename=\"" +
                  path.basename(asset.filename).replace(/["\r\n]/g, "_") +
                  "\"",
              }
            : {}),
          "Cache-Control": "no-store",
          "Content-Length": bytes.length,
          ...binaryReplyCorsHeaders(req, res),
          "X-Content-Type-Options": "nosniff",
        });
        res.end(bytes);
        return true;
      }
  return false;
};
