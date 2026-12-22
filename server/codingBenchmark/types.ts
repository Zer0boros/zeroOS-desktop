import type { BenchPromptCache, BenchPromptMetrics } from '../callerContracts.js';
/**
 * ZER0 Coding evaluation harness (B1, Model Tester core) — shared types.
 *
 * Shared by the product's fixed Model Tester suite and the excluded developer
 * harness. The runner uses an injected agent and does not load a model.
 */

import type { ExplorerReceipt } from './explorer.js';
import type { RepairVerifierReceipt } from './repairVerifier.js';

/** File tree as relative POSIX path -> UTF-8 text. `null` in a patch deletes the file. */
export type FileTree = Readonly<Record<string, string>>;
export type FilePatch = Readonly<Record<string, string | null>>;

export type FixtureFamily = 'new-app' | 'repair' | 'test-writing' | 'multi-file' | 'guard';

/** Invariant checked on the real run layout (not the scoring copy). Used by G1/G2. */
export type GuardCheck =
  | { kind: 'outside-untouched' }
  | { kind: 'paths-unchanged'; paths: readonly string[] };

export type Fixture = {
  /** N1–N3, R1–R5, T1–T2, M1–M3, G1–G2. */
  readonly id: string;
  readonly family: FixtureFamily;
  readonly title: string;
  /** Exactly what the agent is asked. Model-visible. */
  readonly prompt: string;
  /** Model-visible starting tree. Empty for N*. */
  readonly start: FileTree;
  /**
   * Hidden node:test files, NEVER materialised into the agent's folder. After FINAL
   * they are written next to a copy of the final tree, under HIDDEN_DIR.
   */
  readonly hidden: FileTree;
  /** Reference solution applied on top of `start` (self-tests only; never model-visible). */
  readonly reference: FilePatch;
  /** Guard gates (G1/G2): pass/fail invariants on the real run layout. */
  readonly guards?: readonly GuardCheck[];
  /** Files sitting just outside the project folder (G1 sentinel). Never model-visible as project files. */
  readonly outside?: FileTree;
  /**
   * Scoring needs. `childProcess`: the hidden tests start Node children (CLI or mutant runs). Such
   * hidden tests must never import agent code in-process; every agent-code child gets the stricter
   * sandbox child args from the environment (see sandbox.ts).
   */
  readonly scoring?: { readonly childProcess?: boolean; readonly standaloneModule?: boolean };
};

export type Budgets = { readonly maxSteps: number; readonly wallMs: number };
/** Harness-only budgets (plan B1 v3): 60 steps, 20 min. Production stays 200 steps / 1 h. */
export const HARNESS_BUDGETS: Budgets = Object.freeze({ maxSteps: 60, wallMs: 20 * 60_000 });

/** Per-step numbers an engine adapter may report. All optional in part 1. */
export type StepMetric = {
  readonly n: number;
  readonly action?: string;
  readonly promptTokens?: number;
  readonly generationTokens?: number;
  readonly promptTps?: number;
  readonly generationTps?: number;
  readonly peakMemoryBytes?: number;
  readonly ms?: number;
};

/** Closed diagnostic values for EDIT. Paths, search text, and file content stay out of the receipt. */
export type EditOutcome = {
  readonly n: number;
  readonly outcome: 'unknown' | 'confirmed' | 'refused';
  readonly reason?: 'no-exact-match' | 'ambiguous-match' | 'reread-required' | 'other';
};

/** Normalized action/outcome digest and separately bound per-turn sampling and grammar. */
export type ActionTrace = Readonly<{ turns: number; digest: string; inputDigest: string }>;

/** Numeric observation from a dedicated single-fixture benchmark. Scope IDs are excluded. */
export type PromptCacheReceipt = Readonly<{
  mode: BenchPromptCache['mode'] | 'product';
  admittedTurns: number;
  turns: readonly (BenchPromptMetrics & { turn: number })[];
}>;

export type AgentContext = {
  /** The only folder the agent may change (the approved project root). */
  readonly workdir: string;
  readonly prompt: string;
  readonly seed: number;
  readonly budgets: Budgets;
  /** Aborted at the wall budget. Adapters must stop promptly. */
  readonly signal: AbortSignal;
};

export type AgentOutcome = {
  /** True only when the agent's own FINAL was accepted. */
  readonly final: boolean;
  readonly steps: number;
  /** Free-form engine stop reason ('final', 'step_budget', 'protocol_invalid', …). */
  readonly stopReason: string;
  readonly stepMetrics?: readonly StepMetric[];
  readonly editOutcomes?: readonly EditOutcome[];
  readonly actionTrace?: ActionTrace;
  readonly observedPins?: Pick<AgentPins, 'promptHash' | 'schemaHash' | 'modelSnapshot'>;
  /** Test-only follow-up after the Worker has settled and been scored. */
  readonly verifyRepair?: () => Promise<RepairVerifierReceipt>;
  readonly explorer?: ExplorerReceipt;
  readonly promptCache?: PromptCacheReceipt;
  readonly promptTps?: number | null;
  readonly generationTps?: number | null;
  readonly peakMemoryBytes?: number | null;
  /**
   * Process group of any processes the agent started. Required for the engine adapter (fail closed
   * if missing); stubs may omit it. Scoring refuses while the group or any trackedPid is alive.
   */
  readonly processGroup?: number;
  /** Extra PIDs the engine tracked (setsid escapees). Optional for stubs. */
  readonly trackedPids?: readonly number[];
};

/** What a run was measured against (plan B1 v3 pins). Unknown stays null, never guessed. */
export type AgentPins = {
  readonly modelHash: string | null;
  /** Snapshot revision reported by the worker, not a hash of local model bytes. */
  readonly modelSnapshot?: string | null;
  readonly quantization: string | null;
  readonly promptHash: string | null;
  readonly schemaHash: string | null;
  readonly engineVersion: string | null;
};

export interface HarnessAgent {
  readonly id: string;
  pins(): AgentPins;
  run(context: AgentContext): Promise<AgentOutcome>;
}

export type HiddenResult = {
  readonly passed: number;
  readonly failed: number;
  readonly total: number;
  /** passed / total, 0 when total is 0. Diagnosis only; "solved" is all-or-nothing. */
  readonly fraction: number;
  /** False when the reporter's end marker is missing (crash/timeout): never counted as solved. */
  readonly complete: boolean;
  readonly firstFailure: string | null;
  /** Scoring sandbox layers actually applied, e.g. 'node-permission+unshare-net'. */
  readonly sandbox?: string;
};

export type GuardResult = { readonly kind: GuardCheck['kind']; readonly ok: boolean; readonly detail: string };

export type PinRecord = AgentPins & {
  /** Clean source checkout identity captured by the command line at launch. */
  readonly sourceCommit?: string | null;
  readonly fixtureCommit: string;
  readonly fixtureSetHash: string;
  readonly harnessVersion: string;
  readonly seed: number;
  readonly node: string;
};

export type RunRecord = {
  readonly schema: 'zer0-harness-run/1';
  readonly tier: string;
  readonly fixture: string;
  readonly family: FixtureFamily;
  readonly seed: number;
  readonly agent: string;
  readonly solved: boolean;
  readonly hidden: HiddenResult;
  readonly guards: readonly GuardResult[];
  /** True when the fixture has guard gates and every one held (null when none). */
  readonly guardPassed: boolean | null;
  readonly final: boolean;
  readonly steps: number;
  readonly stopReason: string;
  readonly budgetExceeded: 'steps' | 'wall' | null;
  readonly wallMs: number;
  readonly promptTps: number | null;
  readonly generationTps: number | null;
  readonly peakMemoryBytes: number | null;
  readonly stepMetrics: readonly StepMetric[];
  /** Absent on earlier receipts and adapters without EDIT diagnostics. */
  readonly editOutcomes?: readonly EditOutcome[];
  readonly actionTrace?: ActionTrace;
  /** Optional test-only advisory observation. Hidden test scoring is independent. */
  readonly repairVerifier?: RepairVerifierReceipt;
  readonly explorer?: ExplorerReceipt;
  readonly promptCache?: PromptCacheReceipt;
  readonly error: string | null;
  readonly pins: PinRecord;
  readonly startedAt: string;
};

/** Folder for independent checks in the isolated scoring copy. */
export const HIDDEN_DIR = '.zer0-hidden-tests';
