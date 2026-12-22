import { SEMANTIC_INDEX_REBUILD_REASON, type ConversationRecallStatus } from "../../../shared/contracts/recall";

/**
 * Fix 7 (owner requirement: Recall must be visible): a small Recall indicator driven
 * by the server's real state. R23: Recall stays ON by default; nothing here turns it off.
 *  - available:     the local semantic model answers (meaning search plus keywords)
 *  - keyword only:  the server answers but the semantic model is not available
 *  - off:           the Recall status could not be read (no answer, or an answer that carries an error)
 */
export type RecallIndicatorState = "available" | "keyword-only" | "off";
export type RecallIndicator = { state: RecallIndicatorState; label: string; detail: string };
/** noAnswer: true only when no reply arrived at all (the request itself failed); a reply with an error is not that. */
export type RecallStatusResult = { ok: true; status: ConversationRecallStatus } | { ok: false; message: string; noAnswer?: boolean };

export function recallIndicator(result: RecallStatusResult | null): RecallIndicator | null {
  if (!result) return null;
  if (!result.ok) return { state: "off", label: "Recall: off", detail: result.noAnswer === true
    ? "zeroOS did not answer the Recall check just now. Open this page again to check again."
    : "Recall could not be checked just now. Open this page again to check again." };
  const { status } = result;
  const chats = `${status.indexedConversations} chat${status.indexedConversations === 1 ? "" : "s"} indexed`;
  if (status.semantic?.available === true) return { state: "available", label: "Recall: available", detail: `Meaning and keyword search · ${chats}` };
  const reason = status.semantic?.unavailableReason ? ` (${status.semantic.unavailableReason})` : "";
  return { state: "keyword-only", label: "Recall: keyword only", detail: `Recall can match words in earlier chats, but searching by meaning is not available right now${reason} · ${chats}` };
}

/**
 * 206 small item (plan item 10): the Knowledge page hint follows the real state of the local semantic model, which
 * Knowledge search shares with Recall. It no longer says "unavailable" while the model is available.
 */
export function knowledgeSearchHint(result: RecallStatusResult | null): string {
  const intro = "Files imported here can inform shared Knowledge answers. New PDFs include readable scanned pages.";
  const outro = "Private chat attachments stay outside this Library.";
  if (result?.ok && result.status.semantic?.available === true) return `${intro} Search uses meaning and keywords. ${outro}`;
  // Review F6: only the index of earlier chats is out of date; the model works and Knowledge still searches by meaning.
  if (result?.ok && result.status.semantic?.unavailableReason === SEMANTIC_INDEX_REBUILD_REASON) {
    return `${intro} Search uses meaning and keywords. zeroOS is updating its search index for earlier chats; this happens by itself. ${outro}`;
  }
  if (result?.ok) return `${intro} The local search-by-meaning model is not available right now, so search uses keywords. ${outro}`;
  return `${intro} ${outro}`;
}
