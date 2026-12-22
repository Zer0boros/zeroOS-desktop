/**
 * PRODUCT-05D r04: the bundled personal/main.ts wires /context and the failure path into the phone shell.
 * Real main.ts, real PersonalClient (signed requests, real WebCrypto key), real phone shell; only fetch, the passkey
 * prompt, browser storage and the DOM are faked. The DOM fake delivers MutationObserver records like a browser does.
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { applyPersonalChatEdit } from '../server/personalChatEdit.ts';
import type { ConversationWorkspace, StoredMessage } from '../server/conversations.ts';
import vm from 'node:vm';
import { build } from 'esbuild';
import { LEGACY_PRIVATE_AUTHORITY, PERSONAL_ORIGIN_META } from '../shared/contracts/privateConnection.ts';
/** Connection07 W66: the served page carries <meta name="zeroos-personal-origin"> for the process authority (server/personalPreview.ts). */
const servedAuthorityMeta = (selector: string) => selector === `meta[name="${PERSONAL_ORIGIN_META}"]` ? [{ getAttribute: (name: string) => name === 'content' ? LEGACY_PRIVATE_AUTHORITY.origin : null }] : null;
import { PHONE_QUERIES, type MatchMedia } from '../personal/ui/phoneLayout.ts';
import { STOPPED_BODY, STOPPED_TITLE, UNREACHABLE_TITLE } from '../personal/ui/accessViews.ts';
import { NO_MESSAGES, NO_PROJECTS } from '../personal/ui/phoneShell.ts';
import { SHELL_WIDE_QUERY } from '../src/zer0/design/shellNav.ts';

type Registration = { node: FakeNode; childList: boolean; hidden: boolean; mo: FakeMutationObserver };
let registrations: Registration[] = [];
class FakeMutationObserver {
 private queued = false;
 constructor(private readonly callback: (records: unknown[]) => void) {}
 observe(node: FakeNode, options: { childList?: boolean; attributes?: boolean; attributeFilter?: string[] }) {
  registrations.push({ node, childList: !!options.childList, hidden: !!options.attributes && (!options.attributeFilter || options.attributeFilter.includes('hidden')), mo: this });
 }
 disconnect() { registrations = registrations.filter(r => r.mo !== this); }
 schedule() { if (this.queued) return; this.queued = true; queueMicrotask(() => { this.queued = false; if (registrations.some(r => r.mo === this)) this.callback([]); }); }
}
const notify = (node: FakeNode, kind: 'childList' | 'hidden') => { for (const r of registrations) if (r.node === node && r[kind]) r.mo.schedule(); };

/** Like a browser: activeElement falls back to <body> when the focused node is hidden or detached. */
const focus: { node: FakeNode | null } = { node: null };
const shownInDoc = (n: FakeNode) => { let x: FakeNode | null = n; for (; x; x = x.parentNode) { if (x.hidden) return false; if (x.tagName === 'html') return true; } return false; };
class FakeNode {
 id = ''; textContent: string | null = ''; className = ''; value = ''; type = ''; placeholder = ''; disabled = false; open = false; maxLength = 0;
 dataset: Record<string, string | undefined> = {}; attrs = new Map<string, string>(); parentNode: FakeNode | null = null; nodes: FakeNode[] = [];
 listeners = new Map<string, Array<(e: unknown) => void>>();
 onclick: (() => void) | undefined; oninput: (() => void) | undefined;
 private shown = true;
 constructor(readonly tagName: string, readonly isComment = false) {}
 get hidden() { return !this.shown; }
 set hidden(value: boolean) { if (value === this.hidden) return; this.shown = !value; notify(this, 'hidden'); }
 get children() { return this.nodes.filter(n => !n.isComment); }
 setAttribute(n: string, v: string) { this.attrs.set(n, String(v)); }
 getAttribute(n: string) { return this.attrs.get(n) ?? null; }
 detach() { const p = this.parentNode; if (p) { p.nodes.splice(p.nodes.indexOf(this), 1); this.parentNode = null; notify(p, 'childList'); } }
 append(...list: FakeNode[]) { for (const n of list) { n.detach(); n.parentNode = this; this.nodes.push(n); } if (list.length) notify(this, 'childList'); }
 add(option: FakeNode) { this.append(option); }
 replaceChildren(...list: FakeNode[]) { for (const c of [...this.nodes]) c.detach(); this.append(...list); }
 before(...list: FakeNode[]) { const p = this.parentNode; if (!p) throw Error('detached'); for (const n of list) { n.detach(); n.parentNode = p; p.nodes.splice(p.nodes.indexOf(this), 0, n); } notify(p, 'childList'); }
 replaceWith(...list: FakeNode[]) { this.before(...list); this.detach(); }
 remove() { this.detach(); }
 addEventListener(t: string, fn: (e: unknown) => void) { this.listeners.set(t, [...(this.listeners.get(t) ?? []), fn]); }
 fire(t: string, e: unknown = {}) { for (const fn of this.listeners.get(t) ?? []) fn(e); }
 all(): FakeNode[] { return [this, ...this.nodes.flatMap(n => n.all())]; }
 querySelector(sel: string) { return this.all().slice(1).find(n => n.tagName === sel) ?? null; }
 querySelectorAll(sel:string){return this.all().slice(1).filter(n=>n.tagName===sel);}
 scrollIntoView() {}
 focus() { focus.node = this; }
}
class FakeOption extends FakeNode { constructor(text = '', value = '') { super('option'); this.textContent = text; this.value = value; } }

/** A window's setInterval/clearInterval, run by hand (`tick`), so the no-MutationObserver fallback is deterministic. */
class FakeTimers {
 created = 0; private next = 1; readonly live = new Map<number, { fn: () => void; ms: number }>();
 setInterval = (fn: () => void, ms: number) => { this.created++; const id = this.next++; this.live.set(id, { fn, ms }); return id; };
 clearInterval = (id: number) => { this.live.delete(id); };
 tick() { for (const t of [...this.live.values()]) t.fn(); }
}
/** The page's window: by default a MutationObserver like a browser; `observer: false` is an environment without one. */
type Env = { observer?: boolean; timers?: FakeTimers };
/** Same structure as personal/index.html (the shell test checks the ids against the file). */
function page(env: Env = {}) {
 const body = new FakeNode('body'), html = new FakeNode('html');
 const el = (tag: string, id = '', children: FakeNode[] = [], text = '') => { const n = new FakeNode(tag); n.id = id; n.textContent = text; n.append(...children); return n; };
 const main = el('main', '', [
  el('header', '', [el('span', '', [], 'zeroOS'), el('h1', '', [], 'Personal workspace')]),
  el('p', 'status', [], 'Preparing secure sign-in…'),
  el('section', 'approval', [el('h2', '', [], 'Waiting for approval'), el('output', 'readback')]),
  el('section', 'signin', [el('h2', '', [], 'Sign in on this device'), el('p', 'session-policy'), el('button', 'login', [], 'Use passkey'), el('details', 'enrollment', [el('summary'), el('label', '', [el('input', 'invitation')]), el('button', 'enroll', [], 'Create passkey')])]),
  el('section', 'content', [
   (() => { const a = el('div', '', [el('button', 'reload', [], 'Refresh'), el('button', 'logout', [], 'Sign out')]); a.className = 'actions'; return a; })(),
   el('h2', '', [], 'Projects'), el('div', 'projects'), el('label', '', [el('input', 'project-name')]), el('button', 'create-project', [], 'Create Project'),
   el('h2', '', [], 'Conversations'), el('p', 'reply-availability'), el('label', '', [el('select', 'project-select')]), el('button', 'create-text', [], 'New conversation'), el('div', 'texts'),
  ]),
 ]);
 body.append(main); html.append(body);
 const byId = (id: string) => html.all().find(n => n.id === id) ?? null;
 byId('approval')!.hidden = true; byId('content')!.hidden = true;
 const documentListeners = new Map<string, Set<(event: { key?: string; preventDefault?(): void; target?: unknown }) => void>>();
 const doc = {
  addEventListener(type: string, listener: (event: { key?: string; preventDefault?(): void; target?: unknown }) => void) { if (!documentListeners.has(type)) documentListeners.set(type, new Set()); documentListeners.get(type)!.add(listener); },
  removeEventListener(type: string, listener: (event: { key?: string; preventDefault?(): void; target?: unknown }) => void) { documentListeners.get(type)?.delete(listener); },
  fire(type: string, event: { key?: string; preventDefault?(): void; target?: unknown }) { for (const listener of [...documentListeners.get(type) ?? []]) listener(event); },
  listenerCount(type: string) { return documentListeners.get(type)?.size ?? 0; },
  documentElement: { dataset: {} as Record<string, string | undefined> }, getElementById: byId,
  createElement: (tag: string) => new FakeNode(tag), createComment: () => new FakeNode('#comment', true),
  querySelectorAll: (tag: string) => servedAuthorityMeta(tag) ?? html.all().filter(n => n.tagName === tag),
  defaultView: { ...(env.observer === false ? {} : { MutationObserver: FakeMutationObserver }), ...(env.timers ? { setInterval: env.timers.setInterval, clearInterval: env.timers.clearInterval } : {}) },
  get activeElement() { return focus.node && shownInDoc(focus.node) ? focus.node : body; },
 };
 return { html, doc, byId };
}
const phoneMatchMedia: MatchMedia = q => ({ matches: q !== PHONE_QUERIES.landscape && q !== SHELL_WIDE_QUERY, addEventListener() {}, removeEventListener() {} });

let bundle: Promise<string> | undefined;
const compile = () => bundle ??= build({
 entryPoints: ['personal/main.ts'], bundle: true, write: false, format: 'iife', platform: 'browser',
 plugins: [{ name: 'fake-browser-storage', setup(b) { b.onLoad({ filter: /client\/personalClient\.ts$/ }, async args => ({ contents: (await fs.readFile(args.path, 'utf8')).replace(/export async function browserIdentity\(origin:string\):[\s\S]*$/, 'export async function browserIdentity(){return (globalThis as any).__identity();}'), loader: 'ts' }));
  // Test-only handle on the shell main.ts mounted, so destroy() can be exercised on the real wiring.
  b.onLoad({ filter: /personal\/ui\/phoneShell\.ts$/ }, async args => ({ contents: (await fs.readFile(args.path, 'utf8')).replace('export function mountPhone(', 'function mountPhoneInner(') + '\nexport function mountPhone(a: any, b: any) { const s = mountPhoneInner(a, b); (globalThis as any).__shell = s; return s; }\n', loader: 'ts' })); } }],
}).then(r => r.outputFiles[0].text);

const SESSION = 's_abcdefghijkl';
type Server = { contextExtra?: Record<string, unknown>; override?: (path: string) => Promise<Response | undefined>; passkeyError?: Error; contextSessionId?: string; principal: string; titles: string[]; down: boolean; passkey: boolean; replies: boolean; seen: string[]; bodies: Record<string, unknown>; chat?: Promise<unknown>; request?: unknown; projects: Array<{ id: string; name: string }>; seed: Record<string, StoredMessage[]> };
async function boot(t: TestContext, options: Partial<Server> = {}, env: Env = {}) {
 registrations = []; focus.node = null;
 const p = page(env);
 const server: Server = { principal: 'person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', titles: [], down: false, passkey: true, replies: true, seen: [], bodies: {}, projects: [], seed: {}, ...options };
 const workspace: ConversationWorkspace = { schemaVersion: 1, revision: 1, access: 'user', currentId: '', savedAt: 1, conversations: [] };
 const setTitles = (titles: string[]) => {
  workspace.conversations = titles.map((title, i) => {
   const id = 'c' + i;
   const existing = workspace.conversations.find(c => c.id === id);
   return existing ? { ...existing, title } : { id, title, messages: server.seed[id] ?? [], createdAt: 1, updatedAt: 1, experience: 'zeroos' };
  });
  if (!workspace.conversations.some(c => c.id === workspace.currentId)) workspace.currentId = workspace.conversations[0]?.id ?? '';
 };
 setTitles(server.titles);
 // Some reply tests inject intentionally malformed assistant metadata at the HTTP boundary.
 const chat = (id: string): { messages: unknown[] } => {
  const row = workspace.conversations.find(c => c.id === id);
  assert.ok(row, 'saved conversation ' + id);
  return row;
 };
 const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
 const reply = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
 const fetch = async (url: string, init?: { body?: string }) => {
  const path = url.replace('https://zeroos.home.arpa:8443', '');
  server.seen.push(path);
  const overridden = await server.override?.(path); if (overridden) return overridden;
  if (init?.body) server.bodies[path] = JSON.parse(init.body);
  if (server.down) throw new TypeError('fetch failed');
  if (path === '/login/begin') return reply({ id: 'attempt', challenge: 'AAAA', origin: 'https://zeroos.home.arpa:8443', rpId: 'zeroos.home.arpa' });
  if (path === '/login/finish') return reply({ sessionId: SESSION, expiresAt: Date.now()+12*60*60_000 });
  if (path === '/projects') return reply({ revision: 1, projects: server.projects });
  if (path === '/conversations/create') { setTitles([...workspace.conversations.map(c => c.title), 'New']); workspace.revision++; return reply({ ok: true }); }
  if (path === '/conversations?access=user') return reply({ workspace });
  if (path === '/conversations/save') {
   const body = server.bodies[path] as Record<string, unknown>;
   if (body.expectedRevision !== workspace.revision) return new Response(null, { status: 409 });
   const saved = applyPersonalChatEdit(structuredClone(workspace), body);
   Object.assign(workspace, saved, { revision: workspace.revision + 1 });
   return reply({ workspace });
  }
  if (path === '/chat') return reply(await server.chat);
  if (path === '/chat/cancel') return reply({ ok: true });
  if (path.startsWith('/chat/requests?requestId=') && server.request) return reply(server.request);
  // The server may add fields; main.ts must forward only the four existing ones.
  if (path === '/context'||path === '/context?activity=user') return reply({ principal: server.principal, label: 'Personal', sessionId: server.contextSessionId ?? SESSION, repliesAvailable: server.replies, role: 'super', capabilities: ['video', 'power'], ...server.contextExtra });
  return new Response(JSON.stringify({ ok: false }), { status: 404 });
 };
 const buffer = () => new Uint8Array([1]).buffer;
 const credentials = { get: async () => { if (server.passkeyError) throw server.passkeyError; return server.passkey ? { id: 'cred', rawId: buffer(), getClientExtensionResults: () => ({}), response: { clientDataJSON: buffer(), authenticatorData: buffer(), signature: buffer(), userHandle: null } } : null; } };
 // Register ownership before compilation, boot waits or assertions can fail.
 const timeouts = new Set<ReturnType<typeof setTimeout>>();
 const pagehide: Array<() => void> = [], pageshow: Array<(e:{persisted:boolean})=>void> = [];
 const tab=new Map<string,string>();let descriptor:{sessionId:string}|null=null;
 const ownedTimeout: typeof setTimeout = ((callback: () => void, delay?: number) => {
  const id = setTimeout(() => { timeouts.delete(id); callback(); }, delay);
  timeouts.add(id); return id;
 }) as typeof setTimeout;
 const ownedClearTimeout: typeof clearTimeout = (id) => { clearTimeout(id); timeouts.delete(id as ReturnType<typeof setTimeout>); };
 const sandbox = {
  document: p.doc, window: { sessionStorage:{getItem:(k:string)=>tab.get(k)??null,setItem:(k:string,v:string)=>tab.set(k,v),removeItem:(k:string)=>tab.delete(k)},addEventListener(event: string, fn: () => void) { if (event === 'pagehide') pagehide.push(fn); if(event==='pageshow')pageshow.push(fn); }, matchMedia: phoneMatchMedia }, location: { origin: 'https://zeroos.home.arpa:8443', hash: '', pathname: '/', search: '' }, history: { replaceState() {} },
  navigator: { credentials }, Option: FakeOption, crypto: globalThis.crypto, console, setTimeout: ownedTimeout, clearTimeout: ownedClearTimeout, TextEncoder, TextDecoder, URL, Response, AbortController, atob, btoa, fetch, structuredClone,
  __identity: async () => ({ key, credentialId: 'cred', saveCredential: async () => {},readResume:async()=>descriptor,rememberSession:async(sessionId:string)=>{descriptor={sessionId};return true;},forgetSession:async(id:string)=>{if(descriptor?.sessionId===id)descriptor=null;} }),
 };
 t.after(() => {
  for (const close of pagehide) close();
  (sandbox as { __shell?: { destroy(): void; openDrawer(): void; closeDrawer(): void } }).__shell?.destroy();
  for (const id of timeouts) clearTimeout(id);
  timeouts.clear();
 });
 vm.runInContext(await compile(), vm.createContext(sandbox));
 const until = async (what: string, ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise(r => setTimeout(r, 5)); assert.ok(ok(), 'timed out waiting for ' + what); };
 const status = () => p.byId('status')!.textContent ?? '';
 await until('boot', () => /Use your passkey/.test(status()));
 assert.equal(p.doc.documentElement.dataset.layout, 'phone', 'the guarded mount ran');
 const find = (pred: (n: FakeNode) => boolean) => p.html.all().find(pred);
 const signIn = async () => { p.byId('login')!.onclick!(); await until('signed in', () => /^Signed in\./.test(status()));
  // Seeded legacy-shell cases exercise an already-open saved chat. Fresh passkey sign-in itself always opens a blank composer.
  if(server.titles.length){
   tab.set('zeroos-personal-tab-chat-v1',JSON.stringify({principal:server.principal,sessionId:SESSION,id:'c0'}));
   for(const hide of pagehide)hide();for(const show of pageshow)show({persisted:true});
   await until('reopened seeded chat',()=>p.byId('content')!.dataset.entryChat==='c0'&&!p.byId('create-text')!.disabled);
  }
  await new Promise(r => setTimeout(r, 5)); };
 return {
  p, server, workspace, setTitles, chat, until, status, signIn, find,
  video: () => find(n => n.dataset.mode === 'video'),
  planned: () => p.html.all().filter(n => n.className === 'navrow' && n.dataset.capability).map(n => n.dataset.capability),
  unreachable: () => find(n => n.className === 'hidden-content' && n.parentNode?.className === 'phone-chrome')!,
  rows: () => p.byId('texts')!.children,
  shell: () => (sandbox as { __shell?: { destroy(): void; openDrawer(): void; closeDrawer(): void } }).__shell!,
  lines: () => p.html.all().filter(n => n.className === 'statusline').map(n => [n.textContent, n.dataset.tone ?? 'none']),
 };
}

test('(a) the real /context flow reaches the shell and optional management stays closed by default', async (t) => {
 const f = await boot(t);
 assert.deepEqual(f.planned(), [], 'before /context: closed default');
 await f.signIn();
 assert.ok(f.server.seen.includes('/context'), 'the real /context read ran');
 assert.deepEqual(f.planned(), [], 'RB3 B1 (retargeted): planned capabilities are no drawer rows; the drawer lists only what the person may use');
 assert.deepEqual(f.find(n => n.className === 'drawer')!.children.filter(n => n.className === 'navrow' && n.dataset.screen && !n.hidden).map(n => n.dataset.screen), ['chat', 'history', 'projects'], 'RB3 B1: a User sees Chat, History and Projects only');
 assert.equal(f.find(n => n.className.split(' ').includes('capabilities-note'))!.hidden, true, 'Settings shows the capability list, not the waiting note');
 assert.ok(f.find(n => n.className === 'capabilities')!.all().some(n => n.getAttribute('data-capability') === 'chat-replies'), 'Settings lists the capabilities');
 const main = await fs.readFile(new URL('../personal/main.ts', import.meta.url), 'utf8');
 assert.equal(main.match(/phone\?\.setContext\(/g)?.length, 1, 'one phone context consumer');
 assert.doesNotMatch(main, /showPower/, 'no power source exists');
});

test('(b) RB3 M3 (retargeted from the Video chip): main.ts passes the verified features/canPower/powerAvailable to the shell; no Video chip for anyone', async (t) => {
 const shownRows = (f: Awaited<ReturnType<typeof boot>>) => f.p.html.all().filter(n => n.className === 'navrow' && n.dataset.screen && !n.hidden).map(n => n.dataset.screen);
 const owner = await boot(t);
 await owner.signIn();
 assert.equal(owner.video(), undefined, 'no Video chip'); assert.deepEqual(owner.planned(), []);
 assert.deepEqual(shownRows(owner), ['chat', 'history', 'projects'], 'no 0007 fields: server defaults');
 const off = await boot(t, { contextExtra: { features: { chat: false, projects: true }, canPower: true, powerAvailable: true } });
 await off.signIn();
 assert.deepEqual(shownRows(off), ['projects'], 'features.chat=false from /context hides Chat and History');
 assert.equal(off.find(n => n.className === 'phone-power')!.hidden, false, 'powerAvailable AND canPower reach the shell');
 off.p.byId('logout')!.onclick!();
 await off.until('signed out', () => /Signed out on this page/.test(off.status()));
 await new Promise(r => setTimeout(r, 5));
 assert.deepEqual(shownRows(off), ['chat', 'history', 'projects'], 'sign-out drops the context (closed default)');
 assert.equal(off.find(n => n.className === 'phone-power')!.hidden, true);
 const flagOff = await boot(t, { contextExtra: { canPower: true, powerAvailable: false } });
 await flagOff.signIn();
 assert.equal(flagOff.find(n => n.className === 'phone-power')!.hidden, true, 'RB3: flag off, no Restart / Shut down');

 const other = await boot(t, { principal: 'personal-member' });
 other.p.byId('login')!.onclick!();
 await other.until('unverified context refused', () => /response could not be confirmed/.test(other.status()));
 assert.equal(other.p.byId('content')!.hidden, true, 'unverified principal never reveals private content');
 assert.equal(other.video(), undefined, 'any other principal: hidden');
 assert.deepEqual(other.planned(), [], 'an unknown principal is no context at all');
 assert.ok(!other.p.html.all().some(n => /Video/.test(n.textContent ?? '') || /Video/.test(n.getAttribute('aria-label') ?? '')), 'no Video text anywhere');
});

test("(c) a network failure shows Can't reach zeroOS, never the stopped copy; the next /context clears it", async (t) => {
 const f = await boot(t);
 await f.signIn();
 assert.equal(f.unreachable().hidden, true);
 f.server.down = true;
 f.p.byId('reload')!.onclick!();
 await f.until('failure handled', () => f.p.byId('content')!.hidden && f.p.byId('signin')!.hidden === false);
 const panel = f.unreachable();
 assert.equal(panel.hidden, false, "Can't reach zeroOS is shown");
 assert.match(panel.all().map(n => n.textContent).join(' '), new RegExp(UNREACHABLE_TITLE));
 const everything = f.p.html.all().map(n => n.textContent ?? '').join(' ');
 assert.ok(!everything.includes(STOPPED_TITLE) && !everything.includes(STOPPED_BODY), 'never the stopped copy');
 assert.equal(f.find(n => n.className === 'stopped-screen')!.hidden, true);
 f.server.down = false;
 await f.signIn();
 assert.equal(f.unreachable().hidden, true, 'a /context reply clears it');
 assert.equal(f.find(n => n.dataset.line === 'connection')!.dataset.tone, 'ok', 'and the context is back (RB3 M3: no Video chip to look for)');
});

test("(c') a cancelled passkey or a sign-out is not shown as Can't reach zeroOS", async (t) => {
 const f = await boot(t, { passkey: false });
 f.p.byId('login')!.onclick!();
 await f.until('cancel', () => /No passkey response was returned/.test(f.status()));
 assert.equal(f.unreachable().hidden, true);
 f.server.passkey = true; await f.signIn();
 f.p.byId('logout')!.onclick!();
 await f.until('signed out', () => /Signed out on this page/.test(f.status()));
 assert.equal(f.unreachable().hidden, true);
});

test('(d) the History search filter survives a main.ts re-render', async (t) => {
 const f = await boot(t, { titles: ['Alpha trip', 'Beta notes', 'Alpha budget'] });
 await f.signIn();
 f.find(n => n.className === 'navrow' && n.dataset.screen === 'history')!.fire('click');
 const search = f.find(n => n.className === 'history-search')!;
 search.value = 'alpha'; search.fire('input');
 const visible = () => f.rows().filter(r => !r.hidden).map(r => r.querySelector('input')!.value);
 assert.deepEqual(visible(), ['Alpha trip', 'Alpha budget']);
 const before = f.rows()[0];
 f.setTitles(['Alpha trip', 'Beta notes', 'Alpha budget', 'Gamma']);
 f.p.byId('reload')!.onclick!();
 await f.until('re-render', () => f.rows().length === 4 && f.rows()[0] !== before);
 await new Promise(r => setTimeout(r, 5));
 assert.deepEqual(visible(), ['Alpha trip', 'Alpha budget'], 'fresh rows are filtered too');
 assert.equal(search.value, 'alpha');
 f.find(n => n.className === 'navrow' && n.dataset.screen === 'chat')!.fire('click');
 assert.deepEqual(visible(), ['Alpha trip'], 'Chat shows only the target thread');
 f.find(n => n.className === 'navrow' && n.dataset.screen === 'history')!.fire('click');
 assert.equal(f.rows().filter(r => r.hidden).length, 0, 'leaving History cleared the filter');
});

const cls = (n: FakeNode, c: string) => n.className.split(' ').includes(c);
test('(e) pinned composer: the active reply box, Send and Stop are MOVED into .phone-composer, restored on desktop, draft kept', async (t) => {
 const f = await boot(t, { titles: ['One', 'Two'] });
 await f.signIn();
 const composer = f.find(n => n.className === 'phone-composer')!;
 const all = (c: string) => f.p.html.all().filter(n => cls(n, c));
 const [one] = f.rows();
 const draft = composer.children[0], send = composer.all().find(n => cls(n, 'reply-send'))!, stop = composer.all().find(n => cls(n, 'reply-stop'))!;
 assert.ok(cls(draft, 'reply-draft'), 'the reply box is pinned first in the composer');
 assert.deepEqual(composer.children.map(n => n.className), ['reply-draft', 'actions'], 'RB3 (retargeted): no "coming later" dictation/voice chips; only the draft and its actions');
 assert.equal(send.dataset.replySend, 'c0'); assert.equal(stop.dataset.replyStop, 'c0');
 assert.equal(send.tagName, 'button'); assert.equal(typeof send.onclick, 'function', 'main.ts listener is on the moved node');
 assert.deepEqual([all('reply-draft').length, all('reply-send').length, all('reply-stop').length], [2, 2, 2], 'moved, never cloned');
 assert.ok(!one.children.some(n => cls(n, 'reply-draft')), 'gone from its article');
 assert.ok(one.nodes.some(n => n.isComment), 'a placeholder marks the original spot');
 assert.ok(f.rows()[1].children.some(n => cls(n, 'reply-draft')), 'the other conversation keeps its own inline');
 assert.deepEqual(f.rows().map(r => r.hidden), [false, true], 'Chat shows only the target thread; the other row is hidden, not removed');
 assert.equal(stop.hidden, true, 'Stop logic unchanged: no reply in flight');
 assert.equal(send.disabled, true, 'empty draft');
 draft.value = 'hello'; draft.oninput!();
 assert.equal(send.disabled, false, 'main.ts controls() still drives the moved Send (repliesAvailable)');
 // Layout flip to desktop and back.
 f.find(n => n.className === 'navrow layout-toggle')!.fire('click');
 assert.equal(f.p.doc.documentElement.dataset.layout, 'desktop');
 assert.deepEqual(one.children.map(n => n.className || n.tagName).slice(-3), ['reply-draft', 'reply-send', 'reply-stop'], 'restored in order');
 assert.ok(one.children.includes(draft) && one.children.includes(send) && one.children.includes(stop), 'the same nodes are back');
 assert.equal(one.nodes.filter(n => n.isComment).length, 0, 'placeholders removed');
 assert.equal(draft.value, 'hello', 'draft survives the flip');
 assert.deepEqual(composer.children.map(n => n.className), [], 'RB3 (retargeted): no chips remain on desktop');
 f.find(n => n.className === 'layout-toggle')!.fire('click');
 assert.equal(f.p.doc.documentElement.dataset.layout, 'phone');
 assert.equal(composer.children[0], draft, 'pinned again'); assert.equal(draft.value, 'hello');
 // main.ts re-render: fresh nodes are pinned, the draft comes back from main.ts drafts, the old nodes are not left behind.
 f.p.byId('reload')!.onclick!();
 await f.until('re-render', () => f.rows()[0] !== one);
 await new Promise(r => setTimeout(r, 5));
 const fresh = composer.children[0];
 assert.ok(fresh !== draft && cls(fresh, 'reply-draft'), 're-render: the new reply box is pinned');
 assert.equal(fresh.value, 'hello', 'draft survives the re-render');
 assert.equal(composer.all().find(n => cls(n, 'reply-send'))!.dataset.replySend, 'c0');
 assert.equal(draft.parentNode, one, 'the stale node went back to its detached article');
 assert.deepEqual([all('reply-draft').length, all('reply-send').length], [2, 2]);
 // Sign-out empties the composer.
 f.p.byId('logout')!.onclick!();
 await f.until('signed out', () => /Signed out on this page/.test(f.status()));
 await new Promise(r => setTimeout(r, 5));
 assert.deepEqual(composer.children.map(n => n.className), [], 'RB3 (retargeted): no chips remain on desktop');
});

test('(e2) the pinned Send stays disabled when replies are not available', async (t) => {
 const f = await boot(t, { titles: ['One'], replies: false });
 await f.signIn();
 const composer = f.find(n => n.className === 'phone-composer')!;
 const draft = composer.children[0], send = composer.all().find(n => cls(n, 'reply-send'))!;
 draft.value = 'hello'; draft.oninput!();
 assert.equal(send.disabled, true);
});

test("(f) status tray: data-tone warn/ok; 'Connected to this Mac' only after a verified /context; cleared on unreachable and sign-out", async (t) => {
 const f = await boot(t);
 assert.deepEqual(f.lines(), [['zeroOS: not signed in', 'warn'], ['Connection not confirmed yet', 'none']]);
 await f.signIn();
 assert.deepEqual(f.lines(), [['zeroOS: signed in', 'ok'], ['Connected to this Mac', 'ok']]);
 f.server.down = true;
 f.p.byId('reload')!.onclick!();
 await f.until('failure handled', () => f.p.byId('content')!.hidden);
 await new Promise(r => setTimeout(r, 5));
 assert.deepEqual(f.lines(), [['zeroOS: sign-in not confirmed', 'warn'], [UNREACHABLE_TITLE, 'warn']]);
 f.server.down = false;
 await f.signIn();
 assert.deepEqual(f.lines()[1], ['Connected to this Mac', 'ok']);
 f.p.byId('logout')!.onclick!();
 await f.until('signed out', () => /Signed out on this page/.test(f.status()));
 await new Promise(r => setTimeout(r, 5));
 assert.deepEqual(f.lines(), [['zeroOS: not signed in', 'warn'], ['Connection not confirmed yet', 'none']]);

 // Signed in, but /context does not verify (unknown principal): never "Connected".
 const other = await boot(t, { principal: 'personal-member' });
 other.p.byId('login')!.onclick!();
 await other.until('unverified context refused', () => /response could not be confirmed/.test(other.status()));
 assert.equal(other.p.byId('content')!.hidden, true, 'unverified principal never reveals private content');
 assert.equal(other.p.byId('content')!.hidden, true, 'content stays hidden');
 assert.deepEqual(other.lines(), [['zeroOS: sign-in not confirmed', 'warn'], ['Connection not confirmed yet', 'none']]);
 assert.ok(!other.p.html.all().some(n => n.textContent === 'Connected to this Mac'), 'no Connected anywhere');
});

test('(d) Send and Stop still work after the move: the real main.ts handlers fire from inside .phone-composer', async (t) => {
 let finish!: (v: unknown) => void;
 const f = await boot(t, { titles: ['One', 'Two'], chat: new Promise(r => { finish = r; }) });
 await f.signIn();
 const composer = f.find(n => n.className === 'phone-composer')!;
 const pinned = (c: string) => composer.all().find(n => cls(n, c))!;
 pinned('reply-draft').value = 'hi there'; pinned('reply-draft').oninput!();
 assert.equal(pinned('reply-send').disabled, false, 'Send enabled for a draft');
 pinned('reply-send').onclick!();
 await f.until('/chat dispatched', () => f.server.seen.includes('/chat'));
 await new Promise(r => setTimeout(r, 5));
 const saved = f.workspace;
 assert.equal((f.server.bodies['/conversations/save'] as {conversationId: string}).conversationId, saved.currentId);
 assert.equal(saved.revision, 2);
 assert.equal(saved.currentId, 'c0', 'main.ts sendTurn ran for the pinned conversation');
 assert.equal(saved.conversations[0].messages[0].content, 'hi there', 'with the pinned draft text');
 assert.equal(pinned('reply-draft').value, '', 'main.ts cleared the draft after saving');
 const stop = pinned('reply-stop');
 assert.equal(stop.dataset.replyStop, 'c0');
 assert.equal(stop.hidden, false, 'main.ts controls() shows the pinned Stop while the reply runs');
 assert.equal(pinned('reply-send').disabled, true, 'Send disabled while busy');
 stop.onclick!();
 await f.until('/chat/cancel', () => f.server.seen.includes('/chat/cancel'));
 const requestId = (f.server.bodies['/chat'] as { requestId: string }).requestId;
 assert.deepEqual(f.server.bodies['/chat/cancel'], { requestId }, 'main.ts stopReply ran for the active request');
 finish({ requestId, status: 'cancelled' });
 await f.until('stopped', () => /^Stopped\./.test(f.status()));
 await new Promise(r => setTimeout(r, 5));
 assert.equal(pinned('reply-stop').hidden, true, 'Stop hidden again');
 assert.equal(composer.children[0].className, 'reply-draft', 'still pinned after the re-render');
});

test('(b2) destroy restores the moved nodes to their article', async (t) => {
 const f = await boot(t, { titles: ['One'] });
 await f.signIn();
 const [one] = f.rows();
 const composer = f.find(n => n.className === 'phone-composer')!;
 const draft = composer.children[0]; draft.value = 'keep me';
 const shell = f.shell();
 shell.destroy();
 assert.deepEqual(one.children.slice(-3).map(n => n.className), ['reply-draft', 'reply-send', 'reply-stop'], 'restored in order');
 assert.equal(one.children.at(-3), draft, 'the same node');
 assert.equal(draft.value, 'keep me');
 assert.equal(one.nodes.filter(n => n.isComment).length, 0);
 assert.ok(!composer.all().some(n => cls(n, 'reply-draft')));
});

const inDoc = (n: FakeNode, root: FakeNode) => { for (let x: FakeNode | null = n; x; x = x.parentNode) if (x === root) return true; return false; };
type Fixture = Awaited<ReturnType<typeof boot>>;
async function reload(f: Fixture) {
 const button = f.p.byId('reload')!;
 await f.until('Refresh available', () => !button.disabled);
 const from = f.server.seen.length;
 button.onclick!();
 await f.until('reload', () => f.server.seen.slice(from).includes('/context?activity=user'));
 // A dispatched context request is not settlement of the saved-history/request reads.
 await f.until('Refresh settled', () => !button.disabled);
}
const go = (f: Fixture, screen: string) => f.find(n => n.className === 'navrow' && n.dataset.screen === screen)!.fire('click');
const shown = (f: Fixture) => f.rows().filter(r => !r.hidden).map(r => r.querySelector('input')!.value);
const pinned = (f: Fixture, c: string) => f.find(n => n.className === 'phone-composer')!.all().find(n => cls(n, c));
const target = (f: Fixture) => pinned(f, 'reply-send')?.dataset.replySend;
const screenOf = (f: Fixture) => f.p.html.all().find(n => n.className === 'phone-screen' && !n.hidden)?.dataset.screen;
/** Tap a History row on its thread area (the event bubbles to the shell-owned list). */
function tap(f: Fixture, title: string, on: 'thread' | 'title' = 'thread') {
 const row = f.rows().find(r => r.querySelector('input')!.value === title)!;
 const hit = on === 'title' ? row.querySelector('input')! : row.children.find(n => cls(n, 'reply-history'))!;
 f.find(n => n.className === 'phone-list' && n.parentNode?.dataset.screen === 'history')!.fire('click', { target: hit });
}

test('(g) "No projects yet." shows while #projects is empty, signed in on the phone only', async (t) => {
 const f = await boot(t);
 const empty = f.find(n => n.className === 'phone-empty' && n.textContent === NO_PROJECTS)!;
 assert.equal(empty.parentNode!.className, 'phone-projects', 'inside the Projects screen');
 assert.equal(empty.hidden, true, 'not before sign-in');
 await f.signIn();
 assert.equal(empty.hidden, false, 'shown with no projects');
 f.server.projects = [{ id: 'p1', name: 'Trip' }]; await reload(f);
 assert.equal(empty.hidden, true, 'hidden once a project exists');
 f.server.projects = []; await reload(f);
 assert.equal(empty.hidden, false, 'back when the list is empty again');
 const root = f.p.html;
 f.find(n => n.className === 'navrow layout-toggle')!.fire('click');
 assert.equal(empty.hidden, true, 'hidden on desktop'); assert.ok(!inDoc(empty, root), 'and out of the document');
 f.find(n => n.className === 'layout-toggle')!.fire('click');
 assert.ok(inDoc(empty, root) && !empty.hidden, 'phone again: shown');
 f.p.byId('logout')!.onclick!();
 await f.until('signed out', () => /Signed out on this page/.test(f.status()));
 await new Promise(r => setTimeout(r, 5));
 assert.equal(empty.hidden, true, 'hidden after sign-out');
 await f.signIn();
 assert.equal(empty.hidden, false, 'shown after signing in again');
 f.shell().destroy();
 assert.ok(empty.hidden && !inDoc(empty, root), 'destroy hides and removes it');
});

test('(h) "No messages yet. Type below to start." shows above the composer for an empty target conversation', async (t) => {
 const none = await boot(t);
 await none.signIn();
 assert.equal(none.find(n => n.className === 'phone-empty' && n.textContent === NO_MESSAGES)!.hidden, false, 'the unsaved blank composer has no messages yet');
 const f = await boot(t, { titles: ['One'] });
 const empty = f.find(n => n.className === 'phone-empty' && n.textContent === NO_MESSAGES)!;
 const composer = f.find(n => n.className === 'phone-composer')!;
 assert.equal(empty.parentNode, composer.parentNode, 'same screen as the composer');
 assert.equal(empty.parentNode!.dataset.screen, 'chat');
 const siblings = composer.parentNode!.children;
 assert.equal(siblings[0], empty, 'first on the Chat screen, above the tools and thread (not under the sticky composer)');
 assert.deepEqual(siblings.map(n => n.className), ['phone-empty', 'phone-chat-tools', 'phone-list', 'phone-composer'], 'RB3 M3: no mode chips');
 assert.equal(empty.hidden, true, 'not before sign-in');
 await f.signIn();
 assert.equal(empty.hidden, false, 'shown for a conversation with no messages');
 f.chat('c0').messages = [{ id: 'm1', role: 'user', content: 'hello', createdAt: 1 }]; await reload(f);
 assert.equal(f.rows()[0].all().filter(n => cls(n, 'turn')).length, 1, 'the turn is rendered');
 assert.equal(empty.hidden, true, 'hidden once it has a message');
 f.chat('c0').messages = []; await reload(f);
 assert.equal(empty.hidden, false, 'back when empty');
 const root = f.p.html;
 f.find(n => n.className === 'navrow layout-toggle')!.fire('click');
 assert.ok(empty.hidden && !inDoc(empty, root), 'desktop: hidden and removed');
 f.find(n => n.className === 'layout-toggle')!.fire('click');
 assert.ok(inDoc(empty, root) && !empty.hidden, 'phone again: shown');
 f.shell().destroy();
 assert.ok(empty.hidden && !inDoc(empty, root), 'destroy hides and removes it');
});

test('(i) R02-M1: Chat shows only the target thread; the others are hidden (not removed) and a History tap picks one', async (t) => {
 const f = await boot(t, { titles: ['One', 'Two', 'Three'] });
 await f.signIn();
 const rows = [...f.rows()];
 assert.deepEqual(shown(f), ['One'], 'only the target thread above the composer');
 assert.equal(target(f), 'c0', 'the composer acts on the shown thread');
 assert.equal(f.rows().length, 3, 'the others are still in #texts');
 go(f, 'history');
 assert.deepEqual(shown(f), ['One', 'Two', 'Three'], 'History lists every conversation');
 tap(f, 'Two', 'title');
 assert.equal(screenOf(f), 'history', 'tapping the title field edits it; no pick');
 tap(f, 'Two');
 assert.equal(screenOf(f), 'chat', 'a tap opens Chat');
 assert.deepEqual(shown(f), ['Two'], 'with the picked thread');
 assert.equal(target(f), 'c1', 'and the composer now targets it');
 assert.ok(!rows[1].children.some(n => cls(n, 'reply-draft')) && rows[0].children.some(n => cls(n, 'reply-draft')), 'reply boxes moved accordingly');
 f.find(n => n.className === 'navrow layout-toggle')!.fire('click');
 assert.deepEqual(rows.map(r => r.hidden), [false, false, false], 'desktop: every row is back');
 f.find(n => n.className === 'layout-toggle')!.fire('click');
 assert.deepEqual(shown(f), ['Two'], 'phone again: same target');
 f.shell().destroy();
 assert.deepEqual(rows.map(r => r.hidden), [false, false, false], 'destroy: every row is back');
});

test('(j) R02-L1: the target is stable across re-renders; it changes for a new in-flight conversation or New conversation', async (t) => {
 let finish!: (v: unknown) => void;
 const f = await boot(t, { titles: ['One', 'Two', 'Three'], chat: new Promise(r => { finish = r; }) });
 await f.signIn();
 go(f, 'history'); tap(f, 'Three');
 const draft = pinned(f, 'reply-draft')!;
 draft.value = 'keep me'; draft.oninput!();
 for (const round of [1, 2]) {
  const before = f.rows()[2];
  await reload(f);
  assert.ok(f.rows()[2] !== before, 're-render ' + round + ' made fresh rows');
  assert.equal(target(f), 'c2', 're-render ' + round + ': target unchanged');
  assert.deepEqual(shown(f), ['Three'], 're-render ' + round + ': same thread shown');
  assert.equal(pinned(f, 'reply-draft')!.value, 'keep me', 're-render ' + round + ': draft survives');
 }
 // A reply started from One's inline box on History: One is in flight, so it becomes the target.
 go(f, 'history');
 const one = f.rows()[0], inline = one.children.find(n => cls(n, 'reply-draft'))!;
 inline.value = 'from history'; inline.oninput!();
 one.children.find(n => cls(n, 'reply-send'))!.onclick!();
 await f.until('/chat dispatched', () => f.server.seen.includes('/chat'));
 await new Promise(r => setTimeout(r, 10));
 go(f, 'chat');
 assert.equal(target(f), 'c0', 'the in-flight conversation is the target');
 assert.deepEqual(shown(f), ['from history']);
 assert.equal(pinned(f, 'reply-stop')!.hidden, false, 'its Stop is shown');
 const requestId = (f.server.bodies['/chat'] as { requestId: string }).requestId;
 finish({ requestId, status: 'cancelled' });
 await f.until('settled', () => pinned(f, 'reply-stop')!.hidden);
 await reload(f);
 assert.equal(target(f), 'c0', 'stays on it after the reply ends');
 // New chat stays local until the first message is saved.
 const writesBefore = f.server.seen.filter(path => path === '/conversations/create' || path === '/conversations/save').length;
 const create = f.p.byId('create-text')!;
 create.fire('click'); create.onclick!();
 await f.until('empty draft rendered', () => f.rows().length === 4 && target(f) !== 'c0');
 const draftId = target(f);
 assert.ok(draftId && !['c0', 'c1', 'c2'].includes(draftId), 'new local identity selected');
 assert.deepEqual(shown(f), ['']);
 create.fire('click'); create.onclick!();
 assert.equal(target(f), draftId);
 assert.equal(f.rows().length, 4, 'repeated New chat reuses the same draft');
 assert.equal(f.server.seen.filter(path => path === '/conversations/create' || path === '/conversations/save').length, writesBefore);
 await reload(f);
 assert.equal(target(f), draftId, 'refreshing from the server keeps the unsent local selection');
 go(f, 'history'); tap(f, 'Three');
 assert.equal(pinned(f, 'reply-draft')!.value, 'keep me', "Three's draft is still there");
});

test('(k) R02-L1: if the target disappears, the first row becomes the target, visibly', async (t) => {
 const f = await boot(t, { titles: ['One', 'Two', 'Three'] });
 await f.signIn();
 go(f, 'history'); tap(f, 'Three');
 assert.equal(target(f), 'c2');
 f.setTitles(['One', 'Two']); await reload(f);
 assert.equal(target(f), 'c0', 'deterministic fallback: the first row');
 assert.deepEqual(shown(f), ['One'], 'the shown thread changes with it');
 f.setTitles(['One', 'Two', 'Three']); await reload(f);
 assert.equal(target(f), 'c0', 'a returning conversation does not take it back');
});

test('(l) Send and Stop act on the shown target (a picked, non-first conversation) through main.ts', async (t) => {
 let finish!: (v: unknown) => void;
 const f = await boot(t, { titles: ['One', 'Two', 'Three'], chat: new Promise(r => { finish = r; }) });
 await f.signIn();
 go(f, 'history'); tap(f, 'Two');
 assert.deepEqual(shown(f), ['Two']);
 pinned(f, 'reply-draft')!.value = 'to two'; pinned(f, 'reply-draft')!.oninput!();
 pinned(f, 'reply-send')!.onclick!();
 await f.until('/chat dispatched', () => f.server.seen.includes('/chat'));
 await new Promise(r => setTimeout(r, 10));
 const saved = f.workspace;
 assert.equal((f.server.bodies['/conversations/save'] as {conversationId: string}).conversationId, saved.currentId);
 assert.equal(saved.revision, 2);
 assert.equal(saved.currentId, 'c1', 'main.ts sendTurn ran for the shown conversation');
 assert.equal(saved.conversations.find(c => c.id === 'c1')!.messages.at(-1)!.content, 'to two');
 assert.ok(saved.conversations.filter(c => c.id !== 'c1').every(c => c.messages.length === 0), 'no other conversation touched');
 assert.deepEqual(shown(f), ['to two'], 'the selected conversation now carries its first-message title');
 const stop = pinned(f, 'reply-stop')!;
 assert.equal(stop.dataset.replyStop, 'c1'); assert.equal(stop.hidden, false);
 stop.onclick!();
 await f.until('/chat/cancel', () => f.server.seen.includes('/chat/cancel'));
 const requestId = (f.server.bodies['/chat'] as { requestId: string }).requestId;
 assert.deepEqual(f.server.bodies['/chat/cancel'], { requestId }, 'Stop cancelled the shown conversation\'s request');
 finish({ requestId, status: 'cancelled' });
 await f.until('stopped', () => /^Stopped\./.test(f.status()));
 await new Promise(r => setTimeout(r, 5));
 assert.equal(target(f), 'c1', 'still the target afterwards');
});

test('(m) PB13: closing the drawer returns focus to the menu button (Escape, scrim, a drawer row), not <body>', async (t) => {
 const f = await boot(t, { titles: ['One'] });
 await f.signIn();
 const menu = f.find(n => n.className === 'menu-btn')!, drawer = f.find(n => n.className === 'drawer')!, scrim = f.find(n => n.className === 'drawer-scrim')!;
 const active = () => (f.p.doc as unknown as { activeElement: FakeNode }).activeElement;
 const open = () => { menu.focus(); menu.fire('keydown', { key: 'Enter', preventDefault() {} }); assert.equal(drawer.hidden, false, 'Enter opens the drawer'); };
 open();
 const row = drawer.children.find(n => n.dataset.screen === 'projects')!; // RB3 B1 (retargeted): Settings is Super-only
 row.focus(); assert.equal(active(), row);
 f.p.doc.fire('keydown', { key: 'Escape', target: drawer });
 assert.equal(drawer.hidden, true, 'Escape closes it');
 assert.equal(active(), menu, 'Escape: focus back on Open menu');
 assert.equal(menu.getAttribute('aria-label'), 'Open menu');
 open(); scrim.focus(); scrim.fire('click');
 assert.ok(drawer.hidden && active() === menu, 'scrim: focus back on Open menu');
 open(); row.focus(); row.fire('click');
 assert.ok(drawer.hidden && active() === menu, 'a drawer row: focus back on Open menu');
 assert.equal(f.find(n => n.className === 'phone-screen' && !n.hidden)!.dataset.screen, 'projects');
 open(); menu.fire('click');
 assert.ok(drawer.hidden && active() === menu, 'the menu button itself closes it and keeps focus');
 const title = f.rows()[0].querySelector('input')!;
 open(); title.focus(); scrim.fire('click');
 assert.equal(active(), menu, 'scrim close always returns focus to the menu');
});

test('(n) PB16 (RB3 M3 retarget): with a verified /context through main.ts, Settings lists only what is on; before it, only the note', async (t) => {
 const f = await boot(t);
 const caps = f.find(n => n.className === 'capabilities')!, note = f.find(n => cls(n, 'capabilities-note'))!;
 assert.equal(caps.hidden, true, 'before /context: no list');
 assert.equal(note.hidden, false);
 assert.equal(note.textContent, 'This list appears once zeroOS confirms your session on this phone.', 'the note explains why');
 assert.equal(caps.getAttribute('data-capabilities'), 'none');
 await f.signIn();
 assert.ok(f.server.seen.includes('/context'));
 assert.equal(caps.hidden, false, 'after /context: the list is shown'); assert.equal(note.hidden, true, 'and the note is not');
 assert.equal(caps.getAttribute('data-capabilities'), 'verified');
 const items = caps.all().filter(n => n.tagName === 'li');
 const row = (id: string) => { const li = items.find(n => n.getAttribute('data-capability') === id); assert.ok(li, 'row ' + id); return li!; };
 const text = (li: FakeNode) => li.all().map(n => n.textContent).join('|');
 assert.deepEqual(items.map(n => n.getAttribute('data-capability')), ['chat-replies', 'saved-conversations', 'projects']);
 for (const id of ['chat-replies', 'saved-conversations', 'projects']) assert.equal(row(id).getAttribute('data-status'), 'available', id);
 assert.doesNotMatch(caps.all().map(n => n.textContent).join('|'), /Coming later|Voice conversation|Health companion|planned|Video|Not available/i, 'RB3 M3: no planned, later or unavailable rows');
 const groups = caps.all().filter(n => n.tagName === 'section').map(n => n.getAttribute('data-group'));
 assert.deepEqual(groups, ['features']);
 assert.match(text(row('projects')), /Projects/);
 // A non-owner principal (not verified): no list, the note stays.
 const other = await boot(t, { principal: 'personal-member' });
 other.p.byId('login')!.onclick!();
 await other.until('unverified context refused', () => /response could not be confirmed/.test(other.status()));
 assert.equal(other.p.byId('content')!.hidden, true, 'unverified principal never reveals private content');
 assert.equal(other.find(n => n.className === 'capabilities')!.hidden, true);
 assert.equal(other.find(n => cls(n, 'capabilities-note'))!.hidden, false);
});

/**
 * Keep a reply in flight across main.ts re-renders: /chat answers "completed" with an assistant message the saved
 * history lacks, so main.ts keeps the request (PERSONAL_UNCERTAIN, Stop still shown); Refresh then runs recover(),
 * which re-renders and asks /chat/requests: "running" keeps it in flight, "completed" ends it.
 */
async function holdInFlight(f: Fixture, finish: (v: unknown) => void) {
 const requestId = (f.server.bodies['/chat'] as { requestId: string }).requestId;
 const from = f.server.seen.length;
 finish({ requestId, status: 'completed', assistant: { id: 'not-saved' } });
 await f.until('re-rendered while in flight', () => f.server.seen.slice(from).includes('/context'));
 await f.until('kept in flight', () => /not confirmed/.test(f.status()));
 await new Promise(r => setTimeout(r, 10));
 return requestId;
}
const stopOf = (f: Fixture, i: number) => () => { const row = f.rows()[i]; return row === undefined ? undefined : (row.children.find(n => cls(n, 'reply-stop')) ?? pinned(f, 'reply-stop'))!; };

for (const delayedRefresh of [false, true]) test('(o) R2V2-L2: an explicit History pick wins over an older in-flight reply, across re-renders and when it completes' + (delayedRefresh ? ' with delayed saved-history response' : ''), async (t) => {
 let finish!: (v: unknown) => void;
 const f = await boot(t, { titles: ['One', 'Two', 'Three'], chat: new Promise(r => { finish = r; }) });
 await f.signIn();
 assert.equal(target(f), 'c0');
 pinned(f, 'reply-draft')!.value = 'to one'; pinned(f, 'reply-draft')!.oninput!();
 pinned(f, 'reply-send')!.onclick!();
 await f.until('/chat dispatched', () => f.server.seen.includes('/chat'));
 await new Promise(r => setTimeout(r, 10));
 assert.equal(target(f), 'c0', 'One is in flight and shown');
 assert.equal(pinned(f, 'reply-stop')!.hidden, false);
 go(f, 'history'); tap(f, 'Two');
 assert.equal(screenOf(f), 'chat');
 assert.equal(target(f), 'c1', 'the tap wins: Chat does not snap back to the in-flight One');
 assert.deepEqual(shown(f), ['Two']);
 const oneStop = stopOf(f, 0);
 const requestId = await holdInFlight(f, finish);
 assert.equal(oneStop()!.hidden, false, 'One is still in flight after that re-render');
 assert.equal(target(f), 'c1', 'still Two'); assert.deepEqual(shown(f), ['Two']);
 f.server.request = { requestId, status: 'running' };
 if (delayedRefresh) {
  let delayedRead = false;
  f.server.override = async pathname => {
   if (pathname === '/context?activity=user') delayedRead = true;
   if (pathname === '/conversations?access=user' && delayedRead) {
    delayedRead = false;
    await new Promise(resolve => setTimeout(resolve, 80));
   }
   return undefined;
  };
 }
 for (const round of [1, 2]) {
  await reload(f);
  assert.equal(oneStop()!.hidden, false, 're-render ' + round + ': One is still in flight');
  assert.equal(target(f), 'c1', 're-render ' + round + ': still Two');
  assert.deepEqual(shown(f), ['Two'], 're-render ' + round + ': still showing Two');
 }
 f.server.request = { requestId, status: 'completed' };
 await reload(f);
 await f.until('One settled', () => /^Saved\./.test(f.status()) && oneStop()!.hidden);
 await new Promise(r => setTimeout(r, 10));
 assert.equal(target(f), 'c1', "One's reply ending does not move the target");
 await reload(f);
 assert.equal(target(f), 'c1', 'nor does the next re-render');
 assert.deepEqual(shown(f), ['Two']);
 // A new reply in One, started after the pick, takes the target (its earlier flight is forgotten).
 go(f, 'history');
 const one = f.rows()[0], inline = one.children.find(n => cls(n, 'reply-draft'))!;
 inline.value = 'again'; inline.oninput!();
 const chats = f.server.seen.filter(x => x === '/chat').length;
 one.children.find(n => cls(n, 'reply-send'))!.onclick!();
 await f.until('second /chat', () => f.server.seen.filter(x => x === '/chat').length > chats);
 await new Promise(r => setTimeout(r, 10));
 go(f, 'chat');
 assert.equal(target(f), 'c0', 'the newer reply in One is the target');
});

test('(p) R2V2-L2: with no fresher pick, an in-flight reply holds the target across re-renders; one started after a pick takes it', async (t) => {
 let finish!: (v: unknown) => void;
 const f = await boot(t, { titles: ['One', 'Two', 'Three'], chat: new Promise(r => { finish = r; }) });
 await f.signIn();
 go(f, 'history'); tap(f, 'Three');
 assert.equal(target(f), 'c2', 'picked');
 // Later than the pick: a reply started from Two's inline box on History.
 go(f, 'history');
 const two = f.rows()[1], inline = two.children.find(n => cls(n, 'reply-draft'))!;
 inline.value = 'from history'; inline.oninput!();
 two.children.find(n => cls(n, 'reply-send'))!.onclick!();
 await f.until('/chat dispatched', () => f.server.seen.includes('/chat'));
 await new Promise(r => setTimeout(r, 10));
 go(f, 'chat');
 assert.equal(target(f), 'c1', 'the in-flight reply, newer than the pick, is the target');
 assert.equal(pinned(f, 'reply-stop')!.hidden, false);
 const requestId = await holdInFlight(f, finish);
 assert.equal(target(f), 'c1', 'it holds across the re-render'); assert.equal(pinned(f, 'reply-stop')!.hidden, false, 'still in flight');
 f.server.request = { requestId, status: 'running' };
 for (const round of [1, 2]) {
  await reload(f);
  assert.equal(target(f), 'c1', 're-render ' + round + ': it holds');
  assert.deepEqual(shown(f), ['from history'], 're-render keeps the selected chat and its saved first-message title');
 }
 f.server.request = { requestId, status: 'completed' };
 await reload(f);
 await f.until('settled', () => /^Saved\./.test(f.status()) && pinned(f, 'reply-stop')!.hidden);
 await reload(f);
 assert.equal(target(f), 'c1', 'and stays after it ends (R02-L1)');
});

test('(q) F12: without MutationObserver the timer fallback still updates empty states, the History filter and the tray', async (t) => {
 const timers = new FakeTimers();
 const f = await boot(t, { titles: ['Alpha trip', 'Beta notes'] }, { observer: false, timers });
 assert.equal(timers.live.size, 1, 'one fallback interval, only because there is no MutationObserver');
 const projectsEmpty = f.find(n => n.className === 'phone-empty' && n.textContent === NO_PROJECTS)!;
 const title = () => f.find(n => n.className === 'title' && n.parentNode?.className === 'p-top')?.textContent;
 assert.equal(projectsEmpty.hidden, true, 'signed out');
 await f.signIn(); timers.tick();
 assert.equal(projectsEmpty.hidden, false, 'signed in, no projects: shown');
 assert.notEqual(title(), 'Sign in', 'the title follows sign-in');
 assert.equal(f.lines()[0][1], 'ok', 'the tray follows sign-in');
 f.server.projects = [{ id: 'p1', name: 'Trip' }]; await reload(f); timers.tick();
 assert.equal(projectsEmpty.hidden, true, 'hidden once a project exists');
 go(f, 'history');
 const search = f.find(n => n.className === 'history-search')!;
 search.value = 'alpha'; search.fire('input');
 assert.deepEqual(shown(f), ['Alpha trip']);
 const historyEmpty = f.find(n => n.className === 'phone-empty' && n.textContent === 'No matches.')!;
 f.setTitles(['Alpha trip', 'Beta notes', 'Alpha budget']); await reload(f); timers.tick();
 assert.deepEqual(shown(f), ['Alpha trip', 'Alpha budget'], 'fresh rows are filtered too');
 search.value = 'zzz'; search.fire('input');
 assert.equal(historyEmpty.hidden, false, 'No matches.');
 f.setTitles(['zzz']); await reload(f); timers.tick();
 assert.equal(historyEmpty.hidden, true, 'a re-render with a match clears it');
 search.value = ''; search.fire('input');
 go(f, 'chat');
 // Closed default without an observer: nothing is pinned, so no row is hidden on Chat and the reply boxes stay inline.
 assert.equal(target(f), undefined); assert.deepEqual(shown(f), ['zzz']);
 f.p.byId('logout')!.onclick!();
 await f.until('signed out', () => /Signed out on this page/.test(f.status()));
 timers.tick();
 assert.equal(projectsEmpty.hidden, true, 'sign-out hides it');
 assert.equal(title(), 'Sign in');
 f.shell().destroy();
 assert.equal(timers.live.size, 0, 'destroy clears the interval');
 // No observer and no timers: still mounts, nothing throws.
 const bare = await boot(t, { titles: ['One'] }, { observer: false });
 await bare.signIn();
 assert.equal(bare.p.doc.documentElement.dataset.layout, 'phone');
});


test('(r) L1: MutationObserver handles changes without creating any fallback interval', async (t) => {
 const timers = new FakeTimers();
 const f = await boot(t, { titles: ['One'] }, { timers });
 assert.equal(timers.created, 0, 'no fallback timer at mount with MutationObserver');
 await f.signIn();
 assert.equal(target(f), 'c0', 'observer pins the signed-in row');
 f.setTitles(['One', 'Two']); await reload(f);
 assert.equal(f.rows().length, 2, 'observer handles the real re-render');
 assert.equal(timers.created, 0, 'no fallback timer during observer updates');
});

test('(s) L2: no MutationObserver leaves Send and Stop inline and usable', async (t) => {
 const timers = new FakeTimers();
 let finish!: (value: unknown) => void;
 const f = await boot(t, { titles: ['One', 'Two'], chat: new Promise(r => { finish = r; }) }, { observer: false, timers });
 await f.signIn(); timers.tick();
 const composer = f.find(n => n.className === 'phone-composer')!;
 const inline = (name: string) => f.rows()[1].all().find(n => n.className === name)!;
 const assertInline = () => {
  assert.equal(composer.all().some(n => /^(reply-draft|reply-send|reply-stop)$/.test(n.className)), false, 'no reply controls are pinned without MutationObserver');
  assert.equal(inline('reply-send').parentNode, f.rows()[1]);
  assert.equal(inline('reply-stop').parentNode, f.rows()[1]);
 };
 assertInline();
 // An explicit History pick reaches mountComposer even without observer callbacks (F12).
 go(f, 'history'); tap(f, 'Two');
 assert.equal(screenOf(f), 'chat', 'the delegated History click was handled');
 assertInline();
 inline('reply-draft').value = 'Inline reply'; inline('reply-draft').oninput!();
 assert.equal(inline('reply-send').disabled, false);
 inline('reply-send').onclick!();
 await f.until('inline chat request', () => f.server.seen.includes('/chat')); timers.tick();
 assertInline();
 assert.equal((f.server.bodies['/chat'] as { conversationId: string }).conversationId, 'c1');
 assert.equal(inline('reply-stop').hidden, false); assert.equal(inline('reply-stop').disabled, false);
 inline('reply-stop').onclick!();
 await f.until('inline cancellation', () => f.server.seen.includes('/chat/cancel'));
 assert.match(f.status(), /^Stopping/);
 finish({ requestId: (f.server.bodies['/chat'] as { requestId: string }).requestId, status: 'cancelled' });
 await f.until('inline stopped', () => /^Stopped\./.test(f.status())); timers.tick();
 assertInline(); assert.equal(inline('reply-stop').hidden, true);
});


for (const focused of ['menu-btn', 'drawer-scrim']) test(`Round2 PB13: document Escape closes from ${focused} and removes its listener`, async (t) => {
 const f = await boot(t); const menu = f.find(n => n.className === 'menu-btn')!, drawer = f.find(n => n.className === 'drawer')!;
 assert.equal(f.p.doc.listenerCount('keydown'), 0, 'no document listener while closed');
 menu.fire('click'); assert.equal(drawer.hidden, false);
 assert.equal(f.p.doc.listenerCount('keydown'), 1, 'one listener while open');
 f.shell().openDrawer(); assert.equal(f.p.doc.listenerCount('keydown'), 1, 'repeated open does not add listeners');
 const target = f.find(n => n.className === focused)!; target.focus();
 let prevented = false;
 f.p.doc.fire('keydown', { key: 'Escape', target, preventDefault() { prevented = true; } });
 assert.equal(drawer.hidden, true, 'Escape closes even outside the drawer');
 assert.ok(f.p.doc.activeElement === menu, 'Escape returns focus to the menu'); assert.equal(prevented, true);
 assert.equal(f.p.doc.listenerCount('keydown'), 0, 'close removes the document listener');
 prevented = false; f.p.doc.fire('keydown', { key: 'Escape', preventDefault() { prevented = true; } });
 assert.equal(prevented, false, 'closed drawer does not intercept Escape');
});

test('Round2 PB13: scrim is outside Tab order; close and destroy release the document listener', async (t) => {
 const f = await boot(t); const menu = f.find(n => n.className === 'menu-btn')!, scrim = f.find(n => n.className === 'drawer-scrim')!;
 menu.fire('click');
 assert.equal(scrim.getAttribute('tabindex'), '-1');
 assert.equal(menu.getAttribute('tabindex'), '0', 'the Close menu control remains keyboard reachable');
 assert.equal(menu.getAttribute('aria-label'), 'Close menu');
 f.p.doc.fire('keydown', { key: 'a', target: menu }); assert.equal(f.p.doc.listenerCount('keydown'), 1, 'ordinary keys leave it open');
 scrim.fire('click'); assert.equal(f.p.doc.listenerCount('keydown'), 0, 'scrim close removes listener');
 menu.fire('click'); f.shell().closeDrawer(); assert.equal(f.p.doc.listenerCount('keydown'), 0, 'API close removes listener');
 menu.fire('click'); f.shell().destroy(); assert.equal(f.p.doc.listenerCount('keydown'), 0, 'destroy while open removes listener');
});

test('Round2 DA15: stopping before dispatch reports saved message and no reply started, not a confirmed stop', async (t) => {
 const f = await boot(t, { titles: ['One'] }); await f.signIn();
 const draft = pinned(f, 'reply-draft')!; draft.value = 'Keep my message'; draft.oninput!();
 pinned(f, 'reply-send')!.onclick!();
 assert.equal(pinned(f, 'reply-stop')!.disabled, false); pinned(f, 'reply-stop')!.onclick!();
 assert.match(f.status(), /^Stopping/);
 await f.until('save completed', () => /Your message was saved; no reply was started|Message saved\. No reply was started/.test(f.status()));
 assert.equal(f.server.seen.includes('/chat'), false); assert.equal(f.server.seen.includes('/chat/cancel'), false);
 assert.equal((f.chat('c0').messages.at(-1) as { content: string }).content, 'Keep my message');
 assert.equal(f.status(), 'Message saved. No reply was started.');
 assert.doesNotMatch(f.status(), /Stopped/);
});

for (const reason of ['length', 'eos', undefined, 'invented'] as const) test(`Next6 Personal real phone page shows only confirmed live length (${reason ?? 'missing'})`, async t => {
 let finish!: (value: unknown) => void;
 const f = await boot(t, { titles: ['One', 'Two'], chat: new Promise(resolve => { finish = resolve; }) }); await f.signIn();
 const draft = pinned(f, 'reply-draft')!; draft.value = 'Public question'; draft.oninput!(); pinned(f, 'reply-send')!.onclick!();
 await f.until('dispatched', () => f.server.seen.includes('/chat'));
 const body = f.server.bodies['/chat'] as { requestId: string; conversationId: string; userMessageId: string };
 const assistant = { id: 'answer-live', role: 'assistant', content: 'Public answer', createdAt: 3 };
 f.chat(body.conversationId).messages.push(assistant);
 finish({ origin: { id: body.requestId, access: 'user', conversationId: body.conversationId, userMessageId: body.userMessageId, capability: 'chat', mode: 'chat' }, status: 'completed', assistant, result: { ok: true, completionReason: reason } });
 await f.until('saved outcome', () => f.status() === 'Saved.');
 const markers = () => f.p.html.all().filter(n => n.getAttribute('data-reply-shortened') !== null);
 assert.equal(markers().length, reason === 'length' ? 1 : 0);
 if (reason === 'length') {
  assert.equal(markers()[0].textContent, 'Reply was shortened');
  assert.ok(markers()[0].parentNode?.all().some(n => n.textContent === 'Public answer'), 'notice belongs to actual canonical assistant turn');
  assert.equal(markers()[0].getAttribute('role'), null, 'per-message description is static');
 }
 assert.equal(f.chat(body.conversationId).messages.filter((m: unknown) => (m as { id: string }).id === assistant.id).length, 1);
 assert.ok(!JSON.stringify(f.server.bodies['/conversations/save']).includes('completionReason'), 'no metadata writes');
 if (reason === 'length') {
  f.server.override = async path => (path === '/context'||path === '/context?activity=user') ? new Response('{', { status: 200 }) : undefined;
  f.p.byId('reload')!.onclick!(); await f.until('uncertain private view hidden', () => f.p.byId('content')!.hidden);
  f.server.override = undefined; f.p.byId('login')!.onclick!(); await f.until('fresh context after uncertainty', () => !f.p.byId('content')!.hidden);
  assert.equal(markers().length, 0, 'uncertain view clears live completion buffer; saved history stays unknown');
 }
 f.p.byId('logout')!.onclick!(); await f.until('signed out', () => f.p.byId('content')!.hidden);
 await f.until('signed-out shell projection cleared', () => markers().length === 0);
 assert.equal(markers().length, 0, 'sign-out clears all principal completion presentation');
});

for (const scenario of ['wrong-request', 'wrong-conversation', 'wrong-access', 'cancelled', 'failed', 'save_failed'] as const) test(`Next6 Personal length cannot override ${scenario}`, async t => {
 let finish!: (value: unknown) => void;
 const f = await boot(t, { titles: ['One'], chat: new Promise(resolve => { finish = resolve; }) }); await f.signIn();
 const draft = pinned(f, 'reply-draft')!; draft.value = 'Public question'; draft.oninput!(); pinned(f, 'reply-send')!.onclick!();
 await f.until('dispatched', () => f.server.seen.includes('/chat'));
 const body = f.server.bodies['/chat'] as { requestId: string; conversationId: string; userMessageId: string };
 const assistant = { id: 'candidate-answer', role: 'assistant', content: 'Public answer', createdAt: 3 };
 const status = scenario.startsWith('wrong-') ? 'completed' : scenario;
 if (status === 'completed') f.chat(body.conversationId).messages.push(assistant);
 finish({ origin: { id: scenario === 'wrong-request' ? 'stale' : body.requestId, access: scenario === 'wrong-access' ? 'admin' : 'user', conversationId: scenario === 'wrong-conversation' ? 'other' : body.conversationId, userMessageId: body.userMessageId, capability: 'chat', mode: 'chat' }, status, assistant, result: { ok: true, completionReason: 'length' } });
 await f.until('settled', () => f.status() !== 'Working…');
 assert.equal(f.p.html.all().filter(n => n.getAttribute('data-reply-shortened') !== null).length, 0);
 if (status !== 'completed') assert.notEqual(f.status(), 'Saved.');
});

test('Next6 Personal rejoin reads the same confirmed live length snapshot after transport uncertainty', async t => {
 let reject!: (error: Error) => void;
 const f = await boot(t, { titles: ['One'], chat: new Promise((_resolve, fail) => { reject = fail; }) }); await f.signIn();
 const draft = pinned(f, 'reply-draft')!; draft.value = 'Public question'; draft.oninput!(); pinned(f, 'reply-send')!.onclick!();
 await f.until('dispatched', () => f.server.seen.includes('/chat'));
 const body = f.server.bodies['/chat'] as { requestId: string; conversationId: string; userMessageId: string };
 reject(new TypeError('Synthetic lost response'));
 await f.until('uncertain', () => f.status() !== 'Working…' && !f.p.byId('reload')!.disabled);
 const assistant = { id: 'rejoined-answer', role: 'assistant', content: 'Public rejoined answer', createdAt: 3 };
 f.chat(body.conversationId).messages.push(assistant);
 f.server.request = { origin: { id: body.requestId, access: 'user', conversationId: body.conversationId, userMessageId: body.userMessageId, mode: 'chat', capability: 'chat' }, status: 'completed', assistant, result: { ok: true, completionReason: 'length' } };
 f.p.byId('reload')!.onclick!(); await f.until('rejoined', () => f.status() === 'Saved.');
 const markers = f.p.html.all().filter(n => n.getAttribute('data-reply-shortened') !== null);
 assert.equal(markers.length, 1); assert.equal(markers[0].textContent, 'Reply was shortened');
 assert.equal(f.server.seen.filter(path => path === '/chat').length, 1, 'no replay');
});

test('Next6 refresh HTTP401 asks for sign-in without calling host unreachable', async t => {
 const status = 401;
 const f = await boot(t, { titles: ['Private conversation'], seed: { c0: [{ id: 'private', role: 'user', content: 'PRIVATE_VISIBLE_SENTINEL', createdAt: 1 }] } }); await f.signIn();
 f.server.override = async path => (path === '/context'||path === '/context?activity=user') ? Response.json({ ok: false, code: 'ZEROOS-IDENTITY-001', error: { message: 'INTERNAL_ACCOUNT_REASON' } }, { status }) : undefined; // A9: only this code signs out
 f.p.byId('reload')!.onclick!(); await f.until('refusal', () => f.p.byId('content')!.hidden);
 await f.until('stale rows cleared', () => !f.p.html.all().some(n => n.textContent === 'PRIVATE_VISIBLE_SENTINEL'));
 assert.equal(f.unreachable().hidden, true, 'received refusal is not unreachable');
 assert.match(f.status(), /not accepted|Sign in/i); assert.doesNotMatch(f.status(), /INTERNAL|blocked|expired|Stopped/);
 assert.ok(!f.lines().some(([text]) => text === 'Connected to this Mac'));
 assert.equal(f.p.byId('login')!.textContent, 'Use passkey');
});

// RB3 delta4 (2): a 403 on GET /context never signs out; it shows the not-allowed text and is not "unreachable".
test('Next6 refresh HTTP403 on /context keeps the session, shows the not-allowed text and is not unreachable', async t => {
 const f = await boot(t, { titles: ['Private conversation'], seed: { c0: [{ id: 'private', role: 'user', content: 'PRIVATE_VISIBLE_SENTINEL', createdAt: 1 }] } }); await f.signIn();
 f.server.override = async path => (path === '/context'||path === '/context?activity=user') ? Response.json({ ok: false, error: { message: 'INTERNAL_ACCOUNT_REASON' } }, { status: 403 }) : undefined;
 f.p.byId('reload')!.onclick!(); await f.until('not allowed', () => f.status() === "You don't have access to this.");
 assert.equal(f.unreachable().hidden, true, 'received refusal is not unreachable');
 assert.doesNotMatch(f.status(), /INTERNAL|blocked|expired|Stopped|Sign in/);
 assert.equal(f.server.seen.filter(x => x === '/logout').length, 0, 'no sign-out request');
 f.server.override = undefined; f.p.byId('reload')!.onclick!(); await f.until('same session still works', () => !f.p.byId('content')!.hidden && f.status() !== "You don't have access to this.");
 assert.equal(f.server.seen.filter(x => x === '/login/finish').length, 1, 'no new sign-in was needed');
});

test('Next6 malformed refresh hides private view until matching fresh context; retry never logs in or writes', async t => {
 const f = await boot(t, { titles: ['Private conversation'], seed: { c0: [{ id: 'private', role: 'assistant', content: 'PRIVATE_VISIBLE_SENTINEL', createdAt: 1 }] } }); await f.signIn();
 const loginCount = f.server.seen.filter(x => x === '/login/finish').length;
 f.server.override = async path => (path === '/context'||path === '/context?activity=user') ? new Response('{', { status: 200 }) : undefined;
 f.p.byId('reload')!.onclick!(); await f.until('hidden', () => f.p.byId('content')!.hidden);
 assert.match(f.status(), /response|confirmed/i); assert.doesNotMatch(f.status(), /Signed out|Stopped/);
 assert.equal(f.unreachable().hidden, true); assert.equal(f.p.byId('create-text')!.disabled, true);
 assert.equal(f.p.byId('login')!.textContent, 'Retry connection');
 f.server.override = undefined; f.server.contextSessionId = 's_mnopqrstuvwx'; f.p.byId('login')!.onclick!();
 await f.until('mismatched context refused', () => !f.p.byId('login')!.disabled);
 assert.equal(f.p.byId('content')!.hidden, true, 'another session context cannot reveal private data');
 f.server.contextSessionId = undefined; f.p.byId('login')!.onclick!(); await f.until('fresh context', () => !f.p.byId('content')!.hidden);
 assert.equal(f.server.seen.filter(x => x === '/login/finish').length, loginCount);
 assert.equal(f.server.seen.filter(x => x === '/conversations/save').length, 0);
 assert.ok(f.lines().some(([text]) => text === 'Connected to this Mac'));
});

test('Next6 cancelled passkey exception is not a network or access refusal', async t => {
 const f = await boot(t, { passkeyError: Object.assign(new Error('PRIVATE_BROWSER_DETAIL'), { name: 'NotAllowedError' }) });
 f.p.byId('login')!.onclick!(); await f.until('ceremony ended', () => !f.p.byId('login')!.disabled);
 assert.match(f.status(), /No passkey response was returned/); assert.doesNotMatch(f.status(), /PRIVATE|not accepted|reach|Stopped/);
 assert.equal(f.unreachable().hidden, true); assert.equal(f.server.seen.includes('/login/finish'), false);
});

test('Next6 offline logout clears locally but never claims confirmed server sign-out', async t => {
 const f = await boot(t, { titles: ['Private conversation'] }); await f.signIn(); f.server.down = true; f.p.byId('logout')!.onclick!();
 await f.until('local logout', () => /Signed out on this page/.test(f.status()));
 assert.match(f.status(), /not confirmed/); assert.equal(f.p.byId('content')!.hidden, true); assert.equal(f.unreachable().hidden, true);
 assert.ok(!f.lines().some(([text]) => text === 'Connected to this Mac'));
 assert.equal(f.p.byId('login')!.textContent, 'Use passkey');
});

// RB3 M3 (contract "Shared knowledge on the phone reply path"): a settled reply whose snapshot says sharedKnowledge:true gets
// exactly one 'Answered using shared knowledge' note under its own assistant turn; any other value, or a snapshot for another
// request, shows nothing; a saved assistant turn carrying the flag shows it too; sign-out clears it.
for (const flag of [true, 'true', 1, false, undefined] as const) test(`RB3 M3 phone reply shows the shared-knowledge label only for sharedKnowledge === true (${JSON.stringify(flag) ?? "absent"})`, async t => {
 let finish!: (value: unknown) => void;
 const f = await boot(t, { titles: ['One'], chat: new Promise(resolve => { finish = resolve; }) }); await f.signIn();
 const draft = pinned(f, 'reply-draft')!; draft.value = 'Public question'; draft.oninput!(); pinned(f, 'reply-send')!.onclick!();
 await f.until('dispatched', () => f.server.seen.includes('/chat'));
 const body = f.server.bodies['/chat'] as { requestId: string; conversationId: string; userMessageId: string };
 const assistant = { id: 'answer-shared', role: 'assistant', content: 'Shared answer', createdAt: 3 };
 f.chat(body.conversationId).messages.push(assistant);
 finish({ origin: { id: body.requestId, access: 'user', conversationId: body.conversationId, userMessageId: body.userMessageId, capability: 'chat', mode: 'chat' }, status: 'completed', assistant, result: { ok: true, completionReason: 'eos' }, ...(flag === undefined ? {} : { sharedKnowledge: flag }) });
 await f.until('saved outcome', () => f.status() === 'Saved.');
 const labels = () => f.p.html.all().filter(n => n.getAttribute('data-shared-knowledge') !== null);
 assert.equal(labels().length, flag === true ? 1 : 0);
 assert.equal(f.p.html.all().filter(n => n.getAttribute('data-reply-shortened') !== null).length, 0, 'not shortened');
 if (flag === true) {
  assert.equal(labels()[0].textContent, 'Answered using shared knowledge');
  assert.ok(labels()[0].parentNode?.all().some(n => n.textContent === 'Shared answer'), 'the label belongs to the canonical assistant turn');
  f.server.override = async path => (path === '/context'||path === '/context?activity=user') ? new Response('{', { status: 200 }) : undefined;
  f.p.byId('reload')!.onclick!(); await f.until('uncertain private view hidden', () => f.p.byId('content')!.hidden);
  f.server.override = undefined; f.p.byId('login')!.onclick!(); await f.until('fresh context after uncertainty', () => !f.p.byId('content')!.hidden);
  assert.equal(labels().length, 0, 'an uncertain view clears the live shared-knowledge memory');
 }
 f.p.byId('logout')!.onclick!(); await f.until('signed out', () => f.p.byId('content')!.hidden);
 await f.until('cleared', () => labels().length === 0);
});

test('RB3 M3 phone: a snapshot for another request never labels a reply; a saved assistant turn with sharedKnowledge:true is labelled', async t => {
 let finish!: (value: unknown) => void;
 const f = await boot(t, { titles: ['One'], chat: new Promise(resolve => { finish = resolve; }) }); await f.signIn();
 const draft = pinned(f, 'reply-draft')!; draft.value = 'Public question'; draft.oninput!(); pinned(f, 'reply-send')!.onclick!();
 await f.until('dispatched', () => f.server.seen.includes('/chat'));
 const body = f.server.bodies['/chat'] as { requestId: string; conversationId: string; userMessageId: string };
 const assistant = { id: 'answer-other', role: 'assistant', content: 'Other answer', createdAt: 3 };
 f.chat(body.conversationId).messages.push(assistant);
 finish({ origin: { id: 'stale', access: 'user', conversationId: body.conversationId, userMessageId: body.userMessageId, capability: 'chat', mode: 'chat' }, status: 'completed', assistant, sharedKnowledge: true, result: { ok: true } });
 await f.until('settled', () => f.status() !== 'Working…');
 const labels = () => f.p.html.all().filter(n => n.getAttribute('data-shared-knowledge') !== null);
 assert.equal(labels().length, 0, 'wrong request: no label');
 f.chat(body.conversationId).messages.push({ id: 'saved-shared', role: 'assistant', content: 'Saved shared answer', createdAt: 4, sharedKnowledge: true });
 f.chat(body.conversationId).messages.push({ id: 'saved-user', role: 'user', content: 'User line', createdAt: 5, sharedKnowledge: true });
 f.p.byId('reload')!.onclick!(); await f.until('reloaded', () => labels().length > 0);
 assert.equal(labels().length, 1, 'only the assistant turn, never a user turn');
 assert.ok(labels()[0].parentNode?.all().some(n => n.textContent === 'Saved shared answer'));
});

// live-typing-1 (5), owner requirement (16 Nov 2026): the web page uses the app's approved lines: a kept reply that
// ended early shows the app's approved line under it, exactly (curly apostrophes U+2019); "Reply stopped" for Stop.
const KEPT_LINES = {
 stopped: 'Reply stopped',
 'timed-out': 'This reply took too long and wasn\u2019t finished. Your message is still in this chat.',
 stalled: 'This reply stopped partway and wasn\u2019t finished. Your message is still in this chat.',
 restarted: 'zeroOS restarted during this reply, so it wasn\u2019t finished. Your message is still in this chat.',
} as const;
const KEPT_CODES = { 'timed-out': 'PERSONAL_TIMED_OUT', stalled: 'PERSONAL_STALLED', restarted: 'PERSONAL_RUNTIME_RESTARTED' } as const;
async function endedEarlyRun(t: TestContext, settle: (body: { requestId: string; conversationId: string; userMessageId: string }, f: Awaited<ReturnType<typeof boot>>) => unknown) {
 let finish!: (value: unknown) => void;
 const f = await boot(t, { titles: ['One'], chat: new Promise(resolve => { finish = resolve; }) }); await f.signIn();
 const draft = pinned(f, 'reply-draft')!; draft.value = 'Public question'; draft.oninput!(); pinned(f, 'reply-send')!.onclick!();
 await f.until('dispatched', () => f.server.seen.includes('/chat'));
 finish(settle(f.server.bodies['/chat'] as { requestId: string; conversationId: string; userMessageId: string }, f));
 await f.until('settled', () => /^(Saved\.|No reply was saved)/.test(f.status()));
 return { f, markers: () => f.p.html.all().filter(n => n.getAttribute('data-reply-ended-early') !== null) };
}
for (const endedEarly of ['stopped', 'timed-out', 'stalled', 'restarted'] as const) test(`live-typing-1: a kept ${endedEarly} reply shows the app's exact line under it`, async t => {
 let kept!: { id: string; role: string; content: string; createdAt: number; endedEarly: string };
 const { f, markers } = await endedEarlyRun(t, (body, page) => {
  kept = { id: 'kept-answer', role: 'assistant', content: 'Typed part', createdAt: 3, endedEarly };
  page.chat(body.conversationId).messages.push(kept);
  const origin = { id: body.requestId, access: 'user', conversationId: body.conversationId, userMessageId: body.userMessageId, capability: 'chat', mode: 'chat' };
  return endedEarly === 'stopped'
   ? { origin, status: 'cancelled', assistant: kept, message: 'Generation cancelled.', result: { ok: false, cancelled: true, completionReason: 'cancelled', endedEarly } }
   : { origin, status: 'failed', assistant: kept, message: 'unused by the page', result: { ok: false, completionReason: 'failed', code: KEPT_CODES[endedEarly], endedEarly } };
 });
 await f.until('saved', () => f.status() === 'Saved.');
 await f.until('marker', () => markers().length === 1);
 assert.equal(markers()[0].textContent, KEPT_LINES[endedEarly]);
 assert.equal(markers()[0].getAttribute('data-reply-ended-early'), endedEarly);
 assert.ok(markers()[0].parentNode?.all().some(n => n.textContent === 'Typed part'), 'the line belongs to the kept reply');
 assert.equal(f.p.html.all().filter(n => n.getAttribute('data-reply-shortened') !== null).length, 0);
});
test('live-typing-1: PERSONAL_FAILURE_COPY is byte-unchanged and the app lines are in PRODUCT05_COPY', async () => {
 const { PERSONAL_FAILURE_COPY } = await import('../shared/contracts/personalReply.ts');
 const { PRODUCT05_COPY } = await import('../src/lib/zeroos/product05ChatState.ts');
 const { createHash } = await import('node:crypto');
 assert.equal(createHash('sha256').update(JSON.stringify(PERSONAL_FAILURE_COPY)).digest('hex'), '24f535629986ccea010c37eb25c0766f168c3134d2ca2b832e10a9b60dc397ab', 'same bytes as at affc282');
 assert.deepEqual([PRODUCT05_COPY.replyStopped, PRODUCT05_COPY.replyTimedOutKept, PRODUCT05_COPY.replyStalledKept, PRODUCT05_COPY.replyRestartedKept], Object.values(KEPT_LINES));
 for (const line of Object.values(KEPT_LINES).slice(1)) { assert.ok(line.includes('\u2019')); assert.ok(!line.includes("'")); }
});
for (const code of ['PERSONAL_TIMED_OUT', 'PERSONAL_STALLED', 'PERSONAL_RUNTIME_RESTARTED'] as const) test(`live-typing-1: ${code} with no kept text still shows the failure, no ended-early line`, async t => {
 const { PERSONAL_FAILURE_COPY } = await import('../shared/contracts/personalReply.ts');
 const { f, markers } = await endedEarlyRun(t, body => ({ origin: { id: body.requestId, access: 'user', conversationId: body.conversationId, userMessageId: body.userMessageId, capability: 'chat', mode: 'chat' }, status: 'failed', message: PERSONAL_FAILURE_COPY[code], result: { ok: false, completionReason: 'failed', code } }));
 assert.equal(f.status(), 'No reply was saved. Your message is saved; you can send another message.');
 assert.equal(markers().length, 0);
 assert.ok(!f.p.html.all().some(n => (Object.values(KEPT_LINES) as string[]).includes(n.textContent ?? '')));
});
