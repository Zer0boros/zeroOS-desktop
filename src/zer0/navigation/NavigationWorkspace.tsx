import { ZER0Mark } from '../identity/ZER0Mark';
import { TrustedActivityTimeline } from '../stage/TrustedActivityTimeline';
import type { RetainedState } from '../state/retainedController';
import { selectedExecutionDetail, selectedExecutionWorking } from '../state/recentActivityController';
import type { ActivityState } from '../state/activityController';
import { ConversationStream } from '../stage/ConversationStream';
import { useEffect } from 'react';
import { FileText, Folder, History, Search } from 'lucide-react';
import type { ExecutionRow, ProductThread, WorkspaceItem } from '../api/productTypes';
import { canProvision, loadedExecutions, searchLoaded, selectedWorkspace, type NavigationController, type NavigationState, type PageView } from '../state/presentation';
interface Props { controller: NavigationController; state: NavigationState; activity?: ActivityState; retained?: RetainedState; onRefreshActivity?: () => void }
export function requestTitle(text: string): string { return text.split('\n').find(line => line.trim())?.trim().slice(0, 80) || 'Task request'; }
export function threadLabel(thread: ProductThread, state: NavigationState): string {
  const preview = state.histories[thread.id]?.items.at(-1)?.requestPreview;
  return preview ? requestTitle(preview) : thread.turnCount === 0 ? 'Empty thread' : `Thread with ${thread.turnCount} recorded turns`;
}
function PageStatus<T>({ view, empty, onRetry }: { view: PageView<T>; empty: string; onRetry: () => void }) {
  return <>
    {view.loading && <div role="status" className={`zer0-read-status ${view.loaded ? '' : 'zer0-read-skeleton'}`}>{view.loaded ? 'Refreshing…' : 'Loading…'}</div>}
    {view.stale && view.items.length > 0 && <p className="zer0-read-status">Last verified view · stale</p>}
    {view.error && <div className="zer0-read-error" role="alert"><p>{view.error.message}</p><button type="button" onClick={onRetry} disabled={view.loading}>Retry read</button></div>}
    {view.loaded && !view.loading && !view.error && view.items.length === 0 && <p className="zer0-read-empty">{empty}</p>}
  </>;
}
function ProjectRow({ item, controller, state }: { item: WorkspaceItem } & Props) {
  return <button type="button" className="zer0-project-row" aria-pressed={item.id === state.selection.workspaceId}
    disabled={item.kind === 'coding-project' && !canProvision(state)}
    onClick={() => item.kind === 'workspace' ? void controller.selectWorkspace(item.id) : void controller.openWorkspace(item.id)}>
    <Folder size={18} aria-hidden="true" /><span><strong>{item.label}</strong><small>{item.kind === 'workspace' ? `Registered Project · ${item.workState}` : 'Approved Coding Project · review folder to open'}</small></span>
  </button>;
}
function ExecutionList({ rows, controller, state }: { rows: ExecutionRow[] } & Props) {
  return <div className="zer0-record-list">{rows.map(row => <button key={row.turnId} type="button" className="zer0-history-row" disabled={!row.executionId}
    aria-pressed={row.executionId === state.selection.executionId} onClick={() => void (async () => {
      if (row.threadId !== state.selection.threadId) await controller.selectThread(row.threadId);
      if (row.executionId && controller.getSnapshot().selection.threadId === row.threadId) await controller.selectExecution(row.executionId);
    })()}>
    <FileText size={17} aria-hidden="true" /><span><strong>{requestTitle(row.requestPreview)}</strong>
      <span className="zer0-request-preview">{row.requestPreview}</span>
      <small>{row.requestPreviewTruncated ? 'Request preview · truncated' : 'Request preview'} · phase: {row.phase ?? 'unavailable'} · outcome: {row.outcome ?? 'unavailable'} · publication: {row.publicationAcknowledged ? 'acknowledged' : 'not acknowledged'}</small>
      {!row.executionId && <small>Execution detail unavailable for this recorded turn.</small>}
    </span>
  </button>)}</div>;
}
export function NavigationWorkspace({ controller, state, activity, retained, onRefreshActivity }: Props) {
  useEffect(() => { if (state.screen === 'search') document.getElementById('zer0-search')?.focus(); }, [state.screen]);
  const project = selectedWorkspace(state);
  const history = state.selection.threadId ? state.histories[state.selection.threadId] : null;
  const detail = state.detail.value;
  const results = searchLoaded(state);
  if (state.screen === 'projects') return <section className="zer0-navigation-view" aria-label="Projects">
    <h2>Projects</h2><p className="zer0-view-description">Registered Projects and approved Coding entries.</p>
    <PageStatus view={state.workspaces} empty="No Projects registered." onRetry={() => void controller.loadWorkspaces()} />
    <div className="zer0-record-list">{state.workspaces.items.map(item => <ProjectRow key={`${item.kind}:${item.id}`} item={item} controller={controller} state={state} />)}</div>
    {state.workspaces.nextCursor && <button type="button" className="zer0-load-more" disabled={state.workspaces.loading || state.workspaces.stale} onClick={() => void controller.loadWorkspaces(true)}>Load more Projects</button>}
  </section>;
  if (state.screen === 'tasks') return <section className="zer0-navigation-view" aria-label="Tasks">
    <h2>Threads</h2><p className="zer0-view-description">Browse recorded tasks in a Project’s threads.</p>
    {!project ? <p className="zer0-read-empty">Select a Project to browse its threads.</p> : <>
      <PageStatus view={state.threads} empty="No threads in this Project." onRetry={() => void controller.loadThreads()} />
      <div className="zer0-record-list">{state.threads.items.map((thread, index) => <button key={thread.id} type="button" className="zer0-history-row" aria-pressed={state.selection.threadId === thread.id} onClick={() => void controller.selectThread(thread.id)}>
        <History size={17} aria-hidden="true" /><span><strong>{index + 1}. {threadLabel(thread, state)}</strong><small>{thread.turnCount} recorded turns · revision {thread.revision}</small></span>
      </button>)}</div>
      {state.threads.nextCursor && <button className="zer0-load-more" type="button" disabled={state.threads.loading || state.threads.stale} onClick={() => void controller.loadThreads(true)}>Load more threads</button>}
    </>}
  </section>;
  if (state.screen === 'history') return <section className="zer0-navigation-view" aria-label="History">
    <h2>Task history</h2><p className="zer0-view-description">Recorded turns in the selected thread. Unloaded history is not included.</p>
    {!project ? <p className="zer0-read-empty">Select a Project to view history.</p> : <>
      <label className="zer0-thread-select">Thread<select aria-label="Select thread" value={state.selection.threadId ?? ''} onChange={event => void controller.selectThread(event.target.value)}>
        <option value="" disabled>Choose a thread</option>{state.threads.items.map((thread, index) => <option key={thread.id} value={thread.id}>{index + 1}. {threadLabel(thread, state)}</option>)}
      </select></label>
      <PageStatus view={state.threads} empty="No threads in this Project." onRetry={() => void controller.loadThreads()} />
      {state.threads.nextCursor && <button type="button" className="zer0-load-more" disabled={state.threads.loading || state.threads.stale} onClick={() => void controller.loadThreads(true)}>Load more threads</button>}
      {history ? <><PageStatus view={history} empty="No tasks or history in this thread." onRetry={() => void controller.loadHistory()} />
        <ExecutionList rows={history.items} controller={controller} state={state} />
        {history.nextCursor && <button type="button" className="zer0-load-more" disabled={history.loading || history.stale} onClick={() => void controller.loadMoreHistory()}>Load more history</button>}
      </> : <p className="zer0-read-empty">Choose a thread to view its tasks.</p>}
    </>}
  </section>;
  if (state.screen === 'search') return <section className="zer0-navigation-view" aria-label="Search">
    <label className="zer0-search-label" htmlFor="zer0-search"><Search size={17} aria-hidden="true" />Search loaded metadata</label>
    <input id="zer0-search" type="search" value={state.query} onChange={event => controller.setQuery(event.target.value)} placeholder="Search Project labels and task previews" />
    <p className="zer0-view-description">Loaded Project labels and loaded tasks in this Project. Unloaded history is not searched.</p>
    {(state.workspaces.stale || Object.values(state.histories).some(view => view.stale)) && <p className="zer0-read-status">Results include last verified metadata · stale</p>}
    <h3>Projects</h3><div className="zer0-record-list">{results.workspaces.map(item => <ProjectRow key={`${item.kind}:${item.id}`} item={item} controller={controller} state={state} />)}</div>
    <h3>Loaded tasks in this Project</h3><ExecutionList rows={results.executions} controller={controller} state={state} />
    {!results.workspaces.length && !results.executions.length && <p className="zer0-read-empty">No matching loaded metadata.</p>}
    <p className="zer0-view-description">{loadedExecutions(state).length} task previews loaded. Browse threads and use Load more to search additional permitted history.</p>
  </section>;
  if (state.selection.executionId) return <section className="zer0-navigation-view" aria-label="Recorded task">
    {state.detail.loading && <p role={detail ? undefined : 'status'} className={detail ? 'zer0-read-status' : 'zer0-read-skeleton'}>{detail ? 'Refreshing canonical request…' : 'Loading canonical request…'}</p>}
    {state.detail.stale && <p className="zer0-read-status">Last verified task detail · stale</p>}
    {state.detail.error && <div className="zer0-read-error" role="alert"><p>{state.detail.error.message}</p><button type="button" onClick={() => void controller.selectExecution(state.selection.executionId!)}>Retry read</button></div>}
    {detail && <>
      <ConversationStream detail={detail} stale={state.detail.stale} working={selectedExecutionWorking(state) && !(activity?.executionId === detail.executionId && (activity.stale || activity.error))} />
      {activity?.executionId === detail.executionId && <TrustedActivityTimeline state={activity} detail={selectedExecutionDetail(state) ?? undefined} trusted={!!selectedExecutionDetail(state)} working={selectedExecutionWorking(state)} retained={retained} onRefresh={onRefreshActivity} />}
      <details className="zer0-record-metadata"><summary>Recorded identity</summary><dl><dt>Execution</dt><dd>{detail.executionId}</dd><dt>Previous execution</dt><dd>{detail.previousExecutionId ?? 'None recorded'}</dd><dt>Thread revision</dt><dd>{detail.threadRevision}</dd></dl></details>
      <p className="zer0-view-description">ACCESS and recovery observations appear beside the affected task. Every consequential action needs your explicit review.</p>
    </>}
  </section>;
  return <section className="zer0-conversation" aria-label="Conversation">
    <span className="zer0-orb zer0-stage-orb" aria-hidden="true"><ZER0Mark /></span><span className="zer0-eyebrow">BUILD FASTER. STAY IN CONTROL.</span><h2>Start a new chat.</h2>
    <p>Type a request below. Choose a Project when you’re ready to send.</p>
    <div className="zer0-empty-note"><span className="zer0-neutral-dot" aria-hidden="true" />Type a request below · explicit Send required</div>
  </section>;
}
