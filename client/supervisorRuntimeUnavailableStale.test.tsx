import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SupervisorStatusScreen } from '../src/components/zeroos/SupervisorStatusScreen';
import {
  createSupervisorDeadline, nextSupervisorView, supervisorScreen, RUNTIME_STATUS_UNAVAILABLE_DETAIL,
  SUPERVISOR_UNAVAILABLE_AFTER_MS, SUPERVISOR_VIEW_START, type SupervisorOutcome, type SupervisorView,
} from '../src/lib/zeroos/supervisorConnection';

// X review M-2 (behavioural, replaces the source-text check, X Low-4): the runtime card ("The local
// service is reachable. Retrying runtime status…") appears when the runtime read fails while the
// service answered. Every later outcome that decides the card must clear it, otherwise a later real
// outage keeps saying the service is reachable while it is down. Drives the same state logic
// AppShell applies and renders the same screen component.
const REACHABLE = 'The local service is reachable.';
const NOT_RUNNING = 'zeroOS control service is not running.';
const RUNTIME = 'zeroOS runtime status is unavailable.';

const drive = (outcomes: SupervisorOutcome[], from: SupervisorView = SUPERVISOR_VIEW_START) => outcomes.reduce(nextSupervisorView, from);
const render = (view: SupervisorView) => renderToStaticMarkup(<SupervisorStatusScreen view={view} />);
const RUNTIME_CARD: SupervisorOutcome[] = [{ kind: 'runtime-status-unavailable' }];
const SUCCESS: SupervisorOutcome[] = [{ kind: 'status-read' }, { kind: 'connected' }, { kind: 'content-checked' }];

/** The service stops answering: connection failures on a fake monotonic clock until the deadline shows the card. */
function outage(error = new Error('fetch failed')): SupervisorOutcome[] {
  let now = 1_000;
  const deadline = createSupervisorDeadline(() => now);
  const outcomes: SupervisorOutcome[] = [];
  for (let retries = 0; ; retries += 1, now += 1_000) {
    const failure = deadline.fail(error, retries);
    outcomes.push({ kind: 'connection-failed', failure });
    if (failure.kind === 'show') return outcomes;
    assert.ok(retries < 200);
  }
}

test('runtime read failed while the service answered: the runtime card says the service is reachable', () => {
  const view = drive(RUNTIME_CARD);
  assert.equal(supervisorScreen(view), 'runtime-unavailable');
  const html = render(view);
  assert.match(html, new RegExp(RUNTIME)); assert.match(html, new RegExp(REACHABLE));
  assert.match(html, new RegExp(RUNTIME_STATUS_UNAVAILABLE_DETAIL)); assert.match(html, /role="status"/);
});

test('a later real outage after the runtime card shows "not running", never "reachable"', () => {
  const outcomes = outage();
  assert.ok(outcomes.length > 1 && SUPERVISOR_UNAVAILABLE_AFTER_MS === 20_000);
  const view = drive([...RUNTIME_CARD, ...outcomes]);
  assert.equal(supervisorScreen(view), 'not-running');
  const html = render(view);
  assert.match(html, new RegExp(NOT_RUNNING)); assert.match(html, /fetch failed/);
  assert.doesNotMatch(html, new RegExp(REACHABLE)); assert.doesNotMatch(html, new RegExp(RUNTIME));
});

test('the runtime card clears on every way out of it', () => {
  for (const [name, outcomes] of [
    ['service recovered', SUCCESS],
    ['401/403', [{ kind: 'auth-refused' }]],
    ['content not allowed', [{ kind: 'content-not-allowed' }]],
  ] as Array<[string, SupervisorOutcome[]]>) {
    const view = drive([...RUNTIME_CARD, ...outcomes]);
    assert.equal(supervisorScreen(view), 'app', name);
    assert.equal(render(view), '', name);
    assert.equal(view.runtimeUnavailable, false, name);
    // ...and a real outage afterwards is reported as "not running".
    const later = render(drive(outage(), view));
    assert.match(later, new RegExp(NOT_RUNNING), name); assert.doesNotMatch(later, new RegExp(REACHABLE), name);
  }
});

test('access revalidation failing in the running app shows "not running", not "reachable"', () => {
  const view = drive([...RUNTIME_CARD, ...SUCCESS, { kind: 'access-revalidation-failed', message: 'The local service could not be reached during access revalidation.' }]);
  const html = render(view);
  assert.match(html, new RegExp(NOT_RUNNING)); assert.doesNotMatch(html, new RegExp(REACHABLE));
});

test('startup: splash until the first answer; an unchanged outcome keeps the same view object', () => {
  assert.equal(supervisorScreen(SUPERVISOR_VIEW_START), 'starting');
  assert.match(render(SUPERVISOR_VIEW_START), /Connecting to the local Supervisor…/);
  const app = drive(SUCCESS);
  assert.equal(supervisorScreen(app), 'app');
  assert.equal(nextSupervisorView(app, { kind: 'connected' }), app);
  assert.equal(nextSupervisorView(SUPERVISOR_VIEW_START, { kind: 'connection-failed', failure: { kind: 'retry', delayMs: 250 } }), SUPERVISOR_VIEW_START);
});
