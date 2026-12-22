// DEVELOPMENT/TEST ONLY entry for the Identity P2a preview. Never part of the production
// build or server. It establishes a disposable HOME/config/data/cache BEFORE importing any
// zeroOS or Vite module, creates a throwaway Studio + remote store, composes the REAL Identity
// runtime and /identity/* route behind the real request guard, and issues synthetic
// trusted contexts in-process (there is no issuance route anywhere). The page uses the
// unchanged production adapter; the preview API guard forwards its /identity/* calls here.
//
//   node --import tsx scripts/identity-preview/server.ts      (installed zeroOS OFF)
import { mkdirSync, mkdtempSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { WorkspacePayload } from '../../src/lib/zeroos/conversationDurability.js';
import type { ChatRequestSnapshot } from '../../shared/contracts/chatRequest.js';

const root = mkdtempSync('/private/tmp/zeroos-identity-preview-');
for (const [name, sub] of [['TMPDIR', 'tmp'], ['HOME', 'home'], ['XDG_CONFIG_HOME', 'config'], ['XDG_DATA_HOME', 'data'], ['XDG_CACHE_HOME', 'cache'], ['XDG_STATE_HOME', 'state']] as const) {
  mkdirSync(join(root, sub));
  process.env[name] = join(root, sub);
}
process.env.USERS_ACCESS_PREVIEW_ADAPTER = 'identity';
process.env.USERS_ACCESS_PREVIEW_CACHE = join(root, 'cache', 'vite');
const PORT = Number(process.env.IDENTITY_PREVIEW_PORT ?? 4519);
process.env.USERS_ACCESS_PREVIEW_PORT = String(PORT);

await new Promise<void>((resolve, reject) => {
  const probe = net.createServer().once('error', () => reject(new Error(`Port ${PORT} is in use; nothing was started.`)));
  probe.listen(PORT, '127.0.0.1', () => probe.close(() => resolve()));
});

const { createIdentityRuntime, durableIdentityIO, initializeIdentityStore } = await import('../../server/identity.js');
const { requiresJsonContentType, validateLocalRequest, validateSessionCredential, SESSION_COOKIE_NAME } = await import('../../server/requestGuard.js');
const { createIdentityRouteHandler, isIdentityPath } = await import('../../server/routes/identity.js');
const { readJson, sendJson, syntheticHostEntryAuthority } = await import('../../server/identity.fixture.js');
const { admitIdentityRoute, fenceIdentityDelivery } = await import('../../server/identityAdmission.js');
const { IDENTITY_COOKIE_NAME } = await import('../../shared/contracts/identity.js');
type Runtime = ReturnType<typeof createIdentityRuntime>;

const directory = join(root, 'data', 'identity');
await initializeIdentityStore(directory);
const launcher = randomBytes(32).toString('base64url');
const host = `127.0.0.1:${PORT}`;
// Preview policy values, injected here only; not production defaults.
const lifetimes = { admin: { idleMs: 20 * 60_000, absoluteMs: 2 * 3_600_000 }, personal: { idleMs: 20 * 60_000, absoluteMs: 2 * 3_600_000 } };
const faults = { failNextWrite: false, refuseNextConfirmation: false };
const io = {
  read: durableIdentityIO.read,
  async write(dir: string, bytes: string) {
    if (faults.failNextWrite) { faults.failNextWrite = false; throw new Error('injected preview write failure'); }
    await durableIdentityIO.write(dir, bytes);
  },
};

let runtime: Runtime;
let handle: ReturnType<typeof createIdentityRouteHandler>;
let hostSession: { token: string; sessionId: string } | undefined;
const log: string[] = [];
const note = (message: string) => { log.push(`${new Date().toISOString().slice(11, 19)} ${message}`); if (log.length > 12) log.shift(); };

async function signIn() {
  // Test control only: one fresh host session, never a remote login/context selector.
  runtime.suspendHost();
  hostSession = undefined;
  try {
    hostSession = await runtime.issueHostSession({ description: 'Mac admin · synthetic preview' });
    note('synthetic host entry: one Mac admin session');
  } catch (error) { note(`entry refused: ${error instanceof Error ? error.message : error}`); }
}
async function start(reason: string) {
  runtime = createIdentityRuntime({ directory, listenerAudience: 'host-local', lifetimes, reviewTtlMs: 120_000, io,
    hostEntryAuthority: syntheticHostEntryAuthority,
    nativeConfirmation: { confirm: async binding => {
      if (faults.refuseNextConfirmation) { faults.refuseNextConfirmation = false; note('synthetic confirmation REFUSED'); return null; }
      note(`synthetic confirmation: ${binding.operation.kind} ${binding.operation.targetId ?? ''}`);
      return { valid: () => true }; // Explicit test proof; not native authentication.
    } },
  });
  note(`${reason}: runtime ${await runtime.open()}`);
  handle = createIdentityRouteHandler(runtime);
  await signIn();
}
await start('start');

const state = () => {
  const content = runtime.admit(hostSession?.token, 'personal'), admin = runtime.admit(hostSession?.token, 'admin');
  const subcontexts = { content: Boolean(content), admin: Boolean(admin) }; content?.release(); admin?.release();
  return { runtime: runtime.state, writer: runtime.latched ? 'latched' : 'ok', signedIn: hostSession ? ['Mac admin'] : [], subcontexts, failNextWrite: faults.failNextWrite, log, storeDirectory: directory };
};

// Preview-only ephemeral transcript. No production content owner, filesystem corpus,
// model, upload or remote account is imported or called. Use synthetic text only.
const workspaces = new Map<string, WorkspacePayload>();
const replies: ChatRequestSnapshot[] = [];
function workspace(access: string) {
  if (!['user', 'advanced', 'admin'].includes(access)) throw new Error('Unknown preview seat');
  if (!workspaces.has(access)) workspaces.set(access, { schemaVersion: 6, access: access as WorkspacePayload['access'], revision: 1, currentId: '', conversations: [], savedAt: 0 });
  return workspaces.get(access)!;
}
async function syntheticContent(req: IncomingMessage, res: ServerResponse, url: URL) {
  const body = req.method === 'POST' ? await readJson(req) : {};
  const access = String(body.access ?? url.searchParams.get('access') ?? 'user');
  const data = workspace(access);
  if (req.method === 'GET' && url.pathname === '/conversations') return sendJson(res, 200, { ok: true, data: { exists: true, path: '(synthetic, memory only)', workspace: data } });
  if (req.method === 'POST' && url.pathname === '/conversations/save') {
    if (!Array.isArray(body.conversations) || body.expectedRevision !== data.revision) return sendJson(res, 409, { ok: false, error: { message: 'Synthetic workspace revision changed.' } });
    data.conversations = structuredClone(body.conversations) as WorkspacePayload['conversations']; data.currentId = String(body.currentId ?? ''); data.revision++; data.savedAt = Date.now();
    return sendJson(res, 200, { ok: true, data: { path: '(synthetic, memory only)', workspace: data } });
  }
  if (req.method === 'GET' && url.pathname === '/ai-runtime/requests') return sendJson(res, 200, { ok: true, requests: replies, sessionId: 'synthetic-preview' });
  if (req.method === 'POST' && url.pathname === '/ai-runtime/chat') {
    const conversation = data.conversations.find(c => c.id === body.conversationId);
    // The tray's deterministic probe uses no corpus and returns only a fixed label.
    if (body.syntheticProbe === true) return sendJson(res, 200, { ok: true, text: 'Synthetic Chat admitted. No model or real content was used.' });
    if (!conversation || !conversation.messages.some(m => m.id === body.userMessageId)) return sendJson(res, 409, { ok: false, error: { message: 'Save a synthetic question first.' } });
    const assistant = { id: `preview-${String(body.requestId)}`, role: 'assistant' as const, content: 'Synthetic preview reply. Mac admin content admission passed; no model ran and no real data was read.', createdAt: Date.now(), model: 'synthetic-preview', runtime: 'synthetic', provenanceOrigin: 'server-recorded' as const };
    conversation.messages.push(assistant); data.revision++; data.savedAt = Date.now();
    const request: ChatRequestSnapshot = { origin: { id: String(body.requestId), access: data.access, conversationId: conversation.id, userMessageId: String(body.userMessageId), capability: body.capability === 'auto' ? 'auto' : 'chat', mode: 'chat' }, status: 'completed', assistant, result: { ok: true, text: assistant.content, model: 'synthetic-preview', runtime: 'synthetic' } };
    replies.push(request); if (replies.length > 8) replies.shift();
    return sendJson(res, 200, { ok: true, request });
  }
  if (req.method === 'GET' && url.pathname === '/projects') return sendJson(res, 200, { ok: true, data: { path: '(synthetic)', exists: true, projects: [] } });
  if (req.method === 'POST' && ['/lifecycle/stop', '/ai-runtime/cancel'].includes(url.pathname)) return sendJson(res, 200, { ok: true, synthetic: true, message: 'Synthetic safety control reached; no service was operated.' });
  return sendJson(res, 404, { ok: false, error: { message: 'Outside the bounded synthetic preview.' } });
}

/** Same-origin preview requests only; then the real guard, transport check and route. */
async function middleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const url = new URL(req.url ?? '/', `http://${host}`);
  if (!url.pathname.startsWith('/__identity/') && !url.pathname.startsWith('/__preview/')) return next();
  const origin = req.headers.origin;
  if ((origin && origin !== `http://${host}`) || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
    return sendJson(res, 403, { ok: false, error: { message: 'Preview control accepts same-origin requests only.' } });
  }
  try {
    if (url.pathname.startsWith('/__preview/')) {
      if (req.method === 'GET' && url.pathname === '/__preview/state') return sendJson(res, 200, state());
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false });
      const body = await readJson(req);
      if (url.pathname === '/__preview/restart') {
        if (body.mode === 'clean') note(`clean close: ${await runtime.close({ timeoutMs: 2_000 })}`);
        else note('crash: runtime dropped without closing');
        await start(body.mode === 'clean' ? 'restart after clean close' : 'restart after crash');
      } else if (url.pathname === '/__preview/fail-next-write') { faults.failNextWrite = true; note('next identity write will fail'); }
      else if (url.pathname === '/__preview/sign-in') await signIn();
      else if (url.pathname === '/__preview/revoke-admin') { if (hostSession) runtime.revokeAdmin(hostSession.sessionId); note('Admin revoked; content unchanged'); }
      else if (url.pathname === '/__preview/suspend-host') { runtime.suspendHost(); note('host suspended'); }
      else if (url.pathname === '/__preview/refuse-confirmation') { faults.refuseNextConfirmation = true; note('next synthetic confirmation will refuse'); }
      else return sendJson(res, 404, { ok: false });
      return sendJson(res, 200, state());
    }
    // Stand in for the browser's cookie jar, then run the production request path.
    const identity = hostSession?.token;
    delete req.headers.origin; delete req.headers['sec-fetch-site']; delete req.headers['x-preview-context'];
    req.headers.host = host;
    req.headers.cookie = [`${SESSION_COOKIE_NAME}=${launcher}`, identity ? `${IDENTITY_COOKIE_NAME}=${identity}` : ''].filter(Boolean).join('; ');
    const target = new URL(url.pathname.slice('/__identity'.length) + url.search, `http://${host}`);
    const guard = validateLocalRequest(req.headers, host);
    if (!guard.ok) return sendJson(res, 403, { ok: false, error: { message: guard.message } });
    if (requiresJsonContentType(target.pathname, req.method ?? '') && !req.headers['content-type']?.toLowerCase().startsWith('application/json')) return sendJson(res, 415, { ok: false });
    if (!validateSessionCredential(req.headers, launcher).ok) return sendJson(res, 401, { ok: false });
    if (isIdentityPath(target.pathname)) {
      const held = Boolean(runtime.snapshot()?.accounts[0].hold);
      let response: { status: number; body: unknown } | undefined;
      await handle({ req, res, url: target, sendJson: (_res, status, body) => { response = { status, body }; }, readJson });
      if (response) {
        // A held content half is terminal, never revived. This preview performs a fresh
        // injected host-entry transaction after confirmed release, rotating the one
        // synthetic credential without an account switch. Native entry is still P2b.
        if (held && !runtime.snapshot()?.accounts[0].hold && (response.body as { data?: { status?: string } }).data?.status === 'confirmed') await signIn();
        sendJson(res, response.status, response.body);
      }
    } else {
      const admission = admitIdentityRoute(runtime, req.method ?? '', target.pathname, identity);
      if (admission.status !== 200) return sendJson(res, admission.status, { ok: false, error: { message: admission.reason } });
      if (admission.ticket) fenceIdentityDelivery(res, admission.ticket);
      await syntheticContent(req, res, target);
    }
  } catch (error) {
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: { message: error instanceof Error ? error.message : 'error' } });
  }
}

const { createServer } = await import('vite');
const vite = await createServer({
  configLoader: 'runner', // Do not write bundled config into shared node_modules.
  configFile: new URL('../users-access-preview/vite.config.ts', import.meta.url).pathname,
  plugins: [{ name: 'identity-preview', configureServer(server) { server.middlewares.use((req, res, next) => void middleware(req, res, next)); } }],
});
await vite.listen();
console.log(`Identity preview (disposable data: ${root})`);
console.log(`Open http://${host}/scripts/users-access-preview/index.html — Ctrl-C to stop.`);
const stop = async () => { await vite.close(); process.exit(0); };
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
