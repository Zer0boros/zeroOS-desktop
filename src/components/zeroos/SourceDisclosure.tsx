import type { ChatMessage } from "@/lib/zeroos/types";

type SourceDisclosureProps = {
  messageId: string;
  sources?: ChatMessage["sources"];
  recallSources?: ChatMessage["recallSources"];
  provenanceOrigin?: ChatMessage["provenanceOrigin"];
};

export function SourceDisclosure({ messageId, sources = [], recallSources = [], provenanceOrigin }: SourceDisclosureProps) {
  const count = sources.length + recallSources.length;
  if (count === 0) return null;
  const recorded = provenanceOrigin === "server-recorded";

  return (
    <details data-transcript-noncontent="" className="zero-chat-source-disclosure group mt-3 border-t border-border/70 pt-2.5">
      <summary className="zero-chat-inline-action flex cursor-pointer list-none items-center gap-1 text-[10px] font-medium tracking-[0.14em] text-subtle uppercase outline-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="text-xs transition-transform group-open:rotate-90">›</span>
        <span>Sources ({count})</span>
      </summary>
      <div className="mt-2 grid gap-1.5">
        <p className="text-[11px] text-subtle">
          {recorded ? "zeroOS gave these sources to this reply" : "Sources saved with an older reply"}
          {recorded
            ? ". This does not prove the reply is true, that the model used them faithfully, or that they are still available."
            : ". zeroOS kept them, but cannot confirm where they came from or whether the model was given them."}
        </p>
        {recallSources.some((source) => source.access) ? (
          <p className="text-[11px] text-subtle">
            This workspace-view label identifies the canonical source location within your workspace; it does not grant or expand access.
          </p>
        ) : null}
        {sources.map((source) => (
          <div
            key={`${messageId}_${source.ref}_${source.chunkId}_${source.sha256}`}
            className="zero-chat-source-disclosure__record grid min-w-0 gap-1 rounded-md bg-panel px-2.5 py-2 text-[11px] text-muted shadow-[var(--shadow-border)]"
          >
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
              <span className="font-medium text-fg">[{source.ref}]</span>
              <span className="min-w-0 break-words">Knowledge · {source.path || source.name}</span>
              {source.section ? <span className="text-subtle">{source.section}</span> : null}
              {source.page !== undefined ? <span className="text-subtle">p.{source.page}</span> : null}
              <span className="text-subtle">chunk {source.ordinal}</span>
              <span className="text-subtle">version {source.sha256.slice(0, 12)}</span>
            </div>
            <p className="text-[10px] font-medium tracking-[0.08em] text-subtle uppercase">
              {!recorded ? "Stored excerpt claim" : source.excerptKind === "complete"
                ? "Text the model was given"
                : source.excerptKind === "trimmed"
                  ? "Shortened text the model was given"
                  : "Preview saved with an older reply"}
            </p>
            {recorded && source.excerptKind !== "complete" && source.excerptKind !== "trimmed" ? (
              <p className="text-subtle">The exact text the model was given is not available for this older reply.</p>
            ) : null}
            <p className="whitespace-pre-wrap break-words text-subtle">{source.excerpt}</p>
          </div>
        ))}
        {recallSources.map((source) => (
          <div
            key={`${messageId}_${source.resultId}`}
            className="zero-chat-source-disclosure__record grid min-w-0 gap-0.5 rounded-md bg-panel px-2.5 py-2 text-[11px] text-muted shadow-[var(--shadow-border)]"
          >
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
              <span className="font-medium text-fg">Recall</span>
              <span className="min-w-0 break-words">{source.conversationTitle || "Untitled conversation"}</span>
              <span className="text-subtle">{new Date(source.timestamp).toISOString()}</span>
              <span className="text-subtle">{source.role} · {source.conversationId}</span>
              {source.access ? <span className="text-subtle">· your {source.access} workspace view</span> : null}
            </div>
            <p className="break-words text-subtle">{source.excerpt}</p>
          </div>
        ))}
      </div>
    </details>
  );
}
