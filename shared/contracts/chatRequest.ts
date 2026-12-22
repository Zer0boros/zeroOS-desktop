import type { ContextMetrics } from './context';
import type { ConversationRecallSearchData, ConversationRecallResult } from './recall';

export type ChatRequestOrigin = Readonly<{
  id: string; access: 'user' | 'advanced' | 'admin'; conversationId: string; userMessageId: string;
  capability: 'auto' | 'chat' | 'reasoning' | 'coding' | 'vision' | 'image' | 'research';
  mode: 'chat' | 'reasoning' | 'vision' | 'image';
}>;
export type ChatReply = {
  generatedDocument?: import('./generatedDocument').GeneratedDocument;
  research?:import('./documentResearch').DocumentResearchView;
  routeResult?: import('./conversationRoute').RouteV2Result;
  ok: boolean; text?: string; model?: string; runtime?: string; thinkingHidden?: boolean;
  imageUrl?: string; asset?: { id: string };
  sources?: Array<{ ref: string; sourceId: string; name: string; path?: string; section?: string; chunkId: string; ordinal: number; page?: number; score: number; excerpt: string; excerptKind?: 'complete' | 'trimmed'; sha256: string }>;
  recall?: ConversationRecallSearchData; error?: string | { message?: string }; code?: string; cancelled?: boolean;
  completionReason?: import('./personalReply').CompletionReason;
  context?: ContextMetrics;
  /** Phone/remote replies only: shared knowledge was used. Never accompanied by source names, paths or excerpts. */
  sharedKnowledge?: true;
  /** live-typing-1: the reply ended early and its typed part was saved (`assistant` holds it). Absent: ended normally or nothing saved. */
  endedEarly?: import('./personalReply').EndedEarly;
};
export type ChatRequestStatus = 'admitting' | 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'save_failed';
export type ChatRequestSnapshot = {
  routeResult?: import('./conversationRoute').RouteV2Result;
  codingHandoff?:{taskId:string;submission:string};
  /** Internal entry form. The phone's GET /chat/requests sends `preview` as a plain string (personalChatRequestView). */
  preview?: import('./publicPreview').PublicPreview;
  cancellationRequested?: boolean;
  origin: ChatRequestOrigin; status: ChatRequestStatus; result?: ChatReply; message?: string;
  /** 'starting': the model is loading; 'waiting' (parallel-gen-1): waiting for exclusive work (Coding, Reasoning, Vision, Imagine, the Mac) before admission. */
  phase?: 'starting' | 'waiting';
  waitingReason?: import('./personalReply').ReplyWaitReason;
  assistant?: { completionReason?: 'eos' | 'length'; endedEarly?: import('./personalReply').EndedEarly; id: string; role: 'assistant'; content: string; createdAt: number; capability?: string;
    model?: string; runtime?: string; thinkingHidden?: boolean; imageUrl?: string; assetId?: string;
    error?: string; generatedDocument?: import('./generatedDocument').GeneratedDocumentEntry; research?:import('./documentResearch').DocumentResearchView; sources?: ChatReply['sources']; recallSources?: ConversationRecallResult[]; provenanceOrigin?: 'server-recorded' };
};
