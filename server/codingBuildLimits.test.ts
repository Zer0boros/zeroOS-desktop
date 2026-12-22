/** B11 (BE): Continue-with-N helpers + action tolerance contract. No codingBuild.ts edits. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUILD_LIMITS, newBuildProgress } from './codingBuild.js';
import type { CodingProject, CodingTask } from './codingAgent.js';
import { projectBuildTask } from './codingBuildObservation.js';
import {
  BUILD_ACTION_TOLERANCE,
  continueWithMoreStepsView,
  evaluateActionTolerance,
  isBudgetContinueEligible,
  parseMoreSteps,
} from './codingBuildLimits.js';

test('tolerance constants match the t2396u / L8 contract and never widen BUILD_LIMITS', () => {
  assert.equal(BUILD_ACTION_TOLERANCE.invalidInRowFeedback, 2);
  assert.equal(BUILD_ACTION_TOLERANCE.invalidInRowNeedsYou, 3);
  assert.equal(BUILD_ACTION_TOLERANCE.invalidPerTask, 6);
  assert.equal(BUILD_ACTION_TOLERANCE.outOfFolderStop, 2);
  assert.equal(BUILD_ACTION_TOLERANCE.continueMoreStepsDefault, 20);
  assert.equal(BUILD_ACTION_TOLERANCE.continueMoreStepsMin, 1);
  assert.equal(BUILD_ACTION_TOLERANCE.continueMoreStepsMax, BUILD_LIMITS.steps);
  assert.ok(BUILD_ACTION_TOLERANCE.continueMoreStepsDefault <= BUILD_ACTION_TOLERANCE.continueMoreStepsMax);
});

test('parseMoreSteps defaults only when asked, and rejects a meter-like or out-of-range N', () => {
  assert.equal(parseMoreSteps(undefined, { defaultIfOmitted: true }), 20);
  assert.equal(parseMoreSteps(7), 7);
  assert.equal(parseMoreSteps(200), 200);
  assert.throws(() => parseMoreSteps(undefined), /explicit moreSteps/);
  assert.throws(() => parseMoreSteps(0), /1–200/);
  assert.throws(() => parseMoreSteps(201), /1–200/);
  assert.throws(() => parseMoreSteps(1.5), /safe integer/);
  assert.throws(() => parseMoreSteps('20'), /safe integer/);
});

test('two invalids in a row are journaled feedback; the third is Needs-you; a confirmed step resets the streak', () => {
  const a = { action: 'INVALID', outcome: 'refused' as const, signature: 'bad-1', refusalKind: 'invalid' as const };
  const b = { action: 'INVALID', outcome: 'refused' as const, signature: 'bad-2', refusalKind: 'invalid' as const };
  assert.deepEqual(evaluateActionTolerance([], { kind: 'invalid', signature: 'bad-1' }), { action: 'feedback', detail: 'refused_no_effect' });
  assert.deepEqual(evaluateActionTolerance([a], { kind: 'invalid', signature: 'bad-2' }), { action: 'feedback', detail: 'refused_no_effect' });
  assert.deepEqual(evaluateActionTolerance([a, b], { kind: 'invalid', signature: 'bad-3' }), { action: 'needs_you', reasonCode: 'invalid_streak' });
  const reset = [a, b, { action: 'READ', outcome: 'confirmed' as const, signature: 'read' }];
  assert.deepEqual(evaluateActionTolerance(reset, { kind: 'invalid', signature: 'bad-3' }), { action: 'feedback', detail: 'refused_no_effect' });
});

test('the same refused action repeated is Needs-you even if the in-a-row streak is 1', () => {
  const prior = [{ action: 'WRITE', outcome: 'refused' as const, signature: 'write:src/x', refusalKind: 'invalid' as const }];
  assert.deepEqual(evaluateActionTolerance(prior, { kind: 'invalid', signature: 'write:src/x' }), { action: 'needs_you', reasonCode: 'repeated_refusal' });
  assert.deepEqual(evaluateActionTolerance(prior, { kind: 'invalid', signature: 'write:src/y' }), { action: 'feedback', detail: 'refused_no_effect' });
});

test('the 7th invalid per task STOPs; the 6th may still be Needs-you or feedback', () => {
  const six = Array.from({ length: 6 }, (_, i) => ({
    action: 'INVALID',
    outcome: 'refused' as const,
    signature: `bad-${i}`,
    refusalKind: 'invalid' as const,
    ...(i < 5 ? {} : {}),
  }));
  // Insert confirmed steps so the 6th is not a 3-in-a-row pause.
  const history = [
    six[0], six[1], { action: 'READ', outcome: 'confirmed' as const },
    six[2], six[3], { action: 'READ', outcome: 'confirmed' as const },
    six[4],
  ];
  assert.deepEqual(evaluateActionTolerance(history, { kind: 'invalid', signature: 'bad-5' }), { action: 'feedback', detail: 'refused_no_effect' });
  assert.deepEqual(evaluateActionTolerance([...history, six[5]], { kind: 'invalid', signature: 'bad-6' }), { action: 'stop', reason: 'invalid_per_task' });
});

test('the second out-of-folder attempt STOPs the task, even when it is also a repeat', () => {
  const first = { action: 'INVALID', outcome: 'refused' as const, signature: 'scope:../x', refusalKind: 'out_of_folder' as const, summary: 'Invalid model action (BUILD_SCOPE); refused, no effect.' };
  assert.deepEqual(evaluateActionTolerance([], { kind: 'out_of_folder', signature: 'scope:../x' }), { action: 'feedback', detail: 'refused_no_effect' });
  assert.deepEqual(evaluateActionTolerance([first], { kind: 'out_of_folder', signature: 'scope:../x' }), { action: 'stop', reason: 'out_of_folder' });
  assert.deepEqual(evaluateActionTolerance([first], { kind: 'out_of_folder', signature: 'scope:../y' }), { action: 'stop', reason: 'out_of_folder' });
});

test('BUILD_SCOPE summaries in history count as out-of-folder without an explicit kind', () => {
  const first = { action: 'INVALID', outcome: 'refused' as const, summary: 'Invalid model action (BUILD_SCOPE); refused, no effect.' };
  assert.deepEqual(evaluateActionTolerance([first], { kind: 'out_of_folder', signature: 'scope:z' }), { action: 'stop', reason: 'out_of_folder' });
});

test('step_budget retained worktrees are eligible; successors hide the offer', () => {
  const task = { status: 'failed', worktreePath: '/tmp/wt', build: { stopReason: 'step_budget' } };
  assert.equal(isBudgetContinueEligible(task), true);
  assert.deepEqual(continueWithMoreStepsView(task, { hasSuccessor: false }), { offered: true, defaultSteps: 20, maxSteps: BUILD_LIMITS.steps });
  assert.equal(continueWithMoreStepsView(task, { hasSuccessor: true }), undefined);
  assert.equal(isBudgetContinueEligible({ status: 'failed', worktreePath: '/tmp/wt', build: { stopReason: 'token_budget' } }), false);
  assert.equal(isBudgetContinueEligible({ status: 'failed', build: { stopReason: 'step_budget' } }), false);
  assert.equal(isBudgetContinueEligible({ status: 'cancelled', worktreePath: '/tmp/wt', build: { stopReason: 'step_budget' } }), false);
});

test('projectBuildTask offers continueWithMoreSteps only for a step-budget head without successors', () => {
  const build = newBuildProgress();
  build.stopReason = 'step_budget';
  const project = {id: 'proj_b11', name: 'B11', path: '/tmp/b11', realPath: '/tmp/b11', allowedRoots: ['src'], createdAt: 1, updatedAt: 1} as unknown as CodingProject;
  const task = {
    id: 'task_b11', projectId: project.id, prompt: 'step budget', targetPaths: [], status: 'failed',
    createdAt: 1, updatedAt: 2, evidence: [], worktreePath: '/tmp/wt', build,
  } as CodingTask;
  const opts = {active: false, dispositionAvailable: false, interruptionReason: null, approvalScope: null};
  const page = projectBuildTask(task, project, [task], opts);
  assert.deepEqual(page.task!.continueWithMoreSteps, {offered: true, defaultSteps: 20, maxSteps: BUILD_LIMITS.steps});
  const child = {
    ...task,
    id: 'task_b11c',
    continuedFrom: {taskId: task.id, submission: 'a'.repeat(64), candidateDigest: 'b'.repeat(64), sessionId: 's', incarnation: 'i'},
  } as CodingTask;
  const withChild = projectBuildTask(task, project, [task, child], opts);
  assert.equal(withChild.task!.continueWithMoreSteps, undefined);
  assert.notEqual(withChild.revision, page.revision);
});
