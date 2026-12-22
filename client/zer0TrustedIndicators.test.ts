import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createReviewFixture } from './fixtures/zer0VisualReview';
import { TrustedActivityTimeline } from '../src/zer0/stage/TrustedActivityTimeline';
import { NavigationWorkspace } from '../src/zer0/navigation/NavigationWorkspace';
import { ActivityController } from '../src/zer0/state/activityController';
import { NavigationController } from '../src/zer0/state/presentation';
import type { ActivityEvent, ExecutionDetail } from '../src/zer0/api/productTypes';
import type { ActivityState } from '../src/zer0/state/activityController';
import type { RetainedState } from '../src/zer0/state/retainedController';

const execution = 'ce_33333333-3333-4333-8333-333333333333';
const event = (order: number, stage: string, callId: string | null = 'read-1', kind = 'read'): ActivityEvent => ({ id: `${execution}:${order}`, order, at: null, kind, event: stage, callId });
const state = (items: ActivityEvent[], patch: Partial<ActivityState> = {}): ActivityState => ({ executionId: execution, items, cursor: `source:${items.length}`, loading: false, stale: false, error: null, hasMore: false, ...patch });
function timeline(value: ActivityState, detail?: ExecutionDetail, retained?: RetainedState, working = true) {
  return renderToStaticMarkup(React.createElement(TrustedActivityTimeline, { state: value, detail, retained, working }));
}
const marker = (html: string, value: string) => assert.match(html, new RegExp(`data-status="${value}"`));

// Losing the optional trusted classification, or defaulting settlement to success, breaks this boundary.
for (const [outcome, want] of [['ok', 'success'], ['denied', 'unsuccessful'], ['cancelled', 'cancelled'], ['stale', 'stale'], ['unknown', 'neutral']] as const) test(`READ ${outcome} preserves controller classification and displays ${want}`, () => {
  const controller = new ActivityController(new NavigationController());
  controller.append(execution, [{ ...event(1, 'COMPLETED'), readOutcome: { version: 1, outcome } }], 'source:1');
  assert.deepEqual(controller.getSnapshot().items[0].readOutcome, { version: 1, outcome });
  marker(timeline(controller.getSnapshot()), want);
});
test('historical, malformed and unsupported READ results never claim success', () => {
  for (const outcome of [undefined, null, { version: 2, outcome: 'ok' }, { version: 1, outcome: 'success' }, { version: 1, outcome: 'ok', text: 'model says yes' }]) {
    const controller = new ActivityController(new NavigationController());
    controller.append(execution, [{ ...event(1, 'COMPLETED'), readOutcome: outcome } as ActivityEvent], 'source:1');
    marker(timeline(controller.getSnapshot()), 'neutral');
  }
});
test('changed outcome or operation kind on a stable event refuses contradictory observation', () => {
  const controller = new ActivityController(new NavigationController());
  controller.append(execution, [{ ...event(1, 'COMPLETED'), readOutcome: { version: 1, outcome: 'ok' } }], 'source:1');
  assert.throws(() => controller.append(execution, [event(1, 'COMPLETED')], 'source:1'), (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === 'SOURCE_UNAVAILABLE');
  assert.throws(() => controller.append(execution, [{ ...event(1, 'COMPLETED'), kind: 'edit' }], 'source:1'), (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === 'SOURCE_UNAVAILABLE');
});
test('multiple READ calls and later successful task keep denied operation unsuccessful', () => {
  const html = timeline(state([{ ...event(1, 'COMPLETED', 'one'), readOutcome: { version: 1, outcome: 'denied' } }, { ...event(2, 'COMPLETED', 'two'), readOutcome: { version: 1, outcome: 'ok' } }, event(3, 'SESSION_COMPLETED', null, 'caller')]));
  marker(html, 'unsuccessful'); assert.equal((html.match(/data-status="success"/g) ?? []).length, 1);
});
test('complete fresh P4 prefix folds exact requested/attempted pair, settles and stops at barriers', async () => {
  const fixture = await createReviewFixture('running');
  try {
    const detail = fixture.navigation.getSnapshot().detail.value!;
    marker(timeline(state([event(1, 'REQUESTED')]), detail), 'pending');
    const paired = [event(1, 'REQUESTED'), event(2, 'ATTEMPTED')];
    marker(timeline(state(paired), detail), 'ongoing');
    assert.equal((timeline(state(paired), detail).match(/data-call-id="read-1"/g) ?? []).length, 1);
    for (const patch of [{ stale: true }, { loading: true }, { hasMore: true }, { error: 'unavailable' }, { cursor: null }]) assert.doesNotMatch(timeline(state(paired, patch), detail), /data-status="ongoing"/);
    for (const items of [[event(2, 'ATTEMPTED')], [event(1, 'REQUESTED'), event(2, 'ATTEMPTED', 'other')], [...paired, event(3, 'UNKNOWN')], [...paired, event(3, 'CANCEL_REQUESTED', null, 'caller')], [...paired, event(3, 'SESSION_COMPLETED', null, 'caller')], [...paired, event(3, 'REQUESTED', 'other', 'access')]]) assert.doesNotMatch(timeline(state(items), detail), /data-status="ongoing"/);
    const settled = timeline(state([...paired, { ...event(3, 'COMPLETED'), readOutcome: { version: 1, outcome: 'ok' } }]), detail);
    marker(settled, 'success'); assert.doesNotMatch(settled, /data-status="ongoing"/);
    for (const patch of [{ phase: 'terminal' }, { pendingAccess: {} }, { scopeBlocked: true }, { historyInert: true }, { pause: { reason: 'paused', summary: null, nextAction: 'review' } }]) assert.doesNotMatch(timeline(state(paired), { ...detail, ...patch }), /data-status="ongoing"/);
  } finally { fixture.dispose(); }
});
test('only latest identifiable call may spin; earlier unpaired attempts stay neutral', async () => {
  const fixture = await createReviewFixture('running');
  try {
    const html = timeline(state([event(1, 'REQUESTED', 'older'), event(2, 'ATTEMPTED', 'older'), event(3, 'REQUESTED', 'current'), event(4, 'ATTEMPTED', 'current')]), fixture.navigation.getSnapshot().detail.value!);
    assert.equal((html.match(/data-status="ongoing"/g) ?? []).length, 1);
    assert.match(html, /data-call-id="current" data-status="ongoing"/);
  } finally { fixture.dispose(); }
});
test('API stale suppresses READ success while canonical stale outcome remains distinct', () => {
  const ok = { ...event(1, 'COMPLETED'), readOutcome: { version: 1 as const, outcome: 'ok' as const } };
  for (const patch of [{ stale: true }, { hasMore: true }, { error: 'STALE_VIEW' }]) marker(timeline(state([ok], patch)), 'neutral');
  marker(timeline(state([{ ...ok, readOutcome: { version: 1, outcome: 'stale' } }])), 'stale');
});
test('WRITE and CHECK require exact fresh execution/turn/call retained outcomes; ACCESS never approval', async () => {
  const fixture = await createReviewFixture('completed');
  try {
    const detail = fixture.navigation.getSnapshot().detail.value!, records = fixture.records.getSnapshot();
    const write = { ...records.writes.items[0], result: 'APPLIED', callId: 'write' };
    const check = { ...records.checks.items[0], callId: 'check' };
    const retained = { ...records, writes: { ...records.writes, items: [write] }, checks: { ...records.checks, items: [check] } };
    const rows = state([event(1, 'COMPLETED', 'write', 'edit'), event(2, 'COMPLETED', 'check', 'check'), event(3, 'COMPLETED', 'access', 'access')]);
    const html = timeline(rows, detail, retained, false); assert.equal((html.match(/data-status="success"/g) ?? []).length, 2); assert.match(html, /ACCESS call settled · approval not established/);
    for (const result of ['APPLIED', 'NO_CHANGE']) marker(timeline(state([rows.items[0]]), detail, { ...retained, writes: { ...retained.writes, items: [{ ...write, result }] } }), 'success');
    for (const result of ['CONFLICT', 'NOT_APPLIED', 'PENDING', 'UNKNOWN']) assert.doesNotMatch(timeline(state([rows.items[0]]), detail, { ...retained, writes: { ...retained.writes, items: [{ ...write, result }] } }), /data-status="success"/);
    for (const [result, want] of [['FAIL', 'unsuccessful'], ['CANCELLED', 'cancelled'], ['NOT_STARTED', 'pending'], ['UNAVAILABLE', 'neutral'], ['UNKNOWN', 'neutral'], [null, 'pending']] as const) marker(timeline(state([event(1, 'COMPLETED', 'check', 'check')]), detail, { ...retained, checks: { ...retained.checks, items: [{ ...check, effectiveResult: result, progress: result === null ? 'pending' : result === 'UNKNOWN' ? 'unknown' : 'terminal' }] } }), want);
    for (const changed of [{ ...write, turnId: 'foreign' }, { ...write, callId: 'foreign' }, { ...write, helperSettled: false }, { ...write, notStarted: true }]) assert.doesNotMatch(timeline(state([rows.items[0]]), detail, { ...retained, writes: { ...retained.writes, items: [changed] } }), /data-status="success"/);
    for (const changed of [{ ...check, executionId: 'foreign' }, { ...check, turnId: 'foreign' }, { ...check, callId: 'foreign' }, { ...check, checkBlocked: true }, { ...check, progress: 'pending' as const }]) assert.doesNotMatch(timeline(state([event(1, 'COMPLETED', 'check', 'check')]), detail, { ...retained, checks: { ...retained.checks, items: [changed] } }), /data-status="success"/);
    for (const patch of [{ stale: true }, { loading: true }, { loaded: false }, { nextCursor: 'more' }]) assert.doesNotMatch(timeline(rows, detail, { ...retained, writes: { ...retained.writes, ...patch }, checks: { ...retained.checks, ...patch } }), /data-status="success"/);
    const ambiguous = { ...retained, writes: { ...retained.writes, items: [write, { ...write, id: 'another' }] }, checks: { ...retained.checks, items: [check, { ...check, jobId: 'another' }] } };
    assert.doesNotMatch(timeline(rows, detail, ambiguous), /data-status="success"/);
  } finally { fixture.dispose(); }
});
test('selected central orb uses exact fresh Project/thread/turn/execution with no historical contamination', async () => {
  const fixture = await createReviewFixture('running');
  try {
    const nav = fixture.navigation.getSnapshot();
    const render = () => renderToStaticMarkup(React.createElement(NavigationWorkspace, { controller: fixture.navigation, state: nav, activity: fixture.activity.getSnapshot(), retained: fixture.records.getSnapshot() }));
    const moving = () => assert.match(render(), /zer0-orb zer0-conversation-orb" data-moving="true"/);
    const staticOrb = () => assert.match(render(), /zer0-orb zer0-conversation-orb" data-moving="false"/);
    moving(); const detail = nav.detail.value!;
    for (const patch of [{ stale: true }, { loading: true }]) { const old = { ...nav.detail }; Object.assign(nav.detail, patch); staticOrb(); Object.assign(nav.detail, old); }
    for (const patch of [{ executionId: 'foreign' }, { turnId: 'foreign' }, { pendingAccess: {} }, { phase: 'terminal' }, { historyInert: true }, { recovery: { ...detail.recovery, requiresOwnerReview: true } }]) { nav.detail.value = { ...detail, ...patch }; staticOrb(); }
    nav.detail.value = detail;
    for (const page of [nav.workspaces, nav.threads, nav.histories[detail.threadId]]) { page.stale = true; staticOrb(); page.stale = false; }
    nav.selection.workspaceId = 'foreign'; staticOrb(); nav.selection.workspaceId = fixture.ids.workspace;
    nav.selection.threadId = 'foreign'; staticOrb(); nav.selection.threadId = fixture.ids.thread;
    nav.connection.status = 'offline'; staticOrb(); nav.connection.status = 'online'; moving();
    assert.match(render(), /zero-mark-face/); assert.match(render(), /zero-glyph/);
  } finally { fixture.dispose(); }
});

test('recorded DENIED closes the pending call and unclassified operations never spin', async () => {
  const fixture = await createReviewFixture('running');
  try {
    const detail = fixture.navigation.getSnapshot().detail.value!;
    const html = timeline(state([event(1, 'REQUESTED'), event(2, 'DENIED')]), detail);
    marker(html, 'unsuccessful'); assert.equal((html.match(/data-call-id="read-1"/g) ?? []).length, 1);
    assert.doesNotMatch(timeline(state([event(1, 'REQUESTED', 'call', 'unclassified'), event(2, 'ATTEMPTED', 'call', 'unclassified')]), detail), /data-status="ongoing"/);
  } finally { fixture.dispose(); }
});
test('direct malformed READ classification stays neutral and ordinary refresh does not announce repeatedly', () => {
  marker(timeline(state([{ ...event(1, 'COMPLETED'), readOutcome: { version: 1, outcome: 'ok', extra: 'not accepted' } } as ActivityEvent])), 'neutral');
  const refreshed = timeline(state([event(1, 'REQUESTED')], { loading: true }));
  assert.doesNotMatch(refreshed, /role="status"[^>]*>Reading recorded activity/);
  assert.match(timeline(state([], { loading: true })), /role="status"[^>]*>Reading recorded activity/);
});

test('selected activity source failure pauses the central clock without requiring an identifiable P4 call', async () => {
  const fixture = await createReviewFixture('running');
  try {
    const nav = fixture.navigation.getSnapshot(), observed = fixture.activity.getSnapshot();
    const render = (activity: ActivityState = observed) => renderToStaticMarkup(React.createElement(NavigationWorkspace, { controller: fixture.navigation, state: nav, activity }));
    assert.match(render({ ...observed, items: [], hasMore: true }), /zer0-conversation-orb" data-moving="true"/);
    for (const patch of [{ stale: true }, { error: 'SOURCE_UNAVAILABLE' }]) assert.match(render({ ...observed, ...patch }), /zer0-conversation-orb" data-moving="false"/);
    assert.match(render({ ...observed, executionId: 'earlier-execution', stale: true }), /zer0-conversation-orb" data-moving="true"/);
    nav.detail.loading = true;
    assert.doesNotMatch(render(), /role="status"[^>]*>Refreshing canonical request/);
  } finally { fixture.dispose(); }
});
