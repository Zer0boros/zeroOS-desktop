import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallerSelection } from '../callerContracts.js';
import type { AIRuntimeStatus, CallerProviderHooks } from '../mlxRuntime.js';
import type { ModelProvider } from '../modelProvider.js';
import type { CodingInferenceEngine, CodingReplyRates } from '../../shared/buildObservation.js';
import { OmlxTransportError, type OmlxGenerationReply } from './client.js';
import { setTimeout as delay } from 'node:timers/promises';
import { codingInferenceProvider, type CodingInferenceLease, type CodingModelIdentity } from './codingProvider.js';
import { codingInferenceSettings } from './settings.js';

const selection: CallerSelection = {
  provider: 'local-mlx', model: 'test-local', runtime: 'mlx-lm', mode: 'coding', temperature: 0.2, maxTokens: 512,
};
const status = {
  model: selection.model, state: 'ready', loaded: true, runtime: 'mlx-lm',
  modelPath: '/synthetic/local-model', modelSnapshot: 'a'.repeat(40), contextWindowTokens: 4096,
} as AIRuntimeStatus;
const response: OmlxGenerationReply = {
  text: '{"example":true}', completionReason: 'stop', firstTokenMs: 1,
  diagnostics: {
    stage: 'complete', elapsedMs: 10, headersMs: 1, firstTokenMs: 2, lastDeltaMs: 8,
    contentBytes: 16, reasoningBytes: 0, dataFrames: 4, gotFinish: true, gotDone: true,
    usageReceived: true, completionReason: 'stop',
  },
};
type Generate = CodingInferenceLease['client']['generate'];

async function dispatched(input: Parameters<Generate>[0]) {
  assert.equal(input.model, 'same-weights');
  input.inspectWire?.('{}');
  await input.beforeDispatch?.();
}

function fixture(options: {
  generate?: Generate;
  engine?: 'mlx-direct' | 'omlx';
  absent?: boolean;
  memoryPressure?: boolean;
  canRetire?: boolean;
  countTokens?: number;
  countError?: OmlxTransportError;
  requestTimeoutMs?: number;
  modelIdentity?: () => CodingModelIdentity;
  onReady?: () => void;
} = {}) {
  const engines: CodingInferenceEngine[] = [];
  const replyRates: CodingReplyRates[] = [];
  const failures: string[] = [];
  const fallbackReasons: string[] = [];
  const log: string[] = [];
  const releaseModes: boolean[] = [];
  const calls = { direct: 0, acquired: 0, releases: 0, retired: 0, inspected: 0, dispatched: 0, checks: 0 };
  const direct = {
    id: selection.provider,
    status: () => status,
    countCallerTokens: async () => ({ promptTokens: 124, contextWindowTokens: 4096 }),
    async generateCaller(_messages, configured, signal, hooks) {
      signal?.throwIfAborted();
      hooks.inspectWire('{}');
      await hooks.beforeDispatch();
      calls.direct++;
      return {
        ok: true, text: '{}', model: configured.model, runtime: 'mlx-lm', mode: configured.mode,
        provider: configured.provider, thinkingHidden: false, callerResponseFormat: 'json-object',
        generationTps: 17, promptTps: 40,
      };
    },
  } satisfies Partial<ModelProvider>;
  const hooks: CallerProviderHooks = {
    inspectWire: () => { calls.inspected++; },
    beforeDispatch: async () => { calls.dispatched++; },
    contextAdmission: { beforeDispatch: async () => { calls.checks++; }, settled: () => {} },
  };
  const provider = codingInferenceProvider(direct as unknown as ModelProvider, {
    settings: { engine: options.engine ?? 'omlx', requestTimeoutMs: options.requestTimeoutMs ?? 1000 },
    modelIdentity: options.modelIdentity,
    onEngine: (engine, reason, rates) => { engines.push(engine); replyRates.push(rates); if (reason) fallbackReasons.push(reason); },
    onFailure: error => { failures.push(error.kind); },
    logInference: event => { log.push('reason' in event ? `${event.engine}: ${event.reason}` : event.engine); },
    acquire: async (model, _signal, refuse) => {
      calls.acquired++;
      assert.equal(model.modelPath, status.modelPath);
      assert.equal(model.modelSnapshot, status.modelSnapshot);
      if (options.memoryPressure) { refuse?.('memory-pressure'); return undefined; }
      if (options.absent) { refuse?.('app-missing'); return undefined; }
      return {
        model: 'same-weights',
        client: {
          ready: async () => { options.onReady?.(); },
          count: async (_model, _messages, _signal, _timeout, beforeDispatch) => {
            await beforeDispatch?.();
            if (options.countError) throw options.countError;
            return { promptTokens: options.countTokens ?? 120, contextWindowTokens: 4096 };
          },
          generate: options.generate ?? (async input => { await dispatched(input); return response; }),
        },
        retire: async () => { calls.retired++; return options.canRetire ?? true; },
        release: fallingBack => { calls.releases++; releaseModes.push(!!fallingBack); },
      };
    },
  });
  return { engines, replyRates, fallbackReasons, failures, calls, hooks, provider, log, releaseModes,
    run: (signal?: AbortSignal, selected = selection) => provider.generateCaller!([], selected, signal, hooks) };
}

test('eligible Coding preserves the agreed model identity and records the observed engine', async () => {
  const f = fixture();
  const reply = await f.run();
  assert.equal(reply.text, response.text);
  assert.equal(reply.modelSnapshot, status.modelSnapshot);
  assert.equal(reply.provider, selection.provider);
  assert.deepEqual(f.engines, ['omlx']);
  assert.deepEqual(f.replyRates, [{}]);
  assert.deepEqual(f.log, ['omlx']);
  assert.deepEqual(f.releaseModes, [false]);
  assert.equal(f.calls.releases, 1);
  assert.equal(f.calls.direct, 0);
});

test('records only rates from the engine that completed the current reply', async () => {
  let calls = 0;
  const managed = fixture({generate: async input => {
    await dispatched(input);
    return ++calls === 1 ? {...response, generationTps: 36, promptTps: 211} : response;
  }});
  await managed.run();
  await managed.run();
  assert.deepEqual(managed.replyRates, [{generationTps: 36, promptTps: 211}, {}]);
  const direct = fixture({engine: 'mlx-direct'});
  await direct.run();
  assert.deepEqual(direct.engines, ['mlx']);
  assert.deepEqual(direct.replyRates, [{generationTps: 17, promptTps: 40}]);
});

test('a clean output-free death replays only after exact retirement and another authority check', async () => {
  const f = fixture({
    generate: async input => {
      await dispatched(input);
      throw new OmlxTransportError('connection', true);
    },
  });
  await f.run();
  assert.deepEqual(f.engines, ['mlx-fallback']);
  assert.deepEqual(f.replyRates, [{generationTps: 17, promptTps: 40}]);
  assert.deepEqual(f.failures, ['connection']);
  assert.deepEqual(f.calls, { direct: 1, acquired: 1, releases: 1, retired: 1, inspected: 1, dispatched: 1, checks: 2 });
});

test('an authenticated no-start refusal requests idle retirement before fallback', async () => {
  const f = fixture({
    generate: async input => {
      await dispatched(input);
      throw new OmlxTransportError('refused', true, false, true, undefined, true);
    },
  });
  await f.run();
  assert.deepEqual(f.engines, ['mlx-fallback']);
  assert.equal(f.calls.retired, 0);
  assert.deepEqual(f.releaseModes, [true]);
  assert.deepEqual(f.log, ['mlx-fallback: generate']);
  assert.equal(f.calls.direct, 1);
});

test('a resident-only tokenizer refusal retires its worker before falling back', async () => {
  const f = fixture({ countError: new OmlxTransportError('refused') });
  await f.run();
  assert.deepEqual(f.log, ['mlx-fallback: count']);
  assert.deepEqual(f.releaseModes, [true]);
  assert.equal(f.calls.retired, 1);
  assert.equal(f.calls.direct, 1);
});

test('an empty settled stream still requires exact retirement before any direct replay', async () => {
  const f = fixture({
    canRetire: false,
    generate: async input => {
      await dispatched(input);
      throw new OmlxTransportError('protocol', true, false, true);
    },
  });
  await assert.rejects(f.run(), /could not be confirmed stopped/);
  assert.equal(f.calls.retired, 1);
  assert.equal(f.calls.direct, 0);
});

test('possible output and uncertain native retirement each prevent replay', async () => {
  for (const [emitted, canRetire] of [[true, true], [false, false]]) {
    const f = fixture({
      canRetire,
      generate: async input => {
        await dispatched(input);
        throw new OmlxTransportError('connection', true, emitted, false);
      },
    });
    await assert.rejects(f.run(), /interrupted|could not be confirmed stopped/);
    assert.equal(f.calls.direct, 0);
    assert.equal(f.calls.retired, 1);
    assert.equal(f.calls.releases, canRetire ? 1 : 0);
  }
});

test('Stop aborts the exact optional request and retires it without replay', async () => {
  const stop = new AbortController();
  const f = fixture({
    generate: async input => {
      await dispatched(input);
      stop.abort();
      assert.ok(input.signal?.aborted);
      throw new OmlxTransportError('cancelled', true);
    },
  });
  await assert.rejects(f.run(stop.signal), { cancelled: true });
  assert.equal(f.calls.retired, 1);
  assert.equal(f.calls.direct, 0);
});

test('revoked authority remains a refusal before the optional worker receives generation', async () => {
  const f = fixture();
  f.hooks.beforeDispatch = async () => { throw new Error('Authority revoked'); };
  await assert.rejects(f.run(), /Authority revoked/);
  assert.equal(f.calls.retired, 0);
  assert.equal(f.calls.direct, 0);
});

test('a new direct-worker epoch during optional preparation revokes dispatch', async () => {
  let workerEpoch = 1;
  const f = fixture({
    modelIdentity: () => ({...status, workerEpoch}),
    onReady: () => { workerEpoch++; },
  });
  await assert.rejects(f.run(), { notStarted: true });
  assert.equal(f.calls.dispatched, 0);
  assert.equal(f.calls.direct, 0);
});

test('the configured Coding deadline is logged as timeout instead of Stop', async () => {
  const f = fixture({
    requestTimeoutMs: 20,
    generate: async input => {
      await dispatched(input);
      await delay(35);
      assert.ok(input.signal?.aborted);
      throw new OmlxTransportError('cancelled', true);
    },
  });
  await assert.rejects(f.run(), /exceeded its deadline/);
  assert.deepEqual(f.failures, ['timeout']);
  assert.equal(f.calls.direct, 0);
});

test('missing package or larger optional token charge falls back before generation', async () => {
  for (const [f, reason] of [[fixture({ memoryPressure: true }), 'memory-pressure'], [fixture({ absent: true }), 'app-missing'], [fixture({ countTokens: 125 }), 'count-fits']] as const) {
    await f.run();
    assert.deepEqual(f.log, [`mlx-fallback: ${reason}`]);
    assert.deepEqual(f.fallbackReasons, [reason]);
    assert.deepEqual(f.engines, ['mlx-fallback']);
    assert.equal(f.calls.direct, 1);
    assert.equal(f.calls.dispatched, 1);
  }
});

test('using direct explicitly and using ordinary Chat both bypass optional acquisition', async () => {
  const f = fixture({engine: 'mlx-direct'});
  await f.run();
  assert.deepEqual(f.engines, ['mlx']);
  const ordinary = fixture();
  await ordinary.run(undefined, { ...selection, mode: 'chat' });
  assert.deepEqual(ordinary.engines, []);
  assert.equal(f.calls.acquired + ordinary.calls.acquired, 0);
});

test('Coding launch setting defaults to oMLX with a bounded optional deadline', () => {
  assert.deepEqual(codingInferenceSettings({}), {engine: 'omlx', requestTimeoutMs: 240_000});
  assert.deepEqual(codingInferenceSettings({
    ZEROOS_CODING_ENGINE: 'mlx-direct', ZEROOS_CODING_REQUEST_TIMEOUT_SECONDS: '420',
  }), {engine: 'mlx-direct', requestTimeoutMs: 420_000});
  assert.deepEqual(codingInferenceSettings({
    ZEROOS_CODING_ENGINE: 'invalid', ZEROOS_CODING_REQUEST_TIMEOUT_SECONDS: '601',
  }), {engine: 'mlx-direct', requestTimeoutMs: 240_000});
});
