import {refreshMediaAvailability} from '../mediaModelBindings.js';
import { totalmem } from 'node:os';
import {imageSizesForProfile} from '../imageSizes.js';
import * as supervisor from "../supervisor.js";
import { localMlxProvider } from "../modelProvider.js";
import { cancelOwnedChatRequest, chatRequestSessionId } from "../chatRequests.js";

import type { RouteHandler } from "./types.js";

export const handleStatus: RouteHandler = async ({ req, res, url, sendJson }) => {
      if (req.method === "GET" && url.pathname === "/ai-runtime/status") {
        await refreshMediaAvailability();
        sendJson(res, 200, localMlxProvider.status());
        return true;
      }
  return false;
};

export const handleControl: RouteHandler = async ({ req, res, url, sendJson, readJson }) => {
      if (req.method === "GET" && url.pathname === "/ai-runtime/capabilities") {
        await refreshMediaAvailability();
        const runtime = localMlxProvider.status();
        const imageSizes = imageSizesForProfile(runtime.imageProfile);
        const hostGiB = totalmem() / 1024 ** 3;
        sendJson(res, 200, {
          ok: true,
          data: {
            reasoning: { model: runtime.model, loaded: runtime.loaded, sharedWith: "main" },
            coding: { model: runtime.model, loaded: runtime.loaded, sharedWith: "main" },
            vision: { model: runtime.visionModel ?? null, available: runtime.visionAvailable, loaded: runtime.visionLoaded ?? false },
            image: { model: runtime.imageModel ?? null, available: runtime.imageAvailable, loaded: runtime.imageLoaded ?? false,
              dimensionRange: runtime.imageAvailable ? { min: imageSizes.minSide, max: imageSizes.maxSide, multiple: imageSizes.alignment } : null,
              modelLabel: runtime.imageAvailable ? runtime.imageModel ?? imageSizes.modelLabel : null,
              defaultSize: runtime.imageAvailable ? imageSizes.defaultSize : null,
              sizes: runtime.imageAvailable ? imageSizes.presets.map(size => ({
                ...size,
                fitsHost: Math.max(size.width, size.height) <= imageSizes.standardMaxSide ||
                  Math.ceil(imageSizes.estimatedBaseGiB + imageSizes.estimatedGiBPerMebiPixel * size.width * size.height / 1024 ** 2) <= hostGiB,
              })) : [] },
          },
        });
        return true;
      }

      const modelControlMatch = url.pathname.match(/^\/ai-runtime\/capabilities\/(reasoning|coding|vision|image)\/(load|unload)$/);
      if (req.method === "POST" && modelControlMatch) {
        const capability = modelControlMatch[1] as supervisor.ModelCapability;
        const action = modelControlMatch[2] as supervisor.ModelControlAction;
        try {
          sendJson(res, 200, await supervisor.controlModel(capability, action));
        } catch (error) {
          sendJson(res, 409, {
            ok: false,
            code: "ZEROOS-MODEL-CONTROL-001",
            error: { message: error instanceof Error ? error.message : "Model operation failed." },
          });
        }
        return true;
      }

      if (req.method === "POST" && url.pathname === "/ai-runtime/start") {
        if (supervisor.status().lifecycle === "off") {
          sendJson(res, 409, {
            ok: false,
            error: { message: "zeroOS is OFF. Start it through the Supervisor first." },
          });
          return true;
        }

        sendJson(res, 200, await localMlxProvider.start());
        return true;
      }

      if (req.method === "POST" && url.pathname === "/ai-runtime/load") {
        if (supervisor.status().lifecycle === "off") {
          sendJson(res, 409, {
            ok: false,
            error: { message: "zeroOS is OFF. Start it through the Supervisor first." },
          });
          return true;
        }

        sendJson(res, 200, await localMlxProvider.load());
        return true;
      }

      if (req.method === "POST" && url.pathname === "/ai-runtime/cancel") {
        try {
          const body = await readJson(req);
          if (body.sessionId !== undefined && body.sessionId !== chatRequestSessionId) {
            sendJson(res, 409, { ok: false, error: { message: 'The Supervisor session changed. Refresh request state before stopping work.' } });
          } else sendJson(res, 200, cancelOwnedChatRequest(body.requestId));
        }
        catch (error) { sendJson(res, 400, { ok: false, error: { message: error instanceof Error ? error.message : 'Request identity required.' } }); }
        return true;
      }
  return false;
};
