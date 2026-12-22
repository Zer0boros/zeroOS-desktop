import {handle as handleProductActions} from './codingProductActions.js';
import * as permissions from "../permissions.js";
import {handle as handleProduct} from './codingProduct.js';

import type { RouteHandler } from "./types.js";

const handleOrdinary: RouteHandler = async ({ req, res, url, sendJson, readJson, streamUpload }) => {
      if (req.method === "GET" && url.pathname === "/permissions/status") {
        sendJson(res, 200, { ok: true, data: await permissions.status() });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/permissions/revoke-project") {
        const body = await readJson(req);
        const decision = await permissions.authorize("coding.project.revoke");
        if (!decision.allowed) {
          sendJson(res, 403, { ok: false, error: { message: decision.reason } });
          return true;
        }
        sendJson(res, 200, { ok: true, data: await permissions.revokeProject(String(body.projectId ?? "")) });
        return true;
      }
  return false;
};

export const handle:RouteHandler=async context=>await handleProductActions(context)||await handleProduct(context)||await handleOrdinary(context);
