/** One source MLX worker on private stdio. No HTTP listener or shared application state. */
import { spawn, spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const WORKER = fileURLToPath(new URL('../server/mlxRuntimeWorker.py', import.meta.url));
const PROFILE = '(version 1)(allow default)(deny network*)(deny file-write* (require-not (subpath (param "BENCH_ROOT"))))';
const LANE = 'mlxRuntimeWorker[.]py|omlx_boot[.]py|/Applications/(zeroOS|ZER0)[.]app/Contents/MacOS/';
const LOAD_MS = 120_000;
const finitePositive = value => Number.isFinite(value) && value > 0;

/** Preserve the arrival order and consider queue time part of each request's deadline. */
export function serialMeasure(measure, clock = () => performance.now()) {
  let tail = Promise.resolve();
  return async (body, signal, start, deadlineMs) => {
    const previous = tail;
    let release;
    tail = new Promise(resolve => { release = resolve; });
    try {
      await previous;
      signal.throwIfAborted();
      const remaining = Math.floor(deadlineMs - (clock() - start));
      if (remaining <= 0) throw Error('timeout');
      return await measure(body, signal, start, remaining);
    } finally {
      release();
    }
  };
}

function onNumericProgress(stream, observe) {
  let line = '';
  let overflow = false;
  stream.on('data', chunk => {
    const text = chunk.toString();
    let offset = 0;
    while (offset < text.length) {
      const next = text.indexOf('\n', offset);
      const tail = text.slice(offset, next < 0 ? undefined : next);
      if (!overflow && line.length + tail.length <= 8192) line += tail;
      else overflow = true;
      if (next < 0) break;
      if (!overflow) {
        const match = /^\[mlx-progress\] op=(\d{1,12}) prompt=\d{1,9} gen=1 elapsedMs=\d{1,9}$/.exec(line);
        if (match) observe(match[1]);
      }
      line = '';
      overflow = false;
      offset = next + 1;
    }
  });
}

export async function startDirectBenchmark(config) {
  const { pythonBin, modelDir, modelName, model } = config;
  if (process.platform !== 'darwin' || !isAbsolute(pythonBin) || !isAbsolute(modelDir)
    || await realpath(modelDir) !== modelDir || basename(modelDir) !== model
    || !(await stat(pythonBin)).isFile() || !(await stat(join(modelDir, 'config.json'))).isFile()) {
    throw Error('Direct fixture requires an existing local MLX interpreter and matching model snapshot.');
  }
  await access(pythonBin, constants.X_OK);
  const { WorkerChannel } = await import('../server/mlxWorkerChannel.ts');
  const lane = spawnSync('/usr/bin/pgrep', ['-f', LANE], { stdio: 'ignore', timeout: 3000 });
  if (lane.error || lane.status !== 1) throw Error('The model lane must be free.');
  const root = await mkdtemp(join(await realpath(tmpdir()), 'zeroos-direct-benchmark-'));
  let owned;
  try {
    const child = spawn('/usr/bin/sandbox-exec', ['-D', `BENCH_ROOT=${root}`, '-p', PROFILE, pythonBin, '-B', '-u', WORKER, '--private-model-channel'], {
      cwd: root, stdio: ['pipe','pipe','pipe','pipe'], env: {
        PATH: '/usr/bin:/bin', HOME: root, TMPDIR: root, XDG_CACHE_HOME: root, HF_HOME: root,
        HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1',
        PYTHONNOUSERSITE: '1',
      },
    });
    const control = child.stdio[3];
    const channel = new WorkerChannel(child, () => {}, undefined, (id,payload) => {
      if (['load','count_tokens','chat'].includes(payload.op)) {
        control.write(JSON.stringify({id,op:payload.op,batch:payload.batch??false,mode:payload.mode??''})+'\n');
      }
    }, config.snapshot);
    owned = channel;
    control.on('error', () => { void channel.retire(Error('Direct benchmark admission channel closed.'),0); });
    control.write(JSON.stringify({schema:1,epoch:channel.identity,runtime:'mlx-lm',model:{model:modelName,
      modelPath:modelDir, modelSnapshot:model, modelFingerprint:config.snapshot, locatorKind:'hf-snapshot'}})+'\n');
    let request;
    onNumericProgress(child.stderr, operation => {
      if (request?.identity === `${channel.identity}:${operation}` && request.first === null) request.first = performance.now();
    });
    const loaded = await channel.request({ op: 'load' }, LOAD_MS);
    if (loaded.loaded !== true || loaded.model !== modelName || loaded.modelSnapshot !== model || loaded.modelPath !== modelDir
      || loaded.codingSnapshot?.path !== modelDir || loaded.codingSnapshot.revision !== model
      || loaded.codingSnapshot.fingerprint !== config.snapshot) {
      throw Error('The loaded MLX worker did not prove the selected snapshot.');
    }
    return {
      measure: serialMeasure(async (body, signal, start, remaining) => {
        const payload = {
          op: 'chat', mode: 'coding', requireContextAdmission: true, callerResponseFormat: 'json-object',
          callerResponseSchema: body.response_format.json_schema.schema, messages: body.messages,
          maxTokens: body.max_tokens, seed: body.seed, temperature: body.temperature,
        };
        const pending = channel.request(payload, remaining, signal);
        const observation = { identity: channel.active?.id, first: null };
        request = observation;
        try {
          const reply = await pending;
          signal.throwIfAborted();
          if (reply.model !== modelName || reply.modelSnapshot !== model || reply.modelPath !== modelDir
            || reply.callerResponseFormat !== 'json-object' || reply.seed !== body.seed || reply.temperature !== body.temperature
            || !['eos', 'length'].includes(reply.completionReason)
            || !Number.isSafeInteger(reply.promptTokens) || reply.promptTokens <= 0
            || !Number.isSafeInteger(reply.generationTokens) || reply.generationTokens <= 0 || reply.generationTokens > body.max_tokens) {
            throw Error('invalid_completion');
          }
          const totalMs = performance.now() - start;
          return { status: 'complete', finish: reply.completionReason === 'eos' ? 'stop' : 'length',
            firstTokenMs: observation.first === null ? null : observation.first - start, firstVisibleMs: null,
            totalMs, promptTokens: reply.promptTokens, completionTokens: reply.generationTokens,
            endToEndTokensPerSecond: totalMs > 0 ? reply.generationTokens * 1000 / totalMs : null,
            providerDecodeTokensPerSecond: finitePositive(reply.generationTps) ? reply.generationTps : null, cachedPromptTokens: null };
        } finally { request = undefined; }
      }),
      async close() {
        child.stdin.end();
        if (!await channel.retire(Error('Direct benchmark closed.'), 1000)) throw Error('Direct benchmark worker retirement is unconfirmed.');
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    if (!owned || await owned.retire(Error('Direct benchmark setup failed.'))) await rm(root, { recursive: true, force: true });
    throw error;
  }
}
