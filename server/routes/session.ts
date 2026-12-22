import type { RouteHandler } from "./types.js";

export const handle: RouteHandler = async ({ req, res, url, sendJson, readJson, streamUpload }) => {
      if (req.method === "GET" && url.pathname === "/session/status") {
        sendJson(res, 200, {
          ok: true,
          data: {
            authenticated: true,
            transport: "HttpOnly session cookie",
            scope: "local Mac admin session",
          },
        });
        return true;
      }
  return false;
};
