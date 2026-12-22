import {tokenUsage} from './tokenUsage.js';
import type {PrivateTransportResource} from './privateTransport.js';
import {requiredIdentityBinding} from './identitySelection.js';
import {nativeEffects,effectDescriptor,effectPathIdentity,type EffectConfirmation} from './nativeEffects.js';
import { availabilityLabel, parseRuntimeAvailability, parseRuntimeAvailabilityV2, runtimeAvailabilityPresentation, unobservedModelReadiness,
  type RuntimeAvailability, type RuntimeAvailabilityV2 } from '../shared/contracts/runtimeAvailability.js';
import { closeAgentSessionAdmission, flushAgentSessions } from './agentSessions.js';
import { startPurgeMaintenance, closePurgeMaintenance } from './purgeMaintenance.js';
import { recoverProjectArchive } from "./projectArchiveTransition.js";
import { validateLifecycleIntegrity } from "./lifecycleIntegrity.js";
import * as integrityCache from "./integrityCache.js";
import {createHealthAdmissionGate} from './healthAdmission.js';
import { ordinaryOperations } from "./ordinaryOperations.js";
import * as semanticRecall from "./semanticRecall.js";
import { bioVault } from "./biovault.js";
import { assets } from "./assets.js";
import { appleHealth } from "./appleHealth.js";
import os from "node:os";

import { readConfig } from "./config.js";
import * as dataRoot from "./dataRoot.js";
import * as conversations from "./conversations.js";
import * as memory from "./memory.js";
import * as continuity from "./continuity.js";
import { localMlxProvider, type AIRuntimeCapability } from "./modelProvider.js";
import { codingOmlxDoctor, stopCodingOmlx, sweepStaleOmlxState } from "./omlx/runtime.js";
import * as stateIntegrity from "./stateIntegrity.js";
import * as ramPolice from "./ramPolice.js";
import * as knowledge from "./knowledge.js";
import * as permissions from "./permissions.js";
import * as deploymentGate from "./deploymentGate.js";
import { projects } from "./projects.js";
import { lifecycleAudit, lifecycleAuditPath, type LifecycleAuditAction, type LifecycleAuditCapability } from "./lifecycleAudit.js";
import { storageTelemetry } from "./storageTelemetry.js";
import { registerHostRunState } from "./hostRunState.js";
import { runRuntimePreflight, RuntimePreflightError, preflightLogLine, startupFailureClass, type InterpreterLogToken, type RuntimePreflightDeps } from "./runtimePreflight.js";

export type SupervisorLifecycle =
  | "off"
  | "starting"
  | "ready"
  | "active"
  | "stopping"
  | "startup_failed"
  | "recovery";

export type SupervisorStageState =
  | "pending"
  | "running"
  | "ready"
  | "optional"
  | "waiting"
  | "failed";

export type SupervisorStage = {
  name: string;
  state: SupervisorStageState;
  message: string;
};

export type RecoveryState = "idle" | "required" | "running" | "failed" | "complete";

export type RecoveryEvent = {
  at: string;
  message: string;
};

export type RecoveryStatus = {
  state: RecoveryState;
  reason: string;
  progress: number;
  checks: SupervisorStage[];
  events: RecoveryEvent[];
};

export const BOOT_STAGES = [
  "Supervisor",
  "System",
  "Critical storage",
  "State integrity",
  "Security",
  "Core services",
  "RAM Police",
  "AI runtime",
  "Main Assistant",
  "Reasoning",
] as const;

export const STOP_STAGES = [
  "GATE · Stop new work",
  "DRAIN · Park active tasks",
  "DRAIN · Save state",
  "RELEASE · Flush writes",
  "RELEASE · Close services",
  "RELEASE · Unload models",
  "SEAL · Mark clean shutdown",
] as const;

export const RECOVERY_STAGES = [
  "Runtime safety",
  "Critical storage",
  "BioVault import ownership",
  "Conversation integrity",
  "Memory + continuity + knowledge integrity",
  "Lifecycle marker",
] as const;

export type SupervisorStatus = {
  lifecycle: SupervisorLifecycle;
  shutdownCompletedAt: string | null;
  message: string;
  bootIndex: number;
  stopIndex: number;
  bootStages: SupervisorStage[];
  stopStages: SupervisorStage[];
  runtime: ReturnType<typeof localMlxProvider.status>;
  codingInference: ReturnType<typeof codingOmlxDoctor>;
  acceptingAIRequests: boolean;
  recovery: RecoveryStatus;
  sessionMarkerPath: string;
  recoveryLogPath: string;
  lifecycleAuditPath: string;
  /** M5: present only with a phone link; 'ready' only after the child READY frame. */
  phoneLink?: 'configured' | 'starting' | 'ready' | 'failed';
};

class RecoveryRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecoveryRequiredError";
  }
}

let lifecycle: SupervisorLifecycle = "off";
let message = "zeroOS is off";
let bootIndex = -1;
let stopIndex = -1;
let bootStages = makeStages(BOOT_STAGES);
let stopStages = makeStages(STOP_STAGES);
let bootRun: Promise<void> | null = null;
let stopRun: Promise<void> | null = null;
let recoveryRun: Promise<void> | null = null;
let activeAIRequests = 0;
let modelControlRun: Promise<unknown> = Promise.resolve();
let shutdownCompletedAt: string | null = null;
let recovery: RecoveryStatus = makeRecovery();
/** RB3 #1: recovery entered from a Start resumes that Start after a successful Recover (no second Start). */
let recoveryResumesStart = false;
/** Test/diagnostic view: a successful Recover will continue a Start the user asked for. */
export function pendingStartAfterRecovery() { return recoveryResumesStart; }
let restartRun: Promise<void> | null = null;

function makeStages(names: readonly string[]): SupervisorStage[] {
  return names.map((name) => ({ name, state: "pending", message: "Waiting" }));
}

function makeRecovery(reason = ""): RecoveryStatus {
  return {
    state: reason ? "required" : "idle",
    reason,
    progress: 0,
    checks: makeStages(RECOVERY_STAGES),
    events: reason
      ? [{ at: new Date().toISOString(), message: `Recovery required · ${reason}` }]
      : [],
  };
}

async function addRecoveryEvent(messageText: string) {
  const event = { at: new Date().toISOString(), message: messageText };
  recovery.events = [...recovery.events, event].slice(-40);
  await stateIntegrity.appendRecoveryLog(messageText).catch(() => undefined);
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

export function status(): SupervisorStatus {
  return {
    lifecycle,
    shutdownCompletedAt,
    message: settledMessage(),
    bootIndex,
    stopIndex,
    bootStages,
    stopStages,
    runtime: localMlxProvider.status(),
    codingInference: codingOmlxDoctor(),
    acceptingAIRequests: lifecycle === "ready" || lifecycle === "active",
    recovery,
    sessionMarkerPath: stateIntegrity.sessionMarkerPath(),
    recoveryLogPath: stateIntegrity.recoveryLogPath(),
    lifecycleAuditPath: lifecycleAuditPath(), // RB3 phone: the selected (bound) directory, like sessionMarkerPath/recoveryLogPath
    ...(phoneLinkReadiness()?{phoneLink:phoneLinkReadiness()}:{}),
  };
}

/** One synchronous observation of the existing owners; no async read can mix
 * runtime generations. Coding uses the SAME canonical main-model slot (also
 * exposed by models.handleControl); display labels never decide that identity. */
export function runtimeAvailability(): RuntimeAvailability {
  const current = status(), main = current.runtime, coding = main;
  return parseRuntimeAvailability({
    schemaVersion: 1, lifecycle: current.lifecycle, acceptingAIRequests: current.acceptingAIRequests,
    runtime: {
      state: main.state, loaded: main.loaded, codingLoaded: coding.loaded,
      codingMatchesModel: coding === main,
      visionLoaded: main.visionLoaded ?? null, imageLoaded: main.imageLoaded ?? null,
      imageAvailable: main.imageAvailable === undefined ? null : main.imageAvailable,
      model: availabilityLabel(main.model), runtime: availabilityLabel(main.runtime),
      provider: availabilityLabel(localMlxProvider.id), codingModel: availabilityLabel(coding.model),
    },
  });
}

export async function runtimeAvailabilityV2(): Promise<RuntimeAvailabilityV2> {
  const generation = bootStages;
  const observe = modelSelectionLifecycle?.observeTextReadiness;
  let media: Awaited<ReturnType<typeof import('./roleModels.js').observeMediaReadiness>> | undefined;
  let observation: Awaited<ReturnType<NonNullable<typeof observe>>> | undefined;
  if (observe && canAcceptAIRequests() && !rootTransitionInProgress) {
    // OFF observations must stay memory-only during an exclusive root reservation.
    // The running model read pins the data root for exactly its asynchronous work.
    const release = dataRoot.acquireDataRootMutation();
    if (release) try {
      [observation,media] = await Promise.all([observe(), modelSelectionLifecycle?.observeMediaReadiness?.()]);
    } finally { release(); }
  }
  const accepting = canAcceptAIRequests() && !rootTransitionInProgress;
  const text = generation === bootStages && accepting ? observation : undefined;
  const unknown = unobservedModelReadiness;
  return parseRuntimeAvailabilityV2({
    schemaVersion: 2, service: {lifecycle, admission: accepting ? 'open' : 'closed'},
    chat: text?.chat ?? unknown, coding: text?.coding ?? unknown, research: text?.research ?? unknown,
    reasoning: text?.reasoning ?? 'unknown', codingSharesChat: text?.codingSharesChat ?? null,
    vision: text && media ? media.vision : unknown, image: text && media ? media.image : unknown, tester: modelTesterReserved ? 'active' : accepting ? 'idle' : 'unavailable',
  });
}

export async function contentRuntimeAvailability(): Promise<RuntimeAvailability> {
  if (!modelSelectionLifecycle?.observeTextReadiness) return runtimeAvailability();
  const view = await runtimeAvailabilityV2();
  const lifecycle = view.service.lifecycle;
  const loaded = view.chat.readiness === 'ready', codingLoaded = view.coding.readiness === 'ready';
  return parseRuntimeAvailability({
    schemaVersion: 1, lifecycle, acceptingAIRequests: loaded,
    runtime: {...runtimeAvailabilityPresentation(view), loaded, codingLoaded, provider: loaded ? 'local-mlx' : null},
  });
}

export function legacyBootstrapStatus() {
  const state =
    lifecycle === "off"
      ? "idle"
      : lifecycle === "starting"
        ? "running"
        : lifecycle === "ready" || lifecycle === "active"
          ? "ready"
          : "failed";

  return {
    state,
    completedIndex: bootIndex,
    complete: lifecycle === "ready" || lifecycle === "active",
    stage:
      lifecycle === "ready" || lifecycle === "active"
        ? "Ready"
        : BOOT_STAGES[Math.max(0, Math.min(bootIndex + 1, BOOT_STAGES.length - 1))],
    message,
    stages: bootStages,
  };
}

type PreflightStop = Awaited<ReturnType<typeof stateIntegrity.preparePreflightStop>>;
let failedPreflightStop: PreflightStop;

export function start() {
  if (rootTransitionInProgress) return status();
  if (lifecycle === "starting" || lifecycle === "ready" || lifecycle === "active") {
    return status();
  }

  if (lifecycle === "stopping" || lifecycle === "recovery") {
    return status();
  }

  ordinaryOperations.close();
  closePurgeMaintenance();
  storageTelemetry.close();
  ramPolice.stopMonitor();
  failedPreflightStop = undefined;
  shutdownCompletedAt = null;
  lifecycle = "starting";
  message = "Starting zeroOS";
  bootIndex = -1;
  stopIndex = -1;
  bootStages = makeStages(BOOT_STAGES);
  stopStages = makeStages(STOP_STAGES);

  bootRun = runBoot().finally(() => {
    bootRun = null;
  });

  return status();
}

let privateAccess:PrivateTransportResource|undefined;
export function bindPrivateAccess(resource:PrivateTransportResource){
 if(privateAccess)throw Error('Private access already has a lifecycle owner.');privateAccess=resource;
 resource.onFailure?.(reason=>{
  if(reason==='p3-unavailable'){if(message!==P3_UNAVAILABLE_LINE)messageBeforeP3Failure=message;message=P3_UNAVAILABLE_LINE;}
  else{messageBeforeP3Failure=null;message='Private transport failed; use Stop to verify retirement before a fresh preview.';}
 });
}
/** 69169 lane-3 FU: the phone-link failure line is not left behind once the link is READY again (a successful
 *  Restart builds a fresh generation without any Supervisor transition). Only that exact line is ever restored, and
 *  only to the message it replaced; any later lifecycle message wins as before. */
const P3_UNAVAILABLE_LINE="Phone connection isn't working. Contact your Admin.";
let messageBeforeP3Failure:string|null=null;
function settledMessage(){
 if(message===P3_UNAVAILABLE_LINE&&messageBeforeP3Failure!==null&&phoneLinkReadiness()==='ready'){message=messageBeforeP3Failure;messageBeforeP3Failure=null;}
 return message;
}
/** Legacy services-only preview management is an OFF session, even before provisioning.
 * Old dirt remains available to the existing explicit recovery path, never adopted here. */
/** M5: truthful phone link state for status and invite gating. Only the child READY frame makes it 'ready'. */
export function phoneLinkReadiness():'configured'|'starting'|'ready'|'failed'|undefined{
 try{return privateAccess?.readiness?.();}catch{return 'failed';}
}
export async function preparePreviewManagementSession(preview: {kind?:'access';assertCurrent:()=>void;personalReplies?:boolean}|null) {
 // RB3 phone phase 1: the installed production build keeps its own startup; only the disposable preview gets this OFF session.
 if(!preview||preview.kind==='access')return;
 if(lifecycle!=='off'||rootTransitionInProgress||bootRun||stopRun||recoveryRun||restartRun)throw Error('Preview management requires settled OFF.');
 preview.assertCurrent();
 // Reply packages boot the model first. No OFF root operation has been admitted here.
 // Keep prior-session inspection/recovery entirely in the existing model boot.
 if(preview.personalReplies===true)return;
 const previous=await stateIntegrity.inspectPreviousSession();
 preview.assertCurrent();
 if(previous.requiresRecovery)return;
 const lease=ordinaryOperations.acquire();if(!lease)throw Error('Preview management admission is closed.');
 try {await lease.prepare();preview.assertCurrent();}finally{lease.release();}
}

/** Explicit host-approved resource invocation. Never model Start or automatic activation. */
export async function startPrivateAccess(check:()=>void=()=>{},personalReplies=false){
 const validate=()=>{
  if(!privateAccess||(personalReplies?!canAcceptAIRequests():lifecycle!=='off')||rootTransitionInProgress||bootRun||stopRun||recoveryRun||restartRun)throw Error(personalReplies?'Private reply access requires a settled model-ready preview.':'Private access requires a settled OFF preview.');
  check();
 };
 validate();
 const lease=ordinaryOperations.acquire();if(!lease)throw Error('Private access admission is closed.');
 try{await lease.prepare();validate();await privateAccess!.start();}finally{lease.release();}
}

export function stop() {
  if (rootTransitionInProgress) return status();
  if (lifecycle === "off" && !ordinaryOperations.hasWork() && !stateIntegrity.hasUnsealedCurrentSession()) return status();
  if (lifecycle === "stopping" || stopRun || recoveryRun) return status();

  const originalRecoveryReason = lifecycle === "recovery" ? recovery.reason : "";
  recoveryResumesStart = false;
  ordinaryOperations.close();
  // Close transport admission now; the existing core-service stop stage awaits retirement.
  void privateAccess?.stop().catch(()=>{});
  closePurgeMaintenance();
  storageTelemetry.close();
  ramPolice.stopMonitor();
  lifecycle = "stopping";
  semanticRecall.closeSemanticAdmission();
  message = "Stopping zeroOS";
  stopIndex = -1;
  stopStages = makeStages(STOP_STAGES);

  stopRun = runStop(originalRecoveryReason).finally(() => {
    stopRun = null;
  });

  return status();
}

/**
 * Restart is one serialized Supervisor lifecycle operation. It reuses the
 * normal clean stop and boot paths so markers, drains and runtime release are
 * handled exactly as they are for an owner-requested shutdown/start.
 */
export async function restart() {
  if (restartRun) {
    await restartRun;
    return status();
  }
  if (lifecycle !== "ready" && lifecycle !== "active") {
    throw new Error(`Restart is available only while zeroOS is running (current state: ${lifecycle}).`);
  }

  restartRun = (async () => {
    stop();
    await stopRun;
    if (status().lifecycle !== "off") throw new Error(`Restart stopped at ${status().lifecycle}.`);
    start();
    await bootRun;
  })().finally(() => {
    restartRun = null;
  });

  await restartRun;
  return status();
}

export async function recover(confirmEffect?:EffectConfirmation) {
  if(rootTransitionInProgress||lifecycle!=="recovery"||recoveryRun)return status();
  const selectedRecovery=recovery,reason=recovery.reason;
  message="Recovery requires confirmation on this Mac";
  recoveryRun=(async()=>{
    try {
      const describe=async()=>{const config=await readConfig();
        if(lifecycle!=="recovery"||recovery!==selectedRecovery||recovery.reason!==reason)throw Error('Recovery target changed.');
        return effectDescriptor('lifecycle.recover',config.dataRoot,
          `Run existing recovery checks and repairs: ${reason}. ${recoveryResumesStart?'Success then continues the Start you asked for.':'Success returns zeroOS to OFF, not READY.'}`,
          {root:await effectPathIdentity(config.dataRoot),reason,stages:RECOVERY_STAGES});
      };
      const permit=await nativeEffects.confirm(await describe(),confirmEffect);
      // Drain includes existing persistent flushes, so approval precedes drain too.
      permit.consume(await describe());
      ordinaryOperations.close();closePurgeMaintenance();storageTelemetry.close();ramPolice.stopMonitor();
      recovery.state="running";recovery.progress=0;recovery.checks=makeStages(RECOVERY_STAGES);
      message="Recovery checks running";
      await runRecovery();
    } catch(error) {
      if(lifecycle==="recovery"&&recovery===selectedRecovery){
        recovery.state="required";
        message=error instanceof Error?error.message:'Recovery confirmation refused.';
      }
    }
  })().finally(()=>{recoveryRun=null;});
  await recoveryRun;
  return status();
}

type StartupChat = import("./roleModels.js").StartupChat;
type BootModel = { signal: AbortSignal; chat?: StartupChat };

type CheckSavedChat = (model?:Pick<import('./modelLibrary.js').ApprovedLocalModel,'id'|'modelFingerprint'>)=>void;
type ModelSelectionLifecycle = {
  prepareStartupChat?(signal: AbortSignal, checkSelection?:CheckSavedChat): Promise<StartupChat>;
  observeTextReadiness?(): Promise<import('./roleModels.js').TextReadiness>;
  observeMediaReadiness?: typeof import('./roleModels.js').observeMediaReadiness;
  stopWorkers(): Promise<void>;
  cancelTester(): Promise<void>;
  recoverTester(): Promise<void>;
};
let modelSelectionLifecycle: ModelSelectionLifecycle | undefined;

export function bindModelSelectionLifecycle(hooks: ModelSelectionLifecycle) {
  if (modelSelectionLifecycle) throw new Error('Model selection lifecycle was already configured.');
  modelSelectionLifecycle = hooks;
}

let modelTesterReserved = false;
let setupController: AbortController | undefined;

export function firstRunServiceEpoch(): object | null {
  return (lifecycle === 'ready' || lifecycle === 'active') && !rootTransitionInProgress &&
    !stopRun && !restartRun && !recoveryRun ? bootStages : null;
}

export async function withFirstRunTransition(apply: (epoch:object, guard:()=>void)=>Promise<CheckSavedChat>):Promise<{chat:'ready'|'cold'|'unknown'; reason?:Extract<StartupChat, {kind:'waiting'}>['reasonCode']}> {
  const epoch = firstRunServiceEpoch();
  if (!epoch || activeAIRequests || !canAcceptAIRequests()) throw new Error('Model setup is busy.');
  const release = dataRoot.acquireDataRootMutation();
  if (!release) throw new Error('Model setup is busy.');
  const controller = new AbortController();
  const check = () => {
    controller.signal.throwIfAborted();
    if (epoch !== firstRunServiceEpoch() || setupController !== controller) throw new Error('Model setup changed.');
  };
  if (!beginAIRequest('Model setup')) { release(); throw new Error('Model setup is busy.'); }
  setupController = controller;
  try {
    const checkSaved = await apply(epoch,check);
    checkSaved();
    try {
      const observed = await modelSelectionLifecycle?.prepareStartupChat?.(controller.signal,checkSaved);
      checkSaved();
      if (observed?.kind === 'waiting') return {chat:'cold',...(observed.reasonCode ? {reason:observed.reasonCode} : {})};
      return {chat:observed?.kind === 'loaded' ? 'ready' : 'unknown'};
    } catch {
      checkSaved();
      return {chat:'unknown'};
    }
  } finally {
    setupController = undefined;
    release();
    endAIRequest();
  }
}

export function canAcceptAIRequests() {
  return !modelTesterReserved && !setupController && (lifecycle === "ready" || lifecycle === "active");
}

export function reserveModelTester() {
  if (activeAIRequests || !beginAIRequest('Model Tester')) {
    throw new Error('Wait for the current work to finish before starting Model Tester.');
  }
  modelTesterReserved = true;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    modelTesterReserved = false;
    endAIRequest();
  };
}

let rootTransitionInProgress = false;
let rootTransitionDone: Promise<void> | null = null;
/** Prospective host config uses the existing exclusive stopped transition owner. */
export type PrivateConnectionConfiguration<T>={kind:'private-connection'|'p3-setup';authorize():Promise<{check():Promise<void>;consumeBeforeRetirement():void;published():void;publish():Promise<T>}>};
// 69169 C1: observation only. 'off' is exactly the settled state withStoppedHostConfiguration requires (apart from
// the private transport, which that owner retires itself); 'running' is a settled ready/active zeroOS; else 'changing'.
registerHostRunState(()=>lifecycle==='off'&&!rootTransitionInProgress&&!bootRun&&!stopRun&&!recoveryRun&&!restartRun&&!activeAIRequests?'off':
 (lifecycle==='ready'||lifecycle==='active')&&!rootTransitionInProgress&&!stopRun&&!recoveryRun&&!restartRun?'running':'changing');
export type StoppedHostConfiguration=<T>(action:(()=>Promise<T>)|PrivateConnectionConfiguration<T>)=>Promise<T>;
export async function withStoppedHostConfiguration<T>(action:(()=>Promise<T>)|PrivateConnectionConfiguration<T>):Promise<T>{
 if(lifecycle!=='off'||rootTransitionInProgress||bootRun||stopRun||recoveryRun||restartRun||activeAIRequests||(typeof action==='function'&&privateAccess?.running()))throw Error('Host configuration requires settled OFF and stopped private transport.');
 const reopen=ordinaryOperations.closeForRootTransition();if(!reopen)throw Error('Host configuration is busy.');
 const owner=dataRoot.beginDataRootTransition();if(!owner){reopen();throw Error('Root transition is busy.');}
 rootTransitionInProgress=true;let finish!:()=>void;rootTransitionDone=new Promise<void>(resolve=>{finish=resolve;});
 let retired=false;
 try{
  if(typeof action==='function')return await action();
  // The existing reservation also excludes an in-flight private-start lease.
  // Approval precedes every resource effect and stays outside Identity's writer.
  const resource=privateAccess,approved=await action.authorize();await approved.check();
  if(resource&&resource.selected!==false){
   approved.consumeBeforeRetirement();
   await resource.stop(); // A false running() never proves owned cleanup completed.
   if(resource.running())throw Error('Private transport retirement is unconfirmed.');
  }
  await approved.check();
  // Required selections retire their execution authority at publication. Settle
  // the current management session first, but retain its dirty marker until the
  // exact publication and the existing marker guards both succeed.
  const binding=requiredIdentityBinding();
  let seal:Awaited<ReturnType<typeof stateIntegrity.prepareConfigurationShutdownSeal>>|undefined;
  if(binding){
   approved.consumeBeforeRetirement();
   if(!stateIntegrity.hasUnsealedCurrentSession())await stateIntegrity.markSessionRunning('Prospective configuration settlement admitted.');
   await prepareStop();
   for(let index=1;index<6;index++)if(index!==4)await runStopStage(index); // selected transport was positively retired above
   await validateStopRoot();
   seal=await stateIntegrity.prepareConfigurationShutdownSeal();
   await approved.check();
  }
  // Even uncertain publication must leave ordinary admission closed. Pre-frontier
  // refusal can be retried only after fresh process selection in this bound path.
  retired=!!binding;
  const result=await approved.publish();
  if(seal)await seal(approved.published);
  return result;
 }finally{owner();rootTransitionInProgress=false;try{if(!retired)reopen();}finally{rootTransitionDone=null;finish();}}
}
export async function changeDataRoot(change: dataRoot.RootChange, confirmEffect?:EffectConfirmation) {
  const required=requiredIdentityBinding();
  if(required && !(change.action==='select' && change.path===required.selection.root))return {ok:false as const,error:{code:'MOVE_CONFLICT' as const,message:'Use Data location in the zeroOS controller after Shutdown. Required Identity root changes need full process retirement.'}};
  const conflict = () => ({ ok: false as const, error: { code: 'MOVE_CONFLICT' as const,
    message: 'Changing the data root requires OFF with no unfinished operations or unresolved finalization failure.' } });
  if (lifecycle !== 'off' || rootTransitionInProgress || bootRun || stopRun || recoveryRun || restartRun || activeAIRequests) return conflict();
  // Reserve synchronously before any preparation await. This request takes no
  // ordinary lease of its own and never waits on work that includes itself.
  const reopen = ordinaryOperations.closeForRootTransition();
  if (!reopen) return conflict();
  const owner = dataRoot.beginDataRootTransition();
  if (!owner) { reopen(); return conflict(); }
  closePurgeMaintenance();
  rootTransitionInProgress = true;
  let finish!: () => void;
  rootTransitionDone = new Promise<void>(resolve => { finish = resolve; });
  try {
    // S4c-3: cancel and await the background integrity pass before trust is dropped, so no pass outlives it.
    await integrityCache.cancelBackgroundPass();
    integrityCache.dropIntegrityCacheTrust();
    return await dataRoot.changeAuthority(change, owner, undefined, () =>
      stateIntegrity.markSessionRunning('OFF data-root transition admitted; integrity validation is required.'), confirmEffect);
  } finally {
    owner();
    rootTransitionInProgress = false;
    try { reopen(); } finally { rootTransitionDone = null; finish(); }
  }
}

export function beginAIRequest(label = "AI") {
  if (!canAcceptAIRequests()) return false;
  activeAIRequests += 1;
  lifecycle = "active";
  message = `zeroOS is active · ${label}`;
  return true;
}

export function endAIRequest() {
  activeAIRequests = Math.max(0, activeAIRequests - 1);
  if (activeAIRequests === 0 && lifecycle === "active") {
    lifecycle = "ready";
    message = "zeroOS ready";
    startPurgeMaintenance(() => lifecycle === "ready" || lifecycle === "active", () => lifecycle === "ready");
  }
}

export type ModelCapability = AIRuntimeCapability;
export type ModelControlAction = "load" | "unload";

async function waitForAIRequests(timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (activeAIRequests > 0 && Date.now() < deadline) {
    await sleep(100);
  }
  if (activeAIRequests > 0) {
    throw new Error("Active AI work did not drain before the model operation timeout.");
  }
}

export function controlModel(capability: ModelCapability, action: ModelControlAction) {
  const run = modelControlRun.then(async () => {
    const startedAt = Date.now();
    try {
      if (lifecycle !== "ready" && lifecycle !== "active") {
        throw new Error(`Model control is unavailable while zeroOS is ${lifecycle.toUpperCase()}.`);
      }

      await waitForAIRequests();

      // Admission happens inside the runtime queue, beside implicit loads.
      // Recheck after the drain: lifecycle may have changed while we waited.
      if (!canAcceptAIRequests()) {
        throw new Error(`Model control is unavailable while zeroOS is ${lifecycle.toUpperCase()}.`);
      }

      const runtime = action === "load"
        ? await localMlxProvider.loadCapability(capability)
        : await localMlxProvider.unloadCapability(capability);

      const resident = capability === "vision"
        ? runtime.visionLoaded ?? null
        : capability === "image"
          ? runtime.imageLoaded ?? null
          : runtime.loaded;
      const durationMs = Date.now() - startedAt;
      await lifecycleAudit.append({
        at: new Date().toISOString(),
        capability: capability as LifecycleAuditCapability,
        action: action as LifecycleAuditAction,
        outcome: "completed",
        durationMs,
        resident,
        message: `${capability} ${action} completed · ${resident ? "resident" : "released"}.`,
      }).catch(() => undefined);

      return {
        ...runtime,
        capability,
        action,
        drainedMs: durationMs,
      };
    } catch (error) {
      await lifecycleAudit.append({
        at: new Date().toISOString(),
        capability: capability as LifecycleAuditCapability,
        action: action as LifecycleAuditAction,
        outcome: "failed",
        durationMs: Date.now() - startedAt,
        resident: null,
        message: `${capability} ${action} failed · ${error instanceof Error ? error.message : "Model operation failed."}`,
      }).catch(() => undefined);
      throw error;
    }
  });

  modelControlRun = run.catch(() => undefined);
  return run;
}

export const STARTUP_PRE_STEPS = ["drain", "semantic-shutdown", "runtime-stop", "background-open"] as const;
export type StartupPreStep = typeof STARTUP_PRE_STEPS[number];
/** Fixed tokens only: the step, the existing class, the error's constructor name and errno-style code when they are
 *  plain identifiers, and the elapsed time. Never the message, a path or a stack. */
export function startupPreStageLine(step: StartupPreStep, failureClass: string, error: unknown, elapsedMs: number, at = new Date()): string {
  const name = error instanceof Error && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "other";
  const raw = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  const code = typeof raw === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(raw) ? raw : "none";
  const cls = /^[A-Z][A-Z0-9_]{1,60}$/.test(failureClass) ? failureClass : "UNCLASSIFIED";
  const ms = Number.isFinite(elapsedMs) && elapsedMs >= 0 ? Math.min(Math.round(elapsedMs), 86_400_000) : 0;
  return `[startup] prestage_failed ${at.toISOString()} step=${STARTUP_PRE_STEPS.includes(step) ? step : "unknown"} class=${cls} error=${name} code=${code} duration_ms=${ms}`;
}

async function runBoot() {
  const controller = new AbortController();
  const bootModel: BootModel = {signal:controller.signal};
  bootModelController = controller;
  try {
    await runBootStages(bootModel);
  } finally {
    if (bootModelController === controller) bootModelController = undefined;
  }
}

let bootModelController: AbortController | undefined;

async function runBootStages(bootModel: BootModel) {
  // 69169 C4 (FIX-LIST E): a failure before the first stage used to read only as stage 1 + UNCLASSIFIED. Keep one
  // bounded, content-free pre-stage line naming the step; the existing startup_failed line and class stay unchanged.
  let preStep: StartupPreStep | null = "drain";
  const preStartedAt = Date.now();
  try {
    await ordinaryOperations.drain();
    preStep = "semantic-shutdown";
    await semanticRecall.shutdownSemanticRuntime();
    // A retry always starts from a known runtime state.
    preStep = "runtime-stop";
    await stopCodingOmlx();
    await modelSelectionLifecycle?.stopWorkers();
    // int-b69190 (BA O-N1): with the owned workers stopped, remove state folders an earlier crash left behind.
    sweepStaleOmlxState();
    await localMlxProvider.stop(500);
    if (lifecycle !== "starting") return;
    preStep = "background-open";
    ordinaryOperations.openBackground();
    preStep = null;

    for (let index = 0; index < BOOT_STAGES.length; index += 1) {
      if (lifecycle !== "starting") return;

      bootStages[index] = {
        name: BOOT_STAGES[index],
        state: "running",
        message: "Checking...",
      };
      message = `Checking ${BOOT_STAGES[index]}`;

      const stageStartedAt = Date.now();
      console.log(`[startup] stage_begin ${BOOT_STAGES[index]} ${new Date(stageStartedAt).toISOString()}`);
      const result = await runBootStage(index, bootModel);
      console.log(`[startup] stage_end ${BOOT_STAGES[index]} ${new Date().toISOString()} duration_ms=${Date.now() - stageStartedAt}`);
      bootStages[index] = result;
      bootIndex = index;
    }

    if (lifecycle !== "starting") return;
    ordinaryOperations.open("running");
    semanticRecall.openSemanticAdmission();
    // All required checks and admissions have passed. Record the terminal
    // gate before publishing READY so a subsequent Logs read can observe it.
    await stateIntegrity.appendRecoveryLog("Supervisor startup completed · zeroOS READY").catch(() => undefined);
    lifecycle = "ready";
    message = "zeroOS ready";
    startPurgeMaintenance(() => lifecycle === "ready" || lifecycle === "active", () => lifecycle === "ready");
    integrityCache.startBackgroundPass();
    console.log(`[startup] ready_gate_passed ${new Date().toISOString()}`);
    // Storage telemetry is optional enrichment. Start it after the critical
    // readiness gate without delaying boot completion or the browser surface.
    void storageTelemetry.start()
      .then(() => console.log(`[startup] storage_telemetry_started ${new Date().toISOString()}`))
      .catch(() => console.log(`[startup] storage_telemetry_unavailable ${new Date().toISOString()}`));
  } catch (error) {
    if (lifecycle !== "starting") return;
    ordinaryOperations.close();
    closePurgeMaintenance();
  storageTelemetry.close();
    ramPolice.stopMonitor();
    const detail = error instanceof Error ? error.message : "Startup failed";
    const failedIndex = Math.max(0, Math.min(bootIndex + 1, BOOT_STAGES.length - 1));
    // Content-free api.log record: fixed stage name and class token only, never
    // the free-text detail (which may contain paths or other local values).
    const failureClass = error instanceof RecoveryRequiredError ? "RECOVERY_REQUIRED" : startupFailureClass(error);
    if (preStep !== null) console.log(startupPreStageLine(preStep, failureClass, error, Date.now() - preStartedAt));
    console.log(`[startup] startup_failed ${new Date().toISOString()} stage=${BOOT_STAGES[failedIndex].replace(/\s+/g, "_")} class=${failureClass}`);

    if (error instanceof RecoveryRequiredError) {
      bootStages[failedIndex] = {
        name: BOOT_STAGES[failedIndex],
        state: "waiting",
        message: detail,
      };
      bootIndex = failedIndex;
      recovery = makeRecovery(detail);
      recoveryResumesStart = true;
      lifecycle = "recovery";
      message = `Recovery required: ${detail}`;
      await localMlxProvider.stop(1_000);
      await addRecoveryEvent(`Detected abnormal previous session · ${detail}`);

      // Abnormal startup stops here. Only explicit recovery admission may repair.
      // Unreadable Identity uses the independent offline recovery channel.
      message = "Recovery required · confirm the exact recovery on this Mac";
      return;
    }

    bootStages[failedIndex] = {
      name: BOOT_STAGES[failedIndex],
      state: "failed",
      message: detail,
    };

    message = detail;
    lifecycle = "startup_failed";
    void stateIntegrity.appendRecoveryLog(`Supervisor startup failed · ${BOOT_STAGES[failedIndex]} · ${failureClass}`).catch(() => undefined);

    // A failed startup must not leave the model resident behind a failed UI state.
    await localMlxProvider.stop(1_000);
  }
}

let runtimePreflightDeps: RuntimePreflightDeps | undefined;
/** Code-only seam for synthetic fixtures; no configuration or API path reaches it. */
export function setRuntimePreflightDepsForTests(deps: RuntimePreflightDeps | undefined) { runtimePreflightDeps = deps; }

async function verifyRuntimePrerequisites(): Promise<string> {
  // A worker that already answers health proves its interpreter; nothing to check.
  if (localMlxProvider.status().state === "ready") {
    console.log(`[startup] runtime_preflight_skipped ${new Date().toISOString()} reason=worker_ready`);
    return "";
  }
  // Exactly the pair the MLX consumer will spawn: no PATH/env search, no copy.
  const { mainRuntimeDependencies, mainRuntimeInterpreter } = await import("./mlxRuntime.js");
  const { qualificationDataRoot } = await import("./qualification.js");
  let pythonPath: string, workerPath: string, interpreter: InterpreterLogToken;
  try { [pythonPath, workerPath] = mainRuntimeDependencies(); interpreter = mainRuntimeInterpreter(); }
  catch (error) {
    // PRODUCT-03/04 reconciliation: no selected root and no absolute HOME is a
    // classified preflight failure (MLX_RUNTIME_ROOT_UNCONFIGURED), not a crash.
    if (error instanceof RuntimePreflightError) console.log(preflightLogLine({ ok: false, code: error.code, message: error.message, findings: [{ code: error.code, message: error.message }], warnings: [], probed: false }));
    throw error;
  }
  const result = await runRuntimePreflight({ pythonPath, workerPath, rootAuthority: qualificationDataRoot() ? "selected" : "legacy-default" }, runtimePreflightDeps);
  console.log(preflightLogLine(result, new Date(), interpreter));
  if (!result.ok) throw new RuntimePreflightError(result.code);
  return " · AI runtime prerequisites verified";
}

async function runBootStage(index: number, bootModel: BootModel): Promise<SupervisorStage> {
  const name = BOOT_STAGES[index];

  switch (index) {
    case 0:
      if((await (await import('./codingAgent.js')).readCodingWorkspaceStore((await readConfig()).dataRoot).catch(error=>{if(String(error).includes('not_activated'))return {schemaVersion:1};throw error;})).schemaVersion>=3)await (await import('./codingWorkspaceRecoveryObservation.js')).workspaceRecoveryProducer();
      return {
        name,
        state: "ready",
        message: `Supervisor control process online · PID ${process.pid}`,
      };

    case 1: {
      // PRODUCT-04: validate the configured MLX interpreter/worker before the
      // session is marked running (stage 3) or a model start is attempted (stage 7).
      let runtime: string;
      try {
        runtime = await verifyRuntimePrerequisites();
      } catch (error) {
        if (error instanceof RuntimePreflightError) {
          failedPreflightStop = await stateIntegrity.preparePreflightStop().catch(() => undefined);
        }
        throw error;
      }
      return {
        name,
        state: "ready",
        message: `macOS ${os.release()} · ${os.arch()} · Node ${process.versions.node}${runtime}`,
      };
    }

    case 2: {
      const config = await readConfig();
      let result = await dataRoot.status(config.dataRoot);

      if (result.ok && result.data.status === "missing") {
        const created = await dataRoot.create(config.dataRoot);
        if (created.ok === false) throw new Error(created.error.message);
        result = created;
      }

      if (result.ok === false) {
        throw new Error(result.error.message);
      }
      if (result.data.status !== "available") {
        throw new Error(`Data root is ${result.data.status}.`);
      }

      return {
        name,
        state: "ready",
        message: `Data root available · ${result.data.path}`,
      };
    }

    case 3: {
      const previous = await stateIntegrity.inspectPreviousSession();
      await (await import('./codingWorkspaceRecovery.js')).primeWorkspaceRecoveryDurability((await readConfig()).dataRoot);
      await (await import('./codingCallerSettlement.js')).primeCallerSettlementDurability((await readConfig()).dataRoot);
      await (await import('./codingDjobRecovery.js')).primeCheckRecoveryDurability((await readConfig()).dataRoot);
      // RB3 #1: this process's own running marker (OFF management before Start) is not a crash.
      const ownSession = stateIntegrity.ownsCurrentMarker(previous);
      if (previous.requiresRecovery && !ownSession) {
        throw new RecoveryRequiredError(previous.message);
      }

      let knowledgeCheck, integrityRun;
      try {
        const archiveRoot = (await readConfig()).dataRoot;
        await recoverProjectArchive(archiveRoot);
        await (await import('./conversations.js')).adoptCodingWorkspace('user',undefined,{resumeOnly:true,expectedRoot:archiveRoot});
        integrityRun = await integrityCache.prepareIntegrityCache(archiveRoot, 'start');
        knowledgeCheck = await validateLifecycleIntegrity(archiveRoot, integrityRun.digest);
        if (integrityRun.full) await integrityCache.clearFullCheckFlag();
      }
      catch (error) { throw new RecoveryRequiredError(error instanceof Error ? error.message : "Canonical state failed validation."); }

      await stateIntegrity.markSessionRunning();
      await integrityRun.commit(stateIntegrity.activeSessionIdentity());

      const previousLabel = ownSession ? "continuing this zeroOS session" : previous.kind === "first_run" ? "first tracked start" : "previous shutdown clean";
      if (knowledgeCheck.degraded) {
        return {
          name,
          state: "optional",
          message: `${previousLabel} · canonical stores and required references validated · Knowledge degraded: ${knowledgeCheck.message} · session marked running`,
        };
      }
      return {
        name,
        state: "ready",
        message: `${previousLabel} · canonical stores and required references validated · session marked running`,
      };
    }

    case 4:
      return {
        name,
        state: "optional",
        message: "Development boundary is localhost-only · local Mac admin Permission Engine active · external authentication is not enabled",
      };

    case 5: {
      const config = await readConfig();
      const root = await dataRoot.status(config.dataRoot);
      if (!root.ok || root.data.status !== "available") {
        throw new Error("Core services cannot use the configured data root.");
      }

      const memoryStatus = await memory.ensureMemoryService();
      await continuity.ensureContinuityService();
      const knowledgeStatus = await knowledge.ensureKnowledgeService();
      await permissions.ensurePermissionStore();
      await deploymentGate.ensureDeploymentStore();

      return {
        name,
        state: "ready",
        message: `Conversation, Memory, Continuity and Knowledge services available · ${memoryStatus.count} durable memories · ${knowledgeStatus.sourceCount} indexed sources`,
      };
    }

    case 6: {
      const ram = await ramPolice.ensureMonitor();
      if (!ram) throw new Error("RAM Police could not establish an initial telemetry sample.");

      return {
        name,
        state: "ready",
        message: `Reactive RAM policy online · ${ram.totalGb.toFixed(1)} GB unified memory · ${ram.pressureLevel} · swap ${ram.swap.usedGb === null ? "unavailable" : `${ram.swap.usedGb.toFixed(2)} GB`}`,
      };
    }

    case 7: {
      if (modelSelectionLifecycle?.prepareStartupChat) {
        const chat = bootModel.chat = await modelSelectionLifecycle.prepareStartupChat(bootModel.signal);
        bootModel.signal.throwIfAborted();
        if (chat.kind === 'waiting') return {name, state:'waiting', message:chat.reason};
        await continuity.recordModelSeen({role:'main', model:chat.model, runtime:chat.runtime});
        return {name, state:'ready', message:`Local Chat model ready · ${chat.model}`};
      }
      console.log(`[startup] main_model_load_begin ${new Date().toISOString()}`);
      const started = await localMlxProvider.start();
      if (started.state !== "ready") {
        throw new Error(started.error || "AI runtime failed to start.");
      }

      const loaded = await localMlxProvider.load();
      if (loaded.state !== "ready" || !loaded.loaded) {
        throw new Error(loaded.error || "Main model failed to load.");
      }

      await continuity.recordModelSeen({
        role: "main",
        model: loaded.model,
        runtime: loaded.runtime,
      });
      console.log(`[startup] main_model_hot ${new Date().toISOString()}`);

      return {
        name,
        state: "ready",
        message: `Local model runtime ready · ${loaded.model} · Model Ledger updated`,
      };
    }

    case 8: {
      const chat = bootModel.chat;
      if (chat) return chat.kind === 'waiting' ? {name, state:'waiting', message:chat.reason}
        : {name, state:'ready', message:`Chat model ready · ${chat.model}`};
      const runtime = localMlxProvider.status();
      if (runtime.state !== "ready" || !runtime.loaded) {
        throw new Error(runtime.error || "Main Assistant model is not ready.");
      }

      console.log(`[startup] main_assistant_ready ${new Date().toISOString()}`);

      return {
        name,
        state: "ready",
        message: `Main Assistant ready · ${runtime.model}`,
      };
    }

    case 9: {
      const chat = bootModel.chat;
      if (chat?.kind === 'waiting') return {name, state:'optional', message:'Reasoning can be checked after the Chat model loads.'};
      if (chat?.kind === 'loaded') return chat.reasoning
        ? {name, state:'ready', message:`Reasoning available on demand · ${chat.model}`}
        : {name, state:'optional', message:'This model can chat. It does not support Reasoning.'};
      const runtime = localMlxProvider.status();
      if (runtime.state !== "ready" || !runtime.loaded) {
        throw new Error(runtime.error || "Reasoning cannot be validated while the local model is unavailable.");
      }
      if (runtime.reasoningAvailable !== true) {
        return {name, state: "optional", message: "Chat is ready. Reasoning is unavailable for this model."};
      }

      return {
        name,
        state: "ready",
        message: `Reasoning available on demand · ${runtime.model} · private thinking remains inside the runtime`,
      };
    }

    default:
      throw new Error(`Unknown startup stage ${index}`);
  }
}

/** Audit F3: a publication holding the layout marker fences readConfig(). Stop drains that work, which removes the
 *  marker, and reads once more; a latched drain or a still-refused read keeps Stop failing. */
export async function stopDataRoot(read: () => Promise<{ dataRoot: string }> = readConfig, drain: () => Promise<void> = () => ordinaryOperations.drain()) {
  try { return (await read()).dataRoot; }
  catch { await drain(); return (await read()).dataRoot; }
}

async function prepareStop() {
  // S4c-3: the background integrity pass is cancelled first and always awaited, also when an earlier step or another
  // drain fails, so a failed Stop drops trust (and Recovery clears the flag) only after the pass has settled.
  const integrityPass = integrityCache.cancelBackgroundPass();
  try {
    bootModelController?.abort();
    setupController?.abort();
    await closeAgentSessionAdmission(await stopDataRoot());
    // Owned drains begin before waiting for unrelated lifecycle stages.
    await Promise.all([
      ordinaryOperations.drain(),
      modelSelectionLifecycle?.cancelTester(),
      semanticRecall.shutdownSemanticRuntime(),
      import("./codingAgent.js").then(({ prepareForShutdown }) => prepareForShutdown()),
      integrityPass,
    ]);
  } finally { await integrityPass; }
    // Let an in-flight boot/recovery operation settle before flush, unload and seal.
    await bootRun;
    await recoveryRun;
    // Finish a serialized model-control operation before its audit line is
    // flushed and before the runtime is released.
    await modelControlRun.catch(() => undefined);
    await storageTelemetry.stop();
}

// S4: only Stop stage 6 passes the integrity cache; with the full-check flag set it throws here at once.
async function validateStopRoot(useIntegrityCache = false) {
 const config=await readConfig(),root=await dataRoot.status(config.dataRoot);
 if(root.ok===false)throw new Error(root.error.message);
 if(root.data.status!=="available")throw new Error(`Data root is ${root.data.status}.`);
 const integrityRun=useIntegrityCache?await integrityCache.prepareIntegrityCache(config.dataRoot,'stop'):undefined;
 const check=await validateLifecycleIntegrity(config.dataRoot,integrityRun?.digest);
 await integrityRun?.commit(stateIntegrity.activeSessionIdentity());
 return check;
}

async function runStop(originalRecoveryReason: string) {
  // stop() has already closed admission. Report that before waiting for owned work.
  stopStages[0] = { name: STOP_STAGES[0], state: "ready", message: "New AI requests are blocked" };
  stopIndex = 0;
  let phase: string = STOP_STAGES[1];
  try {
    for (let index = 1; index < STOP_STAGES.length; index += 1) {
      if (lifecycle !== "stopping") return;
      phase = STOP_STAGES[index];

      stopStages[index] = {
        name: STOP_STAGES[index],
        state: "running",
        message: "Working...",
      };
      message = STOP_STAGES[index];

      const result = await runStopStage(index, () => failedPreflightStop);
      stopStages[index] = result;
      stopIndex = index;
      await sleep(120);
    }

    // The clean marker and every required stop stage are complete. Keep audit
    // storage failure separate from the authoritative shutdown outcome.
    await stateIntegrity.appendRecoveryLog("Supervisor shutdown completed · zeroOS OFF · clean shutdown recorded").catch(() => undefined);
    failedPreflightStop = undefined;
    shutdownCompletedAt = new Date().toISOString();
    lifecycle = "off";
    message = "zeroOS is off · clean shutdown recorded";
    activeAIRequests = 0;
    ordinaryOperations.open("off");
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Shutdown failed";
    const failedIndex = Math.max(0, Math.min(stopIndex + 1, STOP_STAGES.length - 1));

    stopStages[failedIndex] = {
      name: STOP_STAGES[failedIndex],
      state: "failed",
      message: detail,
    };

    // Do not claim OFF or write a clean marker if the required shutdown checks did not complete.
    integrityCache.dropIntegrityCacheTrust();
    lifecycle = "recovery";
    // Preserve the original cause for the later recovery audit; the current
    // shutdown failure remains visible in message and the failed stop stage.
    recovery = makeRecovery(originalRecoveryReason || `Shutdown incomplete: ${detail}`);
    recoveryResumesStart = false;
    message = `Shutdown incomplete: ${detail}`;
    await addRecoveryEvent(`Shutdown incomplete · ${phase} · ${detail}`);
  }
}

async function runStopStage(index: number, preflight?: () => PreflightStop): Promise<SupervisorStage> {
  const name = STOP_STAGES[index];

  switch (index) {
    case 1: {
      await prepareStop();
      await waitForAIRequests();
      await preflight?.()?.acquire();
      return {
        name,
        state: "ready",
        message: "Active work settled before persistent-state release",
      };
    }

    case 2:
      await Promise.all([
        bioVault.flush(),
        assets.flush(),
        tokenUsage.flush(),
        appleHealth.flush(),
        lifecycleAudit.flush(),
        projects.flush(),
        permissions.flushPermissionWrites(),
        deploymentGate.flushDeploymentWrites(),
        import("./codingAgent.js").then(({ flushCodingWrites }) => flushCodingWrites()),
        conversations.flushConversationWrites(),
        memory.flushMemoryWrites(),
        continuity.flushContinuityWrites(),
        knowledge.flushKnowledgeWrites(),
        readConfig().then(config => flushAgentSessions(config.dataRoot)),
      ]);
      return {
        name,
        state: "ready",
        message: "Conversation, Memory, Continuity and Knowledge persistence queues drained",
      };

    case 3:
      await Promise.all([
        bioVault.flush(),
        assets.flush(),
        tokenUsage.flush(),
        appleHealth.flush(),
        lifecycleAudit.flush(),
        projects.flush(),
        permissions.flushPermissionWrites(),
        deploymentGate.flushDeploymentWrites(),
        import("./codingAgent.js").then(({ flushCodingWrites }) => flushCodingWrites()),
        conversations.flushConversationWrites(),
        memory.flushMemoryWrites(),
        continuity.flushContinuityWrites(),
        knowledge.flushKnowledgeWrites(),
        readConfig().then(config => flushAgentSessions(config.dataRoot)),
      ]);
      return {
        name,
        state: "ready",
        message: "Tracked persistent-state filesystem writes completed",
      };

    case 4:
      await privateAccess?.stop();
      return {
        name,
        state: "ready",
        message: privateAccess && privateAccess.selected !== false ? "Private access for this session stopped" : "No private transport selected",
      };

    case 5: {
      await stopCodingOmlx();
      await modelSelectionLifecycle?.stopWorkers();
      const stopped = await localMlxProvider.stop(5_000);
      if (stopped.state !== "stopped" || stopped.loaded) {
        throw new Error(stopped.error || "AI runtime did not stop cleanly.");
      }

      return {
        name,
        state: "ready",
        message: "Local model stopped · no longer in memory",
      };
    }

    case 6: {
      const knowledgeCheck = await validateStopRoot(true);

      const preflightStop = preflight?.();
      const marker = preflightStop ? await preflightStop.seal() : await stateIntegrity.markCleanShutdown();
      integrityCache.noteCleanSeal(marker.sessionId);
      if (knowledgeCheck.degraded) {
        return {
          name,
          state: "optional",
          message: `Canonical stores and required references validated · Knowledge degraded: ${knowledgeCheck.message} · clean-shutdown marker written · ${marker.cleanShutdownAt}`,
        };
      }
      return {
        name,
        state: "ready",
        message: `Canonical stores and required references validated · clean-shutdown marker written · ${marker.cleanShutdownAt}`,
      };
    }

    default:
      throw new Error(`Unknown shutdown stage ${index}`);
  }
}

async function runRecovery() {
  let codingDrained = false;
  // S4c-3: no background pass may finish (and re-write the full-check flag) after Recovery clears it.
  await integrityCache.cancelBackgroundPass();
  integrityCache.dropIntegrityCacheTrust();
  try {
    await Promise.all([
      ordinaryOperations.drain(),
      semanticRecall.shutdownSemanticRuntime(),
      import("./codingAgent.js").then(({ prepareForShutdown }) => prepareForShutdown()),
      // A prior Assets/Projects promotion failure remains visible through
      // flush until a later canonical write succeeds. Recovery must not seal
      // clean while either required persistence failure is unresolved.
      assets.flush(),
      projects.flush(),
    ]);
    codingDrained = true;
    for (let index = 0; index < RECOVERY_STAGES.length; index += 1) {
      if (lifecycle !== "recovery") return;

      recovery.checks[index] = {
        name: RECOVERY_STAGES[index],
        state: "running",
        message: "Checking...",
      };
      recovery.progress = Math.round((index / RECOVERY_STAGES.length) * 100);
      message = `Recovery · ${RECOVERY_STAGES[index]}`;
      const stageStartedAt = Date.now();
      console.log(`[startup] recovery_stage_begin ${RECOVERY_STAGES[index]} ${new Date(stageStartedAt).toISOString()}`);
      await addRecoveryEvent(`Checking ${RECOVERY_STAGES[index]}`);

      const result = await runRecoveryStage(index);
      console.log(`[startup] recovery_stage_end ${RECOVERY_STAGES[index]} ${new Date().toISOString()} duration_ms=${Date.now() - stageStartedAt}`);
      recovery.checks[index] = result;
      recovery.progress = Math.round(((index + 1) / RECOVERY_STAGES.length) * 100);
      await addRecoveryEvent(`${RECOVERY_STAGES[index]} passed · ${result.message}`);
      await sleep(180);
    }

    if (lifecycle !== "recovery") return;
    await flushAgentSessions((await readConfig()).dataRoot);
    await stateIntegrity.markRecoveryValidated(recovery.reason || "Recovery checks passed");
    failedPreflightStop = undefined;
    recovery.state = "complete";
    recovery.progress = 100;
    message = "Recovery checks passed · persistent state verified";
    await addRecoveryEvent("Recovery completed successfully · persistent state verified");
    if (lifecycle !== "recovery") return;
    lifecycle = "off";
    bootIndex = -1;
    stopIndex = -1;
    activeAIRequests = 0;
    ordinaryOperations.open("off");
    if (recoveryResumesStart) {
      recoveryResumesStart = false;
      await addRecoveryEvent("Continuing the requested Start after a successful recovery");
      start();
    }
  } catch (error) {
    // X review L-4: a failed Recover never leaves a pending auto-Start behind.
    recoveryResumesStart = false;
    if (lifecycle !== "recovery") return;
    const detail = error instanceof Error ? error.message : "Recovery failed";
    const failedIndex = Math.max(
      0,
      Math.min(
        recovery.checks.findIndex((check) => check.state === "running"),
        RECOVERY_STAGES.length - 1,
      ),
    );

    recovery.checks[failedIndex] = {
      name: RECOVERY_STAGES[failedIndex],
      state: "failed",
      message: detail,
    };
    recovery.state = "failed";
    recovery.reason = detail;
    message = `Recovery failed: ${detail}`;
    await addRecoveryEvent(`Recovery failed · ${detail}`);
    lifecycle = "recovery";
    if (codingDrained) await localMlxProvider.stop(1_000);
  }
}

async function runRecoveryStage(index: number): Promise<SupervisorStage> {
  const name = RECOVERY_STAGES[index];

  switch (index) {
    case 0: {
      await stopCodingOmlx();
      await modelSelectionLifecycle?.stopWorkers();
      const stopped = await localMlxProvider.stop(1_000);
      if (stopped.state !== "stopped" || stopped.loaded) {
        throw new Error(stopped.error || "AI runtime could not be confirmed stopped during recovery.");
      }
      await modelSelectionLifecycle?.recoverTester();
      return {
        name,
        state: "ready",
        message: "AI runtime is stopped · no model loaded during recovery",
      };
    }

    case 1: {
      const config = await readConfig();
      const root = await dataRoot.status(config.dataRoot);
      if (root.ok === false) {
        throw new Error(root.error.message);
      }
      if (root.data.status !== "available") {
        throw new Error(`Data root is ${root.data.status}.`);
      }
      return {
        name,
        state: "ready",
        message: "Configured data root is available and writable",
      };
    }

    case 2: {
      // runRecovery has closed/drained ordinary admission; validators themselves remain read-only.
      const result = await bioVault.recoverImports();
      await bioVault.flush();
      return { name, state: "ready", message: `BioVault import custody resolved · ${result.recovered} retained import(s) completed` };
    }

    case 3: {
      const archiveRoot = (await readConfig()).dataRoot;
      await recoverProjectArchive(archiveRoot);
      await (await import('./conversations.js')).adoptCodingWorkspace('user',undefined,{resumeOnly:true,expectedRoot:archiveRoot});
      const check = await validateLifecycleIntegrity(archiveRoot);
      await integrityCache.clearFullCheckFlag();
      return { name, state: check.degraded ? "optional" : "ready", message: `Canonical stores and required references validated · ${check.message}` };
    }

    case 4:
      return { name, state: "ready", message: "Canonical integrity policy completed without initializing new store state" };

    case 5: {
      const previous = await stateIntegrity.inspectPreviousSession();
      return {
        name,
        state: "ready",
        message: previous.requiresRecovery
          ? `Abnormal previous-session marker confirmed · ${previous.kind} · safe to reseal after checks`
          : previous.message,
      };
    }

    default:
      throw new Error(`Unknown recovery stage ${index}`);
  }
}

/** Captures only the accepted Stop's work; no capped transition-following loop. */
export function waitForCurrentStop():Promise<void> { return stopRun ?? Promise.resolve(); }

/** Synchronous current proof for explicit Stop retirement; restart is not exit. */
export function hasCompletedShutdown():boolean {
  return lifecycle === 'off' && Boolean(shutdownCompletedAt) && !stopRun && !bootRun && !recoveryRun && !restartRun && !rootTransitionInProgress
    && !ordinaryOperations.hasWork() && !stateIntegrity.hasUnsealedCurrentSession();
}

export async function waitForCurrentTransition() {
  // RB3 #1: a successful Recover may chain the requested Start, so settle until no new run appears.
  for (let round = 0; round < 8; round++) {
    const boot = bootRun, stopping = stopRun, recovering = recoveryRun, root = rootTransitionDone;
    await root;
    await boot;
    await stopping;
    await recovering;
    if (bootRun === boot && stopRun === stopping && recoveryRun === recovering && rootTransitionDone === root) return;
  }
}
/** Numeric Health answer limits are intentionally unarmed until installed qualification approves them. */
export const healthAdmissionGate = createHealthAdmissionGate();

/** Exact incident control only: reserve synchronously before awaits, using the
 * existing exclusive root barrier. Never force-release a retained live lease. */
export async function withWorkspaceRecovery<T>(action:(root:string)=>Promise<T>):Promise<T> {
 if(!['off','recovery','startup_failed'].includes(lifecycle)||rootTransitionInProgress||bootRun||stopRun||recoveryRun||restartRun||activeAIRequests)throw new Error('RECOVERY_CONTROL_BUSY');
 const reopen=ordinaryOperations.closeForRecoveryBarrier();if(!reopen)throw new Error('OWNER_REOPEN_REQUIRED');
 const release=dataRoot.beginDataRootTransition();if(!release){reopen();throw new Error('OWNER_REOPEN_REQUIRED');}
 rootTransitionInProgress=true;let finish!:()=>void;rootTransitionDone=new Promise<void>(r=>{finish=r;});
 try{return await action((await readConfig()).dataRoot);}finally{release();rootTransitionInProgress=false;try{reopen();}finally{rootTransitionDone=null;finish();}}
}

/** Explicit signal retirement after unsuccessful sealing. Historical workspace
 * leases stay retained; actual promises/queues/children must be drained first.
 * The process exits dirty, so a fresh launcher owns all later recovery authority. */
export async function prepareDirtyWorkspaceRetirement() {
 if(!['recovery','startup_failed'].includes(lifecycle)||rootTransitionInProgress||bootRun||stopRun||recoveryRun||restartRun||activeAIRequests)throw new Error('Dirty retirement unavailable during active lifecycle work.');
 rootTransitionInProgress=true;
 try {
 ordinaryOperations.close();
 const workspace=await import('./codingWorkspace.js'),coding=await import('./codingAgent.js');
 if(workspace.workspaceWorkPending()||coding.codingActualOperationPending()||ordinaryOperations.hasWorkExcluding(workspace.retainedWorkspaceLeases()))throw new Error('Actual work must drain before dirty retirement.');
 await stopCodingOmlx();
 await modelSelectionLifecycle?.stopWorkers();
 let timer:ReturnType<typeof setTimeout>|undefined;
 try {await Promise.race([Promise.all([coding.flushCodingWrites(),(await import('./agentSessions.js')).workspaceRuntimeRetirementDrained((await readConfig()).dataRoot)]),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Writer queue did not drain for dirty retirement.')),5000);})]);}finally{if(timer)clearTimeout(timer);}
 const observation=await import('./codingWorkspaceRecoveryObservation.js'),self=await observation.workspaceRecoveryProducer();
 // The observer child is the only permitted temporary member alongside this API.
 const observed=await observation.observeWorkspaceIdentities(observation.workspaceRecoveryObserverProfile(),self.pgid,[self.pid]);
 if(observed.members.some(p=>p.pid!==self.pid&&p.status!==5&&p.pid!==observed.observerPid))throw new Error('Owned child group remains unverified.');
 if(workspace.workspaceWorkPending()||coding.codingActualOperationPending())throw new Error('Actual work changed during dirty retirement.');
 const marker=await stateIntegrity.inspectPreviousSession();if(marker.kind!=='dirty')throw new Error('Dirty retirement requires the existing dirty marker.');
 return {dirty:true as const};
 }catch(error){rootTransitionInProgress=false;throw error;}
}

/** Only the active exclusive incident barrier may prepare durable publication. */
export function prepareWorkspaceRecoveryPublication() {
 if(!rootTransitionInProgress||!rootTransitionDone)throw new Error('RECOVERY_CONTROL_OWNER_MISSING');
 return stateIntegrity.markRecoveryPublicationRunning();
}

let expiryControlRoot:string|null=null;
/** Internal Owner maintenance only. No ordinary lease is force-released. */
export function assertThreadExpiryControl(root:string) {
 if(!rootTransitionInProgress||!rootTransitionDone||expiryControlRoot!==root)throw new Error('THREAD_EXPIRY_CONTROL_MISSING');
}
export async function withThreadExpiryControl<T>(action:(root:string)=>Promise<T>):Promise<T> {
 if(!['off','recovery','startup_failed'].includes(lifecycle)||rootTransitionInProgress||bootRun||stopRun||recoveryRun||restartRun||activeAIRequests)throw new Error('THREAD_EXPIRY_CONTROL_BUSY');
 const reopen=ordinaryOperations.closeForRecoveryBarrier();if(!reopen)throw new Error('THREAD_EXPIRY_WORK_PENDING');
 const release=dataRoot.beginDataRootTransition();if(!release){reopen();throw new Error('THREAD_EXPIRY_WORK_PENDING');}
 rootTransitionInProgress=true;let finish!:()=>void;rootTransitionDone=new Promise<void>(r=>{finish=r;});
 let pending=true;
 try {
  expiryControlRoot=(await readConfig()).dataRoot;
  await (await import('./codingAgent.js')).flushCodingWrites();
  await (await import('./permissions.js')).flushPermissionWrites();
  (await import('./permissions.js')).assertWorkspacePermissionQuiescent();
  if((await import('./codingWorkspace.js')).workspaceWorkPending()||(await import('./codingAgent.js')).codingActualOperationPending())throw new Error('THREAD_EXPIRY_WORK_PENDING');
  return await action(expiryControlRoot);
 }finally {
  try{if(expiryControlRoot)pending=!!(await (await import('./codingAgent.js')).readCodingWorkspaceStore(expiryControlRoot)).threadExpiry;}catch{pending=true;}
  expiryControlRoot=null;release();rootTransitionInProgress=false;rootTransitionDone=null;finish();
  if(!pending&&lifecycle==='off')ordinaryOperations.open('off');
 }
}
