import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { OMLX_BENCHMARK_PROMPTS, observeCompletion, parseBenchmarkArgs, runBenchmark } from './omlx-benchmark.mjs';
import { serialMeasure } from './omlx-benchmark-direct.mjs';

const model = 'a'.repeat(40);
const snapshotDigest = 'b'.repeat(64);
const key = 'c'.repeat(64);
const frame = (choices, usage) => 'data: ' + JSON.stringify({ model, choices, ...(usage ? { usage } : {}) }) + '\r\n\r\n';
const step = (delta, finish = null) => [{ index: 0, delta, finish_reason: finish }];
const done = 'data: [DONE]\r\n\r\n';
const usage = { prompt_tokens: 18, completion_tokens: 6, prompt_tokens_details: { cached_tokens: 4 },
  generation_tokens_per_second: 20 };
const completion = frame(step({ content: 'private test output' })) + frame(step({}, 'stop')) + frame([], usage) + done;
const args = (parallel = '3', engine = 'omlx') => ['--engine', engine, ...(engine === 'mlx'
  ? ['--python-bin', '/synthetic/python', '--model-dir', `/synthetic/${model}`, '--model-name', 'fixture/selected']
  : ['--port', '43210']), '--snapshot-id', model,
  '--snapshot-sha256', snapshotDigest, '--prompt', 'hello', '--parallel', parallel, '--confirm-disposable-cold-cache'];
function source(text) {
  const bytes = Buffer.from(text);
  return Readable.from(Array.from(bytes, byte => Buffer.from([byte])));
}

test('benchmark reports real usage and clock deltas across fragmented SSE, without text', async () => {
  const wire = ': prefill keepalive\r\n\r\n'
    + frame(step({ role: 'assistant' })) + frame(step({ reasoning_content: 'private reason' }))
    + frame(step({ content: 'é' })) + frame(step({}, 'stop')) + frame([], usage) + done;
  const ticks = [200, 300, 600];
  const row = await observeCompletion(source(wire), model, () => ticks.shift(), 100);
  assert.deepEqual(row, { status: 'complete', finish: 'stop', firstTokenMs: 100, firstVisibleMs: 200,
    totalMs: 500, promptTokens: 18, completionTokens: 6, endToEndTokensPerSecond: 12,
    providerDecodeTokensPerSecond: 20, cachedPromptTokens: 4 });
  assert.doesNotMatch(JSON.stringify(row), /private|fixture|é/);
  assert.match(OMLX_BENCHMARK_PROMPTS.todo, /index\.html.*node:test.*run the tests/);
});

test('benchmark never estimates completion counts or accepts an interrupted stream', async () => {
  const response = frame(step({ content: 'result' })) + frame(step({}, 'stop'));
  await assert.rejects(observeCompletion(source(response + done), model), /missing_usage/);
  const counts = frame([], { prompt_tokens: 15, completion_tokens: 1 });
  await assert.rejects(observeCompletion(source(response + counts), model), /incomplete_stream/);
  await assert.rejects(observeCompletion(source(response + counts + done.slice(0, -3)), model), /partial_event/);
  await assert.rejects(observeCompletion(source(response + counts + done), 'fixture/other-model'), /invalid_completion/);
  await assert.rejects(observeCompletion(source(frame(step({ tool_calls: [{}] })) + done), model), /unexpected_tool_output/);
  await assert.rejects(observeCompletion(source(response + counts + done + counts), model), /invalid_completion/);
  await assert.rejects(observeCompletion(source(response + counts + counts + done), model), /invalid_usage/);
  const invalidCache = frame([], { prompt_tokens: 1, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 2 } });
  await assert.rejects(observeCompletion(source(response + invalidCache + done), model), /invalid_usage/);
});

test('benchmark accepts only bounded synthetic workloads and exact snapshot identity', () => {
  assert.equal(parseBenchmarkArgs(args('1')).parallel, 1);
  assert.equal(parseBenchmarkArgs(args()).parallel, 3);
  assert.throws(() => parseBenchmarkArgs(args('2')), /confirmation/);
  assert.throws(() => parseBenchmarkArgs(args().filter(value => value !== '--confirm-disposable-cold-cache')), /confirmation/);
  assert.throws(() => parseBenchmarkArgs(args().map(value => value === model ? 'friendly-model-label' : value)), /exact snapshot/);
  assert.throws(() => parseBenchmarkArgs([...args(), '--prompt', 'private input']), /confirmation/);
  assert.throws(() => parseBenchmarkArgs([...args(), '--url', 'https://example.invalid']), /Unknown option/);
});

function http(statusCode, body = '', contentType = 'application/json') {
  return Object.assign(source(body), { statusCode, headers: { 'content-type': contentType } });
}
function health(version = '0.8.2') {
  const response = http(200, '{"status":"healthy"}');
  response.headers['x-zeroos-omlx-version'] = version;
  return response;
}

test('one or three requests run against a private oMLX runtime without reporting text', async () => {
  for (const parallel of [1, 3]) {
    let active = 0;
    let maxActive = 0;
    let completions = 0;
    const result = await runBenchmark(args(String(parallel)), source(key), async (port, endpoint, options) => {
      assert.equal(port, 43210);
      assert.ok(options.signal instanceof AbortSignal);
      if (endpoint === '/v1/models') return options.key === undefined ? http(401) : http(200, JSON.stringify({ data: [{ id: model }] }));
      if (endpoint === '/health') {
        assert.equal(options.key, key);
        return health();
      }
      assert.equal(endpoint, '/v1/chat/completions');
      assert.equal(options.key, key);
      assert.equal(options.body.model, model);
      assert.equal(options.body.seed, 11);
      assert.equal(options.body.temperature, 0.2);
      assert.equal(options.body.response_format.json_schema.schema.anyOf[0].properties.kind.const, 'zeroos.build-action');
      assert.equal(options.body.messages[1].content, OMLX_BENCHMARK_PROMPTS.hello);
      completions++;
      maxActive = Math.max(maxActive, ++active);
      await Promise.resolve();
      active--;
      return http(200, completion, 'text/event-stream');
    });
    assert.equal(maxActive, parallel);
    assert.equal(completions, parallel * 2);
    assert.equal(result.cold.rows.length, parallel);
    assert.equal(result.warm.rows.length, parallel);
    assert.ok(result.warm.rows.every(row => row.status === 'complete'));
    assert.equal(result.surface, 'structured-build-first-turn');
    assert.equal(result.engine, 'omlx');
    assert.equal(result.operatorSnapshotSha256, snapshotDigest);
    assert.doesNotMatch(JSON.stringify(result), /private|Hello, World/);
    assert.ok(!JSON.stringify(result).includes(key));
  }
});

test('direct mode owns one serial worker across two bursts and never uses HTTP', async () => {
  let opened = 0;
  let closed = 0;
  let active = 0;
  let calls = 0;
  const result = await runBenchmark(args('3', 'mlx'), source(''), () => assert.fail('Direct mode contacted HTTP.'), async config => {
    opened++;
    assert.equal(config.modelDir, `/synthetic/${model}`);
    assert.equal(config.snapshot, snapshotDigest);
    return {
      measure: serialMeasure(async (body, signal, _start, remaining) => {
        assert.equal(++active, 1);
        assert.ok(!signal.aborted && remaining > 0);
        assert.equal(body.response_format.json_schema.schema.anyOf[0].properties.kind.const, 'zeroos.build-action');
        assert.equal(body.seed, 11);
        calls++;
        await Promise.resolve();
        active--;
        return { status: 'complete', firstTokenMs: 10, completionTokens: 12 };
      }),
      async close() { closed++; },
    };
  });
  assert.equal(result.engine, 'mlx');
  assert.equal(result.warm.rows.length, 3);
  assert.equal(calls, 6);
  assert.equal(opened, 1);
  assert.equal(closed, 1);
});

test('time in the direct queue consumes the per-request deadline', async () => {
  let now = 1;
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const serial = serialMeasure(async body => {
    assert.equal(body, 'first');
    await wait;
    return body;
  }, () => now);
  const { signal } = new AbortController();
  const first = serial('first', signal, 0, 30);
  const late = serial('expired', signal, 0, 5);
  await Promise.resolve();
  now = 10;
  release();
  assert.equal(await first, 'first');
  await assert.rejects(late, /timeout/);
});

test('mismatched, non-private and interrupted runners cannot yield a completed benchmark', async () => {
  await assert.rejects(runBenchmark(args('1'), source(key), async () => http(200)), /authentication/);
  await assert.rejects(runBenchmark(args('1'), source(key), async (_port, endpoint) =>
    endpoint === '/health' ? health('0.8.0') : http(401)), /pinned oMLX version/);
  await assert.rejects(runBenchmark(args('1'), source(key), async (_port, endpoint, options) => {
    if (endpoint === '/health') return health();
    return options.key ? http(200, JSON.stringify({ data: [{ id: model }, { id: 'unrelated-model' }] })) : http(401);
  }), /exact local snapshot/);
  let attempts = 0;
  const failed = await runBenchmark(args('1'), source(key), async (_port, endpoint, options) => {
    if (endpoint === '/v1/models') return options.key ? http(200, JSON.stringify({ data: [{ id: model }] })) : http(403);
    if (endpoint === '/health') return health();
    attempts++;
    return http(200, frame(step({ content: 'partial output' })), 'text/event-stream');
  });
  assert.equal(attempts, 1);
  assert.equal(failed.cold.rows[0].status, 'failed');
  assert.equal(failed.cold.rows[0].failure, 'incomplete_stream');
  assert.equal(failed.warm, null);
  assert.doesNotMatch(JSON.stringify(failed), /partial output/);
});
