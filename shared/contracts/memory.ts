/**
 * Memory data that crosses the Supervisor API boundary.
 * Persistence envelopes and client presentation models stay outside this file.
 */
export type MemoryClass = "A" | "B" | "E" | "F";

export type MemoryKind =
  | "preference"
  | "project_decision"
  | "explicit_directive"
  | "derived_observation"
  | "fact";

export type MemoryScope = "personal" | "project";
export type MemoryStatus = "candidate" | "active" | "superseded" | "archived";
export type MemorySourceType = "manual" | "conversation" | "system";
export type MemoryCreatedBy = "user" | "zeroOS";

export type MemoryProvenance = {
  sourceType: MemorySourceType;
  sourceId?: string;
  createdBy: MemoryCreatedBy;
  note?: string;
};

export type MemoryApiItem = {
  id: string;
  title: string;
  body: string;
  class: MemoryClass;
  kind: MemoryKind;
  scope: MemoryScope;
  projectId?: string;
  status: MemoryStatus;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  provenance: MemoryProvenance;
  supersedes?: string;
  supersededBy?: string;
};

export type MemoryCreateRequest = {
  title: string;
  body: string;
  kind: MemoryKind;
  scope: MemoryScope;
  projectId?: string;
  tags?: string[];
};

export type MemoryUpdatePatch = Partial<
  Pick<MemoryApiItem, "title" | "body" | "class" | "kind" | "scope" | "projectId" | "tags" | "status">
>;

export type MemoryListData = {
  path: string;
  memories: MemoryApiItem[];
};

export type MemoryStatusData = {
  ok: boolean;
  path: string;
  count: number;
  message: string;
};
