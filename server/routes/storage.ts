import { readConfig } from "../config.js";
import { runtimeRootDependencies } from '../dataRoot.js';
import * as supervisor from "../supervisor.js";
import * as volumes from "../volumes.js";
import { storageTelemetry } from "../storageTelemetry.js";

import type { RouteHandler } from "./types.js";

export function createStorageHandler(deps: { volumeOptions?: volumes.VolumeInventoryOptions; runtimeDependencies?: () => Promise<string[]> } = {}): RouteHandler {
  return async ({ req, res, url, sendJson, readJson, confirmEffect }) => {
      if (req.method === "GET" && url.pathname === "/storage/volumes") {
        sendJson(res, 200, { ok: true, data: await volumes.listVolumes(deps.volumeOptions) });
        return true;
      }

      if (req.method === "GET" && url.pathname === "/storage/telemetry") {
        sendJson(res, 200, { ok: true, data: await storageTelemetry.refresh() });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/storage/volumes/eject") {
        const current = supervisor.status().lifecycle;
        if (current !== "ready" && current !== "active") {
          sendJson(res, 409, {
            ok: false,
            code: "ZEROOS-VOLUME-EJECT-001",
            error: { message: `Safe eject is unavailable while zeroOS is ${current.toUpperCase()}.` },
          });
          return true;
        }

        let body: Record<string, unknown>;
        try {
          body = await readJson(req);
        } catch {
          sendJson(res, 400, {
            ok: false,
            code: "ZEROOS-VOLUME-EJECT-REQUEST-001",
            error: { message: "Eject requests must contain a valid JSON object." },
          });
          return true;
        }

        const volumeId = typeof body.volumeId === "string" ? body.volumeId.trim() : "";
        if (!volumeId) {
          sendJson(res, 400, {
            ok: false,
            code: "ZEROOS-VOLUME-EJECT-REQUEST-002",
            error: { message: "Choose a mounted external volume to eject." },
          });
          return true;
        }

        try {
          const config = await readConfig();
          const protectedPaths = deps.runtimeDependencies
            ? await deps.runtimeDependencies()
            : (await runtimeRootDependencies()).map(dependency => dependency.path);
          const result = await volumes.ejectVolume(volumeId, { ...deps.volumeOptions, dataRoot: config.dataRoot, protectedPaths, confirmEffect,
            checkEffect:async()=>{const now=supervisor.status().lifecycle;
              if((now!=='ready'&&now!=='active')||(await readConfig()).dataRoot!==config.dataRoot)throw Error('Eject lifecycle or configured root changed.');}
          });
          sendJson(res, 200, { ok: true, data: result });
        } catch (error) {
          sendJson(res, 409, {
            ok: false,
            code: "ZEROOS-VOLUME-EJECT-002",
            error: { message: error instanceof Error ? error.message : "The volume could not be ejected safely." },
          });
        }
        return true;
      }
  return false;
  };
}

export const handle = createStorageHandler();
