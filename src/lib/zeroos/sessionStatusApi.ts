export type SessionStatus = {
  authenticated: boolean;
  transport: "HttpOnly session cookie";
  /** Wire value from the server (GET /session/status). Not shown as is; use sessionScopeLabel. */
  scope: string;
};

const API = "http://127.0.0.1:8787";

/** Display text for the "Session scope" row. The Mac web session is the Mac admin's (roles: User, Super, Mac admin). */
export function sessionScopeLabel(status: SessionStatus | null): string {
  if (!status) return "—";
  return status.authenticated ? "Mac admin session" : "Not signed in";
}

export async function getSessionStatus(signal?: AbortSignal): Promise<SessionStatus> {
  const response = await fetch(`${API}/session/status`, { cache: "no-store", credentials: "include", signal });
  const body = await response.json() as { ok?: boolean; data?: SessionStatus; error?: { message?: string } | string };
  if (!response.ok) {
    const detail = typeof body.error === "string" ? body.error : body.error?.message ?? `Local API returned ${response.status}`;
    throw new Error(detail);
  }
  return body.data ?? { authenticated: false, transport: "HttpOnly session cookie", scope: "" };
}
