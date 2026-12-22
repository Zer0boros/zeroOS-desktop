/**
 * Explicit local qualification. Uses an owned direct subprocess or a prepared private oMLX runner.
 * Use one fresh runner per engine, fixture and parallelism for comparable initial bursts.
 * The initial burst can share prefix work across requests. Confirm actual reuse from token counts.
 * This measures inference streams, without Build actions, project writes or application tests.
 */
import { request } from 'node:http';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { startDirectBenchmark } from './omlx-benchmark-direct.mjs';

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_TOKENS = 4096;
const REQUEST_TIMEOUT_MS = 240_000;
const PREFLIGHT_TIMEOUT_MS = 3_000;
const OMLX_VERSION = '0.8.2';
const SEED = 11;
const TEMPERATURE = 0.2;
const SYSTEM_PROMPT = 'You are ZER0 Coding. Return a single PLAN action for the requested offline project.';
export const OMLX_BENCHMARK_PROMPTS = Object.freeze({
  todo: 'Make a to-do web app in one index.html with add, tick and delete, write a test for it with node:test, and run the tests.',
  hello: 'Make a simple Hello World website in one standalone index.html with a visible heading that says Hello, World!',
});

export function parseBenchmarkArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      engine: { type: 'string' },
      port: { type: 'string' },
      'python-bin': { type: 'string' },
      'model-dir': { type: 'string' },
      'model-name': { type: 'string' },
      'snapshot-id': { type: 'string' },
      'snapshot-sha256': { type: 'string' },
      prompt: { type: 'string' },
      parallel: { type: 'string' },
      'confirm-disposable-cold-cache': { type: 'boolean' },
    },
  });
  const { engine, port, 'snapshot-id': model, 'snapshot-sha256': snapshot, prompt, parallel } = values;
  const { 'python-bin': pythonBin, 'model-dir': modelDir, 'model-name': modelName } = values;
  const validOmlx = engine === 'omlx' && /^\d{1,5}$/.test(port ?? '') && Number(port) >= 1024 && Number(port) <= 65535
    && pythonBin === undefined && modelDir === undefined && modelName === undefined;
  const validDirect = engine === 'mlx' && !!pythonBin && !!modelDir && port === undefined
    && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(modelName ?? '') && modelName.length <= 160
    && /^[a-f0-9]{40}$/.test(model ?? '');
  if ((!validOmlx && !validDirect) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(model ?? '')
    || !/^[a-f0-9]{64}$/.test(snapshot ?? '') || !Object.hasOwn(OMLX_BENCHMARK_PROMPTS, prompt ?? '')
    || !['1', '3'].includes(parallel) || !values['confirm-disposable-cold-cache']) {
    throw new Error('Expected a private loopback port or direct interpreter/model paths, exact snapshot and digest, prompt, parallel count and cold-cache confirmation.');
  }
  return { engine, ...(validOmlx ? { port: Number(port) } : { pythonBin, modelDir, modelName }),
    model, snapshot, prompt, parallel: Number(parallel) };
}

async function keyFromStdin(stdin) {
  if (stdin.isTTY) throw new Error('Supply the disposable runner key through standard input.');
  let value = '';
  for await (const chunk of stdin) {
    value += String(chunk);
    if (value.length > 257) throw new Error('Invalid disposable runner key.');
  }
  value = value.trimEnd();
  if (!/^[A-Za-z0-9._~+-]{32,256}$/.test(value)) throw new Error('Invalid disposable runner key.');
  return value;
}

function localRequest(port, path, { key, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const encoded = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = request({
      hostname: '127.0.0.1', port, path, agent: false, signal,
      method: encoded ? 'POST' : 'GET',
      headers: {
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(encoded ? { 'Content-Type': 'application/json', 'Content-Length': encoded.length } : {}),
      },
    }, resolve);
    req.once('error', reject);
    req.end(encoded);
  });
}

async function* readChunks(stream) {
  let size = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_RESPONSE_BYTES) throw Error('response_limit');
    yield decoder.decode(chunk, { stream: true });
  }
  const rest = decoder.decode();
  if (rest) yield rest;
}

async function readJson(response) {
  try {
    if (response.statusCode !== 200 || !/^application\/json(?:;|$)/i.test(response.headers['content-type'] ?? '')) {
      throw new Error('Runner authentication failed.');
    }
    let text = '';
    for await (const chunk of readChunks(response)) text += chunk;
    return JSON.parse(text);
  } finally {
    response.destroy();
  }
}

async function verifyRunner(config, key, httpRequest) {
  const anonymous = await httpRequest(config.port, '/v1/models', { signal: AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS) });
  const anonymousStatus = anonymous.statusCode;
  anonymous.destroy();
  if (anonymousStatus !== 401 && anonymousStatus !== 403) throw new Error('Runner did not require authentication.');
  const health = await httpRequest(config.port, '/health', { key, signal: AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS) });
  if (config.engine === 'omlx' && health.headers['x-zeroos-omlx-version'] !== OMLX_VERSION) {
    health.destroy();
    throw new Error('Runner does not report the pinned oMLX version.');
  }
  if ((await readJson(health)).status !== 'healthy') throw new Error('Disposable runner is not ready.');
  const verified = await httpRequest(config.port, '/v1/models', { key, signal: AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS) });
  const { data: models } = await readJson(verified);
  if (!Array.isArray(models) || models.length !== 1 || models[0]?.id !== config.model) {
    throw new Error('Disposable runner must expose only the exact local snapshot ID.');
  }
}

async function* events(body) {
  let buffer = '';
  let frame = [];
  for await (const chunk of readChunks(body)) {
    buffer += chunk;
    for (let newline; (newline = buffer.indexOf('\n')) >= 0;) {
      const line = buffer.slice(0, newline).replace(/\r$/, '');
      buffer = buffer.slice(newline + 1);
      if (line.startsWith('data:')) frame.push(line.slice(5).replace(/^ /, ''));
      if (!line && frame.length) {
        yield frame.join('\n');
        frame = [];
      }
    }
  }
  if (buffer || frame.length) throw Error('partial_event');
}

/** Emits numeric observations only. Reasoning output can precede the first visible text. */
export async function observeCompletion(reply, expectedModel, clock = () => performance.now(), start = clock()) {
  let firstToken = null;
  let firstVisible = null;
  let finish = null;
  let promptTokens = null;
  let completionTokens = null;
  let cachedPromptTokens = null;
  let providerDecodeTokensPerSecond = null;
  let done = false;
  for await (const message of events(reply)) {
    if (done) throw Error('invalid_completion');
    if (message === '[DONE]') {
      done = true;
      continue;
    }
    const frame = JSON.parse(message);
    if (!frame || frame.error || (frame.model != null && frame.model !== expectedModel) || !Array.isArray(frame.choices)) {
      throw Error('invalid_completion');
    }
    const counts = frame.usage;
    if (counts != null) {
      if (completionTokens !== null || frame.choices.length || finish === null
        || !Number.isSafeInteger(counts.prompt_tokens) || counts.prompt_tokens < 1
        || !Number.isSafeInteger(counts.completion_tokens) || counts.completion_tokens < 0
        || counts.completion_tokens > MAX_OUTPUT_TOKENS) throw Error('invalid_usage');
      promptTokens = counts.prompt_tokens;
      completionTokens = counts.completion_tokens;
      const cached = counts.prompt_tokens_details?.cached_tokens;
      if (cached !== undefined && (!Number.isSafeInteger(cached) || cached < 0 || cached > promptTokens)) throw Error('invalid_usage');
      cachedPromptTokens = cached ?? null;
      const decode = counts.generation_tokens_per_second;
      if (Number.isFinite(decode) && decode > 0) providerDecodeTokensPerSecond = decode;
    }
    if (!frame.choices.length) continue; // Usage-only frame.
    if (frame.choices.length !== 1 || frame.choices[0]?.index !== 0 || finish !== null || frame.model !== expectedModel) {
      throw Error('invalid_completion');
    }
    const { delta, finish_reason: reason } = frame.choices[0];
    if (!delta || delta.tool_calls || delta.function_call) throw Error('unexpected_tool_output');
    const visible = typeof delta.content === 'string' && delta.content.length > 0;
    const reasoning = typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0;
    if ((visible || reasoning) && firstToken === null) firstToken = clock();
    if (visible && firstVisible === null) firstVisible = clock();
    if (reason != null) {
      if (reason !== 'stop' && reason !== 'length') throw Error('unexpected_finish');
      finish = reason;
    }
  }
  if (!done || !finish || firstToken === null) throw Error('incomplete_stream');
  if (completionTokens === null || completionTokens < 1) throw Error('missing_usage');
  const totalMs = clock() - start;
  return {
    status: 'complete',
    finish,
    firstTokenMs: firstToken - start,
    firstVisibleMs: firstVisible === null ? null : firstVisible - start,
    totalMs,
    promptTokens,
    completionTokens,
    endToEndTokensPerSecond: totalMs > 0 ? completionTokens * 1000 / totalMs : null,
    providerDecodeTokensPerSecond,
    cachedPromptTokens,
  };
}

async function measureOmlx(config, key, body, signal, start, httpRequest) {
  const response = await httpRequest(config.port, '/v1/chat/completions', {
    key, signal, body,
  });
  try {
    if (response.statusCode !== 200 || !/^text\/event-stream(?:;|$)/i.test(response.headers['content-type'] ?? '')) {
      throw Error('request_refused');
    }
    return await observeCompletion(response, config.model, () => performance.now(), start);
  } finally {
    response.destroy();
  }
}

async function burst(config, body, cache, measure) {
  const start = performance.now();
  const rows = await Promise.all(Array.from({ length: config.parallel }, async (_, i) => {
    const requestStart = performance.now();
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    try {
      return { session: i + 1, ...await measure(body, signal, requestStart, REQUEST_TIMEOUT_MS) };
    } catch (error) {
      const failure = signal.aborted ? 'timeout' : KNOWN_FAILURES.has(error?.message) ? error.message : 'transport_or_protocol';
      return { session: i + 1, status: 'failed', failure, totalMs: performance.now() - requestStart };
    }
  }));
  return { cache, elapsedMs: performance.now() - start, rows };
}

const KNOWN_FAILURES = new Set([
  'request_refused', 'invalid_completion', 'invalid_usage', 'unexpected_tool_output', 'unexpected_finish',
  'partial_event', 'response_limit', 'incomplete_stream', 'missing_usage',
  'timeout',
]);

export async function runBenchmark(argv, stdin = process.stdin, httpRequest = localRequest, startDirect = startDirectBenchmark) {
  const config = parseBenchmarkArgs(argv);
  const { buildTurnResponseSchema } = await import('../server/codingBuild.ts');
  const body = {
    model: config.model,
    messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: OMLX_BENCHMARK_PROMPTS[config.prompt] }],
    max_tokens: MAX_OUTPUT_TOKENS, stream: true, stream_options: { include_usage: true }, temperature: TEMPERATURE, seed: SEED,
    response_format: { type: 'json_schema', json_schema: { name: 'zeroos_coding', strict: true, schema: buildTurnResponseSchema(undefined) } },
  };
  let direct;
  try {
    let measure;
    if (config.engine === 'mlx') {
      direct = await startDirect(config);
      measure = direct.measure;
    } else {
      const key = await keyFromStdin(stdin);
      await verifyRunner(config, key, httpRequest);
      measure = (body, signal, start) => measureOmlx(config, key, body, signal, start, httpRequest);
    }
    const cold = await burst(config, body, 'operator-confirmed-initial', measure);
    const warm = cold.rows.every(row => row.status === 'complete') ? await burst(config, body, 'repeated-prefix', measure) : null;
    return {
      version: 1, engine: config.engine, modelSnapshotId: config.model, operatorSnapshotSha256: config.snapshot,
      prompt: config.prompt, parallel: config.parallel, maxOutputTokens: MAX_OUTPUT_TOKENS, requestTimeoutMs: REQUEST_TIMEOUT_MS,
      surface: 'structured-build-first-turn', seed: SEED, temperature: TEMPERATURE, cold, warm,
    };
  } finally { await direct?.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runBenchmark(process.argv.slice(2));
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    process.exitCode = result.warm?.rows.every(row => row.status === 'complete') ? 0 : 1;
  } catch {
    // Never print HTTP bodies, prompts, environment, URLs, keys, or raw exception messages.
    process.stderr.write('Benchmark refused. Check the arguments, disposable runner authentication, and local model selection.\n');
    process.exitCode = 1;
  }
}
