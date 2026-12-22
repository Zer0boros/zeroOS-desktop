/**
 * PRODUCT-05D: phone layout shell (personal/ui/phoneShell.ts) and access views (personal/ui/accessViews.ts).
 * Hand-written DOM fake that mirrors personal/index.html; no jsdom, no installs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { build } from 'esbuild';
import { LEGACY_PRIVATE_AUTHORITY, PERSONAL_ORIGIN_META } from '../shared/contracts/privateConnection.ts';
/** Connection07 W66: the served page carries <meta name="zeroos-personal-origin"> for the process authority (server/personalPreview.ts). */
const servedAuthorityMeta = (selector: string) => selector === `meta[name="${PERSONAL_ORIGIN_META}"]` ? [{ getAttribute: (name: string) => name === 'content' ? LEGACY_PRIVATE_AUTHORITY.origin : null }] : null;
import { NO_MATCHES, NOTHING_ON, POWER_LABELS, POWER_NOT_DONE, mountPhone, type ShellDocument } from '../personal/ui/phoneShell.ts';
import { PHONE_QUERIES, type MatchMedia } from '../personal/ui/phoneLayout.ts';
import { REMOTE_ACCESS_COPY, renderRemoteAccess, renderSessionPolicy, STOPPED_BODY, STOPPED_TITLE, UNREACHABLE_TITLE, isAuthoritativelyStopped } from '../personal/ui/accessViews.ts';
import { SESSION_POLICY_COPY, type VerifiedContext } from '../personal/ui/capabilityView.ts';

class FakeNode {
 id = ''; textContent: string | null = ''; hidden = false; className = ''; value = ''; type = ''; placeholder = ''; disabled = false; open = false;
 dataset: Record<string, string | undefined> = {}; attrs = new Map<string, string>(); parentNode: FakeNode | null = null; nodes: FakeNode[] = [];
 listeners = new Map<string, Array<(e: unknown) => void>>();
 onclick: (() => void) | undefined;
 constructor(readonly tagName: string, readonly isComment = false) {}
 get children() { return this.nodes.filter(n => !n.isComment); }
 setAttribute(n: string, v: string) { this.attrs.set(n, String(v)); }
 getAttribute(n: string) { return this.attrs.get(n) ?? null; }
 detach() { const p = this.parentNode; if (p) { p.nodes.splice(p.nodes.indexOf(this), 1); this.parentNode = null; } }
 append(...list: FakeNode[]) { for (const n of list) { n.detach(); n.parentNode = this; this.nodes.push(n); } }
 replaceChildren(...list: FakeNode[]) { for (const c of [...this.nodes]) c.detach(); this.append(...list); }
 before(...list: FakeNode[]) { const p = this.parentNode; if (!p) throw Error('detached'); for (const n of list) { n.detach(); n.parentNode = p; p.nodes.splice(p.nodes.indexOf(this), 0, n); } }
 replaceWith(...list: FakeNode[]) { this.before(...list); this.detach(); }
 remove() { this.detach(); }
 addEventListener(t: string, fn: (e: unknown) => void) { this.listeners.set(t, [...(this.listeners.get(t) ?? []), fn]); }
 fire(t: string, e: unknown = {}) { for (const fn of this.listeners.get(t) ?? []) fn(e); }
 all(): FakeNode[] { return [this, ...this.nodes.flatMap(n => n.all())]; }
 querySelector(sel: string) { return this.all().slice(1).find(n => n.tagName === sel) ?? null; }
 scrollIntoView() {}
 focus() {}
}
const ORIGINAL_BUTTONS = ['login', 'enroll', 'reload', 'logout', 'create-project', 'create-text'];
const IDS = ['status', 'approval', 'readback', 'signin', 'login', 'enrollment', 'invitation', 'enroll', 'content', 'reload', 'logout', 'projects', 'project-name', 'create-project', 'reply-availability', 'project-select', 'create-text', 'texts'];

/** Fake page mirroring personal/index.html (checked against the file in the first test). */
function page() {
 const body = new FakeNode('body'), html = new FakeNode('html');
 const el = (tag: string, id = '', children: FakeNode[] = [], text = '') => { const n = new FakeNode(tag); n.id = id; n.textContent = text; n.append(...children); return n; };
 const main = el('main', '', [
  el('header', '', [el('span', '', [], 'zeroOS'), el('h1', '', [], 'Personal workspace')]),
  el('p', 'status', [], 'Preparing secure sign-in…'),
  el('section', 'approval', [el('h2', '', [], 'Waiting for approval'), el('output', 'readback')]),
  el('section', 'signin', [el('h2', '', [], 'Sign in on this device'), el('button', 'login', [], 'Use passkey'), el('details', 'enrollment', [el('summary'), el('label', '', [el('input', 'invitation')]), el('button', 'enroll', [], 'Create passkey')])]),
  el('section', 'content', [
   (() => { const a = el('div', '', [el('button', 'reload', [], 'Refresh'), el('button', 'logout', [], 'Sign out')]); a.className = 'actions'; return a; })(),
   el('h2', '', [], 'Projects'), el('div', 'projects'), el('label', '', [el('input', 'project-name')]), el('button', 'create-project', [], 'Create Project'),
   el('h2', '', [], 'Conversations'), el('p', 'reply-availability'), el('label', '', [el('select', 'project-select')]), el('button', 'create-text', [], 'New conversation'), el('div', 'texts'),
  ]),
 ]);
 body.append(main); html.append(body);
 const byId = (id: string) => html.all().find(n => n.id === id) ?? null;
 byId('approval')!.hidden = true; byId('content')!.hidden = true;
 const documentElement = { dataset: {} as Record<string, string | undefined> };
 const documentListeners = new Map<string, Set<(event: { key?: string; preventDefault?(): void; target?: unknown }) => void>>();
 const doc = {
  addEventListener(type: string, listener: (event: { key?: string; preventDefault?(): void; target?: unknown }) => void) { if (!documentListeners.has(type)) documentListeners.set(type, new Set()); documentListeners.get(type)!.add(listener); },
  removeEventListener(type: string, listener: (event: { key?: string; preventDefault?(): void; target?: unknown }) => void) { documentListeners.get(type)?.delete(listener); },
  fire(type: string, event: { key?: string; preventDefault?(): void; target?: unknown }) { for (const listener of [...documentListeners.get(type) ?? []]) listener(event); },
  listenerCount(type: string) { return documentListeners.get(type)?.size ?? 0; },
  documentElement, getElementById: byId,
  createElement: (tag: string) => new FakeNode(tag), createComment: () => new FakeNode('#comment', true),
  querySelectorAll: (tag: string) => servedAuthorityMeta(tag) ?? html.all().filter(n => n.tagName === tag),
 };
 return { html, main, doc, byId, documentElement, shellDoc: doc as unknown as ShellDocument };
}
function phoneMedia(initial = { input: true, narrow: true, landscape: false }) {
 let state = { ...initial };
 const listeners = new Set<() => void>();
 const matchMedia: MatchMedia = q => {
  const k = (Object.entries(PHONE_QUERIES).find(([, v]) => v === q)?.[0]) as keyof typeof state;
  return { get matches() { return state[k]; }, addEventListener: (_: 'change', fn: () => void) => { listeners.add(fn); }, removeEventListener: (_: 'change', fn: () => void) => { listeners.delete(fn); } };
 };
 return { matchMedia, set(next: Partial<typeof state>) { state = { ...state, ...next }; for (const fn of [...listeners]) fn(); } };
}
/** Structural snapshot: tag, id, class, hidden, and node identity order. */
const shape = (n: FakeNode): string => n.isComment ? '<!---->' : `<${n.tagName}${n.id ? '#' + n.id : ''}${n.className ? '.' + n.className : ''}${n.hidden ? '[hidden]' : ''}>${n.nodes.map(shape).join('')}</>`;
const texts = (n: FakeNode) => n.all().map(x => x.textContent ?? '').join(' \n ');
const OWNER: VerifiedContext = { principal: 'person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', label: 'Personal', sessionId: 's_abcdefghijkl', repliesAvailable: true };
const conversation = (title: string) => { const row = new FakeNode('article'); row.className = 'conversation'; const t = new FakeNode('input'); t.value = title; const draft = new FakeNode('textarea'); draft.className = 'reply-draft'; row.append(t, draft); return { row, draft }; };

test('fake page mirrors personal/index.html ids', async () => {
 const html = await fs.readFile(new URL('../personal/index.html', import.meta.url), 'utf8');
 for (const id of IDS) assert.ok(html.includes(`id="${id}"`), id);
 const { byId } = page();
 for (const id of IDS) assert.ok(byId(id), id);
});

test('desktop: no matchMedia or a desktop match leaves today\'s page untouched', (t) => {
 for (const mm of [undefined, phoneMedia({ input: false, narrow: true, landscape: false }).matchMedia]) {
  const p = page(), before = shape(p.html);
  const shell = mountPhone(p.shellDoc, mm);
  t.after(() => shell.destroy());
  assert.equal(shell.layout, 'desktop');
  assert.equal(p.documentElement.dataset.layout, 'desktop');
  assert.equal(shape(p.html), before);
 }
});

test('phone: existing nodes are moved, never cloned; ids stay unique; no new buttons', (t) => {
 const p = page(), refs = new Map(IDS.map(id => [id, p.byId(id)]));
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 assert.equal(shell.layout, 'phone');
 assert.equal(p.documentElement.dataset.layout, 'phone');
 for (const id of IDS) {
  assert.equal(p.html.all().filter(n => n.id === id).length, 1, 'unique ' + id);
  assert.equal(p.byId(id), refs.get(id), 'same node ' + id);
 }
 const buttons = p.html.all().filter(n => n.tagName === 'button').map(n => n.id).sort();
 assert.deepEqual(buttons, [...ORIGINAL_BUTTONS].sort(), 'the shell adds no <button> (main.ts controls() toggles every button)');
 const top = p.html.all().find(n => n.className === 'p-top')!;
 assert.ok(top && top.all().some(n => n.className === 'menu-btn') && top.all().some(n => n.className === 'title'));
 assert.ok(p.html.all().some(n => n.className === 'drawer' && n.hidden), 'drawer starts closed');
 assert.ok(p.byId('status')!.parentNode!.className === 'statuspair');
 const content = p.byId('content')!;
 for (const id of ['texts', 'projects', 'create-text', 'create-project', 'reply-availability', 'project-select', 'reload']) assert.ok(content.all().includes(p.byId(id)!), id + ' stays inside #content so sign-out hides it');
 assert.ok(!content.all().includes(p.byId('logout')!) && p.byId('logout')!.parentNode!.className === 'drawer-tail', 'Sign out is the real button, moved into the drawer');
 assert.ok(p.html.all().filter(n => n.tagName === 'h2' && n.parentNode === content).every(n => n.hidden), 'desktop headings hidden in phone layout');
});

test('a draft and listeners survive layout flips; desktop is restored exactly', (t) => {
 const p = page(), before = shape(p.html), m = phoneMedia();
 const { row, draft } = conversation('Trip notes'); draft.value = 'unsent words';
 let clicks = 0; p.byId('create-text')!.onclick = () => { clicks++; };
 p.byId('texts')!.append(row);
 const beforeWithRow = shape(p.html);
 assert.notEqual(before, beforeWithRow);
 const shell = mountPhone(p.shellDoc, m.matchMedia);
 t.after(() => shell.destroy());
 m.set({ input: false }); assert.equal(shell.layout, 'desktop');
 assert.equal(shape(p.html), beforeWithRow, 'desktop layout byte-identical in structure');
 m.set({ input: true, narrow: false, landscape: true }); assert.equal(shell.layout, 'phone', 'rotated phone stays phone');
 assert.equal(p.byId('texts')!.children[0], row);
 assert.equal((row.children[1] as FakeNode).value, 'unsent words');
 p.byId('create-text')!.onclick!(); assert.equal(clicks, 1);
 shell.destroy();
 assert.equal(shape(p.html), beforeWithRow);
 assert.equal(p.documentElement.dataset.layout, undefined);
});

test('in-memory override: Use full layout / Use phone layout', (t) => {
 const p = page();
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 const full = p.html.all().find(n => n.className === 'navrow layout-toggle')!;
 assert.equal(full.textContent, 'Use full layout');
 full.fire('click');
 assert.equal(shell.layout, 'desktop');
 const back = p.html.all().find(n => n.className === 'layout-toggle')!;
 assert.equal(back.textContent, 'Use phone layout');
 back.fire('keydown', { key: 'Enter', preventDefault() {} });
 assert.equal(shell.layout, 'phone');
 assert.equal(p.html.all().filter(n => n.className === 'layout-toggle').length, 0, 'desktop toggle removed again');
});

test('drawer (RB3 B1, retargeted): only the rows the person may use, by role; open/close/escape', (t) => {
 const p = page();
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 const drawer = p.html.all().find(n => n.className === 'drawer')!, menu = p.html.all().find(n => n.className === 'menu-btn')!;
 const labels = drawer.children.filter(n => n.className === 'navrow' && !n.hidden).map(n => n.textContent || n.children[0]?.textContent);
 assert.deepEqual(labels, ['Chat', 'History & Search', 'Projects'], 'User (closed default): Chat, History and Projects only');
 assert.equal(drawer.all().filter(n => n.getAttribute('aria-disabled') === 'true').length, 0, 'no inert "not on this phone" or "future" rows');
 assert.equal(drawer.all().filter(n => n.className.startsWith('tail tag-')).length, 0, 'no unavailable/future tags');
 shell.setContext({ ...OWNER, super: true, management: { version: 1, grantRevision: 1, actions: ['users.list'] } } as unknown as VerifiedContext);
 assert.deepEqual(drawer.children.filter(n => n.className === 'navrow' && !n.hidden).map(n => n.textContent || n.children[0]?.textContent), ['Chat', 'History & Search', 'Projects', 'Users & Access', 'System status', 'Settings'], 'Super adds people, telemetry and settings');
 shell.setContext(null);
 menu.fire('click'); assert.equal(drawer.hidden, false); assert.equal(menu.getAttribute('aria-expanded'), 'true');
 p.doc.fire('keydown', { key: 'Escape', target: drawer }); assert.equal(drawer.hidden, true);
 shell.openDrawer(); p.html.all().find(n => n.className === 'drawer-scrim')!.fire('click'); assert.equal(drawer.hidden, true);
 const projectsRow = drawer.children.find(n => n.dataset.screen === 'projects')!;
 shell.openDrawer(); projectsRow.fire('click');
 assert.equal(projectsRow.getAttribute('aria-current'), 'page'); assert.equal(drawer.hidden, true);
 const screens = p.html.all().filter(n => n.className === 'phone-screen');
 assert.deepEqual(screens.filter(n => !n.hidden).map(n => n.dataset.screen), ['projects']);
});

test('no simulation controls, role toggle, example data, toasts or the banned Mac-name wording', async (t) => {
 const p = page();
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 shell.setContext(OWNER); for (const s of ['chat', 'history', 'projects', 'settings'] as const) shell.navigate(s);
 const all = texts(p.html);
 assert.doesNotMatch(all, new RegExp(['st' + 'udio', 'simulat', 'example', 'sample', 'toast', 'jump to', 'review-window', '\\bsuper\\b ·', 'role', 'demo', 'mock'].join('|'), 'i'));
 for (const f of ['accessViews', 'capabilityView', 'phoneLayout', 'phoneShell']) assert.doesNotMatch(await fs.readFile(new URL(`../personal/ui/${f}.ts`, import.meta.url), 'utf8'), new RegExp('st' + 'udio', 'i'), f);
});

test('RB3 M3 (retargeted from the chat chips and the Video chip): Chat shows no mode chips, no Video chip and nothing disabled', (t) => {
 const p = page();
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 const none = () => {
  assert.equal(p.html.all().some(n => n.className === 'tabsmodes' || n.className === 'chip' || n.dataset.mode === 'video'), false);
  assert.equal(p.html.all().some(n => n.className === 'navrow' && n.dataset.capability), false, 'no planned drawer rows');
  assert.doesNotMatch(texts(p.html), /Video|Reasoning|Vision|planned|Coming later|Dictation|Voice conversation/i);
  assert.equal(p.html.all().filter(n => n.getAttribute('aria-disabled') === 'true').length, 0);
 };
 none();
 p.byId('content')!.hidden = false;
 shell.setContext(OWNER); none();
 shell.setContext({ ...OWNER, super: true, management: { version: 1, grantRevision: 1, actions: ['users.list'] } } as VerifiedContext); none();
 shell.setContext(null); none();
});

test('RB3 M3: the drawer follows role AND features; Restart / Shut down appear only with powerAvailable and send nothing (MOCK)', (t) => {
 const p = page();
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 p.byId('content')!.hidden = false;
 const shown = () => p.html.all().filter(n => n.className === 'navrow' && n.dataset.screen && !n.hidden).map(n => n.dataset.screen);
 const screen = () => p.html.all().find(n => n.className === 'phone-screen' && !n.hidden)?.dataset.screen;
 const nothing = () => p.html.all().find(n => n.textContent === NOTHING_ON)!;
 const power = () => p.html.all().find(n => n.className === 'phone-power')!;
 const ctx = (extra: Record<string, unknown>) => ({ ...OWNER, ...extra }) as unknown as VerifiedContext;
 const SUPER = { super: true, management: { version: 1, grantRevision: 1, actions: ['users.list'] } };/* RB3 delta3 (d): Super = the server flag */
 shell.setContext(OWNER);
 assert.deepEqual(shown(), ['chat', 'history', 'projects'], 'User, default features'); assert.equal(nothing().hidden, true);
 shell.setContext(ctx({ features: { chat: false, projects: true } }));
 assert.deepEqual(shown(), ['projects']); assert.equal(screen(), 'projects', 'moves off a switched-off place');
 shell.navigate('chat'); assert.equal(screen(), 'projects', 'a switched-off place cannot be opened');
 shell.setContext(ctx({ features: { chat: true, projects: false } }));
 assert.deepEqual(shown(), ['chat', 'history']);
 shell.setContext(ctx({ features: { chat: false, projects: false, library: true, memory: true, imagine: true } }));
 assert.deepEqual(shown(), []); assert.equal(screen(), undefined); assert.equal(nothing().hidden, false);
 assert.equal(p.html.all().find(n => n.dataset.group === 'work')!.hidden, true, 'empty group heading hidden');
 shell.setContext(ctx({ ...SUPER, features: { chat: false, projects: false } }));
 assert.deepEqual(shown(), ['users', 'telemetry', 'settings'], 'a Super keeps people, telemetry and settings');
 shell.setContext(ctx(SUPER));
 assert.deepEqual(shown(), ['chat', 'history', 'projects', 'users', 'telemetry', 'settings']);
 assert.equal(power().hidden, true, 'canPower absent: no power controls');
 shell.setContext(ctx({ ...SUPER, canPower: true })); assert.equal(power().hidden, true, 'canPower without the server flag (RB3): hidden');
 shell.setContext(ctx({ ...SUPER, canPower: false, powerAvailable: true })); assert.equal(power().hidden, true, 'flag without canPower: hidden');
 shell.setContext(ctx({ ...SUPER, canPower: true, powerAvailable: true })); assert.equal(power().hidden, false);
 const controls = power().children.filter(n => n.dataset.power);
 assert.deepEqual(controls.map(n => n.textContent), [POWER_LABELS.restart, POWER_LABELS.shutdown]);
 assert.ok(controls.every(n => n.tagName !== 'button'));
 controls[0].fire('click');
 assert.ok(p.html.all().some(n => n.textContent === POWER_NOT_DONE), 'MOCK: says not done; the shell has no network at all');
 shell.setContext(ctx(SUPER)); assert.equal(power().hidden, true); assert.equal(p.html.all().some(n => n.textContent === POWER_NOT_DONE), false, 'status cleared when hidden');
 assert.doesNotMatch(texts(p.html), /Super authority|grant super|set-power|BioVault/i);
});

test('History & Search filters titles in memory and moves #texts, not copies', (t) => {
 const p = page(); const list = p.byId('texts')!;
 const a = conversation('Trip notes'), b = conversation('Groceries'); list.append(a.row, b.row);
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 shell.navigate('history');
 const search = p.html.all().find(n => n.className === 'history-search')!;
 assert.equal(list.parentNode!.parentNode!.dataset.screen, 'history');
 search.value = 'trip'; search.fire('input');
 assert.deepEqual([a.row.hidden, b.row.hidden], [false, true]);
 shell.navigate('chat');
 assert.deepEqual([a.row.hidden, b.row.hidden], [false, false], 'filter cleared when leaving');
 assert.equal(list.parentNode!.parentNode!.dataset.screen, 'chat');
 assert.equal(p.html.all().filter(n => n.id === 'texts').length, 1);
});

test('status pair: Connected only after a verified /context while signed in; data-tone warn/ok, neutral before', (t) => {
 const p = page();
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 const lines = () => p.html.all().filter(n => n.className === 'statusline').map(n => [n.textContent, n.dataset.tone ?? 'none']);
 assert.deepEqual(lines(), [['zeroOS: not signed in', 'warn'], ['Connection not confirmed yet', 'none']]);
 assert.equal(p.html.all().find(n => n.className === 'title')!.textContent, 'Sign in');
 p.byId('content')!.hidden = false; shell.sync();
 assert.deepEqual(lines(), [['zeroOS: signed in', 'ok'], ['Connection not confirmed yet', 'none']], 'content showing is not a verified reply');
 assert.equal(p.html.all().find(n => n.className === 'title')!.textContent, 'Chat');
 shell.setContext({ ...OWNER, principal: 'personal-member' } as unknown as VerifiedContext);
 assert.deepEqual(lines()[1], ['Connection not confirmed yet', 'none'], 'an invalid context verifies nothing');
 shell.setContext(OWNER);
 assert.deepEqual(lines(), [['zeroOS: signed in', 'ok'], ['Connected to this Mac', 'ok']]);
 shell.setUnreachable(true);
 assert.deepEqual(lines()[1], [UNREACHABLE_TITLE, 'warn'], 'unreachable clears Connected');
 shell.setContext(OWNER);
 assert.deepEqual(lines()[1], ['Connected to this Mac', 'ok'], 'the next verified /context restores it');
 p.byId('content')!.hidden = true; shell.sync();
 assert.deepEqual(lines(), [['zeroOS: not signed in', 'warn'], ['Connection not confirmed yet', 'none']], 'sign-out clears Connected');
 p.byId('content')!.hidden = false; shell.sync();
 assert.deepEqual(lines()[1], ['Connection not confirmed yet', 'none'], 'the dropped context does not come back by itself');
});

test('Kitty contract names: .session-policy, .session-signout and .remote-access, exactly (helpers; X L-7 took them off the phone)', (t) => {
 const p = page();
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 assert.equal(p.html.all().filter(n => n.className === 'phone-sessions' || n.className === 'phone-remote').length, 0, 'no Sessions or Remote access screen on the phone');
 const doc = p.shellDoc as unknown as Parameters<typeof renderSessionPolicy>[0];
 const s1 = doc.createElement('div'), r1 = doc.createElement('div');
 renderSessionPolicy(doc, s1); renderRemoteAccess(doc, r1);
 const kids = (n: unknown) => (n as { children: { tagName: string; className: string; textContent: string | null }[] }).children;
 assert.deepEqual(kids(s1).map(n => [n.tagName, n.className]), [['p', 'session-policy'], ['p', 'session-signout']]);
 assert.equal(kids(s1)[0].textContent, SESSION_POLICY_COPY);
 assert.match(kids(s1)[1].textContent ?? '', /^Sign out from the menu/);
 assert.deepEqual(kids(r1).map(n => [n.tagName, n.className]), [['p', 'remote-access']]);
 assert.equal(kids(r1)[0].textContent, REMOTE_ACCESS_COPY);
});

test('.phone-empty: History shows the approved "No matches." when no row is visible; the Settings waiting note is marked too', (t) => {
 const p = page();
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 const empty = () => p.html.all().find(n => n.className === 'phone-empty' && n.textContent === NO_MATCHES)!;
 assert.equal(empty().parentNode!.dataset.screen, 'history');
 shell.navigate('history');
 assert.equal(empty().hidden, false, 'no conversations: empty state');
 const a = conversation('Alpha trip'); p.byId('texts')!.append(a.row);
 shell.navigate('history');
 assert.equal(empty().hidden, true);
 const search = p.html.all().find(n => n.className === 'history-search')!;
 search.value = 'zzz'; search.fire('input');
 assert.equal(empty().hidden, false, 'no match: empty state');
 search.value = 'alp'; search.fire('input');
 assert.equal(empty().hidden, true);
 const note = p.html.all().find(n => n.className.split(' ').includes('capabilities-note'))!;
 assert.equal(note.className, 'capabilities-note phone-empty');
 assert.equal(note.hidden, false); shell.setContext(OWNER); assert.equal(note.hidden, true);
});

test('sign-in brand: .phone-mark (aria-hidden) and .phone-signin-title only in phone layout, removed on desktop', (t) => {
 const p = page();
 const media = phoneMedia();
 const before = shape(p.html);
 const shell = mountPhone(p.shellDoc, media.matchMedia);
 t.after(() => shell.destroy());
 const signin = p.byId('signin')!;
 assert.deepEqual(signin.children.slice(0, 2).map(n => n.className), ['phone-mark', 'phone-signin-title']);
 assert.equal(signin.children[0].getAttribute('aria-hidden'), 'true'); assert.equal(signin.children[0].textContent, '');
 assert.equal(signin.children[1].textContent, 'zeroOS');
 assert.equal(signin.children[0].listeners.size + signin.children[1].listeners.size, 0, 'purely presentational');
 shell.destroy();
 assert.equal(shape(p.html), before, 'desktop restored exactly');
});

test('X L-7: no Sessions & security or Remote access row or screen on the phone, for a User or a Super; the policy copy is unchanged', (t) => {
 const p = page();
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 const bad = () => p.html.all().filter(n => (n.className === 'navrow' || n.className === 'phone-screen') && (n.dataset.screen === 'sessions' || n.dataset.screen === 'remote'));
 assert.equal(bad().length, 0, 'User');
 shell.setContext(OWNER);
 assert.equal(bad().length, 0, 'Super');
 assert.doesNotMatch(texts(p.html), /Sessions & security|Remote access/);
 assert.match(SESSION_POLICY_COPY, /60 minutes/); assert.match(SESSION_POLICY_COPY, /interim/); assert.match(SESSION_POLICY_COPY, /12 hours/);
});

test('stopped copy is verbatim and shows only from an authoritative observation', (t) => {
 assert.equal(STOPPED_TITLE, 'zeroOS has been stopped.');
 assert.equal(STOPPED_BODY, "Previously saved chats remain available. An unfinished reply or unsent draft may not have been saved. Please contact the admin if you have questions. You can use zeroOS again once it's started.");
 assert.equal(isAuthoritativelyStopped(null), false);
 assert.equal(isAuthoritativelyStopped({ state: 'stopped', authoritative: false }), false);
 assert.equal(isAuthoritativelyStopped({ state: 'running', authoritative: true }), false);
 const p = page();
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 const stopped = () => p.html.all().find(n => n.className === 'stopped-screen')!;
 const screens = () => p.html.all().find(n => n.className.startsWith('phone-screens'))!;
 assert.equal(stopped().hidden, true); assert.doesNotMatch(texts(p.html), /has been stopped/);
 shell.showPower({ state: 'stopped', authoritative: false });
 assert.equal(stopped().hidden, true, 'non-authoritative never shows stopped');
 shell.showPower({ state: 'stopped', authoritative: true });
 assert.equal(stopped().hidden, false);
 assert.deepEqual(stopped().children.map(n => n.textContent), [STOPPED_TITLE, STOPPED_BODY]);
 assert.equal(screens().hidden, true, 'content hidden while stopped');
 shell.showPower(null);
 assert.equal(stopped().hidden, true); assert.equal(screens().hidden, false);
});

test('a failure shows Can\'t reach zeroOS with content hidden, never "stopped"', (t) => {
 const p = page();
 const shell = mountPhone(p.shellDoc, phoneMedia().matchMedia);
 t.after(() => shell.destroy());
 shell.setUnreachable(true);
 const panel = p.html.all().find(n => n.className === 'hidden-content' && n.parentNode?.className === 'phone-chrome')!;
 assert.equal(panel.hidden, false); assert.equal(panel.children[0].textContent, UNREACHABLE_TITLE);
 assert.equal(UNREACHABLE_TITLE, 'Can’t reach zeroOS');
 assert.doesNotMatch(texts(p.html), /has been stopped/);
 assert.equal(p.html.all().find(n => n.className.startsWith('phone-screens'))!.hidden, true);
 shell.setUnreachable(false);
 assert.equal(panel.hidden, true);
});

test('bundled personal/main.ts mounts the phone layout from the guarded call; nothing disabled or inert is shown (RB3 M3, retargeted)', async () => {
 const compiled = await build({ entryPoints: ['personal/main.ts'], bundle: true, write: false, format: 'iife', platform: 'browser', plugins: [{ name: 'no-browser-storage', setup(b) { b.onLoad({ filter: /client\/personalClient\.ts$/ }, async args => ({ contents: (await fs.readFile(args.path, 'utf8')).replace(/export async function browserIdentity\(origin:string\):[\s\S]*$/, 'export async function browserIdentity(){throw Error("Secure browser storage unavailable.");}'), loader: 'ts' })); } }] });
 const p = page(), m = phoneMedia();
 const sandbox = { document: p.doc, window: { addEventListener() {}, matchMedia: m.matchMedia }, location: { origin: 'https://zeroos.home.arpa:8443', hash: '', pathname: '/', search: '' }, history: { replaceState() {} }, navigator: {}, Option: class {}, crypto: globalThis.crypto, console, setTimeout, clearTimeout, TextEncoder, TextDecoder, URL, Headers, Response, AbortController };
 vm.runInContext(compiled.outputFiles[0].text, vm.createContext(sandbox));
 await new Promise(r => setImmediate(r));
 assert.equal(p.documentElement.dataset.layout, 'phone');
 assert.equal(p.byId('status')!.parentNode!.className, 'statuspair');
 assert.match(p.byId('status')!.textContent!, /Secure browser storage unavailable/);
 assert.equal(p.html.all().filter(n => n.getAttribute('aria-disabled') === 'true').length, 0, 'RB3 M3: no disabled chips or rows');
 assert.equal(p.html.all().some(n => n.className === 'chip' || n.className === 'tabsmodes'), false);
 m.set({ input: false });
 assert.equal(p.documentElement.dataset.layout, 'desktop');
});
test('Users & Access navigation requires verified management and disappears when authority clears',t=>{
 const p=page(),shell=mountPhone(p.shellDoc,phoneMedia().matchMedia);t.after(()=>shell.destroy());const row=p.html.all().find(n=>n.className==='navrow'&&n.dataset.screen==='users')!;assert.equal(row.hidden,true);shell.navigate('users');assert.equal(p.html.all().some(n=>n.className==='phone-screen'&&n.dataset.screen==='users'&&!n.hidden),false);
 p.byId('content')!.hidden=false;shell.setContext({...OWNER,super:true,management:{version:1,grantRevision:1,actions:['users.list']}});assert.equal(row.hidden,false);shell.navigate('users');assert.equal(p.html.all().some(n=>n.className==='phone-screen'&&n.dataset.screen==='users'&&!n.hidden),true);shell.setContext(null);assert.equal(row.hidden,true);assert.equal(p.html.all().some(n=>n.className==='phone-screen'&&n.dataset.screen==='users'&&!n.hidden),false);
});
