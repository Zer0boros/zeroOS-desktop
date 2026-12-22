import { appendFileSync } from "node:fs";
import process from "node:process";
import capture from "./startup-preload.cjs";

/**
 * Write a low-noise child-startup marker when the launcher has supplied a
 * per-process trace path. Outside a launcher run this is intentionally a no-op.
 */
export function startupMark(stage, detail = "") {
  capture.startupMark(stage);
  if (process.env.ZEROOS_STARTUP_CAPTURE === '1') {
    return;
  }
  const target = process.env.ZEROOS_STARTUP_TRACE_PATH;
  if (!target) return;
  try {
    const suffix = detail ? ` ${detail}` : "";
    appendFileSync(target, `[startup] ${stage} ${new Date().toISOString()}${suffix}\n`);
  } catch {
    // Diagnostics must never change startup behavior.
  }
}
