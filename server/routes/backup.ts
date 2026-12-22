import * as supervisor from "../supervisor.js";
import { backup } from "../backup.js";

import type { RouteHandler } from "./types.js";

type BackupRouteService = Pick<typeof backup, "status" | "start" | "startRestore" | "verify"> & Partial<Pick<typeof backup, "observe">>;

export function createBackupRoute(options: {
  service?: BackupRouteService;
  lifecycle?: () => ReturnType<typeof supervisor.status>["lifecycle"];
} = {}): RouteHandler {
  const service = options.service ?? backup;
  const lifecycle = options.lifecycle ?? (() => supervisor.status().lifecycle);
  return async ({ req, res, url, sendJson, readJson, streamUpload, confirmEffect, requestBackupFolderPicker }) => {
      if (req.method === "POST" && url.pathname === "/backup/choose-folder") {
        let input:unknown;try{input=await readJson(req);}catch{input=null;}
        if(url.search||!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length){
          sendJson(res,400,{ok:false,error:{message:'The folder picker request must be empty.'}});return true;
        }
        if(!requestBackupFolderPicker){sendJson(res,403,{ok:false,error:{message:'Open zeroOS as Admin on this computer to choose a backup folder.'}});return true;}
        const accepted=await requestBackupFolderPicker();
        sendJson(res,accepted?200:409,accepted?{ok:true,data:{status:'requested'}}:{ok:false,error:{message:'The folder chooser request was not confirmed. Try again from zeroOS on this computer.'}});
        return true;
      }
      if (req.method === "GET" && url.pathname === "/backup/status") {
        if (url.searchParams.has("observation") || url.searchParams.has("catalogScan")) {
          const keys = [...url.searchParams.keys()];
          const scanId = url.searchParams.get("catalogScan");
          if (url.searchParams.get("observation") !== "1" || new Set(keys).size !== keys.length
            || keys.some(key => key !== "observation" && key !== "catalogScan")
            || (scanId !== null && !/^[a-f0-9]{32}$/.test(scanId))) {
            sendJson(res, 400, { ok: false, code: "ZEROOS-BACKUP-OBSERVATION-001", error: { message: "Invalid backup observation request." } });
            return true;
          }
          sendJson(res, 200, { ok: true, data: service.observe ? await service.observe(scanId ?? undefined) : await service.status() });
          return true;
        }
        sendJson(res, 200, { ok: true, data: await service.status() });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/backup/start") {
        const current = lifecycle();
        if (current !== "ready" && current !== "active") {
          sendJson(res, 409, {
            ok: false,
            code: "ZEROOS-BACKUP-001",
            error: { message: `Backup is unavailable while zeroOS is ${current.toUpperCase()}.` },
          });
          return true;
        }
        let body: Record<string, unknown>;
        try {
          body = await readJson(req);
        } catch {
          sendJson(res, 400, {
            ok: false,
            code: "ZEROOS-BACKUP-REQUEST-001",
            error: { message: "Backup requests must contain a valid JSON object." },
          });
          return true;
        }
        const input = body && typeof body === "object" && !Array.isArray(body) ? body : {};
        if (input.includeRuntime !== undefined && typeof input.includeRuntime !== "boolean") {
          sendJson(res, 400, {
            ok: false,
            code: "ZEROOS-BACKUP-REQUEST-002",
            error: { message: "includeRuntime must be true or false when provided." },
          });
          return true;
        }
        if ((input.includeConfiguration !== undefined && typeof input.includeConfiguration !== "boolean") || (input.includeConfiguration === true && input.includeRuntime === true)) {
          sendJson(res, 400, {ok: false, code: "ZEROOS-BACKUP-REQUEST-003", error: {message: "Choose configuration-only or runtime inclusion, not both."}});
          return true;
        }
        const result = await service.start({ includeRuntime: input.includeRuntime === true, ...(input.includeConfiguration === true ? {includeConfiguration:true} : {}) });
        if (!result.accepted) {
          sendJson(res, 409, {
            ok: false,
            code: result.status.state === "running" ? "ZEROOS-BACKUP-002" : "ZEROOS-BACKUP-003",
            error: { message: result.status.state === "running" ? "A zeroOS backup is already running." : result.status.error || "The zeroOS backup could not start." },
            data: result.status,
          });
          return true;
        }
        sendJson(res, 202, { ok: true, data: result.status });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/backup/verify") {
        const current = lifecycle();
        if (current !== "ready" && current !== "active") {
          sendJson(res, 409, {
            ok: false,
            code: "ZEROOS-BACKUP-VERIFY-001",
            error: { message: `Backup verification is unavailable while zeroOS is ${current.toUpperCase()}.` },
          });
          return true;
        }
        let body: Record<string, unknown>;
        try {
          body = await readJson(req);
        } catch {
          sendJson(res, 400, {
            ok: false,
            code: "ZEROOS-BACKUP-VERIFY-REQUEST-001",
            error: { message: "Backup verification requests must contain a valid JSON object." },
          });
          return true;
        }
        const input = body && typeof body === "object" && !Array.isArray(body) ? body : {};
        const backupName = typeof input.backupName === "string" ? input.backupName : "";
        if (!/^zeroOS-data-backup-\d{8}-\d{6}$/.test(backupName)) {
          sendJson(res, 400, {
            ok: false,
            code: "ZEROOS-BACKUP-VERIFY-BACKUP-001",
            error: { message: "Choose a zeroOS backup from the backup folder to verify." },
            data: await service.status(),
          });
          return true;
        }
        const result = await service.verify(backupName);
        if (!result.accepted) {
          sendJson(res, result.code === "invalid_backup" ? 404 : 409, {
            ok: false,
            code: result.code === "invalid_backup" ? "ZEROOS-BACKUP-VERIFY-BACKUP-002" : result.code === "busy" ? "ZEROOS-BACKUP-VERIFY-002" : "ZEROOS-BACKUP-VERIFY-003",
            error: { message: result.code === "invalid_backup" ? "The selected backup folder or backup is unavailable." : result.code === "busy" ? "Backup or restore work is already running." : "The backup verifier is unavailable." },
            data: result.status,
          });
          return true;
        }
        sendJson(res, 200, { ok: true, data: result.status });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/backup/restore") {
        const current = lifecycle();
        if (current !== "ready" && current !== "active") {
          sendJson(res, 409, {
            ok: false,
            code: "ZEROOS-RESTORE-001",
            error: { message: `Restore is unavailable while zeroOS is ${current.toUpperCase()}.` },
          });
          return true;
        }
        let body: Record<string, unknown>;
        try {
          body = await readJson(req);
        } catch {
          sendJson(res, 400, {
            ok: false,
            code: "ZEROOS-RESTORE-REQUEST-001",
            error: { message: "Restore requests must contain a valid JSON object." },
          });
          return true;
        }
        const input = body && typeof body === "object" && !Array.isArray(body) ? body : {};
        const backupName = typeof input.backupName === "string" ? input.backupName : "";
        if (!/^zeroOS-data-backup-\d{8}-\d{6}$/.test(backupName)) {
          sendJson(res, 400, {
            ok: false,
            code: "ZEROOS-RESTORE-BACKUP-001",
            error: { message: "Choose an existing zeroOS backup from the backup folder." },
            data: await service.status(),
          });
          return true;
        }
        if (input.confirmed !== true) {
          sendJson(res, 409, {
            ok: false,
            code: "ZEROOS-RESTORE-CONFIRM-001",
            error: { message: "Admin confirmation is required immediately before restore. Confirm the restore, then try again." },
            data: await service.status(),
          });
          return true;
        }
        const result = await service.startRestore(backupName, true, confirmEffect);
        if (!result.accepted) {
          const code = result.code === "conflict"
            ? "ZEROOS-RESTORE-002"
            : result.code === "invalid_backup"
              ? "ZEROOS-RESTORE-BACKUP-002"
              : result.code === "unavailable"
                ? "ZEROOS-RESTORE-003"
                : "ZEROOS-RESTORE-001";
          sendJson(res, 409, {
            ok: false,
            code,
            error: { message: result.status.restore.error || "The restore could not start." },
            data: result.status,
          });
          return true;
        }
        sendJson(res, 202, { ok: true, data: result.status });
        return true;
      }
  return false;
  };
}

export const handle = createBackupRoute();
