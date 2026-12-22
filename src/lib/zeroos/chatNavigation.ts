import type { AccessLevel, Conversation } from "./types";
import { conversationInExperience } from '../../../shared/contracts/conversationExperience';
import { studioContentIdentity } from './studioAccess';

/** Existing capabilities describe display intent; ambiguous legacy rows stay ordinary Chat. */
export function conversationSurface(row: Conversation | undefined): 'chat' | 'imagine' {
  if (!row || !conversationInExperience(row, 'zeroos')) return 'chat';
  const replies = row.messages.filter(message => message.role === 'assistant' && !message.error);
  if (replies.some(message => message.capability !== 'image')) return 'chat';
  const lastUser = row.messages.filter(message => message.role === 'user').at(-1);
  if (lastUser?.capability === 'image') return 'imagine';
  if (lastUser?.capability && !['auto','image'].includes(lastUser.capability)) return 'chat';
  return replies.some(message => message.capability === 'image' && message.assetId) ? 'imagine' : 'chat';
}

const VIEW_KEY = 'zeroos-chat-view-v1';
/** This tab's surface is only a hint, bound to the current local Identity session. */
export function rememberChatView(access: AccessLevel, id: string, kind: 'chat'|'imagine') {
  const identity = studioContentIdentity();
  if (!identity) return;
  try { browserSessionStorage()?.setItem(VIEW_KEY, JSON.stringify({version:1, identity, access, id, kind})); } catch { /* optional navigation */ }
}
export function recalledChatView(access: AccessLevel, id: string) {
  try {
    const raw = browserSessionStorage()?.getItem(VIEW_KEY);
    if (!raw || raw.length > 1024) return;
    const value = JSON.parse(raw);
    if (Object.keys(value).sort().join(',') === 'access,id,identity,kind,version' && value.version === 1 &&
      value.identity === studioContentIdentity() && value.access === access && value.id === id &&
      ['chat','imagine'].includes(value.kind)) return value.kind as 'chat'|'imagine';
  } catch { /* no authority or content in this preference */ }
}

export const NEW_CHAT_SESSION_KEY = "zeroos-new-chat-session";
const DRAFT_DESCRIPTOR_VERSION = 1 as const;
const LEGACY_PROJECT_MARKER_PREFIX = "project:";
const ACCESS_LEVELS = new Set<AccessLevel>(["user", "advanced", "admin"]);
const DRAFT_ID = /^c_[a-z0-9]{8}$/;
const PROJECT_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/;

export type NewChatDraftDescriptor = {
  version: typeof DRAFT_DESCRIPTOR_VERSION;
  id: string;
  access: AccessLevel;
  createdAt: number;
  projectId?: string;
};

export type NewChatSessionStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

export function shouldOpenNewChat({
  explicitNewChat,
  startupSessionStarted,
  browserReload,
  identity,
  startupIdentity,
}: {
  explicitNewChat: boolean;
  startupSessionStarted: boolean;
  browserReload: boolean;
  identity?: string | null;
  startupIdentity?: string | null;
}) {
  if(identity!==undefined){
    if(!identity)return false;
    const same=identity===startupIdentity||(identity==='disabled'&&startupIdentity==='1');
    if(!same)return true;
  }
  return explicitNewChat || (!startupSessionStarted && !browserReload);
}

function browserSessionStorage(): NewChatSessionStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function parseDescriptor(raw: string | null): NewChatDraftDescriptor | undefined {
  if (!raw || raw.length > 512 || raw === "1" || raw.startsWith(LEGACY_PROJECT_MARKER_PREFIX)) return undefined;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const keys = Object.keys(value ?? {});
    if (
      !value ||
      keys.some(key => !["version", "id", "access", "createdAt", "projectId"].includes(key)) ||
      value.version !== DRAFT_DESCRIPTOR_VERSION ||
      typeof value.id !== "string" ||
      !DRAFT_ID.test(value.id) ||
      typeof value.access !== "string" ||
      !ACCESS_LEVELS.has(value.access as AccessLevel) ||
      typeof value.createdAt !== "number" ||
      !Number.isSafeInteger(value.createdAt) ||
      value.createdAt < 0 ||
      value.createdAt > Date.now() + 60_000 ||
      (value.projectId !== undefined && (typeof value.projectId !== "string" || !PROJECT_ID.test(value.projectId)))
    ) return undefined;
    return {
      version: DRAFT_DESCRIPTOR_VERSION,
      id: value.id,
      access: value.access as AccessLevel,
      createdAt: value.createdAt,
      ...(typeof value.projectId === "string" ? { projectId: value.projectId } : {}),
    };
  } catch {
    return undefined;
  }
}

export function selectedNewChatDraft(access: AccessLevel, storage = browserSessionStorage()) {
  try {
    const descriptor = parseDescriptor(storage?.getItem(NEW_CHAT_SESSION_KEY) ?? null);
    return descriptor?.access === access ? descriptor : undefined;
  } catch {
    return undefined;
  }
}

export function draftConversation(descriptor: NewChatDraftDescriptor): Conversation {
  return {
    experience:'zeroos',
    id: descriptor.id,
    title: "",
    createdAt: descriptor.createdAt,
    updatedAt: descriptor.createdAt,
    ...(descriptor.projectId ? { projectId: descriptor.projectId } : {}),
    messages: [],
  };
}

export function rememberNewChatDraft(
  descriptor: Omit<NewChatDraftDescriptor, "version">,
  storage = browserSessionStorage(),
) {
  const value: NewChatDraftDescriptor = { version: DRAFT_DESCRIPTOR_VERSION, ...descriptor };
  if (!parseDescriptor(JSON.stringify(value))) return false;
  try {
    storage?.setItem(NEW_CHAT_SESSION_KEY, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function hasNewChatSelection(storage = browserSessionStorage()) {
  try {
    const value = storage?.getItem(NEW_CHAT_SESSION_KEY) ?? null;
    return value === "1" || Boolean(value?.startsWith(LEGACY_PROJECT_MARKER_PREFIX)) || Boolean(parseDescriptor(value));
  } catch {
    return false;
  }
}

export function hasNewChatSelectionForAccess(access: AccessLevel, storage = browserSessionStorage()) {
  try {
    const value = storage?.getItem(NEW_CHAT_SESSION_KEY) ?? null;
    if (value === "1" || value?.startsWith(LEGACY_PROJECT_MARKER_PREFIX)) return true;
    return parseDescriptor(value)?.access === access;
  } catch {
    return false;
  }
}

/** Legacy navigation compatibility. New drafts use rememberNewChatDraft. */
export function setNewChatSelection(selected: boolean, storage = browserSessionStorage()) {
  try {
    if (selected) storage?.setItem(NEW_CHAT_SESSION_KEY, "1");
    else storage?.removeItem(NEW_CHAT_SESSION_KEY);
  } catch {
    // A blocked session store must not prevent chat navigation.
  }
}

/** Legacy navigation compatibility. New project drafts use rememberNewChatDraft. */
export function setNewChatProjectSelection(projectId: string, storage = browserSessionStorage()) {
  try {
    const project = projectId.trim();
    if (project) storage?.setItem(NEW_CHAT_SESSION_KEY, `${LEGACY_PROJECT_MARKER_PREFIX}${encodeURIComponent(project)}`);
    else setNewChatSelection(true, storage);
  } catch {
    // A blocked session store must not prevent chat navigation.
  }
}

export function newChatProjectId(storage = browserSessionStorage(), access?: AccessLevel) {
  try {
    const value = storage?.getItem(NEW_CHAT_SESSION_KEY) ?? null;
    const descriptor = parseDescriptor(value);
    if (descriptor) return !access || descriptor.access === access ? descriptor.projectId : undefined;
    if (!value?.startsWith(LEGACY_PROJECT_MARKER_PREFIX)) return undefined;
    const projectId = decodeURIComponent(value.slice(LEGACY_PROJECT_MARKER_PREFIX.length)).trim();
    return PROJECT_ID.test(projectId) ? projectId : undefined;
  } catch {
    return undefined;
  }
}

export function clearNewChatSelection(storage = browserSessionStorage()) {
  setNewChatSelection(false, storage);
}

export function detachMissingDraftProject(projectIds: ReadonlySet<string>, storage = browserSessionStorage()) {
  try {
    const descriptor = parseDescriptor(storage?.getItem(NEW_CHAT_SESSION_KEY) ?? null);
    if (!descriptor?.projectId || projectIds.has(descriptor.projectId)) return undefined;
    const detached = { ...descriptor, projectId: undefined };
    storage?.setItem(NEW_CHAT_SESSION_KEY, JSON.stringify(detached));
    return detached;
  } catch {
    return undefined;
  }
}

/** Clear or detach only the deleted project's draft descriptor. */
export function clearDeletedProjectSelection(
  projectId: string,
  deleteChats = false,
  storage = browserSessionStorage(),
) {
  const descriptor = selectedDescriptor(storage);
  if (descriptor?.projectId === projectId) {
    if (deleteChats) clearNewChatSelection(storage);
    else {
      const { version: _version, ...draft } = descriptor;
      rememberNewChatDraft({ ...draft, projectId: undefined }, storage);
    }
    return;
  }
  if (newChatProjectId(storage) === projectId) {
    if (deleteChats) clearNewChatSelection(storage);
    else setNewChatSelection(true, storage);
  }
}

function selectedDescriptor(storage: NewChatSessionStorage | null) {
  try {
    return parseDescriptor(storage?.getItem(NEW_CHAT_SESSION_KEY) ?? null);
  } catch {
    return undefined;
  }
}
