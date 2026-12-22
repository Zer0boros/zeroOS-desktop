/**
 * B6 plan list UI — Screens (web) lane tests.
 * Red-first: helpers + render contracts + source pins.
 * Observation-only: bind to task.plan; no next-step buttons; no auto actions.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {
  shouldShowPlanList,
  planItemSkippedLabel,
  planFinishedSummary,
  planEngineLine,
  type PlanObs,
  type PlanItemObs,
} from '../src/zer0/chat/planListModel';
import {PLAN_LIST_COPY} from '../src/zer0/chat/planListCopy';
import {PlanList} from '../src/zer0/chat/PlanList';

const PL = readFileSync(new URL('../src/zer0/chat/PlanList.tsx', import.meta.url), 'utf8');
const COPY = readFileSync(new URL('../src/zer0/chat/planListCopy.ts', import.meta.url), 'utf8');

const item = (patch: Partial<PlanItemObs> = {}): PlanItemObs => ({
  n: 1,
  text: 'Add the login form',
  engine: {edits: 0, runs: 0},
  engineSummary: 'No actions recorded',
  checkPassed: false,
  skipped: true,
  ...patch,
});

const plan = (patch: Partial<PlanObs> = {}, items?: PlanItemObs[]): PlanObs => ({
  revisions: 0,
  items: items ?? [
    item({n: 1, text: 'Add the login form', engineSummary: '2 edits · 1 run', checkPassed: true, skipped: false, engine: {edits: 2, runs: 1}}),
    item({n: 2, text: 'Wire the session cookie', engineSummary: '1 edit', checkPassed: false, skipped: false, engine: {edits: 1, runs: 0}, check: 'session works'}),
    item({n: 3, text: 'Write the smoke test', engineSummary: 'No actions recorded', checkPassed: false, skipped: true}),
  ],
  skippedCount: 1,
  finishedWithoutCheck: false,
  ...patch,
});

test('plan present → list renders items n + text + engineSummary', () => {
  const html = renderToStaticMarkup(createElement(PlanList, {plan: plan()}));
  assert.match(html, /aria-label="Plan"/);
  assert.match(html, />Plan</);
  assert.match(html, />1</);
  assert.match(html, /Add the login form/);
  assert.match(html, /2 edits · 1 run/);
  assert.match(html, /Wire the session cookie/);
  assert.match(html, /1 edit/);
  assert.match(html, /Write the smoke test/);
  assert.match(html, /No actions recorded/);
  assert.equal(shouldShowPlanList({plan: plan()}), true);
});

test('checkPassed → solid ✓; !checkPassed → no false tick', () => {
  const html = renderToStaticMarkup(createElement(PlanList, {plan: plan()}));
  // Item 1 checkPassed true → solid check
  assert.match(html, /aria-label="Passed"[^>]*>✓<|>✓<[^>]*aria-label="Passed"/);
  // Count of solid check marks equals checkPassed items only (1)
  const ticks = (html.match(/✓/g) ?? []).length;
  assert.equal(ticks, 1, 'only checkPassed items show ✓');
  const noPass = plan({}, [
    item({n: 1, text: 'Draft only', checkPassed: false, skipped: false, engineSummary: '1 edit', engine: {edits: 1, runs: 0}}),
  ]);
  const html2 = renderToStaticMarkup(createElement(PlanList, {plan: noPass}));
  assert.doesNotMatch(html2, /✓/);
  assert.doesNotMatch(html2, /aria-label="Passed"/);
});

test('skipped → Skipped presentation; no next-step buttons', () => {
  const withReason = plan({}, [
    item({n: 1, text: 'Skipped step', skipped: true, reason: 'Held for later'}),
    item({n: 2, text: 'Plain skip', skipped: true}),
  ]);
  const html = renderToStaticMarkup(createElement(PlanList, {plan: withReason}));
  assert.match(html, /Held for later/);
  assert.match(html, />Skipped</);
  assert.equal(planItemSkippedLabel(item({skipped: true, reason: 'Held for later'})), 'Held for later');
  assert.equal(planItemSkippedLabel(item({skipped: true})), PLAN_LIST_COPY.skipped);
  assert.doesNotMatch(html, /<button\b/);
  assert.doesNotMatch(html, /Next steps|Try again|Continue|Apply|Open Review/i);
  assert.doesNotMatch(PL, /<button\b/);
  assert.doesNotMatch(PL, /onClick|nextSteps|Next steps/);
});

test('finishedWithoutCheck / finishedSummary → ending card Finished without a check', () => {
  assert.equal(planFinishedSummary(plan({finishedWithoutCheck: true, finishedSummary: 'Finished without a check'})), 'Finished without a check');
  assert.equal(planFinishedSummary(plan({finishedWithoutCheck: true})), PLAN_LIST_COPY.finishedWithoutCheck);
  assert.equal(planFinishedSummary(plan({finishedWithoutCheck: false})), null);
  const html = renderToStaticMarkup(
    createElement(PlanList, {plan: plan({finishedWithoutCheck: true, finishedSummary: 'Finished without a check'})}),
  );
  assert.match(html, /Finished without a check/);
  assert.match(html, /zer0-plan-finished|aria-label="Finished without a check"/);
});

test('absent / empty plan → nothing shown', () => {
  assert.equal(shouldShowPlanList(null), false);
  assert.equal(shouldShowPlanList(undefined), false);
  assert.equal(shouldShowPlanList({}), false);
  assert.equal(shouldShowPlanList({plan: undefined}), false);
  assert.equal(shouldShowPlanList({plan: plan({}, [])}), false);
  assert.equal(renderToStaticMarkup(createElement(PlanList, {plan: null})), '');
  assert.equal(renderToStaticMarkup(createElement(PlanList, {plan: undefined})), '');
  assert.equal(renderToStaticMarkup(createElement(PlanList, {plan: plan({}, [])})), '');
});

test('copy helpers + R-SIMPLECOPY Admin one-liner; prefer server engineSummary; model text class', () => {
  assert.equal(PLAN_LIST_COPY.heading, 'Plan');
  assert.equal(PLAN_LIST_COPY.finishedWithoutCheck, 'Finished without a check');
  assert.equal(PLAN_LIST_COPY.skipped, 'Skipped');
  assert.equal(PLAN_LIST_COPY.error, "Plan isn't working. Contact your Admin.");
  assert.match(COPY, /Plan isn't working\. Contact your Admin\./);
  assert.doesNotMatch(PLAN_LIST_COPY.error, /Mac|iPhone|Owner|Studio|zeroos\.app|device/i);
  assert.doesNotMatch(PLAN_LIST_COPY.heading + PLAN_LIST_COPY.skipped + PLAN_LIST_COPY.finishedWithoutCheck, /Mac|iPhone|Owner|Studio|zeroos\.app|device/i);
  assert.equal(planEngineLine(item({engineSummary: '2 edits · 1 run'})), '2 edits · 1 run');
  assert.equal(planEngineLine(item({engineSummary: ''})), PLAN_LIST_COPY.noActions);
  const html = renderToStaticMarkup(createElement(PlanList, {plan: plan()}));
  assert.match(html, /zer0-plan-model-text/);
  // Wire pin: RecordedBuildActivity mounts PlanList from task.plan (re-read for mutants)
  const ba = readFileSync(new URL('../src/zer0/chat/BuildActivity.tsx', import.meta.url), 'utf8');
  assert.match(ba, /PlanList/);
  assert.match(ba, /<PlanList task=\{task\}\s*\/>/);
});
