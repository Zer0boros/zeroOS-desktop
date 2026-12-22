/**
 * B15 (L12) step checkpoints and rewind.
 *
 * Contract (ARE stamps; BE consumes):
 * - On confirmed CREATE/WRITE/EDIT BuildSteps: optional `checkpointCommit?: string` (40-hex)
 *   from write-tree + commit-tree. Worktree HEAD stays at task.baseCommit (never advances;
 *   never RUN snapshotWorktree).
 * - At tip 417f01c7 `parseBuildProgress` rejects unknown step keys (callerObject exact keys),
 *   so this module also accepts a BE-owned durable side channel on the CodingTask:
 *   `stepCheckpoints?: { afterStep: number; commit: string }[]`. Prefer the step field when
 *   present; fall back to the side channel. ARE restack adds parse allowlist for the step field.
 *
 * Owns: pure resolve/list helpers, observation offer, candidate-between-commits (git objects only).
 * Does NOT own: codingBuild.ts loop stamps, Mac/Screens rewind control, RUN snapshots.
 */
import { createHash } from 'node:crypto';
import { runCodingGit as codingGit } from './codingGit.js';
import { persistedCodingCandidate, type CodingCandidate } from './codingCandidate.js';

const EFFECT_ACTIONS = new Set(['WRITE', 'CREATE', 'EDIT']);

export function isCheckpointCommit(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
}

/** Loose step shape — avoids importing BuildStep from codingBuild.ts. */
export type CheckpointStep = {
  n: number;
  action: string;
  path?: string;
  outcome: string;
  checkpointCommit?: string;
};

export type StepCheckpointRecord = { afterStep: number; commit: string };

export type CheckpointBuild = { steps: ReadonlyArray<CheckpointStep> };

export function parseStepCheckpoints(value: unknown): StepCheckpointRecord[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200) throw new Error('stepCheckpoints is invalid.');
  const seen = new Set<number>();
  const out: StepCheckpointRecord[] = [];
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('stepCheckpoints entry is invalid.');
    const r = row as Record<string, unknown>;
    const keys = Object.keys(r);
    if (keys.length !== 2 || !Object.hasOwn(r, 'afterStep') || !Object.hasOwn(r, 'commit')) {
      throw new Error('stepCheckpoints entry keys are invalid.');
    }
    if (!Number.isSafeInteger(r.afterStep) || (r.afterStep as number) < 1 || (r.afterStep as number) > 200) {
      throw new Error('stepCheckpoints afterStep is invalid.');
    }
    if (!isCheckpointCommit(r.commit)) throw new Error('stepCheckpoints commit must be a 40-hex SHA.');
    if (seen.has(r.afterStep as number)) throw new Error('stepCheckpoints afterStep is duplicated.');
    seen.add(r.afterStep as number);
    out.push({ afterStep: r.afterStep as number, commit: r.commit });
  }
  return out.sort((a, b) => a.afterStep - b.afterStep);
}

/** Effective checkpoint after step n: prefer step.checkpointCommit, else side channel. */
export function effectiveCheckpointCommit(
  build: CheckpointBuild,
  afterStep: number,
  side?: ReadonlyArray<StepCheckpointRecord>,
): string | undefined {
  const step = build.steps.find(s => s.n === afterStep);
  if (step && isCheckpointCommit(step.checkpointCommit)) return step.checkpointCommit;
  const sideHit = side?.find(s => s.afterStep === afterStep);
  if (sideHit && isCheckpointCommit(sideHit.commit)) return sideHit.commit;
  return undefined;
}

export function isRewindableStep(
  step: CheckpointStep,
  side?: ReadonlyArray<StepCheckpointRecord>,
): boolean {
  if (step.outcome !== 'confirmed' || !EFFECT_ACTIONS.has(step.action)) return false;
  return isCheckpointCommit(step.checkpointCommit) || !!side?.some(s => s.afterStep === step.n && isCheckpointCommit(s.commit));
}

export type RewindCheckpointView = {
  afterStep: number;
  action: string;
  path?: string;
  checkpointCommit: string;
};

/** Confirmed effect steps that carry a valid checkpoint (step field or side channel). */
export function listRewindCheckpoints(
  build: CheckpointBuild,
  side?: ReadonlyArray<StepCheckpointRecord>,
): RewindCheckpointView[] {
  const out: RewindCheckpointView[] = [];
  for (const step of build.steps) {
    if (!isRewindableStep(step, side)) continue;
    const commit = effectiveCheckpointCommit(build, step.n, side)!;
    out.push({
      afterStep: step.n,
      action: step.action,
      ...(step.path !== undefined ? { path: step.path } : {}),
      checkpointCommit: commit,
    });
  }
  return out;
}

/**
 * "Before step N" restore commit:
 * - N === 1 → baseCommit (caller supplies)
 * - N > 1 → checkpointCommit of step N-1
 * Refuses out of range or missing checkpoint for N-1 when N > 1.
 */
export function resolveRewindCommit(
  build: CheckpointBuild,
  beforeStep: number,
  baseCommit: string,
  side?: ReadonlyArray<StepCheckpointRecord>,
): string {
  if (!Number.isSafeInteger(beforeStep) || beforeStep < 1) {
    throw new Error('beforeStep must be a safe integer >= 1.');
  }
  if (beforeStep > build.steps.length + 1) {
    throw new Error('beforeStep is past the end of the build journal.');
  }
  if (beforeStep === 1) {
    if (!/^[a-f0-9]{40,64}$/.test(baseCommit)) {
      throw new Error('baseCommit is unavailable for rewind.');
    }
    return baseCommit;
  }
  const prior = beforeStep - 1;
  const commit = effectiveCheckpointCommit(build, prior, side);
  if (!commit) {
    throw new Error(`Rewind before step ${beforeStep} requires a checkpoint after step ${prior}.`);
  }
  return commit;
}

export type StepRewindOffer = {
  offered: true;
  steps: { n: number; action: string; path?: string; checkpointCommit: string }[];
};

export type RewindEligibleTask = {
  status: string;
  worktreePath?: string;
  baseCommit?: string;
  build?: CheckpointBuild;
  stepCheckpoints?: ReadonlyArray<StepCheckpointRecord>;
};

/** Settled retained draft that may fork a rewind successor (parent kept). */
export function isRewindEligible(task: RewindEligibleTask): boolean {
  return ['failed', 'review_ready', 'cancelled', 'needs_you'].includes(task.status)
    && typeof task.worktreePath === 'string'
    && task.worktreePath.length > 0
    && typeof task.baseCommit === 'string'
    && /^[a-f0-9]{40,64}$/.test(task.baseCommit)
    && !!task.build;
}

/**
 * Observation offer: beforeStep values that resolve. For n===1, checkpointCommit is baseCommit
 * and action/path describe step 1 when present. Has-successor suppresses the offer.
 */
export function stepRewindView(
  task: RewindEligibleTask,
  options: { hasSuccessor: boolean },
): StepRewindOffer | undefined {
  if (!isRewindEligible(task) || options.hasSuccessor || !task.build) return undefined;
  if (task.build.steps.length === 0) return undefined;
  const side = task.stepCheckpoints;
  const steps: StepRewindOffer['steps'] = [];
  const maxBefore = task.build.steps.length + 1;
  for (let n = 1; n <= maxBefore; n++) {
    try {
      const checkpointCommit = resolveRewindCommit(task.build, n, task.baseCommit!, side);
      const target = task.build.steps.find(s => s.n === n);
      steps.push({
        n,
        action: target?.action ?? (n === 1 ? 'BASE' : 'UNKNOWN'),
        ...(target?.path !== undefined ? { path: target.path } : {}),
        checkpointCommit,
      });
    } catch {
      // missing checkpoint for this n — skip
    }
  }
  if (!steps.length) return undefined;
  return { offered: true, steps };
}

type TreeFile = { mode: '100644' | '100755'; oid: string };

async function lsTree(root: string, commitish: string): Promise<Map<string, TreeFile>> {
  const { stdout } = await codingGit(root, ['ls-tree', '-r', '-z', '--full-tree', commitish]);
  const files = new Map<string, TreeFile>();
  for (const row of stdout.toString('utf8').split('\0').filter(Boolean)) {
    const match = row.match(/^(\d+) (blob|commit) ([a-f0-9]+)\t([\s\S]+)$/);
    if (!match || match[2] !== 'blob') throw new Error('Rewind tree contains an unsupported object.');
    if (match[1] !== '100644' && match[1] !== '100755') throw new Error('Rewind tree contains an unsupported file mode.');
    files.set(match[4], { mode: match[1] as '100644' | '100755', oid: match[3] });
  }
  return files;
}

function textBytes(bytes: Buffer): string {
  const value = bytes.toString('utf8');
  if (!Buffer.from(value).equals(bytes) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(value)) {
    throw new Error('Rewind candidate binary or unsupported text cannot receive a text secret scan.');
  }
  return value;
}

function renderReview(entries: CodingCandidate['entries']): string {
  let review = '';
  for (const entry of entries) {
    const { path: name, before, after } = entry;
    review += `diff --git a/${name} b/${name}\n`;
    if (!before) review += `new file mode ${after!.mode}\n`;
    else if (!after) review += `deleted file mode ${before.mode}\n`;
    else if (before.mode !== after.mode) review += `old mode ${before.mode}\nnew mode ${after.mode}\n`;
    const lineCount = (value: string) => (value ? value.split('\n').length - (value.endsWith('\n') ? 1 : 0) : 0);
    const lines = (value: string, prefix: string) => {
      if (!value) return '';
      const terminated = value.endsWith('\n');
      const rows = value.split('\n');
      if (terminated) rows.pop();
      return rows.map(row => `${prefix}${row}\n`).join('') + (terminated ? '' : '\\ No newline at end of file\n');
    };
    const oldCount = lineCount(before?.text ?? '');
    const newCount = lineCount(after?.text ?? '');
    review += `--- ${before ? `a/${name}` : '/dev/null'}\n+++ ${after ? `b/${name}` : '/dev/null'}\n`;
    review += `@@ -${oldCount ? 1 : 0},${oldCount} +${newCount ? 1 : 0},${newCount} @@\n`;
    review += lines(before?.text ?? '', '-') + lines(after?.text ?? '', '+');
  }
  return review;
}

/**
 * Build a CodingCandidate from two commit/tree-ish identities using git objects only
 * (ls-tree + cat-file). Does not touch the worktree, does not call RUN snapshotWorktree,
 * and does not move HEAD.
 */
export async function captureCandidateBetweenCommits(
  root: string,
  baseCommit: string,
  restoreCommit: string,
): Promise<CodingCandidate> {
  if (!/^[a-f0-9]{40,64}$/.test(baseCommit) || !/^[a-f0-9]{40,64}$/.test(restoreCommit)) {
    throw new Error('Rewind commits must be full hex identities.');
  }
  await codingGit(root, ['cat-file', '-e', `${baseCommit}^{commit}`]);
  await codingGit(root, ['cat-file', '-e', `${restoreCommit}^{commit}`]);
  const beforeFiles = await lsTree(root, baseCommit);
  const afterFiles = await lsTree(root, restoreCommit);
  const names = [...new Set([...beforeFiles.keys(), ...afterFiles.keys()])].sort();
  const entries: CodingCandidate['entries'][number][] = [];
  for (const name of names) {
    const before = beforeFiles.get(name);
    const after = afterFiles.get(name);
    if (before?.oid === after?.oid && before?.mode === after?.mode) continue;
    const beforeText = before
      ? textBytes((await codingGit(root, ['cat-file', 'blob', before.oid])).stdout)
      : null;
    const afterText = after
      ? textBytes((await codingGit(root, ['cat-file', 'blob', after.oid])).stdout)
      : null;
    entries.push(Object.freeze({
      path: name,
      before: before && beforeText !== null ? Object.freeze({ mode: before.mode, text: beforeText }) : null,
      after: after && afterText !== null ? Object.freeze({ mode: after.mode, text: afterText }) : null,
    }));
  }
  const frozen = Object.freeze(entries);
  const fingerprint = createHash('sha256').update(JSON.stringify({
    baseCommit,
    restoreCommit,
    files: frozen.map(e => [e.path, e.before?.mode, e.after?.mode, e.before?.text, e.after?.text]),
  })).digest('hex');
  const review = renderReview(frozen);
  // Empty candidate (restore === base) is a valid Continuations seed — same as captureCodingCandidate
  // on a clean worktree. persistedCodingCandidate requires non-empty entries for bound approvals only.
  if (!frozen.length) return Object.freeze({ fingerprint, entries: frozen, review });
  return persistedCodingCandidate({ fingerprint, entries: frozen, review });
}
