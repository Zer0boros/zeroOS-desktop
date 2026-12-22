export type ContextPressure = "normal" | "compact" | "high" | "critical" | "unavailable";

export type ContextMetrics = {
  pressure: ContextPressure;
  model: string;
  contextWindowTokens?: number;
  contextWindowSource?: "runtime" | "configuration";
  contextTokensUsed?: number;
  contextTokensEstimated: boolean;
  usableContextTokens?: number;
  percentageUsed?: number;
  reservedOutputTokens: number;
  reservedSystemTokens: number;
  reservedToolTokens: number;
  reservedInputTokens: number;
  compactedTokenAmount?: number;
  recentVerbatimTokens?: number;
  compactionCount: number;
  contextBuildMs: number;
  overflowPrevented: boolean;
}

export type DerivedContextProvenance = {
  source: "conversation-compaction" | "conversation-continuation";
  authoritative: false;
  derived: true;
};

export type DerivedSummaryEvidenceClass =
  | "goal"
  | "established-fact"
  | "decision"
  | "constraint"
  | "open-task"
  | "important-entity"
  | "current-state";

export type DerivedSummaryItem = {
  sourceMessageId: string;
  sourceRole: "user" | "assistant";
  evidenceClass: DerivedSummaryEvidenceClass;
  interpretation: "derived-classification" | "extracted-entity";
  excerpt: string;
  normalized: true;
};

export type LegacyDerivedConversationSummary = {
  schemaVersion: 1;
  sourceConversationId?: string;
  sourceMessageIds: string[];
  createdAt: number;
  fields: {
    goal: string;
    establishedFacts: string[];
    decisions: string[];
    constraints: string[];
    openTasks: string[];
    importantEntities: string[];
    currentState: string;
    relevantSourceReferences: string[];
    recentUnresolvedDetails: string[];
  };
  provenance: DerivedContextProvenance;
};

export type ProvenancedDerivedConversationSummary = {
  schemaVersion: 2;
  sourceConversationId?: string;
  sourceMessageIds: string[];
  createdAt: number;
  items: DerivedSummaryItem[];
  provenance: DerivedContextProvenance;
};

export type DerivedConversationSummary =
  | LegacyDerivedConversationSummary
  | ProvenancedDerivedConversationSummary;

export type ContinuationTurn = {
  sourceMessageId: string;
  role: "user" | "assistant";
  content: string;
};

export type ContinuationPacket = {
  schemaVersion: 1;
  sourceConversationId: string;
  generatedAt: number;
  summary: DerivedConversationSummary;
  recentTurns: ContinuationTurn[];
  provenance: DerivedContextProvenance;
};
