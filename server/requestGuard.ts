import {classifyIdentityRoute} from '../shared/contracts/identityRoutes.js';
import type { IncomingHttpHeaders } from "node:http";
import { timingSafeEqual } from "node:crypto";

export const TRUSTED_UI_ORIGIN = "http://127.0.0.1:8080";
export const CONTENT_UI_ORIGIN = "http://127.0.0.1:8090";
export const trustedFrontendOrigin=(origin:unknown):origin is string=>origin===TRUSTED_UI_ORIGIN||origin===CONTENT_UI_ORIGIN;
export const identityCookieName=(origin:unknown)=>origin===CONTENT_UI_ORIGIN?'zeroos_identity_zer0':'zeroos_identity';
export const surfaceRouteAllowed=(origin:unknown,method:string,path:string)=>origin!==CONTENT_UI_ORIGIN||classifyIdentityRoute(method,path)!=='admin';
export const SESSION_COOKIE_NAME = "zeroos_session";
export const SESSION_HEADER_NAME = "x-zeroos-session";

export type RequestGuardResult =
  | { ok: true }
  | { ok: false; message: string };

/**
 * The local API is a control plane, not a public HTTP service. Browsers can
 * still send a simple cross-origin POST without a CORS preflight, so the
 * request must be rejected before any route handler executes.
 *
 * Requests from local CLI tools do not have an Origin or Sec-Fetch-Site
 * header; the session boundary below still protects owner-content reads.
 */
export function validateLocalRequest(
  headers: IncomingHttpHeaders,
  expectedHost: string,
): RequestGuardResult {
  if (headers.host !== expectedHost) {
    return { ok: false, message: "The zeroOS API accepts requests only on its loopback host." };
  }

  const origin = headers.origin;
  if (origin && !trustedFrontendOrigin(origin)) {
    return { ok: false, message: "The zeroOS API accepts browser requests only from the local zeroOS UI." };
  }

  const fetchSite = headers["sec-fetch-site"];
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "same-site" && fetchSite !== "none") {
    return { ok: false, message: "Cross-site requests cannot reach the zeroOS control plane." };
  }

  return { ok: true };
}

export function requiresJsonContentType(pathname: string, method: string): boolean {
  if (method !== "POST" && method !== "PUT" && method !== "PATCH" && method !== "DELETE") return false;
  // Apple Health is a streamed archive/XML upload, not a JSON API request.
  if (pathname === "/biovault/apple-health") return false;
  // These actions carry no request body. Origin/Host validation still guards
  // them; JSON validation applies to routes that actually parse JSON.
  if (
    (pathname === "/session/entry" && method === "POST") ||
    pathname === "/lifecycle/start" ||
    pathname === "/lifecycle/stop" ||
    pathname === "/lifecycle/restart" ||
    pathname === "/lifecycle/recover" ||
    pathname === "/bootstrap/start" ||
    pathname === "/bootstrap/tick" ||
    pathname === "/ai-runtime/start" ||
    pathname === "/ai-runtime/load" ||
    pathname === "/ai-runtime/cancel" ||
    pathname === "/knowledge/reindex" ||
    pathname === "/deployment/release" ||
    /^\/ai-runtime\/capabilities\/(reasoning|coding|vision|image)\/(load|unload)$/.test(pathname)
  ) return false;
  return true;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function cookieValue(header: string | string[] | undefined, name: string): string | undefined {
  const raw = headerValue(header);
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * The launcher supplies one unpredictable value for the lifetime of the
 * current API/UI process pair. Browsers carry it as an HttpOnly cookie;
 * launcher-owned requests may use the equivalent private header.
 */
export function validateSessionCredential(
  headers: IncomingHttpHeaders,
  expectedSession: string,
): RequestGuardResult {
  const provided = headerValue(headers[SESSION_HEADER_NAME]) ?? cookieValue(headers.cookie, SESSION_COOKIE_NAME);
  if (!provided || !expectedSession) return { ok: false, message: "A valid zeroOS UI session is required." };

  const providedBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expectedSession);
  if (providedBytes.length !== expectedBytes.length || !timingSafeEqual(providedBytes, expectedBytes)) {
    return { ok: false, message: "A valid zeroOS UI session is required." };
  }

  return { ok: true };
}

export function browserLauncherCookie(session: string): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(session)}; HttpOnly; SameSite=Strict; Path=/`;
}

export function validateBrowserSession(headers: IncomingHttpHeaders, session: string): RequestGuardResult {
  if (!trustedFrontendOrigin(headers.origin)) return { ok: false, message: 'A zeroOS UI Origin is required.' };
  return validateSessionCredential(headers, session);
}

const UNAUTHENTICATED_GET_ALLOWLIST = new Set(["/health"]);

export function isUnauthenticatedBootstrapRead(pathname: string, method: string): boolean {
  return method.toUpperCase() === "GET" && UNAUTHENTICATED_GET_ALLOWLIST.has(pathname);
}

/**
 * Owner-content reads are authenticated by default. Keep the public surface
 * explicit and tiny so a new sensitive GET cannot be added accidentally.
 */
export function requiresSession(pathname: string, method: string): boolean {
  return !isUnauthenticatedBootstrapRead(pathname, method);
}
