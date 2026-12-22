import type { RamPoliceStatus } from '../ramPolice.js';

export type MemoryObservation = Pick<RamPoliceStatus, 'sampledAt' | 'headroomGb' | 'pressureLevel' | 'swapRisingFast'> & {
  policy: Pick<RamPoliceStatus['policy'], 'heavyWorkAllowed' | 'optionalLoadHeadroomGb' | 'highHeadroomGb'>
    & Partial<Pick<RamPoliceStatus['policy'], 'emergencyReserveGb' | 'trigger'>>;
  swap?: Pick<RamPoliceStatus['swap'], 'usedGb'>;
};
/** A fresh RAM reading this budget evaluated. `resident` is true when this worker generation already
 * held its reservation record, false only for the reading that admitted the generation's cold load. */
export type OmlxMemoryReading = Readonly<{ modelKey: string; resident: boolean; headroomGb: number; swapUsedGb: number | null }>;
type BudgetOptions = {
  maxReservedGb: number;
  sample: () => Promise<MemoryObservation>;
  observeResident?: (modelKey: string, signal: AbortSignal) => Promise<{ connection: object; bytes: number } | undefined>;
  /** Observation only. It cannot grant, refuse or delay a request. */
  observeReading?: (reading: OmlxMemoryReading) => void;
  /** A cold load that a reading did not grant may release idle optional helpers (Recall) once. True only after a
   * confirmed exit; the next pass then judges a fresh reading by the same rule. It cannot grant by itself. */
  releaseIdle?: () => Promise<boolean>;
  maxConcurrent?: number;
  maxQueued?: number;
  pollMs?: number;
};
export type OmlxMemoryRequest = Readonly<{
  modelKey: string;
  weightsGb: number;
  requestGb: number;
}>;
export type OmlxMemoryLease = Readonly<{
  residentConnection?: object;
  release: () => void;
  retire: () => void;
}>;
type Refusal = 'pressure' | 'capacity' | 'cancelled' | 'closed';
type Resident = Pick<OmlxMemoryRequest, 'modelKey' | 'weightsGb'>;
type Reservation = { resident: Resident; requestGb: number };
// Observations only. These never decide whether to admit or retry a request.
export type OmlxWaitReason = 'reservation-wait' | 'memory-unverified' | 'memory-limit';
type Waiter = {
  waitReason: OmlxWaitReason;
  request: OmlxMemoryRequest;
  signal: AbortSignal;
  deadline: number;
  memoryDenied: boolean;
  releasedIdle: boolean;
  timer: ReturnType<typeof setTimeout>;
  abort: () => void;
  resolve: (lease: OmlxMemoryLease) => void;
  reject: (error: Error) => void;
};

export class OmlxMemoryRefusal extends Error {
  readonly notStarted = true;
  /** memoryDenied: the existing restart policy counts a rejected sample, even if stale.
   * waitReason describes the observation separately without changing that policy. */
  constructor(readonly kind: Refusal, readonly memoryDenied = false, readonly waitReason?: OmlxWaitReason) {
    super(kind === 'pressure' ? 'oMLX is waiting for memory.'
      : kind === 'capacity' ? 'oMLX inference capacity is unavailable.'
      : kind === 'cancelled' ? 'oMLX inference was cancelled before admission.'
      : 'oMLX inference is closed.');
  }
}

/** Additional reservation for already-authorized inference. This cannot admit a Coding task. */
export class OmlxMemoryBudget {
  private readonly waiters: Waiter[] = [];
  private readonly residents = new Map<string, Resident>();
  private readonly requests = new Set<Reservation>();
  private readonly maxConcurrent: number;
  private readonly maxQueued: number;
  private readonly pollMs: number;
  private reading = false;
  private closed = false;
  private poll?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: BudgetOptions) {
    this.maxConcurrent = options.maxConcurrent ?? 3;
    this.maxQueued = options.maxQueued ?? 16;
    this.pollMs = options.pollMs ?? 1000;
    if (!Number.isFinite(options.maxReservedGb) || options.maxReservedGb <= 0
      || !Number.isSafeInteger(this.maxConcurrent) || this.maxConcurrent < 1 || this.maxConcurrent > 3
      || !Number.isSafeInteger(this.maxQueued) || this.maxQueued < 1 || this.maxQueued > 64
      || !Number.isSafeInteger(this.pollMs) || this.pollMs < 1 || this.pollMs > 30_000) {
      throw new TypeError('Invalid oMLX inference budget.');
    }
  }

  /** Reservations and queued requests across this worker. No job or model identifiers. */
  slotCounts() {
    return {reserved: this.requests.size, waiting: this.waiters.length, limit: this.maxConcurrent};
  }

  acquire(request: OmlxMemoryRequest, signal: AbortSignal, waitMs: number): Promise<OmlxMemoryLease> {
    if (this.closed) return Promise.reject(new OmlxMemoryRefusal('closed'));
    if (signal.aborted) return Promise.reject(new OmlxMemoryRefusal('cancelled'));
    const { modelKey, weightsGb, requestGb } = request;
    if (!Number.isSafeInteger(waitMs) || waitMs <= 0 || waitMs > 2 ** 31 - 1
      || !modelKey || modelKey.length > 512 || !Number.isFinite(weightsGb) || weightsGb <= 0
      || !Number.isFinite(requestGb) || requestGb <= 0 || weightsGb + requestGb > this.options.maxReservedGb
      || this.hasInconsistentWeights(request) || this.waiters.length >= this.maxQueued) {
      return Promise.reject(new OmlxMemoryRefusal('capacity'));
    }
    return new Promise((resolve, reject) => {
      const abort = () => this.refuse(waiter, 'cancelled');
      const timer = setTimeout(() => this.refuse(waiter, 'pressure'), waitMs);
      const waiter: Waiter = { waitReason:'reservation-wait', request: { modelKey, weightsGb, requestGb }, signal, deadline: performance.now() + waitMs,
        memoryDenied: false, releasedIdle: false, timer, abort, resolve, reject };
      this.waiters.push(waiter);
      signal.addEventListener('abort', abort, { once: true });
      void this.drain();
    });
  }

  /** For the serialized Supervisor, after it establishes retirement of this worker. */
  retireModel(modelKey: string): void {
    const resident = this.residents.get(modelKey);
    if (resident) this.retire(resident);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.poll);
    this.poll = undefined;
    for (const waiter of [...this.waiters]) this.refuse(waiter, 'closed');
  }

  private retire(resident: Resident): void {
    // Late cleanup may only release reservations belonging to this worker generation.
    if (this.residents.get(resident.modelKey) !== resident) return;
    this.residents.delete(resident.modelKey);
    for (const request of this.requests) {
      if (request.resident === resident) this.requests.delete(request);
    }
    void this.drain();
  }

  private remove(waiter: Waiter): boolean {
    const index = this.waiters.indexOf(waiter);
    if (index < 0) return false;
    this.waiters.splice(index, 1);
    clearTimeout(waiter.timer);
    waiter.signal.removeEventListener('abort', waiter.abort);
    if (!this.waiters.length) {
      clearTimeout(this.poll);
      this.poll = undefined;
    }
    return true;
  }

  private refuse(waiter: Waiter, reason: Refusal): void {
    if (this.remove(waiter)) {
      waiter.reject(new OmlxMemoryRefusal(reason, reason === 'pressure' && waiter.memoryDenied,
        reason === 'pressure' ? waiter.waitReason : undefined));
      void this.drain();
    }
  }

  private hasInconsistentWeights(request: OmlxMemoryRequest): boolean {
    const resident = this.residents.get(request.modelKey);
    return !!resident && resident.weightsGb !== request.weightsGb;
  }

  private projectedGb(request: OmlxMemoryRequest): number {
    let total = request.requestGb;
    if (!this.residents.has(request.modelKey)) total += request.weightsGb;
    for (const resident of this.residents.values()) total += resident.weightsGb;
    for (const active of this.requests) total += active.requestGb;
    return total;
  }

  private canSample(): boolean {
    const next = this.waiters[0];
    return !this.closed && !!next && (this.hasInconsistentWeights(next.request) || (this.requests.size < this.maxConcurrent
      && this.projectedGb(next.request) <= this.options.maxReservedGb));
  }

  private grant(waiter: Waiter, residentConnection?: object): void {
    const { modelKey, weightsGb, requestGb } = waiter.request;
    const resident = this.residents.get(modelKey) ?? { modelKey, weightsGb };
    this.residents.set(modelKey, resident);
    const reservation = { resident, requestGb };
    this.requests.add(reservation);
    waiter.resolve({
      residentConnection,
      release: () => { if (this.requests.delete(reservation)) void this.drain(); },
      retire: () => this.retire(resident),
    });
  }

  private async drain(): Promise<void> {
    if (this.reading || this.poll || !this.canSample()) return;
    this.reading = true;
    try {
      while (this.canSample()) {
        const waiter = this.waiters[0];
        if (this.hasInconsistentWeights(waiter.request)) {
          this.refuse(waiter, 'capacity');
          continue;
        }
        // Once sampling starts the request is no longer just waiting for a slot.
        // A later slow poll must not erase an earlier confirmed refusal.
        if (waiter.waitReason === 'reservation-wait') waiter.waitReason = 'memory-unverified';
        const resident = this.requests.size === 0 && this.residents.size === 1
          ? this.residents.get(waiter.request.modelKey) : undefined;
        const before = resident && await this.observeResident(waiter);
        if (this.waiters[0] !== waiter) continue;
        const startedAt = Date.now();
        const projected = this.projectedGb(waiter.request);
        const held = this.residents.get(waiter.request.modelKey);
        const sample = await Promise.resolve().then(() => this.options.sample()).catch(() => null);
        if (this.waiters[0] !== waiter) continue; // Cancellation or shutdown while sampling.
        if (performance.now() >= waiter.deadline) {
          this.refuse(waiter, 'pressure');
          continue;
        }
        if (!sample) break;
        if (held && this.residents.get(waiter.request.modelKey) === held) this.report(waiter, sample, startedAt, true);
        let residentConnection: object | undefined;
        if (!this.hasHeadroom(sample, startedAt, projected)) {
          waiter.memoryDenied = true;
          if (hasUsableReading(sample, startedAt)) waiter.waitReason = 'memory-limit';
          // A cold load may ask idle optional helpers to give way once. Only the next pass's fresh reading can grant it.
          if (!held && !waiter.releasedIdle && this.options.releaseIdle && isFreshReading(sample, startedAt)
            && await this.releaseIdle(waiter)) continue;
          // A past lease cannot qualify for warm admission. Require a positive live resident
          // observation from the same idle worker before and after the fresh RAM sample.
          const after = before && await this.observeResident(waiter);
          if (this.waiters[0] !== waiter) continue;
          if (performance.now() >= waiter.deadline) {
            this.refuse(waiter, 'pressure');
            continue;
          }
          if (!before || !after || before.connection !== after.connection || this.requests.size !== 0
            || this.residents.get(waiter.request.modelKey) !== resident) break;
          // The exact warm-only connection refuses to load weights. The vendor may
          // serve a text-only variant that omits some of the cold checkpoint's bytes.
          if (!this.hasHeadroom(sample, startedAt, projected - waiter.request.weightsGb)) break;
          residentConnection = after.connection;
        }
        this.remove(waiter);
        if (!held) this.report(waiter, sample, startedAt, false);
        this.grant(waiter, residentConnection);
      }
    } finally {
      this.reading = false;
      if (this.canSample()) this.poll = setTimeout(() => {
        this.poll = undefined;
        void this.drain();
      }, this.pollMs);
    }
  }

  private async releaseIdle(waiter: Waiter): Promise<boolean> {
    const released = await Promise.resolve().then(() => this.options.releaseIdle?.()).then(value => value === true, () => false);
    if (released) waiter.releasedIdle = true;
    return released;
  }

  private async observeResident(waiter: Waiter) {
    try {
      const observation = await this.options.observeResident?.(waiter.request.modelKey, waiter.signal);
      if (observation && Number.isSafeInteger(observation.bytes) && observation.bytes > 0) return observation;
    } catch { /* Failed observations cannot create memory credit. */ }
  }

  private report(waiter: Waiter, sample: MemoryObservation, startedAt: number, resident: boolean): void {
    if (!this.options.observeReading || !isFreshReading(sample, startedAt) || !Number.isFinite(sample.headroomGb)) return;
    const swapUsedGb = sample.swap?.usedGb;
    try {
      this.options.observeReading({ modelKey: waiter.request.modelKey, resident, headroomGb: sample.headroomGb,
        swapUsedGb: typeof swapUsedGb === 'number' && Number.isFinite(swapUsedGb) && swapUsedGb >= 0 ? swapUsedGb : null });
    } catch { /* Observation cannot change admission. */ }
  }

  private hasHeadroom(sample: MemoryObservation, startedAt: number, projectedGb: number): boolean {
    return hasMemoryHeadroom(sample, startedAt, projectedGb);
  }
}

function hasUsableReading(sample: MemoryObservation, startedAt: number): boolean {
  const {policy} = sample;
  return isFreshReading(sample, startedAt) && policy.trigger !== 'telemetry'
    && typeof policy.heavyWorkAllowed === 'boolean' && typeof sample.swapRisingFast === 'boolean'
    && ['normal', 'elevated', 'high', 'critical'].includes(sample.pressureLevel)
    && [sample.headroomGb, policy.optionalLoadHeadroomGb, policy.highHeadroomGb, policy.emergencyReserveGb ?? 0]
      .every(value => Number.isFinite(value) && value >= 0);
}

/** A reading sampled at or after startedAt and not in the future. */
export function isFreshReading(sample: Pick<MemoryObservation, 'sampledAt'>, startedAt: number): boolean {
  const sampledAt = Date.parse(sample.sampledAt);
  return Number.isFinite(sampledAt) && sampledAt >= startedAt && sampledAt <= Date.now();
}

/** The admission rule for one fresh reading taken at or after startedAt. */
export function hasMemoryHeadroom(sample: MemoryObservation, startedAt: number, projectedGb: number): boolean {
  if (!isFreshReading(sample, startedAt)) return false;
  const { optionalLoadHeadroomGb, highHeadroomGb, emergencyReserveGb = 0 } = sample.policy;
  const postLoadFloor = Math.max(highHeadroomGb, emergencyReserveGb);
  // A current optional load must clear policy. Its projected allocation must
  // leave enough headroom for the high and emergency limits that are enabled.
  return sample.policy.heavyWorkAllowed === true && sample.swapRisingFast === false
    && (sample.pressureLevel === 'normal' || sample.pressureLevel === 'elevated')
    && Number.isFinite(sample.headroomGb) && Number.isFinite(optionalLoadHeadroomGb) && optionalLoadHeadroomGb >= 0
    && Number.isFinite(postLoadFloor) && postLoadFloor >= 0
    && sample.headroomGb >= Math.max(optionalLoadHeadroomGb, postLoadFloor) && sample.headroomGb - projectedGb >= postLoadFloor;
}
