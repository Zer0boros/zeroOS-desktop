import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as supervisor from "../supervisor.js";
import { bioVault } from "../biovault.js";
import { appleHealth } from "../appleHealth.js";
import { roleBoundChat } from "../roleModels.js";
import {answerHealthQuestion} from '../healthAnswer.js';
import { TRUSTED_UI_ORIGIN } from "../requestGuard.js";

import type { RouteHandler } from "./types.js";

export const handle: RouteHandler = async ({ req, res, url, sendJson, readJson, streamUpload, checkUploadAdmission }) => {
      if (url.pathname.startsWith("/biovault")) {
        if (req.method === "GET" && url.pathname === "/biovault/legacy-inventory") {
          try { sendJson(res, 200, await bioVault.legacyInventory()); }
          catch { sendJson(res, 409, { error: "BioVault inventory is unavailable or changed during inspection. Refresh after resolving recovery state." }); }
          return true;
        }
        if (req.method === "GET" && url.pathname === "/biovault") {
          sendJson(res, 200, await bioVault.status()); return true;
        }
        if (req.method === "GET" && url.pathname === "/biovault/health") {
          sendJson(res, 200, await appleHealth.status()); return true;
        }
        if (req.method === "GET" && url.pathname.startsWith("/biovault/documents/")) {
          const { doc, bytes } = await bioVault.document(url.pathname.slice("/biovault/documents/".length));
          res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(doc.originalName)}`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": TRUSTED_UI_ORIGIN, "Access-Control-Allow-Credentials": "true" });
          res.end(bytes); return true;
        }
        if (req.method === "GET" && url.pathname.startsWith("/biovault/ecg/")) {
          const { meta, bytes } = await appleHealth.ecgFile(decodeURIComponent(url.pathname.slice("/biovault/ecg/".length)));
          res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(meta.name)}`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": TRUSTED_UI_ORIGIN, "Access-Control-Allow-Credentials": "true" });
          res.end(bytes); return true;
        }
        if (req.method === "POST" && url.pathname === "/biovault/apple-health") {
          if (!supervisor.canAcceptAIRequests()) { sendJson(res, 409, { error: "Start zeroOS before importing Apple Health." }); return true; }
          const temporary = path.join(os.tmpdir(), `zeroos-apple-health-${randomUUID()}.upload`);
          try {
            checkUploadAdmission?.();
            await streamUpload(req, temporary);
            checkUploadAdmission?.();
            const fileName = url.searchParams.get("filename") || req.headers["x-filename"] || "export.xml";
            const imported = await appleHealth.importFile(temporary, String(fileName), checkUploadAdmission);
            let responseData: typeof imported.data & { body?: Awaited<ReturnType<typeof bioVault.status>>["body"] } = imported.data;
            let weights = imported.weightObservations.length ? 'not attempted' : 'not needed';
            let height = imported.latestHeightCm !== null ? 'not attempted' : 'not needed';
            try {
              if (imported.latestHeightCm !== null || imported.latestWeightKg !== null) {
                if (imported.weightObservations.length) {
                  weights = 'unconfirmed';
                  await bioVault.recordAppleWeights(imported.weightObservations, checkUploadAdmission);
                  weights = 'saved';
                }
                if (imported.latestHeightCm !== null) {
                  height = 'unconfirmed';
                  await bioVault.saveBody({heightCm: imported.latestHeightCm}, {checkAdmission: checkUploadAdmission});
                  height = 'saved';
                }
                responseData = { ...imported.data, body: (await bioVault.status()).body };
              }
            } catch {
              // Confirm only effects whose owner returned successfully. A failed
              // writer may have published before reporting a durability failure.
              throw new Error(`Health import saved; BioVault weight update: ${weights}; height update: ${height}. Refresh after re-entry before retrying; completed effects were not rolled back.`);
            }
            sendJson(res, 200, responseData);
          } finally {
            await fs.unlink(temporary).catch(() => undefined);
          }
          return true;
        }
        if (req.method === "POST" && url.pathname === "/biovault/answer") {
          if (!supervisor.canAcceptAIRequests()) { sendJson(res, 409, { error: "Start zeroOS before asking BioVault." }); return true; }
          if (!req.headers["content-type"]?.startsWith("application/json")) { sendJson(res, 415, { error: "JSON required." }); return true; }
          const input = await readJson(req);
          const question = typeof input.question === "string" ? input.question.trim() : "";
          if (!question || question.length > 2_000) { sendJson(res, 400, { error: "Ask a question between 1 and 2,000 characters." }); return true; }
          const answer = await answerHealthQuestion(question, {
            gate: supervisor.healthAdmissionGate,
            vault: bioVault,
            health: appleHealth,
            // N106 A: BioVault Ask borrows the configured Chat role after its own checks.
            provider: roleBoundChat('chat'),
            begin: () => supervisor.beginAIRequest("BioVault"),
            end: () => supervisor.endAIRequest(),
            canAccept: () => supervisor.canAcceptAIRequests(),
          });
          sendJson(res, answer.status, answer.body);
          return true;
        }
        if (req.method === "POST") {
          if (!supervisor.canAcceptAIRequests()) { sendJson(res, 409, { error: "Start zeroOS before changing BioVault." }); return true; }
          if (!req.headers["content-type"]?.startsWith("application/json")) { sendJson(res, 415, { error: "JSON required." }); return true; }
          const input = await readJson(req);
          if (!supervisor.canAcceptAIRequests()) { sendJson(res, 409, { error: "zeroOS is shutting down. Retry after starting it." }); return true; }
          if (url.pathname === "/biovault/body") {
            const { measurementDate, measurementTime, measurementId, recordMeasurement, ...body } = input;
            if (measurementDate !== undefined && typeof measurementDate !== "string") throw new Error("Invalid measurement date.");
            if (measurementTime !== undefined && typeof measurementTime !== "string") throw new Error("Invalid measurement time.");
            if (measurementId !== undefined && typeof measurementId !== "string") throw new Error("Invalid measurement ID.");
            if (recordMeasurement !== undefined && typeof recordMeasurement !== "boolean") throw new Error("Invalid measurement option.");
            sendJson(res, 200, await bioVault.saveBody(body, { measurementDate, measurementTime, measurementId, recordMeasurement })); return true;
          }
          if (url.pathname === "/biovault/weight") {
            sendJson(res, 200, await bioVault.saveWeight(input)); return true;
          }
          if (url.pathname === "/biovault/documents") { sendJson(res, 200, await bioVault.importDocument(input)); return true; }
        }
        sendJson(res, 404, { error: "BioVault endpoint not found." }); return true;
      }
  return false;
};
