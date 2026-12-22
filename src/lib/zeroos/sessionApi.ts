const API = "http://127.0.0.1:8787";

let sessionBootstrap: Promise<boolean> | null = null;

/** Probe the launcher session before reading the browser-key-protected Identity context. */
export function establishSession(refresh = false): Promise<boolean> {
  if (refresh) sessionBootstrap = null;
  if (!sessionBootstrap) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    sessionBootstrap = fetch(`${API}/session`, {
      signal: controller.signal,
      cache: "no-store",
      credentials: "include",
    }).then(async (response) => {
      // The closed recovery shell still needs its fixed status when no session was issued.
      if (response.status === 401) { sessionBootstrap = null; return false; }
      if (!response.ok) throw Object.assign(new Error(`Local API session unavailable (${response.status})`), {status:response.status});
      return true;
    }).catch((error) => {
      sessionBootstrap = null;
      throw error;
    }).finally(() => clearTimeout(timer));
  }
  return sessionBootstrap;
}
