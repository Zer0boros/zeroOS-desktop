import {availabilityFixture,availabilityV2Fixture,disabledIdentityPresentation} from '../runtimeAvailability.fixture';
/** CLI/test-only synthetic presentation. Not imported by either application entrypoint.
 * node --import tsx client/fixtures/zer0VisualReview.tsx --output /private/tmp/zer0-review
 * --source-root renders another immutable source copy via external fixture staging.
 */
import React from 'react';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { renderToStaticMarkup } from 'react-dom/server';
import { RefreshCw, PanelLeft, PanelRight, Settings } from 'lucide-react';
import { loadCss } from '../themeTokenTestUtils';
import { APPEARANCES, appearanceVariables, type AppearanceName } from '../../src/lib/zeroos/appearance';
import { ZER0Shell } from '../../src/zer0/ZER0Shell';
import { NavigationSidebar } from '../../src/zer0/navigation/NavigationSidebar';
import { NavigationWorkspace, requestTitle } from '../../src/zer0/navigation/NavigationWorkspace';
import { ProjectSelector } from '../../src/zer0/navigation/ProjectSelector';
import { Composer } from '../../src/zer0/composer/Composer';
import { ContextRail } from '../../src/zer0/context/ContextRail';
import { SettingsDrawer } from '../../src/zer0/context/SettingsDrawer';
import { ModelStatusMenu } from '../../src/zer0/context/ModelStatusMenu';
import { RecordCards, RecordList, RetainedRecordPanel } from '../../src/zer0/surfaces/RecordCards';
import { RetainedPreview } from '../../src/zer0/surfaces/RetainedPreview';
import { executionState, executionTone } from '../../src/zer0/stage/ConversationStream';
import { NavigationController, selectedWorkspace } from '../../src/zer0/state/presentation';
import { TaskController } from '../../src/zer0/state/taskController';
import { ActivityController } from '../../src/zer0/state/activityController';
import type { PollClock } from '../../src/zer0/state/activityController';
import { RecentActivityController } from '../../src/zer0/state/recentActivityController';
import { RetainedController, type RecordKind } from '../../src/zer0/state/retainedController';
import { ProductClient } from '../../src/zer0/api/productClient';
import { CallerClient, ConnectionClient } from '../../src/zer0/api/connection';
import type { ExecutionDetail, RegisteredWorkspace, ProductThread, ExecutionRow, EvidenceDetail, WriteDetail, CheckDetail, ActivityEvent } from '../../src/zer0/api/productTypes';
import { createPresentation, visiblePanels } from '../../src/zer0/presentation';
import { themeController } from '../../src/zer0/theme';

export type ReviewState = 'empty' | 'idle' | 'running' | 'blocked' | 'reduced-motion' | 'completed' | 'read-success' | 'read-denied' | 'read-outcomes' | 'write-check' | 'pending' | 'awaiting-access' | 'activity-blocked' | 'offline' | 'stale';
const sourceRoot = fileURLToPath(new URL('../../', import.meta.url));
const noop = () => {};
const uuid = (prefix: string, n: number) => `${prefix}_${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const bytes = (text: string) => Buffer.byteLength(text);
const epoch = 1791378000000;

export async function createReviewFixture(mode: ReviewState, literal = 'export const taskHint = "Press ⌘↵ to send explicitly.";\n') {
  await disabledIdentityPresentation();
  const ids = { workspace: uuid('ws', 1), thread: uuid('wt', 2), execution: uuid('ce', 3), turn: uuid('wu', 4), evidence: uuid('ev', 5), writes: uuid('ww', 6), checks: uuid('cj', 7) };
  const request = 'Add keyboard hints to the task controls. Keep explicit Send and exact Stop behavior.';
  const workspace: RegisteredWorkspace = { kind: 'workspace', id: ids.workspace, label: 'Task controls', registeredAt: epoch, rootBinding: hash('synthetic-review-root'), matchingCodingProjectIds: [], grantIds: [uuid('wg', 8)], grantCount: 1, grantIdsTruncated: false, authorityState: 'active', workState: 'available' };
  const thread: ProductThread = { id: ids.thread, workspaceId: ids.workspace, revision: 1, turnCount: 1, lastTurnId: ids.turn, lastExecutionId: ids.execution };
  const complete = ['idle', 'blocked', 'completed', 'read-success', 'read-denied', 'read-outcomes', 'write-check', 'offline', 'stale'].includes(mode);
  const detail: ExecutionDetail = { executionId: ids.execution, threadId: ids.thread, turnId: ids.turn, threadRevision: 1, requestText: request, phase: complete ? 'terminal' : 'running', outcome: complete ? 'completed' : null, publicationAcknowledged: complete, previousExecutionId: null,
    selection: { provider: 'synthetic-local', model: 'synthetic-coding', runtime: 'synthetic-runtime', mode: 'coding', maxTokens: 2048, temperature: 0 }, budget: { generations: 1, tools: complete ? 3 : 1, checks: complete ? 1 : 0, pendingAccess: 0, dispatchDeadline: epoch + 60000 }, answer: complete ? 'The keyboard hint is recorded in the retained change. The recorded CHECK result is PASS; current filesystem freshness remains unverified.' : null,
    pause: null, live: !complete, stopTarget: complete ? null : { executionId: ids.execution, sessionId: 'synthetic-review-session', incarnation: 'synthetic-review-incarnation' }, historyInert: complete, workspaceIsolated: false, scopeBlocked: false, recovery: { callerSettled: complete, workspaceAction: null, checkBlocked: false, requiresOwnerReview: false }, pendingAccess: null };
  const row: ExecutionRow = { turnId: ids.turn, executionId: ids.execution, threadId: ids.thread, turnState: complete ? 'completed' : 'running', phase: detail.phase, outcome: detail.outcome, publicationAcknowledged: complete, previousExecutionId: null, requestPreview: request, requestPreviewTruncated: false };
  // Independently addressed synthetic P3 DTOs: phase labels alone never supply motion.
  const extras = ['Improve keyboard focus hints', 'Check the selected control spacing', 'Await an ACCESS decision', 'Review the Project boundary', 'Record a completed task'].map((title, index): ExecutionDetail => {
    const executionId = uuid('ce', index + 4), turnId = uuid('wu', index + 5), threadId = uuid('wt', index + 4);
    const active = !complete && index < 2;
    const extra: ExecutionDetail = { ...detail, executionId, turnId, threadId, threadRevision: 1, requestText: title,
      phase: active ? 'running' : 'terminal', outcome: active ? null : 'completed', publicationAcknowledged: !active,
      live: active, historyInert: !active, answer: active ? null : 'Synthetic retained task completed.',
      stopTarget: active ? { executionId, sessionId: `synthetic-review-session-${index}`, incarnation: `synthetic-review-incarnation-${index}` } : null,
      recovery: { ...detail.recovery, callerSettled: !active } };
    if (mode === 'blocked') {
      extra.phase = 'running'; extra.outcome = null; extra.publicationAcknowledged = false; extra.live = true; extra.historyInert = false;
      extra.answer = null;
      extra.recovery = { ...extra.recovery, callerSettled: false };
      extra.stopTarget = { executionId, sessionId: `synthetic-review-session-${index}`, incarnation: `synthetic-review-incarnation-${index}` };
      if (index === 0) extra.scopeBlocked = true;
      else if (index === 1) extra.workspaceIsolated = true;
      else if (index === 2) {
        extra.budget = { ...extra.budget, pendingAccess: 1 };
        extra.pendingAccess = { requestId: uuid('ar', 8), executionId, relativePath: 'src/taskHints.ts', operation: 'read', extent: 'file', profileId: null, reason: 'Synthetic Owner ACCESS decision required.', sourcePeRevision: 1, state: 'pending', acknowledged: false, peRevision: 1, decision: null, acknowledgementPending: false, completionPending: false, decisionPreview: null };
      } else if (index === 3) extra.recovery = { ...extra.recovery, requiresOwnerReview: true };
      else extra.pause = { reason: 'owner-review', summary: 'Synthetic task paused for Owner review.', nextAction: 'Review task' };
    }
    return extra;
  });
  const threads: ProductThread[] = [...extras.map(value => ({ ...thread, id: value.threadId, lastTurnId: value.turnId, lastExecutionId: value.executionId })), thread];
  const details = new Map([detail, ...extras].map(value => [value.executionId, value]));
  const rows: ExecutionRow[] = [...extras.map(value => ({ ...row, executionId: value.executionId, turnId: value.turnId, threadId: value.threadId, requestPreview: value.requestText, phase: value.phase, outcome: value.outcome, turnState: value.phase === 'terminal' ? 'completed' : 'running', publicationAcknowledged: value.publicationAcknowledged })), row];
  const evidence: EvidenceDetail = { id: ids.evidence, turnId: ids.turn, relativePath: 'src/taskHints.ts', sourceSha256: hash(literal), sourceBytes: bytes(literal), extractionKind: 'text', extractionSha256: hash(literal), coverage: { kind: 'text-lines', start: 0, end: 1, total: 1, complete: true }, limitations: [], createdAt: epoch, content: { kind: 'text', text: literal, entries: null }, contentSha256: hash(literal) };
  const before = 'export const taskHint = "Send explicitly.";\n';
  const write: WriteDetail = { id: ids.writes, turnId: ids.turn, callId: 'synthetic-edit-1', operation: 'edit', relativePath: 'src/taskHints.ts', historicalState: 'completed', result: 'APPLIED', helperSettled: true, notStarted: false, beforeSha256: hash(before), proposedAfterSha256: hash(literal), observedAfterSha256: hash(literal), recoveryDisposition: null, comparisonAvailable: true, comparison: { kind: 'before-after', beforeText: before, afterText: literal, beforeAbsent: false, complete: true, unavailableReason: null } };
  const stdout = 'Recorded fixed-profile CHECK completed.\n';
  const check: CheckDetail = { jobId: ids.checks, executionId: ids.execution, turnId: ids.turn, callId: 'synthetic-check-1', profileId: 'task-controls-typecheck', checkKind: 'typecheck', historicalState: 'terminal', originalResult: 'PASS', effectiveResult: 'PASS', progress: 'terminal', recovery: null, checkBlocked: false, freshness: 'unverified', runnable: false,
    output: { exitCode: 0, exitSignal: null, startedAt: epoch + 2000, finishedAt: epoch + 4000, durationMs: 2000, reasonCode: 'completed', stdout: { text: stdout, bytes: bytes(stdout), retainedBytes: bytes(stdout), omittedBytes: 0, sha256: hash(stdout), redacted: false }, stderr: { text: '', bytes: 0, retainedBytes: 0, omittedBytes: 0, sha256: hash(''), redacted: false }, limitations: [] } };
  const events = [['caller', 'ENVELOPE_ADMITTED', null], ['caller', 'RUNNING', null], ['read', 'REQUESTED', 'synthetic-read-1'], ['read', 'COMPLETED', 'synthetic-read-1'], ...(complete ? [['edit', 'REQUESTED', 'synthetic-edit-1'], ['edit', 'COMPLETED', 'synthetic-edit-1'], ['check', 'REQUESTED', 'synthetic-check-1'], ['check', 'COMPLETED', 'synthetic-check-1'], ['caller', 'SESSION_COMPLETED', null]] : [])];
  // Null event times avoid machine locale/timezone-dependent presentation.
  const activities: ActivityEvent[] = events.map(([kind, event, callId], index) => ({ id: `${ids.execution}:${index + 1}`, order: index + 1, at: null, kind: kind!, event: event!, callId }));
  let writes: WriteDetail[] = complete ? [write] : [], checks: CheckDetail[] = complete ? [check] : [];
  const add = (kind: string, event: string, callId: string, readOutcome?: ActivityEvent['readOutcome']) => activities.push({ id: `${ids.execution}:${activities.length + 1}`, order: activities.length + 1, at: epoch + activities.length * 1000, kind, event, callId, ...(readOutcome ? { readOutcome } : {}) });
  if (['running', 'reduced-motion'].includes(mode)) { add('read', 'REQUESTED', 'synthetic-read-active'); add('read', 'ATTEMPTED', 'synthetic-read-active'); }
  if (['read-success', 'read-denied', 'read-outcomes', 'write-check', 'pending', 'awaiting-access', 'activity-blocked', 'offline', 'stale'].includes(mode)) {
    activities.splice(0);
    if (mode === 'write-check') {
      for (const [result, index] of [['APPLIED', 0], ['CONFLICT', 1], ['NOT_APPLIED', 2], ['PENDING', 3], ['UNKNOWN', 4]] as const) {
        const callId = `synthetic-edit-${index + 1}`;
        add('edit', 'REQUESTED', callId); add('edit', 'ATTEMPTED', callId); add('edit', 'COMPLETED', callId);
      }
      writes = ['APPLIED', 'CONFLICT', 'NOT_APPLIED', 'PENDING', 'UNKNOWN'].map((result, index) => ({ ...write, id: uuid('ww', index + 1), callId: `synthetic-edit-${index + 1}`, result, historicalState: result === 'APPLIED' ? 'applied' : result === 'PENDING' ? 'prepared' : result.toLowerCase(), helperSettled: !['PENDING', 'UNKNOWN'].includes(result) }));
      checks = (['PASS', 'FAIL', 'CANCELLED', 'NOT_STARTED', 'UNAVAILABLE', 'UNKNOWN'] as const).map((effectiveResult, index) => {
        const callId = `synthetic-check-${index + 1}`;
        add('check', 'REQUESTED', callId); add('check', 'ATTEMPTED', callId); add('check', 'COMPLETED', callId);
        return { ...check, jobId: uuid('cj', index + 1), callId, effectiveResult, originalResult: effectiveResult, progress: effectiveResult === 'UNKNOWN' ? 'unknown' : 'terminal', output: null };
      });
    } else if (['pending', 'awaiting-access', 'activity-blocked'].includes(mode)) {
      add('read', 'REQUESTED', 'synthetic-read-pending');
      if (mode !== 'pending') add('read', 'ATTEMPTED', 'synthetic-read-pending');
      if (mode === 'awaiting-access') {
        detail.pendingAccess = { requestId: uuid('ar', 8), executionId: ids.execution, relativePath: 'src/taskHints.ts', operation: 'read', extent: 'file', profileId: null, reason: 'Synthetic ACCESS request pending Owner review.', sourcePeRevision: 1, state: 'pending', acknowledged: false, peRevision: 1, decision: null, acknowledgementPending: false, completionPending: false, decisionPreview: null };
        add('access', 'REQUESTED', 'synthetic-access');
      }
      if (mode === 'activity-blocked') detail.scopeBlocked = true;
    } else {
      const outcomes: (ActivityEvent['readOutcome'] | undefined)[] = mode === 'read-outcomes' ? [{ version: 1, outcome: 'cancelled' }, { version: 1, outcome: 'stale' }, { version: 1, outcome: 'unknown' }, undefined] : [{ version: 1, outcome: mode === 'read-denied' ? 'denied' : 'ok' }];
      for (const [index, readOutcome] of outcomes.entries()) { const callId = `synthetic-read-${index + 1}`; add('read', 'REQUESTED', callId); add('read', 'ATTEMPTED', callId); add('read', 'COMPLETED', callId, readOutcome); }
      add('caller', 'SESSION_COMPLETED', 'synthetic-session');
    }
  }
  const calls: { path: string; method: string }[] = [];
  const requestFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), method = init?.method ?? 'GET';
    if (method !== 'GET' || init?.body !== undefined) throw new Error('Visual review is read-only; no POST or canonical mutation is permitted.');
    calls.push({ path: url.pathname, method });
    const json = (data: unknown, envelope = true) => new Response(JSON.stringify(envelope ? { ok: true, data } : data));
    const page = (items: unknown[]) => json({ items, nextCursor: null });
    if (url.pathname === '/health') return mode === 'empty' ? new Response(JSON.stringify({ ok: false }), { status: 503 }) : json({ ok: true, service: 'zeroos-supervisor-api', launcherSessionValid: true }, false);
    if (url.pathname === '/session') return new Response(null, { status: 204 });
    if (url.pathname === '/runtime/availability') return json(url.searchParams.get('schema') === '2'
      ? availabilityV2Fixture : {...availabilityFixture,lifecycle: 'ready', acceptingAIRequests: true}, false);
    if (url.pathname === '/ai-runtime/status') return json({ model: 'synthetic-coding', runtime: 'synthetic-runtime', provider: 'synthetic-local', state: 'ready', loaded: true }, false);
    if (url.pathname === '/ai-runtime/capabilities') return json({ coding: { model: 'synthetic-coding', loaded: true } });
    if (url.pathname === '/coding/product/workspaces') return page([workspace]);
    if (url.pathname === '/coding/product/threads') return page(threads);
    if (url.pathname === '/coding/product/executions') return page(rows.filter(value => value.threadId === url.searchParams.get('threadId')));
    if (url.pathname === '/coding/product/execution') {
      const selected = details.get(url.searchParams.get('executionId') ?? '');
      if (!selected) throw new Error('Unknown synthetic execution identity.');
      return json(selected);
    }
    if (url.pathname === '/coding/product/activity') return json({ executionId: ids.execution, activities, cursor: `${ids.execution}:synthetic-review:${activities.length}` });
    if (url.pathname === '/coding/product/evidence') return url.searchParams.has('evidenceId') ? json(evidence) : page([evidence]);
    if (url.pathname === '/coding/product/writes') return url.searchParams.has('writeId') ? json(write) : page(writes);
    if (url.pathname === '/coding/product/checks') return url.searchParams.has('jobId') ? json(check) : page(checks);
    throw new Error(`No synthetic GET fixture for ${url.pathname}; network fallback is forbidden.`);
  };
  const product = new ProductClient(requestFetch);
  const navigation = new NavigationController(product, () => ids.thread);
  const task = new TaskController(navigation, product, new CallerClient(requestFetch), new ConnectionClient(requestFetch));
  const records = new RetainedController(navigation, product);
  const activity = new ActivityController(navigation, product);
  // Observe actual controllers, but keep their scheduled refreshes inert and memory-only.
  const scheduled = new Map<ReturnType<typeof setTimeout>, () => void>();
  let nextTimer = 0;
  const timers: PollClock = { set: callback => { const token = ++nextTimer as unknown as ReturnType<typeof setTimeout>; scheduled.set(token, callback); return token; }, clear: token => { scheduled.delete(token); } };
  const recentActivity = new RecentActivityController(navigation, product, timers);
  await navigation.connect();
  await task.refreshReadiness();
  if (mode === 'empty') await navigation.newChat();
  else {
    await navigation.selectWorkspace(ids.workspace);
    // Canonical admission allows one live execution per thread; load real GET histories
    // from six same-Project threads, then select the primary retained-record task last.
    for (const value of threads) await navigation.selectThread(value.id);
    await navigation.selectExecution(ids.execution);
    // Await concrete GET completion without attaching a polling owner.
    await activity.refresh();
    records.attach();
    for (let count = 0; count < 50 && ['evidence', 'writes', 'checks'].some(kind => records.getSnapshot()[kind as RecordKind].loading); count++) await new Promise<void>(resolve => setImmediate(resolve));
    for (const kind of ['evidence', 'writes', 'checks'] as const) if (!records.getSnapshot()[kind].loaded || records.getSnapshot()[kind].error) throw new Error(`Synthetic ${kind} did not pass the real controller validation.`);
  }
  if (mode === 'offline') navigation.getSnapshot().connection.status = 'offline';
  if (mode === 'stale') navigation.getSnapshot().detail.stale = true;
  if (['offline', 'stale'].includes(mode)) activity.getSnapshot().stale = true;
  recentActivity.setVisible(true); recentActivity.attach();
  // GETs resolve via Response streams/microtasks; no clock, effect or live backend runs.
  for (let count = 0; count < 10; count++) await new Promise<void>(resolve => setImmediate(resolve));
  return { mode, ids, navigation, task, records, activity, recentActivity, calls, requestFetch, dispose() { recentActivity.dispose(); scheduled.clear(); records.dispose(); activity.dispose(); task.dispose(); } };
}
export type ReviewFixture = Awaited<ReturnType<typeof createReviewFixture>>;

/** Full ZER0Shell used for empty desktop; populated SSR composes its actual
 * existing subcomponents because the shell's internal GET effects cannot run in SSR.
 * Review chrome/task-header markup mirrors Shell; no event handlers run in output. */
export function renderReviewState(fixture: ReviewFixture, width: number, expanded?: RecordKind, settings = false): string {
  const { navigation, task, records, activity } = fixture;
  const state = navigation.getSnapshot(), taskState = task.getSnapshot(), recordState = records.getSnapshot();
  const presentation = createPresentation(width), panels = visiblePanels(presentation);
  if (fixture.mode === 'empty' && width >= 1240 && !settings) return renderToStaticMarkup(<ZER0Shell controller={navigation} taskController={task} />);
  const detail = state.detail.value, project = selectedWorkspace(state);
  const markup = <div className="zer0-shell" data-layout={presentation.layout} data-navigation={panels.navigation} data-context={panels.context ? 'column' : 'hidden'}>
    <a href="#zer0-stage" className="zer0-skip-link">Skip to task view</a>
    <header className="zer0-chrome"><div className="zer0-chrome-brand"><strong>zeroOS</strong></div><ProjectSelector controller={navigation} state={state} />
      <div className="zer0-chrome-actions"><div className="zer0-backend-status" data-connection={state.connection.status} aria-label="Backend and model status"><span className="zer0-neutral-dot" aria-hidden="true" /><div><span>{state.connection.status === 'idle' ? 'Backend status unavailable' : state.connection.status === 'loading' ? 'Connecting…' : state.connection.status === 'offline' ? 'Backend offline · stale views' : `Connected · lifecycle: ${state.connection.observation?.lifecycle ?? 'unavailable'}`}</span><ModelStatusMenu placement="titlebar" connection={state.connection} readiness={taskState.readiness} loading={taskState.readinessLoading} /></div></div>
        <button type="button" className="zer0-icon-button" aria-label="Reconnect and refresh reads" title="Reconnect and refresh reads"><RefreshCw size={17} /></button><button type="button" className="zer0-icon-button" aria-label="Settings" title="Settings · ⌘,"><Settings size={18} /></button><button type="button" className="zer0-icon-button" aria-label="Toggle navigation" title="Toggle navigation" aria-expanded={panels.navigation === 'expanded'} aria-controls="zer0-navigation"><PanelLeft size={18} /></button><button type="button" className="zer0-icon-button" aria-label="Toggle context rail" title="Toggle context rail" aria-expanded={panels.context} aria-controls="zer0-context"><PanelRight size={18} /></button><span className="zer0-owner-mark" aria-label="Owner" title="Owner">O</span>
      </div>
    </header>
    <div className="zer0-body"><NavigationSidebar controller={navigation} state={state} recentActivity={fixture.recentActivity.getSnapshot()} compact={panels.navigation === 'compact'} overlay={false} onToggle={noop} />
      <main id="zer0-stage" className="zer0-stage" tabIndex={-1}><header className="zer0-task-header"><div><span className="zer0-eyebrow">{project?.label ?? 'TASK VIEW'}</span><h1>{detail ? requestTitle(detail.requestText) : 'New Chat'}</h1><p>Your request, conversation and work will stay together here.</p></div><span className="zer0-empty-badge" data-tone={detail ? executionTone(detail, false) : 'neutral'}>{detail ? executionState(detail) : 'No task'}</span></header>
        <div className="zer0-stage-scroll"><NavigationWorkspace controller={navigation} state={state} activity={activity.getSnapshot()} retained={recordState} onRefreshActivity={noop} /><RecordCards state={recordState} onShow={noop} />
          {expanded && <RetainedRecordPanel onClose={noop}><RecordList kind={expanded} state={recordState} controller={records} onOpen={noop} /></RetainedRecordPanel>}
          {expanded && recordState.detail && <RetainedPreview detail={recordState.detail} onClose={noop} onRetry={noop} onRequestCheck={noop} />}
        </div><Composer navigation={navigation} state={state} task={task} taskState={taskState} input={{ current: null }} evidence={recordState.selectedEvidence} onRemoveEvidence={noop} />
      </main>
      {panels.context && <ContextRail tab={expanded === 'writes' ? 'Changes' : expanded === 'checks' ? 'Tests' : 'Context'} onSelectTab={noop} onClose={noop} overlay={false} project={project} detail={state.detail} connection={state.connection} activity={activity.getSnapshot()} readiness={taskState.readiness} records={recordState} recordController={records} onShowRecords={noop} onOpenRecord={noop} onOpenPermissions={noop} onChangeRequest={noop} />}
    </div>
    {settings && <SettingsDrawer connection={state.connection} readiness={taskState.readiness} loading={false} presentation={presentation} onClose={noop} onToggleNavigation={noop} onToggleContext={noop} onReconnect={noop} onRefreshDictation={noop} />}
  </div>;
  const html = renderToStaticMarkup(markup);
  // SSR cannot call showModal. Open is review-only and does not alter source.
  return settings ? html.replace('<dialog ', '<dialog open ') : html;
}

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const reviewCss = 'body{margin:0;background:#15191e;color:#e6edf5;font:14px/1.5 system-ui}main.review{padding:28px}a{color:#abd0ff}table{border-collapse:collapse}td,th{padding:8px 12px;text-align:left;border:1px solid #384250}.review-frame{display:block;border:1px solid #465361;border-radius:14px;margin:12px 0 36px}.review-notice{max-width:1000px}.review h1{margin:0 0 10px}.review h2{margin-top:32px}';
export function reviewDocument(markup: string, appearance: AppearanceName, mode: 'dark' | 'light', title: string, reducedMotion = false): string {
  const rules = loadCss(path.join(sourceRoot, 'src/zer0/styles.css'));
  // Deterministic fixture setting uses exactly the production reduced-motion declarations.
  if (reducedMotion) rules.walkAtRules('media', rule => {
    if (rule.params.trim() === '(prefers-reduced-motion: reduce)') rule.replaceWith(rule.nodes ?? []);
  });
  const css = rules.toString();
  const variables = Object.entries(appearanceVariables(appearance)).map(([name, value]) => `${name}:${value}`).join(';');
  // Dialog positioning alone substitutes showModal for deterministic SSR display.
  const settingsDisplay = '.zer0-shell:has(>.zer0-settings[open]){position:relative}.zer0-shell>.zer0-settings[open]{position:absolute;inset:28px 0 auto;margin:0 auto;max-height:calc(100dvh - 56px)}';
  return `<!doctype html><html lang="en" data-theme="${mode}" data-zer0-appearance="${appearance}"${reducedMotion ? ' data-review-reduced-motion="true"' : ''} style="${escape(variables)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; script-src 'none'; form-action 'none'"><title>REVIEW ONLY · ${escape(title)}</title><style>${css}${settingsDisplay}</style></head><body>${reducedMotion ? '<!-- REVIEW ONLY · Reduced Motion forced from actual CSS media rules -->' : ''}<div id="zer0-root">${markup}</div></body></html>`;
}

export async function generateReviewBundle(output: string, label = 'candidate', provenanceRoot?: string) {
  if (!path.isAbsolute(output) || output === sourceRoot || output.startsWith(path.join(sourceRoot, 'src') + path.sep) || output.startsWith(path.join(sourceRoot, 'client') + path.sep)) throw new Error('Use an absolute external evidence output directory.');
  fs.mkdirSync(output, { recursive: true });
  const states = { empty: await createReviewFixture('empty'), idle: await createReviewFixture('idle'), running: await createReviewFixture('running'), blocked: await createReviewFixture('blocked'), reducedMotion: await createReviewFixture('reduced-motion'), completed: await createReviewFixture('completed'), readSuccess: await createReviewFixture('read-success'), readDenied: await createReviewFixture('read-denied'), readOutcomes: await createReviewFixture('read-outcomes'), writeCheck: await createReviewFixture('write-check'), pending: await createReviewFixture('pending'), awaitingAccess: await createReviewFixture('awaiting-access'), activityBlocked: await createReviewFixture('activity-blocked'), offline: await createReviewFixture('offline'), stale: await createReviewFixture('stale') };
  const savedTheme = themeController.getSnapshot().preference;
  const files: string[] = [], rows: string[] = [];
  try {
    for (const appearance of APPEARANCES) for (const mode of ['dark', 'light'] as const) {
      themeController.select({ version: 1, mode, appearance: appearance.id }); // process memory only; no storage/native options initialized.
      for (const width of [1440, 1240, 1080]) {
        const prefix = `${appearance.id}-${mode}-${width}`;
        const screens = [['empty', states.empty, 'A · Offline/empty — orb static'], ['idle', states.idle, 'B · Connected/idle — orb moves; rows static / Run12.8 A'], ['running', states.running, 'C · Connected/running — three own active rows move / Run12.8 B'], ['blocked', states.blocked, 'D · Finished/blocked/awaiting approval — rows static'], ['reduced-motion', states.reducedMotion, 'E · Reduced Motion — no travelling lights / Run12.8 H'], ['completed', states.completed, 'Completed with retained records'], ['settings', states.completed, 'Actual Settings'], ['read-success', states.readSuccess, 'C · Completed READ success'], ['read-denied', states.readDenied, 'D · Denied READ followed by successful task'], ['read-outcomes', states.readOutcomes, 'E · READ cancelled / stale / unknown / historical'], ['write-check', states.writeCheck, 'F · Exact retained WRITE and CHECK outcomes'], ['pending', states.pending, 'G · Requested, not attempted'], ['awaiting-access', states.awaitingAccess, 'G · Awaiting ACCESS approval'], ['activity-blocked', states.activityBlocked, 'G · Blocked selected task'], ['offline', states.offline, 'H · Offline retained observation'], ['stale', states.stale, 'H · Stale selected observation']] as const;
        const sections: string[] = [];
        for (const [name, fixture, heading] of screens) {
          fixture.records.close();
          const filename = `${prefix}-${name}.html`; files.push(filename);
          fs.writeFileSync(path.join(output, filename), reviewDocument(renderReviewState(fixture, width, undefined, name === 'settings'), appearance.id, mode, `${label} · ${name} · ${prefix}`, name === 'reduced-motion'));
          sections.push(`<h2>${escape(heading)}</h2><a href="${filename}">Open at the current window width</a><iframe sandbox title="${name} · ${prefix}" class="review-frame" src="${filename}" width="${width}" height="900" loading="lazy"></iframe>`);
        }
        const gallery = `${prefix}.html`; files.push(gallery);
        fs.writeFileSync(path.join(output, gallery), `<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; frame-src 'self' file:; script-src 'none'; connect-src 'none'"><title>${label} · ${prefix}</title><style>${reviewCss}</style><main class="review"><a href="index.html">All palettes and widths</a><h1>${escape(label)} · ${escape(appearance.name)} / ${mode} · ${width}px</h1><p class="review-notice">REVIEW ONLY — deterministic synthetic DTOs in memory, rendered by actual components. Nothing here is Owner history, a live backend, a real model result or an installed qualification. Script-free controls are visual affordances; details and scrolling can be inspected. Frames use the actual CSS at their stated widths. E forces the actual Reduced Motion media declarations for inspection regardless of the computer setting; other frames honor the computer setting.</p>${sections.join('')}</main></html>`);
        rows.push(`<tr><td>${escape(appearance.name)}</td><td>${mode}</td><td>${width}</td><td><a href="${gallery}">Screenshot gallery</a></td></tr>`);
      }
    }
    // Actual retained views, in addition to the completed summary state.
    themeController.select({ version: 1, mode: 'dark', appearance: 'steel' });
    const retainedLinks: string[] = [];
    for (const kind of ['evidence', 'writes', 'checks'] as const) {
      await states.completed.records.open(kind, states.completed.ids[kind]);
      if (!states.completed.records.getSnapshot().detail?.value) throw new Error(`${kind} detail validation failed.`);
      const filename = `completed-${kind}-detail.html`; files.push(filename);
      fs.writeFileSync(path.join(output, filename), reviewDocument(renderReviewState(states.completed, 1440, kind), 'steel', 'dark', `${label} · historical ${kind} detail`));
      retainedLinks.push(`<li><a href="${filename}">Actual ${kind} retained list and detail viewer</a></li>`);
    }
    files.push('index.html');
    fs.writeFileSync(path.join(output, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><title>ZER0 ${escape(label)} visual review</title><style>${reviewCss}</style><main class="review"><h1>ZER0 ${escape(label)} · isolated visual review</h1><p class="review-notice">REVIEW ONLY — synthetic source-shaped DTOs, memory-only GET clients, no services, network or canonical history. These are actual React components and actual imported CSS rendered to static HTML, not screenshots. Model qualification remains pending. All 11 zeroOS appearances × dark/light × 1440/1240/1080 widths are available. The original Run12.5 A–E cases remain. Run12.8 A–H covers connected idle (A), verified active task/call (B), READ success (C), denied READ then successful task (D), cancelled/stale/unknown READ (E), exact retained WRITE/CHECK results (F), pending/approval/blocked (G), offline/stale/Reduced Motion (H). Six distinct synthetic recent tasks are observed through the actual bounded P3 controller. E unwraps the actual Reduced Motion media declarations for deterministic static travel suppression; the other frames honor the computer setting.</p><p>Empty desktop renders actual ZER0Shell. Populated and compact views compose its existing subcomponents; review-only chrome/task header mirrors Shell markup. Settings SSR uses an open dialog with review-only positioning; focus containment, click handling, native chrome and lifecycle behavior require the real app.</p><ul>${retainedLinks.join('')}</ul><table><thead><tr><th>Appearance</th><th>Mode</th><th>Frame width</th><th>Review</th></tr></thead><tbody>${rows.join('')}</tbody></table></main></html>`);
    const actualSourceRoot = provenanceRoot ?? path.dirname(fs.realpathSync(path.join(sourceRoot, 'src')));
    const manifest = { label, sourceRoot: actualSourceRoot, stylesheetSha256: hash(loadCss(path.join(sourceRoot, 'src/zer0/styles.css')).toString()), states: [...Object.values(states).map(state => state.mode), 'settings'], activityCases: { A: ['idle'], B: ['running'], C: ['read-success'], D: ['read-denied'], E: ['read-outcomes'], F: ['write-check'], G: ['pending', 'awaiting-access', 'activity-blocked'], H: ['offline', 'stale', 'reduced-motion'] }, motionStates: Object.values(states).map(state => ({ state: state.mode, connection: state.navigation.getSnapshot().connection.status, working: state.recentActivity.getSnapshot().working, selectedDetailStale: state.navigation.getSnapshot().detail.stale, activity: state.activity.getSnapshot().items, retainedWrites: state.records.getSnapshot().writes.items, retainedChecks: state.records.getSnapshot().checks.items, reducedMotionForced: state.mode === 'reduced-motion' })), widths: [1440, 1240, 1080], palettes: APPEARANCES.flatMap(item => ['dark', 'light'].map(mode => `${item.id}/${mode}`)), scriptFree: true, productRequests: Object.values(states).flatMap(state => state.calls), files: files.map(file => ({ file, sha256: hash(fs.readFileSync(path.join(output, file), 'utf8')) })), limitations: ['No screenshot or browser/GUI automation performed.', 'Populated and compact shells compose actual components with mirrored review-only chrome/header.', 'Settings open/position substitutes showModal in SSR; no runtime focus/click behavior qualification.', 'Native host window material is not rendered by HTML.', 'E unwraps actual production Reduced Motion declarations; other states honor OS media preference. Inert fixture timers do not advance production polling or execute task commands.', 'Recorded CHECK PASS is synthetic historical data, not a claim about Owner files.'] };
    fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    return { output, files: files.length, palettes: 22, widths: 3 };
  } finally { Object.values(states).forEach(state => state.dispose()); themeController.select(savedTheme); }
}

async function main() {
  const args = process.argv.slice(2), value = (name: string) => args[args.indexOf(name) + 1];
  if (!args.includes('--output')) throw new Error('--output requires an absolute external review directory.');
  const root = args.includes('--source-root') ? path.resolve(value('--source-root')) : sourceRoot;
  if (root !== sourceRoot) {
    // Copy only review tooling into temporary staging; selected source remains read-only.
    const staging = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zer0-review-tooling-')));
    fs.mkdirSync(path.join(staging, 'client/fixtures'), { recursive: true });
    fs.copyFileSync(fileURLToPath(import.meta.url), path.join(staging, 'client/fixtures/zer0VisualReview.tsx'));
    fs.copyFileSync(path.join(sourceRoot, 'client/runtimeAvailability.fixture.ts'), path.join(staging, 'client/runtimeAvailability.fixture.ts'));
    fs.copyFileSync(path.join(sourceRoot, 'client/themeTokenTestUtils.ts'), path.join(staging, 'client/themeTokenTestUtils.ts'));
    fs.copyFileSync(path.join(sourceRoot, 'tsconfig.json'), path.join(staging, 'tsconfig.json'));
    fs.writeFileSync(path.join(staging, 'package.json'), '{"type":"module"}');
    // Copy source to keep one React instance: following a src symlink would resolve
    // baseline components against its separate node_modules and break hook identity.
    fs.cpSync(path.join(root, 'src'), path.join(staging, 'src'), { recursive: true });
    fs.symlinkSync(path.join(sourceRoot, 'node_modules'), path.join(staging, 'node_modules'));
    if (fs.existsSync(path.join(root, 'shared'))) fs.cpSync(path.join(root, 'shared'), path.join(staging, 'shared'), { recursive: true });
    // A separate CLI process reads its own JSX configuration before importing
    // the immutable source copy; no server, browser, or application is launched.
    const result = execFileSync(process.execPath, ['--import', 'tsx', path.join(staging, 'client/fixtures/zer0VisualReview.tsx'), '--output', value('--output'), '--label', args.includes('--label') ? value('--label') : 'baseline', '--provenance-root', root], { cwd: staging, env: { ...process.env, TSX_TSCONFIG_PATH: path.join(staging, 'tsconfig.json') }, encoding: 'utf8' });
    console.log(result.trim());
  } else console.log(JSON.stringify(await generateReviewBundle(value('--output'), args.includes('--label') ? value('--label') : 'candidate', args.includes('--provenance-root') ? value('--provenance-root') : undefined)));
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) await main();
