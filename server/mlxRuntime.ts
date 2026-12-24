import { previewImageMemoryBytes } from './imageSizes.js';
import { modelLoadAdmission, modelLoadReserveGb } from '../shared/contracts/runtimePreferences.js';
import imageSizes from '../shared/flux2-klein-image-sizes.json' with { type: 'json' };
import {PERSONAL_REPLY_LIMITS,PersonalRuntimeUnavailableError,PersonalReplyFailure,isFinishedCompletionReason,type PersonalFailureCode,type PersonalPhase} from '../shared/contracts/personalReply.js';
import {effectiveReplyMode,replyQueueEnabled,personalReplyConcurrency} from './parallelReplies.js';
import { qualificationDataRoot } from './qualification.js';
import { parseBenchPromptCache, parseCallerSeed, parseCallerSelection, parseCodingPromptCacheId, type BenchPromptCache, type CallerSelection, type CodingPromptCacheLease } from './callerContracts.js';
import { createHash, randomUUID } from "node:crypto";
import { lifecycleAudit, type ImageInferenceFailureEvent } from "./lifecycleAudit.js";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, statSync, accessSync, constants as fsConstants } from "node:fs";
import { WorkerChannel, type Clock, type Payload, type OperationFailure, type ProgressSink } from "./mlxWorkerChannel.js";
import { RuntimePreflightError, PREFLIGHT_MESSAGES, releaseInterpreterToken, type InterpreterLogToken, type RuntimePreflightClass } from "./runtimePreflight.js";
import { MLX_OFFLINE_ENV, mlxNetworkIsolatedCommand } from "./mlxNetworkIsolation.js";
import {supportsInstalledMedia} from './runtimePrerequisites.js';
import {bindMediaResult} from './mediaPublication.js';
import {getSelectedMediaModels,resolveMediaSelection} from './mediaModelBindings.js';
import { fileURLToPath } from "node:url";
import path from "node:path";
import {Writable} from "node:stream";

import { canAcceptAIRequests } from "./supervisor.js";
import { sample, type RamPoliceStatus } from "./ramPolice.js";

import type { VisionImage } from "./vision.js";
import {HealthAdmissionRefusal} from './healthAdmission.js';
import type {PreviewSink} from '../shared/contracts/publicPreview.js';
import {timingMarkCurrent} from './requestTiming.js';
import {getRuntimePreferences, onRuntimePreferencesChanged} from './runtimePreferences.js';

export type AIRuntimeMode = "chat" | "reasoning" | "coding" | "vision" | "image";

export type CallerProviderHooks = {responseSchema?: Record<string,unknown>;
  benchPromptCache?: BenchPromptCache;
  codingPromptCacheId?: string;
  /** B1: optional per-request sampling seed (integer, 0 <= seed < 2^32); absent means today's unseeded request. */
  seed?: number;inspectWire:(wire:string)=>void;beforeDispatch:()=>Promise<void>;contextAdmission:{beforeDispatch:()=>Promise<void>;settled:()=>void};
  /** int-1120 (B), display only: the validated generated-token count of this Build turn, from the worker's numeric
   *  [mlx-progress] frames (gen=1, then every 256). Never text; never a gate. */
  onOutputTokens?:(tokens:number)=>void};
export type ChatBatchAdmission = {check: () => void; phase: PersonalPhase; recheckSources?: () => Promise<void>};

export type AIRuntimeMessage = {
  role: string;
  content: string;
};

export type AIRuntimeStatus = {
  state: "stopped" | "starting" | "ready" | "error";
  runtime: "mlx-lm";
  model: string;
  modelPath?: string;
  modelSnapshot?: string;
  device?: string;
  loaded: boolean;
  reasoningAvailable: boolean;
  visionAvailable: boolean;
  visionLoaded?: boolean;
  visionModel?: string;
  imageAvailable: boolean;
  imageLoaded?: boolean;
  previousImageLoaded?: boolean;
  imageModel?: string;
  imageProfile?: string;
  contextWindowTokens?: number;
  activeMode?: AIRuntimeMode;
  error?: string;
  diagnostic?: string;
  /** The last completed direct-MLX run (reply or image) — oMLX never reaches this status. `lastReplyAt` is when it
   *  finished (epoch ms, in memory only). Its speed (tok/s) and MLX worker peak (GiB, never whole-Mac memory) are
   *  present only when that run measured them; parallel replies report neither. */
  lastReplyAt?: number;
  lastInferencePeakGb?: number;
  lastGenerationTps?: number;
};

export type AIRuntimeReply = {
  ok: true;
  text: string;
  callerResponseFormat?: "json-object";
  model: string;
  modelPath?: string;
  modelSnapshot?: string;
  runtime: "mlx-lm" | "mlx-vlm" | "mflux";
  mode: AIRuntimeMode;
  thinkingHidden: boolean;
  imagePath?: string;
  seed?: number;
  /** B1: echoed by the worker on seeded caller replies only. */
  temperature?: number;
  width?: number;
  height?: number;
  steps?: number;
  generationSeconds?: number;
  promptTokens?: number;
  usagePromptTokens?: number;
  generationTokens?: number;
  promptTps?: number;
  generationTps?: number;
  peakMemoryGb?: number;
  finishReason?: string;
  /** Validated worker completion reason; required on Personal replies. */
  completionReason?: "eos" | "length";
  thinkingBudget?: number;
  thinkingTokens?: number;
  answerTokens?: number;
  thinkingTruncated?: boolean;
  thinkingFinishReason?: string;
  contextWindowTokens?: number;
  benchPromptMetrics?: unknown;
  codingPromptMetrics?: unknown;
};

/** Records one completed run. The worker reports speed and peak only when it measured them for that run; a run
 *  without one clears the older figure, so "last" never carries a previous reply's number. */
export function withReplyMetrics(next: AIRuntimeStatus, reply: Pick<AIRuntimeReply, 'peakMemoryGb' | 'generationTps'>,
  finishedAt = Date.now()): AIRuntimeStatus {
  const { lastInferencePeakGb: _peak, lastGenerationTps: _speed, lastReplyAt: _at, ...rest } = next;
  const measured = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
  return {
    ...rest, lastReplyAt: finishedAt,
    ...(measured(reply.generationTps) ? { lastGenerationTps: reply.generationTps } : {}),
    ...(measured(reply.peakMemoryGb) ? { lastInferencePeakGb: reply.peakMemoryGb } : {}),
  };
}

/** PRODUCT-03/04 reconciliation: one shared error type and code list, owned by
 * runtimePreflight.ts. The aliases keep PRODUCT-03's names; messages carry no paths. */
export type MlxRuntimePreflightClass = Extract<RuntimePreflightClass, "MLX_RUNTIME_ROOT_UNCONFIGURED" | "MLX_INTERPRETER_MISSING" | "MLX_INTERPRETER_INCOMPATIBLE" | "MLX_WORKER_MISSING" | "MLX_RELEASE_RUNTIME_MISSING">;
export const MLX_RUNTIME_PREFLIGHT_MESSAGES: Readonly<Record<RuntimePreflightClass, string>> = PREFLIGHT_MESSAGES;
export const MlxRuntimePreflightError = RuntimePreflightError;
export type MlxRuntimePreflightError = RuntimePreflightError;
export type RuntimeFileState = "ok" | "missing" | "not-regular" | "not-permitted";
/** Regular file plus the access the spawn needs (X_OK for the interpreter, R_OK for the worker). */
export function inspectRuntimeFile(file: string, mode: "execute" | "read"): RuntimeFileState {
  let stats; try { stats = statSync(file); } catch { return "missing"; }
  if (!stats.isFile()) return "not-regular";
  try { accessSync(file, mode === "execute" ? fsConstants.X_OK : fsConstants.R_OK); } catch { return "not-permitted"; }
  return "ok";
}
const releaseMlxPython = process.env.ZEROOS_RELEASE_MLX_PYTHON;

const releaseFolder = () => fileURLToPath(new URL("../", import.meta.url));
const releaseRuntimeHome = (release: string) => path.join(path.dirname(path.dirname(release)), "runtimes", "mlx");
/** S6 [R-b]: the one "mapped release" decision, shared by the main runtime and Recall (never copied). The release is the
 *  folder the api code runs from (the parent of server/); it is mapped when it carries ai-runtime.json. Returns that
 *  release folder, or undefined (development and qualification checkouts). */
export function mappedReleaseFolder(): string | undefined {
  const release = releaseFolder();
  return existsSync(path.join(release, "ai-runtime.json")) ? release : undefined;
}

function pythonPath() {
  const selected = qualificationDataRoot();
  const release = releaseFolder();
  if (releaseMlxPython !== undefined) {
    const releases = path.dirname(release);
    if (!selected || path.basename(releases) !== "releases" || mappedReleaseFolder() === undefined
        || !path.isAbsolute(releaseMlxPython) || path.normalize(releaseMlxPython) !== releaseMlxPython
        || !releaseInterpreterToken(releaseRuntimeHome(release), releaseMlxPython)) {
      throw new MlxRuntimePreflightError("MLX_INTERPRETER_INCOMPATIBLE");
    }
    return releaseMlxPython;
  }
  // X20 (F3): a mapped release gets its interpreter only from the launcher's verified placement; without it,
  // refuse rather than fall back to the older data-root or HOME interpreter.
  if (mappedReleaseFolder() !== undefined) throw new MlxRuntimePreflightError("MLX_RELEASE_RUNTIME_MISSING");
  if (selected) return path.join(selected, "runtime/mlx/bin/python");
  // Legacy default (PRODUCT-04 reports it as MLX_RUNTIME_ROOT_LEGACY_DEFAULT) only from an
  // absolute HOME; never the current folder or a relative HOME.
  const home = process.env.HOME;
  if (!home || !path.isAbsolute(home)) throw new MlxRuntimePreflightError("MLX_RUNTIME_ROOT_UNCONFIGURED");
  return path.join(home, "ZeroOS", "runtime/mlx/bin/python");
}
/** S6 [R-b]: the interpreter resolver itself, exported so Recall spawns exactly what the main runtime would, with the
 *  same refusals (MLX_INTERPRETER_INCOMPATIBLE, MLX_RELEASE_RUNTIME_MISSING) and no fallback in a mapped release. */
export function resolveMlxInterpreter(): string {
  return pythonPath();
}
/** X29 (F7): the log token for the interpreter pythonPath() resolves now (same refusals); never a path. */
export function mainRuntimeInterpreter(): InterpreterLogToken {
  const python = pythonPath();
  if (releaseMlxPython === undefined) return qualificationDataRoot() ? "data-root" : "legacy-default";
  const token = releaseInterpreterToken(releaseRuntimeHome(releaseFolder()), python);
  if (!token) throw new MlxRuntimePreflightError("MLX_INTERPRETER_INCOMPATIBLE");
  return token;
}
function workerPath() {
  return fileURLToPath(new URL("./mlxRuntimeWorker.py", import.meta.url));
}
/** Placement metadata only. Repository model IDs still resolve offline in
 * Python; local candidates and caches must survive removal of a data root. */
export function mainRuntimeDependencies(approved?: ApprovedRuntimeModel) {
  const home = process.env.HOME ?? '';
  const expand = (value: string) => path.resolve(value === '~' ? home : value.startsWith('~/') ? path.join(home, value.slice(2)) : value);
  const hfHome = process.env.HF_HOME || path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'huggingface');
  return [pythonPath(), workerPath(), ...(approved ? [approved.modelPath] : []),
    expand(process.env.HF_HUB_CACHE || process.env.HUGGINGFACE_HUB_CACHE || path.join(hfHome, 'hub')),
    ...(process.env.TRANSFORMERS_CACHE ? [expand(process.env.TRANSFORMERS_CACHE)] : []),
  ];
}

export type ImageOperationContext = Readonly<{ correlationId: string }>;

/** server-fix-1120 (b): the channel's own failure messages (mlxWorkerChannel.ts) for a Mac Chat reply that the worker
 *  time-out or a worker crash ended. Matched exactly, anywhere in the cause chain. */
export const MAC_CHAT_ENDED_EARLY_FAILURES: Readonly<Record<string, PersonalFailureCode>> = Object.freeze({
  "MLX worker timed out": "PERSONAL_TIMED_OUT",
  "MLX worker stream failed": "PERSONAL_RUNTIME_RESTARTED",
  "MLX worker process failed": "PERSONAL_RUNTIME_RESTARTED",
  "MLX worker exited before shutdown": "PERSONAL_RUNTIME_RESTARTED",
});
/** server-fix-1120 (b): a previewed Mac Chat reply that timed out or lost its worker carries the phone's failure code in
 *  its cause chain (personalFailureCode), so chatRequests can keep its typed text with the matching endedEarly kind. The
 *  message and the flags (cancelled, workerRetired, notStarted) are unchanged; anything else is rethrown as is. */
export function macChatEndedEarly(error: unknown): unknown {
  if (!(error instanceof Error) || (error as { cancelled?: unknown }).cancelled === true) return error;
  let current: unknown = error, code: PersonalFailureCode | undefined;
  for (let depth = 0; current instanceof Error && depth < 4 && !code; depth++) {
    code = Object.hasOwn(MAC_CHAT_ENDED_EARLY_FAILURES, current.message) ? MAC_CHAT_ENDED_EARLY_FAILURES[current.message] : undefined;
    current = current.cause;
  }
  return code ? Object.assign(new Error(error.message, { cause: new PersonalReplyFailure(code) }), error) : error;
}

export type AIRuntimeCapability = "reasoning" | "coding" | "vision" | "image";
/** server-fix-1120 (the Owner via Coordinator, 20 Nov 17:40 CET): the Mac worker limit fits the reply cap. Before, Mac
 *  chat had a fixed 180 s while b69187 lets it write 2700 tokens (~143-180 s of decode at 15-19 tok/s, plus prefill), so a
 *  long reply hit the limit and the worker was retired. Now: a base for prefill plus maxTokens at a conservative 10 tok/s
 *  floor, never below the old 180 s and never above the ceiling (Chat only). Exclusive Mac work only: phone replies keep
 *  their own ceiling and stall limit (PERSONAL_REPLY_LIMITS), and a phone reply waiting behind this Mac reply still
 *  ends at the D-3A wait (httpMs 640 s > this ceiling). */
export const MAC_CHAT_TIMEOUT=Object.freeze({baseMs:60_000,floorTokensPerSecond:10,ceilingMs:300_000,
  minimumMs:Object.freeze({chat:180_000,coding:240_000,reasoning:300_000})});
export function chatRuntimeTimeoutMs(mode:AIRuntimeMode,maxTokens:number):number{
  // Reasoning and Coding (incl. the ZER0 structured caller, which has its own progress bounds) keep their fixed limits.
  if(mode==='reasoning')return MAC_CHAT_TIMEOUT.minimumMs.reasoning;
  if(mode==='coding')return MAC_CHAT_TIMEOUT.minimumMs.coding;
  const minimum=MAC_CHAT_TIMEOUT.minimumMs.chat;
  const tokens=Number.isFinite(maxTokens)&&maxTokens>0?maxTokens:0;
  const scaled=MAC_CHAT_TIMEOUT.baseMs+Math.ceil(tokens*1000/MAC_CHAT_TIMEOUT.floorTokensPerSecond);
  return Math.max(minimum,Math.min(MAC_CHAT_TIMEOUT.ceilingMs,scaled));
}

type CapacityTrigger = RamPoliceStatus["policy"]["trigger"];
export const IMAGE_MODEL_MEMORY_MESSAGE = 'Imagine couldn’t confirm enough free memory to load this model. If Models shows a previous image model, choose Unload. You can also close unused apps or choose a smaller model, then try again.';
export class OptionalModelCapacityError extends Error {
  constructor(message: string, readonly trigger?: CapacityTrigger | "image-size" | "image-model") {
    super(message);
  }
}

const IMAGE_IDLE_UNLOAD_MS = 5 * 60_000;

export type ApprovedRuntimeModel = Readonly<{
  model: string;
  modelPath: string;
  modelSnapshot: string;
  modelFingerprint: string;
  locatorKind: 'hf-snapshot' | 'approved-directory';
}>;

/** Code-only dependency seam for isolated tests; no executable override in configuration/API. */
export function createAIRuntime(deps: { spawn?: typeof spawn; exists?: typeof existsSync; inspectFile?: typeof inspectRuntimeFile; clock?: Clock;
  approvedModel?: ApprovedRuntimeModel;
  /** Only the injected fake child in isolated tests may exercise the legacy optional adapters. */
  fixtureOptionalModels?: {vision: string; image: string};
  recordImageFailure?: (event: ImageInferenceFailureEvent) => Promise<void>;
  canAcceptOptionalWork?: () => boolean;
  sampleImageMemory?: typeof sample;
  sampleOptionalPolicy?: () => Promise<{ heavyWorkAllowed: boolean; reason: string; trigger?: CapacityTrigger }>;
  readImageIdleUnloadEnabled?: () => Promise<boolean>;
  imageIdleNow?: () => number;
  /** parallel-gen-1: effective phone-reply concurrency (1 = today's exclusive path; above 1 = the shared batch lane). */
  personalConcurrency?: () => number;
} = {}) {
const optionalFixtures = deps.spawn ? deps.fixtureOptionalModels : undefined;
const visionModel = optionalFixtures?.vision ?? '';
const imageModel = optionalFixtures?.image ?? '';
const liveMedia = !deps.spawn;
type SelectedMedia = Awaited<ReturnType<typeof resolveMediaSelection>>;
const resident: Partial<Record<'vision'|'image',SelectedMedia>> = {};
const grants: Partial<Record<'vision'|'image',SelectedMedia>> = {};
const assigned = deps.approvedModel && Object.freeze({...deps.approvedModel});
const modelName = assigned?.model ?? "unselected";
let child: ChildProcessWithoutNullStreams | null = null;
let channel: WorkerChannel | null = null;
let epoch = 0;
let codingSnapshot: { epoch: number; path: string; revision: string; fingerprint: string } | undefined;
// Observation only. Never touches WorkerChannel pending state, timers or settlement.
let codingProgress:{id:string;maxTokens:number;gen:number;prompt?:number;elapsed:number;signal?:AbortSignal;onTokens?:(tokens:number)=>void}|undefined;
const buildSchema=(value:unknown)=>{
  const branches=(value as {anyOf?:unknown[]}|undefined)?.anyOf;
  return Array.isArray(branches)&&branches.length>0&&branches.every(b=>
    !!b&&typeof b==='object'&&(b as {properties?:{kind?:{const?:unknown}}}).properties?.kind?.const==='zeroos.build-action');
};
// Only the trusted Coding Build loop acquires this in-process, worker-bound lease.
type CodingCacheScope = { id: string; owned: WorkerChannel; live: boolean; calls: number; cleanupSettled: boolean };
let codingCacheLease: CodingCacheScope | undefined;
let codingCacheBlockedWorker: WorkerChannel | undefined;
function ownsCodingCache(id: string): boolean {
  return codingCacheLease?.id === id && codingCacheLease.live && codingCacheLease.owned === channel;
}
function releaseCodingCache(scope: CodingCacheScope) {
  if (codingCacheLease === scope && scope.cleanupSettled && scope.calls === 0) codingCacheLease = undefined;
}
function openCodingPromptCache(): CodingPromptCacheLease | undefined {
  const owned = channel;
  if (codingCacheLease || !owned || owned === codingCacheBlockedWorker || owned.invalid || !status.loaded || status.state !== 'ready') return undefined;
  const scope: CodingCacheScope = { id: randomUUID(), owned, live: true, calls: 0, cleanupSettled: false };
  codingCacheLease = scope;
  let cleanup: Promise<void> | undefined;
  return { id: scope.id, close: () => {
    scope.live = false;
    cleanup ??= (async () => {
      try {
        if (!owned.terminated) {
          // Scoped cache deletion can settle while unrelated inference runs.
          await owned.request({op:'drop_coding_prompt_cache', codingPromptCacheId:scope.id}, 5_000);
        }
      } catch {
        if (!owned.terminated) {
          codingCacheBlockedWorker = owned;
          throw new Error('Coding prompt cache cleanup was not confirmed.');
        }
      } finally {
        scope.cleanupSettled = true;
        releaseCodingCache(scope);
      }
    })();
    return cleanup;
  }};
}
let queue: Promise<unknown> = Promise.resolve();
const admitted = new Set<(error: Error) => void>();
// The Python worker serves ordinary text replies in one shared batch. Other work owns
// the exclusive lane and waits for the batch to drain before touching the worker.
let exclusiveOpen = 0, batchMembers = 0;
const batchDrainWaiters = new Set<() => void>(), laneWaiters = new Set<() => void>();
const replyCapacity = () => (deps.personalConcurrency ?? personalReplyConcurrency)();
const batchEnabled = () => deps.personalConcurrency ? replyCapacity() > 1 : replyQueueEnabled();
let laneTimer: ReturnType<typeof setTimeout> | undefined;
function flushLaneWaiters() {
  clearTimeout(laneTimer);
  laneTimer = undefined;
  if (exclusiveOpen > 0) return;
  const capacity = replyCapacity();
  while (laneWaiters.size && batchMembers < capacity) laneWaiters.values().next().value?.();
  if (laneWaiters.size) {
    laneTimer = setTimeout(flushLaneWaiters, 1_000);
    laneTimer.unref();
  }
}
function exclusiveOpened() { exclusiveOpen++; }
function exclusiveClosed() { exclusiveOpen = Math.max(0, exclusiveOpen - 1); flushLaneWaiters(); }
function batchDrained(): Promise<void> | undefined {
  if (batchMembers === 0) return undefined;
  return new Promise(resolve => { batchDrainWaiters.add(resolve); });
}
function joinBatchLane(signal: AbortSignal, phase?: PersonalPhase): Promise<void> {
  signal.throwIfAborted();
  const enter = () => { batchMembers++; status = { ...status, activeMode: 'chat' }; };
  if (!laneWaiters.size && exclusiveOpen === 0 && batchMembers < replyCapacity()) { enter(); return Promise.resolve(); }
  phase?.('waiting', exclusiveOpen > 0 || !deps.personalConcurrency && effectiveReplyMode() === 'serial' ? 'model-busy' : 'memory');
  return new Promise<void>((resolve, reject) => {
    const join = () => { laneWaiters.delete(join); signal.removeEventListener('abort', abort); enter(); resolve(); };
    const abort = () => { laneWaiters.delete(join); reject(signal.reason); flushLaneWaiters(); };
    laneWaiters.add(join);
    signal.addEventListener('abort', abort, { once: true });
    flushLaneWaiters();
  }).finally(() => phase?.(false));
}
function leaveBatchLane() {
  batchMembers = Math.max(0, batchMembers - 1);
  if (batchMembers === 0) {
    status = { ...status, activeMode: undefined };
    const drained = [...batchDrainWaiters]; batchDrainWaiters.clear(); for (const resume of drained) resume();
  }
  flushLaneWaiters();
}
function invalidate(error: Error) {
  clearImageIdleUnload();
  imagePreparations = { count: 0 };
  epoch++;
  for (const reject of admitted) reject(error);
  admitted.clear();
  status = { ...stoppedStatus(), state: "error", error: error.message };
}
function assertEpoch(expected: number) { if (expected !== epoch) throw new Error("MLX operation invalidated"); }
function scheduled<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  return (...args: A): Promise<R> => {
    const admittedEpoch = epoch;
    return new Promise((resolve, reject) => {
      admitted.add(reject);
      exclusiveOpened();
      const run = queue.then(async () => { const drain = batchDrained(); if (drain) await drain; assertEpoch(admittedEpoch); return fn(...args); });
      queue = run.then(result => { exclusiveClosed(); admitted.delete(reject); if (admittedEpoch === epoch) resolve(result); else reject(new Error("MLX operation invalidated")); }, error => { exclusiveClosed(); admitted.delete(reject); reject(error); });
    });
  };
}
let status: AIRuntimeStatus = {
  state: "stopped",
  runtime: "mlx-lm",
  model: modelName,
  loaded: false,
  reasoningAvailable: false,
  visionAvailable: false,
  visionLoaded: false,
  imageAvailable: false,
  imageLoaded: false,
};

function stoppedStatus(): AIRuntimeStatus {
  return {
    state: "stopped",
    runtime: "mlx-lm",
    model: modelName,
    loaded: false,
    reasoningAvailable: false,
    visionAvailable: false,
    visionLoaded: false,
    imageAvailable: false,
    imageLoaded: false,
  };
}

function runtimeDependencies() {
  const python = pythonPath(), worker = workerPath();
  const inspect = deps.inspectFile ?? (deps.exists ? ((file: string) => deps.exists!(file) ? 'ok' : 'missing') : inspectRuntimeFile);
  const interpreter = inspect(python, 'execute');
  if (interpreter === 'missing') throw new MlxRuntimePreflightError('MLX_INTERPRETER_MISSING');
  if (interpreter !== 'ok') throw new MlxRuntimePreflightError('MLX_INTERPRETER_INCOMPATIBLE');
  if (inspect(worker, 'read') !== 'ok') throw new MlxRuntimePreflightError('MLX_WORKER_MISSING');
  return {python, worker};
}
function ensureProcess() {
  if (channel?.invalid) {
    if (!channel.terminated) throw new Error("MLX worker termination is not confirmed");
    child = null; channel = null;
  }
  if (child) return;
  let dependencies: ReturnType<typeof runtimeDependencies>;
  try {
    dependencies = runtimeDependencies();
  } catch (error) {
    if (error instanceof MlxRuntimePreflightError) status = { ...stoppedStatus(), state: "error", error: error.message };
    throw error;
  }
  delete resident.image;
  delete resident.vision;
  status = { ...stoppedStatus(), state: "starting" };
  const spawnStartedAt = process.hrtime.bigint();
  console.log(`[startup] mlx_worker_spawn_begin ${new Date().toISOString()} model=${modelName}`);
  let owned: ChildProcessWithoutNullStreams;
  // Imports from the installed worker must leave the sealed release inventory intact.
  try {
    const workerArgs = ['-B',dependencies.worker, ...(assigned || liveMedia ? ['--private-model-channel'] : [])];
    const [command, args] = mlxNetworkIsolatedCommand(dependencies.python,workerArgs);
    const workerEnv: NodeJS.ProcessEnv = {...MLX_OFFLINE_ENV, PATH:'/usr/bin:/bin', PYTHONNOUSERSITE:'1'};
    for (const key of ['HOME','TMPDIR','LANG','LC_ALL','HF_HOME','HF_HUB_CACHE','HUGGINGFACE_HUB_CACHE','TRANSFORMERS_CACHE']) {
      if (process.env[key]) workerEnv[key] = process.env[key];
    }
    owned = (deps.spawn ?? spawn)(command, args, {
      stdio: assigned || liveMedia ? ['pipe','pipe','pipe','pipe'] : ['pipe','pipe','pipe'],
      env: workerEnv,
    }) as ChildProcessWithoutNullStreams;
  } catch {
    status = { ...stoppedStatus(), state: "error", error: "MLX worker could not be started" };
    throw new Error(status.error);
  }
  child = owned;codingProgress=undefined;
  const control = assigned || liveMedia ? (owned.stdio as readonly unknown[])[3] : undefined;
  const current = new WorkerChannel(owned, error => { if (channel === current) invalidate(error); }, deps.clock,
    (id, payload) => {
      if (liveMedia && ['load_capability','vision','image'].includes(payload.op)) {
        const role=payload.op==='load_capability' ? payload.capability : payload.op;
        const selected=role==='image'||role==='vision'?grants[role]:null;
        if (!selected || !(control instanceof Writable) || control.destroyed || control.writableEnded) throw new Error('Choose an available media model in Settings → Models.');
        selected.check();
        const selection = {profile:selected.profile, name:selected.name, modelPath:selected.modelPath,
          ...(role === 'image' && selected.localTransformer ? {localTransformer:selected.localTransformer} : {}),
          modelFingerprint:selected.modelFingerprint};
        control.write(JSON.stringify({id,op:payload.op,role,selection})+'\n');
      }
      if (['load','count_tokens','chat'].includes(payload.op)) {
        if (!(control instanceof Writable) || control.destroyed || control.writableEnded) {
          throw new Error('A current bound model operation is required.');
        }
        control.write(JSON.stringify({id,op:payload.op,batch:payload.batch ?? false,mode:payload.mode ?? ''})+'\n');
      }
    }, assigned?.modelFingerprint);
  channel = current;
  if (assigned || liveMedia) {
    if (!(control instanceof Writable)) {
      void current.retire(new Error('The model admission channel is unavailable.'),0,'worker_channel');
      throw new Error('The model admission channel is unavailable.');
    }
    control.on('error', () => { void current.retire(new Error('The model admission channel closed.'),0,'worker_channel'); });
    control.write(JSON.stringify({schema:liveMedia?2:1,epoch:current.identity,runtime:'mlx-lm',model:assigned??null})+'\n');
  }
  const spawnElapsedMs = Number(process.hrtime.bigint() - spawnStartedAt) / 1_000_000;
  console.log(`[startup] mlx_worker_spawn_returned ${new Date().toISOString()} elapsed_ms=${spawnElapsedMs.toFixed(3)}`);
  console.log(`[startup] mlx_worker_spawned ${new Date().toISOString()} model=${modelName}`);
  let stderrBuffer = "", stderrOverflow = false;
  const diagnostic=()=>{status={...status,diagnostic:"MLX worker emitted a diagnostic"};};
  const lineReceived=(line:string)=>{
    const match=/^\[mlx-progress\] op=([0-9]{1,12}) prompt=([0-9]{1,9}) gen=([0-9]{1,9}) elapsedMs=([0-9]{1,9})$/.exec(line);
    if(match){
      const p=codingProgress,id=`${current.identity}:${match[1]}`,prompt=Number(match[2]),gen=Number(match[3]),elapsed=Number(match[4]);
      if(p&&p.id===id&&current.active?.id===id&&current.active.mode==='coding'&&!p.signal?.aborted
        &&gen>p.gen&&gen<=p.maxTokens&&(gen===1||gen%256===0)&&elapsed>=p.elapsed&&(p.prompt===undefined||p.prompt===prompt)){
        p.gen=gen;p.elapsed=elapsed;p.prompt=prompt;
        // Worker UUID is trusted channel metadata, not stderr. UUID:op is the actual wire operation ID.
        try{console.log(`[progress] worker=${current.identity} ${line} ${new Date().toISOString()}`);}catch{/* Observation cannot alter execution. */}
        try{p.onTokens?.(gen);}catch{/* int-1120 (B): display only; observation cannot alter execution. */}
      }else diagnostic();
    }else if(line.startsWith("[mlx-startup]"))console.log(`[startup] ${line} ${new Date().toISOString()}`);
    else if(line.trim())diagnostic(); // Never copy arbitrary stderr into logs/status.
  };
  const stderr = (buf: Buffer) => {
    if (channel !== current || current.invalid) return;
    const data=buf.toString();let start=0;
    while(start<data.length){
      const end=data.indexOf('\n',start),part=data.slice(start,end<0?undefined:end);
      if(!stderrOverflow){if(stderrBuffer.length+part.length>8192){stderrBuffer='';stderrOverflow=true;}else stderrBuffer+=part;}
      if(end<0)break;
      if(stderrOverflow)diagnostic();else lineReceived(stderrBuffer.replace(/\r$/,''));
      stderrBuffer='';stderrOverflow=false;start=end+1;
    }
  };
  owned.stderr.on("data", stderr);
  const finished = (code: number | null, signal: NodeJS.Signals | null) => {
    owned.stderr.off("data", stderr);
    owned.off("exit", finished);
    owned.off("close", finished);
    console.log(`[startup] mlx_worker_exit ${new Date().toISOString()} code=${code ?? "unknown"} signal=${signal ?? "none"}`);
  };
  owned.once("exit", finished);
  owned.once("close", finished);
}
function request<T>(payload: Payload, timeoutMs = 180_000, signal?: AbortSignal, observe?: (failure: OperationFailure) => void,
  preview?: import('../shared/contracts/publicPreview.js').PreviewSink, progress?: ProgressSink): Promise<T> {
  signal?.throwIfAborted();
  ensureProcess();
  if (payload.op === "health" || payload.op === "load") console.log(`[startup] mlx_${payload.op}_request_queued ${new Date().toISOString()}`);
  if (["chat", "vision", "image"].includes(payload.op)) status = { ...status, activeMode: payload.mode as AIRuntimeMode };
  const promise = channel!.request(payload, timeoutMs, signal, observe, preview, progress);
  if (payload.op === "health" || payload.op === "load") console.log(`[startup] mlx_${payload.op}_request_sent ${new Date().toISOString()}`);
  const requestedEpoch = epoch;
  return promise.catch(error => {
    if (requestedEpoch === epoch && (payload.op === "load" || payload.op === "health")) status = { ...status, state: "error", error: error.message };
    throw error;
  }) as Promise<T>;
}

async function startAIRuntime() {
  const operationEpoch = epoch;
  const result = await request<{
    ok: true;
    device: string;
    modelPath?: string;
    modelSnapshot?: string;
    loaded: boolean;
    reasoningAvailable: boolean;
    visionAvailable: boolean;
    visionLoaded?: boolean;
    visionModel?: string;
    imageAvailable: boolean;
    imageLoaded?: boolean;
    imageModel?: string;
    contextWindowTokens?: number;
  }>({ op: "health" });

  assertEpoch(operationEpoch);
  if (result.loaded && (!assigned || codingSnapshot?.epoch !== operationEpoch || result.modelPath !== assigned.modelPath
    || result.modelSnapshot !== assigned.modelSnapshot)) {
    const error = new Error('The worker reported an unverified loaded model.');
    if (channel) await channel.retire(error,0,'worker_channel');
    throw error;
  }
  status = {
    ...status,
    state: "ready",
    device: result.device,
    ...(result.modelPath ? { modelPath: result.modelPath, modelSnapshot: result.modelSnapshot } : {}),
    loaded: result.loaded,
    reasoningAvailable: result.reasoningAvailable,
    visionAvailable: result.visionAvailable,
    visionLoaded: result.visionLoaded ?? status.visionLoaded,
    imageAvailable: result.imageAvailable,
    imageLoaded: result.imageLoaded ?? status.imageLoaded,
    ...(result.visionModel ? { visionModel: result.visionModel } : {}),
    ...(result.imageModel ? { imageModel: result.imageModel } : {}),
    ...(result.contextWindowTokens !== undefined ? { contextWindowTokens: result.contextWindowTokens } : {}),
    error: undefined,
  };

  return status;
}

async function loadAIRuntime(personal?: PersonalLoadContext) {
  if (!assigned) throw new Error('A current bound model operation is required.');
  const operationEpoch = epoch;
  type MainLoadReply = {
    ok: true;
    loadSeconds: number;
    runtime: string;
    model: string;
    modelPath?: string;
    modelSnapshot?: string;
    codingSnapshot?: { path?: unknown; revision?: unknown; fingerprint?: unknown };
    reasoningAvailable: boolean;
    visionAvailable: boolean;
    visionLoaded?: boolean;
    visionModel?: string;
    imageAvailable: boolean;
    imageLoaded?: boolean;
    imageModel?: string;
    contextWindowTokens?: number;
  };
  const payload = {op: 'load'};
  const result = personal ? await personal.dispatch(payload) as MainLoadReply : await request<MainLoadReply>(payload, 600_000);

  assertEpoch(operationEpoch);
  const pin = result.codingSnapshot;
  codingSnapshot = typeof pin?.path === 'string' && path.isAbsolute(pin.path) && !pin.path.includes('\0')
    && typeof pin.revision === 'string' && /^[a-f0-9]{40}$/.test(pin.revision)
    && (path.basename(pin.path) === pin.revision || assigned?.locatorKind === 'approved-directory' && assigned.modelPath === pin.path)
    && typeof pin.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(pin.fingerprint)
    ? { epoch: operationEpoch, path: pin.path, revision: pin.revision, fingerprint: pin.fingerprint } : undefined;
  if (result.runtime !== 'mlx-lm' || result.model !== assigned.model || result.modelPath !== assigned.modelPath
    || result.modelSnapshot !== assigned.modelSnapshot || codingSnapshot?.path !== assigned.modelPath
    || codingSnapshot.revision !== assigned.modelSnapshot || codingSnapshot.fingerprint !== assigned.modelFingerprint) {
    const error = new Error('The approved model could not be verified.');
    if (channel) await channel.retire(error,0,'worker_channel');
    throw error;
  }
  status = {
    ...status,
    state: "ready",
    loaded: true,
    ...(result.modelPath ? { modelPath: result.modelPath, modelSnapshot: result.modelSnapshot } : {}),
    reasoningAvailable: result.reasoningAvailable,
    visionAvailable: result.visionAvailable,
    visionLoaded: result.visionLoaded ?? status.visionLoaded,
    imageAvailable: result.imageAvailable,
    imageLoaded: result.imageLoaded ?? status.imageLoaded,
    ...(result.visionModel ? { visionModel: result.visionModel } : {}),
    ...(result.imageModel ? { imageModel: result.imageModel } : {}),
    ...(result.contextWindowTokens !== undefined ? { contextWindowTokens: result.contextWindowTokens } : {}),
    error: undefined,
  };

  return { ...status, loadSeconds: result.loadSeconds };
}

// The existing runtime queue owns admission, loading and execution together.
// Resident work needs no extra capacity admission or reload; stop invalidates
// the epoch, and queued unloads cannot interleave with a resident execution.
function assertOptionalBoundary(operationEpoch: number) {
  assertEpoch(operationEpoch);
  if (!(deps.canAcceptOptionalWork ?? canAcceptAIRequests)()) {
    throw new Error("Optional model work is unavailable while zeroOS is not accepting AI requests.");
  }
}

async function optionalFailure(error: unknown, operationEpoch: number, capability: "vision" | "image") {
  if (operationEpoch !== epoch) return;
  status = { ...status, ...(capability === "vision" ? { visionLoaded: undefined } : { imageLoaded: undefined }) };
  // A worker-side load/unload can fail after changing residency. Health is
  // read-only and reconciles that state while this operation still owns queue.
  await startAIRuntime().catch(() => undefined);
  if (operationEpoch === epoch) status = {
    ...status, error: error instanceof Error ? error.message : "Optional model operation failed.",
  };
}

type PersonalLoadContext = {
  check: () => void;
  dispatch: (payload: Payload, timeoutMs?: number) => Promise<Record<string, unknown>>;
};
type PersonalOptionalLoadContext = PersonalLoadContext & {
  prepareMain: () => Promise<void>;
  checkImage: () => void;
};
function captureMedia(role: 'vision'|'image') {
  if (!liveMedia) return undefined;
  const selection = resolveMediaSelection(role);
  // A queued request may be cancelled before it reaches its turn.
  void selection.catch(() => undefined);
  return selection;
}
type MediaChoice = ReturnType<typeof captureMedia>;

async function loadCapability(capability: AIRuntimeCapability, personal?: PersonalOptionalLoadContext, captured?: MediaChoice, signal?: AbortSignal) {
  const operationEpoch = epoch;
  personal?.check();
  if (capability === "reasoning" || capability === "coding") {
    await loadAIRuntime();
    assertEpoch(operationEpoch);
    return { ...status, capability, sharedWith: "main" as const };
  }

  assertOptionalBoundary(operationEpoch);
  const previous = resident[capability];
  const selected = await (captured ?? captureMedia(capability));
  selected?.check();
  assertOptionalBoundary(operationEpoch);
  personal?.check();
  signal?.throwIfAborted();
  if (selected) grants[capability]=selected;
  if (!selected && !(capability === 'vision' ? visionModel : imageModel)) {
    throw new Error('An approved optional model binding is required.');
  }
  if ((!selected || previous?.id===selected.id && previous?.modelFingerprint===selected.modelFingerprint &&
      previous?.modelPath===selected.modelPath) && (capability === "vision" ? status.visionLoaded : status.imageLoaded)) {
    selected?.check();
    if (selected) resident[capability] = selected;
    return { ...status, capability };
  }
  const previewBytes = capability === 'image' && selected ? previewImageMemoryBytes(selected.profile, !!selected.localTransformer) : undefined;
  const checkPolicy = async () => {
    if (previewBytes !== undefined) {
      const reading = await (deps.sampleImageMemory ?? sample)();
      assertOptionalBoundary(operationEpoch);
      personal?.check();
      selected?.check();
      if (!reading.policy.heavyWorkAllowed || modelLoadAdmission(reading, previewBytes / 1024 ** 3) !== 'fits') {
        throw new OptionalModelCapacityError(IMAGE_MODEL_MEMORY_MESSAGE, 'image-model');
      }
      return;
    }
    const policy = await (deps.sampleOptionalPolicy ?? (async () => (await sample()).policy))();
    assertOptionalBoundary(operationEpoch);
    personal?.check();
    if (!policy?.heavyWorkAllowed) {
      throw new OptionalModelCapacityError(`RAM Police denied ${capability} load: ${policy?.reason ?? "Safety telemetry is unavailable."}`, policy?.trigger);
    }
  };
  await checkPolicy();
  signal?.throwIfAborted();
  // The optional capability owner admits its own worker. It cannot wake text weights.
  if (status.state !== 'ready') {
    await startAIRuntime();
    signal?.throwIfAborted();
    await checkPolicy();
  }
  assertOptionalBoundary(operationEpoch);
  personal?.checkImage();
  // Skip a cancelled cold load. Once dispatched, finish recording residency before returning.
  signal?.throwIfAborted();
  delete resident[capability];
  try {
    const result = personal
      ? await personal.dispatch({ op: 'load_capability', capability })
      : await request<{ ok: true; capability: "vision" | "image"; loaded: boolean; model: string }>({ op: "load_capability", capability }, 600_000);
    assertEpoch(operationEpoch);
    status = {
      ...status,
      state: "ready",
      ...(capability === "vision" ? {visionAvailable:true, visionModel:selected?.name??visionModel, visionLoaded:result.loaded===true}
        : {imageAvailable:true, imageModel:selected?.name??imageModel, imageLoaded:result.loaded===true}),
      error: undefined,
    };
    selected?.check();
    if (!result.loaded) throw new Error(`${capability} model did not become resident.`);
    if (selected) resident[capability] = selected;
  } catch (error) {
    if (!personal) await optionalFailure(error, operationEpoch, capability);
    // A failed Personal operation may not start/reconcile another worker.
    else if (operationEpoch === epoch) status = { ...status, imageLoaded: undefined };
    throw error;
  }
  // Residency is an observed worker fact; stale authority still cannot generate.
  personal?.check();
  return { ...status, capability };
}

async function unloadCapability(capability: AIRuntimeCapability) {
  const operationEpoch = epoch;
  if (capability === "reasoning" || capability === "coding") {
    throw new Error(`${capability === "reasoning" ? "Reasoning" : "Coding"} shares the resident Main Assistant model and cannot be unloaded independently.`);
  }

  assertOptionalBoundary(operationEpoch);
  if (!child || (!liveMedia && !status.loaded)) {
    throw new Error("The MLX runtime is not loaded.");
  }

  const result = await request<{ ok: true; capability: "vision" | "image"; loaded: boolean; model: string }>(
    { op: "unload_capability", capability },
    30_000,
  ).catch(async error => { await optionalFailure(error, operationEpoch, capability); throw error; });
  assertEpoch(operationEpoch);
  status = {
    ...status,
    ...(capability === "vision" ? { visionLoaded: result.loaded } : { imageLoaded: result.loaded }),
    error: undefined,
  };
  if (!result.loaded) {
    delete resident[capability];
    delete grants[capability];
  }
  if (capability === "image" && !result.loaded) clearImageIdleUnload();
  return { ...status, capability };
}

type IdleImage = { worker: WorkerChannel; since: number; timer?: ReturnType<typeof setTimeout> };
const imageIdleClock = deps.clock ?? { set: (callback: () => void, ms: number) => setTimeout(callback, ms), clear: clearTimeout };
const imageIdleNow = deps.imageIdleNow ?? (() => performance.now());
let imageIdleUnloadEnabled: boolean | undefined = deps.readImageIdleUnloadEnabled ? undefined : true;
let readingImageIdlePreference = false;
let idleImage: IdleImage | undefined;
let imageWork = 0;
let imagePreparations = { count: 0 };

// Supervisor has accepted desktop work, but its config and asset checks precede
// the runtime queue. Suspend the deadline without claiming physical image use.
function reserveImagePreparation(): () => void {
  const owner = imagePreparations;
  if (++owner.count === 1 && idleImage) {
    const { worker, since } = idleImage;
    clearImageIdleUnload();
    idleImage = { worker, since }; // invalidate even an already queued callback
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--owner.count || owner !== imagePreparations) return;
    // A physical job may have replaced the saved deadline while we waited.
    const idle = idleImage;
    if (!idle || imageWork) return;
    if (imageIdleUnloadEnabled && imageIdleNow() - idle.since >= IMAGE_IDLE_UNLOAD_MS) {
      void retireIdleImage(idle).catch(() => {});
    } else {
      armImageIdleUnload();
    }
  };
}

function clearImageIdleUnload() {
  if (idleImage?.timer !== undefined) imageIdleClock.clear(idleImage.timer);
  idleImage = undefined;
}

function armImageIdleUnload() {
  const idle = idleImage;
  if (!idle || imagePreparations.count) return;
  if (imageIdleUnloadEnabled === undefined) {
    if (!readingImageIdlePreference && deps.readImageIdleUnloadEnabled) {
      readingImageIdlePreference = true;
      void deps.readImageIdleUnloadEnabled().then(enabled => {
        if (imageIdleUnloadEnabled === undefined) setImageIdleUnloadEnabled(enabled);
      }).catch(() => {
        // A failed preference read cannot authorize an automatic unload.
      }).finally(() => { readingImageIdlePreference = false; });
    }
    return;
  }
  if (!imageIdleUnloadEnabled) return;
  idle.timer = imageIdleClock.set(() => {
    idle.timer = undefined;
    if (idleImage === idle) void retireIdleImage(idle).catch(() => {});
  }, Math.max(0, Math.ceil(IMAGE_IDLE_UNLOAD_MS - (imageIdleNow() - idle.since))));
  idle.timer.unref?.();
}

function setImageIdleUnloadEnabled(enabled: boolean) {
  if (imageIdleUnloadEnabled === enabled) return;
  imageIdleUnloadEnabled = enabled;
  if (idleImage) {
    const { worker, since } = idleImage;
    // Cancel even a retirement that already entered the queue.
    clearImageIdleUnload();
    idleImage = { worker, since };
    armImageIdleUnload();
  }
}

function beginImageWork(): () => void {
  clearImageIdleUnload();
  imageWork++;
  return () => {
    imageWork--;
    if (imageWork === 0 && channel && !channel.invalid && status.imageLoaded === true) {
      idleImage = { worker: channel, since: imageIdleNow() };
      armImageIdleUnload();
    }
  };
}

const retireIdleImage = scheduled(async (idle: IdleImage) => {
  // Recheck inside the same queue used by every worker operation. A setting
  // change, queued image request or worker replacement invalidates this lease.
  if (idleImage !== idle || !imageIdleUnloadEnabled || imageWork !== 0 || imagePreparations.count !== 0 ||
      channel !== idle.worker || idle.worker.invalid || status.imageLoaded !== true || status.activeMode === "image") return;
  if (imageIdleNow() - idle.since < IMAGE_IDLE_UNLOAD_MS) {
    armImageIdleUnload();
    return;
  }
  clearImageIdleUnload();
  await unloadCapability("image");
});

function trackImageWork<T>(run: () => Promise<T>): Promise<T> {
  const finished = beginImageWork();
  return run().finally(finished);
}

async function chatAIRuntime(
  messages: AIRuntimeMessage[],
  maxTokens = 768,
  mode: AIRuntimeMode = "chat",
  thinkingBudget?: number,
  requireContextAdmission = false,
  signal?: AbortSignal,
  onPreview?: import('../shared/contracts/publicPreview.js').PreviewSink,
  inspectHealthWire?: (wire: string) => void,
  beforeHealthDispatch?: () => Promise<void>,
  contextAdmission?: { beforeDispatch: () => Promise<void>; settled: () => void },
  callerOptions?: CallerSelection,
  callerResponseSchema?: Record<string,unknown>,
  callerSeed?: number,
  onOutputTokens?: (tokens: number) => void,
  benchPromptCache?: BenchPromptCache,
  codingPromptCacheId?: string,
): Promise<AIRuntimeReply> {
  // server-fix-1120 web typing (Coordinator GO, 20 Nov 18:24 CET): Mac Chat only (not Reasoning, Coding, the ZER0
  // caller or Vision) gets the phone's live-typing frames. The worker's progress frames carry only the reply's visible
  // text through the same think rule (mlxWorkerProtocol.ReplyText, preview_disabled), and previewForwarder turns those
  // deltas into the full text so far. The worker is never opted into the raw publicPreview adapter.
  const typing = mode === "chat" && !callerOptions && onPreview ? previewForwarder(onPreview) : undefined;
  const progress: ProgressSink | undefined = typing ? (_tokens, text) => typing(text) : undefined;
  signal?.throwIfAborted();
  const operationEpoch = epoch;
  const payload = {
    op: "chat",
    ...(callerOptions ? { callerResponseFormat: "json-object", ...(callerResponseSchema ? { callerResponseSchema } : {}) } : {}),
    messages,
    maxTokens,
    mode,
    ...(requireContextAdmission ? { requireContextAdmission: true } : {}),
    temperature: callerOptions?.temperature ?? (mode === "reasoning" ? 0.6 : mode === "coding" ? 0.2 : 0.7),
    ...(mode === "reasoning" && thinkingBudget !== undefined ? { thinkingBudget } : {}),
    ...(callerOptions && callerSeed !== undefined ? { seed: callerSeed } : {}),
    ...(typing ? { progressFrames: true } : {}),
    ...(benchPromptCache ? { benchPromptCache } : {}),
    ...(codingPromptCacheId ? { codingPromptCacheId } : {}),
  };
  // Reserve and inspect the exact final chat wire before model loading or token work.
  let prepared: ReturnType<WorkerChannel['prepare']> | undefined;
  let progressId:string|undefined;
  if (inspectHealthWire) {
    ensureProcess();
    prepared = channel!.prepare(payload, wire=>{
      inspectHealthWire(wire);
      if(callerOptions&&mode==='coding'&&buildSchema(callerResponseSchema))progressId=(JSON.parse(wire) as {id:string}).id;
    });
  }
  if(callerOptions) { if(!status.loaded||status.state!=="ready"||status.model!==callerOptions.model||status.runtime!==callerOptions.runtime)throw new Error("Caller tuple unavailable"); } else await loadAIRuntime();
  assertEpoch(operationEpoch);

  if (mode === "reasoning" && !status.reasoningAvailable) {
    throw new Error("The loaded model does not expose zeroOS Reasoning mode.");
  }

  assertEpoch(operationEpoch);
  status = { ...status, activeMode: mode };
  try {
    const timeout = chatRuntimeTimeoutMs(mode, maxTokens);
    let reply: AIRuntimeReply;
    if (inspectHealthWire) {
      if (!prepared) throw new Error('MLX worker request was not reserved.');
      signal?.throwIfAborted();
      await contextAdmission?.beforeDispatch();
      if (signal?.aborted) { contextAdmission?.settled(); signal.throwIfAborted(); }
      // The optional bounded observer covers the first source-bearing request.
      // Only an actual reply establishes settlement; transport failure does not.
      const counted = await countPromptTokens(messages, mode, signal).catch(error => {
        if (error && typeof error === 'object' && typeof error.cancelled === 'boolean') contextAdmission?.settled();
        throw error;
      });
      contextAdmission?.settled();
      assertEpoch(operationEpoch);
      const capacity = counted.contextWindowTokens ?? status.contextWindowTokens;
      if (!Number.isSafeInteger(counted.promptTokens) || counted.promptTokens < 0
        || typeof capacity !== 'number' || !Number.isSafeInteger(capacity) || capacity < 1
        || !Number.isSafeInteger(maxTokens) || maxTokens < 1
        || counted.promptTokens > capacity - maxTokens) throw new HealthAdmissionRefusal('tokens');
      signal?.throwIfAborted();
      try{await beforeHealthDispatch?.();assertEpoch(operationEpoch);signal?.throwIfAborted();}
      catch(error){if(callerOptions&&signal?.aborted)throw Object.assign(new Error('Caller cancelled before worker dispatch',{cause:error}),{cancelled:true});throw error;}
      if(codingPromptCacheId&&!ownsCodingCache(codingPromptCacheId)){
        throw Object.assign(new Error('Coding prompt cache scope closed before dispatch.'),{notStarted:true});
      }
      if(progressId)codingProgress={id:progressId,maxTokens:Math.min(maxTokens,4096),gen:0,elapsed:0,signal,...(onOutputTokens?{onTokens:onOutputTokens}:{})};
      timingMarkCurrent('prompt_sent');
      try{reply = await prepared.dispatch(timeout, signal, undefined, undefined, progress) as AIRuntimeReply;}
      finally{if(codingProgress?.id===progressId)codingProgress=undefined;}
    } else {
      timingMarkCurrent('prompt_sent'); // fix-b69188 (6): server log only
      reply = await request<AIRuntimeReply>(payload, timeout, signal, undefined, undefined, progress);
    }
    assertEpoch(operationEpoch);
    status = withReplyMetrics(status, reply);
    return reply;
  } finally {
    if (operationEpoch === epoch) status = { ...status, activeMode: undefined };
  }
}

/** server-fix-1120 (b): the scheduled Mac chat entry. A worker time-out or crash rejects the queued operation straight
 *  from invalidate(), so the classification sits here, outside the queue, and only for a previewed Mac Chat (the same
 *  condition as `typing` in chatAIRuntime). Everything else is the plain scheduled call. */
const scheduledChatAIRuntime = scheduled(chatAIRuntime);
function macChatAIRuntime(messages: AIRuntimeMessage[], maxTokens = 768, mode: AIRuntimeMode = 'chat',
  thinkingBudget?: number, requireContextAdmission?: boolean, signal?: AbortSignal, onPreview?: PreviewSink,
  inspectHealthWire?: (wire: string) => void, beforeHealthDispatch?: () => Promise<void>,
  contextAdmission?: { beforeDispatch: () => Promise<void>; settled: () => void },
  admission?: ChatBatchAdmission): Promise<AIRuntimeReply> {
  if (mode === 'chat' && onPreview && signal && admission && !inspectHealthWire && !beforeHealthDispatch
    && !contextAdmission && batchEnabled()) {
    return chatTextBatch(messages, modelName, signal, admission.check, admission.phase, onPreview,
      {maxTokens, requireContextAdmission, timeoutMs: chatRuntimeTimeoutMs(mode, maxTokens), recheckSources: admission.recheckSources});
  }
  const pending = scheduledChatAIRuntime(messages, maxTokens, mode, thinkingBudget, requireContextAdmission,
    signal, onPreview, inspectHealthWire, beforeHealthDispatch, contextAdmission);
  return mode === 'chat' && onPreview ? pending.catch(error => { throw macChatEndedEarly(error); }) : pending;
}

/** Keep the same physical queue and channel custody from the first load to settlement. */
type PersonalOperation=PersonalLoadContext & {prepareMain:(phase?:PersonalPhase)=>Promise<void>;
  /** parallel-gen-1: the reply is admitted; its ceiling starts now (waiting and model loading do not count). */
  admitReply:()=>void;
  /** parallel-gen-1: the generation dispatch with progress frames, the stall limit and crash classification. */
  dispatchReply:(payload:Payload,onPreview?:PreviewSink)=>Promise<Record<string,unknown>>};
/** live-typing-1: turns the worker's text deltas into the reply's full visible text so far (never a delta) for the
 *  request's preview sink. A withdrawal (null) disables the preview for the rest of the reply. Observation only. */
function previewForwarder(onPreview?:PreviewSink){
  if(!onPreview)return undefined;
  let typed='',sequence=0,withdrawn=false;
  return (text:string|null|undefined)=>{
    if(withdrawn||text===undefined||text==='')return;
    if(text===null)withdrawn=true;else typed+=text;
    try{onPreview(withdrawn?{sequence:++sequence,text:typed,disabled:true}:{sequence:++sequence,text:typed});}catch{/* observation cannot alter execution */}
  };
}
function runPersonal<T>(mode:'chat'|'image',signal:AbortSignal,check:()=>void,run:(operation:PersonalOperation)=>Promise<T>) {
  const finishImageWork = mode === 'image' ? beginImageWork() : undefined;
  const admittedEpoch = epoch;
  const time = deps.clock ?? {set:(fn:()=>void,ms:number)=>setTimeout(fn,ms),clear:clearTimeout};
  const deadline = new AbortController(), operationSignal = AbortSignal.any([signal,deadline.signal]);
  // Imagine keeps its overall deadline from the call. A chat reply's ceiling and stall limit start at admission.
  const deadlineTimer = mode==='image'?time.set(() => deadline.abort(Error('Personal generation timed out.')),PERSONAL_REPLY_LIMITS.httpMs):undefined;
  let failure:PersonalReplyFailure|undefined,ceilingTimer:ReturnType<typeof setTimeout>|undefined,stallTimer:ReturnType<typeof setTimeout>|undefined;
  const fail=(code:PersonalFailureCode)=>{if(failure||operationSignal.aborted)return;failure=new PersonalReplyFailure(code);deadline.abort(failure);};
  // D-3 (BA delta audit 815f9f2): a chat reply still waiting for admission (behind exclusive Mac work or a load) ends
  // PERSONAL_TIMED_OUT at the HTTP deadline, the bound it had before S-3 made that deadline detach. Admission clears it.
  let waitTimer=mode==='chat'?time.set(()=>fail('PERSONAL_TIMED_OUT'),PERSONAL_REPLY_LIMITS.httpMs):undefined;
  const admitted=()=>{if(waitTimer){time.clear(waitTimer);waitTimer=undefined;}};
  let phase:'queued'|'preparing'|'executing'|'settled'='queued';
  exclusiveOpened();
  const task = queue.then(async () => {
    const drain=batchDrained();if(drain)await drain;
    phase='preparing';
    let owned:WorkerChannel|null = null;
    let inFlight = false, cancelTimer:ReturnType<typeof setTimeout>|undefined;
    const fence = () => {
      operationSignal.throwIfAborted();check();assertOptionalBoundary(admittedEpoch);
      if(owned && (owned!==channel||owned.invalid))throw Error('Personal worker changed.');
    };
    const acquire = () => {
      fence();
      ensureProcess();
      if(!channel || channel.invalid)throw new PersonalRuntimeUnavailableError();
      owned ??= channel;
      status={...status,activeMode:mode};
      return owned;
    };
    const cancel = () => {
      if(!inFlight || !owned)return;
      const cancelling=owned;
      cancelTimer=time.set(()=>{void cancelling.retire(Error('Personal generation cancelled'));},PERSONAL_REPLY_LIMITS.cancelGraceMs);
    };
    const dispatch = async (payload:Payload,timeoutMs:number=PERSONAL_REPLY_LIMITS.generationMs) => {
      const prepared=acquire().prepare(payload);
      fence();
      // Residency preparation belongs to the runtime, not a phone waiter. It
      // contains no prompt, keeps physical queue custody, and remains subject
      // to the existing runtime load deadline and Supervisor retirement.
      const preparing=payload.op==='load'||payload.op==='load_capability';
      if(!preparing){phase='executing';inFlight=true;}
      try{return await prepared.dispatch(preparing?600_000:timeoutMs,preparing?undefined:operationSignal);}
      finally{inFlight=false;}
    };
    const admitReply = () => { admitted(); ceilingTimer ??= time.set(()=>fail('PERSONAL_TIMED_OUT'),PERSONAL_REPLY_LIMITS.ceilingMs); };
    const armStall = () => { if(stallTimer)time.clear(stallTimer); stallTimer=time.set(()=>fail('PERSONAL_STALLED'),PERSONAL_REPLY_LIMITS.stallMs); };
    const dispatchReply = async (payload:Payload,onPreview?:PreviewSink) => {
      const prepared=acquire().prepare({...payload,progressFrames:true});
      fence();phase='executing';inFlight=true;armStall();
      const forward=previewForwarder(onPreview);
      try{return await prepared.dispatch(PERSONAL_REPLY_LIMITS.ceilingMs+PERSONAL_REPLY_LIMITS.batchCancelGraceMs,operationSignal,undefined,undefined,(_tokens,text)=>{armStall();forward?.(text);});}
      catch(error){
        // A worker that died on its own (not our Stop, stall or ceiling) is a runtime restart for this reply.
        if(!failure&&!operationSignal.aborted&&owned?.crashed)throw new PersonalReplyFailure('PERSONAL_RUNTIME_RESTARTED');
        throw error;
      }
      finally{inFlight=false;if(stallTimer){time.clear(stallTimer);stallTimer=undefined;}}
    };
    const prepareMain = async (phase?:PersonalPhase) => {
      fence();
      if(channel && !channel.invalid && status.loaded && status.state==='ready')return;
      phase?.(true);
      try{
        acquire();
        await loadAIRuntime({check:fence,dispatch});
      }catch(error){
        operationSignal.throwIfAborted();check();
        if(error instanceof MlxRuntimePreflightError)throw new PersonalRuntimeUnavailableError();
        throw error;
      }finally{phase?.(false);}
      fence();
    };
    operationSignal.addEventListener('abort',cancel,{once:true});
    try{fence();return await run({check:fence,dispatch,prepareMain,admitReply,dispatchReply});}
    catch(error){if(failure)throw failure;throw error;}
    finally{
      operationSignal.removeEventListener('abort',cancel);
      if(cancelTimer)time.clear(cancelTimer);
      if(ceilingTimer)time.clear(ceilingTimer);
      if(stallTimer)time.clear(stallTimer);
      const settling=owned as WorkerChannel|null;
      if(settling?.invalid&&!settling.terminated)await settling.whenTerminated();
      if(owned&&admittedEpoch===epoch)status={...status,activeMode:undefined};
    }
  }).finally(()=>{
    phase='settled';
    exclusiveClosed();
    // The phone can return early on Stop while preparation still owns the worker.
    finishImageWork?.();
  });
  queue=task.then(()=>undefined,()=>undefined);
  let detach:()=>void;
  const caller=new Promise<T>((resolve,reject)=>{
    detach=()=>{if(phase==='queued'||phase==='preparing')reject(operationSignal.reason);};
    operationSignal.addEventListener('abort',detach,{once:true});
    void task.then(resolve,reject);
    if(operationSignal.aborted)detach();
  });
  // Only the caller settles early. The physical task still owns queue until
  // preparation replies or retires; its post-load fence forbids abandoned work.
  return caller.finally(()=>{operationSignal.removeEventListener('abort',detach);if(deadlineTimer)time.clear(deadlineTimer);admitted();});
}
function personalTextMessages(messages:AIRuntimeMessage[],expectedModel:string){
  if(!assigned||expectedModel!==modelName)throw new PersonalRuntimeUnavailableError();
  const frozen=messages.map(m=>({role:m.role,content:m.content}));
  // server-fix-1120: one leading system message is allowed (the phone's optional Recall background block).
  if(!frozen.length||frozen.some((m,i)=>!(['user','assistant'].includes(m.role)||(m.role==='system'&&i===0&&frozen.length>1))||typeof m.content!=='string')||frozen.reduce((n,m)=>n+m.content.length,0)>PERSONAL_REPLY_LIMITS.maxInputChars)throw Error('Personal text context unavailable.');
  return frozen;
}
function checkPersonalCount(counted:Record<string,unknown>, maxTokens:number=PERSONAL_REPLY_LIMITS.maxTokens){
  const capacity=counted.contextWindowTokens??status.contextWindowTokens;
  if(!Number.isSafeInteger(counted.promptTokens)||Number(counted.promptTokens)<0||!Number.isSafeInteger(capacity)||Number(capacity)<maxTokens||Number(counted.promptTokens)>Number(capacity)-maxTokens)throw Error('Chat context exceeds model capacity.');
}
function checkPersonalReply(reply:AIRuntimeReply,expectedModel:string){
  if(reply.model!==expectedModel||reply.runtime!=='mlx-lm'||reply.mode!=='chat')throw Error('Personal model reply differs.');
  if(!isFinishedCompletionReason(reply.completionReason))throw Error('Personal completion unconfirmed.');
  // t2820u / Overview: Personal (phone) and Mac parallel replies (exclusive+batch) all settle here. A batch reply
  // carries no speed or peak, so it clears the older figures instead of inheriting them.
  status = withReplyMetrics(status, reply);
  return reply;
}
/** live-typing-1: `onPreview` (optional) receives the reply's visible text so far while it generates (both paths). */
function chatPersonalAIRuntime(messages:AIRuntimeMessage[],expectedModel:string,signal:AbortSignal,check:()=>void,phase?:PersonalPhase,onPreview?:PreviewSink):Promise<AIRuntimeReply>{
  if(batchEnabled())return chatTextBatch(messages,expectedModel,signal,check,phase,onPreview);
  return runPersonal('chat',signal,check,async operation=>{
    const frozen=personalTextMessages(messages,expectedModel);
    await operation.prepareMain(phase);
    operation.admitReply();
    const counted=await operation.dispatch({op:'count_tokens',messages:frozen,mode:'chat'},PERSONAL_REPLY_LIMITS.countMs);
    operation.check();
    checkPersonalCount(counted);
    timingMarkCurrent('prompt_sent');
    const reply=await operation.dispatchReply({op:'chat',messages:frozen,maxTokens:PERSONAL_REPLY_LIMITS.maxTokens,mode:'chat',requireContextAdmission:true,temperature:0.7},onPreview) as AIRuntimeReply;
    operation.check();
    return checkPersonalReply(reply,expectedModel);
  });
}
/** parallel-gen-1: one shared model load for replies that find the model cold (the first joiner starts it). */
let batchLoad:Promise<void>|undefined;
async function prepareBatchMain(fence:()=>void,phase?:PersonalPhase){
  fence();
  if(channel && !channel.invalid && status.loaded && status.state==='ready')return;
  phase?.(true);
  try{
    batchLoad??=(async()=>{
      ensureProcess();
      const owned=channel;
      if(!owned||owned.invalid)throw new PersonalRuntimeUnavailableError();
      // R22: the worker loads the already-downloaded model offline (HF_HUB_OFFLINE=1, local files only).
      await loadAIRuntime({check:()=>{if(owned!==channel||owned.invalid)throw Error('Personal worker changed.');},dispatch:payload=>owned.prepare(payload).dispatch(600_000)});
    })().finally(()=>{batchLoad=undefined;});
    await batchLoad;
  }catch(error){
    fence();
    if(error instanceof MlxRuntimePreflightError)throw new PersonalRuntimeUnavailableError();
    throw error;
  }finally{phase?.(false);}
  fence();
}
/** Each ordinary text reply has its own validated feed, Stop, deadline and settlement. */
function chatTextBatch(messages:AIRuntimeMessage[],expectedModel:string,signal:AbortSignal,check:()=>void,
  phase?:PersonalPhase,onPreview?:PreviewSink,settings?:{maxTokens:number;requireContextAdmission?:boolean;timeoutMs:number;recheckSources?:()=>Promise<void>}):Promise<AIRuntimeReply>{
  const admittedEpoch=epoch;
  const time = deps.clock ?? {set:(fn:()=>void,ms:number)=>setTimeout(fn,ms),clear:clearTimeout};
  const local=new AbortController(),operationSignal=AbortSignal.any([signal,local.signal]);
  let failure:PersonalReplyFailure|undefined;
  const fail=(code:PersonalFailureCode)=>{if(failure||operationSignal.aborted)return;failure=new PersonalReplyFailure(code);local.abort(failure);};
  let owned:WorkerChannel|null=null;
  const fence=()=>{operationSignal.throwIfAborted();check();assertOptionalBoundary(admittedEpoch);if(owned&&(owned!==channel||owned.invalid))throw Error('Personal worker changed.');};
  return (async()=>{
    const frozen=settings?messages.map(({role,content})=>({role,content})):personalTextMessages(messages,expectedModel);
    const maxTokens=settings?.maxTokens??PERSONAL_REPLY_LIMITS.maxTokens;
    // D-3 (BA delta audit 815f9f2): waiting for admission (behind exclusive Mac work, or a cold load) ends
    // PERSONAL_TIMED_OUT at the HTTP deadline, the bound it had before S-3 made that deadline detach.
    let waitTimer:ReturnType<typeof setTimeout>|undefined=time.set(()=>fail('PERSONAL_TIMED_OUT'),PERSONAL_REPLY_LIMITS.httpMs);
    const admitted=()=>{if(waitTimer){time.clear(waitTimer);waitTimer=undefined;}};
    let waited=false;
    const waiting:PersonalPhase = (state,reason) => { if(state==='waiting')waited=true;phase?.(state,reason); };
    try{await joinBatchLane(operationSignal,waiting);}catch(error){admitted();if(failure)throw failure;throw error;}
    let ceilingTimer:ReturnType<typeof setTimeout>|undefined,stallTimer:ReturnType<typeof setTimeout>|undefined,cancelTimer:ReturnType<typeof setTimeout>|undefined;
    let inFlight=false;
    // S-2 (audit a724eb6): a Stop is removed by the worker between engine steps; a long step only delays it. The
    // shared worker (and with it every other account's reply) is retired only when it is STUCK: no engine frame
    // (D-1: progress or a batched reply's end) for the stall limit (every engine step sends liveness frames to every member). A busy worker
    // re-arms the check every batchCancelGraceMs.
    const cancel=()=>{if(!inFlight||!owned)return;const cancelling=owned;let seen=cancelling.frames,quietMs=0;
      const recheck=()=>{cancelTimer=time.set(()=>{
        if(cancelling.frames!==seen){seen=cancelling.frames;quietMs=0;}else quietMs+=PERSONAL_REPLY_LIMITS.batchCancelGraceMs;
        if(quietMs>=PERSONAL_REPLY_LIMITS.stallMs){void cancelling.retire(Error('Personal batch worker stuck after Stop'));return;}
        recheck();},PERSONAL_REPLY_LIMITS.batchCancelGraceMs);};
      recheck();};
    operationSignal.addEventListener('abort',cancel,{once:true});
    try{
      await prepareBatchMain(fence,phase);
      owned=channel;
      if(!owned||owned.invalid)throw new PersonalRuntimeUnavailableError();
      if(waited && settings?.recheckSources) { await settings.recheckSources();fence(); }
      admitted();ceilingTimer=time.set(()=>fail('PERSONAL_TIMED_OUT'),settings?.timeoutMs??PERSONAL_REPLY_LIMITS.ceilingMs);
      const counted=await owned.request({op:'count_tokens',messages:frozen,mode:'chat'},PERSONAL_REPLY_LIMITS.countMs,operationSignal);
      fence();checkPersonalCount(counted,maxTokens);
      const prepared=owned.prepare({op:'chat',batch:true,progressFrames:true,messages:frozen,maxTokens,mode:'chat',
        requireContextAdmission:settings?.requireContextAdmission??true,temperature:0.7});
      // A source can be revoked while the worker counts tokens.
      if (waited && settings?.recheckSources) await settings.recheckSources();
      fence();
      const armStall=()=>{if(!settings){if(stallTimer)time.clear(stallTimer);stallTimer=time.set(()=>fail('PERSONAL_STALLED'),PERSONAL_REPLY_LIMITS.stallMs);}};
      armStall();inFlight=true;
      const forward=previewForwarder(onPreview);
      let reply:AIRuntimeReply;
      // Backstop only (a worker that never settles this reply): the ceiling, then the stuck check above, then this.
      timingMarkCurrent('prompt_sent');
      try{reply=await prepared.dispatch(PERSONAL_REPLY_LIMITS.batchBackstopMs,operationSignal,undefined,undefined,(_tokens,text)=>{armStall();forward?.(text);}) as AIRuntimeReply;}
      catch(error){
        // Any retirement of the shared batch worker (its death, a protocol fault, another reply's unconfirmed Stop)
        // ends every reply in it: each bystander is a runtime restart. (The exclusive path keeps protocol-fault errors.)
        if(!failure&&!operationSignal.aborted&&(owned.crashed||owned.invalid))throw new PersonalReplyFailure('PERSONAL_RUNTIME_RESTARTED');
        throw error;
      }finally{inFlight=false;}
      fence();
      return checkPersonalReply(reply,expectedModel);
    }catch(error){
      if(failure)throw failure;
      throw error;
    }finally{
      operationSignal.removeEventListener('abort',cancel);admitted();
      for(const timer of [ceilingTimer,stallTimer,cancelTimer])if(timer)time.clear(timer);
      try{const settling=owned as WorkerChannel|null;if(settling?.invalid&&!settling.terminated)await settling.whenTerminated();}
      finally{leaveBatchLane();}
    }
  })();
}

async function chatCallerAIRuntime(messages:AIRuntimeMessage[],raw:CallerSelection,signal:AbortSignal|undefined,hooks:CallerProviderHooks):Promise<AIRuntimeReply>{
 const selection=parseCallerSelection(raw);signal?.throwIfAborted();
 if(!status.loaded||status.state!=="ready"||status.model!==selection.model||status.runtime!==selection.runtime)throw new Error("Caller tuple unavailable");
 const seed=hooks.seed===undefined?undefined:parseCallerSeed(hooks.seed);
 const benchPromptCache=hooks.benchPromptCache===undefined?undefined:parseBenchPromptCache(hooks.benchPromptCache);
 if(benchPromptCache&&(seed===undefined||!buildSchema(hooks.responseSchema)||process.env.ZEROOS_CODING_CACHE_BENCH_ID!==benchPromptCache.id)){
  throw Object.assign(new Error('Coding cache experiment is unavailable.'),{notStarted:true});
 }
 const cacheId=hooks.codingPromptCacheId===undefined?undefined:parseCodingPromptCacheId(hooks.codingPromptCacheId);
 if(cacheId&&(benchPromptCache||!buildSchema(hooks.responseSchema)||!ownsCodingCache(cacheId))){
  throw Object.assign(new Error('Coding prompt cache scope is unavailable.'),{notStarted:true});
 }
 const cacheScope=cacheId ? codingCacheLease : undefined;
 if(cacheScope)cacheScope.calls++;
 let reply: AIRuntimeReply;
 try {
   reply=await chatAIRuntime(messages,selection.maxTokens,selection.mode,undefined,true,signal,undefined,hooks.inspectWire,hooks.beforeDispatch,hooks.contextAdmission,selection,hooks.responseSchema,seed,hooks.onOutputTokens,benchPromptCache,cacheId);
 } finally {
   if(cacheScope){cacheScope.calls--;releaseCodingCache(cacheScope);}
 }
 if(reply.model!==selection.model||reply.runtime!==selection.runtime||reply.mode!==selection.mode)throw new Error("Caller reply tuple unavailable");
 // B1: a seeded request must come back with the same seed and temperature, never silently unseeded.
 if(seed!==undefined&&(reply.seed!==seed||reply.temperature!==selection.temperature))throw new Error("Caller seed not applied");
 return reply;
}
async function countCallerPromptTokens(messages:AIRuntimeMessage[],raw:CallerSelection,signal?:AbortSignal) {
 const selection=parseCallerSelection(raw);signal?.throwIfAborted();
 if(!status.loaded||status.state!=="ready"||status.model!==selection.model||status.runtime!==selection.runtime)throw new Error("Caller counter tuple unavailable");
 return countPromptTokens(messages,selection.mode,signal);
}
async function countPromptTokens(
  messages: AIRuntimeMessage[],
  mode: AIRuntimeMode = "chat",
  signal?: AbortSignal,
): Promise<{ promptTokens: number; contextWindowTokens?: number }> {
  const operationEpoch = epoch;
  const result = await request<{ ok: true; promptTokens: number; contextWindowTokens?: number }>(
    { op: "count_tokens", messages, mode },
    60_000, signal,
  );
  assertEpoch(operationEpoch);
  return result;
}

// Tokenizer work is an existing batch-compatible synchronous worker operation.
// Keep ordinary preflight counts from opening an exclusive fence ahead of a new reply.
const scheduledPromptCount = scheduled(countPromptTokens);
const scheduledCallerCount = scheduled(countCallerPromptTokens);
const canCountBesideBatch = () => batchMembers > 0 && exclusiveOpen === 0
  && Boolean(channel && !channel.invalid && status.loaded && status.state === 'ready');

async function visionAIRuntime(
  selected: MediaChoice,
  messages: AIRuntimeMessage[],
  images: VisionImage[],
  maxTokens = 768,
  signal?: AbortSignal,
): Promise<AIRuntimeReply> {
  signal?.throwIfAborted();
  const operationEpoch = epoch;
  await loadCapability("vision", undefined, selected, signal);
  assertOptionalBoundary(operationEpoch);
  signal?.throwIfAborted();
  if (!status.visionAvailable) {
    throw Object.assign(new Error(
      "Vision is unavailable: zeroOS has no verified local multimodal runtime for the configured model. Configure a supported Vision model before sending images.",
    ), { code: "ZEROOS-VISION-UNAVAILABLE" });
  }

  assertEpoch(operationEpoch);
  status = { ...status, activeMode: "vision" };
  try {
    const reply = await request<AIRuntimeReply>(
      { op: "vision", messages, images, maxTokens, mode: "vision", temperature: 0.2 },
      240_000,
      signal,
    );
    assertEpoch(operationEpoch);
    grants.vision?.check();
    status = withReplyMetrics({
      ...status,
      visionLoaded: true,
      error: undefined,
    }, reply);
    return bindMediaResult(reply, grants.vision);
  } catch (error) {
    if (operationEpoch === epoch) status = { ...status, error: error instanceof Error ? error.message : "Generation failed." };
    throw error;
  } finally {
    if (operationEpoch === epoch) status = { ...status, activeMode: undefined };
  }
}

let imagePreparing=false;
function personalImageEligibility() {
  if(channel && !channel.invalid && status.state==='ready')return getAIRuntimeStatus().imageAvailable;
  try{runtimeDependencies();return Boolean(liveMedia ? getSelectedMediaModels().image : imageModel);}
  catch{return false;}
}
function personalImageEngineState(): 'idle'|'starting'|'ready' {
  if(imagePreparing && !channel?.invalid)return 'starting';
  return channel && !channel.invalid && status.state==='ready' && status.imageLoaded===true ? 'ready' : 'idle';
}
/** One Personal lease covers main preparation, optional load and private generation. */
function personalImageAIRuntime(prompt:string,signal:AbortSignal,check:()=>void):Promise<Buffer> {
  const selected = captureMedia('image');
  return runPersonal('image',signal,check,async operation=>{
    const checkImage=()=>{
      operation.check();
      if(status.state!=='ready'||!getAIRuntimeStatus().imageAvailable)throw Error('Private image generation unavailable.');
    };
    if(!personalImageEligibility())throw new PersonalRuntimeUnavailableError();
    imagePreparing=status.imageLoaded!==true;
    try{await loadCapability('image',{...operation,checkImage},selected);}
    finally{imagePreparing=false;}
    checkImage();
    if(status.imageLoaded!==true)throw Error('Private image generation unavailable.');
    const value=await operation.dispatch({op:'image',mode:'image',personalRgb:true,prompt,width:512,height:512,steps:4});
    checkImage();
    grants.image?.check();
    if(typeof value.rgb!=='string'||value.rgb.length!==512*512*4)throw Error('Private image result invalid.');
    const pixels=Buffer.from(value.rgb,'base64');
    if(pixels.length!==512*512*3||pixels.toString('base64')!==value.rgb)throw Error('Private image result invalid.');
    return bindMediaResult(pixels, grants.image);
  });
}

async function imageAIRuntime(
  selected: MediaChoice,
  prompt: string,
  outputPath: string,
  options: { width?: number; height?: number; steps?: number; seed?: number } = {},
  signal?: AbortSignal,
  context?: ImageOperationContext,
): Promise<AIRuntimeReply> {
  signal?.throwIfAborted();
  const correlationId = context?.correlationId;
  const operationEpoch = epoch;
  await loadCapability("image", undefined, selected, signal);
  assertOptionalBoundary(operationEpoch);
  signal?.throwIfAborted();
  if (!status.imageAvailable) {
    throw new Error(
      "Image Generation is unavailable: zeroOS has no verified local diffusion runtime for the configured model.",
    );
  }

  let availableImageMemoryBytes: number | undefined;
  if (Math.max(options.width ?? 512, options.height ?? 512) > imageSizes.standardMaxSide) {
    const reading = await (deps.sampleImageMemory ?? sample)();
    assertOptionalBoundary(operationEpoch);
    if (!reading.policy.heavyWorkAllowed) {
      throw new OptionalModelCapacityError(`Image Generation is unavailable at this size. ${reading.policy.reason}`, "image-size");
    }
    const availableGiB = reading.headroomGb - modelLoadReserveGb(reading.policy);
    if (!Number.isFinite(availableGiB) || availableGiB <= 0) {
      throw new OptionalModelCapacityError("Image Generation is unavailable at this size. This computer needs more free memory.", "image-size");
    }
    availableImageMemoryBytes = Math.floor(availableGiB * 1024 ** 3);
    signal?.throwIfAborted();
  }
  assertEpoch(operationEpoch);
  status = { ...status, activeMode: "image" };
  try {
    const reply = await request<AIRuntimeReply>(
      { op: "image", prompt, outputPath, ...options, availableImageMemoryBytes, mode: "image" },
      300_000,
      signal,
      failure => {
        // This owned notification precedes fault-caused invalidation. Deliberate
        // retirement supplies no fault; no post-fault epoch equality is required.
        if (signal?.aborted || !correlationId || !/^[a-f0-9]{64}$/.test(correlationId)) return;
        const event: ImageInferenceFailureEvent = Object.freeze({
          kind: "image_inference_failure", schemaVersion: 1,
          eventId: createHash("sha256").update(correlationId + ":" + failure.operationId).digest("hex"),
          correlationId, at: new Date().toISOString(), source: "LOCAL_IMAGE_RUNTIME",
          capability: "image", outcome: "failed", durationMs: failure.durationMs,
          failureKind: failure.failureKind, termination: failure.termination,
        });
        // append enqueues synchronously. Disk waiting is zero here: the existing
        // audit chain/flush owns the write and retains its failure contract.
        try { void (deps.recordImageFailure ?? lifecycleAudit.append)(event).catch(() => undefined); }
        catch { /* Never replace the inference outcome with evidence failure. */ }
      },
    );
    assertEpoch(operationEpoch);
    grants.image?.check();
    status = withReplyMetrics({
      ...status,
      imageLoaded: true,
      error: undefined,
    }, reply);
    return bindMediaResult(reply, grants.image);
  } catch (error) {
    if (operationEpoch === epoch) status = { ...status, error: error instanceof Error ? error.message : "Generation failed." };
    throw error;
  } finally {
    if (operationEpoch === epoch) status = { ...status, activeMode: undefined };
  }
}

function cancelCurrentGeneration() {
  codingProgress=undefined;
  const mode = channel?.cancel() as AIRuntimeMode | undefined;
  return mode ? { ok: true as const, cancelled: true, mode } : { ok: true as const, cancelled: false, reason: "No active AI generation" };
}
function getAIRuntimeStatus() {
  if (!liveMedia) return status;
  const selected = getSelectedMediaModels();
  // A folder ID can be reused after replacing its weights. The old grant
  // cannot describe the new selection, including after a memory refusal.
  let currentImage = false, sameWorkspace = false;
  if (resident.image) {
    try {
      resident.image.checkWorkspace();
      sameWorkspace = true;
      if (resident.image.id === selected.image?.id) {
        resident.image.check();
        currentImage = true;
      }
    } catch { /* A removed model can still occupy memory. Never disclose another workspace. */ }
  }
  const libraries = {vision:false,image:false};
  if (selected.vision || selected.image) {
    try {
      const python = runtimeDependencies().python;
      if (selected.vision) libraries.vision = supportsInstalledMedia('vision',python,mappedReleaseFolder());
      if (selected.image) libraries.image = supportsInstalledMedia('image',python,mappedReleaseFolder());
    } catch { /* Runtime removed or incomplete. */ }
  }
  return {...status, visionAvailable:selected.vision?.available === true && libraries.vision, imageAvailable:selected.image?.available === true && libraries.image,
    visionModel:selected.vision?.name, imageModel:selected.image?.name, imageProfile:selected.image?.profile,
    // A replacement can be refused before dispatch. Only the worker-confirmed resident counts, never the pending grant.
    previousImageLoaded:status.state === 'ready' && status.imageLoaded === true && sameWorkspace && !currentImage,
    visionLoaded:selected.vision?.available === true && libraries.vision && resident.vision?.id === selected.vision.id && status.visionLoaded === true,
    imageLoaded:selected.image?.available === true && libraries.image && currentImage && status.imageLoaded === true};
}
function getCodingModelIdentity() {
  const pin = codingSnapshot;
  return pin?.epoch === epoch && status.state === 'ready' && status.loaded
    ? { model: status.model, modelPath: pin.path, modelSnapshot: pin.revision, modelFingerprint: pin.fingerprint, workerEpoch: pin.epoch,
      ...(assigned?.locatorKind === 'approved-directory' ? {approvedDirectory:true as const} : {}) } : undefined;
}
async function stopAIRuntime(graceMs = 5_000) {
  const owned = channel;
  invalidate(new Error("MLX runtime stopped"));
  if (!owned) { status = stoppedStatus(); return status; }
  owned.cancel();
  const retirement = owned.retire(new Error("MLX runtime stopped"), Math.max(0, Math.min(graceMs, 5_000)));
  const stoppedEpoch = epoch;
  await retirement;
  // Confirmation can arrive after retire() returned a cached failed attempt.
  // Read the owned channel at the status commit boundary, not that old result.
  if (channel === owned && epoch === stoppedEpoch) status = owned.terminated ? stoppedStatus() : { ...stoppedStatus(), state: "error", error: "MLX worker termination is not confirmed" };
  return status;
}
const queueCapability = scheduled((capability: AIRuntimeCapability, selection: MediaChoice) =>
  loadCapability(capability, undefined, selection));
function scheduledCapabilityLoad(capability: AIRuntimeCapability) {
  return queueCapability(capability, capability === 'image' || capability === 'vision' ? captureMedia(capability) : undefined);
}

function scheduleMedia<A extends unknown[], R>(role: 'vision'|'image', work: (selection: MediaChoice, ...args: A) => Promise<R>) {
  const queued = scheduled(work);
  return (...args: A) => queued(captureMedia(role), ...args);
}
const scheduledImageAIRuntime = scheduleMedia('image', imageAIRuntime);
return {
  startAIRuntime: scheduled(startAIRuntime), loadAIRuntime: scheduled(() => loadAIRuntime()),
  loadCapability: (capability: AIRuntimeCapability) => capability === "image"
    ? trackImageWork(() => scheduledCapabilityLoad(capability)) : scheduledCapabilityLoad(capability),
  unloadCapability: scheduled(unloadCapability),
  chatPersonalAIRuntime, personalImageAIRuntime, personalImageEligibility, personalImageEngineState,
  chatAIRuntime: macChatAIRuntime, chatCallerAIRuntime:scheduled(chatCallerAIRuntime),
  countPromptTokens: (...args: Parameters<typeof countPromptTokens>) =>
    (canCountBesideBatch() ? countPromptTokens : scheduledPromptCount)(...args),
  countCallerPromptTokens: (...args: Parameters<typeof countCallerPromptTokens>) =>
    (canCountBesideBatch() ? countCallerPromptTokens : scheduledCallerCount)(...args),
  visionAIRuntime: scheduleMedia('vision', visionAIRuntime),
  imageAIRuntime: (...args: Parameters<typeof scheduledImageAIRuntime>) => trackImageWork(() => scheduledImageAIRuntime(...args)),
  setImageIdleUnloadEnabled, reserveImagePreparation,
  cancelCurrentGeneration, getAIRuntimeStatus, getCodingModelIdentity, stopAIRuntime, openCodingPromptCache,
};
}
const runtime = createAIRuntime({
  readImageIdleUnloadEnabled: async () => (await getRuntimePreferences()).imageIdleUnloadEnabled,
});
onRuntimePreferencesChanged(({ imageIdleUnloadEnabled }) => runtime.setImageIdleUnloadEnabled(imageIdleUnloadEnabled));
export const { reserveImagePreparation, startAIRuntime, loadAIRuntime, loadCapability, unloadCapability, chatAIRuntime, chatPersonalAIRuntime, personalImageAIRuntime, personalImageEligibility, personalImageEngineState, chatCallerAIRuntime, countPromptTokens, countCallerPromptTokens, visionAIRuntime, imageAIRuntime, cancelCurrentGeneration, getAIRuntimeStatus, getCodingModelIdentity, stopAIRuntime, openCodingPromptCache } = runtime;
