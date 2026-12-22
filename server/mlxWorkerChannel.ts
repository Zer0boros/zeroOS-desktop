import { randomUUID } from "node:crypto";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { createPublicPreviewGate, type PreviewSink, type PublicPreview } from '../shared/contracts/publicPreview.js';
import { isCompletionReason } from '../shared/contracts/personalReply.js';

export type Payload = Record<string, unknown> & { op: string };
type Reply = Record<string, unknown>;
export type Clock = { set: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>; clear: (timer: ReturnType<typeof setTimeout>) => void };
const clock: Clock = { set: (fn, ms) => setTimeout(fn, ms), clear: clearTimeout };
const record = (v: unknown): v is Reply => !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const integer = (v: unknown) => finite(v) && Number.isSafeInteger(v);

// Only protocol fields and fields used by the adapter are constrained. Zero is valid.
export function validResult(r: Reply, p: Payload): boolean {
  // completionReason is a closed, chat-only set and must agree with ok/cancelled.
  if (r.completionReason !== undefined && (p.op !== "chat" || !isCompletionReason(r.completionReason))) return false;
  if (r.ok === false) return typeof r.error === "string" && (r.cancelled === undefined || typeof r.cancelled === "boolean")
    && (r.completionReason === undefined || r.completionReason === (r.cancelled === true ? "cancelled" : "failed"));
  if (r.completionReason !== undefined && r.completionReason !== "eos" && r.completionReason !== "length") return false;
  if (r.ok !== true) return false;
  if ((r.modelPath === undefined) !== (r.modelSnapshot === undefined)) return false;
  if (r.modelPath !== undefined && (typeof r.modelPath !== 'string' || !r.modelPath
    || typeof r.modelSnapshot !== 'string' || !/^[0-9a-f]{40}$/.test(r.modelSnapshot))) return false;
  const flags = () => ["reasoningAvailable", "visionAvailable", "imageAvailable"].every(k => typeof r[k] === "boolean");
  if (r.contextWindowTokens !== undefined && !integer(r.contextWindowTokens)) return false;
  for (const k of ["visionLoaded", "imageLoaded"]) if (r[k] !== undefined && typeof r[k] !== "boolean") return false;
  for (const k of ["visionModel", "imageModel"]) if (r[k] !== undefined && typeof r[k] !== "string") return false;
  switch (p.op) {
    case "health": return typeof r.device === "string" && typeof r.loaded === "boolean" && flags();
    case "load": return r.loaded === true && finite(r.loadSeconds) && flags();
    case "count_tokens": return integer(r.promptTokens);
    case "drop_coding_prompt_cache": return r.cleared === true && r.codingPromptCacheId === p.codingPromptCacheId;
    case "load_capability": case "unload_capability":
      return r.capability === p.capability && r.loaded === (p.op === "load_capability") && typeof r.model === "string";
    case "cancel": return typeof r.cancelled === "boolean" && r.targetId === p.targetId;
    case "chat": case "vision": case "image":
      if (p.op === "image" && p.personalRgb === true)
        return r.runtime === "mflux" && r.mode === "image" && typeof r.rgb === "string" &&
          r.rgb.length === 512 * 512 * 4 && r.imagePath === undefined;
      if (typeof r.text !== "string" || typeof r.model !== "string" || r.runtime !== (p.op === "image" ? "mflux" : p.op === "vision" ? "mlx-vlm" : "mlx-lm") || r.mode !== p.mode || typeof r.thinkingHidden !== "boolean") return false;
      for (const k of ["promptTokens", "usagePromptTokens", "generationTokens", "promptTps", "generationTps", "peakMemoryGb", "generationSeconds", "thinkingBudget", "thinkingTokens", "answerTokens"]) if (r[k] !== undefined && !finite(r[k])) return false;
      if (p.op === "image" && (typeof r.imagePath !== "string" || !r.imagePath || !Number.isSafeInteger(r.seed) || !integer(r.width) || !integer(r.height) || !integer(r.steps))) return false;
      return true;
    default: return false;
  }
}

export type OperationFailure = Readonly<{
  operationId: string;
  failureKind: "runtime_error" | "timeout" | "worker_channel" | "worker_exit";
  termination: "not_applicable" | "unconfirmed" | "confirmed";
  durationMs: number;
}>;
type FailureObserver = (failure: OperationFailure) => void;
type Pending = { id: string; dispatched: boolean; cancelled: boolean; startedAt: number; observe?: FailureObserver; payload: Payload; resolve: (r: Reply) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; detachAbort: () => void;
  preview?: PreviewSink; previewGate: ReturnType<typeof createPublicPreviewGate>; progress?: ProgressSink };
/** parallel-gen-1: observed generation token count of a phone reply (stall limit).
 *  live-typing-1: `text` is the reply's NEW visible text since the previous frame (a delta, already passed through the
 *  worker's final visible-text rule); null means the worker withdrew the text already sent (no preview, no partial). */
export type ProgressSink = (generationTokens: number, text?: string | null) => void;
/** One reader and bounded outstanding state per owned child. No arrival-order fallback. */
export class WorkerChannel {
  readonly identity = randomUUID();
  private sequence = 0;
  private pending = new Map<string, Pending>();
  private decoder = new StringDecoder("utf8");
  private buffer = "";
  private retirement?: Promise<boolean>;
  private exitWaiters = new Set<() => void>();
  invalid = false;
  /** parallel-gen-1: true when the worker died on its own (exit, stdio or process failure), not when this side
   *  retired it for a protocol fault or a timeout. Running replies then fail as a runtime restart. */
  crashed = false;
  /** parallel-gen-1 S-2: count of engine-progress frames from this worker. A batched Stop retires the shared worker
   *  only when this stops moving for the stall limit: the worker is stuck, not merely busy.
   *  D-1 (BA delta audit 815f9f2): only frames the batch engine itself produces count (a chat progress frame, sent
   *  after every engine step, and a batched reply's final frame). A cancel ack or a count_tokens reply comes from the
   *  worker's dispatcher thread and proves the process is alive, not that the engine is making progress. */
  frames = 0;
  terminated = false;
  active?: { id: string; mode: string };
  constructor(readonly child: ChildProcessWithoutNullStreams, private failed: (error: Error) => void, private time: Clock = clock,
    private authorize?: (id: string, payload: Payload) => void, private modelFingerprint?: string) {
    child.stdout.on("data", this.output);
    child.stdout.on("error", this.streamError);
    child.stdin.on("error", this.streamError);
    child.stderr.on("error", this.streamError);
    child.on("error", this.processError);
    child.on("exit", this.exit);
    child.on("close", this.exit);
  }
  get pendingCount() { return this.pending.size; }
  private streamError = () => { if (!this.invalid) this.crashed = true; void this.retire(new Error("MLX worker stream failed"), 0, "worker_channel"); };
  private processError = () => { if (!this.invalid) this.crashed = true; void this.retire(new Error("MLX worker process failed"), 0, "worker_channel"); };
  private exit = () => {
    this.terminated = true;
    if (!this.invalid) { this.crashed = true; void this.retire(new Error("MLX worker exited before shutdown"), 0, "worker_exit"); }
    this.detach();
    for (const finish of this.exitWaiters) finish();
    this.exitWaiters.clear();
  };
  private detach() {
    this.child.stdout.off("data", this.output);
    this.child.off("exit", this.exit);
    this.child.off("close", this.exit);
    // Keep constant error sinks on the detached child/streams: a late error must
    // not become an uncaught EventEmitter error. They cannot change new workers.
    this.buffer = "";
  }
  private output = (chunk: Buffer | string) => {
    if (this.invalid) return;
    const data = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    if (Buffer.byteLength(this.buffer) + Buffer.byteLength(data) > 8 * 1024 * 1024) { void this.retire(new Error("MLX reply exceeded protocol limit"), 0, "worker_channel"); return; }
    this.buffer += data;
    let end: number;
    while (!this.invalid && (end = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
      try {
        const r: unknown = JSON.parse(line);
        if (!record(r) || r.protocol !== 1 || typeof r.id !== "string") throw new Error();
        const entry = this.pending.get(r.id);
        if (r.kind === 'public_preview') {
          // Ephemeral frames never settle work or change native failure evidence.
          // Stale child/request frames cannot target the current operation.
          if (!entry || r.op !== entry.payload.op || entry.cancelled || entry.payload.op !== 'chat'
            || entry.payload.publicPreview !== true || !entry.preview) continue;
          const preview = entry.previewGate.accept(r as unknown as PublicPreview);
          if (preview) { try { entry.preview(preview); } catch { entry.previewGate.seal(); } }
          continue;
        }
        if (r.kind === 'progress') {
          if (r.op === 'chat' && integer(r.generationTokens)) this.frames++; // D-1: an engine step, whoever it was for
          // parallel-gen-1: ephemeral like public_preview; only an opted-in, uncancelled chat of this child observes it.
          if (!entry || r.op !== 'chat' || entry.payload.op !== 'chat' || entry.payload.progressFrames !== true || entry.cancelled
            || !entry.progress || !integer(r.generationTokens)
            || (r.text !== undefined && typeof r.text !== 'string') || (r.textWithdrawn !== undefined && r.textWithdrawn !== true)) continue;
          try { entry.progress(r.generationTokens as number, r.textWithdrawn === true ? null : r.text as string | undefined); } catch { /* observation cannot alter execution */ }
          continue;
        }
        if (!entry || r.op !== entry.payload.op || !validResult(r, entry.payload)) throw new Error();
        if (this.modelFingerprint && r.ok === true && ['count_tokens','chat'].includes(entry.payload.op)
          && r.modelReceipt !== this.modelFingerprint) throw new Error();
        entry.dispatched = true; // A valid correlated reply independently proves dispatch.
        if (entry.payload.batch === true) this.frames++; // D-1: a batched reply settled by the engine
        this.pending.delete(r.id); this.time.clear(entry.timer);
        entry.detachAbort();
        if (this.active?.id === r.id) this.active = undefined;
        if (r.ok === false) {
          const error = Object.assign(new Error(String(r.error)), { cancelled: r.cancelled === true });
          if (r.cancelled !== true) this.observeFailure(entry, "runtime_error");
          entry.reject(error);
        } else {
          const { protocol: _protocol, id: _id, op: _op, modelReceipt: _receipt, ...result } = r;
          entry.resolve(result);
        }
      } catch { void this.retire(new Error("Invalid MLX response envelope"), 0, "worker_channel"); }
    }
  };
  prepare(payload: Payload, inspectWire?: (wire: string) => void) {
    if (this.invalid) throw new Error("MLX worker is retired");
    const id = `${this.identity}:${++this.sequence}`;
    const wire = `${JSON.stringify({ ...payload, protocol: 1, id })}\n`;
    inspectWire?.(wire);
    let dispatched = false;
    return {dispatch: (timeout: number, signal?: AbortSignal, observe?: FailureObserver, preview?: PreviewSink, progress?: ProgressSink): Promise<Reply> => {
      if (dispatched) return Promise.reject(new Error('MLX worker request was already dispatched.'));
      dispatched = true;
      if (signal?.aborted) return Promise.reject(Object.assign(new Error('MLX request cancelled before dispatch',{cause:signal.reason}),{notStarted:true}));
      if (this.invalid) return Promise.reject(new Error("MLX worker is retired"));
      try { this.authorize?.(id,payload); }
      catch (error) { return Promise.reject(error); }
      return new Promise((resolve, reject) => {
        const timer = this.time.set(() => {
          // The bounded cache sideband cannot make an unrelated inference
          // fail. Keep its one correlation for a late reply or worker exit.
          if (payload.op === 'drop_coding_prompt_cache') {
            reject(new Error('Coding prompt cache acknowledgement timed out.'));
            return;
          }
          void this.retire(new Error("MLX worker timed out"), 0, "timeout");
        }, timeout);
        const cancel = () => {
          if (!this.pending.has(id) || this.invalid) return;
          this.pending.get(id)!.cancelled = true;
          // D-2 (BA delta audit 815f9f2): a batched reply shares the worker with other accounts' replies, so a slow
          // cancel ack must not retire it on its own 30 s timer. The runtime's stuck check (no engine frame for the
          // stall limit) decides, and the reply's own dispatch backstop still bounds the ack. Exclusive work keeps 30 s.
          void this.request({ op: 'cancel', targetId: id }, payload.batch === true ? timeout : 30_000).catch(() => undefined);
        };
        signal?.addEventListener('abort', cancel, { once: true });
        const entry: Pending = { id, dispatched: false, cancelled: false, startedAt: performance.now(), observe, payload, resolve, reject, timer,
          preview, previewGate: createPublicPreviewGate(), progress, detachAbort: () => signal?.removeEventListener('abort', cancel) };
        this.pending.set(id, entry);
        // parallel-gen-1: a batched phone reply is not "the" active generation (the Mac's Stop never targets it).
        if (["chat", "vision", "image"].includes(payload.op) && payload.batch !== true) this.active = { id, mode: String(payload.mode) };
        try {
          const input = this.child.stdin;
          // Native Writable can reject an ended/destroyed input asynchronously,
          // without handing any bytes to its transport. Snapshot before write:
          // false alone can also mean accepted backpressure on a usable stream.
          const accepting = input.writable && !input.destroyed && !input.writableEnded && input.errored == null;
          input.write(wire, error => { if (error) void this.retire(new Error("MLX worker stdin write failed"), 0, "worker_channel"); });
          if (accepting && !this.invalid) entry.dispatched = true;
        } catch { void this.retire(new Error("MLX worker stdin write failed"), 0, "worker_channel"); }
      });
    }};
  }
  request(payload: Payload, timeout: number, signal?: AbortSignal, observe?: FailureObserver, preview?: PreviewSink, progress?: ProgressSink): Promise<Reply> {
    if (signal?.aborted) return Promise.reject(Object.assign(new Error('MLX request cancelled before dispatch',{cause:signal.reason}),{notStarted:true}));
    try { return this.prepare(payload).dispatch(timeout, signal, observe, preview, progress); }
    catch (error) { return Promise.reject(error); }
  }
  cancel() {
    const target = this.active;
    if (!target || this.invalid) return undefined;
    const entry = this.pending.get(target.id);
    if (entry) entry.cancelled = true;
    // Repeated clicks cannot accumulate cancellation acknowledgements.
    if (![...this.pending.values()].some(p => p.payload.op === "cancel")) {
      void this.request({ op: "cancel", targetId: target.id }, 30_000).catch(() => undefined);
    }
    return target.mode;
  }
  /** Positive process exit only; a failed retirement attempt never resolves custody. */
  whenTerminated():Promise<void>{if(this.terminated)return Promise.resolve();return new Promise(resolve=>{this.exitWaiters.add(resolve);});}
  private waitExit(ms: number): Promise<void> {
    if (this.terminated) return Promise.resolve();
    return new Promise(resolve => {
      const finish = () => { this.time.clear(timer); this.exitWaiters.delete(finish); resolve(); };
      const timer = this.time.set(finish, ms); this.exitWaiters.add(finish);
    });
  }
  private observeFailure(entry: Pending, failureKind: OperationFailure["failureKind"]) {
    const observe = entry.observe;
    entry.observe = undefined;
    if (!observe || !entry.dispatched || entry.cancelled) return;
    // Notify before rejection/invalidation, so a completion-time flush owns the enqueue.
    try { observe(Object.freeze({ operationId: entry.id, failureKind,
      termination: failureKind === "runtime_error" ? "not_applicable" : this.terminated ? "confirmed" : "unconfirmed",
      durationMs: Math.min(86_400_000, Math.max(0, performance.now() - entry.startedAt)),
    })); } catch { /* Evidence must not change the native outcome. */ }
  }
  retire(error: Error, graceMs = 0, cause?: Exclude<OperationFailure["failureKind"], "runtime_error">): Promise<boolean> {
    // Preserve the earlier attempt's result for its existing callers, while a
    // new call can observe a later exit/close confirmation without retrying kill.
    if (this.retirement) return this.terminated ? Promise.resolve(true) : this.retirement;
    this.invalid = true; this.active = undefined; this.buffer = "";
    for (const p of this.pending.values()) {
      if (cause) this.observeFailure(p, cause);
      this.time.clear(p.timer); p.detachAbort();
      // Positive exit proves generation/count retirement, never image/file effects.
      p.reject(this.terminated&&['chat','count_tokens'].includes(p.payload.op)?Object.assign(new Error(error.message,{cause:error}),{workerRetired:true}):error);
    }
    this.pending.clear(); this.failed(error);
    this.retirement = (async () => {
      if (graceMs) await this.waitExit(graceMs);
      if (!this.terminated) { try { this.child.kill("SIGTERM"); } catch { /* confirmation still required */ } await this.waitExit(2_000); }
      if (!this.terminated) { try { this.child.kill("SIGKILL"); } catch { /* keep admission closed */ } await this.waitExit(1_000); }
      if (this.terminated) this.detach();
      return this.terminated;
    })();
    return this.retirement;
  }
}
