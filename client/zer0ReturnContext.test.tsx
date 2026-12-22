/**
 * B18 Screens return-context UI half.
 * Design ACCEPT: Ready since {a moment ago|N min ago|N hours ago|N days ago}.
 * Away: While you were away, this became Ready.
 * Error: Ready details aren't working. Contact your Admin.
 * No just now. No new Apply/Approve. Show only with observation ready timing.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {RETURN_CONTEXT_COPY} from '../src/zer0/review/returnContextCopy';
import {
  RETURN_AWAY_HIDDEN_MS,
  RETURN_AWAY_STALE_MS,
  buildReturnContextView,
  formatReadyRelative,
  hasPriorFocus,
  isReadySurfaceStatus,
  memoryStorage,
  noteTaskFocused,
  observationFromTask,
  resolveReadyAt,
  shouldShowAwayBanner,
} from '../src/zer0/review/returnContext';
import {EndingCard} from '../src/zer0/review/EndingCard';
import {InboxList} from '../src/zer0/navigation/InboxList';
import type {BuildState} from '../src/zer0/state/buildController';
import type {BuildTaskView} from '../shared/buildObservation';

const NOW = 1_700_000_000_000;

test('B18 Design copy — ready since relatives, away, Admin error; no just now / Mac', () => {
  assert.equal(RETURN_CONTEXT_COPY.readySince('a moment ago'), 'Ready since a moment ago.');
  assert.equal(RETURN_CONTEXT_COPY.readySince('3 min ago'), 'Ready since 3 min ago.');
  assert.equal(RETURN_CONTEXT_COPY.readySince('2 hours ago'), 'Ready since 2 hours ago.');
  assert.equal(RETURN_CONTEXT_COPY.readySince('4 days ago'), 'Ready since 4 days ago.');
  assert.equal(RETURN_CONTEXT_COPY.away, 'While you were away, this became Ready.');
  assert.equal(RETURN_CONTEXT_COPY.error, "Ready details aren't working. Contact your Admin.");
  assert.equal(RETURN_CONTEXT_COPY.relatives.moment, 'a moment ago');
  const blob = JSON.stringify(RETURN_CONTEXT_COPY);
  assert.doesNotMatch(blob, /just now/i);
  assert.doesNotMatch(blob, /Mac|macOS|iPhone|device|Owner|Studio|zeroos\.app|Return context/i);
});

test('B18 formatReadyRelative — moment / min / hours / days', () => {
  assert.equal(formatReadyRelative(NOW, NOW), 'a moment ago');
  assert.equal(formatReadyRelative(NOW - 59_999, NOW), 'a moment ago');
  assert.equal(formatReadyRelative(NOW - 60_000, NOW), '1 min ago');
  assert.equal(formatReadyRelative(NOW - 3 * 60_000, NOW), '3 min ago');
  assert.equal(formatReadyRelative(NOW - 59 * 60_000, NOW), '59 min ago');
  assert.equal(formatReadyRelative(NOW - 3_600_000, NOW), '1 hours ago');
  assert.equal(formatReadyRelative(NOW - 5 * 3_600_000, NOW), '5 hours ago');
  assert.equal(formatReadyRelative(NOW - 86_400_000, NOW), '1 days ago');
  assert.equal(formatReadyRelative(NOW - 3 * 86_400_000, NOW), '3 days ago');
});

test('B18 resolveReadyAt — prefer explicit fields; else updatedAt on Ready; else null', () => {
  assert.equal(resolveReadyAt({id: 'a', status: 'generating', updatedAt: 9}), null);
  assert.equal(resolveReadyAt({id: 'a', status: 'review_ready', updatedAt: 42}), 42);
  assert.equal(resolveReadyAt({id: 'a', status: 'approved', updatedAt: 7}), 7);
  assert.equal(resolveReadyAt({id: 'a', status: 'review_ready', updatedAt: 1, readyAt: 99}), 99);
  assert.equal(resolveReadyAt({id: 'a', status: 'review_ready', updatedAt: 1, readySinceAt: 88, readyAt: 99}), 88);
  assert.equal(resolveReadyAt({id: 'a', status: 'review_ready', updatedAt: 1, returnContext: {readyAt: 77}}), 77);
  assert.equal(isReadySurfaceStatus('review_ready'), true);
  assert.equal(isReadySurfaceStatus('approved'), true);
  assert.equal(isReadySurfaceStatus('merged'), false);
});

test('B18 away banner — returnAway / hiddenMs / stale+no focus; not when focused', () => {
  const store = memoryStorage();
  assert.equal(shouldShowAwayBanner({taskId: 't1', readyAt: NOW - 1000, now: NOW, returnAway: true}), true);
  assert.equal(shouldShowAwayBanner({taskId: 't1', readyAt: NOW, now: NOW, hiddenMs: RETURN_AWAY_HIDDEN_MS}), true);
  assert.equal(shouldShowAwayBanner({taskId: 't1', readyAt: NOW, now: NOW, hiddenMs: RETURN_AWAY_HIDDEN_MS - 1}), false);
  assert.equal(
    shouldShowAwayBanner({
      taskId: 't1',
      readyAt: NOW - RETURN_AWAY_STALE_MS,
      now: NOW,
      storage: store,
    }),
    true,
  );
  noteTaskFocused('t1', store, NOW);
  assert.equal(hasPriorFocus('t1', store), true);
  assert.equal(
    shouldShowAwayBanner({
      taskId: 't1',
      readyAt: NOW - RETURN_AWAY_STALE_MS,
      now: NOW,
      storage: store,
    }),
    false,
  );
  // Without storage, stale path does not fire (cannot record focus).
  assert.equal(
    shouldShowAwayBanner({
      taskId: 't2',
      readyAt: NOW - RETURN_AWAY_STALE_MS,
      now: NOW,
      storage: null,
    }),
    false,
  );
});

test('B18 buildReturnContextView — ready since + away show/hide + error string', () => {
  const store = memoryStorage();
  const ready = buildReturnContextView({
    task: {id: 'r1', status: 'review_ready', updatedAt: NOW - 3 * 60_000},
    now: NOW,
    suppressAway: true,
  });
  assert.equal(ready.error, null);
  assert.equal(ready.readySince, 'Ready since 3 min ago.');
  assert.equal(ready.away, null);

  const fresh = buildReturnContextView({
    task: {id: 'r2', status: 'review_ready', updatedAt: NOW - 10_000},
    now: NOW,
    storage: store,
  });
  assert.equal(fresh.readySince, 'Ready since a moment ago.');
  assert.equal(fresh.away, null);

  const away = buildReturnContextView({
    task: {id: 'r3', status: 'review_ready', updatedAt: NOW - RETURN_AWAY_STALE_MS, returnContext: {away: true}},
    now: NOW,
    storage: store,
  });
  assert.equal(away.away, 'While you were away, this became Ready.');

  const hidden = buildReturnContextView({
    task: {id: 'r4', status: 'review_ready', updatedAt: NOW - 30_000},
    now: NOW,
    hiddenMs: RETURN_AWAY_HIDDEN_MS,
    storage: store,
  });
  assert.equal(hidden.away, RETURN_CONTEXT_COPY.away);

  const none = buildReturnContextView({
    task: {id: 'g', status: 'generating', updatedAt: NOW - 999_999},
    now: NOW,
  });
  assert.deepEqual(none, {readySince: null, away: null, error: null});

  const poisoned = {
    get id() {
      return 'bad';
    },
    get status() {
      return 'review_ready';
    },
    get updatedAt(): number {
      throw new Error('boom');
    },
  };
  const err = buildReturnContextView({task: poisoned as never, now: NOW});
  assert.equal(err.readySince, null);
  assert.equal(err.away, null);
  assert.equal(err.error, "Ready details aren't working. Contact your Admin.");
});

test('B18 EndingCard — Ready since on review_ready; no new Apply; no away without storage', () => {
  const task = (patch: Partial<BuildTaskView> = {}): BuildTaskView =>
    ({
      id: 't1',
      projectId: 'p1',
      prompt: 'Build',
      status: 'review_ready',
      updatedAt: Date.now() - 120_000,
      budget: {steps: 1, maxSteps: 10, chargedTokens: 1, maxTokens: 10, elapsedMs: 1, maxWallMs: 10},
      bindingDigest: 'd1',
      evidence: [],
      interruption: false,
      dispositionAvailable: false,
      interruptionReason: null,
      active: false,
      continuedFrom: null,
      successors: [],
      latestStep: null,
      latestRun: null,
      stepCount: 0,
      runCount: 0,
      previewAvailable: false,
      candidateRecorded: false,
      ...patch,
    }) as BuildTaskView;
  const state = (t: BuildTaskView): BuildState =>
    ({
      task: t,
      revision: '1',
      stale: false,
      result: null,
      resultError: null,
      resultTimedOut: false,
      diff: null,
      diffCursor: null,
      diffLoading: false,
      advisoryPending: false,
      securityPending: false,
    }) as BuildState;
  const html = renderToStaticMarkup(
    <EndingCard state={state(task())} onOpenReview={() => false} onAskForChange={() => {}} />,
  );
  assert.match(html, /data-return-context="ready-since"/);
  assert.match(html, /Ready since 2 min ago\./);
  assert.doesNotMatch(html, /data-return-context="away"/);
  assert.doesNotMatch(html, /just now/i);
  assert.doesNotMatch(html, /Ready details aren't working/);
  // Existing primary stays Review and apply — no new Apply/Approve button from B18.
  assert.match(html, />Review and apply</);
  assert.equal((html.match(/>Apply\b/g) || []).length, 0);
  assert.doesNotMatch(html, />Approve</);

  const merged = renderToStaticMarkup(
    <EndingCard state={state(task({status: 'merged'}))} onOpenReview={() => false} />,
  );
  assert.match(merged, /data-status="merged"/);
  assert.doesNotMatch(merged, /data-return-context/);
});

test('B18 InboxList Ready rows — ready-since detail; suppress away; no Apply', () => {
  const html = renderToStaticMarkup(
    <InboxList
      tasks={[
        {id: 'rdy', title: 'Ship it', status: 'review_ready', updatedAt: Date.now() - 3_600_000},
        {id: 'q', title: 'Queued', status: 'queued', updatedAt: Date.now()},
      ]}
    />,
  );
  assert.match(html, /data-task-id="rdy"/);
  assert.match(html, /data-return-context="ready-since"/);
  assert.match(html, /Ready since 1 hours ago\./);
  assert.doesNotMatch(html, /data-return-context="away"/);
  assert.doesNotMatch(html, /While you were away/);
  assert.match(html, /data-task-id="q"[^>]*>\s*<span class="zer0-inbox-row-title">Queued<\/span><\/button>/);
  assert.doesNotMatch(html, /Apply|Approve for me/i);

  const obs = observationFromTask({
    id: 'x',
    status: 'review_ready',
    updatedAt: 1,
    readyAt: 50,
    returnContext: {away: true},
  });
  assert.equal(obs.readyAt, 50);
  assert.equal(obs.returnContext?.away, true);
});
