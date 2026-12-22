import {PROMPT_FILTER_BLOCKED,PROMPT_FILTER_COPY} from '../../../shared/contracts/promptFilterFeedback';
import {currentResearchDocuments} from '../../../shared/contracts/documentResearch';
import { generatedDocumentFormat } from '../../../shared/contracts/generatedDocument';
import { CHAT_DOCUMENT_LIMITS, attachmentTransport, selectDocuments, validateCurrentDocuments } from '../../../shared/contracts/chatAttachments';
import type { ContextMetrics } from '../../../shared/contracts/context';
import type { ChatRequestSnapshot } from '../../../shared/contracts/chatRequest';
import { createPublicPreviewGate, type PublicPreview } from '../../../shared/contracts/publicPreview';
import { boundedJsonRead } from './boundedJsonRead';
import { conversationDurability } from './conversationApi';
import type { ConversationDurability, WorkspacePayload } from './conversationDurability';
import { ownChatDestination, releaseChatDestination, type ChatRequestOrigin } from './chatRequestOwnership';
import { useZeroOS } from './store';
import { conversationShouldPersist } from './store/shared';
import { holdSelectionRefresh, mergeNewChatDraft } from './store/conversationSlice';
import { studioContentLease } from './studioAccess';
import { conversationEffectivelyActive } from './conversationLifecycle';
import { conversationInExperience } from '../../../shared/contracts/conversationExperience';
import type { Attachment, ImageDimensions, Capability, ChatMessage, Conversation } from './types';
import { CHAT_STREAM_POLL_MS } from './liveTypingPacer';
import { PRODUCT05_COPY, reduceProduct05Chat, initialProduct05ChatState, type Product05ChatAction, type Product05ChatState } from './product05ChatState';
export type { ChatReply } from '../../../shared/contracts/chatRequest';

export type ChatTerminalPresentation = {
  readonly origin: ChatRequestOrigin;
  readonly status: Exclude<ChatRequestSnapshot['status'], 'admitting' | 'running'>;
  readonly sequence: number;
};

const API = 'http://127.0.0.1:8787';
const KEY = 'zeroos-active-chat-request';
const RECENT_VIEWS = 64;
// Match the requested output, not an image mentioned in a question or description.
function inferImageRequest(text: string): boolean {
  const body = text.trim();
  const command = /^(?:(?:please|hey zeroos)[,\s]+)?(?:(?:can|could|would) you\s+)?(?:please[,\s]+)?(?:generate|make|create)\s+/i.exec(body);
  if (!command || generatedDocumentFormat(body)) return false;
  // Keep aspect ratios such as 16:9 in the target. Ignore clauses describing it.
  const description = /[,;!?\r\n]|(?<!\d)[.:]|\s(?:of|for|about|with|from|in|on|using|showing|depicting|resembling|featuring|describing|explaining|containing|that|where|based on)\s/i;
  const [target] = body.slice(command[0].length).split(description, 1);
  return /\bimages?$/i.test(target.trim());
}
type Destination = Pick<ChatRequestOrigin, 'access' | 'conversationId'>;
type SavedRequest = { origin: ChatRequestOrigin; sessionId?: string };
const destinationKey = ({ access, conversationId }: Destination) => JSON.stringify([access, conversationId]);
type View = { readonly terminal: ChatTerminalPresentation | null; active: ChatRequestOrigin | null; cancelling: boolean; stopAvailable: boolean; modelWorking: boolean; notice: string; noticeOrigin?: ChatRequestOrigin | null;
  preview: PublicPreview | null; previewStale: boolean;
  context: { origin: ChatRequestOrigin; metrics: ContextMetrics } | null;
  /** PRODUCT-05C presentation state. Observes request decisions; never drives them. */
  readonly chat05: Product05ChatState };
type Request = { origin: ChatRequestOrigin; conversation: Conversation; completed: boolean;
  postPending: boolean; historicalTerminal?: boolean; sessionId?: string; previewGate: ReturnType<typeof createPublicPreviewGate>;
  imageCapabilitySelectionVersion?: number;
  observer?: AbortController; workspaceRead?: AbortController; settled: Promise<void>; resolveSettled: () => void;
  end: () => void; cancellation?: Promise<void>; done?: Promise<void> };
type Dependencies = {
  store: Pick<typeof useZeroOS, 'getState' | 'setState' | 'subscribe'>; durability: ConversationDurability;
  fetch: typeof fetch; storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>; pollMs?: number;
  readTimeoutMs?: number;
  /** web-stream-1121: the read cadence while a Chat reply is running (its text types live); never slower than pollMs. */
  streamPollMs?: number;
};

/** Each fresh page constructs a new client. Only the server owns generation. */
export function createChatRequestClient({ store, durability, fetch: requestFetch, storage, pollMs = 750, readTimeoutMs = 8000, streamPollMs = CHAT_STREAM_POLL_MS }: Dependencies) {
  const active = new Map<string, Request>();
  let terminalSequence = 0;
  const owns = (request: Request) => active.get(destinationKey(request.origin)) === request;
  const currentDestination = (): Destination => {
    const { access, currentId } = store.getState();
    return { access, conversationId: currentId };
  };
  let recovering: Promise<void> | undefined;
  let preparing: AbortController | undefined;
  let recoveryRead: AbortController | undefined;
  let sessionId: string | undefined;
  let observationEnabled = true;
  let observationGeneration = 0;
  const emptyView: View = { terminal: null, active: null, cancelling: false, stopAvailable: false, modelWorking: false, notice: '', context: null, preview: null, previewStale: false, chat05: initialProduct05ChatState };
  const views = new Map<string, View>();
  const restoredPreviewRevisions = new Map<Destination["access"], number>();
  let latestView = emptyView;
  const listeners = new Set<() => void>();
  const viewFor = (destination: Destination) => views.get(destinationKey(destination)) ?? emptyView;
  const chatRequestView = {
    get: () => latestView,
    forConversation: (access: Destination['access'], conversationId: string) => viewFor({ access, conversationId }),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  function publish(patch: Partial<View>, destination: Destination = currentDestination()) {
    const key = destinationKey(destination);
    const previous = viewFor(destination);
    const next = { ...previous, ...(Object.hasOwn(patch, 'notice') ? { noticeOrigin: previous.active } : {}), ...patch };
    views.delete(key);
    views.set(key, next);
    for (const first of views.keys()) {
      if (views.size <= RECENT_VIEWS) break;
      if (!active.has(first) && first !== key) views.delete(first);
    }
    latestView = next;
    listeners.forEach(listener => listener());
  }
  function dispatch05(action: Product05ChatAction) {
    const destination = 'origin' in action ? action.origin : currentDestination();
    const { chat05 } = viewFor(destination);
    const next = reduceProduct05Chat(chat05, action);
    if (next !== chat05) publish({ chat05: next }, destination);
  }
  const accepting = (snapshot: ChatRequestSnapshot | undefined) => snapshot?.status === 'admitting' || snapshot?.status === 'running';
  function storedRequests(): SavedRequest[] {
    const raw = storage?.getItem(KEY);
    if (!raw) return [];
    const stored = JSON.parse(raw) as SavedRequest | SavedRequest[];
    return Array.isArray(stored) ? stored : [stored];
  }
  function updateStoredRequests(origin: ChatRequestOrigin, keep: boolean) {
    const entries = storedRequests().filter(entry => entry.origin?.id !== origin.id);
    if (keep) entries.push({ origin, sessionId });
    if (!entries.length) storage?.removeItem(KEY);
    else storage?.setItem(KEY, JSON.stringify(entries.length === 1 ? entries[0] : entries));
  }
  function remember(origin: ChatRequestOrigin) {
    try { updateStoredRequests(origin, true); } catch { publish({ notice: 'Request lookup could not be retained in this page. The server still owns accepted work.' }, origin); }
  }
  function forget(origin: ChatRequestOrigin) {
    try { updateStoredRequests(origin, false); } catch { /* Server identity remains authoritative. */ }
  }
  function finish(request: Request, terminalStatus?: ChatTerminalPresentation['status']) {
    if (!owns(request)) return;
    request.observer?.abort(); request.workspaceRead?.abort(); request.previewGate.seal(); request.resolveSettled();
    request.end(); releaseChatDestination(request.origin); active.delete(destinationKey(request.origin));
    forget(request.origin);
    store.setState({ sending: active.size > 0 });
    publish({ active: null, cancelling: false, stopAvailable: false, modelWorking: false, preview: null, previewStale: false,
      ...(terminalStatus && !request.historicalTerminal ? { terminal: Object.freeze({ origin: request.origin, status: terminalStatus, sequence: ++terminalSequence }) } : {}) }, request.origin);
  }
  async function json<T>(path: string, body?: unknown): Promise<T> {
    const response = await requestFetch(API + path, { method: body === undefined ? 'GET' : 'POST', credentials: 'include', cache: 'no-store',
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
    const value = await response.json();
    if (!response.ok || value?.ok === false) throw Object.assign(new Error(value?.error?.message ?? 'Request could not be confirmed.'), { status: response.status });
    return value as T;
  }
  async function workspace(access: ChatRequestOrigin['access'], signal?: AbortSignal): Promise<WorkspacePayload> {
    const {response,body}=await boundedJsonRead<{ok?:boolean;data:{workspace:WorkspacePayload};error?:{message?:string}}>(
      API+`/conversations?access=${access}`,{credentials:'include',cache:'no-store'},
      {signal,timeoutMs:readTimeoutMs},'Canonical conversation read',requestFetch);
    if(!response.ok||body?.ok===false)throw Object.assign(new Error(body?.error?.message??'Canonical conversation could not be loaded.'),{status:response.status});
    return body.data.workspace;
  }
  function applyRemote(access: ChatRequestOrigin['access'], remote: WorkspacePayload, restoring = false,
    beforePublish?: (conversations: Conversation[]) => void) {
    const state = store.getState();
    const local = state.access === access ? state : state.workspaces[access];
    const drafts = local.conversations.filter(c => !conversationShouldPersist(c) && !remote.conversations.some(r => r.id === c.id));
    const merged = [...drafts, ...remote.conversations];
    const { conversations, currentId } = restoring ? mergeNewChatDraft(access, remote, local, true)
      : { conversations: merged, currentId: local.currentId === '' || merged.some(c => c.id === local.currentId) ? local.currentId : remote.currentId };
    beforePublish?.(conversations);
    store.setState({ workspaces: { ...state.workspaces, [access]: { conversations, currentId } },
      ...(state.access === access ? { conversations, currentId } : {}) });
  }
  function showRestoredWorkspace(access: Destination['access'], remote: WorkspacePayload, restoring = false) {
    // These views intentionally do not change the frozen recovery baseline.
    // Hold their presentation frontier separately during this observation.
    if (remote.revision < (restoredPreviewRevisions.get(access) ?? 0)) return;
    restoredPreviewRevisions.set(access, remote.revision);
    applyRemote(access, remote, restoring);
  }
  function retainReply(request: Request, assistant: NonNullable<ChatRequestSnapshot['assistant']>, message: string, locked: boolean) {
    const { origin } = request;
    const recoveryState = durability.get(origin.access);
    if (recoveryState.restored && recoveryState.sparseCandidate) {
      const question = request.conversation.messages.find(m => m.id === origin.userMessageId && m.role === 'user');
      const retained = question && durability.retainSparseReply(origin, request.conversation, question,
        { ...assistant, capability: origin.capability });
      publish({ notice: retained ? message
        : 'The reply could not be added to browser recovery. Export the existing recovery copy before loading the server version.' }, origin);
      return;
    }
    const state = store.getState();
    const local = durability.get(origin.access).restored && durability.get(origin.access).candidate
      ? durability.get(origin.access).candidate! : state.access === origin.access ? state : state.workspaces[origin.access];
    const target = local.conversations.find(c => c.id === origin.conversationId);
    const answer = { ...assistant, capability: origin.capability } satisfies ChatMessage;
    const present = target?.messages.some(m => m.id === origin.userMessageId && m.role === 'user');
    const source = present ? target! : target
      ? { ...target, messages: [...target.messages, ...request.conversation.messages.filter(m => !target.messages.some(local => local.id === m.id))] }
      : request.conversation;
    const recovered = { ...source, messages: source.messages.some(m => m.id === answer.id) ? source.messages : [...source.messages, answer] };
    const conversations = present ? local.conversations.map(c => c === target ? recovered : c)
      : [...local.conversations.filter(c => c.id !== origin.conversationId), recovered];
    if (present && !durability.get(origin.access).restored) store.setState({ workspaces: { ...state.workspaces, [origin.access]: { conversations, currentId: local.currentId } },
      ...(state.access === origin.access ? { conversations } : {}) });
    if (locked || !present) durability.retainUndeliverable(origin.access, conversations, local.currentId);
    else if (durability.get(origin.access).candidate) durability.retain(origin.access, conversations, local.currentId);
    publish({ notice: message }, origin);
  }
  async function completeChatRequest(origin: ChatRequestOrigin, snapshot: ChatRequestSnapshot): Promise<boolean> {
    const request = active.get(destinationKey(origin));
    const generation = observationGeneration;
    if (!observationEnabled || !request || request.origin !== origin || request.completed || snapshot.origin?.id !== origin.id
      || snapshot.origin.access !== origin.access || snapshot.origin.conversationId !== origin.conversationId
      || snapshot.origin.userMessageId !== origin.userMessageId || snapshot.status === 'admitting' || snapshot.status === 'running') return false;
    if (snapshot.origin.mode !== origin.mode || snapshot.origin.capability !== origin.capability) return false;
    request.completed = true;
    const canonicalRead=new AbortController(); request.workspaceRead=canonicalRead;
    publish({ stopAvailable: false, modelWorking: false }, origin);
    try {
      await durability.settle(origin.access);
      const remote = await workspace(origin.access, canonicalRead.signal);
      // A different chat can start saving while this canonical read is in flight.
      // Let that acknowledgement establish its revision before assessing this reply.
      await durability.settle(origin.access);
      const staleWorkspace = remote.revision < (durability.get(origin.access).revision ?? 0);
      if (!owns(request) || !observationEnabled || generation !== observationGeneration
        || (staleWorkspace && snapshot.assistant)) {
        request.completed = false;
        return false; // Verify an assistant-bearing reply against a fresh canonical read.
      }
      // An exact terminal refusal may have no assistant by design, for example
      // after a data root changes. Settle it without adopting the older workspace.
      const state = store.getState();
      const local = state.access === origin.access ? state : state.workspaces[origin.access];
      const hasTurn = local.conversations.some(c => c.id === origin.conversationId && c.messages.some(m => m.id === origin.userMessageId));
      if (snapshot.status === 'save_failed') {
        if (snapshot.assistant) retainReply(request, { ...snapshot.assistant, completionReason: undefined }, `${PRODUCT05_COPY.saveFailed} Export the recovery copy.`, true);
        durability.fail(origin.access, new Error(PRODUCT05_COPY.saveFailed));
      } else if (snapshot.assistant && !hasTurn) {
        retainReply(request, snapshot.assistant, 'The local reply destination is missing. Export the retained question and reply before loading the server version.', true);
      } else if (!staleWorkspace && durability.get(origin.access).restored) {
        showRestoredWorkspace(origin.access, remote);
        publish({ notice: 'The server transcript is shown. The previous page recovery copy remains locked and exportable.' }, origin);
      } else if (!staleWorkspace && durability.acceptGeneration(origin.access, remote, () => applyRemote(origin.access, remote))) {
        // Canonical bytes were adopted before durability released admission.
      } else if (snapshot.assistant) {
        // The only inserted row is the server-published ID and bytes. Never
        // queue a competing browser reply save or advance a conflicted revision.
        const canonical = remote.conversations.find(c => c.id === origin.conversationId)?.messages.find(m => m.id === snapshot.assistant!.id);
        const alreadyPresent = local.conversations.find(c => c.id === origin.conversationId)?.messages.some(m => m.id === canonical?.id);
        if (canonical && !alreadyPresent) retainReply(request, { ...canonical, role: 'assistant' }, 'The reply is saved on the server. Local edits/recovery are retained separately.', false);
      }
      if (snapshot.status === 'failed' && snapshot.result?.code === PROMPT_FILTER_BLOCKED) publish({notice:PROMPT_FILTER_COPY}, origin);
      if (snapshot.status === 'cancelled' || snapshot.status === 'interrupted') publish({ notice: '' }, origin);
      if (snapshot.result?.context) publish({ context: { origin, metrics: snapshot.result.context } }, origin);
      const current = store.getState();
      if (origin.mode === 'image' && snapshot.status === 'completed' && snapshot.assistant?.assetId
        && request.imageCapabilitySelectionVersion !== undefined
        && current.access === origin.access
        && current.capability === 'image' && current.capabilitySelectionVersion === request.imageCapabilitySelectionVersion) {
        store.setState({ capability: current.reasoningChats[current.currentId] ? 'reasoning' : 'auto' });
      }
      dispatch05({ type: 'REQUEST_SETTLED', origin, snapshot, historical: request.historicalTerminal === true });
      finish(request, snapshot.status);
      return true;
    } catch (error) {
      if (!owns(request) || !observationEnabled || generation !== observationGeneration) { request.completed = false; return false; }
      request.completed = false;
      dispatch05({ type: 'CONNECTION_LOST', origin });
      publish({ stopAvailable: false, notice: error instanceof Error ? error.message : 'Canonical reply could not be loaded. Reconnecting…' }, origin);
      return false;
    } finally { if(request.workspaceRead===canonicalRead)request.workspaceRead=undefined; }
  }
  async function lookup(id?: string, signal?: AbortSignal) {
    const { response, body } = await boundedJsonRead<{ requests: ChatRequestSnapshot[]; unknown?: boolean; sessionId: string; ok?: boolean }>(
      API + `/ai-runtime/requests${id ? `?requestId=${encodeURIComponent(id)}` : ''}`,
      { credentials: 'include', cache: 'no-store' }, { signal, timeoutMs: readTimeoutMs }, 'Request observation', requestFetch);
    if (!response.ok || body.ok === false || !Array.isArray(body.requests) || typeof body.sessionId !== 'string') throw new Error('Request observation unavailable.');
    return body;
  }
  async function follow(request: Request, controller: AbortController) {
    const { origin } = request;
    while (owns(request) && !controller.signal.aborted) {
      // web-stream-1121: a running Chat reply is read every streamPollMs, so its text reaches the pacer in small pieces.
      let streaming = false;
      try {
        const state = await lookup(request.origin.id, controller.signal);
        if (!owns(request) || controller.signal.aborted) return;
        if (request.sessionId && state.sessionId !== request.sessionId) {
          sessionId = state.sessionId;
          dispatch05({ type: 'REQUEST_ENDED', origin: request.origin, reason: 'session_ended' });
          publish({ notice: 'The Supervisor session ended. Interrupted generation was not replayed.' }, origin); finish(request); return;
        }
        sessionId = state.sessionId;
        const snapshot = state.requests.find(r => r.origin.id === request.origin.id && r.origin.access === request.origin.access
          && r.origin.conversationId === request.origin.conversationId && r.origin.userMessageId === request.origin.userMessageId
          && r.origin.mode === request.origin.mode && r.origin.capability === request.origin.capability);
        // Decoration follows an exact server observation, never local attach/POST preparation.
        const modelWorking = !request.completed && snapshot?.status === 'running' && snapshot.phase !== 'waiting';
        // fix-b69188 (4/6): a Chat reply is also read at the stream cadence until it is seen running (not yet listed while
        // its POST registers, or admitting), so Stop and the first typed words are not held back by a 750 ms read.
        streaming = request.origin.mode === 'chat' && !request.completed
          && (modelWorking || snapshot?.status === 'admitting' || (!snapshot && request.postPending));
        if (modelWorking !== viewFor(origin).modelWorking) publish({ modelWorking }, origin);
        if (snapshot) {
          if (!request.completed && accepting(snapshot)) dispatch05({ type: 'SNAPSHOT_OBSERVED', origin: request.origin, snapshot });
          // fix-b69188 (4): Stop follows every observation while the reply runs (it was set from the first read only, so a
          // reply first seen in another state never offered a working Stop).
          if (!request.sessionId) { request.sessionId = state.sessionId; remember(request.origin); }
          const stoppable = !request.completed && ['admitting', 'running'].includes(snapshot.status);
          if (stoppable !== viewFor(origin).stopAvailable) publish({ stopAvailable: stoppable }, origin);
          if (snapshot.cancellationRequested && !viewFor(origin).cancelling) publish({ cancelling: true }, origin);
          if (viewFor(origin).previewStale) publish({ previewStale: false, notice: '' }, origin);
          if (!request.completed && !viewFor(origin).cancelling && ['chat', 'reasoning'].includes(request.origin.mode)
            && ['admitting', 'running'].includes(snapshot.status) && snapshot.preview) {
            const preview = request.previewGate.accept(snapshot.preview);
            if (preview) publish({ preview, previewStale: false }, origin);
          }
        }
        if (snapshot && await completeChatRequest(request.origin, snapshot)) return;
        if (!snapshot && !request.postPending) {
          await json('/ai-runtime/cancel', { requestId: request.origin.id, sessionId: request.sessionId ?? state.sessionId });
          const fenced = await lookup(request.origin.id, controller.signal);
          if (!owns(request) || controller.signal.aborted) return;
          if (!fenced.requests.some(r => r.origin.id === request.origin.id)) {
            dispatch05({ type: 'REQUEST_ENDED', origin: request.origin, reason: 'not_admitted' });
            publish({ notice: 'Request admission was not confirmed. That identity was cancelled; no generation was replayed.' }, origin); finish(request); return;
          }
        }
      } catch {
        if (!owns(request) || controller.signal.aborted) return;
        dispatch05({ type: 'CONNECTION_LOST', origin: request.origin });
        // web-stream-1121: one line whether or not text was typed; the typed text stays as it was, with no label.
        publish({ modelWorking: false, previewStale: true, notice: 'Request connection lost. Completion is unconfirmed; rejoining the same request…' }, origin);
      }
      if (owns(request) && !controller.signal.aborted) await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); controller.signal.removeEventListener('abort', done); resolve(); };
        const timer = setTimeout(done, streaming ? Math.min(pollMs, streamPollMs) : pollMs); controller.signal.addEventListener('abort', done, { once: true });
      });
    }
  }
  function observe(request: Request) {
    request.observer?.abort();
    if (!observationEnabled) return;
    const controller = new AbortController(); request.observer = controller;
    void follow(request, controller);
  }
  function setObservationEnabled(enabled: boolean) {
    if (!enabled) { observationGeneration++; restoredPreviewRevisions.clear(); }
    observationEnabled = enabled;
    for (const request of active.values()) {
      if (enabled) observe(request);
      else {
        if (viewFor(request.origin).modelWorking) publish({ modelWorking: false }, request.origin);
        request.observer?.abort(); request.workspaceRead?.abort();
      }
    }
    if (!enabled) { recoveryRead?.abort(); preparing?.abort(); }
    else if (!recovering) void recoverChatRequest().catch(() => undefined);
  }
  function attach(origin: ChatRequestOrigin, conversation: Conversation, end: () => void, postPending = false,
    imageCapabilitySelectionVersion?: number) {
    let resolveSettled!: () => void;
    const settled = new Promise<void>(resolve => { resolveSettled = resolve; });
    const request: Request = { origin, conversation, completed: false, end, postPending, sessionId, imageCapabilitySelectionVersion,
      previewGate: createPublicPreviewGate(), settled, resolveSettled };
    active.set(destinationKey(origin), request); ownChatDestination(origin); store.setState({ sending: true });
    dispatch05({ type: 'SEND_STARTED', origin });
    publish({ active: origin, cancelling: false, stopAvailable: Boolean(sessionId), modelWorking: false, context: null, notice: '', preview: null, previewStale: false }, origin); remember(origin);
    return request;
  }
  function recoverChatRequest(): Promise<void> {
    if (!observationEnabled || preparing) return Promise.resolve();
    if (recovering) return recovering;
    const controller = new AbortController(); recoveryRead = controller;
    const run = (async () => {
      let entries: SavedRequest[] = [];
      try { entries = storedRequests(); } catch { publish({ notice: 'Previous request lookup could not be read. No generation was replayed.' }); }
      if (!entries.length && !active.size) await recover(undefined);
      else for (const saved of entries) {
        if (controller.signal.aborted) break;
        if (!saved?.origin || active.has(destinationKey(saved.origin))) continue;
        await recover(saved);
      }
    })();
    async function recover(saved: SavedRequest | undefined) {
      const state = await lookup(saved?.origin?.id, controller.signal);
      if (controller.signal.aborted) return;
      const previousSession = saved?.sessionId;
      sessionId = state.sessionId;
      if (saved && previousSession && previousSession !== sessionId) {
        publish({ preview: null, notice: 'The previous generation is unavailable in this Supervisor session. It was not replayed.' }, saved.origin);
        forget(saved.origin); return;
      }
      const current = store.getState();
      let snapshot = saved?.origin ? state.requests.find(r => r.origin.id === saved.origin.id)
        : state.requests.find(r => r.origin.access === current.access && r.origin.conversationId === current.currentId
          && ['admitting', 'running'].includes(r.status));
      if (!snapshot && !saved) return;
      if (!snapshot && saved) {
        await json('/ai-runtime/cancel', { requestId: saved.origin.id, sessionId: state.sessionId });
        snapshot = (await lookup(saved.origin.id, controller.signal)).requests.find(r => r.origin.id === saved!.origin.id);
        if (controller.signal.aborted) return;
        if (!snapshot) {
          publish({ notice: 'Request admission was not confirmed. That identity was cancelled; no generation was replayed.' }, saved.origin);
          forget(saved.origin); return;
        }
      }
      const origin = Object.freeze(snapshot?.origin ?? saved!.origin);
      if (active.has(destinationKey(origin))) return;
      const remote = await workspace(origin.access, controller.signal);
      if (controller.signal.aborted) return;
      // Display the canonical transcript while leaving restored candidates locked
      // and exportable. Recovery-only admission opens after the store adopts it.
      if (durability.get(origin.access).restored) showRestoredWorkspace(origin.access, remote, true);
      else durability.acceptGeneration(origin.access, remote, () => applyRemote(origin.access, remote, true));
      const conversation = remote.conversations.find(c => c.id === origin.conversationId);
      if (!conversation) { publish({ notice: 'The request destination no longer exists. It was not recreated.' }, origin); forget(origin); return; }
      const request = attach(origin, structuredClone(conversation), durability.attachGeneration(origin.access));
      // Already-terminal recovery is historical presentation, including after a page reload.
      request.historicalTerminal = Boolean(snapshot && snapshot.status !== 'admitting' && snapshot.status !== 'running');
      if (snapshot?.cancellationRequested) publish({ cancelling: true }, origin);
      if (snapshot && accepting(snapshot)) dispatch05({ type: 'SNAPSHOT_OBSERVED', origin, snapshot });
      if (snapshot && await completeChatRequest(origin, snapshot)) return;
      observe(request); request.done = request.settled;
    }
    recovering = run;
    void run.finally(() => {
      if (recovering === run) recovering = undefined;
      if (recoveryRead === controller) recoveryRead = undefined;
      if (controller.signal.aborted && observationEnabled) void recoverChatRequest().catch(() => undefined);
    }).catch(() => undefined);
    return run;
  }
  function isOrdinaryChat(state: ReturnType<typeof store.getState>, text: string, files: Attachment[], research = false) {
    const selection = state.capability === 'coding' ? state.reasoningChats[state.currentId] ? 'reasoning' : 'auto' : state.capability;
    return !research && state.nav === 'chat' && (selection === 'auto' || selection === 'vision')
      && !files.some(file => file.kind === 'image' && file.dataUrl)
      && (files.some(file => file.kind === 'file') || !inferImageRequest(text));
  }
  function blocksSend(state: ReturnType<typeof store.getState>, parallel: boolean) {
    if (active.has(destinationKey({ access: state.access, conversationId: state.currentId }))) return true;
    if (!active.size) return state.sending;
    return !parallel || [...active.values()].some(request => request.origin.mode !== 'chat' || request.origin.capability !== 'auto');
  }
  /** Refresh only clean state before mutation; never rebase/retry a failed save. */
  async function prepareChatRequest(text: string, files: Attachment[], signal?: AbortSignal, imageSize?: ImageDimensions) {
    const state = store.getState(), access = state.access;
    const validAccess = studioContentLease();
    const parallel = isOrdinaryChat(state, text, files);
    const clean = () => {
      const saved = durability.get(access);
      return saved.status === 'saved' && saved.revision !== null && !saved.hydrationRequired
        && !durability.protected(access, parallel);
    };
    if (signal?.aborted || preparing || recovering || blocksSend(state, parallel) || !observationEnabled || !validAccess() || !clean()) return null;
    const controller = new AbortController(); preparing = controller;
    const releaseRefresh = holdSelectionRefresh(access, validAccess);
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const ticket = durability.ticket(access), revision = durability.get(access).revision!;
    const epoch = observationGeneration, draftKey = JSON.stringify([access, state.currentId]);
    const draft = state.composerDrafts[draftKey];
    let adoptedConversations: Conversation[] | undefined, adoptionObserved = false;
    const sameIntent = (latest: typeof state) => latest.access === access && latest.currentId === state.currentId
      && latest.nav === state.nav && latest.capability === state.capability
      && latest.capabilitySelectionVersion === state.capabilitySelectionVersion
      && latest.reasoningChats === state.reasoningChats && latest.projects === state.projects
      && latest.composerDraftIdentity === state.composerDraftIdentity && latest.composerDrafts[draftKey] === draft
      && !blocksSend(latest, parallel) && ['ready', 'active'].includes(latest.lifecycle);
    let watching = true;
    const unsubscribe = store.subscribe((next, previous) => {
      // Check both transition ends: an earlier nested subscriber can restore
      // current state before this listener observes an away/back intent change.
      if (!sameIntent(next) || !sameIntent(previous)) abort();
      if (next.conversations !== previous.conversations) {
        if (!adoptionObserved && adoptedConversations && previous.conversations === state.conversations
          && next.conversations === adoptedConversations) adoptionObserved = true;
        else abort();
      }
    });
    const stopWatching = () => { if (watching) { watching = false; unsubscribe(); } };
    const current = (adopted = false) => {
      const latest = store.getState();
      return preparing === controller && !controller.signal.aborted && observationEnabled
        && epoch === observationGeneration && validAccess() && !recovering && !blocksSend(latest, parallel)
        && ['ready', 'active'].includes(latest.lifecycle) && clean()
        && durability.ticket(access) === ticket + (adopted ? 1 : 0)
        && sameIntent(latest)
        && latest.conversations === (adopted ? adoptedConversations : state.conversations);
    };
    try {
      if (!current()) return null;
      const remote = await workspace(access, controller.signal);
      if (!current()) return null;
      if (remote.access !== access || !Number.isSafeInteger(remote.revision) || remote.revision < revision)
        throw new Error('Invalid canonical conversation observation.');
      const local = state.conversations.find(c => c.id === state.currentId);
      const target = remote.conversations.find(c => c.id === state.currentId);
      const wasSaved = durability.canonicalConversationIds(access).has(state.currentId);
      if (state.currentId && ((!target && (wasSaved || !local || conversationShouldPersist(local)))
        || (target && (!conversationInExperience(target, 'zeroos')
          || !conversationEffectivelyActive(target, store.getState().projects)))))
        throw new Error('The selected conversation is no longer active.');
      if (!durability.accept(access, remote, ticket, () => applyRemote(access, remote, false,
        conversations => { adoptedConversations = conversations; }), parallel)) return null;
      // Adoption notifies synchronous subscribers. Keep the reservation and
      // recheck their effects before the existing request admission primitive.
      if (!current(true)) return null;
      stopWatching();
      return admitChatRequest(text, files, false, controller, imageSize);
    } catch {
      if (validAccess() && observationEnabled && epoch === observationGeneration && !controller.signal.aborted)
        publish({ notice: 'The conversation could not be refreshed. Your draft is kept. Check the selected chat and try Send again.' });
      return null;
    } finally {
      stopWatching();
      signal?.removeEventListener('abort', abort);
      if (preparing === controller) preparing = undefined;
      releaseRefresh();
    }
  }
  function startChatRequest(text: string, files: Attachment[], research=false) {
    return admitChatRequest(text, files, research);
  }
  function admitChatRequest(text: string, files: Attachment[], research=false, preparation?: AbortController, imageSize?: ImageDimensions) {
    const state = store.getState();
    const parallel = isOrdinaryChat(state, text, files, research);
    if ((preparing && preparing !== preparation) || recovering || blocksSend(state, parallel)) return null;
    if(research){try{currentResearchDocuments(files);}catch(error){publish({notice:error instanceof Error?error.message:'Research selection unavailable.'});return null;}}
    const selection = research?'research':state.capability === 'coding'
      ? state.reasoningChats[state.currentId] ? 'reasoning' : 'auto'
      : state.capability;
    const hasDocuments = state.nav !== 'imagine' && files.some(file => file.kind === 'file');
    if (hasDocuments) {
      try {
        validateCurrentDocuments(files);
        if (files.some(file => file.kind === 'image')) throw new Error('Send images and documents separately.');
        if (state.capability === 'image') throw new Error('Send documents in Chat, not Create image.');
        const prospective = structuredClone(state.conversations);
        const destination = prospective.find(c => c.id === state.currentId);
        const message = { id: 'm_' + '0'.repeat(36), role: 'user', content: text, attachments: files, createdAt: Date.now(), capability: selection };
        if (destination) destination.messages.push(message as typeof destination.messages[number]);
        const serialized = JSON.stringify({ access: state.access, conversations: prospective, currentId: state.currentId, expectedRevision: durability.get(state.access).revision });
        const bytes = new TextEncoder().encode(serialized).length + (destination ? 0 : new TextEncoder().encode(JSON.stringify(message)).length) + 1024;
        if (bytes > CHAT_DOCUMENT_LIMITS.saveBytes) throw new Error('New documents exceed the 47 MiB conversation save envelope.');
      } catch (error) { publish({ notice: error instanceof Error ? error.message : 'Document selection is invalid.' }); return null; }
    }
    const end = durability.beginGeneration(state.access, parallel);
    if (!end) return null;
    const imagine = state.nav === 'imagine';
    let capability: Capability = imagine ? 'image' : selection === 'vision' ? 'auto' : selection;
    const images = files.filter(file => file.kind === 'image' && file.dataUrl);
    if (!research && !imagine && images.length) capability = 'vision';
    const mode = research?'chat':capability === 'vision' ? 'vision' : capability === 'image' || (!hasDocuments && inferImageRequest(text)) ? 'image'
      : capability === 'reasoning' ? 'reasoning' : 'chat';
    if (mode === 'image') capability = 'image';
    if (capability !== state.capability) {
      if (!imagine&&!research) state.setCapability(capability);
      else if (state.capability === 'coding') store.setState({ capability, capabilitySelectionVersion: state.capabilitySelectionVersion + 1 });
    }
    const userMessageId = state.pushUser(text, files, capability);
    if (!userMessageId) { end(); return null; }
    const latest = store.getState();
    const conversation = structuredClone(latest.conversations.find(c => c.id === latest.currentId)!);
    const origin: ChatRequestOrigin = Object.freeze({ id: crypto.randomUUID(), access: state.access, conversationId: conversation.id, userMessageId, capability, mode });
    const request = attach(origin, conversation, end, true,
      mode === 'image' && !imagine ? latest.capabilitySelectionVersion : undefined);
    const done = (async () => {
      await durability.settle(origin.access);
      const save = durability.get(origin.access);
      if (save.status !== 'saved' || save.candidate || save.restored) {
        dispatch05({ type: 'REQUEST_ENDED', origin, reason: 'not_saved' });
        publish({ notice: PRODUCT05_COPY.notSaved }, origin); finish(request); return;
      }
      const selection = mode === 'chat' || mode === 'reasoning' ? selectDocuments(conversation.messages) : null;
      let attachmentSelection;
      try {
        attachmentSelection = await Promise.all((selection?.attachments ?? []).map(async attachment => ({
          messageId: selection!.messageId, attachmentId: attachment.id,
          transportSha256: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(attachmentTransport(attachment))))).map(n => n.toString(16).padStart(2, '0')).join(''),
        })));
      } catch {
        dispatch05({ type: 'REQUEST_ENDED', origin, reason: 'refused' });
        publish({ notice: 'Attachment identity could not be verified. Generation was not submitted.' }, origin); finish(request); return;
      }
      request.postPending = true;
      const posting = (async () => { try {
        const response = await json<{ request: ChatRequestSnapshot }>(`/ai-runtime/${research?'research':mode === 'reasoning' ? 'reason' : mode}`, {
          requestId: origin.id, userMessageId, conversationId: origin.conversationId, access: origin.access, projectId: conversation.projectId,
          messages: conversation.messages.filter(m => m.role !== 'system').map(({ id, role, content }) => ({ id, role, content })),
          ...(selection ? { attachmentSelection } : {}),
          // fix-b69188 (3): Chat sends no maxTokens, so the server's Chat cap applies (PERSONAL_REPLY_LIMITS.maxTokens, 2700;
          // aiRuntime.ts defaults and clamps to it). Before, the page asked for 768 and long answers were cut. Reasoning keeps
          // its request (the server clamps it); vision and image are unchanged.
          capability, ...(mode === 'chat' ? {} : { maxTokens: mode === 'reasoning' ? 2048 : 768 }),
          ...(mode === 'image' ? { prompt: text, ...imageSize, ...(imagine ? { imageContext: 'conversation' } : {}) } : {}), ...(mode === 'vision' ? { images } : {}),
        });
        if (accepting(response.request)) dispatch05({ type: 'SNAPSHOT_OBSERVED', origin, snapshot: response.request });
        if (response.request && await completeChatRequest(origin, response.request)) return;
      } catch (error) {
        if (!owns(request)) return;
        if (!request.completed && ((error as { status?: number }).status === 400 || (error as { status?: number }).status === 409)) {
          dispatch05({ type: 'REQUEST_ENDED', origin, reason: 'refused' });
          publish({ notice: PRODUCT05_COPY.refused }, origin); finish(request); return;
        }
      } finally { request.postPending = false; } })();
      // The image POST returns only when generation settles. Observe admission while the renderer works.
      if (mode === 'chat' || mode === 'reasoning' || mode === 'image') observe(request);
      else void posting.then(() => { if (owns(request)) observe(request); }).catch(() => undefined);
      // Observe the POST's rejection even if GET settles first. No second adoption.
      void posting.catch(() => undefined);
      await request.settled;
    })();
    request.done = done;
    return { origin, done };
  }
  function cancelChatRequest(origin: ChatRequestOrigin | null): Promise<void> {
    if (!origin) return Promise.resolve();
    const request = active.get(destinationKey(origin));
    if (!request || request.origin !== origin || request.completed || !viewFor(origin).stopAvailable || !request.sessionId
      || !['chat', 'reasoning', 'vision', 'image'].includes(origin.mode)) return Promise.resolve();
    if (viewFor(origin).cancelling) return request.cancellation ?? Promise.resolve();
    if (!request.cancellation) {
      request.previewGate.seal();
      // Synchronous, before the cancel network await.
      dispatch05({ type: 'STOP_REQUESTED', origin });
      publish({ cancelling: true }, origin);
      request.cancellation = json<{ cancelled?: boolean }>('/ai-runtime/cancel', { requestId: origin.id, sessionId: request.sessionId }).then(result => {
        // fix-b69188 (4): the server answers 200 with cancelled:false when it did not stop this reply (not the running
        // one, or already saving). That is not an acknowledgement: before, the page showed Stopping while the reply ran
        // on and was saved complete. Treat it like a failed cancel so Stop stays available and the outcome is honest.
        // Only an explicit cancelled:false is a refusal (the route always sends the field; older answers without it
        // keep their acknowledgement meaning).
        if (result?.cancelled === false) throw new Error('Cancellation was not accepted.');
        // An acknowledgement is not settlement; "Stopped" waits for a cancelled snapshot.
        if (owns(request)) dispatch05({ type: 'CANCEL_ACKNOWLEDGED', origin });
      }).catch(() => {
        if (!owns(request)) return;
        dispatch05({ type: 'CANCEL_FAILED', origin });
        publish({ cancelling: false, notice: 'Cancellation could not be confirmed; the request is still owned.' }, origin); request.cancellation = undefined;
      });
    }
    return request.cancellation;
  }
  /** The only UI-originated PRODUCT-05C action. Scroll intent never touches request state. */
  function dispatchChatScroll(atBottom: boolean) { dispatch05({ type: 'SCROLLED', atBottom }); }
  return { prepareChatRequest, startChatRequest, completeChatRequest, cancelChatRequest, recoverChatRequest, chatRequestView, setObservationEnabled, dispatchChatScroll };
}

let storage: Storage | undefined;
try { if (typeof window !== 'undefined') storage = window.sessionStorage; } catch { /* Server discovery remains available. */ }
const client = createChatRequestClient({ store: useZeroOS, durability: conversationDurability, fetch: (...args) => fetch(...args), storage });
export const { prepareChatRequest, startChatRequest, completeChatRequest, cancelChatRequest, recoverChatRequest, chatRequestView, setObservationEnabled, dispatchChatScroll } = client;
