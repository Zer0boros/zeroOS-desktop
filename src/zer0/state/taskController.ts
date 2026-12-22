import { CallerClient, CallerRefusal, ConnectionClient, type AdmissionReadiness, type ReadinessSource, type SubmitBody } from '../api/connection';
import type { StopTarget } from '../api/productTypes';
import { ProductClient } from '../api/productClient';
import { selectedWorkspace, type NavigationController } from './presentation';
export interface SendDescriptor { action: 'submit' | 'continue'; workspaceId: string; rootBinding: string; body: SubmitBody; stage: 'thread' | 'submit'; bindingValid: boolean; executionId: string | null; context: number }
export interface StopState { phase: 'idle' | 'pending' | 'uncertain' | 'confirmed'; target: StopTarget | null; context: number; bindingValid: boolean; message: string | null }
export interface TaskState { stop: StopState; phase: 'idle' | 'needs-project' | 'pending' | 'uncertain' | 'refused' | 'admitted'; descriptor: SendDescriptor | null; message: string | null; readiness: AdmissionReadiness | null; readinessLoading: boolean; focusRevision: number }
export function requestLimitReason(text: string): string | null {
  return text.length > 8000 || new TextEncoder().encode(text).length > 16384 ? 'Request limit: 8,000 UTF-16 units and 16,384 UTF-8 bytes.' : null;
}
/** One explicit Send descriptor at a time. Reads can never replay its POST. */
export class TaskController {
  private state: TaskState = { stop: { phase: 'idle', target: null, context: 0, bindingValid: true, message: null }, phase: 'idle', descriptor: null, message: null, readiness: null, readinessLoading: false, focusRevision: 0 };
  private listeners = new Set<() => void>();
  private readinessVersion = 0;
  private lastObservation: unknown;
  private unsubscribe: (() => void) | null = null;
  constructor(readonly navigation: NavigationController, private readonly product = new ProductClient(), private readonly caller = new CallerClient(), private readonly readinessSource: ReadinessSource = new ConnectionClient(), private readonly threadId = () => `wt_${crypto.randomUUID()}`, private readonly sendId: () => string = () => crypto.randomUUID()) {}
  private ownerActionSource: () => string | null = () => null;
  setOwnerActionSource = (source: () => string | null) => { this.ownerActionSource = source; };
  private evidenceSource: () => {ids: string[]; reason: string | null} = () => ({ids: [], reason: null});
  setEvidenceSource = (source: () => {ids: string[]; reason: string | null}) => { this.evidenceSource = source; };
  attach = () => {
    if (this.unsubscribe) return;
    this.unsubscribe = this.navigation.subscribe(() => {
      const nav = this.navigation.getSnapshot();
      if (this.state.phase === 'admitted' && this.state.descriptor && (nav.selection.workspaceId !== this.state.descriptor.workspaceId || nav.selection.threadId !== this.state.descriptor.body.threadId)) this.update({ phase: 'idle', descriptor: null, message: null });
      if (this.state.phase === 'needs-project' && nav.selection.workspaceId) this.update({ phase: 'idle', message: 'Project selected. Press Send again when readiness permits.', focusRevision: this.state.focusRevision + 1 });
      if (nav.connection.observation !== this.lastObservation) {
        this.lastObservation = nav.connection.observation;
        if (nav.connection.observation?.sessionChanged && this.state.stop.target) this.update({ stop: { ...this.state.stop, bindingValid: false, message: 'Stop outcome not confirmed · session changed. Refresh canonical history.' } });
        if (nav.connection.observation?.sessionChanged && this.state.descriptor) this.update({ descriptor: { ...this.state.descriptor, bindingValid: false }, message: 'Outcome not confirmed · session changed. Inspect canonical history; the old Send binding cannot be reused.' });
      }
    });
  };
  dispose = () => { this.unsubscribe?.(); this.unsubscribe = null; this.readinessVersion++; };
  prepareCheckRequest = () => {
    const draft = this.navigation.getSnapshot().draft;
    const request = 'Request a new CHECK using an existing approved CHECK profile for the current Project. Report the recorded result and limitations.';
    this.navigation.setDraft(draft ? `${draft}\n\n${request}` : request);
    this.focusComposer();
  };
  focusComposer = () => this.update({ focusRevision: this.state.focusRevision + 1 });
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = () => this.state;
  private update(patch: Partial<TaskState>) { this.state = { ...this.state, ...patch }; this.listeners.forEach(listener => listener()); }
  async refreshReadiness() {
    const version = ++this.readinessVersion; this.update({ readiness: null, readinessLoading: true });
    try { const readiness = await this.readinessSource.read(); if (version === this.readinessVersion) this.update({ readiness, readinessLoading: false }); }
    catch { if (version === this.readinessVersion) this.update({ readiness: { eligible: false, selection: null, model: null, reason: 'Model status unavailable. Refresh readiness.' }, readinessLoading: false }); }
  }
  sendReason(): string | null { return this.admissionReason(false); }
  continueReason(): string | null { return this.admissionReason(true); }
  private admissionReason(continuation: boolean): string | null {
    const nav = this.navigation.getSnapshot(), project = selectedWorkspace(nav);
    if (!nav.draft.trim()) return 'Enter a request.';
    const limit = requestLimitReason(nav.draft); if (limit) return limit;
    if (this.state.phase === 'pending' || this.state.stop.phase === 'pending' || nav.actionBusy) return 'An explicit action is pending.';
    if (this.state.phase === 'uncertain') return 'Outcome not confirmed. Recover the same Send first.';
    if (nav.connection.status !== 'online' || !nav.connection.observation?.serviceAdmissionOpen) return 'Backend offline or lifecycle unavailable.';
    if (!nav.selection.workspaceId) return continuation ? 'Choose a Project and recorded task first.' : null; // Local Project-required flow; no admission.
    const ownerReason = this.ownerActionSource(); if (ownerReason) return ownerReason;
    if (!project || nav.workspaces.stale || project.workState !== 'available') return 'Project unavailable, blocked, isolated or stale.';
    if (!project.grantIds.length || project.authorityState !== 'active') return 'No existing Project grants available for admission.';
    if (this.state.readinessLoading) return 'Checking model readiness…';
    if (!this.state.readiness?.eligible || !this.state.readiness.selection) return this.state.readiness?.reason ?? 'Coding model readiness unavailable.';
    if (continuation && !nav.selection.threadId) return 'Select the latest recorded task first.';
    if (nav.selection.threadId) {
      const thread = nav.threads.items.find(t => t.id === nav.selection.threadId);
      if (!thread || nav.threads.stale) return 'Refresh this thread before Send.';
      if (thread.turnCount > 0) {
        const detail = nav.detail.value;
        if (!detail || nav.detail.stale || nav.detail.loading || detail.executionId !== thread.lastExecutionId || detail.scopeBlocked || detail.workspaceIsolated || detail.recovery.requiresOwnerReview || detail.recovery.checkBlocked) return 'Refresh the latest task and resolve its Project/recovery prerequisites.';
        if (continuation) {
          if (detail.threadRevision !== thread.revision) return 'Refresh the thread and task revision before Continue.';
          if (detail.outcome === 'completed') return 'Completed tasks use normal follow-up Send.';
          if (!(detail.phase === 'terminal' && detail.publicationAcknowledged || detail.historyInert)) return 'Continue requires acknowledged terminal or verified inert history.';
          if (detail.pendingAccess) {
            const access = detail.pendingAccess as Record<string, unknown>;
            if (!['accepted', 'declined'].includes(String(access.state)) || access.acknowledged !== true || access.acknowledgementPending !== false || access.completionPending !== false) return 'Resolve and acknowledge the recorded ACCESS decision before Continue.';
          }
        } else if (detail.phase !== 'terminal' || detail.outcome !== 'completed' || !detail.publicationAcknowledged || detail.pendingAccess) return 'Only the latest completed, acknowledged task permits a follow-up.';
      } else if (continuation) return 'An empty thread has no task to Continue.';
    }
    const evidence = this.evidenceSource();
    if (evidence.reason) return evidence.reason;
    if (evidence.ids.length > 64 || new Set(evidence.ids).size !== evidence.ids.length) return 'Select at most 64 distinct verified evidence records.';
    return null;
  }
  private originBound(descriptor: SendDescriptor): boolean {
    const nav = this.navigation.getSnapshot(), project = selectedWorkspace(nav);
    return descriptor.bindingValid && this.state.descriptor?.bindingValid !== false && nav.connection.status === 'online' && !!nav.connection.observation?.serviceAdmissionOpen && nav.selection.workspaceId === descriptor.workspaceId && project?.rootBinding === descriptor.rootBinding && project.workState === 'available' && !nav.workspaces.stale;
  }
  private bound(descriptor: SendDescriptor): boolean { return this.originBound(descriptor) && this.navigation.getAdmissionContext() === descriptor.context; }
  send() { return this.begin('submit'); }
  continue(expectedExecutionId = this.navigation.getSnapshot().selection.executionId) {
    if (!expectedExecutionId || this.navigation.getSnapshot().selection.executionId !== expectedExecutionId) return Promise.resolve();
    return this.begin('continue');
  }
  private async begin(action: 'submit' | 'continue') {
    this.attach();
    if (action === 'continue' ? this.continueReason() : this.sendReason()) return;
    const nav = this.navigation.getSnapshot();
    if (!nav.selection.workspaceId) { this.update({ phase: 'needs-project', message: 'Choose or open a Project to send. Your draft is preserved.' }); return; }
    const project = selectedWorkspace(nav)!;
    const thread = nav.threads.items.find(t => t.id === nav.selection.threadId);
    const body: SubmitBody = { threadId: thread?.id ?? this.threadId(), expectedRevision: thread?.revision ?? 0, idempotencyId: this.sendId(), requestText: nav.draft, selection: structuredClone(this.state.readiness!.selection!), grantIds: [...project.grantIds].slice(0, 8), priorEvidenceIds: [...this.evidenceSource().ids], previousExecutionId: thread?.turnCount ? nav.detail.value!.executionId : null };
    const descriptor: SendDescriptor = { action, workspaceId: project.id, rootBinding: project.rootBinding, body, stage: thread ? 'submit' : 'thread', bindingValid: true, executionId: null, context: this.navigation.getAdmissionContext() };
    this.update({ phase: 'pending', descriptor, message: 'Admission pending · local request not yet verified.' });
    await this.perform(descriptor);
  }
  async retrySameAction() {
    let descriptor = this.state.descriptor;
    if (this.state.phase !== 'uncertain' || !descriptor || !this.originBound(descriptor) || !this.readyFor(descriptor)) return;
    descriptor = { ...descriptor, context: this.navigation.getAdmissionContext() };
    this.update({ descriptor, phase: 'pending', message: 'Retrying the same explicit action with its original identity.' });
    await this.perform(descriptor);
  }
  retryReason(): string | null { const d = this.state.descriptor; return !d || !this.originBound(d) ? 'Send context or session changed. Inspect the original canonical history.' : !this.readyFor(d) ? 'The original model selection is not currently eligible.' : null; }
  canRetry(): boolean { const d = this.state.descriptor; return this.state.phase === 'uncertain' && !!d && this.originBound(d) && this.readyFor(d); }
  private readyFor(descriptor: SendDescriptor): boolean {
    return !this.state.readinessLoading && !!this.state.readiness?.eligible && JSON.stringify(this.state.readiness.selection) === JSON.stringify(descriptor.body.selection);
  }
  private async selectOwnThread(descriptor: SendDescriptor): Promise<SendDescriptor> {
    if (!this.bound(descriptor)) throw new Error('Binding changed');
    const reading = this.navigation.selectThread(descriptor.body.threadId);
    descriptor = { ...descriptor, context: this.navigation.getAdmissionContext() }; this.update({ descriptor });
    await reading;
    if (!this.bound(descriptor) || this.navigation.getSnapshot().selection.threadId !== descriptor.body.threadId) throw new Error('Binding changed');
    return descriptor;
  }
  private async perform(descriptor: SendDescriptor) {
    try {
      if (!this.bound(descriptor)) throw new Error('Binding changed');
      if (descriptor.stage === 'thread') {
        const result = await this.product.createThread(descriptor.workspaceId, descriptor.body.threadId);
        if (result.workspaceId !== descriptor.workspaceId || result.threadId !== descriptor.body.threadId || result.revision !== 0) throw new Error('Thread receipt unavailable');
        descriptor = { ...descriptor, stage: 'submit', bindingValid: descriptor.bindingValid && this.state.descriptor?.bindingValid !== false }; this.update({ descriptor });
        if (!this.bound(descriptor)) throw new Error('Binding changed');
        await this.navigation.loadThreads();
        while (this.bound(descriptor) && !this.navigation.getSnapshot().threads.items.some(t => t.id === descriptor.body.threadId) && this.navigation.getSnapshot().threads.nextCursor && !this.navigation.getSnapshot().threads.loading && !this.navigation.getSnapshot().threads.stale && !this.navigation.getSnapshot().threads.error) await this.navigation.loadThreads(true);
        if (!this.bound(descriptor)) throw new Error('Binding changed');
        descriptor = await this.selectOwnThread(descriptor);
      }
      if (this.bound(descriptor) && this.navigation.getSnapshot().selection.threadId !== descriptor.body.threadId && this.navigation.getSnapshot().threads.items.some(t => t.id === descriptor.body.threadId)) descriptor = await this.selectOwnThread(descriptor);
      if (!this.bound(descriptor) || !this.readyFor(descriptor) || this.navigation.getSnapshot().selection.threadId !== descriptor.body.threadId) throw new Error('Binding or readiness changed');
      const executionId = await (descriptor.action === 'continue' ? this.caller.continue(descriptor.body) : this.caller.submit(descriptor.body));
      descriptor = { ...descriptor, executionId, bindingValid: descriptor.bindingValid && this.state.descriptor?.bindingValid !== false }; this.update({ descriptor, phase: 'admitted', message: 'Admission receipt confirmed. Reading the canonical request and public state.' });
      if (this.bound(descriptor) && this.navigation.getSnapshot().draft === descriptor.body.requestText) this.navigation.setDraft('');
      await this.refreshCanonical();
    } catch (error) {
      const definite = error instanceof CallerRefusal && error.definite;
      descriptor = { ...descriptor, bindingValid: descriptor.bindingValid && this.state.descriptor?.bindingValid !== false };
      this.update({ descriptor, phase: definite ? 'refused' : 'uncertain', message: definite ? error.message : 'Outcome not confirmed. Refresh canonical history or explicitly retry this same action; no request has been automatically reposted.' });
      if (!definite) await this.refreshCanonical();
    }
  }
  stopTarget(): StopTarget | null {
    const nav = this.navigation.getSnapshot(), value = nav.detail.value;
    if (nav.connection.status !== 'online' || nav.detail.stale || nav.detail.loading || !value?.live || value.executionId !== nav.selection.executionId || value.threadId !== nav.selection.threadId || value.stopTarget?.executionId !== value.executionId) return null;
    return value.stopTarget;
  }
  async stop(expectedTarget: StopTarget | null = this.stopTarget()) {
    this.attach(); const target = this.stopTarget();
    if (!target || !expectedTarget || (target.executionId !== expectedTarget.executionId || target.sessionId !== expectedTarget.sessionId || target.incarnation !== expectedTarget.incarnation) || this.state.stop.phase === 'pending') return;
    const context = this.navigation.getAdmissionContext();
    this.update({ stop: { phase: 'pending', target: { ...target }, context, bindingValid: true, message: 'Stop requested · awaiting authoritative state.' } });
    let receipt = false;
    try { await this.product.stop(target); receipt = true; } catch { /* A lost reply cannot establish stopped state. */ }
    const current = () => this.navigation.getAdmissionContext() === context && this.navigation.getSnapshot().selection.executionId === target.executionId && this.state.stop.bindingValid;
    if (current()) await this.navigation.selectExecution(target.executionId);
    const value = current() ? this.navigation.getSnapshot().detail : null;
    const stopped = value && !value.stale && value.value?.outcome === 'stopped' && value.value.publicationAcknowledged;
    this.update({ stop: { ...this.state.stop, phase: stopped || receipt ? 'confirmed' : 'uncertain', message: stopped ? 'Stop confirmed by canonical task state.' : receipt ? 'Stop request returned. See the verified task state.' : 'Outcome not confirmed · Stop reply unavailable. Refresh canonical state; no Stop has been automatically retried.' } });
  }
  async refreshCanonical() {
    let descriptor = this.state.descriptor; if (!descriptor || !this.bound(descriptor)) return;
    await this.navigation.loadThreads();
    if (!this.bound(descriptor)) return;
    if (this.navigation.getSnapshot().selection.threadId !== descriptor.body.threadId) {
      if (!this.navigation.getSnapshot().threads.items.some(t => t.id === descriptor!.body.threadId)) return;
      try { descriptor = await this.selectOwnThread(descriptor); } catch { return; }
    }
    else await this.navigation.loadHistory();
    // P3 has no idempotency key. Equal request text is never exact-action proof.
    if (descriptor.executionId && this.bound(descriptor) && this.navigation.getSnapshot().selection.threadId === descriptor.body.threadId) {
      const reading = this.navigation.selectExecution(descriptor.executionId);
      descriptor = { ...descriptor, context: this.navigation.getAdmissionContext() }; this.update({ descriptor });
      await reading;
      const detail = this.navigation.getSnapshot().detail;
      if (this.bound(descriptor) && detail.value?.executionId === descriptor.executionId && !detail.stale) this.update({ message: 'Request admitted · canonical conversation verified.' });
    }
  }
}
