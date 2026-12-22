// Presentation fence only. Identity's HTTP admission remains the security boundary.
// No credential, local seat, checkbox or client state grants authority.
import { classifyIdentityRoute } from '../../../shared/contracts/identityRoutes';
import { boundedJsonRead } from './boundedJsonRead';
import { establishSession } from './sessionApi';
import { IDENTITY_UNAVAILABLE, type IdentityContextView } from '../../../shared/contracts/identity';
export type StudioAccess = { phase: 'checking' | 'reconnecting' | 'disabled' | 'allowed' | 'held' | 'no-session' | 'unavailable'; enabled: boolean; reachable: boolean; sessionId?: string; message: string; generation: number;
  /** Fix 5: the server's own admin state for this session (/identity/context subcontexts.admin). Presentation only. */
  admin?: boolean;
  /** Fix 18: the server's identity account for this session (/identity/context context.account). Presentation only. */
  account?: string;
  /** Presentation only: a reachable zeroOS refused this window's local session (401 ZEROOS-SESSION-001). Never a sign-in, cause or authority. */
  sessionEnded?: boolean };
let state: StudioAccess = { phase: 'checking', enabled: false, reachable: false, message: 'Checking local access…', generation: 0 };
const listeners = new Set<() => void>();
export const studioAccess = { get: () => state, subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; } };
export const studioContentAllowed = () => state.phase === 'allowed' || state.phase === 'disabled';
/** Presentation custody survives only a same-identity transient check; it never grants HTTP access. */
export const studioContentIdentity=(value:StudioAccess=state):string|null=>value.phase==='disabled'?'disabled':value.enabled&&['allowed','checking','reconnecting'].includes(value.phase)&&value.sessionId?JSON.stringify([value.account??'studio',value.sessionId]):null;
function publish(next: Omit<StudioAccess, 'generation'>) {
  if (['phase','enabled','reachable','sessionId','message','admin','account','sessionEnded'].every(key => next[key as keyof typeof next] === state[key as keyof StudioAccess])) return;
  state = { ...next, generation: state.generation + 1 }; listeners.forEach(fn => fn());
}
export function pauseStudioContent() {
  if (state.enabled) publish({ ...state, phase: 'checking', message: 'Rechecking local access…' });
}
export function interpretStudioContext(status: number, data: { status?: string; state?: string; context?: IdentityContextView; reason?: string }): Omit<StudioAccess, 'generation'> {
  if (data.status === 'unavailable' && data.state === 'disabled' && status === 200) return { phase: 'disabled', enabled: false, reachable: true, message: '' };
  if (status === 200 && data.status === 'unavailable' && (data.state === 'uninitialized' || data.state === 'unreadable' || data.state === 'closed')) return { phase: 'unavailable', enabled: true, reachable: true, message: IDENTITY_UNAVAILABLE[data.state] };
  // RB3 clean A9 (Ruling 13): only a 401 ZEROOS-IDENTITY-001 means "no session"; a 403 is never read as one.
  if (status === 401 && data.reason === 'ZEROOS-IDENTITY-001') return { phase: 'no-session', enabled: true, reachable: true, message: 'Sign-in has ended or is absent. Re-enter through the trusted local controller. The service is reachable.' };
  // A reachable service refused the local (launcher) session. Same closed phase as before; the flag only selects accurate ZER0 copy.
  if (status === 401 && data.reason === 'ZEROOS-SESSION-001') return { phase: 'unavailable', enabled: false, reachable: true, sessionEnded: true, message: 'Waiting for zeroOS connection and access status.' };
  const context = data.context;
  if (status === 200 && data.status === 'ready' && context?.account === 'studio') return {
    phase: context.subcontexts.content && context.writer === 'ok' ? 'allowed' : 'held', enabled: true, reachable: true,
    sessionId: context.sessionId, account: context.account, admin: context.context === 'admin' && context.subcontexts.admin === true, message: context.writer === 'latched' ? 'Identity recovery is required. Content is paused; durable changes are unavailable.' : 'Content is held or ended. Review in Users & Access, then use fresh trusted host entry.',
  };
  return { phase: 'unavailable', enabled: false, reachable: true, message: 'Waiting for zeroOS connection and access status.' };
}
let check: Promise<void> | undefined;
let checkScope: 'all' | 'content' = 'all';
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
const RECONNECT_GRACE_MS = 10_000;

function finishAccessCheck(next: Omit<StudioAccess, 'generation'>) {
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  publish(next);
}

function accessCheckFailed(error: unknown, retainPresentation: boolean) {
  const unavailable = { phase: 'unavailable', enabled: false, reachable: false,
    message: error instanceof Error ? error.message : 'The local service is unavailable.' } as const;
  if (!retainPresentation || state.admin !== true || !state.sessionId ||
      (state.phase !== 'allowed' && state.phase !== 'reconnecting')) {
    finishAccessCheck(unavailable);
    return;
  }
  // A current server response is required for every content request, even while the
  // same System view is kept mounted. Repeated failures cannot extend this deadline.
  if (state.phase === 'reconnecting') return;
  publish({ ...state, phase: 'reconnecting', reachable: false, message: 'Reconnecting…' });
  reconnectTimer = setTimeout(() => {
    if (state.phase === 'reconnecting') finishAccessCheck(unavailable);
  }, RECONNECT_GRACE_MS);
}

export function revalidateStudioAccess(
  scope: 'all' | 'content' = 'all',
  options: { retainPresentationOnTransportLoss?: boolean } = {},
): Promise<void> {
  checkScope = scope;
  return check ??= (async () => {
    let refusal = false;
    const observeStatus: typeof fetch = async (input, init) => {
      const response = await fetch(input, init);
      refusal ||= response.status >= 400 && response.status < 500;
      return response;
    };
    try {
      refusal = !(await establishSession(true));
      const { response: healthResponse, body: health } = await boundedJsonRead<{ ok?: boolean; service?: string }>('http://127.0.0.1:8787/health', { credentials: 'include', cache: 'no-store' }, { timeoutMs: 3000 }, 'Service identity check', observeStatus);
      if (!healthResponse.ok || health.ok !== true || health.service !== 'zeroos-supervisor-api') {
        refusal ||= healthResponse.ok;
        throw new Error('The local endpoint did not identify the zeroOS service.');
      }
      const { response, body } = await boundedJsonRead<{ data?: Parameters<typeof interpretStudioContext>[1]; code?: string }>('http://127.0.0.1:8787/identity/context' + (scope === 'content' ? '?scope=content' : ''), { credentials: 'include', cache: 'no-store' }, { timeoutMs: 3000 }, 'Content access check', observeStatus);
      if (response.status >= 500) throw new Error('The local access service is unavailable.');
      finishAccessCheck(interpretStudioContext(response.status, body.data ?? { reason: body.code }));
    } catch (error) {
      const status = (error as { status?: number })?.status;
      accessCheckFailed(error, Boolean(options.retainPresentationOnTransportLoss &&
        !refusal && (status === undefined || status >= 500)));
    }
  })().finally(() => { check = undefined; });
}
/** Installed only by the real shell. Reuses the server's closed route table; no
 * response synthesis or issuer. Refusals invalidate hydration/delivery generations. */
const observers = new WeakMap<object, { users: number; restore(): void }>();
export function observeStudioFetch(target: { fetch: typeof fetch }) {
  const existing = observers.get(target);
  if (existing) { existing.users++; return releaseObserver(target, existing); }
  const original = target.fetch;
  const wrapped: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, 'http://127.0.0.1:8080');
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const content = url.origin === 'http://127.0.0.1:8787' && classifyIdentityRoute(method, url.pathname) === 'content';
    const generation = state.generation;
    if (content && !studioContentAllowed()) throw Object.assign(new Error('Content is paused; review access on this Mac.'), { status: 403 });
    const current = () => {
      if (content && (generation !== state.generation || !studioContentAllowed())) throw Object.assign(new Error('Content access changed; response discarded.'), { status: 403 });
    };
    const response = await original.call(target, input, init);
    current();
    if (content && (response.status === 401 || response.status === 403)) {
      const code = await refusalCode(response);
      current(); // Refusal decoding can outlive a newer verified access check.
      if (code !== 'ZEROOS-IDENTITY-CONTENT') return response;
      publish({ ...state, phase: 'held', message: 'Content access ended. Rechecking access on this Mac…' });
      void revalidateStudioAccess(checkScope).catch(() => undefined);
    }
    current();
    // Response bodies, clones and streams share the captured generation. This
    // suppresses stale presentation; server delivery admission remains authoritative.
    const fence = (source: Response): Response => {
      let body: ReadableStream<Uint8Array> | null | undefined;
      return new Proxy(source, { get(object, key) {
        if (key === 'clone') return () => { current(); return fence(object.clone()); };
        if (['json','text','arrayBuffer','blob','formData'].includes(String(key))) return async () => {
          current(); const value = await (object[key as 'json'] as () => Promise<unknown>).call(object); current(); return value;
        };
        if (key === 'body') {
          if (body === undefined) {
            const stream = object.body;
            if (!stream) body = null;
            else {
              const reader = stream.getReader();
              body = new ReadableStream<Uint8Array>({
                async pull(controller) {
                  try { current(); const result = await reader.read(); current(); if (result.done) controller.close(); else controller.enqueue(result.value); }
                  catch (error) { controller.error(error); void reader.cancel().catch(() => undefined); }
                }, cancel: reason => reader.cancel(reason),
              }, {highWaterMark: 0});
            }
          }
          return body;
        }
        const value = Reflect.get(object, key, object);
        return typeof value === 'function' ? value.bind(object) : value;
      }});
    };
    return content ? fence(response) : response;
  };
  target.fetch = wrapped;
  const entry = { users: 1, restore: () => { if (target.fetch === wrapped) target.fetch = original; } };
  observers.set(target, entry);
  return releaseObserver(target, entry);
}

function releaseObserver(target: object, entry: {users: number; restore(): void}) {
  let released = false;
  return () => { if (released) return; released = true; if (--entry.users === 0) { entry.restore(); observers.delete(target); } };
}

/** Capture alongside an existing hydration/observation lease, including callers
 * outside automatic startup. No browser lease authorizes a server operation. */
export function studioContentLease() {
  const generation = state.generation;
  return () => generation === state.generation && studioContentAllowed();
}

/** Read at most 4 KiB for at most one second from a clone. Never consume the
 * caller's refusal body, and never infer Identity loss from status alone. */
async function refusalCode(response: Response): Promise<string | undefined> {
  const reader = response.clone().body?.getReader();
  if (!reader) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const chunks: Uint8Array[] = []; let size = 0;
        for (;;) { const {done, value} = await reader.read(); if (done) break;
          size += value.length; if (size > 4096) return undefined; chunks.push(value);
        }
        const bytes = new Uint8Array(size); let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const body = JSON.parse(new TextDecoder().decode(bytes));
        return typeof body?.code === 'string' ? body.code : undefined;
      })(),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 1000); }),
    ]);
  } catch { return undefined; }
  finally { clearTimeout(timer); void reader.cancel().catch(() => undefined); }
}
