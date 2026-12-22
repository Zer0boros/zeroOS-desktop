/**
 * B1 part 2: Build-engine harness adapter.
 *
 * Runs a fixture through ZER0's production Build engine: `runBuildLoop` (codingBuild.ts) with the same
 * hooks codingAgent.ts passes for a product Build, built from the same exported checkers: B5 per-edit
 * syntax checks (`whitelistedSyntaxChecks`), final checks (`runWhitelistedChecks` + candidate
 * capture/inspect/confirm), B15 step checkpoints, the B7 instructions pin and the sealed RUN runner.
 * Store-bound hooks (B14 SEARCH / draft reads, B8 steer) are absent, so those refuse or no-op as the
 * engine defines. The model is injectable (`provider`); the default is the lazy `localMlxProvider`,
 * and this module never starts or loads a runtime itself (the CLI does that for `--agent engine`).
 *
 * Production modules are loaded only inside `run()` so stub harness imports stay light.
 */
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { readBenchPromptMetrics, type BenchPromptCache } from '../callerContracts.js';
import type { CodingEvidence } from '../codingAgent.js';
import type { BuildLoopReport, BuildProgress } from '../codingBuild.js';
import type { ModelProvider } from '../modelProvider.js';
import { exploreFixture, type ExplorerReceipt } from './explorer.js';
import { measureRepairVerifier } from './repairVerifier.js';
import { verifiedCodingGit } from '../codingDeveloperTools.js';
import { HARNESS_GIT_ARGS, HARNESS_GIT_ENV } from './workspace.js';
import { AgentProcessTracker } from './sandbox.js';
import type { AgentContext, AgentOutcome, AgentPins, EditOutcome, HarnessAgent, PromptCacheReceipt, StepMetric } from './types.js';

const execFileAsync = promisify(execFile);

/** Default main model string — keep in sync with server/mlxRuntime.ts MODEL default. */
export const ENGINE_MAIN_MODEL = 'mlx-community/Qwen3.5-9B-MLX-4bit';
/** Build-task id for B15 checkpoint refs and RUN custody inside the disposable fixture repository. */
const HARNESS_TASK_ID = 'task_harness-engine';
export const ENGINE_PROVIDER_ID = 'local-mlx';
export const ENGINE_RUNTIME = 'mlx-lm';

export type EngineAgentOptions = {
  /** Engine id selected on the provider interface (Coordinator: adapter takes an engine id). */
  readonly engineId?: string;
  /** Injected provider (tests). Default: lazy `localMlxProvider` — never auto-load weights. */
  readonly provider?: ModelProvider;
  /** Pinned main model id (status.model when the runtime is up). */
  readonly modelId?: string;
  /** Observation only, after the same persistence boundaries as production. */
  readonly onProgress?: (progress: BuildProgress) => void;
  /** Build could not confirm settlement of a provider operation. */
  readonly onProviderUnconfirmed?: () => void;
  readonly onChecks?: (phase: 'edit' | 'final', evidence: readonly CodingEvidence[]) => void;
  readonly repairVerifier?: boolean;
  readonly explorer?: boolean;
  readonly benchPromptCache?: BenchPromptCache;
  readonly productPromptCache?: true;
  readonly registeredTestsOnly?: boolean;
};

const BLOCKED = new Set(['.git', 'node_modules', '.zer0-hidden-tests']);
const SECRETISH = /(?:^|[._-])(?:secret|secrets|credential|credentials|token|tokens|private-key|id_rsa|id_ed25519)(?:[._-]|$)/i;

/** Harness allow-list: repository-tree style (LIST . ok); block .git / node_modules / hidden / secretish. */
export function harnessAllowed(rel: string): boolean {
  if (rel === '.') return true;
  if (!rel || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) return false;
  const parts = rel.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || p.startsWith('.') || BLOCKED.has(p) || SECRETISH.test(p))) return false;
  return true;
}

function quantizationOf(modelId: string): string | null {
  const m = modelId.match(/(\d+bit)\b/i);
  return m ? m[1].toLowerCase() : null;
}

/** Keep semantically equivalent JSON member order out of parity evidence. */
function traceDigest(data: unknown) {
  const canonical = JSON.stringify(data, (_key, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
    const fields = Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return Object.fromEntries(fields);
  });
  return createHash('sha256').update(canonical).digest('hex');
}

function mapStop(report: BuildLoopReport): { final: boolean; stopReason: string } {
  switch (report.stopReason) {
    case 'FINAL': return { final: true, stopReason: report.reason || 'final' };
    case 'budget-steps': return { final: false, stopReason: report.reason || 'step_budget' };
    case 'budget-wall': return { final: false, stopReason: report.reason || 'time_budget' };
    default: return { final: false, stopReason: report.reason || 'error' };
  }
}

function metricsOf(report: BuildLoopReport): {
  stepMetrics: StepMetric[];
  promptTps: number | null;
  generationTps: number | null;
  peakMemoryBytes: number | null;
} {
  const stepMetrics: StepMetric[] = report.metrics.map((m) => ({
    n: m.turn,
    promptTps: m.promptTps ?? undefined,
    generationTps: m.generationTps ?? undefined,
    peakMemoryBytes: m.peakMemoryGb == null ? undefined : Math.round(m.peakMemoryGb * 1024 ** 3),
  }));
  const last = report.metrics.at(-1);
  return {
    stepMetrics,
    promptTps: last?.promptTps ?? null,
    generationTps: last?.generationTps ?? null,
    peakMemoryBytes: last?.peakMemoryGb == null ? null : Math.round(last.peakMemoryGb * 1024 ** 3),
  };
}

function editOutcomes(progress: BuildProgress | undefined): EditOutcome[] {
  return (progress?.steps ?? []).filter((step) => step.action === 'EDIT').map(({ n, outcome, summary }) => {
    if (outcome !== 'refused') return { n, outcome };
    const [code, detail] = summary.split(': ', 2);
    let reason: EditOutcome['reason'] = 'other';
    if (code === 'BUILD_EDIT_REREAD_REQUIRED') reason = 'reread-required';
    if (code === 'BUILD_EDIT_MATCH_NOT_UNIQUE') {
      if (detail?.startsWith('search text not found')) reason = 'no-exact-match';
      if (detail?.startsWith('search matches ')) reason = 'ambiguous-match';
    }
    return { n, outcome, reason };
  });
}

function outcomeFromReport(report: BuildLoopReport, tracker: AgentProcessTracker): AgentOutcome {
  const mapped = mapStop(report);
  return {
    final: mapped.final,
    steps: report.steps,
    stopReason: mapped.stopReason,
    ...metricsOf(report),
    processGroup: tracker.processGroup,
    trackedPids: tracker.pids(),
  };
}

/**
 * Build the real engine HarnessAgent. `pins()` never invents hashes — unknown stays null.
 * `run()` always returns a processGroup and does not resolve while tracked descendants are alive.
 */
export function createEngineAgent(options: EngineAgentOptions = {}): HarnessAgent {
  const engineId = options.engineId ?? ENGINE_PROVIDER_ID;
  const modelId = options.modelId ?? ENGINE_MAIN_MODEL;
  const cacheProfile: PromptCacheReceipt['mode'] | undefined = options.productPromptCache ? 'product' : options.benchPromptCache?.mode;
  let cacheRunStarted = false;
  return {
    id: 'engine',
    pins(): AgentPins {
      return {
        modelHash: null,
        quantization: quantizationOf(modelId),
        promptHash: null,
        schemaHash: null,
        engineVersion: `${ENGINE_RUNTIME}@${engineId}`,
      };
    },
    async run(context: AgentContext): Promise<AgentOutcome> {
      context.signal.throwIfAborted();
      if (cacheProfile) {
        if (cacheRunStarted) throw new Error('A prompt-cache benchmark engine can only run one fixture.');
        cacheRunStarted = true;
      }
      const tracker = new AgentProcessTracker();
      let progress: BuildProgress | undefined;
      let report: BuildLoopReport | undefined;
      let promptHash: string | null = null;
      let schemaHash: string | null = null;
      let modelSnapshot: string | null = null;
      let reviewedDiff = '';
      let explorer: ExplorerReceipt | undefined;
      const observedActions: string[] = [];
      const prefill: PromptCacheReceipt['turns'][number][] = [];
      let admittedCacheTurns = 0;
      const observedInputs: string[] = [];
      const evidence = () => {
        const complete = report?.stopReason === 'FINAL' && observedActions.length > 0 && report.turns === observedActions.length;
        const actions = complete ? { actionTrace: { turns: observedActions.length,
          inputDigest: traceDigest(observedInputs),
          digest: traceDigest([observedActions,progress?.steps.map(({action,outcome})=>[action,outcome])]) } } : {};
        const promptCache: PromptCacheReceipt | undefined = cacheProfile
          ? { mode: cacheProfile, turns: prefill, admittedTurns: admittedCacheTurns } : undefined;
        return { editOutcomes: editOutcomes(progress), observedPins: { promptHash, schemaHash, modelSnapshot }, ...actions, ...(explorer ? { explorer } : {}),
          ...(promptCache ? { promptCache } : {}) };
      };
      const errText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
      try {
        const { BUILD_LIMITS, BuildTestsStalled, decodeBuildTurn, newBuildProgress, readBuildSource, runBuildLoop } = await import('../codingBuild.js');
        progress = newBuildProgress();
        const { runWhitelistedChecks, whitelistedSyntaxChecks } = await import('../codingAgent.js');
        const { commitBuildStepCheckpoint } = await import('../codingAgent.js');
        const { captureCodingCandidate, inspectCodingCandidate, confirmCodingCandidate } = await import('../codingCandidate.js');
        const { BuildRunRefusal, executeBuildRun, parseRunArgv, resolveBuildRunTools } = await import('../codingBuildRun.js');
        const { projectInstructionsPinText } = await import('../codingProjectInstructions.js');
        const provider = options.provider ?? (await import('../modelProvider.js')).localMlxProvider;
        if (provider.id !== engineId) {
          throw new Error(`Engine id mismatch: provider ${provider.id} !== ${engineId}`);
        }
        const worktree = await fs.realpath(context.workdir);
        const status = provider.status();
        if (status.loaded && status.model && status.model !== modelId) {
          throw new Error(`Pinned model mismatch: runtime has ${status.model}, adapter pins ${modelId}`);
        }
        // First successful Build request identifies the initial prompt and grammar. Later turns
        // depend on the model's actions. Require the loaded revision and each observed reply to agree.
        const sourceSnapshot = /^[a-f0-9]{40}$/.test(status.modelSnapshot ?? '') ? status.modelSnapshot! : null;
        const generateCaller = provider.generateCaller?.bind(provider);
        const observedProvider: ModelProvider = { ...provider, generateCaller: generateCaller && (async (messages, selection, signal, hooks) => {
          const first = promptHash === null;
          let inspected = false;
          let dispatched = false;
          const previousSnapshot = first ? sourceSnapshot : modelSnapshot;
          modelSnapshot = null;
          const reply = await generateCaller(messages, selection, signal, {
            ...hooks,
            ...(options.benchPromptCache ? { benchPromptCache: options.benchPromptCache } : {}),
            inspectWire: wire => { hooks.inspectWire(wire); inspected = true; },
            beforeDispatch: async () => {
              await hooks.beforeDispatch(); dispatched = inspected;
              if (dispatched && cacheProfile) admittedCacheTurns++;
            },
          });
          if (dispatched && !signal?.aborted && reply.provider === selection.provider && reply.model === selection.model
              && reply.runtime === selection.runtime && reply.mode === selection.mode && reply.callerResponseFormat === 'json-object') {
            if (first) {
              promptHash = createHash('sha256').update(JSON.stringify(messages)).digest('hex');
              schemaHash = hooks.responseSchema === undefined ? null : createHash('sha256').update(JSON.stringify(hooks.responseSchema)).digest('hex');
            }
            if (reply.modelSnapshot === previousSnapshot) modelSnapshot = previousSnapshot;
            if (cacheProfile && modelSnapshot !== null && reply.seed === context.seed && reply.temperature === selection.temperature) {
              const metrics = readBenchPromptMetrics(options.productPromptCache ? reply.codingPromptMetrics : reply.benchPromptMetrics);
              if (metrics && (cacheProfile !== 'fresh' || metrics.reusedTokens === 0 && metrics.retainedBytes === 0)) {
                prefill.push({ turn: admittedCacheTurns, ...metrics });
              }
            }
            if (hooks.seed === context.seed && reply.seed === context.seed && reply.temperature === selection.temperature
                && hooks.responseSchema && Buffer.byteLength(reply.text) <= BUILD_LIMITS.responseBytes) {
              try {
                const {note: _note,...action}=decodeBuildTurn(reply.text) as Record<string,unknown>;
                // The runtime validates the serialized schema, including its member order.
                const inputDigest=traceDigest([hooks.seed,selection,JSON.stringify(hooks.responseSchema)]);
                observedActions.push(traceDigest(action));
                observedInputs.push(inputDigest);
              }
              catch { /* One malformed turn leaves this run without complete parity evidence. */ }
            }
          }
          return reply;
        }) };
        // Harness materialization owns this disposable repository; never register it in the product store.
        const { stdout } = await execFileAsync(await verifiedCodingGit(context.signal), [...HARNESS_GIT_ARGS, 'rev-parse', 'HEAD'], { cwd: worktree, env: HARNESS_GIT_ENV, signal: context.signal }); // int-b69190 BA M-S1
        const baseCommit = stdout.trim();
        const project = { version: 2 as const, scope: { version: 1 as const, kind: 'repository-tree' as const },
          id: 'harness', name: 'harness', path: worktree, realPath: worktree, allowedRoots: [], registeredAt: 0, baseBranch: 'main' };
        const task = { worktreePath: worktree, evidence: [] as CodingEvidence[] };
        const checkpoint = async () => { context.signal.throwIfAborted(); };
        const capture = () => captureCodingCandidate(worktree, baseCommit, checkpoint);
        const emptyStart = (await fs.readdir(worktree)).every((n) => n === '.git');
        let explorerNote: string | undefined;
        if (options.explorer) {
          const { createBuildToolBroker } = await import('../agentBroker.js');
          const { readWorktree } = createBuildToolBroker({
            projectId: project.id, taskId: HARNESS_TASK_ID, approvalScope: baseCommit,
            hasCurrentGrant: () => !context.signal.aborted,
          });
          const observation = await exploreFixture({
            provider, model: modelId, modelSnapshot: sourceSnapshot, task: context.prompt, seed: context.seed, signal: context.signal,
            read: (action, path) => readWorktree(action, context.signal, () =>
              readBuildSource({ worktree, roots: [], scope: project.scope, allowed: harnessAllowed }, action, path, checkpoint)),
          });
          explorer = observation.receipt;
          if (explorer.outcome === 'unconfirmed') {
            await tracker.dispose();
            return { ...evidence(), final: false, steps: 0, stopReason: 'provider_unconfirmed',
              processGroup: tracker.processGroup, trackedPids: tracker.pids() };
          }
          explorerNote = observation.note;
        }
        try {
          report = await runBuildLoop({
            progress,
            worktree,
            roots: [],
            scope: project.scope,
            prompt: context.prompt,
            ...(options.productPromptCache ? { reusePromptCache: true } : {}),
            ...(explorerNote ? { explorerNote } : {}),
            freshScaffold: emptyStart,
            allowed: harnessAllowed,
            checkpoint,
            signal: context.signal,
            persist: async (p) => { progress = p; options.onProgress?.(structuredClone(p)); },
            provider: observedProvider,
            unconfirmed: () => options.onProviderUnconfirmed?.(),
            modelSeen: async () => {},
            // Same captured candidate, checker and confirmation as codingAgent's production Build.
            checkEdit: async (signal, check) => {
              await check();
              const candidate = await capture();
              if (!candidate.entries.length) return { failures: [] };
              const inspected = inspectCodingCandidate(candidate, harnessAllowed);
              const evidence = await whitelistedSyntaxChecks(project, inspected.candidate, worktree, check, signal);
              await check();
              await confirmCodingCandidate(worktree, baseCommit, inspected.candidate, checkpoint);
              options.onChecks?.('edit', structuredClone(evidence));
              return { failures: evidence.filter(e => !e.ok) };
            },
            checkFinal: async (signal, check) => {
              await check();
              const inspected = inspectCodingCandidate(await capture(), harnessAllowed);
              await runWhitelistedChecks(task, project, inspected.candidate, inspected.secretFree, check, signal);
              await check();
              await confirmCodingCandidate(worktree, baseCommit, inspected.candidate, checkpoint);
              options.onChecks?.('final', structuredClone(task.evidence));
              const failures = task.evidence.filter(e => !e.ok);
              if (options.repairVerifier) reviewedDiff = failures.length ? '' : inspected.candidate.review;
              return { failures, repairable: failures.every(e => e.label === 'Candidate whitespace' || e.label.startsWith('Node syntax · ')
                || e.label.startsWith('HTML script syntax · ') || e.label.startsWith('HTML module/inline handler wiring · ')) };
            },
            // B15: production's side checkpoint commit (HEAD stays at the fixture commit).
            commitStepCheckpoint: async ({ parent, signal }) => ({ commit: (await commitBuildStepCheckpoint({
              worktree, baseCommit, taskId: HARNESS_TASK_ID, ...(parent !== undefined ? { parent } : {}),
              allowed: harnessAllowed, checkpoint, signal })).commit }),
            // B7: the production pin reader; fixture trees carry no instructions, so it returns null (today's run).
            projectInstructions: () => projectInstructionsPinText({ project, treeRoot: worktree, allowed: harnessAllowed }),
            // RUN: production's sealed runner only. Without the trusted launcher tools it refuses exactly as a product
            // Build does (BUILD_RUN_UNAVAILABLE); there is never an unsandboxed fallback. The store-wide admission of
            // other tasks' runs (admitBuildRun) has no counterpart here: the harness runs one Build at a time.
            run: async (argv, signal, record) => {
              const tools = await resolveBuildRunTools();
              if (!tools) throw new BuildRunRefusal('BUILD_RUN_UNAVAILABLE');
              return executeBuildRun({ taskId: HARNESS_TASK_ID, worktree, roots: [], scope: project.scope,
                argv: parseRunArgv(argv, harnessAllowed), tools, signal, record, registeredTestsOnly: options.registeredTestsOnly });
            },
          }, {
            seed: context.seed,
            budget: { steps: context.budgets.maxSteps, wallMs: context.budgets.wallMs },
            onReport: (r) => { report = r; },
          });
        } catch (error) {
          if (report) {
            await tracker.dispose();
            const outcome = outcomeFromReport(report, tracker);
            const stopReason = report.reason === 'execution_failed' && error instanceof BuildTestsStalled
              ? 'tests_stalled' : outcome.stopReason;
            return { ...outcome, ...evidence(), final: false, stopReason };
          }
          await tracker.dispose();
          return {
            final: false,
            steps: progress?.steps.length ?? 0,
            stopReason: `error:${errText(error)}`,
            ...evidence(),
            processGroup: tracker.processGroup,
            trackedPids: tracker.pids(),
          };
        }
        await tracker.dispose();
        // Same release rule as codingAgent: an unsettled RUN never counts as a finished Build.
        if (progress?.runs?.some((r) => r.state !== 'settled')) {
          return { ...outcomeFromReport(report, tracker), ...evidence(), final: false, stopReason: 'error:BUILD_RUN_UNSETTLED' };
        }
        return { ...outcomeFromReport(report, tracker), ...evidence(), ...(options.repairVerifier ? {
          verifyRepair: () => measureRepairVerifier({ provider, model: modelId, task: context.prompt, diff: reviewedDiff,
            seed: context.seed, modelSnapshot }),
        } : {}) };
      } catch (error) {
        try { await tracker.dispose(); } catch { /* prefer original */ }
        return {
          final: false,
          steps: report?.steps ?? progress?.steps.length ?? 0,
          stopReason: report ? mapStop(report).stopReason : `error:${errText(error)}`,
          ...(report ? metricsOf(report) : {}),
          ...evidence(),
          processGroup: tracker.processGroup,
          trackedPids: tracker.pids(),
        };
      }
    },
  };
}

/** Default engine agent (lazy real provider). CLI `--agent engine` resolves here. */
export const engineAgent: HarnessAgent = createEngineAgent();
