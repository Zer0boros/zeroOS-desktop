import { sanitizeAuditMessage } from "./auditMessage.js";

const BODY_MESSAGE_LIMIT = 300;
/** Error class and a coded errno only: never free text (a JSON.parse SyntaxError quotes request bytes). */
export function routeErrorLogLine(error: unknown): string {
  const name = error instanceof Error ? error.constructor.name.replace(/[^A-Za-z0-9]/g, "").slice(0, 40) || "Error" : typeof error;
  const raw = (error as { code?: unknown })?.code;
  const code = typeof raw === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(raw) ? raw : "none";
  return `[http] unhandled_route_error class=${name} code=${code}`;
}
/** Audit F9 / N1: an unhandled host-route error keeps its owner-visible meaning (clients show thrown refusal text) but
 *  never returns a local filesystem location, control characters or unbounded text. The local log gets class + code. */
export function routeErrorBody(error: unknown, log: (line: string) => void = (line) => console.error(line)) {
  log(routeErrorLogLine(error));
  const message = error instanceof Error ? sanitizeAuditMessage(error.message).replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, BODY_MESSAGE_LIMIT) : "";
  return { ok: false as const, error: { code: "internal_error", message: message || "Internal server error" } };
}
