import {tokenUsage, type RecordUsage} from './tokenUsage.js';
import { createHash } from 'node:crypto';
import { availabilityLabel, unobservedModelReadiness, type RuntimeAvailabilityV2 } from '../shared/contracts/runtimeAvailability.js';
import { MODEL_DOES_NOT_FIT, type ModelRole } from '../shared/contracts/modelLibrary.js';
import { modelFitsWithReserve, modelLoadAdmission, modelLoadReserveGb } from '../shared/contracts/runtimePreferences.js';
import { localMlxProvider, type ModelProvider } from './modelProvider.js';
import * as ramPolice from './ramPolice.js';
import { stopCodingOmlx } from './omlx/runtime.js';
import { isFreshReading } from './omlx/budget.js';
import { stableIdentity } from './fsIdentity.js';
import { requiredIdentityBinding } from './identitySelection.js';
import type { CapturedDataRoot } from './agentSessionContracts.js';
import type { ApprovedLocalModel } from './modelLibrary.js';

export type RoleModelLease = {
  provider: ModelProvider;
  model?: ApprovedLocalModel;
  reason?: string;
  recordOmlxUsage?: RecordUsage;
  release(): Promise<void>;
};

type RoleResidency =
  | { state: 'cold' }
  | { state: 'loaded'; owner: 'primary' | 'role-resident'; reasoning: boolean | undefined };

function observeLoadedModel(provider: ModelProvider, model: ApprovedLocalModel) {
  const identity = provider.getCodingModelIdentity?.();
  const status = provider.status();
  if (!identity || status.state !== 'ready' || status.loaded !== true
      || identity.modelPath !== model.modelPath || identity.modelFingerprint !== model.modelFingerprint
      || identity.modelSnapshot !== model.modelSnapshot) return undefined;
  return status;
}

type Resident = {
  fingerprint: string;
  provider: ModelProvider;
  uses: number;
  idle?: ReturnType<typeof setTimeout>;
};

const GIB = 1024 ** 3;
const IDLE_MS = 45_000;
type ColdReason = Extract<import('../shared/contracts/modelLibrary.js').FirstRunResult, {state:'saved'}>['reason'];
class ColdModelUnavailable extends Error {
  constructor(message:string, readonly reasonCode?:ColdReason) { super(message); }
}

// Expose only local, typed refusal codes. Provider text and lookalike objects stay opaque.
export function coldModelRefusalReason(error:unknown):ColdReason | undefined {
  return error instanceof ColdModelUnavailable ? error.reasonCode : undefined;
}

/** Only a temporary shortfall can trigger a retry after releasing optional memory.
 *  206 fix 4: memory is judged by the one shared "model + reserve" rule (modelLoadAdmission); Models "Fits"
 *  applies the same rule to installed memory, so a model that can never fit is "too-large" here too. */
function coldLoadGate(need: number | null, ram: ramPolice.RamPoliceStatus): 'fits' | 'unknown-size' | 'unusable' | 'short' | 'swap' | 'too-large' {
  if (need === null || !Number.isFinite(need) || need <= 0) return 'unknown-size';
  if (Number.isFinite(ram.totalGb) && !modelFitsWithReserve(need / GIB, ram.totalGb, ram.policy)) {
    return ram.totalGb > 0 && Number.isFinite(modelLoadReserveGb(ram.policy)) ? 'too-large' : 'unusable';
  }
  const verdict = modelLoadAdmission(ram, need / GIB);
  return verdict === 'unconfirmed' ? 'unusable' : verdict;
}

function checkedProvider(provider: ModelProvider, model: ApprovedLocalModel): ModelProvider {
  const verify = async (signal?: AbortSignal) => {
    signal?.throwIfAborted();
    await model.revalidate();
    signal?.throwIfAborted();
  };
  return {
    ...provider,
    async chat(...args) {
      const signal = args[5];
      await verify(signal);
      const result = await provider.chat(...args);
      await verify(signal);
      return result;
    },
    async countTokens(...args) {
      await verify();
      return provider.countTokens(...args);
    },
    ...(provider.countCallerTokens ? {
      async countCallerTokens(...args: Parameters<NonNullable<ModelProvider['countCallerTokens']>>) {
        await verify(args[2]);
        return provider.countCallerTokens!(...args);
      },
    } : {}),
    ...(provider.generateCaller ? {
      async generateCaller(messages: Parameters<NonNullable<ModelProvider['generateCaller']>>[0],
        selection: Parameters<NonNullable<ModelProvider['generateCaller']>>[1],
        signal: AbortSignal | undefined,
        hooks: Parameters<NonNullable<ModelProvider['generateCaller']>>[3]) {
        await verify(signal);
        const result = await provider.generateCaller!(messages, selection, signal, {
          ...hooks,
          async beforeDispatch() {
            await verify(signal);
            await hooks.beforeDispatch();
          },
        });
        await verify(signal);
        return result;
      },
    } : {}),
  };
}

export function createRoleModelRuntime(deps: {
  primary: ModelProvider;
  sample: typeof ramPolice.sample;
  makeProvider(model: ApprovedLocalModel): ModelProvider | Promise<ModelProvider>;
  retireCoding(): Promise<void>;
  /** May release idle optional helpers (Recall) once for a refused cold load. True only after a confirmed exit. */
  releaseIdle?: () => Promise<boolean>;
  idleMs?: number;
}) {
  let resident: Resident | undefined;
  let coding: {id:string; fingerprint:string; obsolete:boolean; idle?:ReturnType<typeof setTimeout>} | undefined;
  let openCoding = 0;
  let chain: Promise<unknown> = Promise.resolve();

  function serial<T>(run: () => Promise<T>): Promise<T> {
    const pending = chain.then(run);
    chain = pending.catch(() => undefined);
    return pending;
  }

  async function retire(current: Resident) {
    clearTimeout(current.idle);
    const stopped = await current.provider.stop();
    if (stopped.state !== 'stopped' || stopped.loaded) throw new Error('The previous model has not stopped yet.');
    if (resident === current) resident = undefined;
  }

  async function retireCoding() {
    clearTimeout(coding?.idle);
    await deps.retireCoding();
    coding = undefined;
  }

  async function open(model: ApprovedLocalModel, signal: AbortSignal, isCoding = false, preserveResident = false): Promise<RoleModelLease> {
    return serial(async () => {
      signal.throwIfAborted();
      await model.revalidate();
      signal.throwIfAborted();
      const fingerprint = model.modelFingerprint;
      if (isCoding && (!coding || coding.fingerprint !== fingerprint || coding.obsolete)) {
        if (openCoding) throw new Error('Coding is still using another model.');
        if (coding) await retireCoding();
        signal.throwIfAborted();
        coding = {id:model.id, fingerprint, obsolete:false};
      }
      const primary = deps.primary.getCodingModelIdentity?.();
      let current: Resident | undefined;
      if (!primary || primary.modelPath !== model.modelPath || primary.modelFingerprint !== fingerprint
        || deps.primary.status().state !== 'ready' || !deps.primary.status().loaded) {
        if (resident && (resident.fingerprint !== fingerprint || resident.provider.status().state !== 'ready'
          || !resident.provider.status().loaded)) {
          if (preserveResident) throw new ColdModelUnavailable('Another selected model is already loaded.','another-model');
          if (resident.uses) throw new Error('This computer is already using another selected model. Try again after it finishes.');
          await retire(resident);
        }
        if (!resident) {
          let ram = await deps.sample();
          signal.throwIfAborted();
          let gate = coldLoadGate(model.memoryBytes, ram);
          // An idle retained Recall helper can hold the margin. It may give way once; only a reading taken after its
          // confirmed exit, judged by the same gate, can admit this load.
          if (gate === 'short' && deps.releaseIdle
            && await Promise.resolve().then(deps.releaseIdle).then(released => released === true, () => false)) {
            signal.throwIfAborted();
            const startedAt = Date.now();
            ram = await deps.sample();
            signal.throwIfAborted();
            if (!isFreshReading(ram, startedAt)) throw new ColdModelUnavailable('The current memory budget could not be confirmed. Try again in a moment.', 'admission');
            gate = coldLoadGate(model.memoryBytes, ram);
          }
          if (gate === 'too-large') throw new ColdModelUnavailable(MODEL_DOES_NOT_FIT, 'too-large');
          // 206 review F1: every refusal says what to do next.
          if (gate === 'short') throw new ColdModelUnavailable('This computer does not have enough available memory to load the selected model. Close some apps, then try again.', 'memory');
          if (gate === 'swap') {
            // Match modelLoadAdmission's first swap reason. The optional-work trigger uses different limits.
            const recentRise = ram.policy.swapRiseThresholdGb > 0 && ram.swapRisingFast === true;
            throw new ColdModelUnavailable(recentRise
              ? 'This computer’s swap use rose quickly in the last minute. Wait a minute, then try again.'
              : 'Swap use is high and loading this model would leave too little free memory. Close unused apps or, if Image Generation is idle, choose Unload next to it in Models. Then try again.', 'memory');
          }
          if (gate === 'unknown-size') throw new ColdModelUnavailable('zeroOS could not tell how much memory the selected model needs. Choose another model in Settings → Models.', 'admission');
          if (gate !== 'fits') throw new ColdModelUnavailable('This computer could not confirm that the selected model can load safely. Wait a moment, then try again.', 'admission');
          const provider = await deps.makeProvider(model);
          current = resident = {fingerprint, provider, uses: 0};
          let stopping: ReturnType<ModelProvider['stop']> | undefined;
          const abort = () => {
            // No leases exist during this load. Skip the grace period, still await exit.
            stopping = provider.stop(0);
            void stopping.catch(() => undefined);
          };
          signal.addEventListener('abort', abort, {once: true});
          try {
            signal.throwIfAborted();
            const loaded = await provider.load();
            if (!loaded.loaded || loaded.state !== 'ready') throw new Error('The selected model could not be loaded.');
            signal.throwIfAborted();
            await model.revalidate();
            signal.throwIfAborted();
          } catch (error) {
            if (stopping) await stopping.catch(() => undefined);
            await retire(current);
            signal.throwIfAborted();
            const { ModelLibraryError } = await import('./modelLibrary.js');
            if (error instanceof ModelLibraryError) throw error;
            if (preserveResident) {
              throw new ColdModelUnavailable('The selected Chat model could not be loaded. Check its files in Models.','load-unavailable');
            }
            throw new Error('The selected model could not be loaded. Check that its drive is still connected.', {cause: error});
          } finally {
            signal.removeEventListener('abort', abort);
          }
        } else current = resident;
        clearTimeout(current.idle);
        current.uses++;
      }
      if (isCoding) {
        clearTimeout(coding?.idle);
        openCoding++;
      }
      let released = false;
      return {
        model,
        provider: checkedProvider(current?.provider ?? deps.primary, model),
        release: () => serial(async () => {
          if (released) return;
          released = true;
          if (isCoding) openCoding--;
          if (current && --current.uses === 0) {
            const exact = current;
            exact.idle = setTimeout(() => {
              void serial(async () => {
                if (resident === exact && exact.uses === 0) await retire(exact);
              }).catch(() => undefined);
            }, deps.idleMs ?? IDLE_MS);
            exact.idle.unref();
          }
          if (isCoding && !openCoding && coding) {
            if (coding.obsolete) await retireCoding();
            else {
              const exact = coding;
              exact.idle = setTimeout(() => {
                void serial(async () => {
                  if (coding === exact && !openCoding) await retireCoding();
                }).catch(() => undefined);
              }, deps.idleMs ?? IDLE_MS);
              exact.idle.unref();
            }
          }
        }),
      };
    });
  }

  return {
    open,
    observeResidency(model: ApprovedLocalModel): RoleResidency {
      const primary = observeLoadedModel(deps.primary, model);
      if (primary) return {state: 'loaded', owner: 'primary', reasoning: primary.reasoningAvailable};
      const current = resident && observeLoadedModel(resident.provider, model);
      if (current) return {state: 'loaded', owner: 'role-resident', reasoning: current.reasoningAvailable};
      return {state: 'cold'};
    },
    async reconcileCoding(approved: ReadonlySet<string>, changedAssignment?: string | null) {
      await serial(async () => {
        if (!coding || approved.has(coding.id) && (changedAssignment === undefined || changedAssignment === coding.id)) return;
        coding.obsolete = true;
        if (!openCoding) await retireCoding();
      });
    },
    async stop() {
      await serial(async () => {
        if (resident?.uses || openCoding) throw new Error('The selected model is still in use.');
        if (resident) await retire(resident);
        if (coding) await retireCoding();
      });
    },
  };
}

const runtime = createRoleModelRuntime({
  primary: localMlxProvider,
  sample: () => ramPolice.sample(),
  retireCoding: stopCodingOmlx,
  // Loaded only after a refusal, so start-up order and the import graph are unchanged.
  releaseIdle: () => import('./semanticRecall.js').then(recall => recall.releaseIdleSemanticHelper()),
  async makeProvider(model) {
    const [{createAIRuntime},{createModelProvider}] = await Promise.all([import('./mlxRuntime.js'),import('./modelProvider.js')]);
    return createModelProvider(createAIRuntime({
      approvedModel: {
        model: model.name, modelPath: model.modelPath, modelSnapshot: model.modelSnapshot,
        modelFingerprint: model.modelFingerprint, locatorKind: model.locatorKind,
      },
    }));
  },
});

// Existing isolated legacy adapters remain usable without installing an owner policy.
// The application composition installs it once, before listening.
let configured = false;
export function requireApprovedMacModels() { configured = true; }

export async function openApprovedModel(model: ApprovedLocalModel, signal: AbortSignal, coding = false, preserveResident = false) {
  return runtime.open(model, signal, coding, preserveResident);
}

export function studioModelScope(root: CapturedDataRoot): string | null {
  const binding = requiredIdentityBinding();
  if (binding?.selection.scope === 'production' && !binding.selection.externalRoot) {
    binding.assertRoot(root.path);
    const {volume} = stableIdentity(root);
    if (!volume) {
      if ('volume' in root && root.volume) throw new Error('Cannot verify the volume for this Coding model choice.');
      // Distinguish a lost proof from a caller that does not use chat choices.
      return null;
    }
    // An internal choice has one durable address. Looking up old device keys after a reset
    // would resurrect a previous choice if macOS later reuses the original disk number.
    return createHash('sha256').update(JSON.stringify(
      ['studio-root-v2', root.path, volume.kind, volume.uuid, root.ino],
    )).digest('hex');
  }
  return createHash('sha256').update(JSON.stringify(['studio', root.path, root.dev, root.ino])).digest('hex');
}

type SelectionLibrary = Pick<ReturnType<typeof import('./modelLibrary.js').createModelLibrary>,
  'resolveModelSelection'>;
type RoleSelectionDeps = {
  library: () => Promise<SelectionLibrary>;
  open: (model: ApprovedLocalModel, signal: AbortSignal, coding: boolean) => Promise<RoleModelLease>;
  pickTested?: (model: ApprovedLocalModel, signal: AbortSignal) => Promise<{model: ApprovedLocalModel; reason: string} | null | undefined>;
};

export function createRoleModelSelection({library, open, pickTested}: RoleSelectionDeps) {
  async function openRoleModel(role: ModelRole, signal: AbortSignal,
    scope?: {access?: string; conversationId?: string; scopeKey?: string | null}): Promise<RoleModelLease> {
    const selection = await (await library()).resolveModelSelection(role, scope?.access, scope?.conversationId, scope?.scopeKey);
    let {model} = selection;
    let reason = selection.source === 'chat-override' ? 'Chosen for this chat' : 'Default for ' + role;
    if (role === 'coding' && selection.source === 'assignment' && selection.autoPick && pickTested) {
      const picked = await pickTested(model, signal);
      if (picked) ({model, reason} = picked);
    }
    const lease = await open(model, signal, role === 'coding');
    return {...lease, reason};
  }
  async function openRoutingModel(signal: AbortSignal, scope: {access: string; conversationId: string; scopeKey: string | null}): Promise<RoleModelLease> {
    const selection = await (await library()).resolveModelSelection('coding',
      scope.access, scope.conversationId, scope.scopeKey);
    return open(selection.model, signal, false);
  }
  return {openRoleModel, openRoutingModel};
}

const selection = createRoleModelSelection({
  library: () => import('./modelLibrary.js'),
  open: openApprovedModel,
  async pickTested(model, signal) {
    const { pickTestedCodingModel } = await import('./modelTesterRuntime.js');
    return pickTestedCodingModel(model, signal);
  },
});

/** Attach metering after role selection. Model tests open the raw approved model. */
function meteredLease(lease: RoleModelLease, lane: 'chat' | 'coding'): RoleModelLease {
  const record = tokenUsage.bind(lane);
  const provider = lease.provider;
  async function measured<T extends {promptTokens?: number; generationTokens?: number}>(run: Promise<T>) {
    const reply = await run;
    record(reply);
    return reply;
  }
  return {
    ...lease,
    recordOmlxUsage: record,
    provider: {
      ...provider,
      chat: (...args) => measured(provider.chat(...args)),
      ...(provider.generateCaller && {generateCaller: (...args: Parameters<NonNullable<ModelProvider['generateCaller']>>) =>
        measured(provider.generateCaller!(...args))}),
      ...(provider.personalText && {personalText: (...args: Parameters<NonNullable<ModelProvider['personalText']>>) =>
        measured(provider.personalText!(...args))}),
    },
  };
}

export async function openRoleModel(role: ModelRole, signal: AbortSignal,
  scope?: {access?: string; conversationId?: string; scopeKey?: string | null}): Promise<RoleModelLease> {
  if (!configured) return {provider: localMlxProvider, release: async () => {}};
  return meteredLease(await selection.openRoleModel(role, signal, scope), role === 'coding' ? 'coding' : 'chat');
}

export async function openRoutingModel(signal: AbortSignal, scope: {access: string; conversationId: string; scopeKey: string | null}): Promise<RoleModelLease> {
  if (!configured) return {provider: localMlxProvider, release: async () => {}};
  return meteredLease(await selection.openRoutingModel(signal, scope), 'coding');
}

/** N106 A: a provider facade for shipped ingress that once called the fixed worker. Each call opens the
 *  configured role (no fallback; ModelLibraryError when none is usable) and releases it after the call. */
export function roleBoundChat(role: ModelRole): Pick<ModelProvider, 'chat'> {
  return {
    async chat(...args: Parameters<ModelProvider['chat']>) {
      const lease = await openRoleModel(role, args[5] ?? new AbortController().signal);
      try { return await lease.provider.chat(...args); }
      finally { await lease.release(); }
    },
  };
}

export function roleBoundPersonalText(role: ModelRole): NonNullable<ModelProvider['personalText']> {
  return async (...args: Parameters<NonNullable<ModelProvider['personalText']>>) => {
    const lease = await openRoleModel(role, args[1]);
    try {
      if (!lease.provider.personalText) throw new Error('Personal provider unavailable.');
      return await lease.provider.personalText(...args);
    } finally { await lease.release(); }
  };
}

export type StartupChat =
  | { kind: 'waiting'; reason: string; reasonCode?:ColdReason }
  | { kind: 'loaded'; model: string; runtime: string; reasoning: boolean };

export async function prepareStartupChat(signal: AbortSignal,
  checkSelection?: (model:Pick<ApprovedLocalModel,'id'|'modelFingerprint'>)=>void, open = openApprovedModel): Promise<StartupChat> {
  const { getModelAssignments, resolveModelSelection, ModelLibraryError } = await import('./modelLibrary.js');
  signal.throwIfAborted();
  try {
    if (!getModelAssignments().chat) return {kind:'waiting', reason:'No local Chat model is selected. Continuing.'};
    const {model} = await resolveModelSelection('chat');
    checkSelection?.(model);
    const lease = await open(model, signal, false, !!checkSelection);
    try {
      signal.throwIfAborted();
      await model.revalidate();
      checkSelection?.(model);
      const worker = lease.provider.status();
      const identity = lease.provider.getCodingModelIdentity?.();
      if (worker.state !== 'ready' || !worker.loaded || !identity ||
          identity.modelPath !== model.modelPath || identity.modelFingerprint !== model.modelFingerprint) {
        throw new Error('The local Chat worker could not be verified.');
      }
      return {kind:'loaded', model:worker.model, runtime:worker.runtime, reasoning:worker.reasoningAvailable};
    } finally {
      await lease.release();
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ModelLibraryError || error instanceof ColdModelUnavailable) {
      return {kind:'waiting', reason:error.message,...(error instanceof ColdModelUnavailable && error.reasonCode ? {reasonCode:error.reasonCode} : {})};
    }
    throw error;
  }
}

export type TextReadiness = Pick<RuntimeAvailabilityV2, 'chat' | 'coding' | 'research' | 'reasoning' | 'codingSharesChat'>;

export async function observeTextReadiness(): Promise<TextReadiness> {
  const {observeTextSelections, ModelLibraryError} = await import('./modelLibrary.js');
  const unknown = unobservedModelReadiness;
  let selections: Awaited<ReturnType<typeof observeTextSelections>>;
  try { selections = await observeTextSelections(); }
  catch (error) {
    if (!(error instanceof ModelLibraryError) || !error.code) throw error;
    const held = {...unknown, selection: 'held', readiness: 'unavailable'} as const;
    return {chat: held, coding: held, research: held, reasoning: 'unknown', codingSharesChat: null};
  }

  function observe(role: ModelRole): { facts: RuntimeAvailabilityV2['chat']; residency?: RoleResidency } {
    const chosen = selections[role];
    if (chosen.state === 'unset') return {facts: {...unknown, selection: 'unset', readiness: 'waiting'}};
    if (chosen.state === 'unavailable') {
      return {facts: {...unknown, selection: 'assigned', fit: chosen.fit, admission: 'unavailable', readiness: 'unavailable'}};
    }
    const model = chosen.model;
    const residency = runtime.observeResidency(model);
    const loaded = residency.state === 'loaded';
    return {residency, facts: {
      selection: 'assigned', compatibility: 'supported', fit: 'fits',
      admission: loaded ? 'admitted' : 'unknown', residency: residency.state,
      readiness: loaded ? 'ready' : 'waiting', model: availabilityLabel(model.name),
    }};
  }

  const chat = observe('chat'), coding = observe('coding'), research = observe('research');
  const chatWorker = chat.residency, codingWorker = coding.residency;
  const reasoning = chatWorker?.state === 'loaded'
    ? chatWorker.reasoning === undefined ? 'checking' : chatWorker.reasoning ? 'available' : 'unsupported'
    : 'unknown';
  const codingSharesChat = chatWorker?.state === 'loaded' && codingWorker?.state === 'loaded'
    ? chatWorker.owner === codingWorker.owner : null;
  return {chat: chat.facts, coding: coding.facts, research: research.facts, reasoning, codingSharesChat};
}

export async function observeMediaReadiness(): Promise<Pick<RuntimeAvailabilityV2,'vision'|'image'>> {
  const {refreshMediaAvailability} = await import('./modelLibrary.js');
  const choices = await refreshMediaAvailability();
  const status = localMlxProvider.status();
  function observe(role: 'vision'|'image'): RuntimeAvailabilityV2['vision'] {
    const selected = choices[role];
    if (!selected) return {...unobservedModelReadiness, selection:'unset',readiness:'waiting'};
    const available = role === 'vision' ? status.visionAvailable : status.imageAvailable;
    const loaded = available && (role === 'vision' ? status.visionLoaded : status.imageLoaded);
    return {selection:'assigned',model:availabilityLabel(selected.name),
      compatibility:available ? 'supported' : 'unknown', fit:available ? 'fits' : 'unknown',
      admission:loaded ? 'admitted' : available ? 'unknown' : 'unavailable',
      residency:loaded ? 'loaded' : 'cold', readiness:loaded ? 'ready' : available ? 'waiting' : 'unavailable'};
  }
  return {vision:observe('vision'),image:observe('image')};
}

export async function stopApprovedModels() { await runtime.stop(); }

export function reconcileCodingModelPreferences(approved: ReadonlySet<string>, changedAssignment?: string | null) {
  void runtime.reconcileCoding(approved, changedAssignment).catch(() => {
    console.warn('[model-selection] Idle Coding model retirement could not be confirmed.');
  });
}
