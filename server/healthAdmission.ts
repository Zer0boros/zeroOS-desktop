/** Supervisor-owned Health answer resource contract. No production profile is armed. */
export type HealthAdmissionPolicy = Readonly<{
  revision: string;
  manifestBytes: number;
  vaultBytes: number;
  metaBytes: number;
  dailyBytes: number;
  workoutsBytes: number;
  sourceBytes: number;
  materializedBytes: number;
  contextBytes: number;
  envelopeBytes: number;
  concurrent: number;
  deadlineMs: number;
}>;

export type HealthAdmissionStage = 'policy' | 'concurrency' | 'source' | 'materialization' | 'context' | 'envelope' | 'tokens' | 'source_changed';
export const HEALTH_ADMISSION_COPY = 'The complete supported Health context could not be safely admitted for this answer. No Health answer was generated.';

export class HealthAdmissionRefusal extends Error {
  readonly code = 'HEALTH_CONTEXT_ADMISSION_REFUSED';
  constructor(readonly stage: HealthAdmissionStage) {
    super(HEALTH_ADMISSION_COPY);
    this.name = 'HealthAdmissionRefusal';
  }
}

export class HealthSourceError extends Error {
  readonly code = 'HEALTH_SOURCE_INVALID';
  constructor(message = 'The canonical Health source could not be verified.') {
    super(message);
    this.name = 'HealthSourceError';
  }
}

export class HealthAdmissionCancelled extends Error {
  readonly code = 'CANCELLED';
  constructor() { super('zeroOS stopped accepting BioVault work.'); this.name = 'HealthAdmissionCancelled'; }
}

function validPolicy(policy: HealthAdmissionPolicy): HealthAdmissionPolicy {
  if (!policy.revision || !/^[A-Za-z0-9._-]+$/.test(policy.revision)) throw new Error('Invalid Health admission policy revision.');
  for (const [key, value] of Object.entries(policy)) {
    if (key !== 'revision' && (!Number.isSafeInteger(value) || (value as number) < 1)) throw new Error(`Invalid Health admission policy ${key}.`);
  }
  if (policy.deadlineMs > Number.MAX_SAFE_INTEGER - Date.now()) throw new Error('Invalid Health admission policy deadline.');
  return Object.freeze({...policy});
}

export type HealthAdmissionPermit = Readonly<{
  policy: HealthAdmissionPolicy;
  used: {sourceBytes: number; materializedBytes: number; contextBytes: number; envelopeBytes: number};
  account: (dimension: 'source' | 'materialization', bytes: number) => void;
  appendContext: (part: string) => void;
  checkEnvelope: (wire: string) => void;
  check: () => void;
  release: () => void;
}>;

/** The policy is supplied by server construction or isolated qualification, never by a request. */
export function createHealthAdmissionGate(profile?: HealthAdmissionPolicy) {
  const policy = profile ? validPolicy(profile) : undefined;
  let active = 0;
  return Object.freeze({
    acquire(canContinue: () => boolean = () => true): HealthAdmissionPermit {
      if (!policy) throw new HealthAdmissionRefusal('policy');
      if (active >= policy.concurrent) throw new HealthAdmissionRefusal('concurrency');
      active++;
      const deadline = Date.now() + policy.deadlineMs;
      const used = {sourceBytes: 0, materializedBytes: 0, contextBytes: 0, envelopeBytes: 0};
      let released = false;
      const check = () => {
        if (!canContinue()) throw new HealthAdmissionCancelled();
        if (released || Date.now() > deadline) throw new HealthAdmissionRefusal('materialization');
      };
      const add = (stage: 'source' | 'materialization', bytes: number) => {
        check();
        if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('Health accounting requires safe non-negative bytes.');
        const key = stage === 'source' ? 'sourceBytes' : 'materializedBytes';
        const limit = policy[key];
        if (bytes > limit - used[key]) throw new HealthAdmissionRefusal(stage);
        used[key] += bytes;
      };
      return Object.freeze({
        policy, used,
        account: add,
        appendContext(part: string) {
          check();
          const bytes = Buffer.byteLength(part, 'utf8');
          if (bytes > policy.contextBytes - used.contextBytes) throw new HealthAdmissionRefusal('context');
          used.contextBytes += bytes;
        },
        checkEnvelope(wire: string) {
          check();
          const bytes = Buffer.byteLength(wire, 'utf8');
          if (bytes > policy.envelopeBytes) throw new HealthAdmissionRefusal('envelope');
          used.envelopeBytes = bytes;
        },
        check,
        release() { if (!released) { released = true; active--; } },
      });
    },
  });
}
