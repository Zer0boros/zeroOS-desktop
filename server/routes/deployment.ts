import { randomUUID } from "node:crypto";
import * as codingAgent from "../codingAgent.js";
import * as supervisor from "../supervisor.js";
import * as permissions from "../permissions.js";
import * as deploymentGate from "../deploymentGate.js";

import type { RouteHandler } from "./types.js";

export const handle: RouteHandler = async ({ req, res, url, sendJson, readJson, streamUpload }) => {
      if (req.method === "GET" && url.pathname === "/deployment/status") {
        sendJson(res, 200, { ok: true, data: await deploymentGate.status() });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/deployment/prepare") {
        if (!supervisor.canAcceptAIRequests()) {
          sendJson(res, 409, { ok: false, error: { message: `Deployment preparation is unavailable while zeroOS is ${supervisor.status().lifecycle.toUpperCase()}.` } });
          return true;
        }
        const body = await readJson(req);
        const coding = await codingAgent.listStatus();
        const task = coding.tasks.find((item) => item.id === String(body.sourceTaskId ?? ""));
        const project = task ? coding.projects.find((item) => item.id === task.projectId) : undefined;
        if (!task || task.status !== "merged" || !project) {
          sendJson(res, 409, { ok: false, error: { message: "Only a merged Coding Agent candidate can produce a deployment artifact." } });
          return true;
        }
        const permission = await permissions.authorize("deployment.prepare", project.id);
        if (!permission.allowed) {
          sendJson(res, 403, { ok: false, error: { message: permission.reason } });
          return true;
        }
        const data = await deploymentGate.prepareArtifact({ id: `deploy_${randomUUID()}`, projectId: project.id, sourceTaskId: task.id, projectPath: project.realPath, artifactPath: String(body.artifactPath ?? ""), environment: body.environment });
        sendJson(res, 201, { ok: true, data });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/deployment/approve") {
        const body = await readJson(req);
        const deployment = (await deploymentGate.status()).artifacts.find((item) => item.id === String(body.id ?? ""));
        const permission = await permissions.authorize("deployment.approve", deployment?.projectId);
        if (!permission.allowed) {
          sendJson(res, 403, { ok: false, error: { message: permission.reason } });
          return true;
        }
        sendJson(res, 200, { ok: true, data: await deploymentGate.approveArtifact(String(body.id ?? ""), typeof body.note === "string" ? body.note : "") });
        return true;
      }

      if (req.method === "POST" && url.pathname === "/deployment/release") {
        sendJson(res, 403, { ok: false, error: { message: "Deployment release is disabled in v1." } });
        return true;
      }
  return false;
};
