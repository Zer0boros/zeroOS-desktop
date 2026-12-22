import type { AIRuntimeStatus, CallerProviderHooks } from '../mlxRuntime.js';
import type { ModelProvider } from '../modelProvider.js';
import { measuredCodingRates, type CodingInferenceEngine, type CodingReplyRates } from '../../shared/buildObservation.js';
import { OmlxTransportError, type OmlxClient } from './client.js';
import type { CodingInferenceSettings } from './settings.js';
import type { OmlxConnectionRefusal } from './launcher.js';
import type { OmlxWaitReason } from './budget.js';
import type { OmlxPackageRefusal } from './nativeLaunch.js';

export type CodingModelIdentity = Pick<AIRuntimeStatus, 'model' | 'modelPath' | 'modelSnapshot'>
  & { modelFingerprint?: string; workerEpoch?: number; approvedDirectory?: true };
export type CodingInferenceLease = {
  client: Pick<OmlxClient, 'ready' | 'count' | 'generate'>;
  model: string;
  retire(): Promise<boolean>;
  release(fallingBack?: boolean): void | Promise<void>;
};

/** No transport error can turn unknown process custody into a direct retry. */
export class CodingInferenceCustodyUnknown extends Error {
  constructor() {
    super('The Coding model could not be confirmed stopped.');
  }
}

export type CodingOmlxAcquireRefusal = OmlxPackageRefusal | OmlxConnectionRefusal
  | 'engine-stopping' | 'model-identity-unavailable' | 'different-model-active' | 'memory-pressure' | 'memory-capacity'
  | OmlxWaitReason | 'memory-recheck';
type Stage = 'acquire' | 'ready' | 'count' | 'direct-count' | 'generate';
type FallbackReason = CodingOmlxAcquireRefusal | 'ineligible-model' | 'unavailable' | 'count-fits' | Stage;

type Options = {
  settings: CodingInferenceSettings;
  modelIdentity?: () => CodingModelIdentity | undefined;
  acquire?: (model: CodingModelIdentity, signal: AbortSignal, refuse?: (reason: CodingOmlxAcquireRefusal) => void)
    => Promise<CodingInferenceLease | undefined>;
  onEngine: (engine: CodingInferenceEngine, reason: FallbackReason | undefined, rates: CodingReplyRates) => void;
  recordOmlxUsage?: import('../tokenUsage.js').RecordUsage;
  onFailure?: (error: OmlxTransportError) => void;
  logInference?: typeof logInference;
};

function logInference(event: { engine: 'omlx' } | { engine: 'mlx-fallback'; reason: FallbackReason }) {
  // Only closed transport and lifecycle reasons belong in the production log.
  console.info(`[coding-inference] engine=${event.engine}${'reason' in event ? ` reason=${event.reason}` : ''}`);
}

const notStarted = () => Object.assign(new Error('Coding model request did not start.'), { notStarted: true });
const cancelled = () => Object.assign(new Error('Coding model request was cancelled.'), { cancelled: true });
const MAX_BUILD_WIRE_BYTES = 131_072 + 16_384;

function countFits(
  counted: { promptTokens: number; contextWindowTokens?: number },
  original: { promptTokens: number; contextWindowTokens?: number },
  status: AIRuntimeStatus,
  outputTokens: number,
) {
  const capacity = Math.min(counted.contextWindowTokens ?? 0,
    original.contextWindowTokens ?? status.contextWindowTokens ?? 0);
  return Number.isSafeInteger(counted.promptTokens) && counted.promptTokens >= 0
    && Number.isSafeInteger(original.promptTokens) && counted.promptTokens <= original.promptTokens
    && Number.isSafeInteger(capacity) && counted.promptTokens <= capacity - outputTokens;
}

/** Same Build owner, model identity and token charge. oMLX only changes inference transport. */
export function codingInferenceProvider(direct: ModelProvider, options: Options): ModelProvider {
  const generate = direct.generateCaller?.bind(direct);
  if (!generate) return direct;

  return {
    ...direct,
    async generateCaller(messages, selection, signal, hooks) {
      if (selection.mode !== 'coding') return generate(messages, selection, signal, hooks);
      if (options.settings.engine === 'mlx-direct' || hooks.benchPromptCache) {
        const reply = await generate(messages, selection, signal, hooks);
        options.onEngine('mlx', undefined, measuredCodingRates(reply));
        return reply;
      }
      const selected = direct.status();
      const readIdentity: () => CodingModelIdentity | undefined = options.modelIdentity ?? (() => direct.status());
      const identity = readIdentity();
      const deadline = AbortSignal.timeout(options.settings.requestTimeoutMs);
      const turn = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const started = performance.now();
      if (signal?.aborted) throw cancelled();
      if (turn.aborted) throw notStarted();

      const log = (event: Parameters<typeof logInference>[0]) => {
        try { (options.logInference ?? logInference)(event); } catch { /* Diagnostics cannot change inference. */ }
      };
      let stage: Stage = 'acquire';
      let fallback: FallbackReason = 'ineligible-model';
      let fallingBack = false;
      let lease: CodingInferenceLease | undefined;
      let inspected = false;
      let dispatched = false;
      let counting = false;
      let authorityFailed = false;
      let retainLease = false;
      async function checked(check: () => unknown) {
        try { await check(); }
        catch (error) { authorityFailed = true; throw error; }
      }
      const modelCurrent = () => {
        if (!lease || !identity) return;
        const now = direct.status(), current = readIdentity();
        if (now.state !== 'ready' || !now.loaded || now.model !== selected.model || now.runtime !== selected.runtime
          || !current || current.model !== identity.model || current.modelPath !== identity.modelPath
          || current.modelSnapshot !== identity.modelSnapshot || current.modelFingerprint !== identity.modelFingerprint
          || current.workerEpoch !== identity.workerEpoch || current.approvedDirectory !== identity.approvedDirectory) throw notStarted();
      };
      const observed: CallerProviderHooks = {
        ...hooks,
        inspectWire(wire) {
          try {
            if (!inspected) {
              hooks.inspectWire(wire);
              inspected = true;
            } else {
              // Build admitted one logical turn. Recheck the bounded, parsed local wire
              // on a proved no-output recovery before dispatching the direct transport.
              if (Buffer.byteLength(wire) > MAX_BUILD_WIRE_BYTES) throw notStarted();
              JSON.parse(wire);
            }
          } catch (error) {
            authorityFailed = true;
            throw error;
          }
        },
        async beforeDispatch() {
          turn.throwIfAborted();
          if (dispatched) await checked(hooks.contextAdmission.beforeDispatch);
          else {
            await checked(hooks.beforeDispatch);
            dispatched = true;
          }
          await checked(modelCurrent);
          turn.throwIfAborted();
        },
      };

      try {
        if (options.acquire && direct.countCallerTokens && selected.state === 'ready' && selected.loaded
          && selected.model === selection.model && selected.runtime === selection.runtime
          && selection.provider === direct.id && identity?.model === selected.model && identity.modelPath && identity.modelSnapshot) {
          fallback = 'unavailable';
          lease = await options.acquire(identity, turn, reason => { fallback = reason; });
          if (lease) {
            stage = 'ready';
            await lease.client.ready(lease.model, turn);
            stage = 'count';
            counting = true;
            const count = await lease.client.count(lease.model, messages, turn, undefined, async () => {
              await checked(hooks.contextAdmission.beforeDispatch);
              await checked(modelCurrent);
            });
            counting = false;
            await checked(hooks.contextAdmission.settled);
            stage = 'direct-count';
            const original = await direct.countCallerTokens(messages, selection, turn);
            if (countFits(count, original, selected, selection.maxTokens)) {
              stage = 'generate';
              const response = await lease.client.generate({
                model: lease.model,
                messages,
                maxTokens: selection.maxTokens,
                temperature: selection.temperature,
                ...(hooks.seed === undefined ? {} : { seed: hooks.seed }),
                responseSchema: hooks.responseSchema,
                signal: turn,
                deadlineMs: Math.max(1, Math.floor(options.settings.requestTimeoutMs - (performance.now() - started))),
                inspectWire: observed.inspectWire,
                beforeDispatch: observed.beforeDispatch,
              });
              options.recordOmlxUsage?.({promptTokens:response.promptTokens, generationTokens:response.completionTokens});
              if (signal?.aborted) throw cancelled();
              if (turn.aborted) throw new Error('Coding model reply arrived after the deadline.');
              options.onEngine('omlx', undefined, measuredCodingRates(response));
              log({ engine: 'omlx' });
              return {
                ok: true, text: response.text, provider: direct.id, model: selection.model,
                modelPath: identity.modelPath, modelSnapshot: identity.modelSnapshot, runtime: selected.runtime,
                mode: 'coding', thinkingHidden: false, callerResponseFormat: 'json-object',
                completionReason: response.completionReason === 'length' ? 'length' : 'eos',
                promptTokens: response.promptTokens, generationTokens: response.completionTokens,
                promptTps: response.promptTps, generationTps: response.generationTps,
              };
            }
            fallback = 'count-fits';
          }
        }
        fallingBack = true;
      } catch (error) {
        if (error instanceof CodingInferenceCustodyUnknown || authorityFailed) throw error;
        if (error instanceof Error && error.message === 'Coding model request was cancelled.' && signal?.aborted) throw error;
        const failure = error instanceof OmlxTransportError ? error : undefined;
        if (failure) {
          const observedFailure = failure.kind === 'cancelled' && deadline.aborted && !signal?.aborted
            ? new OmlxTransportError('timeout', failure.dispatched, failure.emitted, failure.settled, failure.diagnostics)
            : failure;
          try { options.onFailure?.(observedFailure); } catch { /* Observability has no authority. */ }
        }
        const sent = failure ? !failure.notStarted && failure.dispatched : dispatched;
        const needsRetirement = counting || sent && (!failure?.settled || !failure.emitted);
        if (needsRetirement && lease) {
          const ended = await lease.retire().catch(() => false);
          retainLease = !ended;
          if (!ended) throw new CodingInferenceCustodyUnknown();
          if (counting) hooks.contextAdmission.settled();
        }
        if (signal?.aborted) throw cancelled();
        if (deadline.aborted) {
          if (!sent) throw notStarted();
          throw new Error('Coding model request exceeded its deadline.');
        }
        if (sent && (!failure || failure.emitted)) throw new Error('Coding model reply was interrupted.');
        fallback = stage;
        fallingBack = true;
      } finally {
        if (!retainLease) await lease?.release(fallingBack);
      }

      if (signal?.aborted) throw cancelled();
      if (deadline.aborted) throw notStarted();
      log({ engine: 'mlx-fallback', reason: fallback });
      const reply = await generate(messages, selection, turn, observed).catch((error: unknown) => {
        if (authorityFailed || signal?.aborted || !deadline.aborted || !(error instanceof Error)
            || (error as Error & {cancelled?:boolean}).cancelled !== true) throw error;
        // The direct worker confirmed cancellation and only the per-turn deadline expired.
        throw Object.assign(new Error('BUILD_INFERENCE_TIMEOUT', {cause:error}), {cancelled:true});
      });
      options.onEngine('mlx-fallback', fallback, measuredCodingRates(reply));
      return reply;
    },
  };
}
