import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { coding, fixture, fs, home, responses, controls } from './codingBuild.fixture.js';
import { stepBoundaryActionFromPending } from './codingNeedsYou.js';

after(async () => {
  controls.hold = undefined;
  try { await coding.prepareForShutdown(); } catch { /* drain best-effort */ }
  await fs.rm(home, { recursive: true, force: true });
});

async function waitFor(pred: () => Promise<boolean> | boolean, ms = 15000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await pred()) return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error('waitFor timeout');
}

test('B8: mid-task steer predict/flip/cancel while generating', async () => {
  const f = await fixture();
  let release!: () => void;
  const held = new Promise<void>(r => { release = r; });
  let holding = false;
  controls.hold = async (signal) => {
    holding = true;
    await Promise.race([
      held,
      new Promise<void>((_, rej) => signal.addEventListener('abort', () => rej(signal.reason ?? new Error('aborted')), { once: true })),
    ]);
  };
  responses.push({ action: 'CREATE', path: 'src/a.txt', text: 'a\n' }, { action: 'FINAL', summary: 'done' });
  const pending = coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build Calculator with keypad' });
  try {
    await waitFor(() => holding);
    const task = (await coding.listStatus()).tasks.find(t => t.projectId === f.project.id && ['generating', 'preparing', 'queued'].includes(t.status));
    assert.ok(task, 'expected an in-flight Build task');

    const steered = await coding.submitCodingBuildSteer(task.id, { text: 'fix the Calculator title' });
    assert.equal(steered.pendingDelivery!.mode, 'steer');
    assert.equal(steered.pendingDelivery!.predictionBasis, 'correction-words');

    const flipped = await coding.flipCodingBuildSteerPrediction(task.id, { deliveryId: steered.pendingDelivery!.id });
    assert.equal(flipped.pendingDelivery!.mode, 'queue');
    assert.equal(stepBoundaryActionFromPending(flipped.pendingDelivery).action, 'continue');

    const cancelled = await coding.cancelCodingBuildSteer(task.id, { deliveryId: flipped.pendingDelivery!.id });
    assert.equal(cancelled.pendingDelivery, undefined);

    const again = await coding.submitCodingBuildSteer(task.id, { text: 'also add export later' });
    assert.equal(again.pendingDelivery!.mode, 'queue');
    assert.equal(again.pendingDelivery!.predictionBasis, 'queue-cue');
  } finally {
    release();
    controls.hold = undefined;
    await pending.catch(() => undefined);
  }
});

test('B8: pause into needs_you with three-strike and unclear cards', async () => {
  const f = await fixture();
  let release!: () => void;
  const held = new Promise<void>(r => { release = r; });
  let holding = false;
  controls.hold = async () => {
    holding = true;
    await held;
  };
  // No model replies → task fails after hold releases.
  responses.length = 0;
  const work = coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Pause card shapes' });
  try {
    await waitFor(() => holding);
    const task = (await coding.listStatus()).tasks.find(t => t.prompt === 'Pause card shapes')!;
    release();
    controls.hold = undefined;
    await work.catch(() => undefined);
    const failed = (await coding.listStatus()).tasks.find(t => t.id === task.id)!;
    assert.ok(['failed', 'cancelled'].includes(failed.status), failed.status);

    const paused = await coding.pauseCodingBuildNeedsYou(task.id, { confirm: true, reasonCode: 'three_strike' });
    assert.equal(paused.status, 'needs_you');
    assert.equal(paused.needsYou!.reasonCode, 'three_strike');
    assert.ok(paused.needsYou!.options.some(o => o.id === 'try_another'));

    // Re-pause is idempotent.
    const again = await coding.pauseCodingBuildNeedsYou(task.id, { confirm: true, reasonCode: 'unclear' });
    assert.equal(again.status, 'needs_you');
    assert.equal(again.needsYou!.reasonCode, 'three_strike'); // first pause kept
  } finally {
    try { release(); } catch { /* already */ }
    controls.hold = undefined;
    await work.catch(() => undefined);
  }
});

test('B8: unclear reasonCode on a second failed task', async () => {
  const f = await fixture();
  let release!: () => void;
  const held = new Promise<void>(r => { release = r; });
  let holding = false;
  controls.hold = async () => { holding = true; await held; };
  responses.length = 0;
  const work = coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Unclear direction task' });
  try {
    await waitFor(() => holding);
    const task = (await coding.listStatus()).tasks.find(t => t.prompt === 'Unclear direction task')!;
    release();
    controls.hold = undefined;
    await work.catch(() => undefined);
    const paused = await coding.pauseCodingBuildNeedsYou(task.id, { confirm: true, reasonCode: 'unclear' });
    assert.equal(paused.status, 'needs_you');
    assert.ok(paused.needsYou!.options.some(o => o.id === 'you_decide'));
    if (!paused.interruption) {
      await assert.rejects(coding.resumeCodingBuildNeedsYou(task.id, { confirm: true }, false), /interruption proof|Runtime/);
    }
  } finally {
    try { release(); } catch { /* already */ }
    controls.hold = undefined;
    await work.catch(() => undefined);
  }
});
