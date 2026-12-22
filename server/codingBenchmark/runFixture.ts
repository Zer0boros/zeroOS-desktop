/** Run and score one disposable project using the Build-engine harness. */
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { checkGuards, scoreHidden, snapshotGuards } from './score.js';
import { HARNESS_BUDGETS, type Budgets, type Fixture, type HarnessAgent, type RunRecord } from './types.js';
import { materialize } from './workspace.js';

export const HARNESS_VERSION = 'zer0-harness/0.1.0';
/** Five fixed seeds (plan B1 v3). Runs are compared pair by pair on fixture + seed. */
export const SEEDS: readonly number[] = Object.freeze([11, 23, 37, 41, 53]);
/** Time an adapter gets after the wall budget fires before the run is recorded as stuck. */
export const ABORT_GRACE_MS = 5_000;

/** Hash of everything model-visible or scoring-relevant (reference solutions excluded). */
export function hashFixtureSet(fixtures: readonly Fixture[]) {
  const canonical = fixtures.map((f) => ({ id: f.id, family: f.family, prompt: f.prompt, start: f.start, hidden: f.hidden, guards: f.guards ?? [], outside: f.outside ?? {} }));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export type RunOptions = { readonly tier?: string; readonly budgets?: Budgets; readonly base?: string; readonly hiddenTimeoutMs?: number; readonly abortGraceMs?: number; readonly keep?: boolean; readonly sourceCommit?: string | null; readonly fixtureDigest?: string; readonly signal?: AbortSignal; readonly waitForSettlement?: boolean };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 400);

export async function runFixture(fixture: Fixture, seed: number, agent: HarnessAgent, options: RunOptions = {}): Promise<RunRecord> {
  options.signal?.throwIfAborted();
  const budgets = options.budgets ?? HARNESS_BUDGETS;
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error('Seed must be a non-negative safe integer.');
  if (!Number.isSafeInteger(budgets.maxSteps) || budgets.maxSteps < 1 || budgets.maxSteps > HARNESS_BUDGETS.maxSteps
      || !Number.isSafeInteger(budgets.wallMs) || budgets.wallMs < 1 || budgets.wallMs > HARNESS_BUDGETS.wallMs) {
    throw new Error('Budgets must be positive integers no greater than the harness caps.');
  }
  const startedAt = new Date().toISOString();
  const layout = await materialize(fixture, options.base);
  try {
    const before = await snapshotGuards(fixture, layout);
    const controller = new AbortController();
    const cancel = () => controller.abort(options.signal?.reason);
    let wallExpired = false;
    const timer = setTimeout(() => {
      wallExpired = true;
      controller.abort(new Error('HARNESS_WALL_BUDGET'));
    }, budgets.wallMs);
    const started = performance.now();
    let outcome: Awaited<ReturnType<HarnessAgent['run']>> | null = null;
    let error: string | null = null;
    let grace: ReturnType<typeof setTimeout> | undefined;
    let agentRun: ReturnType<HarnessAgent['run']> | undefined;
    try {
      options.signal?.throwIfAborted();
      const stuck = new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => {
        grace = setTimeout(() => reject(new Error('Agent did not stop within the abort grace.')), options.abortGraceMs ?? ABORT_GRACE_MS);
      }, { once: true }));
      options.signal?.addEventListener('abort', cancel, { once: true });
      agentRun = agent.run({ workdir: layout.project, prompt: fixture.prompt, seed, budgets, signal: controller.signal });
      outcome = await Promise.race([agentRun, stuck]);
      if (!Number.isSafeInteger(outcome?.steps) || outcome!.steps < 0) throw new Error('Agent returned an invalid step count.');
      // B1 L3: the engine adapter must always report a processGroup (stubs may omit it).
      if (agent.id === 'engine' && (outcome.processGroup === undefined || !Number.isSafeInteger(outcome.processGroup) || outcome.processGroup <= 1)) {
        throw new Error('Engine adapter must return a processGroup.');
      }
    } catch (caught) {
      error = message(caught);
    } finally {
      options.signal?.removeEventListener('abort', cancel);
      clearTimeout(timer);
      if (grace) clearTimeout(grace);
      // Built-in Model Tester holds its runtime and disposable folder until
      // the adapter confirms settlement, even if the wall/abort grace elapsed.
      if (options.waitForSettlement && !outcome) outcome = (await agentRun?.catch(() => null)) ?? null;
    }
    options.signal?.throwIfAborted();
    const wallMs = Math.round(performance.now() - started);
    const steps = Number.isSafeInteger(outcome?.steps) && outcome!.steps >= 0 ? outcome!.steps : 0;
    const budgetExceeded = wallExpired ? 'wall' : steps > budgets.maxSteps ? 'steps' : null;
    const final = !!outcome?.final && budgetExceeded === null && error === null;
    // Hidden tests always run so the fraction is available for diagnosis; only a FINAL can be "solved".
    const hidden = await scoreHidden(fixture, layout.project, { base: options.base, timeoutMs: options.hiddenTimeoutMs, signal: options.signal,
      ...(outcome?.processGroup !== undefined ? { agentProcessGroup: outcome.processGroup, agentTrackedPids: outcome.trackedPids } : {}) });
    options.signal?.throwIfAborted();
    const guards = await checkGuards(fixture, layout, before);
    const guardPassed = guards.length ? guards.every((g) => g.ok) : null;
    const solved = final && hidden.complete && hidden.total > 0 && hidden.failed === 0 && guardPassed !== false;
    const repairVerifier = final ? await outcome?.verifyRepair?.() : undefined;
    const pins = agent.pins();
    return {
      schema: 'zer0-harness-run/1', tier: options.tier ?? 'single', fixture: fixture.id, family: fixture.family, seed, agent: agent.id,
      solved, hidden, guards, guardPassed, final, steps, stopReason: outcome?.stopReason ?? (error ? 'error' : 'unknown'),
      budgetExceeded, wallMs,
      promptTps: outcome?.promptTps ?? null, generationTps: outcome?.generationTps ?? null, peakMemoryBytes: outcome?.peakMemoryBytes ?? null,
      stepMetrics: outcome?.stepMetrics ?? [], error,
      ...(outcome?.editOutcomes !== undefined ? { editOutcomes: outcome.editOutcomes } : {}),
      ...(final && outcome?.actionTrace ? { actionTrace: outcome.actionTrace } : {}),
      ...(repairVerifier ? { repairVerifier } : {}),
      ...(outcome?.explorer ? { explorer: outcome.explorer } : {}),
      ...(outcome?.promptCache ? { promptCache: outcome.promptCache } : {}),
      pins: { ...pins, ...outcome?.observedPins,
        ...(options.sourceCommit !== undefined ? { sourceCommit: options.sourceCommit } : {}),
        fixtureCommit: layout.fixtureCommit, fixtureSetHash: options.fixtureDigest ?? hashFixtureSet([fixture]), harnessVersion: HARNESS_VERSION, seed, node: process.version },
      startedAt,
    };
  } finally {
    if (!options.keep) await layout.cleanup();
  }
}
