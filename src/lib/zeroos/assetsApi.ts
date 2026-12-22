export type GeneratedAsset = {
  id: string;
  createdAt: string;
  prompt: string;
  filename: string;
  sha256: string;
  width: number | null;
  height: number | null;
  source: "image-generation";
};

export type AssetPresentationState = "active" | "archived" | "deleted" | "unreferenced";
export type PresentedAsset = GeneratedAsset & { presentation: {
  state: AssetPresentationState;
  references: Array<AssetReference & { state: "active" | "archived" | "deleted"; projectName?: string }>;
} };

export type AssetDeleteResult = {
  id: string;
  cleanupPending: boolean;
  message?: string;
};

export type PendingAssetCleanup = {
  id: string;
  committedAt: string;
  status: "pending" | "manual-review-required";
  message: string;
};

export type AssetIdentityState = "active" | "deletion_pending" | "deleted" | "unknown";
export type AssetReference = {
  access: string;
  conversationId: string;
  conversationTitle: string;
  projectId?: string;
  messageId: string;
  occurrence: number;
  role: string;
};
export type AssetDeletePreparation = {
  token: string;
  expiresAt: number;
  asset: { id: string; filename: string };
  references: AssetReference[];
  message: string;
};

export class AssetRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const API = "http://127.0.0.1:8787";

async function postAsset<T>(route: string, payload: unknown): Promise<T> {
  const response = await fetch(`${API}${route}`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  const body = (await response.json()) as { ok?: boolean; data?: T; error?: string | { message?: string } };
  if (!response.ok || body.ok === false || body.data === undefined) {
    const message = typeof body.error === "string" ? body.error : body.error?.message ?? `Asset request failed (${response.status})`;
    throw new AssetRequestError(message, response.status);
  }
  return body.data;
}

export async function prepareAssetDeletion(id: string): Promise<AssetDeletePreparation> {
  const prepared = await postAsset<AssetDeletePreparation>("/assets/delete/prepare", { id });
  if (!/^[a-f0-9]{64}$/.test(prepared.token) || !Number.isFinite(prepared.expiresAt)
    || prepared.asset?.id !== id || typeof prepared.asset.filename !== "string" || !prepared.asset.filename
    || !Array.isArray(prepared.references) || prepared.references.some(reference =>
      !["user", "advanced", "admin"].includes(reference.access)
      || typeof reference.conversationId !== "string" || typeof reference.conversationTitle !== "string"
      || typeof reference.messageId !== "string" || !Number.isInteger(reference.occurrence) || reference.occurrence < 0
      || !["user", "assistant"].includes(reference.role)
      || (reference.projectId !== undefined && typeof reference.projectId !== "string"))) {
    throw new Error("Asset deletion preparation is incomplete. Prepare again.");
  }
  return prepared;
}

export async function confirmAssetDeletion(token: string): Promise<AssetDeleteResult> {
  const result = await postAsset<AssetDeleteResult>("/assets/delete/confirm", { token, confirm: true });
  if (typeof result.id !== "string" || typeof result.cleanupPending !== "boolean") {
    throw new Error("Asset deletion result is incomplete. Refresh Assets to check its state.");
  }
  return result;
}

export async function getAssetStates(ids: string[]): Promise<Record<string, AssetIdentityState>> {
  const states: Record<string, AssetIdentityState> = {};
  for (let start = 0; start < ids.length; start += 128) {
    const batch = ids.slice(start, start + 128);
    const rows = await postAsset<Array<{ id: string; state: AssetIdentityState }>>("/assets/states", { ids: batch });
    if (!Array.isArray(rows) || rows.length !== batch.length || rows.some((row, index) =>
      row.id !== batch[index] || !["active", "deletion_pending", "deleted", "unknown"].includes(row.state))) {
      throw new Error("Asset state response is incomplete.");
    }
    for (const row of rows) states[row.id] = row.state;
  }
  return states;
}

export async function listAssets(onUnverifiedProject?: () => void): Promise<PresentedAsset[]> {
  const response = await fetch(`${API}/assets`, { cache: "no-store", credentials: "include",
    ...(onUnverifiedProject ? { headers: { Accept: "application/vnd.zeroos.verified-images+json" } } : {}) });
  const body = (await response.json()) as { ok?: boolean; data?: PresentedAsset[]; omitted?: unknown; error?: { message?: string } };
  if (!response.ok || !body.data) throw new Error(body.error?.message ?? `Assets request failed (${response.status})`);
  if ((body.omitted !== undefined && (!onUnverifiedProject || body.omitted !== "unverified-project")) ||
    !Array.isArray(body.data) || body.data.some(asset =>
    typeof asset.id !== "string" || typeof asset.filename !== "string" ||
    !["active", "archived", "deleted", "unreferenced"].includes(asset.presentation?.state) ||
    !Array.isArray(asset.presentation?.references) ||
    (asset.presentation.state === "unreferenced" && asset.presentation.references.length !== 0) ||
    (asset.presentation.state !== "unreferenced" && asset.presentation.references.length === 0) ||
    asset.presentation.references.some(reference =>
      !["user", "advanced", "admin"].includes(reference.access) ||
      !["active", "archived", "deleted"].includes(reference.state) ||
      typeof reference.conversationId !== "string" || typeof reference.conversationTitle !== "string" ||
      typeof reference.messageId !== "string" || !Number.isInteger(reference.occurrence) || reference.occurrence < 0 ||
      !["user", "assistant", "system"].includes(reference.role) ||
      (reference.projectId !== undefined && typeof reference.projectId !== "string") ||
      (reference.projectName !== undefined && typeof reference.projectName !== "string")))) {
    throw new Error("Asset presentation inventory is incomplete. Refresh Assets.");
  }
  if (body.omitted === "unverified-project") onUnverifiedProject?.();
  return body.data;
}

export async function listPendingAssetCleanups(): Promise<PendingAssetCleanup[]> {
  const response = await fetch(`${API}/assets/pending-cleanup`, { cache: "no-store", credentials: "include" });
  const body = (await response.json()) as { ok?: boolean; data?: PendingAssetCleanup[]; error?: { message?: string } };
  if (!response.ok || !body.data) throw new Error(body.error?.message ?? `Asset cleanup request failed (${response.status})`);
  return body.data;
}

export function assetUrl(id: string): string {
  return `${API}/assets/${encodeURIComponent(id)}`;
}

export function assetDownloadUrl(id: string): string {
  return `${assetUrl(id)}?download=1`;
}

export async function deleteAsset(id: string): Promise<AssetDeleteResult> {
  const response = await fetch(`${API}/assets/delete`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, confirm: true }),
  });
  const body = (await response.json()) as { ok?: boolean; data?: AssetDeleteResult; error?: string | { message?: string } };
  if (!response.ok || body.ok === false || !body.data) {
    const message = typeof body.error === "string" ? body.error : body.error?.message ?? `Asset delete failed (${response.status})`;
    throw new Error(message);
  }
  return body.data;
}
