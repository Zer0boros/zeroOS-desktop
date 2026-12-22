/**
 * Phone-path chat history window (Option A + B of REPLY-LIMITS-AND-STREAMING-v2 §6.4).
 *
 * Picks the newest whole messages that fit a token budget, always keeping the newest user turn,
 * holds a fixed reserve (default 1,500 tokens, Owner ruling Option B) of that same budget when the chat
 * does not fit, and folds the existing non-model excerpt summary of the dropped older turns
 * (context.ts derivedCompactionContext, the same block assembleActiveContext uses) into the
 * first kept user message. Built per request: no I/O, no module state, no cache, no model text,
 * no logging. Equal input gives equal output. Messages are never split, so no UTF-16 surrogate
 * pair is ever cut by this module (summary excerpts are JSON-escaped by context.ts).
 *
 * Storage is untouched: only the prompt is trimmed.
 */
import { derivedCompactionContext } from "./context.js";

export type PhoneHistoryRole = "user" | "assistant";

export interface PhoneHistoryMessage {
  role: PhoneHistoryRole;
  content: string;
  createdAt?: string;
  id?: string;
}

/** Injected token counter. Must be pure and return a finite number >= 0. Never a model call here. */
export type PhoneTokenCounter = (text: string) => number;

export interface PhoneHistoryInput {
  /** Full chat, oldest first; the last message is the new user turn (already carrying Recall/Knowledge). */
  messages: ReadonlyArray<PhoneHistoryMessage>;
  /** History budget including the last turn, excluding the reply reserve. */
  budgetTokens: number;
  countTokens: PhoneTokenCounter;
  /** Share of budgetTokens held for the dropped-turn summary when the chat does not fit (default 1500). */
  summaryReserveTokens?: number;
}

export interface PhoneHistoryWindow {
  messages: Array<{ role: PhoneHistoryRole; content: string }>;
  trimmed: boolean;
  droppedCount: number;
  summaryIncluded: boolean;
  usedTokens: number;
  /** Each kept message's id, or `idx:<n>` (its index in the input) when it has none. Summary not listed. */
  includedTurnIds: string[];
}

/** Thrown by buildPhoneHistoryWindow when the newest user turn alone exceeds the budget. Carries no message text. */
export class PhoneHistoryTooLarge extends Error {
  readonly newestTurnTokens: number;
  readonly budgetTokens: number;
  constructor(newestTurnTokens: number, budgetTokens: number) {
    super("The newest message alone exceeds the phone history budget.");
    this.name = "PhoneHistoryTooLarge";
    this.newestTurnTokens = newestTurnTokens;
    this.budgetTokens = budgetTokens;
  }
}

export interface PhoneHistoryBudget {
  /** Hard prompt ceiling (SE passes 16000). */
  maxPromptTokens: number;
  /** Reply reserve (2700); used only by the time maths. */
  replyCapTokens: number;
  /** Tokens already spent outside the history (default 0; the phone path has no system prompt today). */
  systemTokens?: number;
  /** The time limit applies only when this is given. */
  timeBudgetMs?: number;
  /** Prompt reading rate, default 250 tok/s. */
  prefillTokensPerSec?: number;
  /** Writing rate, default 19 tok/s. */
  decodeTokensPerSec?: number;
}

export interface PhoneHistoryTryInput {
  messages: ReadonlyArray<PhoneHistoryMessage>;
  countTokens: PhoneTokenCounter;
  budget: PhoneHistoryBudget;
  /** As on buildPhoneHistoryWindow (default 1500). */
  summaryReserveTokens?: number;
}

export type PhoneHistoryResult =
  | ({ ok: true; budgetTokens: number } & PhoneHistoryWindow)
  | { ok: false; reason: "newest-turn-too-large"; newestTurnTokens: number; budgetTokens: number };

/** Suggested values from REPLY-LIMITS-AND-STREAMING-v2 §2/§6.4 and SE's runtime budget. */
export const PHONE_HISTORY_DEFAULTS = Object.freeze({
  maxPromptTokens: 16_000,
  replyCapTokens: 2_700,
  timeBudgetMs: 240_000,
  prefillTokensPerSec: 250,
  decodeTokensPerSec: 19,
});

/** Owner ruling Option B (t713u): ~1,500 of the 16,000-token window is held for the older-turn summary. */
export const PHONE_SUMMARY_RESERVE_TOKENS = 1_500;

/** Separates the derived block from the user's own text. The block itself starts with
 * "DERIVED CONVERSATION COMPACTION (non-authoritative ...)" and ends with "End derived compaction." */
export const PHONE_SUMMARY_SEPARATOR = "\n\n";

function invalid(what: string): never {
  throw new TypeError(`Phone history window: invalid ${what}.`);
}

function nonNegative(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) invalid(what);
  return value;
}

/**
 * Effective history budget:
 *   min(maxPromptTokens, floor((timeBudgetMs/1000 - replyCapTokens/decodeTokensPerSec) * prefillTokensPerSec)) - systemTokens,
 * the time term only when timeBudgetMs is given, floored and clamped at 0.
 */
export function phoneHistoryBudgetTokens(budget: PhoneHistoryBudget): number {
  if (!budget || typeof budget !== "object") invalid("budget");
  const maxPrompt = nonNegative(budget.maxPromptTokens, "maxPromptTokens");
  const replyCap = nonNegative(budget.replyCapTokens, "replyCapTokens");
  const system = nonNegative(budget.systemTokens ?? 0, "systemTokens");
  let ceiling = maxPrompt;
  if (budget.timeBudgetMs !== undefined) {
    const timeMs = nonNegative(budget.timeBudgetMs, "timeBudgetMs");
    const prefill = nonNegative(budget.prefillTokensPerSec ?? PHONE_HISTORY_DEFAULTS.prefillTokensPerSec, "prefillTokensPerSec");
    const decode = nonNegative(budget.decodeTokensPerSec ?? PHONE_HISTORY_DEFAULTS.decodeTokensPerSec, "decodeTokensPerSec");
    if (prefill === 0 || decode === 0) invalid("token rate");
    const readSeconds = timeMs / 1000 - replyCap / decode;
    ceiling = Math.min(ceiling, Math.floor(readSeconds * prefill));
  }
  return Math.max(0, Math.floor(ceiling - system));
}

function validMessages(messages: ReadonlyArray<PhoneHistoryMessage>): void {
  if (!Array.isArray(messages) || messages.length === 0) invalid("messages (empty)");
  for (const message of messages) {
    if (!message || (message.role !== "user" && message.role !== "assistant") || typeof message.content !== "string") invalid("message");
    if (message.id !== undefined && (typeof message.id !== "string" || message.id === "")) invalid("message id");
  }
  if (messages[messages.length - 1].role !== "user") invalid("messages (the last message must be the new user turn)");
}

/**
 * Pure core. Throws PhoneHistoryTooLarge when the newest user turn alone exceeds budgetTokens.
 *
 * Owner ruling (Option B, t713u): when the chat does not fit, a fixed share (summaryReserveTokens,
 * default 1500) of the same budget is held for the excerpt summary of ALL dropped turns; recent turns
 * fill the rest. The newest user turn always wins (the reserve shrinks to budget - newest), the total
 * never exceeds budgetTokens, and a chat that fit before still fits (no new refusal, no dropped turns).
 */
export function buildPhoneHistoryWindow(input: PhoneHistoryInput): PhoneHistoryWindow {
  const { messages, countTokens } = input;
  const budget = nonNegative(input.budgetTokens, "budgetTokens");
  const reserve = nonNegative(input.summaryReserveTokens ?? PHONE_SUMMARY_RESERVE_TOKENS, "summaryReserveTokens");
  if (typeof countTokens !== "function") invalid("countTokens");
  validMessages(messages);
  const count = (text: string): number => nonNegative(countTokens(text), "token count");
  const idOf = (index: number): string => messages[index].id ?? `idx:${index}`;

  const last = messages.length - 1;
  const costs: number[] = messages.map((message) => count(message.content));
  if (costs[last] > budget) throw new PhoneHistoryTooLarge(costs[last], budget);

  // Newest-first fill under `limit`: units are an assistant reply with the user turn right before it
  // (a pair is never split) or a single message; contiguous newest suffix only (the first unit that
  // does not fit stops the fill); then the window starts with a user turn.
  const fill = (limit: number) => {
    let start = last;
    let used = costs[last];
    let reachedOldest = false;
    for (let index = last - 1; index >= 0;) {
      const paired = messages[index].role === "assistant" && index > 0 && messages[index - 1].role === "user";
      const first = paired ? index - 1 : index;
      let cost = 0;
      for (let i = first; i <= index; i += 1) cost += costs[i];
      if (used + cost > limit) break;
      used += cost;
      start = first;
      index = first - 1;
    }
    reachedOldest = start === 0;
    while (messages[start].role !== "user") {
      used -= costs[start];
      start += 1;
    }
    return { start, used, reachedOldest };
  };

  // Summary of the turns before `start`, shrunk deterministically (newest K dropped turns, K halving)
  // until the folded first kept message fits `limit`; undefined when even one turn's block does not fit.
  const summarise = (start: number, used: number, limit: number) => {
    const omitted = messages.slice(0, start).map((message, index) => ({ role: message.role, content: message.content, id: idOf(index) }));
    for (let take = omitted.length; take >= 1; take = Math.floor(take / 2)) {
      const folded = `${derivedCompactionContext(omitted.slice(-take))}${PHONE_SUMMARY_SEPARATOR}${messages[start].content}`;
      const total = used - costs[start] + count(folded);
      if (total <= limit) return { folded, used: total, complete: take === omitted.length };
    }
    return undefined;
  };

  const result = (start: number, used: number, folded?: string): PhoneHistoryWindow => {
    const kept = messages.slice(start).map((message) => ({ role: message.role, content: message.content }));
    if (folded !== undefined) kept[0] = { role: kept[0].role, content: folded };
    return { messages: kept, trimmed: start > 0, droppedCount: start, summaryIncluded: folded !== undefined, usedTokens: used,
      includedTurnIds: kept.map((_, offset) => idOf(start + offset)) };
  };

  // Without a reserve: newest turns at the full budget, the summary only in what is left over.
  const leftover = () => {
    const plain = fill(budget);
    const summary = plain.start > 0 ? summarise(plain.start, plain.used, budget) : undefined;
    return summary ? result(plain.start, summary.used, summary.folded) : result(plain.start, plain.used);
  };

  // Whole chat fits (every unit fits the full budget): unchanged behaviour, no reserve held back.
  if (reserve === 0 || fill(budget).reachedOldest) return leftover();

  // Reserve path. The newest turn wins: the reserve shrinks to budget - newest.
  const held = Math.min(reserve, budget - costs[last]);
  const recent = fill(budget - held);
  const summary = recent.start > 0 ? summarise(recent.start, recent.used, budget) : undefined;
  // No summary fits even for one dropped turn: the reserve would only waste room, so use the plain fill.
  if (!summary) return leftover();

  // One refill pass (terminates: no loop). If the summary covered every dropped turn and left room,
  // refill recent turns into budget - (that summary's cost) and keep the result only if the summary of
  // the new, smaller dropped set again covers all of it within budget; otherwise keep the first result.
  const summaryCost = summary.used - recent.used;
  if (summary.complete && summary.used < budget) {
    const wider = fill(budget - summaryCost);
    if (wider.start < recent.start && wider.start > 0) {
      const again = summarise(wider.start, wider.used, budget);
      if (again && again.complete) return result(wider.start, again.used, again.folded);
    }
  }
  return result(recent.start, summary.used, summary.folded);
}

/** Thin entry with the budget maths; returns a typed refusal instead of throwing for an over-budget newest turn. */
export function tryBuildPhoneHistoryWindow(input: PhoneHistoryTryInput): PhoneHistoryResult {
  const budgetTokens = phoneHistoryBudgetTokens(input.budget);
  try {
    return { ok: true, budgetTokens, ...buildPhoneHistoryWindow({ messages: input.messages, countTokens: input.countTokens, budgetTokens, summaryReserveTokens: input.summaryReserveTokens }) };
  } catch (error) {
    if (error instanceof PhoneHistoryTooLarge) {
      return { ok: false, reason: "newest-turn-too-large", newestTurnTokens: error.newestTurnTokens, budgetTokens: error.budgetTokens };
    }
    throw error;
  }
}
