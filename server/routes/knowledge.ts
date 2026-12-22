import * as knowledge from "../knowledge.js";

import type { RouteHandler } from "./types.js";

export const handle: RouteHandler = async ({ req, res, url, sendJson, readJson, streamUpload }) => {
      if (req.method === "GET" && url.pathname === "/knowledge") {
        sendJson(res, 200, { ok: true, data: await knowledge.listSources() });
        return true;
      }

      if (req.method === "GET" && url.pathname === "/knowledge/status") {
        const data = await knowledge.validateKnowledgeStore();
        sendJson(res, data.ok ? 200 : 500, { ok: data.ok, data });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/knowledge/import") {
        const body = await readJson(req);
        const data = await knowledge.importSource(body);
        sendJson(res, 201, { ok: true, data });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/knowledge/toggle") {
        const body = await readJson(req);
        const data = await knowledge.setSourceActive(body.id, body.active);
        sendJson(res, 200, { ok: true, data });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/knowledge/remove") {
        const body = await readJson(req);
        await knowledge.removeSource(body.id);
        sendJson(res, 200, { ok: true, data: { removed: true } });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/knowledge/reindex") {
        sendJson(res, 200, { ok: true, data: await knowledge.reindexAll() });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/knowledge/project/sync") {
        sendJson(res, 200, { ok: true, data: await knowledge.syncProjectKnowledge() });
        return true;
      }
  return false;
};
