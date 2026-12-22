import type { StateCreator } from "zustand";

import type {
  AccessLevel,
  ActiveTask,
  ActivityEvent,
  AgentItem,
  AssetItem,
  Attachment,
  AuthMethod,
  Capability,
  ChatMessage,
  Conversation,
  Diagnostic,
  FileEntry,
  GrantId,
  Lifecycle,
  LogEntry,
  MemoryItem,
  NavId,
  OsUser,
  Project,
  Residency,
  SettingsState,
  ThemeName,
} from "../types";

import type { DataRootInfo } from "../dataRoot";
import type { StartupHydrationLease } from "../startupHydration";

export type ChatWorkspace = {

  conversations: Conversation[];

  currentId: string;

};

export type ZeroOSState = {
  /** Unsent UI drafts only; excluded from persistOptions and cleared on identity loss/change. */
  composerDraftIdentity: string | null;
  composerDrafts: Record<string,{text:string;files:Attachment[]}>;

  hydrated: boolean;

  access: AccessLevel;

  /** Local Mac seat signal; `null` until known. Session-only, never persisted. */
  localSeat: boolean | null;

  lifecycle: Lifecycle;

  lifecycleRequest: "start" | "stop" | null;

  /** Result of this tab's explicit Stop. Progress observers never initiate or replay it. */
  shutdownHandoff?: Promise<import('../lifecycleApi').SupervisorStatus>;
  /** The gesture has ended without a receipt. Only a fresh Supervisor read can reconcile it. */
  shutdownIssue?: { detail: string };

  bootIndex: number;

  stopIndex: number;

  nav: NavId;

  capability: Capability;

  capabilitySelectionVersion: number;

  reasoningChats: Record<string, true>;

  reasoningLastActivityAt: number;

  conversations: Conversation[];

  currentId: string;

  workspaces: Record<AccessLevel, ChatWorkspace>;

  projects: Project[];

  /** One-shot browser navigation target; never part of canonical Project state. */
  projectNavigationTarget: { id: string; state: "active" | "archived" | "deleted" } | null;

  assets: AssetItem[];

  memories: MemoryItem[];

  agents: AgentItem[];

  files: FileEntry[];

  activity: ActivityEvent[];

  logs: LogEntry[];

  diagnostics: Diagnostic[];

  settings: SettingsState;

  memoryUsedGb: number;

  memoryPressure: number;

  residency: Record<"main" | "reasoning" | "coding" | "image" | "vision" | "video", Residency>;

  backupPhase: "idle" | "preparing" | "copying" | "verifying" | "finalizing" | "done" | "exceptions";

  backupPct: number;

  recoveryPct: number;

  sending: boolean;

  imageAvailable: boolean | null;

  tailscale: boolean;

  selectedFile: string;

  selectedMemory: string;

  selectedAgent: string;

  selectedDiag: string;

  activeTask: ActiveTask | null;

  uptimeLabel: string;

  backupVault: "a" | "b";

  theme: ThemeName;

  osUsers: OsUser[];

  /** Legacy browser identity rows retained for migration audit only. */
  legacyOsUsers: unknown[];

  selectedUser: string;

  dataRootPath: string;

  dataRootInfo: DataRootInfo | null;

  setHydrated: () => void;

  setAccess: (a: AccessLevel) => void;

  setLocalSeat: (localSeat: boolean) => void;

  start: () => void;

  tickBoot: () => void;

  beginStop: () => void;

  tickStop: () => void;

  /** Session-only return hint for the model setup link in ordinary Chat. */
  chatSetupReturn?: { identity: string; access: AccessLevel; id: string };
  setNav: (nav: NavId, fromChatSetup?: boolean) => void;

  openProjectFromLibrary: (id: string) => void;

  clearProjectNavigationTarget: () => void;

  setCapability: (c: Capability) => void;

  setReasoningForCurrentChat: (enabled: boolean) => void;

  touchReasoningSession: () => void;

  expireReasoningSession: () => void;

  clearReasoningSession: () => void;

  resolveConversations: (access: AccessLevel) => Promise<void>;
  hydrateConversations: (access?: AccessLevel, lease?: StartupHydrationLease, readOnly?: boolean) => Promise<boolean>;

  hydrateProjects: (lease?: StartupHydrationLease, readOnly?: boolean) => Promise<void>;

  newConversation: (projectId?: string) => void;

  continueConversation: (sourceConversationId: string) => Promise<boolean>;
  transitionConversation: (conversationId: string, state: "active" | "archived" | "deleted", access?: AccessLevel) => Promise<boolean>;

  moveConversationToProject: (id: string, projectId: string | null) => void;

  selectConversation: (id: string) => void;
  refreshSelectedConversation: () => Promise<void>;

  pinConversation: (id: string, pinned?: boolean) => void;

  renameConversation: (id: string, title: string) => void;

  deleteConversation: (id: string) => Promise<void>;

  pushUser: (text: string, attachments: Attachment[], effectiveCapability?: Capability) => string;

  pushAssistant: (content: string, extra?: Partial<ChatMessage>, conversationId?: string) => void;

  setSending: (sending: boolean) => void;

  addAsset: (asset: AssetItem) => void;

  addDiagnostic: (d: Omit<Diagnostic, "at">) => void;

  startBackup: () => void;

  tickBackup: () => void;

  tickRecovery: () => void;

  pauseAgent: (id: string) => void;

  updateSettings: (patch: Partial<SettingsState>) => void;

  selectFile: (id: string) => void;

  selectMemory: (id: string) => void;

  selectAgent: (id: string) => void;

  selectDiag: (id: string) => void;

  tickActiveTask: () => void;

  cancelTask: () => void;

  setTailscale: (on: boolean) => void;

  addFile: () => void;

  addProject: () => Promise<void>;

  renameProject: (id: string, name: string) => Promise<boolean>;

  archiveProject: (id: string, review?: import("../projectsApi").ProjectArchiveReview, selected?: import("../projectsApi").ProjectChatKey[]) => Promise<boolean>;

  restoreProject: (id: string, restoreChats?: boolean) => Promise<boolean>;

  deleteProject: (id: string, deleteChats: boolean, review?: import("../projectsApi").ProjectArchiveReview) => Promise<boolean>;

  addMemory: () => void;

  setBackupVault: (v: "a" | "b") => void;

  simulateBackup: (kind: "skip" | "fail") => void;

  setTheme: (theme: ThemeName) => void;

  selectUser: (id: string) => void;

  createPendingUser: (input: { name: string; username: string; auth: AuthMethod }) => string;

  approveUser: (id: string) => void;

  rejectUser: (id: string) => void;

  disableUser: (id: string) => void;

  enableUser: (id: string) => void;

  grantAccess: (id: string, grant: GrantId) => void;

  revokeAccess: (id: string, grant: GrantId) => void;

  setDelegable: (id: string, grant: GrantId, on: boolean) => void;

  refreshDataRoot: () => Promise<DataRootInfo | null>;

  useDataLocation: (path: string, intent?: "create" | "adopt" | "move", expectedConfiguredIdentity?: string) => Promise<{ ok: boolean; message?: string }>;

  repairDataRoot: () => Promise<{ ok: boolean; message?: string }>;

};


export type StoreSet = Parameters<StateCreator<ZeroOSState>>[0];
export type StoreGet = Parameters<StateCreator<ZeroOSState>>[1];
export type StoreSlice<Keys extends keyof ZeroOSState> = (set: StoreSet, get: StoreGet) => Pick<ZeroOSState, Keys>;
