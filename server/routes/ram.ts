import {tokenUsage} from '../tokenUsage.js';
import * as ramPolice from "../ramPolice.js";
import {TRUSTED_UI_ORIGIN} from "../requestGuard.js";
import {getRuntimePreferences, RuntimePreferenceError, updateRuntimePreferences} from "../runtimePreferences.js";
import type { RouteHandler } from "./types.js";

export const handle: RouteHandler = async ({req, res, url, sendJson, readJson, checkUploadAdmission}) => {
  if (req.method === "GET" && url.pathname === "/ram-police/status") {
    const data = await ramPolice.sample();
    sendJson(res, 200, {ok: true, data});
    return true;
  }
  const usage = url.pathname === "/runtime/token-usage" && req.method === "GET";
  if (!usage && (url.pathname !== "/runtime/preferences" || (req.method !== "GET" && req.method !== "POST"))) return false;
  if (req.headers.origin !== TRUSTED_UI_ORIGIN || !checkUploadAdmission) {
    sendJson(res, 403, {ok:false, error:{message:"Open Settings from Admin on this computer."}});
    return true;
  }

  const check = () => {
    if (req.aborted || res.destroyed) throw new Error("Settings access ended.");
    checkUploadAdmission();
  };
  try {
    check();
    if (url.search) throw new RuntimePreferenceError("Choose a valid runtime setting.");
    if (usage) await tokenUsage.flush();
    const data = usage ? tokenUsage.read() : req.method === "POST" ? await updateRuntimePreferences(await readJson(req), check)
      : await getRuntimePreferences();
    check();
    sendJson(res, 200, {ok:true, data});
  } catch (error) {
    const message = error instanceof RuntimePreferenceError ? error.message : "The runtime setting could not be confirmed. Try again from this computer.";
    sendJson(res, 409, {ok:false,error:{message}});
  }
  return true;
};
