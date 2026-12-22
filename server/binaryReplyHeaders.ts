import type { IncomingMessage, ServerResponse } from "node:http";
import { TRUSTED_UI_ORIGIN, trustedFrontendOrigin } from "./requestGuard.js";

/**
 * CORS headers for a binary (non-JSON) reply: images, downloads, CSV.
 * The browser fetches these with credentials:'include', so the reply must echo the
 * trusted Origin and send Access-Control-Allow-Credentials: true, the same pair
 * sendJson sends. Without it the fetch fails and images and downloads break.
 * The real routes and the test host both use this one function, so they cannot drift.
 */
export function binaryReplyCorsHeaders(req: Pick<IncomingMessage, "headers">, res?: Pick<ServerResponse, "getHeader">) {
  const origin = req.headers.origin;
  const preset = res?.getHeader("Access-Control-Allow-Origin");
  return {
    "Access-Control-Allow-Origin": trustedFrontendOrigin(origin) ? origin : typeof preset === "string" ? preset : TRUSTED_UI_ORIGIN,
    "Access-Control-Allow-Credentials": "true",
    Vary: "Origin",
  } as const;
}
