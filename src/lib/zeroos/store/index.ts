export const BOOT_STAGES_LIST = [

  "Supervisor",

  "System",

  "Critical storage",

  "State integrity",

  "Core services",

  "RAM Police",

  "AI runtime",

  "Main Assistant",

  "Reasoning",

] as const;

export const BOOT_HINTS = [

  "Supervisor control process online",

  "Host environment checked",

  "Configured data root verified",

  "Previous shutdown marker and persistent conversations, Memory, Continuity and Knowledge state verified",

  "Check the core services",

  "Check available memory",

  "Load the local Chat model, if one is selected",

  "Main Assistant readiness verified",

  "Reasoning remains on demand",

] as const;

export const STOP_STAGES_LIST = [

  "GATE · Stop new work",

  "DRAIN · Park active tasks",

  "DRAIN · Save state",

  "RELEASE · Flush writes",

  "RELEASE · Close services",

  "RELEASE · Unload models",

  "SEAL · Mark clean shutdown",

] as const;

export const STOP_HINTS = [

  "No new AI requests accepted",

  "Active generation gets a short grace period",

  "Server-side conversations, Memory, Continuity and Knowledge state are saved",

  "Tracked persistent-state filesystem writes complete",

  "Managed child services are quiesced",

  "Local model stops and leaves memory",

  "Persistent state validated and clean-shutdown marker written",

] as const;

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createAssetSlice } from "./assetSlice";
import { createConversationSlice } from "./conversationSlice";
import { createMemorySlice } from "./memorySlice";
import { createProjectSlice } from "./projectSlice";
import { createSessionSlice } from "./sessionSlice";
import { createSystemSlice } from "./systemSlice";
import { createUiSlice } from "./uiSlice";
import { currentConversation, conversationHasContent, conversationShouldPersist, mapCapabilityForApi, previewFromState, defaultSettings, ensureWorkspaces, migratePersistedBrowserState } from "./shared";
import { persistOptions } from "./persistence";
import {studioAccess,studioContentIdentity} from '../studioAccess';
import { preferredTheme } from "../themeSync";
import type { ZeroOSState } from "./types";

export const useZeroOS = create<ZeroOSState>()(
  persist(
    (set, get) => ({

      hydrated: false,
      composerDraftIdentity: studioContentIdentity(),
      composerDrafts: {},

      access: "user",

      localSeat: null,

      lifecycle: "off",

      lifecycleRequest: null,

      bootIndex: -1,

      stopIndex: -1,

      nav: "chat",

      capability: "auto",

      capabilitySelectionVersion: 0,

      reasoningChats: {},

      reasoningLastActivityAt: 0,

      conversations: [],

      currentId: "",

      workspaces: ensureWorkspaces(),

      projects: [],

      projectNavigationTarget: null,

      assets: [],

      memories: [],

      agents: [],

      files: [],

      activity: [],

      logs: [],

      diagnostics: [],

      settings: defaultSettings,

      memoryUsedGb: 0,

      memoryPressure: 0,

      residency: { main: "off", reasoning: "off", coding: "off", image: "off", vision: "off", video: "off" },

      backupPhase: "idle",

      backupPct: 0,

      recoveryPct: 0,

      sending: false,

      imageAvailable: null,

      tailscale: false,

      selectedFile: "",

      selectedMemory: "",

      selectedAgent: "",

      selectedDiag: "",

      activeTask: null,

      uptimeLabel: "—",

      backupVault: "a",

      theme: preferredTheme(),

      osUsers: [],

      legacyOsUsers: [],

      selectedUser: "",

      dataRootPath: "",

      dataRootInfo: null,

      ...createSessionSlice(set, get),

      ...createConversationSlice(set, get),

      ...createProjectSlice(set, get),

      ...createAssetSlice(set, get),

      ...createMemorySlice(set, get),

      ...createSystemSlice(set, get),

      ...createUiSlice(set, get),

    }),

    persistOptions
  ),
);

export { currentConversation, conversationHasContent, conversationShouldPersist, mapCapabilityForApi, migratePersistedBrowserState, previewFromState };
export type { ZeroOSState };

// UI custody only. This uses the existing in-memory store; partialize excludes both fields.
studioAccess.subscribe(()=>{const identity=studioContentIdentity();if(useZeroOS.getState().composerDraftIdentity!==identity)useZeroOS.setState({composerDraftIdentity:identity,composerDrafts:{}});});
