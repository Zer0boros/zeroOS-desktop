import type {ConversationExperienceFields,InputRef} from '../../../shared/contracts/conversationExperience';
import type {CodingProjectRef,ConversationWorkRef} from '../../../shared/contracts/conversationCoding';
import type { AppearanceName } from "./appearance";

import type { ContinuationPacket } from "../../../shared/contracts/context";
import type { ConversationRecallResult } from "../../../shared/contracts/recall";

export type Lifecycle =
  | "off"
  | "starting"
  | "ready"
  | "active"
  | "stopping"
  | "startup_failed"
  | "recovery";

export type AccessLevel = "user" | "advanced" | "admin";

export type Capability = "auto" | "chat" | "reasoning" | "coding" | "vision" | "image" | "research";

export type NavId =
  | "chat"
  | "imagine"
  | "history"
  | "files"
  | "projects"
  | "knowledge"
  | "memory"
  | "agents"
  | "assets"
  | "biovault"
  | "activity"
  | "models"
  | "permissions"
  | "system"
  | "overview"
  | "diagnostics"
  | "storage"
  | "backup"
  | "security"
  | "power"
  | "recovery"
  | "logs"
  | "ram"
  | "network"
  | "settings"
  | "users";

export type Residency = "hot" | "warm" | "off";
export type Role = "user" | "assistant" | "system";

export type ImageDimensions = Readonly<{width:number;height:number}>;

export type Attachment = {
  id: string;
  name: string;
  kind: "image" | "file";
  dataUrl?: string;
};

export type KnowledgeCitation = {
  ref: string;
  sourceId: string;
  name: string;
  path?: string;
  section?: string;
  chunkId: string;
  ordinal: number;
  page?: number;
  score: number;
  excerpt: string;
  excerptKind?: "complete" | "trimmed";
  sha256: string;
};

export type ChatMessage = {
  generatedDocument?: import('../../../shared/contracts/generatedDocument').GeneratedDocumentEntry;
  completionReason?: 'eos' | 'length';
  /** server-fix-1120 (b): derived by the server from the reply id on read (R-1); never sent back as authority. */
  endedEarly?: import('../../../shared/contracts/personalReply').EndedEarly;
  inputRef?:InputRef;
  workRef?: ConversationWorkRef;
  id: string;
  role: Role;
  content: string;
  capability?: Capability;
  createdAt: number;
  attachments?: Attachment[];
  imageUrl?: string;
  assetId?: string;
  error?: string;
  model?: string;
  runtime?: string;
  thinkingHidden?: boolean;
  research?:import('../../../shared/contracts/documentResearch').DocumentResearchView;
  sources?: KnowledgeCitation[];
  recallSources?: ConversationRecallResult[];
  provenanceOrigin?: "server-recorded";
};

export type Conversation = ConversationExperienceFields & {
  codingProjectRef?: CodingProjectRef;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  projectId?: string;
  state?: "active" | "archived" | "deleted";
  archivedAt?: number;
  archiveCause?: import('../../../shared/contracts/conversationLifecycle').ArchiveCause;
  deletedAt?: number;
  purgeAfter?: number;
  beforeDeleteState?: "active" | "archived";
  beforeDeleteArchivedAt?: number;
  beforeDeleteArchiveCause?: import('../../../shared/contracts/conversationLifecycle').ArchiveCause;
  pinned?: boolean;
  continuation?: ContinuationPacket;
  messages: ChatMessage[];
};

export type Project = {
  id: string;
  name: string;
  note: string;
  updatedAt: number;
  chats: number;
  files: number;
  memory: number;
  agents: number;
  tasks: number;
  /** Older browser snapshots may omit this; the Supervisor returns a normalized state. */
  state?: "active" | "archived" | "deleted";
  archivedAt?: number;
  deletedAt?: number;
  purgeAfter?: number;
  beforeDeleteState?: "active" | "archived";
  beforeDeleteArchivedAt?: number;
  deletionReceipt?: { members: { access: "user" | "advanced" | "admin"; id: string; disposition: "pending" | "recovered" | "purged" }[] };
};

export type KnowledgeState =
  | "imported"
  | "processing"
  | "ready"
  | "indexed"
  | "active"
  | "dropped"
  | "quarantined"
  | "extracted"
  | "approved"
  | "indexing";

export type KnowledgeItem = {
  id: string;
  title: string;
  source: string;
  state: KnowledgeState;
  items: number;
  updatedAt: number;
};

export type AssetItem = {
  id: string;
  name: string;
  type: string;
  purpose: string;
  version: string;
  status: "draft" | "approved" | "archived";
  imageUrl?: string;
};

export type Diagnostic = {
  code: string;
  type: string;
  severity: "info" | "warning" | "error";
  component: string;
  observed: string;
  expected: string;
  next: string;
  at: number;
};

export type MemoryItem = {
  id: string;
  title: string;
  body: string;
  kind: "preference" | "fact" | "pattern" | "project";
  confidence: "high" | "medium" | "low";
  tags: string[];
  at: number;
};

export type AgentItem = {
  id: string;
  name: string;
  role: string;
  status: "running" | "idle" | "watching" | "paused";
  note: string;
  uptime: string;
  tasks: number;
  current?: string;
  progress?: number;
  access: { label: string; ok: boolean }[];
};

export type FileEntry = {
  id: string;
  name: string;
  type: string;
  modified: string;
  size: string;
  folder?: boolean;
};

export type ActivityEvent = {
  id: string;
  at: string;
  title: string;
  detail: string;
  actor: string;
  tone: "ready" | "active" | "warn" | "accent";
};

export type LogEntry = {
  id: string;
  at: string;
  source: string;
  level: "INFO" | "WARN" | "ERROR";
  message: string;
};

export type ActiveTask = {
  kind: "image" | "coding" | "reasoning" | "video";
  title: string;
  step: string;
  progress: number;
  eta: string;
  steps: { label: string; state: "done" | "work" | "queued" }[];
};

export type PreviewState =
  | "off"
  | "starting"
  | "ready"
  | "optional"
  | "active"
  | "stopping"
  | "failed"
  | "recovery";

export type ThemeName = "dark" | "light";

export type AccountKind = "personal" | "standard" | "admin";
export type AccountStatus = "pending" | "active" | "disabled" | "rejected" | "not_configured";
export type AuthMethod = "totp" | "passkey" | "none";

export type GrantId =
  | "chat"
  | "image"
  | "files"
  | "biovault"
  | "system_view"
  | "resource_view"
  | "active_models"
  | "ram_police"
  | "job_management"
  | "approved_model_control"
  | "storage_status"
  | "service_lock"
  | "delegation";

export type OsUser = {
  id: string;
  name: string;
  username: string;
  kind: AccountKind;
  status: AccountStatus;
  auth: AuthMethod;
  lastActivity: string;
  lastSignIn?: string;
  sessionMinutes?: number;
  signedOutAt?: string;
  sessionOpen?: boolean;
  signInCount30d?: number;
  grants: GrantId[];
  delegable: GrantId[];
  isYou?: boolean;
};

export type SettingsState = {
  appearance: AppearanceName;
  displayName: string;
  osId: string;
  workspaceName: string;
  startPage: NavId;
  autosave: boolean;
  density: "comfortable" | "compact";
  launchOnStartup: boolean;
  minimizeToTray: boolean;
};
