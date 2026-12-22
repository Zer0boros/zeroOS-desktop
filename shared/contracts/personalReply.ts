/** Preview own-text execution budgets. Auth/non-reply limits are independent. */
// better-chats-1 (the Owner's GO t696u, 16 Nov 2026): reply cap 256 -> 2700 tokens (about 2,000 words); generation
// 120 -> 240 s; listener/runtime overall 145 -> 270 s; web Personal client 150 -> 300 s (the iPhone app's own 150 s,
// ZeroOSAPI.swift:9, is the app's change); proxy write 155 -> 305 s. Ordering: server/personalReplyLimitsOrdering.test.ts. parallel-gen-1 replaces the 270/300/305 s values and the 240 s limit for chat replies (below).
// parallel-gen-1 (the Owner, 16 Nov 2026; contract 'capacity-full', ceilingMs 600 s everywhere): a phone reply ends when no
// new token arrives for stallMs (failed PERSONAL_STALLED) or at ceilingMs after it is admitted (failed PERSONAL_TIMED_OUT).
// Waiting before admission (behind exclusive work or a model load) does not count. One ceiling value; every outer layer
// is derived from it so each settles before the one outside it gives up (server/personalReplyLimitsOrdering.test.ts):
//   ceiling + batch cancel grace + worker retirement < httpMs (640 s) < clientMs (650 s) < proxySeconds (655 s).
// generationMs (240 s) now bounds only the Personal image generation; cancelGraceMs (1 s) is the exclusive-path Stop
// grace. Batched Stop (S-2, audit a724eb6): the worker removes a stopped reply between engine steps (one step is at
// most one 2,048-token prompt chunk plus one decode step); the shared worker is retired only when it is stuck, i.e.
// no frame from it for stallMs, re-checked every batchCancelGraceMs (10 s). batchBackstopMs is the batched dispatch's
// last-resort limit, after the ceiling and a full stuck check. The HTTP deadline (httpMs) DETACHES a reply (S-3), so a
// path that ends after it still settles and stays readable by GET /chat/requests. The iPhone app's own wait
// (ZeroOSAPI.swift) is the app's change.
const PERSONAL_CEILING_MS=600000;
export const PERSONAL_REPLY_LIMITS=Object.freeze({maxTokens:2700,maxInputChars:200000,maxOutputChars:100000,countMs:20000,generationMs:240000,cancelGraceMs:1000,
  batchCancelGraceMs:10000,stallMs:60000,ceilingMs:PERSONAL_CEILING_MS,batchBackstopMs:PERSONAL_CEILING_MS+60000+2*10000,httpMs:PERSONAL_CEILING_MS+40000,clientMs:PERSONAL_CEILING_MS+50000,proxySeconds:(PERSONAL_CEILING_MS+55000)/1000,shortMs:12000});
/** parallel-gen-1: why a phone reply failed after admission (snapshot result.code). */
export const PERSONAL_FAILURE_COPY=Object.freeze({
  PERSONAL_STALLED:'The reply stopped making progress. Your message is saved. Send it again.',
  PERSONAL_TIMED_OUT:'The reply took too long and was stopped. Your message is saved. Send it again.',
  PERSONAL_RUNTIME_RESTARTED:'The local model restarted during the reply. Your message is saved. Send it again.',
} as const);
export type PersonalFailureCode=keyof typeof PERSONAL_FAILURE_COPY;
export class PersonalReplyFailure extends Error{
  constructor(readonly code:PersonalFailureCode){super(PERSONAL_FAILURE_COPY[code]);}
}
/** The failure code anywhere in a (wrapped) error's cause chain. */
export function personalFailureCode(error:unknown):PersonalFailureCode|undefined{
  let current=error;
  for(let depth=0;current&&typeof current==='object'&&depth<8;depth++){if(current instanceof PersonalReplyFailure)return current.code;current=(current as {cause?:unknown}).cause;}
  return undefined;
}
/** live-typing-1 (owner decision, 16 Nov 2026): a phone reply that ends early keeps the text it had typed.
 *  The saved assistant message and the terminal result carry `endedEarly` (absent: the reply completed normally).
 *  'restarted' (the worker died mid-reply): the owner requires the partial text to be kept when the engine
 *  restarts mid-reply, as for Stop (16 Nov 2026). It keeps the last text Node received before the worker died.
 *  No product copy here: the app and the web page map each value to their own approved line. */
export const ENDED_EARLY=Object.freeze(['stopped','timed-out','stalled','restarted'] as const);
export type EndedEarly=typeof ENDED_EARLY[number];
export function isEndedEarly(value:unknown):value is EndedEarly{return typeof value==='string'&&(ENDED_EARLY as readonly string[]).includes(value);}
/** live-typing-1 R-1 (owner requirement, 16 Nov 2026: rollback must stay safe): the ended-early marker is kept in
 *  the saved reply's own id (`reply_<64 hex>_<endedEarly>`), never as a stored field, because builds 69182/69181 refuse
 *  any message key besides id/role/content/createdAt/completionReason (d994e46 conversations.ts:1487/:1496) and accept
 *  any message id (:507). The server adds `endedEarly` back when it reads the message. */
const ENDED_EARLY_REPLY_ID=/^reply_[0-9a-f]{64}_(stopped|timed-out|stalled|restarted)$/;
export function endedEarlyReplyId(replyId:string,endedEarly:EndedEarly){if(!/^reply_[0-9a-f]{64}$/.test(replyId)||!isEndedEarly(endedEarly))throw Error('Invalid ended-early reply.');return replyId+'_'+endedEarly;}
export function endedEarlyOfReplyId(id:unknown):EndedEarly|undefined{const m=typeof id==='string'?ENDED_EARLY_REPLY_ID.exec(id):null;return m&&isEndedEarly(m[1])?m[1]:undefined;}
/** Which failures keep their typed text, and how the saved message says so. */
export const ENDED_EARLY_BY_FAILURE:Readonly<Partial<Record<PersonalFailureCode,EndedEarly>>>=Object.freeze({PERSONAL_TIMED_OUT:'timed-out',PERSONAL_STALLED:'stalled',PERSONAL_RUNTIME_RESTARTED:'restarted'});
/** parallel-gen-1: 409 PERSONAL_BUSY reasons. 'same-account' carries activeRequestId; 'capacity-full' means every reply slot is in use. */
export const PERSONAL_BUSY_REASONS=Object.freeze(['same-account','capacity-full'] as const);
export type PersonalBusyReason=typeof PERSONAL_BUSY_REASONS[number];
/** Preparation phase callback: true = model starting, 'waiting' = waiting for exclusive work before admission, false = done. */
export type ReplyWaitReason = 'memory' | 'model-busy';
export type PersonalPhase=(state:boolean|'waiting', reason?: ReplyWaitReason)=>void;
export const PERSONAL_MODEL_SELECTION_COPY = {
  PERSONAL_MODEL_MISSING: 'Chat needs a model. Contact your Admin.',
  PERSONAL_MODEL_UNAVAILABLE: "Chat isn't working. Contact your Admin.",
} as const;
export type PersonalModelSelectionCode = keyof typeof PERSONAL_MODEL_SELECTION_COPY;
export function isPersonalModelSelectionCode(value: unknown): value is PersonalModelSelectionCode {
  return typeof value === 'string' && Object.hasOwn(PERSONAL_MODEL_SELECTION_COPY, value);
}
export const PERSONAL_MODEL_NOT_READY="The AI model isn't working. Contact your Admin.";
/** better-chats-1 (3): the newest message alone (after dropping Recall and Knowledge text) exceeds the 16k-token phone prompt window. */
export const PERSONAL_MESSAGE_TOO_LONG='This message is too long to answer. Shorten it and send again. Your message is saved.';
/** Internal owner classification. The private listener emits only fixed public copy. */
export class PersonalRuntimeUnavailableError extends Error {
  constructor() { super(PERSONAL_MODEL_NOT_READY); }
}
export const PERSONAL_HISTORY_WRITE_FULL='There is not enough room in your chat history to save this change. If a reply is in progress, wait for it to finish and try again.';
export const PERSONAL_HISTORY_REPLY_FULL='Your message is saved, but there is not enough room in your history for a reply. No reply was started.';
/** Closed generation completion reasons carried from the MLX worker to the Personal chat API (not storage). */
export const COMPLETION_REASONS=Object.freeze(['eos','length','cancelled','failed'] as const);
export type CompletionReason=typeof COMPLETION_REASONS[number];
export type FinishedCompletionReason=Extract<CompletionReason,'eos'|'length'>;
export function isCompletionReason(value:unknown):value is CompletionReason{return typeof value==='string'&&(COMPLETION_REASONS as readonly string[]).includes(value);}
/** A successful reply ended by EOS or by the token cap; anything else is not a confirmed completion. */
export function isFinishedCompletionReason(value:unknown):value is FinishedCompletionReason{return value==='eos'||value==='length';}

/** The Mac side's think rule for a personal reply (was inline in modelProvider.ts personalText): drop closed
 *  `<think>…</think>` blocks (shortest match, any case); an opening tag left over means no safe answer (undefined);
 *  otherwise keep only what follows the LAST `</think>`; trim. live-typing-1 R-2/SF-2: the same function also checks a
 *  kept partial reply before it is saved (chatRequests.ts keepTyped); the worker's preview mirrors it
 *  (mlxWorkerProtocol.py final_visible_text). */
export function personalVisibleText(raw:string):string|undefined{
  let text=raw.replace(/<think>.*?<\/think>/gis,'');
  if(/<think>/i.test(text))return undefined;
  if(/<\/think>/i.test(text))text=text.split(/<\/think>/i).at(-1)!;
  return text.trim();
}
