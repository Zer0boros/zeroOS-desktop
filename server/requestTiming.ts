/**
 * fix-b69188 item 6: server-only timing marks for one chat request, to find the gap before the first word
 * (the Owner's b69188 test: ~10 s web / ~8.6 s phone with a ~0.3 s model TTFT on short prompts).
 *
 * One stderr-free console line per stage, first occurrence only:
 *   [timing] stage=<stage> request=<request id> ms=<ms since received>
 * The request id is the client-chosen request identity (already in the request body and the snapshot wire). No user
 * text, prompt, conversation id, account, path or secret is ever logged, and nothing here is user-facing.
 * Stages: received (POST accepted for admission), admitted (entry running), recall_done (Recall lookup settled,
 * Mac Chat only), prompt_sent (generation request written to the MLX worker), first_token (first reply text stored on
 * the entry), first_poll (first observation that served this request after first_token), settled.
 * A failed document conversion also marks its fixed document_* stage with no document contents.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export const TIMING_STAGES = Object.freeze(['received', 'admitted', 'recall_done', 'prompt_sent', 'first_token', 'first_poll', 'settled',
  'document_provider', 'document_limit', 'document_size', 'document_json_parse', 'document_schema', 'document_chart_reconcile', 'document_render', 'document_verify'] as const);
export type TimingStage = typeof TIMING_STAGES[number];
type Track = { t0: number; seen: Set<TimingStage>; settledAt?: number };
const MAX_TRACKED = 256, KEEP_AFTER_SETTLE_MS = 60_000;
const tracks = new Map<string, Track>();
const current = new AsyncLocalStorage<{ id: string; key?: string }>();
let sink: (line: string) => void = line => console.log(line);
let clock: () => number = () => performance.now();
/** Tests only. */
export function setTimingSinkForTests(next?: (line: string) => void, now?: () => number) { sink = next ?? (line => console.log(line)); clock = now ?? (() => performance.now()); tracks.clear(); }

const safeId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(id);
function prune(now: number) {
  for (const [id, t] of tracks) if (t.settledAt !== undefined && now - t.settledAt > KEEP_AFTER_SETTLE_MS) tracks.delete(id);
  while (tracks.size > MAX_TRACKED) { const oldest = tracks.keys().next().value; if (oldest === undefined) break; tracks.delete(oldest); }
}
/**
 * Marks a stage for a request (first time only). `received` starts the clock; other stages need a received request.
 * BA N-1: `trackKey` (the phone's personalRequestKey: owner, account revision, session and id) keeps two accounts that
 * use the same request id on separate tracks. It is only a map key and is never logged; the line shows the id.
 */
export function timingMark(requestId: unknown, stage: TimingStage, trackKey?: string) {
  try {
    if (!safeId(requestId)) return;
    const key = typeof trackKey === 'string' && trackKey.length > 0 ? 'k:' + trackKey : 'id:' + requestId;
    const now = clock();
    let track = tracks.get(key);
    if (stage === 'received') { if (track) return; prune(now); track = { t0: now, seen: new Set() }; tracks.set(key, track); }
    if (!track || track.seen.has(stage)) return;
    if (stage === 'first_poll' && !track.seen.has('first_token')) return;
    track.seen.add(stage);
    if (stage === 'settled') track.settledAt = now;
    sink(`[timing] stage=${stage} request=${requestId} ms=${Math.round(now - track.t0)}`);
  } catch { /* observation never alters a request */ }
}
/** The request whose generation is running in this async context (set by runChatRequest around generate). */
export function withTimingRequest<T>(requestId: string, work: () => T, trackKey?: string): T { return current.run({ id: requestId, key: trackKey }, work); }
export function timingMarkCurrent(stage: TimingStage) { const at = current.getStore(); if (at !== undefined) timingMark(at.id, stage, at.key); }
/** Observation routes: one call per served request id (Mac), or [id, trackKey] (phone, see timingMark). */
export function timingServed(requests: Iterable<string | readonly [string, string]>) { for (const r of requests) typeof r === 'string' ? timingMark(r, 'first_poll') : timingMark(r[0], 'first_poll', r[1]); }
