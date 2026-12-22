/** Content-scoped observation only; never an execution/qualification grant. */
export type RuntimeAvailability = {
  schemaVersion: 1;
  lifecycle: 'off' | 'starting' | 'ready' | 'active' | 'stopping' | 'startup_failed' | 'recovery';
  acceptingAIRequests: boolean;
  runtime: {
    state: 'stopped' | 'starting' | 'ready' | 'error';
    loaded: boolean; codingLoaded: boolean; codingMatchesModel: boolean;
    visionLoaded: boolean | null; imageLoaded: boolean | null; imageAvailable: boolean | null;
    model: string | null; runtime: string | null; provider: string | null; codingModel: string | null;
  };
};
const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Runtime availability unavailable');
  return v as Record<string, unknown>;
};
const keys = (v: Record<string, unknown>, names: string[]) => Object.keys(v).length === names.length && names.every(k => Object.hasOwn(v, k));
/** Existing logical IDs may have one namespace slash. Never project file paths,
 * URLs, multiline/configuration text or credentials as display metadata. */
export function availabilityLabel(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024
    && /^[a-zA-Z0-9][a-zA-Z0-9._ -]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._ -]*)?$/.test(value) ? value : null;
}
export function parseRuntimeAvailability(value: unknown): RuntimeAvailability {
  const v = object(value), r = object(v.runtime);
  if (!keys(v, ['schemaVersion', 'lifecycle', 'acceptingAIRequests', 'runtime']) || v.schemaVersion !== 1
    || typeof v.lifecycle !== 'string' || !['off','starting','ready','active','stopping','startup_failed','recovery'].includes(String(v.lifecycle)) || typeof v.acceptingAIRequests !== 'boolean'
    || !keys(r, ['state','loaded','codingLoaded','codingMatchesModel','visionLoaded','imageLoaded','imageAvailable','model','runtime','provider','codingModel'])
    || typeof r.state !== 'string' || !['stopped','starting','ready','error'].includes(String(r.state))
    || !['loaded','codingLoaded','codingMatchesModel'].every(k => typeof r[k] === 'boolean')
    || !['visionLoaded','imageLoaded'].every(k => r[k] === null || typeof r[k] === 'boolean')
    || !(r.imageAvailable === null || typeof r.imageAvailable === 'boolean')
    || !['model','runtime','provider','codingModel'].every(k => r[k] === null || availabilityLabel(r[k]) === r[k])) throw new Error('Runtime availability unavailable');
  return v as RuntimeAvailability;
}

const availabilityV2Facts = {
  selection: ['unset', 'assigned', 'held', 'unknown'],
  compatibility: ['supported', 'unsupported', 'unknown'],
  fit: ['fits', 'too-large', 'unknown'],
  admission: ['admitted', 'waiting-memory', 'unavailable', 'unknown'],
  residency: ['loaded', 'loading', 'cold', 'unknown'],
  readiness: ['ready', 'waiting', 'unavailable', 'unknown'],
} as const;
const availabilityV2Roles = ['chat', 'coding', 'research', 'vision', 'image'] as const;
const availabilityV2Lifecycles = ['off', 'starting', 'ready', 'active', 'stopping', 'startup_failed', 'recovery'] as const;
const availabilityV2Reasoning = ['available', 'unsupported', 'checking', 'unavailable', 'unknown'] as const;
const availabilityV2Tester = ['idle', 'active', 'unavailable', 'unknown'] as const;
type ModelAvailabilityFacts = {
  [Fact in keyof typeof availabilityV2Facts]: (typeof availabilityV2Facts)[Fact][number];
} & { model: string | null };

/** Sanitized observations for presentation. They carry no model receipt, scope or process authority. */
export type RuntimeAvailabilityV2 = {
  schemaVersion: 2;
  service: { lifecycle: RuntimeAvailability['lifecycle']; admission: 'open' | 'closed' };
  reasoning: (typeof availabilityV2Reasoning)[number];
  tester: (typeof availabilityV2Tester)[number];
  codingSharesChat: boolean | null;
} & Record<(typeof availabilityV2Roles)[number], ModelAvailabilityFacts>;

export const unobservedModelReadiness: Readonly<ModelAvailabilityFacts> = Object.freeze({
  selection: 'unknown', compatibility: 'unknown', fit: 'unknown', admission: 'unknown',
  residency: 'unknown', readiness: 'unknown', model: null,
});

const inStates = (value: unknown, states: readonly string[]) => typeof value === 'string' && states.includes(value);

export function parseRuntimeAvailabilityV2(value: unknown): RuntimeAvailabilityV2 {
  const view = object(value), service = object(view.service);
  const serviceActive = service.lifecycle === 'ready' || service.lifecycle === 'active';
  if (!keys(view, ['schemaVersion', 'service', ...availabilityV2Roles, 'reasoning', 'tester', 'codingSharesChat'])
      || view.schemaVersion !== 2
      || !keys(service, ['lifecycle', 'admission'])
      || !inStates(service.lifecycle, availabilityV2Lifecycles)
      || !inStates(service.admission, ['open', 'closed']) || (!serviceActive && service.admission === 'open')
      || !inStates(view.reasoning, availabilityV2Reasoning) || !inStates(view.tester, availabilityV2Tester)
      || !(view.codingSharesChat === null || typeof view.codingSharesChat === 'boolean')) {
    throw new Error('Runtime availability unavailable');
  }

  const facts = Object.entries(availabilityV2Facts);
  for (const role of availabilityV2Roles) {
    const model = object(view[role]);
    if (!keys(model, ['model', ...Object.keys(availabilityV2Facts)])
        || facts.some(([fact, states]) => !inStates(model[fact], states))
        || (model.model !== null && availabilityLabel(model.model) !== model.model)
        || (model.readiness === 'ready' && (
          service.admission !== 'open' || model.selection !== 'assigned' || model.compatibility !== 'supported'
          || model.admission !== 'admitted' || model.residency !== 'loaded'))) {
      throw new Error('Runtime availability unavailable');
    }
  }

  const observed = view as RuntimeAvailabilityV2;
  if ((observed.reasoning === 'available' && observed.chat.readiness !== 'ready')
      || (observed.codingSharesChat === true
        && (observed.chat.residency !== 'loaded' || observed.coding.residency !== 'loaded'))) {
    throw new Error('Runtime availability unavailable');
  }
  return observed;
}

/** Adapt the versioned facts for existing status panels. This carries only observations. */
export function runtimeAvailabilityPresentation(view: RuntimeAvailabilityV2): RuntimeAvailability['runtime'] {
  const loaded = view.chat.residency === 'loaded', codingLoaded = view.coding.residency === 'loaded';
  const lifecycle = view.service.lifecycle;
  return {
    state: lifecycle === 'starting' ? 'starting' : lifecycle === 'startup_failed' ? 'error'
      : lifecycle === 'ready' || lifecycle === 'active' ? 'ready' : 'stopped',
    model: view.chat.model, codingModel: view.coding.model, loaded, codingLoaded,
    codingMatchesModel: view.codingSharesChat === true,
    runtime: loaded || codingLoaded ? 'mlx-lm' : null, provider: null,
    visionLoaded: view.vision.residency === 'unknown' ? null : view.vision.residency === 'loaded',
    imageLoaded: view.image.residency === 'unknown' ? null : view.image.residency === 'loaded',
    imageAvailable: view.image.compatibility === 'unknown' ? null : view.image.compatibility === 'supported',
  };
}
