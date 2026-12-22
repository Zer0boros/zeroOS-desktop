import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  predictSteerOrQueue, createPendingDelivery, flipPendingDelivery, markDelivered,
  stepBoundaryActionFromPending, buildNeedsYouState, parseNeedsYouState, parsePendingDelivery,
  engineLineFor, pendingDeliveryView, needsYouView,
} from './codingNeedsYou.js';

test('prediction: no cue steers by default', () => {
  assert.equal(predictSteerOrQueue('make the button blue').prediction, 'steer');
  assert.match(predictSteerOrQueue('make the button blue').basis, /steer-default/);
});

test('prediction: correction words steer', () => {
  assert.equal(predictSteerOrQueue('fix the title instead').prediction, 'steer');
  assert.equal(predictSteerOrQueue('wrong path, use app/index.html').prediction, 'steer');
});

test('prediction: also/next/when-done queue', () => {
  assert.equal(predictSteerOrQueue('also add a dark mode').prediction, 'queue');
  assert.equal(predictSteerOrQueue('when you are done, open settings').prediction, 'queue');
  assert.equal(predictSteerOrQueue('next, start another project').prediction, 'queue');
});

test('prediction: task name steers', () => {
  const r = predictSteerOrQueue('update Calculator keypad', { taskPrompt: 'Build a Calculator app' });
  assert.equal(r.prediction, 'steer');
  assert.equal(r.basis, 'task-name');
});

test('pending: create, flip until delivery, refuse after', () => {
  const pending = createPendingDelivery('fix the label');
  assert.equal(pending.mode, 'steer');
  assert.equal(pending.predicted, 'steer');
  assert.equal(pending.deliveredAt, null);
  const flipped = flipPendingDelivery(pending);
  assert.equal(flipped.mode, 'queue');
  assert.equal(flipped.flipped, true);
  const back = flipPendingDelivery(flipped);
  assert.equal(back.mode, 'steer');
  const delivered = markDelivered(back);
  assert.ok(delivered.deliveredAt !== null);
  assert.ok(delivered.engineLine);
  assert.throws(() => flipPendingDelivery(delivered), /Delivered/);
});

test('step boundary delivers steer, skips queue', () => {
  const steer = createPendingDelivery('change the color');
  const d = stepBoundaryActionFromPending(steer);
  assert.equal(d.action, 'deliver');
  if (d.action === 'deliver') {
    assert.equal(d.userText, 'change the color');
    assert.match(d.engineLine, /Steers at next step/);
    assert.ok(d.delivery.deliveredAt !== null);
  }
  const queued = createPendingDelivery('also add export');
  assert.equal(queued.mode, 'queue');
  assert.equal(stepBoundaryActionFromPending(queued).action, 'continue');
  assert.equal(stepBoundaryActionFromPending(null).action, 'continue');
});

test('Needs-you three-strike and unclear shapes', () => {
  const three = buildNeedsYouState({ reasonCode: 'three_strike', previousStatus: 'generating' });
  assert.equal(three.options.length, 3);
  assert.ok(three.options.some(o => o.id === 'try_another'));
  parseNeedsYouState(three);
  const unclear = buildNeedsYouState({ reasonCode: 'unclear', previousStatus: 'generating' });
  assert.ok(unclear.options.some(o => o.id === 'you_decide'));
  assert.deepEqual(needsYouView(three)?.reasonCode, 'three_strike');
});

test('pendingDeliveryView chip copy', () => {
  const steer = pendingDeliveryView(createPendingDelivery('fix it'));
  assert.equal(steer?.chip, 'Steers at next step');
  assert.equal(steer?.changeable, true);
  const queue = pendingDeliveryView(createPendingDelivery('also do export'));
  assert.equal(queue?.chip, 'Runs after this task');
  const now = pendingDeliveryView(createPendingDelivery('stop and redo', {}, 'steer_now'));
  assert.equal(now?.chip, 'Steer now');
  assert.equal(now?.changeable, false);
});

test('parse round-trip', () => {
  const pending = createPendingDelivery('rename Header');
  assert.deepEqual(parsePendingDelivery(JSON.parse(JSON.stringify(pending))), pending);
  assert.match(engineLineFor('steer_now', 'x'), /Steer now/);
});

test('Needs-you invalid_streak uses the three-strike options and B11 copy', () => {
  const state = buildNeedsYouState({ reasonCode: 'invalid_streak', previousStatus: 'generating' });
  assert.equal(state.options.length, 3);
  assert.ok(state.options.some(o => o.id === 'try_another'));
  assert.match(state.reason, /invalid actions in a row/);
  parseNeedsYouState(state);
  assert.equal(needsYouView(state)?.reasonCode, 'invalid_streak');
});
