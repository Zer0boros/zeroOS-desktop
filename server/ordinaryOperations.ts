import {requiredIdentityBinding} from './identitySelection.js';
import { markSessionRunning } from './stateIntegrity.js';

export type OrdinaryOperationLease = {
  prepare: () => Promise<unknown>;
  release: () => void;
};

export type OrdinaryCaptureGate = {
  signal: AbortSignal;
  assertCurrent: () => void;
  drain: (timeoutMs?: number) => Promise<void>;
  release: () => void;
};

/** Dispatch owns the complete awaited handler, including nested service work.
 * Lifecycle controls never take a lease; their internals close/drain this set. */
export class OrdinaryOperations {
  private backgroundOpen = false;
  private epoch = 0;
  private finalizationFailure: Error | undefined;
  private mode: 'off' | 'running' | 'closed' = 'off';
  private backgrounds = new Set<Promise<void>>();
  private operations = new Map<OrdinaryOperationLease, Promise<void>>();
  private captureAbort: AbortController | null = null;
  private diagnostics = new Map<OrdinaryOperationLease,{kind:'ordinary'|'background';at:number;callsite:string}>();
  private observe(lease:OrdinaryOperationLease,background:boolean){
    if(process.env.ZEROOS_PREVIEW_BACKUP_DIAGNOSTICS!=='1'||requiredIdentityBinding()?.selection.scope!=='preview')return;
    const callsite=(new Error().stack??'').split('\n').flatMap(line=>{
      const found=/\/(server\/[A-Za-z0-9_/-]+\.ts):(\d+):\d+/.exec(line);
      return found&&!found[1].endsWith('/ordinaryOperations.ts')?[`${found[1]}:${found[2]}`]:[];
    }).slice(0,3).join(' <- ')||'unclassified-source';
    this.diagnostics.set(lease,{kind:background?'background':'ordinary',at:performance.now(),callsite});
  }
  private reportCaptureTimeout(owner:OrdinaryOperationLease){
    if(process.env.ZEROOS_PREVIEW_BACKUP_DIAGNOSTICS!=='1'||requiredIdentityBinding()?.selection.scope!=='preview')return;
    const active=[...this.diagnostics].filter(([lease])=>lease!==owner&&this.operations.has(lease));
    const now=performance.now();
    console.error('[backup-capture-drain] '+JSON.stringify({held:active.slice(0,16).map(([,v])=>({kind:v.kind,callsite:v.callsite,heldMs:Math.max(0,Math.round(now-v.at))})),omitted:Math.max(0,active.length-16)}));
  }
  close() { this.captureAbort?.abort(new Error('Lifecycle superseded backup capture.')); this.captureAbort = null; this.mode = 'closed'; this.backgroundOpen = false; this.epoch++; }
  openBackground() { if (this.finalizationFailure) throw this.finalizationFailure; this.backgroundOpen = true; }
  backgroundGeneration() { return this.epoch; }
  isBackgroundCurrent(epoch: number) { return this.backgroundOpen && epoch === this.epoch; }
  failFinalization(message: string) { this.finalizationFailure ??= new Error(message); }
  acquireBackground() { return this.backgroundOpen && !this.finalizationFailure ? this.reserve(false, true) : null; }
  hasWorkExcluding(leases:ReadonlySet<OrdinaryOperationLease>) {return [...this.operations.keys()].some(lease=>!leases.has(lease));}
  closeForRecoveryBarrier() {
    if(this.operations.size||this.finalizationFailure)return null;
    const previous=this.mode;this.close();let released=false;
    return ()=>{if(released)return;released=true;if(previous==='off')this.open('off');};
  }
  hasWork() { return this.operations.size > 0; }
  isRunning() { return this.mode === 'running'; }
  closeForRootTransition() {
    if (this.mode !== 'off' || this.operations.size || this.finalizationFailure) return null;
    this.close();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.open('off');
    };
  }
  open(mode: 'off' | 'running') {
    if (this.finalizationFailure) throw this.finalizationFailure;
    if (this.operations.size > (mode === 'running' ? this.backgrounds.size : 0)) throw new Error('Ordinary operations still own unfinished work.');
    this.mode = mode;
  }
  acquire() {
    if (this.mode === 'closed' || this.finalizationFailure) return null;
    return this.reserve(this.mode === 'off');
  }
  private reserve(off: boolean, background = false): OrdinaryOperationLease {
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    let preparation: Promise<unknown> | undefined;
    let released = false;
    const lease: OrdinaryOperationLease = {
      // Invoked after the synchronous data-root lease succeeds, before handlers.
      // Marker writes serialize with lifecycle seals; no handler reseals itself.
      prepare: () => preparation ??= off
        ? markSessionRunning('OFF management admitted; integrity validation is required before another clean seal.')
        : Promise.resolve(),
      release: () => {
        if (released) return;
        released = true;
        this.operations.delete(lease);
        this.diagnostics.delete(lease);
        this.backgrounds.delete(done);
        finish();
      },
    };
    this.operations.set(lease, done);
    this.observe(lease,background);
    if (background) this.backgrounds.add(done);
    return lease;
  }
  /** Temporarily close ordinary admission and drain every operation except the
   * caller's already-owned lease. A later lifecycle close supersedes reopening. */
  beginCapture(owner: OrdinaryOperationLease): OrdinaryCaptureGate | null {
    if (this.mode === 'closed' || this.finalizationFailure || !this.operations.has(owner)) return null;
    const previousMode = this.mode;
    const previousBackgroundOpen = this.backgroundOpen;
    // A capture pauses this lifecycle's timers; only a real close retires their
    // generation. The unique capture object fences consecutive temporary gates.
    this.mode = 'closed';
    this.backgroundOpen = false;
    const captureEpoch = this.epoch;
    const abort = new AbortController();
    this.captureAbort = abort;
    const assertCurrent = () => { if (this.captureAbort !== abort || abort.signal.aborted || this.epoch !== captureEpoch || this.finalizationFailure) throw new Error('Backup capture was superseded by lifecycle or finalization failure.'); };
    let released = false;
    return {
      signal: abort.signal, assertCurrent,
      drain: async (timeoutMs = 5_000) => {
        const others = [...this.operations.entries()]
          .filter(([lease]) => lease !== owner)
          .map(([, done]) => done);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.all(others),
            new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { this.reportCaptureTimeout(owner); reject(new Error('Ordinary operations did not drain before the backup capture deadline.')); }, timeoutMs); }),
          ]);
        } finally { if (timer) clearTimeout(timer); }
        assertCurrent();
      },
      release: () => {
        if (released) return;
        released = true;
        if (this.captureAbort === abort) this.captureAbort = null;
        if (this.epoch !== captureEpoch || this.mode !== 'closed' || this.finalizationFailure) return;
        this.mode = previousMode;
        this.backgroundOpen = previousBackgroundOpen;
      },
    };
  }
  async drain(timeoutMs = 5_000) {
    this.close();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([...this.operations.values()]),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Ordinary operations did not drain before the shutdown deadline.')), timeoutMs); }),
      ]);
    } finally { if (timer) clearTimeout(timer); }
    if (this.finalizationFailure) throw this.finalizationFailure;
    // Timeout never releases ownership. Late completion permits a fresh retry.
  }
}

export const ordinaryOperations = new OrdinaryOperations();
