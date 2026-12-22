import * as memory from "../memory.js";

import type { RouteHandler } from "./types.js";

export const handle: RouteHandler = async ({ req, res, url, sendJson, readJson, streamUpload }) => {
      if (req.method === "GET" && url.pathname === "/memory") {
        const result = await memory.listMemories();
        sendJson(res, 200, { ok: true, data: result });
        return true;
      }

      if (req.method === "GET" && url.pathname === "/memory/status") {
        const result = await memory.validateMemoryStore();
        sendJson(res, result.ok ? 200 : 500, { ok: result.ok, data: result });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/memory/create") {
        const body = await readJson(req);
        const created = await memory.createMemory(body);
        sendJson(res, 201, { ok: true, data: created });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/memory/update") {
        const body = await readJson(req);
        const updated = await memory.updateMemory(body.id, body);
        sendJson(res, 200, { ok: true, data: updated });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/memory/archive") {
        const body = await readJson(req);
        const archived = await memory.archiveMemory(body.id);
        sendJson(res, 200, { ok: true, data: archived });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/memory/delete") {
        const body = await readJson(req);
        if (body.confirm !== true || typeof body.id !== "string") {
          sendJson(res, 400, { ok: false, error: { message: "Deleting a Memory requires explicit confirmation." } });
          return true;
        }
        const deleted = await memory.deleteMemory(body.id);
        sendJson(res, 200, { ok: true, data: deleted });
        return true;
      }
  return false;
};
