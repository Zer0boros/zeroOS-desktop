import type {
  MemoryApiItem,
  MemoryCreateRequest,
  MemoryListData,
  MemoryUpdatePatch,
} from "../../../shared/contracts/memory";

export type {
  MemoryClass,
  MemoryKind,
  MemoryScope,
  MemoryStatus,
} from "../../../shared/contracts/memory";

export type DurableMemory = MemoryApiItem;

export type ContinuityStatus = {
  ok: true;
  directory: string;
  conversationArchive: string;
  chronicleCount: number;
  modelLedgerCount: number;
  evolutionCount: number;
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
  const body = (await response.json()) as T & { error?: string | { message?: string } };
  if (!response.ok) {
    const detail = typeof body.error === "string" ? body.error : body.error?.message ?? `Local API returned ${response.status}`;
    throw new Error(detail);
  }
  return body;
}

export async function loadMemories(signal?: AbortSignal): Promise<MemoryListData> {
  const result = await request<{ ok: true; data: MemoryListData }>("/memory", { signal });
  return result.data;
}

export async function createMemory(input: MemoryCreateRequest): Promise<DurableMemory> {
  const result = await request<{ ok: true; data: DurableMemory }>("/memory/create", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return result.data;
}

export async function updateMemory(id: string, patch: MemoryUpdatePatch): Promise<DurableMemory> {
  const result = await request<{ ok: true; data: DurableMemory }>("/memory/update", {
    method: "POST",
    body: JSON.stringify({ id, ...patch }),
  });
  return result.data;
}

export async function archiveMemory(id: string): Promise<DurableMemory> {
  const result = await request<{ ok: true; data: DurableMemory }>("/memory/archive", {
    method: "POST",
    body: JSON.stringify({ id }),
  });
  return result.data;
}

export async function deleteMemory(id: string): Promise<{ id: string }> {
  const result = await request<{ ok: true; data: { id: string } }>("/memory/delete", {
    method: "POST",
    body: JSON.stringify({ id, confirm: true }),
  });
  return result.data;
}

export async function loadContinuityStatus(signal?: AbortSignal): Promise<ContinuityStatus> {
  const result = await request<{ ok: true; data: ContinuityStatus }>("/continuity/status", { signal });
  return result.data;
}
