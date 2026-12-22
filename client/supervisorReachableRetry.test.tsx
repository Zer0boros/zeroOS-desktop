import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SupervisorStatusScreen } from '../src/components/zeroos/SupervisorStatusScreen';
import {
  createSupervisorDeadline, nextSupervisorView, reportSupervisorOutcome, supervisorScreen, SUPERVISOR_RETRY_DELAY_MS,
  SUPERVISOR_UNAVAILABLE_AFTER_MS, SUPERVISOR_VIEW_START, type SupervisorFailure, type SupervisorOutcome, type SupervisorView,
} from '../src/lib/zeroos/supervisorConnection';

// X review Low-1: the runtime card ("The local service is reachable. Retrying runtime status…")
// stayed up for the whole ~20 s retry window after the service went down, because a retried
// connection failure left the view alone. While the service is not answering, the reachable line
// must not show; the existing "Connecting to the local Supervisor…" splash covers the retries and
// the deadline still ends on "control service is not running". No wording changes.
const REACHABLE = 'The local service is reachable.';
const CONNECTING = 'Connecting to the local Supervisor…';
const NOT_RUNNING = 'zeroOS control service is not running.';
const drive = (outcomes: SupervisorOutcome[], from: SupervisorView = SUPERVISOR_VIEW_START) => outcomes.reduce(nextSupervisorView, from);
const render = (view: SupervisorView) => renderToStaticMarkup(<SupervisorStatusScreen view={view} />);
const RUNTIME_CARD: SupervisorOutcome[] = [{ kind: 'runtime-status-unavailable' }];
const SUCCESS: SupervisorOutcome[] = [{ kind: 'status-read' }, { kind: 'connected' }, { kind: 'content-checked' }];
const retry: SupervisorOutcome = { kind: 'connection-failed', failure: { kind: 'retry', delayMs: SUPERVISOR_RETRY_DELAY_MS } };

test('service goes down while the runtime card shows: no "reachable" line at any point of the retry window', () => {
  let now = 0;
  const deadline = createSupervisorDeadline(() => now);
  deadline.reached(); // the runtime card branch marks the service as answered
  let view = drive(RUNTIME_CARD);
  assert.match(render(view), new RegExp(REACHABLE));
  let failure: SupervisorFailure;
  let retries = 0;
  for (now = 2_000; (failure = deadline.fail(new Error('fetch failed'), retries)).kind === 'retry'; now += SUPERVISOR_RETRY_DELAY_MS, retries += 1) {
    view = nextSupervisorView(view, { kind: 'connection-failed', failure });
    const html = render(view);
    assert.doesNotMatch(html, new RegExp(REACHABLE), `still claims reachable ${now - 2_000} ms into the outage`);
    assert.match(html, new RegExp(CONNECTING), 'the retries show the existing connecting splash');
    assert.equal(view.checked, true, 'the content gate (supervisorChecked) is not reopened by a retry');
  }
  assert.ok(now - 2_000 >= SUPERVISOR_UNAVAILABLE_AFTER_MS - SUPERVISOR_RETRY_DELAY_MS && retries > 50);
  view = nextSupervisorView(view, { kind: 'connection-failed', failure });
  assert.equal(supervisorScreen(view), 'not-running');
  const html = render(view);
  assert.match(html, new RegExp(NOT_RUNNING)); assert.doesNotMatch(html, new RegExp(REACHABLE));
});

test('the service answering again during the retries ends on the runtime card or the app, as before', () => {
  assert.match(render(drive([...RUNTIME_CARD, retry, retry, ...RUNTIME_CARD])), new RegExp(REACHABLE), 'answered, runtime still unreadable');
  const back = drive([...RUNTIME_CARD, retry, retry, ...SUCCESS]);
  assert.equal(supervisorScreen(back), 'app'); assert.equal(render(back), '');
  assert.equal(supervisorScreen(drive([...RUNTIME_CARD, retry, { kind: 'auth-refused' }])), 'app');
});

test('retries outside the runtime card leave the screen alone', () => {
  const app = drive(SUCCESS);
  assert.equal(nextSupervisorView(app, retry), app, 'a running app does not drop to the splash on a retried failure');
  assert.equal(nextSupervisorView(SUPERVISOR_VIEW_START, retry), SUPERVISOR_VIEW_START);
  const down = drive([{ kind: 'connection-failed', failure: { kind: 'show', message: 'fetch failed' } }]);
  assert.equal(nextSupervisorView(down, retry), down, 'the "not running" card stays');
});

test('AppShell reports every connection failure, retried ones included, before scheduling the retry (wiring)', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/components/zeroos/AppShell.tsx', import.meta.url), 'utf8');
  assert.match(source, /const next = supervisorDeadlineRef\.current\.fail\(error, connectionRetries\);\n\s*reportSupervisor\(\{ kind: 'connection-failed', failure: next \}\);\n\s*if \(next\.kind === "retry"\) \{/);
});

// Render the real AppShell with synthetic hook state (same slot injection as
// personalPreviewPresentation.test.ts); effects stay off, so no Supervisor or runtime I/O.
// Slots 4..7 are supervisorChecked, supervisorError, runtimeUnavailable, supervisorReconnecting
// (rb1: the personal-preview state that was slot 0 is gone; RB3 B2: the User Memory drawer slot is gone).
async function shell(states: Record<number, unknown>) {
  const { AppShell } = await import('../src/components/zeroos/AppShell');
  const { useZeroOS } = await import('../src/lib/zeroos/store');
  const old = useZeroOS.getState();
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous = internals.H; let index = 0;
  internals.H = {
    useSyncExternalStore: (_s: unknown, get: () => unknown) => get(), useDebugValue() {}, useEffect() {}, useLayoutEffect() {},
    useCallback: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn(), useRef: (current: unknown) => ({ current }),
    useState: (initial: unknown) => { const slot = index++; return [slot in states ? states[slot] : typeof initial === 'function' ? (initial as () => unknown)() : initial, () => {}]; },
  };
  let tree: React.ReactNode;
  try { useZeroOS.setState({ hydrated: true }); tree = AppShell(); } finally { internals.H = previous; useZeroOS.setState(old); }
  return renderToStaticMarkup(<>{tree}</>);
}

test('AppShell: reconnecting shows the connecting splash, never the reachable line (rendered)', async () => {
  for (const error of ['', 'Runtime status is unavailable; the zeroOS service answered the connection check.']) {
    const html = await shell({ 4: true, 5: error, 6: error !== '', 7: true });
    assert.match(html, new RegExp(CONNECTING), `reconnecting with error=${JSON.stringify(error)}`);
    assert.doesNotMatch(html, new RegExp(REACHABLE));
  }
  const card = await shell({ 4: true, 5: 'Runtime status is unavailable; the zeroOS service answered the connection check.', 6: true, 7: false });
  assert.match(card, new RegExp(REACHABLE), 'control: the runtime card itself is unchanged');
  assert.match(await shell({}), new RegExp(CONNECTING), 'control: before the first check');
});

test('AppShell reporter: each outcome builds on the latest view, so a retry after the runtime card reaches the splash', async () => {
  const latest = { current: SUPERVISOR_VIEW_START };
  const applied: SupervisorView[] = [];
  for (const outcome of [...RUNTIME_CARD, retry, retry]) reportSupervisorOutcome(latest, outcome, (view) => applied.push(view));
  assert.equal(applied.length, 2, 'runtime card, then one change to reconnecting; the second retry changes nothing');
  assert.equal(latest.current, applied[1]);
  assert.doesNotMatch(render(applied[1]), new RegExp(REACHABLE));
  assert.match(render(applied[1]), new RegExp(CONNECTING));
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/components/zeroos/AppShell.tsx', import.meta.url), 'utf8');
  assert.match(source, /const reportSupervisor = \(outcome: SupervisorOutcome\) => reportSupervisorOutcome\(supervisorViewRef, outcome, /, 'AppShell uses this reporter');
  assert.match(source, /\(next\) => \{\n\s*setSupervisorChecked\(next\.checked\); setSupervisorError\(next\.error\); setRuntimeUnavailable\(next\.runtimeUnavailable\); setSupervisorReconnecting\(next\.reconnecting\);\n\s*\}\);/, 'every field of the view reaches its useState slot');
});
