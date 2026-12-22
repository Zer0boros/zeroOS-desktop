import type {
  ConversationRecallFetchData,
  ConversationRecallFetchRequest,
  ConversationRecallScope,
  ConversationRecallSearchData,
  ConversationRecallStatus,
} from "../../../shared/contracts/recall";
import type { AccessLevel } from "./types";

const API = "http://127.0.0.1:8787";

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(API + path, {
    ...init,
    cache: "no-store",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const body = (await response.json()) as { ok?: boolean; data?: T; error?: string | { message?: string } };
  if (!response.ok || body.ok === false || body.data === undefined) {
    const message = typeof body.error === "string" ? body.error : body.error?.message ?? "Conversation recall is unavailable.";
    throw new Error(message);
  }
  return body.data;
}

export async function searchConversationRecall(input: {
  access: AccessLevel;
  query: string;
  scope?: ConversationRecallScope;
  conversationId?: string;
  projectId?: string;
  limit?: number;
}): Promise<ConversationRecallSearchData> {
  return request<ConversationRecallSearchData>("/conversations/recall/search", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function fetchConversationRecall(
  access: AccessLevel,
  input: ConversationRecallFetchRequest,
): Promise<ConversationRecallFetchData> {
  return request<ConversationRecallFetchData>("/conversations/recall/fetch", {
    method: "POST",
    body: JSON.stringify({ access, ...input }),
  });
}

/** Fix 7: the server's own Recall state (GET /conversations/recall/status). */
export async function getConversationRecallStatus(access: AccessLevel): Promise<ConversationRecallStatus> {
  return request<ConversationRecallStatus>(`/conversations/recall/status?access=${encodeURIComponent(access)}`, { method: "GET" });
}
