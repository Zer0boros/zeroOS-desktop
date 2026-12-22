// PREVIEW ONLY. Replaces window.fetch before any zeroOS module loads so the real
// source UI can render with synthetic data and no live API connection. Requests to
// the installed API origin are answered locally; every other cross-origin request is
// refused. Nothing here is a backend, authority or security implementation.

const INSTALLED_API = "http://127.0.0.1:8787";
declare const __USERS_ACCESS_PREVIEW_ADAPTER__: "synthetic" | "unavailable" | "identity";
const MODE = __USERS_ACCESS_PREVIEW_ADAPTER__;
// Identity mode uses one host credential owned by the disposable preview server.
// Shell startup request-recovery stays the empty synthetic response below. Enabling
// production shell startup under a held content context is outside this preview;
// actual Chat/save admission still traverses Identity on the disposable server.

// Deterministic Math.random so before/after captures pick the same welcome prompt.
let seed = 0x5eed;
Math.random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export type PreviewApiCall = { method: string; path: string; answered: boolean };
const calls: PreviewApiCall[] = [];
(window as unknown as { __previewApiCalls: PreviewApiCall[] }).__previewApiCalls = calls;

const supervisorStatus = {
  lifecycle: "ready",
  shutdownCompletedAt: null,
  message: "Synthetic preview Supervisor (no live API)",
  bootIndex: 0,
  stopIndex: 0,
  bootStages: [],
  stopStages: [],
  runtime: { state: "ready", runtime: "mlx-lm", model: "synthetic-preview-model", loaded: false, imageAvailable: false },
  acceptingAIRequests: MODE === "identity",
  recovery: { state: "idle", reason: "", progress: 0, checks: [], events: [] },
  sessionMarkerPath: "(synthetic)",
  recoveryLogPath: "(synthetic)",
  lifecycleAuditPath: "(synthetic)",
};

function synthetic(method: string, url: URL): unknown | undefined {
  const path = url.pathname;
  if (method === "GET" && path === "/session") return { ok: true };
  // Unavailable mode mirrors the production Supervisor, which composes Identity disabled.
  if (path.startsWith("/identity/")) {
    return { ok: true, data: { status: "unavailable", reason: "Accounts are not enabled in this build.", state: "disabled" } };
  }
  if (method === "GET" && path === "/session/status") {
    return { ok: true, data: { authenticated: true, transport: "HttpOnly session cookie", scope: "local Mac admin session" } };
  }
  if (method === "GET" && path === "/lifecycle/status") return supervisorStatus;
  if (method === "GET" && path === "/ai-runtime/requests") return { ok: true, requests: [], sessionId: "synthetic-preview" };
  if (method === "GET" && path === "/conversations") {
    const access = url.searchParams.get("access") ?? "user";
    return {
      ok: true,
      data: {
        exists: true,
        path: "(synthetic)",
        workspace: { schemaVersion: 6, access, revision: 1, currentId: "", conversations: [], savedAt: 0 },
      },
    };
  }
  if (method === "GET" && path === "/projects") return { ok: true, data: { path: "(synthetic)", exists: true, projects: [] } };
  if (method === "GET" && path === "/permissions/status") {
    return {
      ok: true,
      data: {
        principal: "synthetic-local-owner",
        principalLabel: "Mac admin",
        roles: ["mac-admin"],
        grants: [],
        policy: { default: "deny", merge: "human", deployment: "deny", network: "deny", arbitraryShell: "deny" },
        storePath: "(synthetic)",
      },
    };
  }
  return undefined;
}

const realFetch = window.fetch.bind(window);

window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (url.origin === window.location.origin) return realFetch(input, init);
  if (MODE === "identity" && url.origin === INSTALLED_API && (url.pathname.startsWith("/identity/") || url.pathname.startsWith("/conversations") || ["/projects", "/ai-runtime/chat", "/ai-runtime/cancel", "/lifecycle/stop"].includes(url.pathname))) {
    // Real Identity route on disposable data, served by scripts/identity-preview/server.ts.
    calls.push({ method, path: `${url.pathname}${url.search}`, answered: true });
    const headers = new Headers(init?.headers);
    // No context/actor header: the server chooses the required subcontext.
    return realFetch(`/__identity${url.pathname}${url.search}`, { ...init, headers, credentials: "same-origin" });
  }
  if (url.origin !== INSTALLED_API) {
    calls.push({ method, path: url.href, answered: false });
    throw new TypeError("Preview guard: external request refused");
  }
  const body = synthetic(method, url);
  calls.push({ method, path: `${url.pathname}${url.search}`, answered: body !== undefined });
  if (body === undefined) {
    return new Response(JSON.stringify({ ok: false, error: "Preview: no synthetic response for this request" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
};
