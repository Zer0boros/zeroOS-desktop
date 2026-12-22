/** B15 BE: pure checkpoint resolve / observation offer helpers. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isRewindableStep, listRewindCheckpoints, resolveRewindCommit, stepRewindView,
  parseStepCheckpoints, isRewindEligible, effectiveCheckpointCommit,
} from './codingBuildCheckpoints.js';

const base = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ck1 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ck2 = 'cccccccccccccccccccccccccccccccccccccccc';

test('isRewindableStep requires confirmed effect + 40-hex checkpoint', () => {
  assert.equal(isRewindableStep({ n: 1, action: 'CREATE', outcome: 'confirmed', checkpointCommit: ck1 }), true);
  assert.equal(isRewindableStep({ n: 1, action: 'READ', outcome: 'confirmed', checkpointCommit: ck1 }), false);
  assert.equal(isRewindableStep({ n: 1, action: 'CREATE', outcome: 'refused', checkpointCommit: ck1 }), false);
  assert.equal(isRewindableStep({ n: 1, action: 'CREATE', outcome: 'confirmed', checkpointCommit: 'short' }), false);
  assert.equal(isRewindableStep({ n: 1, action: 'WRITE', outcome: 'confirmed' }, [{ afterStep: 1, commit: ck1 }]), true);
});

test('resolveRewindCommit: N=1 → base; N>1 → prior checkpoint; missing refuses', () => {
  const build = {
    steps: [
      { n: 1, action: 'CREATE', path: 'src/a.txt', outcome: 'confirmed', checkpointCommit: ck1 },
      { n: 2, action: 'CREATE', path: 'src/b.txt', outcome: 'confirmed', checkpointCommit: ck2 },
      { n: 3, action: 'READ', path: 'src/a.txt', outcome: 'confirmed' },
    ],
  };
  assert.equal(resolveRewindCommit(build, 1, base), base);
  assert.equal(resolveRewindCommit(build, 2, base), ck1);
  assert.equal(resolveRewindCommit(build, 3, base), ck2);
  assert.throws(() => resolveRewindCommit(build, 4, base), /requires a checkpoint after step 3/);
  assert.throws(() => resolveRewindCommit(build, 0, base), />= 1/);
  assert.throws(() => resolveRewindCommit({ steps: [] }, 2, base), /past the end|requires a checkpoint/);
});

test('resolveRewindCommit uses side channel when step field absent', () => {
  const build = {
    steps: [
      { n: 1, action: 'CREATE', path: 'src/a.txt', outcome: 'confirmed' },
      { n: 2, action: 'EDIT', path: 'src/a.txt', outcome: 'confirmed' },
    ],
  };
  const side = [{ afterStep: 1, commit: ck1 }, { afterStep: 2, commit: ck2 }];
  assert.equal(resolveRewindCommit(build, 2, base, side), ck1);
  assert.equal(effectiveCheckpointCommit(build, 2, side), ck2);
  assert.deepEqual(listRewindCheckpoints(build, side).map(c => c.afterStep), [1, 2]);
});

test('stepRewindView offers resolvable beforeSteps; suppressed with successor', () => {
  const task = {
    status: 'failed',
    worktreePath: '/tmp/wt',
    baseCommit: base,
    build: {
      steps: [
        { n: 1, action: 'CREATE', path: 'src/a.txt', outcome: 'confirmed', checkpointCommit: ck1 },
        { n: 2, action: 'CREATE', path: 'src/b.txt', outcome: 'confirmed', checkpointCommit: ck2 },
      ],
    },
  };
  const offer = stepRewindView(task, { hasSuccessor: false });
  assert.ok(offer?.offered);
  assert.deepEqual(offer!.steps.map(s => s.n), [1, 2, 3]);
  assert.equal(offer!.steps[0].checkpointCommit, base);
  assert.equal(offer!.steps[1].checkpointCommit, ck1);
  assert.equal(offer!.steps[2].checkpointCommit, ck2);
  assert.equal(stepRewindView(task, { hasSuccessor: true }), undefined);
  assert.equal(isRewindEligible({ status: 'queued', worktreePath: '/t', baseCommit: base, build: { steps: [] } }), false);
});

test('parseStepCheckpoints validates shape', () => {
  assert.deepEqual(parseStepCheckpoints([{ afterStep: 2, commit: ck2 }, { afterStep: 1, commit: ck1 }]), [
    { afterStep: 1, commit: ck1 },
    { afterStep: 2, commit: ck2 },
  ]);
  assert.throws(() => parseStepCheckpoints([{ afterStep: 1, commit: 'nope' }]), /40-hex/);
  assert.throws(() => parseStepCheckpoints([{ afterStep: 1, commit: ck1 }, { afterStep: 1, commit: ck2 }]), /duplicated/);
});
