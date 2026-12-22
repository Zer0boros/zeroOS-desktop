import * as continuity from "../continuity.js";

import type { RouteHandler } from "./types.js";

export const handle: RouteHandler = async ({ req, res, url, sendJson, readJson, streamUpload }) => {
      if (req.method === "GET" && url.pathname === "/continuity/status") {
        sendJson(res, 200, { ok: true, data: await continuity.status() });
        return true;
      }
  return false;
};
