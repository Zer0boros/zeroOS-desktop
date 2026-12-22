import { readConfig } from "../config.js";
import * as supervisor from "../supervisor.js";
import { validateSessionCredential } from "../requestGuard.js";

import type { RouteHandler } from "./types.js";

export const handle: RouteHandler = async ({ req, res, url, sessionSecret, sendJson, readJson, streamUpload }) => {
      if (req.method === "GET" && url.pathname === "/health") {
        const status = supervisor.status();
        const owned = validateSessionCredential(req.headers, sessionSecret).ok;
        sendJson(res, 200, {
          ok: true,
          service: "zeroos-supervisor-api",
          launcherSessionValid: owned,
          lifecycle: status.lifecycle,
          ...(owned ? { shutdownComplete: supervisor.hasCompletedShutdown() } : {}),
        });
        return true;
      }

      if (req.method === "GET" && url.pathname === "/config") {
        sendJson(res, 200, {
          ok: true,
          data: await readConfig(),
        });
        return true;
      }
  return false;
};
