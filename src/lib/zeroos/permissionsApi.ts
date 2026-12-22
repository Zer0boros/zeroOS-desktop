export type PermissionGrant = {
  projectId: string;
  path: string;
  allowedRoots: string[];
  grantedAt: number;
  revokedAt?: number;
};

export type PermissionPolicy = {
  default: string;
  merge: string;
  deployment: string;
  network: string;
  arbitraryShell: string;
};

/** The wire may still send `principal`; the client never reads it (RB3 T9 r5: no display of the internal id). */
export type PermissionStatus = {
  roles: string[];
  grants: PermissionGrant[];
  policy: PermissionPolicy;
  storePath: string;
};

const API = "http://127.0.0.1:8787";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...init,
    cache: "no-store",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await response.json()) as T & { error?: { message?: string } | string };
  if (!response.ok) {
    const detail = typeof body.error === "string" ? body.error : body.error?.message ?? `Local API returned ${response.status}`;
    throw new Error(detail);
  }
  return body;
}

export async function getPermissionStatus(signal?: AbortSignal) {
  const response = await request<{ ok: true; data: PermissionStatus }>("/permissions/status", { signal });
  return response.data;
}

export async function revokeProject(projectId: string) {
  const response = await request<{ ok: true; data: PermissionGrant }>("/permissions/revoke-project", {
    method: "POST",
    body: JSON.stringify({ projectId }),
  });
  return response.data;
}
