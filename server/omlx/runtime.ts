import type {CodingEngineOverview, EngineHealthReading} from '../../shared/contracts/codingEngineOverview.js';
import * as ramPolice from '../ramPolice.js';
import { getCachedRuntimePreferences } from '../runtimePreferences.js';
import { MAX_OMLX_MEMORY_GIB, OMLX_REQUEST_ALLOWANCE_GIB, omlxWorkerMemoryGiB } from './memoryLimit.js';
import { hasMemoryHeadroom, isFreshReading, OmlxMemoryBudget, OmlxMemoryRefusal, type OmlxMemoryLease, type OmlxMemoryReading } from './budget.js';
import { OmlxClient, type OmlxTransportError } from './client.js';
import { CodingInferenceCustodyUnknown, type CodingInferenceLease, type CodingModelIdentity, type CodingOmlxAcquireRefusal } from './codingProvider.js';
import { OmlxSupervisor, OMLX_VERSION, type OmlxDoctor, type OmlxStatus, type OmlxConnection } from './launcher.js';
import { preparePackagedOmlxLaunch, type OmlxPackageRefusal } from './nativeLaunch.js';

const SLOTS = 3;
const PRESSURE_WAIT_MS = 15_000;
const PACKAGE_RETRY_MS = 30_000;
const WORKER_STARTUP_MS = 125_000;
const WORKER_IDLE_MS = 60_000;
// Bounds each RAM reading taken for a restart decision or after a struck worker's exit.
const MEMORY_SAMPLE_MS = 5_000;
// Bounds the resident probe and reading that delay a struck worker's close.
const PRE_CLOSE_SAMPLE_MS = 2_000;
// Bounds restarts after a served worker was retired for memory pressure. Doubles per repeat.
// Expiry alone never restarts it: a fresh reading must also fit the worker's measured cost.
export const OMLX_PRESSURE_HOLD_MS = 300_000;
export const OMLX_MAX_PRESSURE_HOLD_MS = 3_600_000;
// After a reading that does not fit, the next restart check waits this long instead of every step.
export const OMLX_FIT_RECHECK_MS = 30_000;

/** Headroom readings for one Supervisor session's worker generations of one model key. */
type Residency = {
  baseline?: {headroomGb: number; swapUsedGb: number | null};
  lowestGb?: number;
  peakSwapGb?: number;
  beforeCloseGb?: number;
  afterExitGb?: number;
  earlierGb?: number;
};

type PressureHold = {
  key: string;
  memoryGiB: number;
  strikes: number;
  until: number;
  recheckAt: number;
  residentGb: number;
  weightsGb: number;
  requests: number;
  ambiguousGb: number;
};

type Session = {
  key: string;
  holdKey: string;
  memoryGiB: number;
  weightsGiB: number;
  model: string;
  supervisor: OmlxSupervisor;
  budget: OmlxMemoryBudget;
  lifecycle: AbortController;
  uses: number;
  admissions: number;
  pressureRefused: boolean;
  refusedRequests: number;
  retireWhenIdle: boolean;
  residency: Residency;
  idleTimer?: ReturnType<typeof setTimeout>;
};

function logState(status: OmlxStatus) {
  console.info(`[coding-inference] omlx status=${status}`);
}

function logPressureHold(strikes: number, holdMs: number, residentGb: number, requests: number) {
  // Counters only. No model, job or prompt identifiers.
  console.info(`[coding-inference] omlx restart held after memory pressure strikes=${strikes} seconds=${holdMs / 1000} residentGb=${residentGb.toFixed(2)} requests=${requests}`);
}

function logPressureFit(strikes: number, residentGb: number, headroomGb: number) {
  console.info(`[coding-inference] omlx restart fits after memory pressure strikes=${strikes} residentGb=${residentGb.toFixed(2)} headroomGb=${headroomGb.toFixed(2)}`);
}

function recordReading(residency: Residency, weightsGb: number, {resident, headroomGb, swapUsedGb}: OmlxMemoryReading) {
  if (!resident) {
    // A new cold load in the same session starts a new worker generation. Keep the larger cost.
    const earlier = measuredResidentGb(residency, weightsGb);
    if (earlier !== undefined) residency.earlierGb = earlier;
    residency.baseline = {headroomGb, swapUsedGb};
    residency.lowestGb = residency.peakSwapGb = residency.beforeCloseGb = residency.afterExitGb = undefined;
    return;
  }
  residency.lowestGb = Math.min(residency.lowestGb ?? headroomGb, headroomGb);
  if (swapUsedGb !== null) residency.peakSwapGb = Math.max(residency.peakSwapGb ?? swapUsedGb, swapUsedGb);
}

// Observed: the deepest headroom loss while the worker was resident, against the reading that
// admitted its cold load, plus swap that grew meanwhile. Released: what its proven exit freed,
// between a reading taken beside the same live generation just before close and one just after
// that close proved its exit. Only when both exist is the charge at least what the exit freed, and
// at most that plus swap growth plus whatever was still missing after the exit up to the size of
// its own weight files, which may stay in file cache. Anything beyond that belonged to other use.
// Without both readings the observed peak stands. Headroom that came back between the deepest
// reading and the one before close, while the worker was still live, is ambiguous: another load
// that left, or this worker's own peak that shrank. Up to `repeatedGb`, the amount the previous
// strike of this model also showed, a repeating pattern is charged as the worker's own.
function ambiguousGb({lowestGb, beforeCloseGb, afterExitGb}: Residency): number {
  return lowestGb !== undefined && beforeCloseGb !== undefined && afterExitGb !== undefined
    ? Math.max(0, beforeCloseGb - lowestGb) : 0;
}

function measuredResidentGb(residency: Residency, weightsGb: number, repeatedGb = 0): number | undefined {
  const {baseline, lowestGb, peakSwapGb, beforeCloseGb, afterExitGb, earlierGb} = residency;
  const swapGb = baseline && baseline.swapUsedGb !== null && peakSwapGb !== undefined ? Math.max(0, peakSwapGb - baseline.swapUsedGb) : 0;
  const observedGb = baseline && lowestGb !== undefined ? Math.max(0, baseline.headroomGb - lowestGb) + swapGb : undefined;
  let current = observedGb;
  if (beforeCloseGb !== undefined && afterExitGb !== undefined) {
    const releasedGb = Math.max(0, afterExitGb - beforeCloseGb);
    const missingGb = baseline ? Math.min(weightsGb, Math.max(0, baseline.headroomGb - afterExitGb)) : 0;
    const upperGb = releasedGb + missingGb + swapGb + Math.min(ambiguousGb(residency), repeatedGb);
    current = observedGb === undefined ? upperGb : Math.min(Math.max(observedGb, releasedGb), upperGb);
  }
  return current === undefined ? earlierGb : Math.max(current, earlierGb ?? 0);
}

async function awaitPreparation<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void pending.catch(() => undefined);
    signal.throwIfAborted();
  }
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([pending, stopped]); }
  finally { signal.removeEventListener('abort', abort); }
}

export function logCodingOmlxFailure(error: OmlxTransportError) {
  // These fields come from the transport's closed enums and counters only.
  console.info('[coding-inference] omlx request ended', JSON.stringify({
    kind: error.kind, dispatched: error.dispatched, emitted: error.emitted,
    settled: error.settled, diagnostics: error.diagnostics,
  }));
}

export function createCodingOmlxRuntime({
  prepare = preparePackagedOmlxLaunch,
  sample = ramPolice.sample,
  log = logState,
  idleMs = WORKER_IDLE_MS,
  pressureWaitMs = PRESSURE_WAIT_MS,
  now = () => performance.now(),
  probe, readEngine,
  workerMemoryGiB = () => omlxWorkerMemoryGiB(getCachedRuntimePreferences().ram),
  memorySampleMs = MEMORY_SAMPLE_MS,
  releaseIdle,
}: {
  prepare?: typeof preparePackagedOmlxLaunch;
  sample?: typeof ramPolice.sample;
  log?: (status: OmlxStatus) => void;
  idleMs?: number;
  pressureWaitMs?: number;
  now?: () => number;
  probe?: (connection: OmlxConnection, signal: AbortSignal) => Promise<boolean>;
  readEngine?: (connection: OmlxConnection, signal: AbortSignal) => Promise<EngineHealthReading>;
  workerMemoryGiB?: () => number;
  memorySampleMs?: number;
  /** May release idle optional helpers (Recall) once for a cold load a reading refused. True only after a confirmed exit. */
  releaseIdle?: () => Promise<boolean>;
} = {}) {
  let session: Session | undefined;
  let starting: Promise<Session | undefined> | undefined;
  let preparing: AbortController | undefined;
  let stopping: Promise<boolean> | undefined;
  let packageRetryAt = 0;
  let packageRetryKey: string | undefined;
  let packageRefusal: OmlxPackageRefusal = 'release-unavailable';
  let pressureHold: PressureHold | undefined;
  let stops = 0;

  // A generation that served a request and then lost one to memory pressure showed that its
  // load does not fit beside current use, which includes the direct worker's copy of the same
  // model. Its retirement frees that memory, so cold admission from declared weights alone would
  // admit the same load again. The hold keeps the cost that was actually measured, never less than
  // the weights. Positive reuse without pressure clears the count.
  // The hold belongs to the model identity, so saving new RAM limits (which changes the worker
  // ceiling) skips only the time hold, never the measured fit. The latest strike's measurement
  // replaces an earlier one, so a mismeasured strike can be relearned.
  function settlePressureHold(owner: Session) {
    if (owner.pressureRefused && owner.admissions > 0) {
      const prior = pressureHold?.key === owner.holdKey ? pressureHold : undefined;
      const strikes = (prior?.strikes ?? 0) + 1;
      const holdMs = Math.min(OMLX_MAX_PRESSURE_HOLD_MS, OMLX_PRESSURE_HOLD_MS * 2 ** Math.min(16, strikes - 1));
      const measuredGb = measuredResidentGb(owner.residency, owner.weightsGiB, prior?.ambiguousGb ?? 0);
      const residentGb = Math.max(owner.weightsGiB, measuredGb ?? prior?.residentGb ?? 0);
      const requests = Math.max(1, owner.refusedRequests);
      pressureHold = {key: owner.holdKey, memoryGiB: owner.memoryGiB, strikes, until: now() + holdMs, recheckAt: 0,
        residentGb, weightsGb: owner.weightsGiB, requests, ambiguousGb: ambiguousGb(owner.residency)};
      try { logPressureHold(strikes, holdMs, residentGb, requests); } catch { /* Diagnostics cannot change custody. */ }
    } else if (!owner.pressureRefused && owner.admissions > 1 && pressureHold?.key === owner.holdKey) {
      pressureHold = undefined;
    }
  }

  // Counts only when this same generation positively reported the model resident before the reading
  // and was still live after it, so the close that follows retires it after the reading.
  async function headroomBesideLiveWorker(owner: Session): Promise<number | undefined> {
    const bound = AbortSignal.timeout(Math.min(memorySampleMs, PRE_CLOSE_SAMPLE_MS));
    const generation = await owner.supervisor.residentGeneration(owner.model, bound).catch(() => undefined);
    if (!generation || bound.aborted) return undefined;
    const reading = await freshHeadroom(bound);
    return reading && owner.supervisor.isLive(generation) ? reading.headroomGb : undefined;
  }

  async function freshHeadroom(signal: AbortSignal): Promise<Awaited<ReturnType<typeof sample>> | undefined> {
    const startedAt = Date.now();
    try {
      const reading = await awaitPreparation(Promise.resolve().then(() => sample()),
        AbortSignal.any([signal, AbortSignal.timeout(memorySampleMs)]));
      return isFreshReading(reading, startedAt) && Number.isFinite(reading.headroomGb) ? reading : undefined;
    } catch { return undefined; }
  }

  // After the time hold, restart only when a fresh reading under the current RAM limits shows that
  // a worker costing the measured amount would still admit as many concurrent requests as were
  // active when it was refused, by the budget's own projection for that many.
  // A fresh reading that does not fit may first let idle optional helpers (Recall) give way once; only a further
  // fresh reading after their confirmed exit, judged by the same rule, can restart the worker.
  async function fitsMeasuredResident(hold: PressureHold, signal: AbortSignal): Promise<boolean> {
    for (let released = false; ; released = true) {
      const reading = await freshHeadroom(signal);
      signal.throwIfAborted();
      if (!reading) return false;
      const projectedGb = hold.requests <= 1 ? OMLX_REQUEST_ALLOWANCE_GIB
        : hold.weightsGb + hold.requests * OMLX_REQUEST_ALLOWANCE_GIB;
      const fits = hasMemoryHeadroom({...reading, headroomGb: reading.headroomGb - hold.residentGb}, Date.parse(reading.sampledAt), projectedGb);
      if (fits) try { logPressureFit(hold.strikes, hold.residentGb, reading.headroomGb); } catch { /* Diagnostics only. */ }
      if (fits || released || !releaseIdle
        || !await Promise.resolve().then(releaseIdle).then(value => value === true, () => false)) return fits;
      signal.throwIfAborted();
    }
  }

  function scheduleIdle(owner: Session) {
    clearTimeout(owner.idleTimer);
    owner.idleTimer = setTimeout(() => {
      if (session === owner && owner.uses === 0) void stop().catch(() => undefined);
    }, idleMs);
    owner.idleTimer.unref();
  }

  async function endUse(owner: Session, fallingBack: boolean) {
    owner.uses--;
    owner.retireWhenIdle ||= fallingBack;
    if (session !== owner || owner.uses !== 0) return;
    if (!stopping && !owner.retireWhenIdle) { scheduleIdle(owner); return; }
    if (!await (stopping ?? stop()) && fallingBack) throw new CodingInferenceCustodyUnknown();
  }

  async function prepareSession(modelPath: string, modelSnapshot: string, modelFingerprint: string, approvedDirectory: true | undefined, key: string, holdKey: string, memoryGiB: number) {
    if (session) return session.key === key ? session : undefined;
    if (stopping || (key === packageRetryKey && Date.now() < packageRetryAt)) return undefined;
    if (!starting) {
      const lifecycle = new AbortController();
      preparing = lifecycle;
      starting = (async () => {
        packageRefusal = 'release-unavailable';
        const native = await prepare({
          modelPath, modelSnapshot, modelFingerprint, approvedDirectory, slots: SLOTS, memoryGiB,
          signal: lifecycle.signal,
          onUnavailable: reason => { packageRefusal = reason; },
        });
        if (!native || lifecycle.signal.aborted) {
          if (!lifecycle.signal.aborted) {
            packageRetryAt = Date.now() + PACKAGE_RETRY_MS;
            packageRetryKey = key;
            log('unavailable');
          }
          return undefined;
        }
        packageRetryAt = 0;
        packageRetryKey = undefined;
        const supervisor = new OmlxSupervisor({
          launch: native.launch, startupMs: WORKER_STARTUP_MS, retireMs: 1_500, probe, readEngine,
          log(status) {
            // Invalidate only after proof of exit, or when launch never acquired a child.
            if (status === 'backoff' || status === 'stopped') budget.retireModel(key);
            log(status);
          },
        });
        const residency: Residency = {};
        const budget = new OmlxMemoryBudget({
          maxReservedGb: memoryGiB, maxConcurrent: SLOTS, sample, releaseIdle,
          observeResident: (observedKey, signal) => observedKey === key
            ? supervisor.observeResident(native.modelId, signal) : Promise.resolve(undefined),
          observeReading: reading => { if (reading.modelKey === key) recordReading(residency, native.weightsGiB, reading); },
        });
        session = { key, holdKey, memoryGiB, model: native.modelId, weightsGiB: native.weightsGiB, lifecycle, supervisor, budget,
          uses: 0, admissions: 0, pressureRefused: false, refusedRequests: 0, retireWhenIdle: false, residency };
        scheduleIdle(session);
        return session;
      })().finally(() => { starting = undefined; preparing = undefined; });
    }
    const result = await starting;
    return result?.key === key && !stopping ? result : undefined;
  }

  async function acquire(model: CodingModelIdentity, signal: AbortSignal,
    refuse?: (reason: CodingOmlxAcquireRefusal) => void): Promise<CodingInferenceLease | undefined> {
    const declined = (reason: CodingOmlxAcquireRefusal) => { refuse?.(reason); return undefined; };
    signal.throwIfAborted();
    if (stopping) return declined('engine-stopping');
    if (!model.modelPath || !model.modelSnapshot || !/^[a-f0-9]{40}$/.test(model.modelSnapshot)
      || !model.modelFingerprint || !/^[a-f0-9]{64}$/.test(model.modelFingerprint)) return declined('model-identity-unavailable');
    const memoryGiB = workerMemoryGiB();
    if (!Number.isSafeInteger(memoryGiB) || memoryGiB <= OMLX_REQUEST_ALLOWANCE_GIB || memoryGiB > MAX_OMLX_MEMORY_GIB) {
      if (session?.uses === 0 && !await stop()) throw new CodingInferenceCustodyUnknown();
      return declined('memory-capacity');
    }
    const holdKey = JSON.stringify([model.modelPath, model.modelSnapshot, model.modelFingerprint, model.approvedDirectory ?? false]);
    const key = JSON.stringify([model.modelPath, model.modelSnapshot, model.modelFingerprint, model.approvedDirectory ?? false, memoryGiB]);
    // Only a new generation is held. A resident worker keeps its ordinary admission, and a held
    // model does not retire another model's idle worker.
    const held = pressureHold?.key === holdKey && (!session || session.key !== key && session.uses === 0) ? pressureHold : undefined;
    if (held) {
      if (held.memoryGiB === memoryGiB && now() < held.until || now() < held.recheckAt) return declined('memory-recheck');
      const stopsBefore = stops;
      if (!await fitsMeasuredResident(held, signal)) {
        held.recheckAt = now() + OMLX_FIT_RECHECK_MS;
        return declined('memory-recheck');
      }
      // A Stop that began and settled during the reading must not be followed by a new worker.
      if (stopping || stops !== stopsBefore) return declined('engine-stopping');
    }
    if (session && session.key !== key && session.uses === 0 && !await stop()) throw new CodingInferenceCustodyUnknown();
    // RAM limits saved while this call waited change the worker ceiling. A new worker is never
    // prepared with the ceiling read before that wait; the next step reads the new one.
    if (session?.key !== key && workerMemoryGiB() !== memoryGiB) return declined('memory-capacity');
    const owner = await awaitPreparation(prepareSession(model.modelPath, model.modelSnapshot, model.modelFingerprint,
      model.approvedDirectory, key, holdKey, memoryGiB), signal);
    signal.throwIfAborted();
    if (stopping) return declined('engine-stopping');
    if (!owner) return declined(session ? 'different-model-active' : packageRefusal);
    if (owner.supervisor.doctor().status === 'retirement-unconfirmed') throw new CodingInferenceCustodyUnknown();
    clearTimeout(owner.idleTimer);
    owner.uses++;

    let reservation: OmlxMemoryLease | undefined;
    let retain = false;
    let leased = false;
    let fallingBack = false;
    try {
      reservation = await owner.budget.acquire({
        modelKey: key,
        weightsGb: owner.weightsGiB,
        requestGb: OMLX_REQUEST_ALLOWANCE_GIB,
      }, signal, pressureWaitMs);
      const connection = await owner.supervisor.getConnection(signal, refuse, reservation.residentConnection);
      if (!connection) {
        const current = owner.supervisor.doctor().status;
        if (current === 'retirement-unconfirmed' || current === 'retiring') {
          retain = true;
          throw new CodingInferenceCustodyUnknown();
        }
        if (current === 'backoff' || current === 'stopped') reservation.retire();
        fallingBack = true;
        return;
      }
      signal.throwIfAborted();
      const reserved = reservation;
      retain = leased = true;
      owner.admissions++;
      let released = false;
      return {
        client: new OmlxClient({port: connection.port, apiKey: connection.apiKey,
          residentOnly: reserved.residentConnection !== undefined}),
        model: owner.model,
        async retire() {
          const retired = await owner.supervisor.retire(connection);
          if (retired) reserved.retire();
          else if (!released) {
            // No caller can reuse this lease. Keep its physical reservation until
            // the supervisor proves that the exact worker exited.
            released = true;
            await endUse(owner, false);
          }
          return retired;
        },
        async release(fallback = false) {
          if (released) return;
          released = true;
          reserved.release();
          await endUse(owner, fallback);
        },
      };
    } catch (error) {
      if (!(error instanceof OmlxMemoryRefusal)) throw error;
      signal.throwIfAborted();
      // A wait behind busy slots or the reservation ceiling is not evidence about this Mac's memory.
      if (error.kind === 'pressure' && error.memoryDenied) {
        owner.pressureRefused = true;
        // Requests already reserved on this worker, plus the refused one.
        owner.refusedRequests = Math.max(owner.refusedRequests, Math.min(SLOTS, owner.budget.slotCounts().reserved + 1));
      }
      fallingBack = true;
      return declined(error.kind === 'pressure' ? error.waitReason ?? 'memory-unverified'
        : error.kind === 'capacity' ? 'memory-capacity' : 'engine-stopping');
    } finally {
      if (!retain) reservation?.release();
      if (!leased) await endUse(owner, fallingBack);
    }
  }

  function stop(): Promise<boolean> {
    if (stopping) return stopping;
    stops++;
    preparing?.abort();
    stopping = (async () => {
      await starting?.catch(() => undefined);
      const owner = session;
      if (!owner) return true;
      clearTimeout(owner.idleTimer);
      owner.lifecycle.abort();
      owner.budget.close();
      // A struck worker's own release is measured between bounded readings beside its live
      // generation just before close and just after close proves its exit, before this turn's
      // direct fallback starts. A missing reading leaves only the resident readings; it never
      // delays custody beyond the probe and sample bounds.
      if (owner.pressureRefused && owner.admissions > 0) owner.residency.beforeCloseGb = await headroomBesideLiveWorker(owner);
      if (!await owner.supervisor.close()) return false;
      owner.budget.retireModel(owner.key);
      if (session === owner) session = undefined;
      if (owner.residency.beforeCloseGb !== undefined) {
        owner.residency.afterExitGb = (await freshHeadroom(new AbortController().signal))?.headroomGb;
      }
      settlePressureHold(owner);
      return true;
    })().finally(() => { stopping = undefined; });
    return stopping;
  }

  return {
    acquire, stop,
    async refreshEngine() { await session?.supervisor.refreshEngine(); },
    engine(): CodingEngineOverview['engine'] {
      const reading = session?.supervisor.engineReading();
      if (!reading || !session) return null;
      return reading.state === 'observed' ? {...reading, slots: session.budget.slotCounts()} : reading;
    },
    doctor(): OmlxDoctor {
      return session?.supervisor.doctor() ?? {
        version: OMLX_VERSION, status: packageRetryAt ? 'unavailable' : 'stopped', port: null,
      };
    },
  };
}

const codingOmlx = createCodingOmlxRuntime({
  // Loaded only after a refusal, so start-up order and the import graph are unchanged.
  releaseIdle: () => import('../semanticRecall.js').then(recall => recall.releaseIdleSemanticHelper()),
});
export const acquireCodingOmlx = codingOmlx.acquire;
export const codingOmlxDoctor = codingOmlx.doctor;
export const refreshCodingOmlxEngine = codingOmlx.refreshEngine;
export const codingOmlxEngine = codingOmlx.engine;

export {sweepStaleOmlxState} from './nativeLaunch.js';

export async function stopCodingOmlx() {
  if (!await codingOmlx.stop()) throw new CodingInferenceCustodyUnknown();
}
