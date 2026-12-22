import type {
  KnowledgeImportRequest,
  KnowledgeLibrary,
  KnowledgeProjectSyncResult,
  KnowledgeReindexResult,
  KnowledgeSource,
  KnowledgeToggleRequest,
} from "../../../shared/contracts/knowledge";

export type { KnowledgeLibrary, KnowledgeSource } from "../../../shared/contracts/knowledge";

const API = "http://127.0.0.1:8787";

async function json<T>(response: Response): Promise<T> {
  const body = (await response.json()) as { ok?: boolean; data?: T; error?: string | { message?: string } };
  if (!response.ok || body.ok === false) {
    const message = typeof body.error === "string" ? body.error : body.error?.message ?? `Request failed (${response.status})`;
    throw new Error(message);
  }
  return body.data as T;
}

export async function loadKnowledgeLibrary(): Promise<KnowledgeLibrary> {
  return json<KnowledgeLibrary>(await fetch(`${API}/knowledge`, { cache: "no-store", credentials: "include" }));
}

function fileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file."));
    reader.onload = () => {
      const value = String(reader.result ?? "");
      const comma = value.indexOf(",");
      if (comma < 0) reject(new Error("Could not encode the file."));
      else resolve(value.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

export async function importKnowledgeFile(file: File): Promise<KnowledgeSource> {
  if (file.size > 25 * 1024 * 1024) throw new Error("RAG v1 sources are limited to 25 MB each.");
  const base64 = await fileAsBase64(file);
  return json<KnowledgeSource>(await fetch(`${API}/knowledge/import`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: file.name, mediaType: file.type || "application/octet-stream", base64, ...(/\.pdf$/i.test(file.name) ? {includeScannedPages: true as const} : {}) } satisfies KnowledgeImportRequest),
  }));
}

export async function setKnowledgeSourceActive(id: string, active: boolean): Promise<KnowledgeSource> {
  return json<KnowledgeSource>(await fetch(`${API}/knowledge/toggle`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, active } satisfies KnowledgeToggleRequest),
  }));
}

export async function removeKnowledgeSource(id: string): Promise<void> {
  await json<unknown>(await fetch(`${API}/knowledge/remove`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  }));
}

export async function reindexKnowledge(): Promise<KnowledgeReindexResult> {
  return json<KnowledgeReindexResult>(await fetch(`${API}/knowledge/reindex`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  }));
}

export async function syncProjectKnowledge(): Promise<KnowledgeProjectSyncResult> {
  return json<KnowledgeProjectSyncResult>(await fetch(`${API}/knowledge/project/sync`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  }));
}
