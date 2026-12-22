/**
 * Conversation Recall data that crosses the Supervisor API boundary.
 * Recall is derived evidence; canonical conversation files remain authoritative.
 */
export type ConversationRecallScope = "conversation" | "project" | "all";

/** 206 review F6: the one "not available" reason where the meaning model itself works: the derived index of earlier
 *  chats is out of date. zeroOS rebuilds it automatically on the next Recall search. */
export const SEMANTIC_INDEX_REBUILD_REASON = "The derived semantic index requires rebuilding.";

export type ConversationRecallAccess = "user" | "advanced" | "admin";

export type ConversationRecallSearchRequest = {
  query: string;
  scope?: ConversationRecallScope;
  conversationId?: string;
  projectId?: string;
  limit?: number;
};

export type ConversationRecallContinuation = {
  sourceConversationId: string;
};

export type ConversationRecallResult = {
  resultId: string;
  conversationId: string;
  conversationTitle: string;
  sourceMessageIds: string[];
  matchedMessageId: string;
  timestamp: number;
  role: "user" | "assistant";
  excerpt: string;
  score: number;
  rank: number;
  matchType: "text" | "semantic" | "hybrid";
  /** The cosine similarity from the approved local semantic model, when used. */
  semanticSimilarity?: number;
  /** The pre-fusion lexical score, when lexical evidence was also present. */
  lexicalScore?: number;
  /** Access/view workspace containing the canonical source. */
  access?: ConversationRecallAccess;
  projectId?: string;
  continuation?: ConversationRecallContinuation;
};

export type ConversationRecallMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
};

export type ConversationRecallPassage = {
  conversationId: string;
  conversationTitle: string;
  matchedMessageId: string;
  messages: ConversationRecallMessage[];
  /** Access/view workspace containing the canonical source. */
  access?: ConversationRecallAccess;
  projectId?: string;
  continuation?: ConversationRecallContinuation;
};

export type ConversationRecallMetrics = {
  indexVersion: 1;
  indexedConversations: number;
  indexedMessages: number;
  lastIndexUpdateAt?: number;
  searchDurationMs: number;
  candidates: number;
  returned: number;
  semanticAvailable: boolean;
  semanticCandidates: number;
  semanticQualifiedCandidates: number;
  semanticRelevanceFloor: number;
  semanticQueryDurationMs?: number;
  semanticModelLoadDurationMs?: number;
};

export type ConversationRecallSearchData = {
  query: string;
  scope: ConversationRecallScope;
  results: ConversationRecallResult[];
  metrics: ConversationRecallMetrics;
};

export type ConversationRecallFetchRequest = {
  conversationId: string;
  messageIds: string[];
  sourceAccess?: ConversationRecallAccess;
};

export type ConversationRecallFetchData = {
  passages: ConversationRecallPassage[];
};

export type ConversationRecallStatus = {
  path: string;
  indexVersion: 1;
  indexedConversations: number;
  indexedMessages: number;
  lastIndexUpdateAt?: number;
  semantic?: {
    available: boolean;
    path: string;
    indexVersion: 2;
    modelId: string;
    revision: string;
    dimension: number;
    maxSeqLength: 512;
    pooling: string;
    normalization: string;
    relevanceFloor: number;
    indexedConversations: number;
    indexedMessages: number;
    lastIndexUpdateAt?: number;
    unavailableReason?: string;
  };
};
