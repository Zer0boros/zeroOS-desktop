/**
 * Knowledge data that crosses the Supervisor API boundary.
 * Processing internals and client-only status models stay separate.
 */
export type KnowledgeSourceState = "active" | "inactive";
export type KnowledgeSourceType = "imported" | "project";
export type KnowledgeSourceAvailability = "available" | "unavailable";
export type KnowledgeSourceUnavailableReason = "missing" | "unreadable";

export type KnowledgeSource = {
  id: string;
  name: string;
  extension: string;
  mediaType: string;
  sourceType: KnowledgeSourceType;
  state: KnowledgeSourceState;
  availability: KnowledgeSourceAvailability;
  availabilityChangedAt: number;
  unavailableReason?: KnowledgeSourceUnavailableReason;
  sizeBytes: number;
  sha256: string;
  importedAt: number;
  indexedAt: number;
  modifiedAt: number;
  textChars: number;
  chunks: number;
  originalPath: string;
  extractedPath: string;
  pdfReading?: { version: 1; pages: number; unreadable: number[] };
  relativePath?: string;
  projectRoot?: string;
  workspaceId?: string;
};

export type KnowledgeChunk = {
  id: string;
  sourceId: string;
  ordinal: number;
  page?: number;
  section?: string;
  sourceSha256?: string;
  text: string;
};

export type KnowledgeLibrary = {
  path: string;
  sources: KnowledgeSource[];
  chunkCount: number;
  activeCount: number;
  supportedExtensions: string[];
  approvedProjectPaths: string[];
};

export type KnowledgeImportRequest = {
  name: string;
  mediaType?: string;
  base64: string;
  includeScannedPages?: true;
};

export type KnowledgeToggleRequest = {
  id: string;
  active: boolean;
};

export type KnowledgeReindexResult = {
  sources: number;
  chunks: number;
};

export type KnowledgeProjectSyncResult = KnowledgeReindexResult & {
  changed: number;
  unchanged: number;
  removed: number;
  elapsedMs: number;
  indexBytes: number;
};
