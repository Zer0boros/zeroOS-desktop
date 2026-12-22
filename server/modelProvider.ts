import {PromptFilterBlocked} from './promptFilterFeedback.js';
import {PERSONAL_REPLY_LIMITS,PersonalRuntimeUnavailableError,isFinishedCompletionReason,personalVisibleText} from '../shared/contracts/personalReply.js';
import { callerObject, callerRequire, parseBenchPromptCache, parseCallerSeed, parseCallerSelection, parseCodingPromptCacheId, type BenchPromptCache, type CallerSelection, type CodingPromptCacheLease } from './callerContracts.js';
import type { CallerProviderHooks } from './mlxRuntime.js';
import * as mlxRuntime from "./mlxRuntime.js";
import type {
  AIRuntimeCapability,
  AIRuntimeMessage,
  AIRuntimeMode,
  AIRuntimeReply,
  AIRuntimeStatus,
} from "./mlxRuntime.js";
import type { VisionImage } from "./vision.js";

/** Capabilities the local provider can describe to the Supervisor/UI. */
export type ProviderCapability = AIRuntimeCapability | "chat"; // RB3 r5 A5: no video capability

export type ModelRuntime = {
  startAIRuntime: typeof mlxRuntime.startAIRuntime;
  loadAIRuntime: typeof mlxRuntime.loadAIRuntime;
  loadCapability: typeof mlxRuntime.loadCapability;
  unloadCapability: typeof mlxRuntime.unloadCapability;
  chatAIRuntime: typeof mlxRuntime.chatAIRuntime;
  chatPersonalAIRuntime?: typeof mlxRuntime.chatPersonalAIRuntime;
  chatCallerAIRuntime?: typeof mlxRuntime.chatCallerAIRuntime;
  countPromptTokens: typeof mlxRuntime.countPromptTokens;
  countCallerPromptTokens?: typeof mlxRuntime.countCallerPromptTokens;
  visionAIRuntime: typeof mlxRuntime.visionAIRuntime;
  imageAIRuntime: typeof mlxRuntime.imageAIRuntime;
  cancelCurrentGeneration: typeof mlxRuntime.cancelCurrentGeneration;
  getAIRuntimeStatus: typeof mlxRuntime.getAIRuntimeStatus;
  getCodingModelIdentity?: typeof mlxRuntime.getCodingModelIdentity;
  stopAIRuntime: typeof mlxRuntime.stopAIRuntime;
  openCodingPromptCache?: typeof mlxRuntime.openCodingPromptCache;
};

export type CallerProviderReply = AIRuntimeReply & { provider: string };

export type ModelProvider = {
  readonly id: string;
  supportsStructuredCaller?(): boolean;
  getCodingModelIdentity?(): ReturnType<typeof mlxRuntime.getCodingModelIdentity>;
  openCodingPromptCache?(): CodingPromptCacheLease | undefined;
  /** live-typing-1: `onPreview` receives the reply's visible text so far (phone replies without Knowledge only). */
  personalText?(messages:AIRuntimeMessage[],signal:AbortSignal,check:()=>void,phase?:import('../shared/contracts/personalReply.js').PersonalPhase,onPreview?:import('../shared/contracts/publicPreview.js').PreviewSink):Promise<AIRuntimeReply>;
  generateCaller?(messages:AIRuntimeMessage[],selection:CallerSelection,signal:AbortSignal|undefined,hooks:CallerProviderHooks):Promise<CallerProviderReply>;
  countCallerTokens?(messages:AIRuntimeMessage[],selection:CallerSelection,signal?:AbortSignal):ReturnType<ModelRuntime["countPromptTokens"]>;
  status(): AIRuntimeStatus;
  supports(capability: ProviderCapability): boolean;
  start(): ReturnType<ModelRuntime["startAIRuntime"]>;
  load(): ReturnType<ModelRuntime["loadAIRuntime"]>;
  loadCapability(capability: AIRuntimeCapability): ReturnType<ModelRuntime["loadCapability"]>;
  unloadCapability(capability: AIRuntimeCapability): ReturnType<ModelRuntime["unloadCapability"]>;
  supportsPublicPreview?(mode: AIRuntimeMode): boolean;
  chat(
    messages: AIRuntimeMessage[],
    maxTokens?: number,
    mode?: AIRuntimeMode,
    thinkingBudget?: number,
    requireContextAdmission?: boolean,
    signal?: AbortSignal,
    onPreview?: import('../shared/contracts/publicPreview.js').PreviewSink,
    inspectHealthWire?: (wire: string) => void,
    beforeHealthDispatch?: () => Promise<void>,
    contextAdmission?: { beforeDispatch: () => Promise<void>; settled: () => void },
    batchAdmission?: import('./mlxRuntime.js').ChatBatchAdmission,
  ): ReturnType<ModelRuntime["chatAIRuntime"]>;
  countTokens(
    messages: AIRuntimeMessage[],
    mode?: AIRuntimeMode,
  ): ReturnType<ModelRuntime["countPromptTokens"]>;
  vision(
    messages: AIRuntimeMessage[],
    images: VisionImage[],
    maxTokens?: number,
    signal?: AbortSignal,
  ): ReturnType<ModelRuntime["visionAIRuntime"]>;
  image(
    prompt: string,
    outputPath: string,
    options?: { width?: number; height?: number; steps?: number; seed?: number },
    signal?: AbortSignal,
    context?: mlxRuntime.ImageOperationContext,
  ): ReturnType<ModelRuntime["imageAIRuntime"]>;
  cancel(): ReturnType<ModelRuntime["cancelCurrentGeneration"]>;
  stop(graceMs?: number): ReturnType<ModelRuntime["stopAIRuntime"]>;
};

/** A controlled provider failure; authority remains with the Supervisor. */
export class ModelProviderError extends Error {
  readonly code = "ZEROOS-MODEL-PROVIDER-001";
  readonly capability?: ProviderCapability;
  readonly cause?: unknown;
  cancelled?: boolean;
  workerRetired?: boolean;
  notStarted?: boolean;

  constructor(message: string, capability?: ProviderCapability, cause?: unknown) {
    super(message);
    this.name = "ModelProviderError";
    this.capability = capability;
    this.cause = cause;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Local model provider failed.";
}

async function guarded<T>(
  id: string,
  capability: ProviderCapability | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if(error instanceof PersonalRuntimeUnavailableError||error instanceof PromptFilterBlocked)throw error;
    const wrapped = new ModelProviderError(
      `${id} provider failed${capability ? ` for ${capability}` : ""}: ${errorMessage(error)}`,
      capability,
      error,
    );
    if (error instanceof Error && (error as Error & { cancelled?: boolean }).cancelled === true) {
      wrapped.cancelled = true;
    }
    if(error instanceof Error){for(const key of ['workerRetired','notStarted'] as const)if((error as Error & {workerRetired?:boolean;notStarted?:boolean})[key]===true)wrapped[key]=true;}
    throw wrapped;
  }
}


/** Local chat adapter checks exactly the caller's public request and
 * configured generation settings; worker correlation remains transport-owned. */
export function verifyCallerWire(wire:string,messages:unknown,selection:import('./callerContracts.js').CallerSelection,responseSchema?:Record<string,unknown>,seed?:number,benchPromptCache?:BenchPromptCache,codingPromptCacheId?:string){
 const value=JSON.parse(wire) as Record<string,unknown>;
 callerObject(value,['op','messages','maxTokens','mode','requireContextAdmission','temperature','protocol','id','callerResponseFormat',...(responseSchema ? ['callerResponseSchema'] : []),...(seed!==undefined ? ['seed'] : []),...(benchPromptCache ? ['benchPromptCache'] : []),...(codingPromptCacheId ? ['codingPromptCacheId'] : [])]);
 if(responseSchema)callerRequire(JSON.stringify(value.callerResponseSchema)===JSON.stringify(responseSchema),'WIRE_SCHEMA');
 if(seed!==undefined)callerRequire(value.seed===parseCallerSeed(seed),'WIRE_SEED');
 if(benchPromptCache)callerRequire(JSON.stringify(parseBenchPromptCache(value.benchPromptCache))===JSON.stringify(benchPromptCache),'WIRE_BENCH_CACHE');
 if(codingPromptCacheId)callerRequire(parseCodingPromptCacheId(value.codingPromptCacheId)===codingPromptCacheId,'WIRE_CODING_CACHE');
 callerRequire(value.op==='chat'&&value.callerResponseFormat==='json-object'&&value.protocol===1&&typeof value.id==='string'&&value.id.length>0&&value.requireContextAdmission===true&&value.maxTokens===selection.maxTokens&&value.mode===selection.mode&&value.temperature===selection.temperature&&JSON.stringify(value.messages)===JSON.stringify(messages),'WIRE_SELECTION');
}

export function createModelProvider(runtime: ModelRuntime, id = "local-mlx"): ModelProvider {
  return {
    id,
    supportsStructuredCaller: () => typeof runtime.chatCallerAIRuntime === "function",
    getCodingModelIdentity: () => runtime.getCodingModelIdentity?.(),
    openCodingPromptCache: () => runtime.openCodingPromptCache?.(),
    generateCaller: (messages,raw,signal,hooks)=>guarded(id,undefined,async()=>{
      const selection=parseCallerSelection(raw);if(signal?.aborted)throw Object.assign(new Error('Caller cancelled before runtime admission',{cause:signal.reason}),{cancelled:true});const status=runtime.getAIRuntimeStatus();
      if(selection.provider!==id||selection.model!==status.model||selection.runtime!==status.runtime||!status.loaded||status.state!=="ready"||!runtime.chatCallerAIRuntime)throw new Error("Caller selection unavailable");
      const seed=hooks.seed===undefined?undefined:parseCallerSeed(hooks.seed);
      const benchPromptCache=hooks.benchPromptCache===undefined?undefined:parseBenchPromptCache(hooks.benchPromptCache);
      if(benchPromptCache)callerRequire(selection.mode==='coding'&&seed!==undefined,'BENCH_CACHE_CALL');
      const cacheId=hooks.codingPromptCacheId===undefined?undefined:parseCodingPromptCacheId(hooks.codingPromptCacheId);
      if(cacheId)callerRequire(selection.mode==='coding'&&!benchPromptCache,'PRODUCT_CACHE_CALL');
      const reply=await runtime.chatCallerAIRuntime(messages,selection,signal,{...hooks,inspectWire:wire=>{verifyCallerWire(wire,messages,selection,hooks.responseSchema,seed,benchPromptCache,cacheId);hooks.inspectWire(wire);}});
      if(reply.model!==selection.model||reply.runtime!==selection.runtime||reply.mode!==selection.mode||reply.callerResponseFormat!=='json-object')throw new Error("Caller response selection unavailable");
      if(seed!==undefined&&(reply.seed!==seed||reply.temperature!==selection.temperature))throw new Error("Caller response seed unavailable");return {...reply,provider:id};
    }),
    countCallerTokens: (messages,raw,signal)=>guarded(id,undefined,async()=>{
      const selection=parseCallerSelection(raw);if(signal?.aborted)throw Object.assign(new Error('Caller cancelled before runtime admission',{cause:signal.reason}),{cancelled:true});const status=runtime.getAIRuntimeStatus();
      if(selection.provider!==id||selection.model!==status.model||selection.runtime!==status.runtime||!status.loaded||status.state!=="ready"||!runtime.countCallerPromptTokens)throw new Error("Caller selection unavailable");
      return runtime.countCallerPromptTokens(messages,selection,signal);
    }),
    personalText:(messages,signal,check,phase,onPreview)=>guarded(id,'chat',async()=>{
      signal.throwIfAborted();check();const current=runtime.getAIRuntimeStatus();
      if(current.runtime!=='mlx-lm'||!runtime.chatPersonalAIRuntime)throw new PersonalRuntimeUnavailableError();
      const reply=await runtime.chatPersonalAIRuntime(messages,current.model,signal,check,phase,onPreview);check();
      if(reply.model!==current.model||reply.runtime!=='mlx-lm'||reply.mode!=='chat'||typeof reply.text!=='string')throw Error('Personal reply unavailable.');
      if(!isFinishedCompletionReason(reply.completionReason))throw Error('Personal completion unconfirmed.');
      const text=personalVisibleText(reply.text);
      if(text===undefined)throw Error('No safe final answer.');
      if(!text||text.length>PERSONAL_REPLY_LIMITS.maxOutputChars||text.includes('\0')||Buffer.from(text,'utf8').toString('utf8')!==text)throw Error('No safe final answer.');
      return {...reply,text};
    }),
    status: () => runtime.getAIRuntimeStatus(),
    supports: (capability) => {
      const current = runtime.getAIRuntimeStatus();
      switch (capability) {
        case "chat":
        case "coding":
          return true;
        case "reasoning":
          return current.reasoningAvailable;
        case "vision":
          return current.visionAvailable;
        case "image":
          return current.imageAvailable;
      }
    },
    start: () => guarded(id, undefined, () => runtime.startAIRuntime()),
    load: () => guarded(id, undefined, () => runtime.loadAIRuntime()),
    loadCapability: (capability) => guarded(id, capability, () => runtime.loadCapability(capability)),
    unloadCapability: (capability) => guarded(id, capability, () => runtime.unloadCapability(capability)),
    // server-fix-1120 web typing: Mac Chat only. Its preview comes from the worker's progress frames (visible text through
    // the final think rule, preview_disabled), not from a raw public decoder. Reasoning, Coding and Vision stay off.
    supportsPublicPreview: (mode) => mode === "chat",
    chat: (messages, maxTokens, mode, thinkingBudget, requireContextAdmission, signal, onPreview, inspectHealthWire, beforeHealthDispatch, contextAdmission, batchAdmission) =>
      guarded(id, mode, () => runtime.chatAIRuntime(messages, maxTokens, mode, thinkingBudget, requireContextAdmission, signal, onPreview, inspectHealthWire, beforeHealthDispatch, contextAdmission, batchAdmission)),
    countTokens: (messages, mode) => guarded(id, mode, () => runtime.countPromptTokens(messages, mode)),
    vision: (messages, images, maxTokens, signal) =>
      guarded(id, "vision", () => runtime.visionAIRuntime(messages, images, maxTokens, signal)),
    image: (prompt, outputPath, options, signal, context) =>
      guarded(id, "image", () => runtime.imageAIRuntime(prompt, outputPath, options, signal, context)),
    cancel: () => runtime.cancelCurrentGeneration(),
    stop: (graceMs) => guarded(id, undefined, () => runtime.stopAIRuntime(graceMs)),
  };
}

/** The current working provider. Its implementation remains the existing MLX runtime. */
export const localMlxProvider = createModelProvider(mlxRuntime);

export type { AIRuntimeCapability, AIRuntimeMessage, AIRuntimeMode, AIRuntimeReply, AIRuntimeStatus };
