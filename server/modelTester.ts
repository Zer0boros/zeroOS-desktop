import { CodingDeveloperToolsError } from './codingDeveloperTools.js';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createEngineAgent } from './codingBenchmark/engineAgent.js';
import { HARNESS_VERSION, hashFixtureSet, runFixture, SEEDS } from './codingBenchmark/runFixture.js';
import { COMPLETE_ISOLATION, networkIsolation } from './codingBenchmark/sandbox.js';
import { HARNESS_BUDGETS, type Fixture, type RunRecord } from './codingBenchmark/types.js';
import type { BuildProgress, BuildRun } from './codingBuild.js';
import { buildRunResolved, stopOwnedBuildRun } from './codingBuildRun.js';
import { currentBuildTestReceipt, currentBuildTestRun } from './codingBuildObservation.js';
import { durableWriteChecked, rootIdentity } from './lifecycleStoreIO.js';
import { MODEL_TEST_FIXTURES } from './modelTesterFixtures.js';
import type { ModelProvider } from './modelProvider.js';
import { MODEL_TESTER_STOP_UNCONFIRMED as SETTLE_ERROR, type ModelTesterRun, type ModelTesterScore, type ModelTesterView } from '../shared/contracts/modelTester.js';

const SUITE = ['coding-model-tester/2', HARNESS_VERSION, hashFixtureSet(MODEL_TEST_FIXTURES),
  SEEDS[0], HARNESS_BUDGETS.maxSteps, HARNESS_BUDGETS.wallMs].join(':');
const MAX_MODELS = 8;
const MAX_SCORES = 128;
const MAX_STORE_BYTES = 256 * 1024;
const MAX_SLOWDOWN = 1.25;
const MODEL_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MODEL_FINGERPRINT = /^[A-Za-z0-9_-]{1,128}$/;
const NAME_WITH_NO_PATH = /^[^\\/\x00-\x1f\x7f]{1,120}$/;
const READ_ERROR = 'Model Tester could not read its saved scores.';
const RUN_ERROR = 'Model Tester could not finish. Check that the selected models are available and fit this computer.';

export type ModelTesterModel = {
  modelId: string;
  modelName: string;
  modelFingerprint: string;
  provider: ModelProvider;
  release: () => void | Promise<void>;
};

type Result = Pick<RunRecord, 'final' | 'solved' | 'hidden' | 'steps' | 'stopReason' | 'budgetExceeded' | 'error'>;
type FixtureResult = { result: Result; progress?: BuildProgress; timeMs: number };
type Execute = (fixture: Fixture, model: ModelTesterModel, signal: AbortSignal) => Promise<FixtureResult>;
type StoredScore = {
  batchId: string;
  suite: string;
  modelFingerprint: string;
  score: ModelTesterScore;
};
type ActiveRun = { view: ModelTesterRun; controller: AbortController; done: Promise<void> };

export type ModelTesterOptions = {
  storePath: () => string | Promise<string>;
  openModel: (modelId: string, signal: AbortSignal) => Promise<ModelTesterModel>;
  reserve?: () => (() => void);
  runtimeProfile?: () => string;
  /** Synthetic test injection. The product calls the sealed Build harness above. */
  execute?: Execute;
};

export class ModelTesterInputError extends Error {}
class UnsettledModelTest extends Error {
  constructor(readonly runs: readonly BuildRun[] = [], readonly missingRunIdentity = false) { super(SETTLE_ERROR); }
}

function verifyModel(model: ModelTesterModel, id: string) {
  if (model.modelId !== id || !MODEL_FINGERPRINT.test(model.modelFingerprint)) {
    throw new Error('Model Tester received a mismatched model.');
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const pattern = (value: unknown, matcher: RegExp): value is string =>
  typeof value === 'string' && matcher.test(value);

function parseCounts(value: unknown) {
  if (!record(value) || !count(value.passed) || !count(value.failed) || !count(value.total)
    || value.total < value.passed + value.failed) throw new Error(READ_ERROR);
  return { passed: value.passed, failed: value.failed, total: value.total };
}

// A saved or changed file cannot publish additional fields such as raw harness errors or project paths.
function parseScore(value: unknown): StoredScore {
  if (!record(value) || !pattern(value.batchId, MODEL_ID) || typeof value.suite !== 'string'
    || value.suite.length > 256 || !pattern(value.modelFingerprint, MODEL_FINGERPRINT)
    || !record(value.score)) throw new Error(READ_ERROR);
  const row = value.score;
  const fixture = MODEL_TEST_FIXTURES.find(item => item.id === row.fixtureId);
  if (!fixture || !pattern(row.modelId, MODEL_ID) || !pattern(row.modelName, NAME_WITH_NO_PATH)
    || row.role !== 'coding' || typeof row.finished !== 'boolean' || typeof row.passed !== 'boolean'
    || !record(row.checks) || typeof row.checks.complete !== 'boolean' || !count(row.steps) || !count(row.timeMs)
    || typeof row.measuredAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.measuredAt)) throw new Error(READ_ERROR);
  let tests: ModelTesterScore['tests'] = null;
  if (row.tests !== null) {
    if (!record(row.tests)) throw new Error(READ_ERROR);
    const status = row.tests.status;
    if (status !== 'passed' && status !== 'failed' && status !== 'did-not-complete') throw new Error(READ_ERROR);
    tests = { ...parseCounts(row.tests), status };
  }
  const errors = [
    'The task reached its time or step limit.',
    'The model did not finish the task.',
    'The independent checks did not complete.',
    'Some independent checks failed.',
    'The project tests failed.',
    'The project tests did not run to completion.',
    'No passing project test case was confirmed.',
  ];
  if (row.error !== null && (typeof row.error !== 'string' || !errors.includes(row.error))) throw new Error(READ_ERROR);
  return {
    batchId: value.batchId, suite: value.suite, modelFingerprint: value.modelFingerprint,
    score: {
      modelId: row.modelId, modelName: row.modelName, fixtureId: fixture.id, fixtureName: fixture.title,
      role: 'coding', finished: row.finished, passed: row.passed, steps: row.steps, timeMs: row.timeMs,
      checks: { ...parseCounts(row.checks), complete: row.checks.complete }, tests,
      error: row.error, measuredAt: row.measuredAt,
    },
  };
}

async function readStore(destination: string) {
  const root = path.dirname(destination);
  const filename = path.basename(destination);
  const identity = await rootIdentity(root);
  const openPath = path.join(identity.path, filename);
  const handle = await fs.open(openPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!handle) return { root: identity, filename, bytes: null, rows: [] as StoredScore[] };
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_STORE_BYTES || info.mode & 0o022
      || (process.getuid && info.uid !== process.getuid())) throw new Error(READ_ERROR);
    const buffer = Buffer.alloc(MAX_STORE_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== info.size || bytesRead > MAX_STORE_BYTES) throw new Error(READ_ERROR);
    const bytes = buffer.toString('utf8', 0, bytesRead);
    const parsed: unknown = JSON.parse(bytes);
    if (!record(parsed) || parsed.version !== 1 || !Array.isArray(parsed.rows) || parsed.rows.length > MAX_SCORES) throw new Error(READ_ERROR);
    const rows = parsed.rows.map(parseScore);
    if (new Set(rows.map(scoreKey)).size !== rows.length) throw new Error(READ_ERROR);
    return { root: identity, filename, bytes, rows };
  } finally { await handle.close(); }
}

const scoreKey = (row: StoredScore) => `${row.score.modelId}:${row.score.fixtureId}`;

async function remember(destination: string, row: StoredScore, signal: AbortSignal) {
  signal.throwIfAborted();
  const { root, filename, bytes, rows } = await readStore(destination);
  const latest = [row, ...rows.filter(previous => scoreKey(previous) !== scoreKey(row))].slice(0, MAX_SCORES);
  const now = await rootIdentity(root.path);
  if (now.dev !== root.dev || now.ino !== root.ino) throw new Error(READ_ERROR);
  await durableWriteChecked(root.path, filename, JSON.stringify({ version: 1, rows: latest }), bytes,
    () => signal.throwIfAborted());
}

function publicRunScore(fixture: Fixture, model: ModelTesterModel, run: FixtureResult): ModelTesterScore {
  const { final, solved, hidden, steps, budgetExceeded } = run.result;
  const observed = run.progress && currentBuildTestReceipt(run.progress.steps, run.progress.runs ?? []);
  // A complete, successful report whose only shortfall is zero passing cases, unlike a cut-off or unsafe report.
  const settledRun = observed && run.progress ? currentBuildTestRun(run.progress.steps, run.progress.runs ?? []) : null;
  const noPassingCase = observed?.status === 'did-not-complete' && observed.counts.passed === 0
    && settledRun?.result?.tests?.status === 'passed' && settledRun.result.tests.reason === 'complete'
    && settledRun.result.status === 'passed' && settledRun.result.exitCode === 0;
  const tests = observed ? {
    passed: observed.counts.passed, failed: observed.counts.failed, total: observed.counts.tests, status: observed.status,
  } : null;
  const checks = { passed: hidden.passed, failed: hidden.failed, total: hidden.total, complete: hidden.complete };
  const passed = solved && (fixture.id !== 'todo' || tests?.status === 'passed');
  let error: string | null = null;
  if (budgetExceeded) error = 'The task reached its time or step limit.';
  else if (!final && run.result.stopReason === 'tests_stalled' && tests?.status === 'failed') error = 'The project tests failed.';
  else if (!final && run.result.stopReason === 'tests_stalled' && tests?.status === 'did-not-complete') {
    error = noPassingCase ? 'No passing project test case was confirmed.' : 'The project tests did not run to completion.';
  }
  else if (!final) error = 'The model did not finish the task.';
  else if (!checks.complete) error = 'The independent checks did not complete.';
  else if (!solved) error = 'Some independent checks failed.';
  else if (fixture.id === 'todo' && tests?.status !== 'passed') {
    if (tests?.status === 'failed') error = 'The project tests failed.';
    else if (noPassingCase) error = 'No passing project test case was confirmed.';
    else error = 'The project tests did not run to completion.';
  }
  return {
    modelId: model.modelId, modelName: NAME_WITH_NO_PATH.test(model.modelName) ? model.modelName : 'Local model',
    fixtureId: fixture.id, fixtureName: fixture.title, role: 'coding', finished: final, passed, steps,
    timeMs: run.timeMs, checks, tests, error, measuredAt: new Date().toISOString(),
  };
}

async function runWithBuild(fixture: Fixture, model: ModelTesterModel, signal: AbortSignal): Promise<FixtureResult> {
  const started = performance.now();
  let progress: BuildProgress | undefined;
  let providerUnconfirmed = false;
  const selection = model.provider.status();
  if (!selection.loaded || !selection.model || !model.provider.generateCaller) throw new Error(RUN_ERROR);
  const agent = createEngineAgent({
    provider: model.provider,
    engineId: model.provider.id,
    modelId: selection.model,
    productPromptCache: true,
    registeredTestsOnly: fixture.id === 'todo',
    onProgress: receipt => { progress = structuredClone(receipt); },
    onProviderUnconfirmed: () => { providerUnconfirmed = true; },
  });
  function checkSettlement(stopReason?: string) {
    // A timeout or Stop can replace the final reason without proving the worker settled.
    if (providerUnconfirmed || progress?.stopReason === 'provider_unconfirmed'
      || progress?.runs?.some(run => run.state !== 'settled' && run.state !== 'released')) {
      const pending = progress?.runs?.filter(run => !buildRunResolved(run)) ?? [];
      throw new UnsettledModelTest(pending, stopReason === 'error:BUILD_RUN_UNSETTLED' && !pending.length);
    }
  }
  const result = await runFixture(fixture, SEEDS[0], agent, {
    tier: 'model-tester', signal, fixtureDigest: hashFixtureSet(MODEL_TEST_FIXTURES), waitForSettlement: true,
  }).catch(error => {
    checkSettlement();
    throw error;
  });
  checkSettlement(result.stopReason);
  return { result, progress, timeMs: Math.round(performance.now() - started) };
}

function completedCohort(rows: readonly StoredScore[], model: { id: string; fingerprint: string }, suite: string) {
  const selected = rows.filter(row => row.suite === suite && row.score.modelId === model.id
    && row.modelFingerprint === model.fingerprint);
  const batchId = selected[0]?.batchId;
  if (selected.length !== MODEL_TEST_FIXTURES.length || !selected.every(row => row.batchId === batchId
    && row.score.checks.complete && row.score.checks.total > 0)) return null;
  const times = selected.filter(row => row.score.finished).map(row => row.score.timeMs).sort((a, b) => a - b);
  if (!times.length) return null;
  const middle = Math.floor(times.length / 2);
  const timeMs = (times[middle]! + times[Math.floor((times.length - 1) / 2)]!) / 2;
  return {
    count: selected.length,
    wins: new Set(selected.filter(row => row.score.passed).map(row => row.score.fixtureId)),
    timeMs,
  };
}

export function pickCodingModel(rows: readonly StoredScore[], assignedId: string, models: readonly { id: string; fingerprint: string }[], suite = SUITE) {
  const assigned = models.find(model => model.id === assignedId);
  if (!assigned) return null;
  const baseline = completedCohort(rows, assigned, suite);
  if (!baseline || baseline.timeMs <= 0) return null;
  const better = models.flatMap(model => {
    if (model.id === assignedId) return [];
    const cohort = completedCohort(rows, model, suite);
    if (!cohort || cohort.timeMs <= 0 || cohort.wins.size <= baseline.wins.size
      || [...baseline.wins].some(fixture => !cohort.wins.has(fixture))
      || cohort.timeMs > baseline.timeMs * MAX_SLOWDOWN) return [];
    return [{ id: model.id, passes: cohort.wins.size }];
  }).sort((a, b) => b.passes - a.passes);
  const [winner, second] = better;
  if (!winner || second?.passes === winner.passes) return null;
  return {
    id: winner.id,
    reason: `Passed ${winner.passes} of ${baseline.count} Coding tasks versus ${baseline.wins.size} for the assigned model, within the test time margin.`,
  };
}

export function createModelTester(options: ModelTesterOptions) {
  let active: ActiveRun | null = null;
  let error: string | null = null;
  let uncertain = false;
  let retainedReservation: (() => void) | undefined;
  let unsettledRuns: readonly BuildRun[] = [];
  let missingRunIdentity = false;
  const suiteKey = () => options.runtimeProfile ? SUITE + ':' + options.runtimeProfile() : SUITE;
  const execute = options.execute ?? runWithBuild;

  async function runBatch(batch: ActiveRun, ids: readonly string[], releaseReservation: () => void) {
    const signal = batch.controller.signal;
    try {
      signal.throwIfAborted();
      const destination = await options.storePath();
      const suite = suiteKey();
      await readStore(destination);
      if (!options.execute && !COMPLETE_ISOLATION.has((await networkIsolation()).kind)) {
        error = 'Model Tester could not isolate the disposable project on this computer.';
        return;
      }
      for (const id of ids) {
        signal.throwIfAborted();
        batch.view.modelId = id;
        const model = await options.openModel(id, signal);
        try {
          verifyModel(model, id);
          for (const fixture of MODEL_TEST_FIXTURES) {
            signal.throwIfAborted();
            batch.view.fixtureId = fixture.id;
            const result = await execute(fixture, model, signal);
            if (result.result.stopReason === 'provider_unconfirmed' || result.result.stopReason === 'error:BUILD_RUN_UNSETTLED') {
              const pending = result.progress?.runs?.filter(run => !buildRunResolved(run)) ?? [];
              throw new UnsettledModelTest(pending, result.result.stopReason === 'error:BUILD_RUN_UNSETTLED' && !pending.length);
            }
            await remember(destination, {
              batchId: batch.view.id, suite, modelFingerprint: model.modelFingerprint,
              score: publicRunScore(fixture, model, result),
            }, signal);
            batch.view.completed++;
          }
        } finally {
          batch.view.fixtureId = null;
          try { await model.release(); }
          catch {
            uncertain = true;
            error = SETTLE_ERROR;
          }
        }
        if (uncertain) break;
      }
    } catch (failure) {
      if (failure instanceof UnsettledModelTest) {
        unsettledRuns = failure.runs;
        missingRunIdentity = failure.missingRunIdentity;
        uncertain = true;
        error = SETTLE_ERROR;
      } else if (!signal.aborted) error ??= failure instanceof CodingDeveloperToolsError ? failure.message : RUN_ERROR;
    } finally {
      if (uncertain) retainedReservation = releaseReservation;
      else releaseReservation();
      active = null;
    }
  }

  function stopBatch(batch: ActiveRun) {
    batch.view.state = 'stopping';
    batch.controller.abort(new Error('Model Tester stopped.'));
  }

  return {
    async view(): Promise<ModelTesterView> {
      let scores: ModelTesterScore[] = [];
      let readError: string | null = null;
      try { scores = (await readStore(await options.storePath())).rows.map(row => row.score); }
      catch { readError = READ_ERROR; }
      return { run: active ? { ...active.view } : null, scores, error: error ?? readError };
    },
    start(modelIds: unknown): { id: string } {
      if (!Array.isArray(modelIds) || !modelIds.length || modelIds.length > MAX_MODELS
        || !modelIds.every(id => pattern(id, MODEL_ID)) || new Set(modelIds).size !== modelIds.length) {
        throw new ModelTesterInputError('Choose one or more approved models to test.');
      }
      if (active || uncertain) throw new ModelTesterInputError(active ? 'Model Tester is already running.' : SETTLE_ERROR);
      const release = options.reserve?.() ?? (() => {});
      error = null;
      const id = randomUUID();
      const ids = [...modelIds] as string[];
      const batch: ActiveRun = {
        view: { id, state: 'running', modelId: null, fixtureId: null, completed: 0, total: ids.length * MODEL_TEST_FIXTURES.length },
        controller: new AbortController(), done: Promise.resolve(),
      };
      active = batch;
      batch.done = runBatch(batch, ids, release);
      return { id };
    },
    stop(id: unknown): boolean {
      if (!active || id !== active.view.id) return false;
      stopBatch(active);
      return true;
    },
    async drain(): Promise<void> { await active?.done; },
    async cancelAndDrain(): Promise<void> {
      const batch = active;
      if (!batch) return;
      stopBatch(batch);
      await batch.done;
    },
    needsRecovery: () => uncertain,
    /** Only Supervisor Recovery may call this, after all inference processes have stopped. */
    async recoverAfterRuntimeStop() {
      if (active) throw new Error(SETTLE_ERROR);
      if (!uncertain) return;
      if (missingRunIdentity) throw new Error(SETTLE_ERROR);
      for (const run of unsettledRuns) {
        if (!buildRunResolved(await stopOwnedBuildRun(run))) throw new Error(SETTLE_ERROR);
      }
      unsettledRuns = [];
      uncertain = false;
      retainedReservation?.();
      retainedReservation = undefined;
      error = null;
    },
    async pick(assignedId: string, models: readonly { id: string; fingerprint: string }[]) {
      try { return pickCodingModel((await readStore(await options.storePath())).rows, assignedId, models, suiteKey()); }
      catch { return null; }
    },
  };
}
