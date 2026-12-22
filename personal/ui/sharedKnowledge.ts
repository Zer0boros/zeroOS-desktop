/**
 * RB3 L2 (M3, phone): the label under a reply that was answered using shared knowledge. Contract: incoming/api-contract.md,
 * "Shared knowledge on the phone reply path" (item 3): the only extra field is `sharedKnowledge?: true` on ChatReply and in
 * the chat request snapshot. Nothing about sources is shown (names and paths are redacted server-side). Import-free
 * (allow-listed in scripts/build-personal.mjs; flagged for X).
 */
export const SHARED_KNOWLEDGE_LABEL = 'Answered using shared knowledge';
/** True only when the field is exactly `true` (absent, false, 'true' or 1 show nothing). */
export function sharedKnowledgeOf(value: unknown): boolean {
 return !!value && typeof value === 'object' && !Array.isArray(value) && (value as { sharedKnowledge?: unknown }).sharedKnowledge === true;
}
/** A saved assistant turn that carries the flag itself. */
export const turnUsedSharedKnowledge = (turn: unknown): boolean => sharedKnowledgeOf(turn) && (turn as { role?: unknown }).role === 'assistant';
