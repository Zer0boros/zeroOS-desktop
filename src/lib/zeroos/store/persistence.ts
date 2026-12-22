import {checkContentBrowserScope,type ContentBrowserScope} from '../contentBrowserScope';
import type {WorkspacePayload} from '../conversationDurability';
import { normalizeAppearance } from "../appearance";
import type { PersistOptions } from "zustand/middleware";
import type { AccessLevel, Capability, OsUser } from "../types";
import type { ChatWorkspace, ZeroOSState } from "./types";
import { ensureWorkspaces, migrateDisplayName, migratePersistedBrowserState } from "./shared";

export const persistOptions: PersistOptions<ZeroOSState, Record<string, unknown>> = {

      name: "zeroos-local-v5",

      version: 6,

      migrate: (persistedState) => migratePersistedBrowserState(persistedState),

      merge: (persisted, current) => {

        const p = (persisted ?? {}) as Record<string, unknown>;
        const storedSettings = p.settings && typeof p.settings === "object" && !Array.isArray(p.settings)
          ? p.settings as Record<string, unknown> : {};
        const settings = { ...current.settings, ...storedSettings, appearance: normalizeAppearance(storedSettings.appearance),
          displayName: migrateDisplayName(storedSettings.displayName) ?? current.settings.displayName };

        if (current.lifecycle === "starting" || current.lifecycle === "stopping") {

          const {
            lifecycleRequest: _persistedLifecycleRequest,
            lifecycleChatShutdown: _persistedChatShutdown,
            shutdownHandoff: _persistedShutdownHandoff,
            shutdownIssue: _persistedShutdownIssue,
            residency: _persistedResidency,
            memoryUsedGb: _persistedMemoryUsedGb,
            memoryPressure: _persistedMemoryPressure,
            volume: _legacyVolume,
            volumeBusy: _legacyVolumeBusy,
            disconnect: _legacyDisconnect,
            ...safePersisted
          } = migratePersistedBrowserState(p);

          const capability = safePersisted.capability ?? current.capability;

          return {

            ...current,

            ...safePersisted,

            // RB3 A5 (Ruling 11): a legacy "video" selection is not a capability; it restores as Auto.
            capability: capability === "coding"
              ? current.currentId && current.reasoningChats[current.currentId] ? "reasoning" : "auto"
              : capability === "video" ? "auto" : capability as Capability,

            settings,

            lifecycle: current.lifecycle,

            bootIndex: current.bootIndex >= 0 ? current.bootIndex : 0,

            stopIndex: current.stopIndex,

          };

        }

        // Lifecycle and runtime capability state are Supervisor-owned. Older
        // browser snapshots may still contain them, so discard those keys
        // while rehydrating instead of allowing stale UI state to win.
        const {
          lifecycle: _persistedLifecycle,
          imageAvailable: _persistedImageAvailable,
          residency: _persistedResidency,
          memoryUsedGb: _persistedMemoryUsedGb,
          memoryPressure: _persistedMemoryPressure,
          lifecycleRequest: _persistedLifecycleRequest,
          lifecycleChatShutdown: _persistedChatShutdown,
          shutdownHandoff: _persistedShutdownHandoff,
          shutdownIssue: _persistedShutdownIssue,
          assets: _persistedAssets,
          permissions: _persistedPermissions,
          volume: _persistedVolume,
          volumeBusy: _persistedVolumeBusy,
          disconnect: _persistedDisconnect,
          knowledge: _persistedKnowledge,
          ...browserState
        } = migratePersistedBrowserState(p);
        const merged = { ...current, ...browserState, capability: "auto" as Capability, reasoningChats: {}, reasoningLastActivityAt: 0 };

        const workspaces = ensureWorkspaces(merged.workspaces as Record<AccessLevel, ChatWorkspace> | undefined);

        const access = (merged.access as AccessLevel) || "user";

        const inbox = workspaces[access];

        const osUsers: OsUser[] = [];

        return {

          ...merged,

          settings,

          workspaces,

          osUsers,

          legacyOsUsers: Array.isArray(merged.legacyOsUsers) ? merged.legacyOsUsers : [],

          selectedUser: "",

          conversations: inbox.conversations ?? [],

          currentId: inbox.currentId,

        };

      },

      partialize: (s) => ({

        diagnostics: s.diagnostics,


        nav: s.nav,

        access: s.access,

        settings: s.settings,

        theme: s.theme,

        legacyOsUsers: s.legacyOsUsers,

        dataRootPath: s.dataRootPath,

      }),

      onRehydrateStorage: () => (state) => {

        state?.setHydrated();

      },

    };

/** Personal's inert consumer keeps no browser transcript, recovered draft,
 * selected model or legacy preferences. It must read its canonical partition.
 * Studio's established persistOptions above remains unchanged. */
export function personalPersistOptions(scope:ContentBrowserScope):PersistOptions<{workspace:WorkspacePayload},Record<string,unknown>> {
 const check=()=>checkContentBrowserScope(scope);check();
 return {
  name:scope.key,version:1,
  migrate:()=>{check();return {};},
  merge:()=>{check();return {workspace:{schemaVersion:1,revision:0,savedAt:0,access:'user',currentId:'',conversations:[]}};},
  partialize:()=>{check();return {};},
 };
}
