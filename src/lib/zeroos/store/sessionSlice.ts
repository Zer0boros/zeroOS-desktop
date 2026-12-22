import { DEFAULT_NAV } from "../nav";
import { STANDARD_GRANTS } from "../access";
import type { Capability, OsUser } from "../types";
import type { StoreSlice } from "./types";
import { REASONING_IDLE_MS, conversationHasContent, ensureWorkspaces, uid } from "./shared";
import { createChatShutdownConfirmation } from '../shutdownConfirmation';
import { stopSupervisor } from '../lifecycleApi';
import { studioAccess, studioContentIdentity } from '../studioAccess';
import { toast } from 'sonner';
import { rememberChatView } from '../chatNavigation';

export const createSessionSlice: StoreSlice<"setHydrated" | "setAccess" | "setLocalSeat" | "start" | "tickBoot" | "beginStop" | "tickStop" | "setNav" | "openProjectFromLibrary" | "clearProjectNavigationTarget" | "setCapability" | "setReasoningForCurrentChat" | "touchReasoningSession" | "expireReasoningSession" | "clearReasoningSession" | "selectUser" | "createPendingUser" | "approveUser" | "rejectUser" | "disableUser" | "enableUser" | "grantAccess" | "revokeAccess" | "setDelegable"> = (set, get) => {
  const confirmShutdown = createChatShutdownConfirmation({
    fetch: (...args) => fetch(...args),
    eligible: () => (['ready', 'active'].includes(get().lifecycle) || (studioAccess.get().enabled && studioAccess.get().reachable)) && !get().lifecycleRequest,
    confirm: message => window.confirm(message),
    failure: error => toast.error(error instanceof Error ? error.message : 'Shutdown status is unconfirmed.'),
    beginStop: identity => {
      // The confirmed gesture owns the only POST. Remounting the progress screen only observes it.
      const shutdownHandoff = stopSupervisor(identity);
      void shutdownHandoff.catch(() => {}); // The screen may mount after the request has rejected.
      set({ lifecycleRequest: 'stop', shutdownHandoff, shutdownIssue: undefined, stopIndex: 0,
        sending: false, activeTask: null, capability: 'auto', reasoningChats: {}, reasoningLastActivityAt: 0 });
    },
  });
  return ({

      setHydrated: () => {

        const life = get().lifecycle;

        const access = get().access === "admin" || get().access === "user" || get().access === "advanced" ? get().access : "advanced";

        // Never abort an in-progress start/stop — persist used to map those

        // back to "off" and bounce the user to the OFF screen.

        if (life === "starting" || life === "stopping") {

          set({ hydrated: true, access, ...(get().nav === "agents" ? {nav:"chat" as const} : {}) });

          return;

        }

        const base =

          life === "ready" || life === "active"

            ? { hydrated: true, access, sending: false, activeTask: null }

            : life === "recovery"

              ? { hydrated: true, access, recoveryPct: 32 }

              : { hydrated: true, access, lifecycle: life, bootIndex: -1, stopIndex: -1 };

        set({...base, ...(get().nav === "agents" ? {nav:"chat" as const} : {})});

      },

      setLocalSeat: (localSeat) => { if (get().localSeat !== localSeat) set({ localSeat }); },

      setAccess: (access) => {

        const prev = get().access;

        const workspaces = ensureWorkspaces({

          ...get().workspaces,

          [prev]: { conversations: get().conversations, currentId: get().currentId },

        });

        const next = workspaces[access];

        set({

          access,

          nav: DEFAULT_NAV[access],

          workspaces,

          conversations: next.conversations,

          currentId: next.currentId,

          capability: "auto",
          projectNavigationTarget: null,

          reasoningChats: {},

          reasoningLastActivityAt: 0,

        });

      },

      start: () => {
        const life = get().lifecycle;
        if ((life !== "off" && life !== "startup_failed") || get().lifecycleRequest) return;
        set({
          hydrated: true,
          lifecycleRequest: "start",
          shutdownHandoff: undefined,
          shutdownIssue: undefined,
          bootIndex: 0,
          stopIndex: -1,
          recoveryPct: 0,
          capability: "auto",
          reasoningChats: {},
          reasoningLastActivityAt: 0,
        });
      },

      // Startup and shutdown progression are now owned by the backend Supervisor.
      // These actions remain for prototype compatibility but no longer advance state locally.
      tickBoot: () => undefined,

      beginStop: () => { void confirmShutdown(); },

      tickStop: () => undefined,

      setNav: (nav, fromChatSetup = false) => {
        if (nav === "agents") nav = "chat"; // retired browser entry; Coding backend and ZER0 remain intact.
        // Imagine is a new-conversation entry action. Restoring history bypasses this action.
        if (nav === "imagine") {
          const state = get();
          const open = state.conversations.find(row => row.id === state.currentId);
          const draft=state.composerDraftIdentity===studioContentIdentity()?state.composerDrafts[JSON.stringify([state.access,state.currentId])]:undefined;
          const requiresNew=!open||conversationHasContent(open)||!!draft?.text||!!draft?.files.length;
          if (requiresNew) state.newConversation();
          const next = get();
          if (requiresNew && next.currentId===state.currentId) return;
          rememberChatView(next.access, next.currentId, 'imagine');
        }
        const identity = studioContentIdentity();
        set(state => ({
          nav,
          chatSetupReturn: nav === "models" && fromChatSetup && state.nav === "chat" && identity
            ? { identity, access: state.access, id: state.currentId } : undefined,
          ...(nav === "imagine" ? { capability: "auto" as const, capabilitySelectionVersion: state.capabilitySelectionVersion + 1 } : {}),
        }));
        if (nav === "history") void get().refreshSelectedConversation();
      },

      openProjectFromLibrary: (id) => {
        const project = get().projects.find(row => row.id === id);
        if (!project) return;
        set({ projectNavigationTarget: { id, state: project.state ?? "active" },
          nav: project.state === "deleted" ? "settings" : "projects" });
      },

      clearProjectNavigationTarget: () => set({ projectNavigationTarget: null }),

      setCapability: (capability) => {

        const state = get();
        const reasoningChats = { ...state.reasoningChats };
        if (capability === "coding") capability = state.currentId && reasoningChats[state.currentId] ? "reasoning" : "auto";

        if (capability === "reasoning") {
          if (state.currentId) reasoningChats[state.currentId] = true;
        } else if ((capability === "auto" || capability === "chat") && state.currentId) {
          delete reasoningChats[state.currentId];
        }

        set({
          capability,
          capabilitySelectionVersion: state.capabilitySelectionVersion + 1,
          reasoningChats,
          reasoningLastActivityAt: Date.now(),
          nav: "chat",
        });
        rememberChatView(state.access,state.currentId,'chat');

      },

      setReasoningForCurrentChat: (enabled) => {
        const state = get();
        if (!state.currentId) return;
        const reasoningChats = { ...state.reasoningChats };
        if (enabled) reasoningChats[state.currentId] = true;
        else delete reasoningChats[state.currentId];
        set({
          reasoningChats,
          reasoningLastActivityAt: Date.now(),
          ...(state.capability === "reasoning" && !enabled ? { capability: "auto" as Capability } : {}),
        });
      },

      touchReasoningSession: () => {
        const state = get();
        if (state.lifecycle !== "ready" && state.lifecycle !== "active") return;
        if (Object.keys(state.reasoningChats).length === 0 && state.capability !== "reasoning") return;
        set({ reasoningLastActivityAt: Date.now() });
      },

      expireReasoningSession: () => {
        const state = get();
        if (!state.reasoningLastActivityAt) return;
        if (Date.now() - state.reasoningLastActivityAt < REASONING_IDLE_MS) return;
        if (state.sending && state.capability === "reasoning") return;
        set({
          capability: state.capability === "reasoning" ? "auto" : state.capability,
          reasoningChats: {},
          reasoningLastActivityAt: 0,
        });
      },

      clearReasoningSession: () => {
        const state = get();
        // W55: nothing to clear (the usual pagehide case) means no set(), so no persist write of
        // this tab's possibly stale snapshot (theme, settings, nav) over another tab's newer one.
        if (state.capability !== "reasoning" && state.reasoningLastActivityAt === 0 && Object.keys(state.reasoningChats).length === 0) return;
        set({
          capability: state.capability === "reasoning" ? "auto" : state.capability,
          reasoningChats: {},
          reasoningLastActivityAt: 0,
        });
      },

      selectUser: (id) => set({ selectedUser: id }),

      createPendingUser: ({ name, username, auth }) => {

        const id = uid("u");

        const user: OsUser = {

          id,

          name: name.trim() || "New user",

          username: username.trim() || `${name.trim().toLowerCase().replace(/\s+/g, ".")}.local`,

          kind: "standard",

          status: "pending",

          auth,

          lastActivity: "—",

          grants: [...STANDARD_GRANTS],

          delegable: [],

        };

        set({ osUsers: [...get().osUsers, user], selectedUser: id, nav: "users" });

        return id;

      },

      approveUser: (id) =>

        set({

          osUsers: get().osUsers.map((u) => (u.id === id ? { ...u, status: "active", lastActivity: "Just now" } : u)),

        }),

      rejectUser: (id) =>

        set({

          osUsers: get().osUsers.map((u) => (u.id === id ? { ...u, status: "rejected" } : u)),

        }),

      disableUser: (id) =>

        set({

          osUsers: get().osUsers.map((u) => (u.id === id ? { ...u, status: "disabled" } : u)),

        }),

      enableUser: (id) =>

        set({

          osUsers: get().osUsers.map((u) => (u.id === id ? { ...u, status: "active" } : u)),

        }),

      grantAccess: (id, grant) =>

        set({

          osUsers: get().osUsers.map((u) =>

            u.id === id && !u.grants.includes(grant) ? { ...u, grants: [...u.grants, grant] } : u,

          ),

        }),

      revokeAccess: (id, grant) =>

        set({

          osUsers: get().osUsers.map((u) =>

            u.id === id ? { ...u, grants: u.grants.filter((g) => g !== grant), delegable: u.delegable.filter((g) => g !== grant) } : u,

          ),

        }),

      setDelegable: (id, grant, on) =>

        set({

          osUsers: get().osUsers.map((u) => {

            if (u.id !== id) return u;

            const has = u.delegable.includes(grant);

            if (on && !has) return { ...u, delegable: [...u.delegable, grant] };

            if (!on && has) return { ...u, delegable: u.delegable.filter((g) => g !== grant) };

            return u;

          }),

        }),


  });
};
