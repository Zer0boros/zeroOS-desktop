import { codingOmlxEngine, refreshCodingOmlxEngine } from '../omlx/runtime.js';
import { purgeClock } from '../purgeClock.js';
import { purgeMaintenanceFault } from '../purgeMaintenance.js';
import { readConfig } from '../config.js';
import * as supervisor from "../supervisor.js";
import { lifecycleAudit } from "../lifecycleAudit.js";
import { systemLogs } from "../systemLogs.js";
import { beginConfirmedChatShutdown } from '../chatRequests.js';

import type { RouteHandler } from "./types.js";

let confirmedStopFlight: { key: string; done: Promise<ReturnType<typeof supervisor.stop>> } | undefined;
function confirmedChatStop(identity: unknown) {
  const key = JSON.stringify(identity);
  if (confirmedStopFlight) {
    if (confirmedStopFlight.key !== key) throw Object.assign(new Error('Another confirmed shutdown owns settlement.'), { status: 409 });
    return confirmedStopFlight.done;
  }
  const chat = beginConfirmedChatShutdown(identity);
  const done = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A cancellation acknowledgement is not settlement. Uncooperative work
      // remains leased and the unchanged Supervisor drain will protect Recovery.
      await Promise.race([chat.settled, new Promise<void>(resolve => { timer = setTimeout(resolve, 5000); })]);
      await new Promise<void>(resolve => setImmediate(resolve));
      return supervisor.stop();
    } finally { if (timer) clearTimeout(timer); chat.release(); }
  })();
  confirmedStopFlight = { key, done };
  void done.finally(() => { if (confirmedStopFlight?.done === done) confirmedStopFlight = undefined; }).catch(() => undefined);
  return done;
}

export const handleStatus: RouteHandler = async ({ req, res, url, sendJson }) => {
      if (url.pathname === "/lifecycle/purge-clock" && req.method === "GET") {
        try { const clock = await purgeClock.status((await readConfig()).dataRoot);
          sendJson(res, 200, { ok: true, data: { ...clock, maintenanceFault: purgeMaintenanceFault() } });
        } catch (error) { sendJson(res, 409, { ok: false, error: { message: error instanceof Error ? error.message : "Clock status unavailable." } }); }
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/runtime/availability') {
        try {
          const schema = url.searchParams.getAll('schema');
          if (schema.length > 1 || (schema[0] !== undefined && schema[0] !== '1' && schema[0] !== '2')) {
            throw new Error('Unsupported runtime availability schema.');
          }
          const observation = schema[0] === '2' ? await supervisor.runtimeAvailabilityV2() : await supervisor.contentRuntimeAvailability();
          sendJson(res, 200, observation);
        }
        catch { sendJson(res, 503, { ok: false, error: { message: 'Runtime availability unavailable.' } }); }
        return true;
      }
      // Authoritative lifecycle endpoints. The browser requests transitions;
      // the Supervisor owns the work and the browser only polls status.
      if (req.method === "GET" && url.pathname === "/lifecycle/status") {
        if (url.searchParams.get('codingEngine') === '1') {
          await refreshCodingOmlxEngine();
          const status = supervisor.status();
          sendJson(res, 200, {...status, codingInference: {...status.codingInference, engine: codingOmlxEngine()}});
        } else {
          sendJson(res, 200, supervisor.status());
        }
        return true;
      }

      if (req.method === "GET" && url.pathname === "/lifecycle/audit") {
        sendJson(res, 200, { ok: true, data: await lifecycleAudit.list() });
        return true;
      }
      if (req.method === "GET" && url.pathname === "/logs") {
        sendJson(res, 200, { ok: true, data: await systemLogs.list() });
        return true;
      }
  return false;
};

export const handleTransitions: RouteHandler = async ({ req, res, url, sendJson, readJson, confirmEffect }) => {
      if (req.method === "POST" && (url.pathname === "/lifecycle/purge-clock/review" || url.pathname === "/lifecycle/purge-clock/confirm")) {
        try {
          if (!supervisor.canAcceptAIRequests()) throw new Error("Start zeroOS before confirming the clock.");
          const body = await readJson(req), root = (await readConfig()).dataRoot;
          const data = url.pathname.endsWith("/review") ? await purgeClock.review(root)
            : body.confirm === true ? await purgeClock.confirm(root, body.token, confirmEffect)
              : (() => { throw new Error("Explicit clock confirmation is required."); })();
          sendJson(res, 200, { ok: true, data });
        } catch (error) { sendJson(res, 409, { ok: false, error: { message: error instanceof Error ? error.message : "Clock confirmation failed." } }); }
        return true;
      }
      if (req.method === "POST" && url.pathname === "/lifecycle/start") {
        sendJson(res, 202, supervisor.start());
        return true;
      }

      if (req.method === "POST" && url.pathname === "/lifecycle/stop") {
        let accepted: ReturnType<typeof supervisor.stop>;
        let confirmedTarget: unknown;
        try {
          // Existing bodyless launcher/control calls keep their ordinary path.
          const body = readJson ? await readJson(req) : {};
          accepted = Object.hasOwn(body, 'chatShutdown') ? await confirmedChatStop(body.chatShutdown) : supervisor.stop();
          if (Object.hasOwn(body, 'chatShutdown')) confirmedTarget = body.chatShutdown;
        } catch (error) {
          sendJson(res, 409, { ok: false, error: { message: error instanceof Error ? error.message : 'Confirmed Chat shutdown was refused.' } });
          return true;
        }
        if (url.searchParams.get("wait") === "terminal") {
          await supervisor.waitForCurrentTransition();
          sendJson(res, 202, { ...supervisor.status(), ...(confirmedTarget === undefined ? {} : { chatShutdown: confirmedTarget }) });
        } else {
          sendJson(res, 202, { ...accepted, ...(confirmedTarget === undefined ? {} : { chatShutdown: confirmedTarget }) });
        }
        return true;
      }

      if (req.method === "POST" && url.pathname === "/lifecycle/restart") {
        try {
          sendJson(res, 202, { ok: true, data: await supervisor.restart() });
        } catch (error) {
          sendJson(res, 409, {
            ok: false,
            error: { message: error instanceof Error ? error.message : "Restart could not complete." },
          });
        }
        return true;
      }

      if (req.method === "POST" && url.pathname === "/lifecycle/recover") {
        sendJson(res, 202, await supervisor.recover(confirmEffect));
        return true;
      }

      // Backward-compatible bootstrap aliases for the existing prototype API.
      // There is no browser-driven tick anymore; the Supervisor progresses itself.
      if (req.method === "GET" && url.pathname === "/bootstrap/status") {
        sendJson(res, 200, supervisor.legacyBootstrapStatus());
        return true;
      }

      if (req.method === "POST" && url.pathname === "/bootstrap/start") {
        supervisor.start();
        sendJson(res, 202, supervisor.legacyBootstrapStatus());
        return true;
      }

      if (req.method === "POST" && url.pathname === "/bootstrap/tick") {
        sendJson(res, 200, supervisor.legacyBootstrapStatus());
        return true;
      }
  return false;
};
