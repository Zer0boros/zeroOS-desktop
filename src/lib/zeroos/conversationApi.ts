import {checkContentBrowserScope,type ContentBrowserScope} from './contentBrowserScope';
import type { AccessLevel, Conversation } from "./types";

import { ConversationDurability, type WorkspacePayload } from "./conversationDurability";
import { conversationInExperience, type ConversationExperience } from "../../../shared/contracts/conversationExperience";

type LoadResponse = {
  ok: true;
  data: {
    exists: boolean;
    path: string;
    workspace: WorkspacePayload;
  };
};

type SaveResponse = {
  ok: true;
  data: {
    path: string;
    workspace: WorkspacePayload;
  };
};

type ContinueResponse = {
  ok: true;
  data: {
    path: string;
    workspace: WorkspacePayload;
    conversation: Conversation;
  };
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
    const detail =
      typeof body.error === "string"
        ? body.error
        : body.error?.message ?? `Local API returned ${response.status}`;
    const code = typeof body.error === "object" && typeof (body.error as { code?: unknown })?.code === "string" ? (body.error as { code: string }).code : undefined;
    throw Object.assign(new Error(detail), { status: response.status, ...(code ? { code } : {}) });
  }
  return body;
}

export async function loadConversationWorkspace(access: AccessLevel, signal?: AbortSignal) {
  const result = await request<LoadResponse>(`/conversations?access=${encodeURIComponent(access)}`, signal ? {signal} : undefined);
  return result.data;
}

export async function saveConversationWorkspace(
  access: AccessLevel,
  conversations: Conversation[],
  currentId: string,
  expectedRevision: number,
): Promise<WorkspacePayload> {
  const result = await request<SaveResponse>("/conversations/save", {
    method: "POST",
    body: JSON.stringify({ access, conversations, currentId, expectedRevision }),
  });
  return result.data.workspace;
}

export async function continueConversation(
  access: AccessLevel,
  sourceConversationId: string,
  expectedRevision: number,
): Promise<ContinueResponse["data"]> {
  const result = await request<ContinueResponse>("/conversations/continue", {
    method: "POST",
    body: JSON.stringify({ access, sourceConversationId, expectedRevision }),
  });
  return result.data;
}

export async function transitionConversation(access: AccessLevel, conversationId: string, state: "active" | "archived" | "deleted", expectedRevision: number): Promise<WorkspacePayload> {
  const result = await request<{ data: { workspace: WorkspacePayload } }>(`/conversations/${state === "archived" ? "archive" : state === "deleted" ? "delete" : "restore"}`, {
    method: "POST", body: JSON.stringify({ access, conversationId, expectedRevision }),
  });
  return result.data.workspace;
}

export async function loadConversationView(access: AccessLevel, state: "active" | "archived" | "deleted") {
  const result = await request<{ data: { workspace: WorkspacePayload } }>(`/conversations?access=${encodeURIComponent(access)}&view=${state}`);
  return result.data.workspace.conversations as (Conversation & { effectiveState: "active" | "archived" | "deleted"; projectName?: string })[];
}

let recoveryStorage: Storage | undefined;
try { if (typeof window !== "undefined") recoveryStorage = window.sessionStorage; } catch { /* Memory copy and unload warning remain available. */ }
export const conversationDurability = new ConversationDurability(saveConversationWorkspace, recoveryStorage);
export const queueConversationWorkspaceSave = conversationDurability.save.bind(conversationDurability);
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (event) => {
    if (!conversationDurability.needsUnloadWarning()) return;
    event.preventDefault(); event.returnValue = "";
  });
}

// Selection is a browser preference, never a content replacement or revision.
export function rememberConversationSelection(access: AccessLevel, currentId: string) {
  try { if (typeof localStorage !== "undefined") localStorage.setItem(`zeroos-chat-selection-${access}`, currentId); } catch { /* Navigation remains usable. */ }
}
export function hasBlankConversationSelection(access: AccessLevel) {
  try { return typeof localStorage !== "undefined" && localStorage.getItem(`zeroos-chat-selection-${access}`) === ""; }
  catch { return false; }
}
/** The shared canonical currentId is only a hint; a row from the other experience is never adopted. */
export function recalledConversationSelection(access: AccessLevel, workspace: WorkspacePayload, experience: ConversationExperience) {
  let selected: string | null = null;
  try { if (typeof localStorage !== "undefined") selected = localStorage.getItem(`zeroos-chat-selection-${access}`); } catch { /* Fall back to canonical selection. */ }
  if (selected === "") return "";
  const id = selected ?? workspace.currentId;
  const row = workspace.conversations.find(c => c.id === id);
  return row && conversationInExperience(row, experience) ? id : "";
}

/** Inert Personal consumer for the staged partition slice. Deliberately has no
 * generation/recovery/selection API and never touches the Studio singleton.
 * A fresh context gets a fresh consumer; canonical data comes only from HTTP. */
export function createPersonalConversationClient(scope:ContentBrowserScope,requestFetch:typeof fetch=fetch) {
 const check=()=>checkContentBrowserScope(scope);check();
 async function call<T>(route:string,body?:unknown):Promise<T> {
  check();const payload=body===undefined?undefined:JSON.stringify(body);
  const response=await requestFetch(API+route,{method:body===undefined?'GET':'POST',credentials:'include',cache:'no-store',
   ...(payload===undefined?{}:{headers:{'Content-Type':'application/json'},body:payload})});
  check();const result=await response.json();check();
  if(!response.ok||result?.ok!==true)throw Error(result?.error?.message??'Personal conversation request refused.');
  return result.data as T;
 }
 return Object.freeze({
  load:async()=>{const result=await call<{workspace:WorkspacePayload}>('/conversations?access=user');check();return result.workspace;},
  create:async(operationId:string,expectedRevision:number,projectId:string|null=null)=>call<{conversationId:string;revision:number}>('/conversations/create',{version:1,operationId,access:'user',expectedRevision,experience:'zeroos',projectId}),
  save:async(workspace:WorkspacePayload)=>{
   check();if(workspace.access!=='user')throw Error('Personal seat unavailable.');
   const result=await call<{workspace:WorkspacePayload}>('/conversations/save',{access:'user',conversations:workspace.conversations,currentId:workspace.currentId,expectedRevision:workspace.revision});check();return result.workspace;
  },
 });
}
