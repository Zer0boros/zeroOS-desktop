import { ProductClient, ProductClientError, productFailure } from '../api/productClient';
import type { ConnectionObservation, ExecutionDetail, ExecutionRow, ProductPage, ProductThread, RegisteredWorkspace, WorkspaceItem, WorkspaceReview } from '../api/productTypes';
import type {ConnectionTrace} from './connectionDiagnostics';
export type NavigationScreen = 'projects' | 'tasks' | 'history' | 'search' | 'task' | 'build';
export interface TaskViewSelection { workspaceId: string | null; threadId: string | null; executionId: string | null }
export interface PageView<T> { items: T[]; nextCursor: string | null; loaded: boolean; loading: boolean; stale: boolean; error: ProductClientError | null }
export interface NavigationState {
  selection: TaskViewSelection; screen: NavigationScreen; query: string;
  draft: string; localChatRevision: number;
  connection: { status: 'idle' | 'loading' | 'online' | 'offline'; observation: ConnectionObservation | null; error: ProductClientError | null; diagnostics?:ConnectionTrace };
  workspaces: PageView<WorkspaceItem>; threads: PageView<ProductThread>; histories: Record<string, PageView<ExecutionRow>>;
  detail: { value: ExecutionDetail | null; loading: boolean; stale: boolean; error: ProductClientError | null };
  review: WorkspaceReview | null; reviewExpired: boolean; actionBusy: boolean; actionError: ProductClientError | null; notice: string | null;
  projectPaths: Record<string, { canonicalPath: string; rootBinding: string }>;
  pendingThread: { workspaceId: string; threadId: string } | null;
}
const emptyPage = <T>(): PageView<T> => ({ items: [], nextCursor: null, loaded: false, loading: false, stale: false, error: null });
const emptyDetail = () => ({ value: null, loading: false, stale: false, error: null });
const noSelection = (): TaskViewSelection => ({ workspaceId: null, threadId: null, executionId: null });
export function selectedWorkspace(state: NavigationState): RegisteredWorkspace | null {
  return state.workspaces.items.find((item): item is RegisteredWorkspace => item.kind === 'workspace' && item.id === state.selection.workspaceId) ?? null;
}
export function selectedProjectPath(state: NavigationState): string | null {
  const project = selectedWorkspace(state), observed = project ? state.projectPaths[project.id] : null;
  return project && observed?.rootBinding === project.rootBinding ? observed.canonicalPath : null;
}
export function canProvision(state: NavigationState): boolean {
  return state.connection.status === 'online' && state.connection.observation?.serviceAdmissionOpen === true && state.workspaces.error?.code !== 'NOT_ACTIVATED' && !state.workspaces.stale && !state.actionBusy;
}
export function canCreateThread(state: NavigationState): boolean {
  return canProvision(state) && selectedWorkspace(state)?.workState === 'available' && !state.pendingThread;
}
export function canStartNewChat(state: NavigationState): boolean {
  return state.selection.workspaceId === null || canCreateThread(state);
}
export function loadedExecutions(state: NavigationState): ExecutionRow[] {
  return Object.values(state.histories).flatMap(view => view.items);
}
export function searchLoaded(state: NavigationState): { workspaces: WorkspaceItem[]; executions: ExecutionRow[] } {
  const query = state.query.trim().toLocaleLowerCase();
  return { workspaces: state.workspaces.items.filter(item => item.label.toLocaleLowerCase().includes(query)), executions: loadedExecutions(state).filter(item => item.requestPreview.toLocaleLowerCase().includes(query)) };
}

/** Memory-only presentation caches. Every response is bound to the scope that requested it. */
export class NavigationController {
  private state: NavigationState = {
    selection: noSelection(), screen: 'task', query: '', draft: '', localChatRevision: 0, connection: { status: 'idle', observation: null, error: null },
    workspaces: emptyPage(), threads: emptyPage(), histories: {}, detail: emptyDetail(),
    review: null, reviewExpired: false, actionBusy: false, actionError: null, notice: null, pendingThread: null, projectPaths: {},
  };
  private listeners = new Set<() => void>();
  private scope = 0;
  private conversationMode=false;
  setConversationMode(){this.conversationMode=true;}
  private admissionContext = 0;
  private draftRevision = 0;
  getDraftRevision = () => this.draftRevision;
  getAdmissionContext = () => this.admissionContext;
  private connectionVersion = 0;
  private connectionFlight: Promise<void> | null = null;
  private detailVersion = 0;
  private detailAbort: AbortController | null = null;
  private pageVersions = new Map<string, number>();
  constructor(private readonly client = new ProductClient(), private readonly threadId = () => `wt_${crypto.randomUUID()}`,private readonly now=()=>performance.now()) {}
  getSnapshot = (): NavigationState => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<NavigationState>) { if (Object.hasOwn(patch,'draft')) this.draftRevision++; this.state = { ...this.state, ...patch }; this.listeners.forEach(listener => listener()); }
  setScreen = (screen: NavigationScreen) => { this.update({ screen }); };
  setQuery = (query: string) => { this.update({ query }); };
  setDraft = (draft: string) => { this.update({ draft }); };
  newConversationView = () => {
    this.detailAbort?.abort(); this.detailVersion++; const scope=++this.admissionContext;
    this.update({selection:noSelection(),screen:'task',detail:emptyDetail(),draft:'',localChatRevision:this.state.localChatRevision+1,notice:null,actionError:null});
    return scope;
  };
  async newChat() {
    if (this.state.selection.workspaceId !== null) { await this.newTask(); return; }
    // A local chat is presentation only: no canonical identity or request is created.
    this.detailAbort?.abort(); this.detailVersion++; this.admissionContext++;
    this.update({ selection: noSelection(), screen: 'task', detail: emptyDetail(), draft: '', localChatRevision: this.state.localChatRevision + 1, notice: null, actionError: null });
  }
  private staleViews() {
    this.detailAbort?.abort(); this.scope++; this.detailVersion++;
    const stale = <T>(view: PageView<T>) => ({ ...view, stale: true, loading: false });
    this.update({ workspaces: stale(this.state.workspaces), threads: stale(this.state.threads), histories: Object.fromEntries(Object.entries(this.state.histories).map(([id, view]) => [id, stale(view)])), detail: { ...this.state.detail, stale: true, loading: false }, review: null, reviewExpired: false });
  }
  /** Invalidate the same observation/page generations used by reconnect. */
  pauseContent(message: string) {
    this.connectionVersion++; this.staleViews();
    this.update({ connection: { ...this.state.connection, status: 'offline', error: new ProductClientError('AUTHORITY_DENIED', message) } });
  }
  connect(signal?: AbortSignal): Promise<void> {
    if (this.connectionFlight) return this.connectionFlight;
    if (signal?.aborted) return Promise.resolve();
    const flight = this.connectOnce(signal).finally(() => { if (this.connectionFlight === flight) this.connectionFlight = null; });
    this.connectionFlight = flight;
    return flight;
  }
  private async connectOnce(signal?: AbortSignal) {
    const version = ++this.connectionVersion;
    this.staleViews();
    this.update({ connection: { ...this.state.connection, status: 'loading', error: null,diagnostics:{attempt:version,stage:'health',verified:'none',startedAt:this.now(),finishedAt:null} } });
    try {
      const observation = await this.client.connect(signal,progress=>{
        if(!signal?.aborted&&version===this.connectionVersion&&this.state.connection.diagnostics)this.update({connection:{...this.state.connection,diagnostics:{...this.state.connection.diagnostics,...progress}}});
      });
      if (signal?.aborted || version !== this.connectionVersion) return;
      if (observation.sessionChanged) { this.admissionContext++; this.update({ selection: noSelection(), threads: emptyPage(), histories: {}, detail: emptyDetail(), review: null, projectPaths: {} }); }
      this.update({ connection: { ...this.state.connection,status: 'online', observation, error: null,diagnostics:{...this.state.connection.diagnostics!,stage:'workspaces',verified:'authenticated'} } });
      if(!this.conversationMode)await this.loadWorkspaces();
      if (version !== this.connectionVersion) return;
      this.update({connection:{...this.state.connection,diagnostics:{...this.state.connection.diagnostics!,stage:this.state.workspaces.error?'workspaces':'complete',finishedAt:this.now()}}});
      const workspaceId = this.state.selection.workspaceId;
      if (workspaceId && selectedWorkspace(this.state)) {
        const threadId = this.state.selection.threadId, executionId = this.state.selection.executionId;
        await this.loadThreads();
        if (version !== this.connectionVersion || this.state.selection.workspaceId !== workspaceId) return;
        if (threadId && this.state.threads.items.some(t => t.id === threadId)) {
          await this.loadHistory();
          if (executionId && version === this.connectionVersion && this.state.selection.threadId === threadId) await this.selectExecution(executionId);
        } else this.update({ selection: { workspaceId, threadId: null, executionId: null }, histories: {}, detail: emptyDetail() });
      } else if (workspaceId) this.update({ selection: noSelection(), threads: emptyPage(), histories: {}, detail: emptyDetail() });
    } catch (error) {
      if (signal?.aborted || version !== this.connectionVersion) return;
      this.update({ connection: { ...this.state.connection, status: 'offline', error: productFailure(error),diagnostics:{...this.state.connection.diagnostics!,finishedAt:this.now()} } });
    } finally {
      if(signal?.aborted&&version===this.connectionVersion&&this.state.connection.status==='loading')this.update({connection:{...this.state.connection,status:'offline',error:new ProductClientError('CONNECTION_ERROR','Connection read cancelled. Reconnect can retry.'),diagnostics:{...this.state.connection.diagnostics!,finishedAt:this.now()}}});
    }
  }
  private async readPage<T>(key: string, get: () => PageView<T>, set: (view: PageView<T>) => void, fetchPage: (cursor: string | null) => Promise<ProductPage<T>>, more: boolean, valid: () => boolean) {
    const current = get(); if (current.loading || more && (!current.nextCursor || current.stale)) return;
    const version = (this.pageVersions.get(key) ?? 0) + 1; this.pageVersions.set(key, version);
    const scope = this.scope;
    const active = () => scope === this.scope && version === this.pageVersions.get(key) && valid();
    const cursor = more ? current.nextCursor : null;
    set({ ...current, loading: true, error: null, stale: current.loaded && !more });
    try {
      let page: ProductPage<T>, restarted = false;
      try { page = await fetchPage(cursor); }
      catch (error) {
        const failure = productFailure(error);
        if (!active()) return;
        if (failure.code !== 'STALE_VIEW' && !(cursor && failure.code === 'INVALID_REQUEST')) throw error;
        restarted = true;
        set({ ...emptyPage<T>(), loading: true });
        page = await fetchPage(null);
      }
      if (!active()) return;
      set({ items: more && !restarted ? [...current.items, ...page.items] : page.items, nextCursor: page.nextCursor, loaded: true, loading: false, stale: false, error: null });
    } catch (error) {
      if (!active()) return;
      const failure = productFailure(error);
      set({ ...get(), loading: false, stale: get().loaded, error: failure });
      if (failure.code === 'AUTHORITY_DENIED' || failure.code === 'OFFLINE') {
        this.staleViews();
        this.update({ connection: { ...this.state.connection, status: 'offline', error: failure } });
      }
    }
  }
  loadWorkspaces = (more = false) => this.readPage('workspaces', () => this.state.workspaces, workspaces => this.update({ workspaces }), cursor => this.client.workspaces(cursor), more, () => true);
  loadThreads = (more = false) => {
    const workspaceId = this.state.selection.workspaceId; if (!workspaceId) return Promise.resolve();
    return this.readPage('threads', () => this.state.threads, threads => this.update({ threads }), cursor => this.client.threads(workspaceId, cursor), more, () => this.state.selection.workspaceId === workspaceId);
  };
  loadHistory = (more = false) => {
    const threadId = this.state.selection.threadId; if (!threadId) return Promise.resolve();
    return this.readPage(`history:${threadId}`, () => this.state.histories[threadId] ?? emptyPage<ExecutionRow>(), view => this.update({ histories: { ...this.state.histories, [threadId]: view } }), cursor => this.client.executions(threadId, cursor), more, () => this.state.selection.threadId === threadId);
  };
  loadMoreHistory = () => this.loadHistory(true);
  async selectWorkspace(workspaceId: string) {
    if (!this.state.workspaces.items.some(item => item.kind === 'workspace' && item.id === workspaceId)) return;
    this.detailAbort?.abort(); this.scope++; this.detailVersion++; this.admissionContext++;
    this.update({ selection: { workspaceId, threadId: null, executionId: null }, workspaces: { ...this.state.workspaces, loading: false }, threads: emptyPage(), histories: {}, detail: emptyDetail(), review: null, query: '', screen: 'tasks' });
    await this.loadThreads();
  }
  async selectThread(threadId: string) {
    if (!this.state.threads.items.some(item => item.id === threadId && item.workspaceId === this.state.selection.workspaceId)) return;
    this.detailAbort?.abort(); this.detailVersion++; this.admissionContext++;
    // Clear the loading flag left by a now-irrelevant response; the next read gets a new token.
    const histories = Object.fromEntries(Object.entries(this.state.histories).map(([id, view]) => [id, { ...view, loading: false }]));
    this.update({ selection: { ...this.state.selection, threadId, executionId: null }, histories, detail: emptyDetail(), screen: 'history' });
    await this.loadHistory();
  }
  async selectExecution(executionId: string) {
    const threadId = this.state.selection.threadId; if (!threadId) return;
    this.detailAbort?.abort(); const controller = new AbortController(); this.detailAbort = controller;
    if (this.state.selection.executionId !== executionId) this.admissionContext++;
    const scope = this.scope, version = ++this.detailVersion;
    const retained = this.state.detail.value?.executionId === executionId ? this.state.detail.value : null;
    this.update({ selection: { ...this.state.selection, executionId }, detail: { value: retained, loading: true, stale: !!retained, error: null }, screen: 'task' });
    const active = () => scope === this.scope && version === this.detailVersion && this.state.selection.threadId === threadId;
    try {
      const value = await this.client.execution(executionId, controller.signal);
      if (!active()) return;
      if (value.threadId !== threadId || value.executionId !== executionId) throw new ProductClientError('SOURCE_UNAVAILABLE');
      this.update({ detail: { value, loading: false, stale: false, error: null } });
    } catch (error) {
      if (!active()) return;
      const failure = productFailure(error); this.update({ detail: { value: retained, loading: false, stale: !!retained, error: failure } });
      if (failure.code === 'OFFLINE' || failure.code === 'AUTHORITY_DENIED') { this.staleViews(); this.update({ connection: { ...this.state.connection, status: 'offline', error: failure } }); }
    }
  }
  async refreshLifecycle(signal?: AbortSignal): Promise<boolean> {
    if (this.state.connection.status !== 'online' || this.connectionFlight) {
      await this.connect(signal);
      return !signal?.aborted && this.state.connection.status === 'online';
    }
    const version = this.connectionVersion;
    const readStarted=this.now();
    try {
      const value = await this.client.lifecycle(signal);
      if (signal?.aborted || version !== this.connectionVersion) return false;
      const old = this.state.connection.observation;
      const unchanged = old?.lifecycle === value.lifecycle && old.acceptingAIRequests === value.acceptingAIRequests
        && old.serviceAdmissionOpen === value.serviceAdmissionOpen && old.codingReadiness === value.codingReadiness
        && old.modelStatusKey === value.modelStatusKey;
      this.update({ connection: { ...this.state.connection, status: 'online', error: null,
        observation: unchanged ? old : { ...value, sessionChanged: false } } });
      return true;
    } catch (error) {
      if (signal?.aborted || version !== this.connectionVersion) return false;
      this.staleViews(); this.update({ connection: { ...this.state.connection, status: 'offline', error: productFailure(error),diagnostics:this.state.connection.diagnostics?{...this.state.connection.diagnostics,stage:'lifecycle',startedAt:readStarted,finishedAt:this.now()}:undefined } }); return false;
    }
  }
  async openWorkspace(projectId: string | null = null) {
    if (!canProvision(this.state)) return;
    const scope = this.scope;
    this.update({ actionBusy: true, actionError: null, notice: null, review: null, reviewExpired: false });
    try {
      const review = await this.client.selectWorkspace(projectId);
      if (scope !== this.scope) return;
      this.update(review.cancelled ? { notice: 'Folder selection cancelled.' } : { review, reviewExpired: review.expiresAt <= Date.now() });
    } catch (error) { if (scope === this.scope) this.update({ actionError: productFailure(error) }); }
    finally { this.update({ actionBusy: false }); }
  }
  dismissReview = () => { if (!this.state.actionBusy) this.update({ review: null, reviewExpired: false, actionError: null }); };
  expireReview = () => { if (this.state.review && this.state.review.expiresAt <= Date.now()) this.update({ reviewExpired: true }); };
  async confirmWorkspace() {
    const review = this.state.review; if (!review || this.state.actionBusy || this.state.reviewExpired) return;
    if (review.expiresAt <= Date.now()) { this.update({ reviewExpired: true, actionError: new ProductClientError('STALE_VIEW', 'This folder review expired. Open Project… to review again.') }); return; }
    if (!canProvision(this.state)) return;
    const scope = this.scope;
    this.update({ actionBusy: true, actionError: null });
    try {
      const result = await this.client.publishWorkspace(review.selectionId);
      if (scope !== this.scope) return;
      this.update({ review: null, reviewExpired: false, projectPaths: { ...this.state.projectPaths, [result.workspaceId]: { canonicalPath: review.canonicalPath, rootBinding: review.rootBinding } }, notice: result.created ? 'Project registered. No permissions granted.' : 'Existing Project selected. No permissions granted.' });
      await this.loadWorkspaces();
      while (scope === this.scope && !this.state.workspaces.items.some(item => item.id === result.workspaceId) && this.state.workspaces.nextCursor && !this.state.workspaces.error) await this.loadWorkspaces(true);
      if (scope === this.scope) await this.selectWorkspace(result.workspaceId);
    } catch (error) {
      if (scope === this.scope) {
        const failure = productFailure(error);
        this.update({ actionError: failure, reviewExpired: failure.code === 'STALE_VIEW' || this.state.reviewExpired });
      }
    }
    finally { this.update({ actionBusy: false }); }
  }
  async newTask() {
    if (!canCreateThread(this.state)) return;
    const workspaceId = this.state.selection.workspaceId!;
    this.update({ pendingThread: { workspaceId, threadId: this.threadId() }, actionError: null });
    await this.retryNewTask();
  }
  async retryNewTask() {
    const pending = this.state.pendingThread;
    if (!pending || !canProvision(this.state) || pending.workspaceId !== this.state.selection.workspaceId || selectedWorkspace(this.state)?.workState !== 'available') return;
    const scope = this.scope;
    this.update({ actionBusy: true, actionError: null, notice: null });
    try {
      const result = await this.client.createThread(pending.workspaceId, pending.threadId);
      if (result.threadId !== pending.threadId || result.workspaceId !== pending.workspaceId) throw new ProductClientError('SOURCE_UNAVAILABLE');
      this.update({ pendingThread: null, notice: 'Empty thread available. No coding request submitted.' });
      if (scope === this.scope) {
        await this.loadThreads();
        while (scope === this.scope && !this.state.threads.items.some(item => item.id === result.threadId) && this.state.threads.nextCursor && !this.state.threads.error) await this.loadThreads(true);
        if (scope === this.scope) await this.selectThread(result.threadId);
      }
    } catch (error) { this.update({ actionError: productFailure(error) }); }
    finally { this.update({ actionBusy: false }); }
  }
}
