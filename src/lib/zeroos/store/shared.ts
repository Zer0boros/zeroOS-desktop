import { DEFAULT_APPEARANCE } from "../appearance";
import { residencyFromRuntime } from "../runtimeResidency";
import { conversationDurability, queueConversationWorkspaceSave, rememberConversationSelection } from "../conversationApi";
import type {
  AccessLevel,
  ActiveTask,
  Capability,
  Conversation,
  Lifecycle,
  PreviewState,
  SettingsState,
} from "../types";
import type { ChatWorkspace, StoreGet, StoreSet, ZeroOSState } from "./types";

export function uid(prefix: string) {

  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;

}

export function now() {

  return Date.now();

}

export function ensureWorkspaces(raw?: Partial<Record<AccessLevel, ChatWorkspace>> | null): Record<AccessLevel, ChatWorkspace> {

  const src = raw ?? {};

  const one = (level: AccessLevel): ChatWorkspace => {

    const hit = src[level];

    if (hit?.conversations && hit.conversations.length > 0) {

      const currentId =

        hit.currentId === "" || hit.conversations.some((c) => c.id === hit.currentId)

          ? hit.currentId

          : hit.conversations[0].id;

      return { conversations: hit.conversations, currentId };

    }

    return { conversations: [], currentId: "" };

  };

  return { user: one("user"), advanced: one("advanced"), admin: one("admin") };

}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const KNOWN_SYNTHETIC_CONVERSATION_IDS = new Set([
  ...Array.from({ length: 10 }, (_, index) => `u_${String(index + 1).padStart(2, "0")}`),
  ...Array.from({ length: 10 }, (_, index) => `a_${String(index + 1).padStart(2, "0")}`),
  ...Array.from({ length: 10 }, (_, index) => `m_${String(index + 1).padStart(2, "0")}`),
]);
const KNOWN_SYNTHETIC_USER_IDS = new Set(["u_you", "u_maya", "u_pending", "u_disabled", "u_empty"]);

function removeLegacyDemoConversations(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.filter((conversation) => {
    if (!isRecord(conversation)) return true;
    return typeof conversation.id !== "string" || !KNOWN_SYNTHETIC_CONVERSATION_IDS.has(conversation.id);
  });
}

/**
 * Migrate browser-only state without allowing old prototype identity or
 * catalog records to return after the Supervisor became authoritative.
 */
export function migratePersistedBrowserState(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};

  const { osUsers: persistedUsers, selectedUser: _obsoleteSelectedUser, ...migrated } = raw;
  const legacyUsers = Array.isArray(migrated.legacyOsUsers)
    ? migrated.legacyOsUsers.filter(
        (user) => !(isRecord(user) && typeof user.id === "string" && KNOWN_SYNTHETIC_USER_IDS.has(user.id)),
      )
    : [];
  const unknownUsers = Array.isArray(persistedUsers)
    ? persistedUsers.filter((user) => !isRecord(user) || typeof user.id !== "string" || !KNOWN_SYNTHETIC_USER_IDS.has(user.id))
    : [];
  if (legacyUsers.length || unknownUsers.length) {
    const byId = new Map<string, unknown>();
    const unkeyed: unknown[] = [];
    for (const user of [...legacyUsers, ...unknownUsers]) {
      if (isRecord(user) && typeof user.id === "string") byId.set(user.id, user);
      else unkeyed.push(user);
    }
    migrated.legacyOsUsers = [...byId.values(), ...unkeyed];
  }

  if ("conversations" in migrated) {
    migrated.conversations = removeLegacyDemoConversations(migrated.conversations);
  }

  if (isRecord(migrated.workspaces)) {
    const workspaces: Record<string, unknown> = {};
    for (const [level, workspace] of Object.entries(migrated.workspaces)) {
      if (!isRecord(workspace)) {
        workspaces[level] = workspace;
        continue;
      }
      const conversations = removeLegacyDemoConversations(workspace.conversations);
      const currentId = typeof workspace.currentId === "string" && Array.isArray(conversations)
        && conversations.some((conversation) => isRecord(conversation) && conversation.id === workspace.currentId)
        ? workspace.currentId
        : "";
      workspaces[level] = { ...workspace, conversations, currentId };
    }
    migrated.workspaces = workspaces;
  }

  if (Array.isArray(migrated.diagnostics)) {
    migrated.diagnostics = migrated.diagnostics.filter(
      (diagnostic) => !isRecord(diagnostic) || diagnostic.code !== "ZEROOS-IMG-120",
    );
  }

  return migrated;
}

export function inboxPatch(

  get: () => ZeroOSState,

  conversations: Conversation[],

  currentId: string,

  extra: Partial<ZeroOSState> = {},

) {

  const access = get().access;

  return {

    conversations,

    currentId,

    workspaces: {

      ...get().workspaces,

      [access]: { conversations, currentId },

    },

    ...extra,

  };

}

export function adoptConversationIssuedFields(get:StoreGet,set:StoreSet,access:AccessLevel,remote:import('../conversationDurability').WorkspacePayload|undefined){
    if(!remote)return;
    // Only adopt acknowledged server fields; never overwrite newer local text/title.
    const latest=get(),current=access===latest.access?latest:latest.workspaces[access];
    const merged=current.conversations.map(c=>{const saved=remote.conversations.find(row=>row.id===c.id);return saved?.experience!==undefined&&c.experience===undefined?{...c,experience:saved.experience}:c;});
    const workspaces={...latest.workspaces,[access]:{conversations:merged,currentId:current.currentId}};
    set(access===latest.access?{conversations:merged,workspaces}:{workspaces});
}

export function persistConversationWorkspace(get: () => ZeroOSState, set: StoreSet, requestedAccess?: AccessLevel) {
  const state = get();
  const access = requestedAccess ?? state.access;
  const workspace = access === state.access ? state : state.workspaces[access];
  const canonicalIds = conversationDurability.canonicalConversationIds(access);
  const conversations = workspace.conversations.filter(conversation => conversationShouldPersist(conversation) || canonicalIds.has(conversation.id)).map(c=>!canonicalIds.has(c.id)&&c.experience===undefined?{...c,experience:'zeroos' as const}:c);
  const currentId = conversations.some((conversation) => conversation.id === workspace.currentId)
    ? workspace.currentId
    : "";

  rememberConversationSelection(access, currentId);
  void queueConversationWorkspaceSave(access, conversations, currentId).then(remote => {
    adoptConversationIssuedFields(get,set,access,remote);
  }).catch((error) => {
    get().addDiagnostic({
      code: "ZEROOS-CONV-001",
      type: "persistence",
      severity: "error",
      component: "Conversation Service",
      observed: error instanceof Error ? error.message : "Conversation save failed",
      expected: "Conversation state saved under the zeroOS data root",
      next: "Check the data root and local API, then retry the conversation action.",
    });
  });
}


// These identifiers belonged to the old browser-only demo cards. They are
// filtered during the one-time migration and never written to the Supervisor
// project store.
export const LEGACY_PROJECT_IDS = new Set(["p_obs", "p_studio", "p_desk"]);

export const REASONING_IDLE_MS = 5 * 60 * 1000;

export const defaultSettings: SettingsState = {

  appearance: DEFAULT_APPEARANCE,

  displayName: "Admin",

  osId: "mac-admin.local",

  workspaceName: "zeroOS",

  startPage: "chat",

  autosave: true,

  density: "comfortable",

  launchOnStartup: false,

  minimizeToTray: true,

};

/** Fix 5 (owner requirement: only "Admin" on the Mac): retired stored defaults become "Admin". A name the person typed is kept. */
// A pattern, not copy: it only recognises the two retired stored defaults (any case, trimmed).
export const RETIRED_DEFAULT_DISPLAY_NAME = /^\s*(?:owner|mac admin)\s*$/i;
export function migrateDisplayName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return RETIRED_DEFAULT_DISPLAY_NAME.test(value) ? "Admin" : value;
}

export function readyResidency(): ZeroOSState["residency"] {
  return residencyFromRuntime({ loaded: true });
}

export function currentConversation(state: Pick<ZeroOSState, "conversations" | "currentId">) {

  const list = state.conversations ?? [];

  if (!state.currentId) return undefined;

  return list.find((c) => c.id === state.currentId);

}

export function conversationHasContent(conversation: Pick<Conversation, "messages">) {
  return conversation.messages.some(
    (message) =>
      message.content.trim().length > 0 ||
      Boolean(message.attachments?.length) ||
      Boolean(message.imageUrl),
  );
}

export function conversationShouldPersist(conversation: Pick<Conversation, "messages" | "continuation" | "state">) {
  return conversationHasContent(conversation) || Boolean(conversation.continuation) || conversation.state !== undefined;
}

export function mapCapabilityForApi(c: Capability) {

  if (c === "auto") return "auto";

  return c;

}

export function previewFromState(

  lifecycle: Lifecycle,

  imageAvailable: boolean,

  activeTask: ActiveTask | null,

): PreviewState {

  if (lifecycle === "off") return "off";

  if (lifecycle === "starting") return "starting";

  if (lifecycle === "stopping") return "stopping";

  if (lifecycle === "startup_failed") return "failed";

  if (lifecycle === "recovery") return "recovery";

  if (lifecycle === "active" || activeTask) return "active";

  if (!imageAvailable) return "optional";

  return "ready";

}
