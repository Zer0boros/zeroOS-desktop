import type {CodingEngineStatus, EngineHealthReading, TimedEngineReading} from '../../shared/contracts/codingEngineOverview.js';
import {randomBytes} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {OmlxClient} from './client.js';

export const OMLX_VERSION = '0.8.2';
const LOOPBACK = '127.0.0.1';

export type OmlxConnection = Readonly<{port: number; apiKey: string}>;
export type OmlxLaunchRequest = Readonly<{host: typeof LOOPBACK; port: 0; apiKey: string}>;
export type OmlxSourceRefusal = 'app-selection-changed' | 'app-root-changed' | 'app-resources-changed'
  | 'app-seal-changed' | 'app-interpreter-changed';
export type OmlxConnectionRefusal = OmlxSourceRefusal | 'source-unavailable' | 'worker-unavailable'
  | 'worker-backoff' | 'worker-retiring' | 'worker-startup' | 'worker-health' | 'worker-changed';
export type OmlxChild = {
  ready: Promise<{host: string; port: number; version: string}>;
  /** Resolves only after the owned process and its launch scope have retired. */
  exited: Promise<void>;
  endInput(): void;
  signal(signal: 'SIGTERM' | 'SIGKILL'): void;
  /** Cheap observation of the selected external bundle while a verified worker is warm. */
  sourceAvailable?(refuse?: (reason: OmlxSourceRefusal) => void): boolean;
};
export type OmlxLaunch = (request: OmlxLaunchRequest) => OmlxChild;
export type OmlxStatus = CodingEngineStatus;
export type OmlxDoctor = Readonly<{version: string; status: OmlxStatus; port: number | null}>;

type Probe = (connection: OmlxConnection, signal: AbortSignal) => Promise<boolean>;
type Active = {
  child: OmlxChild;
  abort: AbortController;
  connection?: OmlxConnection;
  ready: Promise<OmlxConnection | undefined>;
  retirement?: Promise<boolean>;
  exited: boolean;
  readyAt?: number;
  observation?: {attemptAt: number; pending: Promise<void>; reading: TimedEngineReading | null};
};
type Options = {
  launch?: OmlxLaunch;
  probe?: Probe;
  readEngine?: (connection: OmlxConnection, signal: AbortSignal) => Promise<EngineHealthReading>;
  log?: (event: OmlxStatus) => void;
  now?: () => number;
  startupMs?: number;
  probeMs?: number;
  retireMs?: number;
  backoffMs?: number;
  maxBackoffMs?: number;
};

async function health(connection: OmlxConnection, signal: AbortSignal): Promise<boolean> {
  await new OmlxClient(connection).health(signal);
  return true;
}

function until<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  if (signal.aborted) {
    // The operation may already be in flight inside an injected launcher.
    void operation.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const stop = () => { signal.removeEventListener('abort', stop); reject(signal.reason); };
    signal.addEventListener('abort', stop, {once: true});
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop)).catch(() => {});
  });
}

/** Owns one authenticated, loopback-only launch generation. A lost transport does not prove retirement. */
export class OmlxSupervisor {
  private active?: Active;
  private readonly retired = new WeakSet<OmlxConnection>();
  private closed = false;
  private retryAt = 0;
  private failures = 0;
  private status: OmlxStatus;
  private readonly now: () => number;
  private readonly probe: Probe;

  constructor(private readonly options: Options = {}) {
    this.now = options.now ?? Date.now;
    this.probe = options.probe ?? health;
    this.status = options.launch ? 'stopped' : 'unavailable';
  }

  doctor(): OmlxDoctor {
    return {version: OMLX_VERSION, status: this.status, port: this.status === 'ready' ? this.active?.connection?.port ?? null : null};
  }

  private setStatus(status: OmlxStatus) {
    if (status === this.status) return;
    this.status = status;
    try { this.options.log?.(status); } catch { /* diagnostics cannot change custody */ }
  }

  private backoff() {
    if (this.closed) { this.setStatus('stopped'); return; }
    const delay = Math.min(this.options.maxBackoffMs ?? 30_000,
      (this.options.backoffMs ?? 500) * 2 ** Math.min(16, this.failures++));
    this.retryAt = this.now() + delay;
    this.setStatus('backoff');
  }

  private observeExit(owner: Active) {
    owner.exited = true;
    owner.abort.abort();
    if (owner.connection) this.retired.add(owner.connection);
    if (this.active !== owner) return;
    this.active = undefined;
    if (owner.readyAt !== undefined && this.now() - owner.readyAt >= 30_000) this.failures = 0;
    this.backoff();
  }

  private begin(): Active | undefined {
    if (!this.options.launch || this.closed || this.now() < this.retryAt) return undefined;
    const apiKey = randomBytes(32).toString('hex');
    let child: OmlxChild;
    try { child = this.options.launch({host: LOOPBACK, port: 0, apiKey}); }
    catch { this.backoff(); return undefined; }
    const owner: Active = {child, abort: new AbortController(), ready: Promise.resolve(undefined), exited: false};
    this.active = owner;
    this.setStatus('starting');
    void child.exited.then(() => this.observeExit(owner), () => {
      owner.abort.abort();
      if (this.active === owner) this.setStatus('retirement-unconfirmed');
    });
    owner.ready = this.start(owner, apiKey);
    return owner;
  }

  private async start(owner: Active, apiKey: string): Promise<OmlxConnection | undefined> {
    const signal = AbortSignal.any([owner.abort.signal, AbortSignal.timeout(this.options.startupMs ?? 6_000)]);
    try {
      const frame = await until(owner.child.ready, signal);
      if (frame.version !== OMLX_VERSION || frame.host !== LOOPBACK
        || !Number.isSafeInteger(frame.port) || frame.port < 1024 || frame.port > 65535) throw Error('Invalid oMLX readiness.');
      const connection = Object.freeze(Object.defineProperty({port: frame.port}, 'apiKey', {value: apiKey})) as OmlxConnection;
      while (!signal.aborted) {
        if (await this.isHealthy(connection, signal)) {
          signal.throwIfAborted();
          owner.connection = connection;
          owner.readyAt = this.now();
          this.setStatus('ready');
          return connection;
        }
        await wait(100, undefined, {signal});
      }
    } catch { /* retire the exact failed generation below */ }
    await this.retireOwned(owner);
    return undefined;
  }

  private async isHealthy(connection: OmlxConnection, parent: AbortSignal): Promise<boolean> {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(this.options.probeMs ?? 500)]);
    if (signal.aborted) return false;
    try { return await until(this.probe(connection, signal), signal) && !signal.aborted; }
    catch { return false; }
  }

  private sourceAvailable(owner: Active, refuse?: (reason: OmlxConnectionRefusal) => void): boolean {
    let reason: OmlxConnectionRefusal = 'source-unavailable';
    const available = owner.child.sourceAvailable?.(value => { reason = value; }) !== false;
    if (!available) refuse?.(reason);
    return available;
  }

  private observableWorker() {
    const owner = this.active;
    if (!owner || this.closed || owner.retirement || owner.abort.signal.aborted || this.status !== 'ready') return;
    try { if (this.sourceAvailable(owner)) return owner; }
    catch { /* A failed source check makes a reading unavailable. */ }
    owner.observation = undefined;
  }

  engineReading(): TimedEngineReading | null {
    return this.observableWorker()?.observation?.reading ?? null;
  }

  /** Requested only by the Admin Overview. Never acquires a worker, lease or idle extension. */
  async refreshEngine(): Promise<void> {
    const owner = this.observableWorker();
    const connection = owner?.connection;
    if (!owner || !connection) return;
    const now = this.now();
    const previous = owner.observation;
    if (previous && now >= previous.attemptAt && now - previous.attemptAt < 5_000) return previous.pending;
    const sample = {attemptAt: now, pending: Promise.resolve(), reading: null as TimedEngineReading | null};
    owner.observation = sample;
    const signal = AbortSignal.any([owner.abort.signal, AbortSignal.timeout(this.options.probeMs ?? 500)]);
    const read = this.options.readEngine ?? ((target, stop) => new OmlxClient(target).engineHealth(stop));
    sample.pending = (async () => {
      try {
        const result = await until(read(connection, signal), signal);
        if (!signal.aborted && this.observableWorker() === owner && owner.observation === sample) {
          sample.reading = {...result, observedAt: now};
        }
      } catch { /* A missing observation does not change worker custody or status. */ }
    })();
    await sample.pending;
  }

  /** An observation may only describe the existing generation. It never starts a worker. */
  async observeResident(model: string, signal: AbortSignal): Promise<{connection: OmlxConnection; bytes: number} | undefined> {
    const owner = this.active;
    const connection = owner?.connection;
    if (!owner || !connection || owner.retirement || this.closed || !this.sourceAvailable(owner)) return;
    const lifecycle = AbortSignal.any([signal, owner.abort.signal]);
    try {
      const bytes = await new OmlxClient(connection).residentBytes(model, lifecycle);
      if (bytes && this.active === owner && !owner.retirement && !this.closed && this.sourceAvailable(owner)) {
        return {connection, bytes};
      }
    } catch { /* A missing observation keeps the full model charge. */ }
  }

  /** Observation only: the live generation, when its worker positively reports this model resident.
   * It never starts or retires a worker. */
  async residentGeneration(model: string, signal: AbortSignal): Promise<object | undefined> {
    const owner = this.active;
    const seen = owner && await this.observeResident(model, signal);
    return seen && this.isLive(owner) && seen.connection === owner.connection ? owner : undefined;
  }

  /** Observation only: whether that generation is still the live one, neither exited nor retiring. */
  isLive(generation: object | undefined): boolean {
    const owner = this.active;
    return !!owner && owner === generation && !owner.exited && !owner.retirement && !this.closed;
  }

  async getConnection(signal?: AbortSignal, refuse?: (reason: OmlxConnectionRefusal) => void,
    residentConnection?: object): Promise<OmlxConnection | undefined> {
    signal?.throwIfAborted();
    if (this.closed) { refuse?.('worker-unavailable'); return; }
    // A warm memory reservation did not authorize starting a new worker.
    if (residentConnection && this.active?.connection !== residentConnection) { refuse?.('worker-changed'); return; }
    const owner = this.active ?? this.begin();
    if (!owner) { refuse?.(this.status === 'backoff' ? 'worker-backoff' : 'worker-unavailable'); return; }
    if (owner.retirement) { refuse?.('worker-retiring'); return; }
    if (!owner.connection) {
      const connection = await until(owner.ready, signal);
      if (!connection) { refuse?.('worker-startup'); return; }
      if (this.active !== owner || owner.retirement || this.closed) { refuse?.('worker-changed'); return; }
      if (this.sourceAvailable(owner, refuse)) return connection;
      await this.retireOwned(owner);
      signal?.throwIfAborted();
      return;
    }
    if (!this.sourceAvailable(owner, refuse)) {
      await this.retireOwned(owner);
      signal?.throwIfAborted();
      return;
    }
    const lifecycle = signal ? AbortSignal.any([signal, owner.abort.signal]) : owner.abort.signal;
    const usable = await this.isHealthy(owner.connection, lifecycle);
    signal?.throwIfAborted();
    if (this.active !== owner || owner.retirement || this.closed) { refuse?.('worker-changed'); return; }
    if (usable) {
      if (this.sourceAvailable(owner, refuse)) return owner.connection;
    } else refuse?.('worker-health');
    await this.retireOwned(owner);
    signal?.throwIfAborted();
  }

  /** A stale or foreign token may never stop a newer launch. */
  async retire(connection: OmlxConnection): Promise<boolean> {
    if (this.retired.has(connection)) return true;
    if (!this.active || this.active.connection !== connection) return false;
    return this.retireOwned(this.active);
  }

  private retireOwned(owner: Active): Promise<boolean> {
    if (owner.exited) return Promise.resolve(true);
    if (owner.retirement) return owner.retirement;
    owner.retirement = this.stop(owner);
    return owner.retirement;
  }

  private async stop(owner: Active): Promise<boolean> {
    this.setStatus('retiring');
    owner.abort.abort();
    const retired = async () => {
      try { await until(owner.child.exited, AbortSignal.timeout(this.options.retireMs ?? 750)); return true; }
      catch { return false; }
    };
    try { owner.child.endInput(); } catch { /* wait or signal the live handle */ }
    if (await retired()) return true;
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      try { owner.child.signal(signal); } catch { /* the signal is never a retirement receipt */ }
      if (await retired()) return true;
    }
    if (this.active === owner) this.setStatus('retirement-unconfirmed');
    return false;
  }

  async close(): Promise<boolean> {
    this.closed = true;
    if (this.active) return this.retireOwned(this.active);
    this.setStatus('stopped');
    return true;
  }
}
