/**
 * PRODUCT-05D (Helper2): phone layout shell for the Personal page (approved phone mockup r06-v2).
 *
 * Single DOM. In phone layout the existing page nodes (#status, #reload, #logout, #projects, #texts, the Project
 * fields, #create-project, #create-text, #reply-availability) are MOVED into a top bar, drawer and screens, never
 * cloned. Each moved node leaves a comment placeholder and goes back to exactly that spot in desktop layout. So ids
 * stay unique, every listener personal/main.ts attached stays attached, and drafts, the active reply and the session
 * live on untouched in main.ts memory.
 *
 * Rules kept here:
 * - No network, no storage, no globals: `document` and `matchMedia` are injected.
 * - No `button` elements: personal/main.ts `controls()` toggles `disabled` on every `button` on the page. Shell
 *   controls are role="button" elements, and disabled ones have aria-disabled="true" and no listener at all.
 * - No inline styles (CSP style-src 'self'); every visual is a class for Kitty, scoped under html[data-layout="phone"].
 * - No simulation controls, role toggle, example data or toasts. RB3 M3: nothing that is not usable is shown
 *   (no mode chips, no planned or "later" rows); the drawer lists only places the role and the person's features allow.
 * - Authority comes only from the `/context` fields main.ts passes to `setContext`, re-validated here with
 *   parseContext. Anything else, or a signed-out page, means no context: a User with the server default features
 *   (Chat and Projects), no admin rows and no power controls, which is the closed default.
 * - A failed status read (main.ts refresh) calls `setUnreachable(true)`; that shows "Can't reach zeroOS", never the
 *   stopped copy. The next `/context` reply clears it.
 * - The stopped screen shows only from an authoritative PowerObservation (`showPower`); none exists yet.
 * - Pinned composer: in phone layout the active conversation's existing .reply-draft, .reply-send and .reply-stop
 *   (created by main.ts render()) are MOVED into .phone-composer and put back on desktop or when main.ts re-renders
 *   #texts. The draft value lives on the moved node and in main.ts `drafts`; main.ts `controls()` still decides
 *   Send/Stop. Only with a real MutationObserver (otherwise a stale node could stay pinned), the closed default.
 * - The composer's target is the one thread shown on Chat (r06-v2 shows a single conversation): the other rows get
 *   `hidden` (never removed) and stay reachable on History & Search, where tapping a row picks it. The target stays
 *   the same across main.ts re-renders; it changes only on an explicit pick (History tap, or the row New conversation
 *   creates), to a conversation whose reply started after the latest pick (in flight), or, if it disappears, to the
 *   first row. The fresher of the two wins: tapping B while A's reply runs shows B, and A's reply ending keeps B.
 * - Without MutationObserver the shell polls the same signals (#content shown, #texts and #projects rows) on the
 *   window's timer, so the tray, empty states and History filter still follow; the composer is then not pinned.
 * - Empty states (.phone-empty): "No projects yet." while #projects is empty; "No messages yet. Type below to start."
 *   while the target conversation has no messages (not shown with no conversations: there is no box below).
 * - "Connected to this Mac" (data-tone="ok") only after a verified `/context` (setContext) while signed in; cleared by
 *   setUnreachable(true) ("Can’t reach zeroOS", data-tone="warn") and by sign-out.
 */
import { deriveCapabilities, featuresOf, parseContext, powerAvailableOf, renderCapabilities, type PowerObservation, type VerifiedContext } from './capabilityView';
import { connectionLine, renderStopped, renderUnreachable, signInLine, UNREACHABLE_TITLE } from './accessViews';
import { detectLayout, resolveLayout, watchLayout, type Layout, type MatchMedia } from './phoneLayout';
import { mayUse, SHELL_GROUP_LABELS, SHELL_NAV, SHELL_WIDE_QUERY, type ShellRole } from '../../src/zer0/design/shellNav';

type KeyEvent = { key?: string; preventDefault?(): void; target?: unknown };
/** Minimal element surface used by the shell. A real `HTMLElement` satisfies it. */
export interface ShellNode {
 readonly tagName: string;
 id: string;
 textContent: string | null;
 hidden: boolean;
 className: string;
 readonly dataset: Record<string, string | undefined>;
 readonly parentNode: unknown;
 readonly children: ArrayLike<unknown>;
 setAttribute(name: string, value: string): void;
 append(...nodes: ShellNode[]): void;
 replaceChildren(...nodes: ShellNode[]): void;
 before(...nodes: ShellNode[]): void;
 replaceWith(...nodes: Array<ShellNode | MarkNode>): void;
 remove(): void;
 addEventListener(type: string, listener: (event: KeyEvent) => void): void;
 focus?(): void;
}
/** A placeholder (a real `Comment`). */
export interface MarkNode { replaceWith(...nodes: ShellNode[]): void }
/** Minimal document surface used by the shell. A real `Document` satisfies it. */
export interface ShellDocument {
 readonly documentElement: { readonly dataset: Record<string, string | undefined> } | null;
 getElementById(id: string): ShellNode | null;
 createElement(tagName: string): ShellNode;
 createComment(data: string): MarkNode;
 addEventListener(type: string, listener: (event: KeyEvent) => void): void;
 removeEventListener(type: string, listener: (event: KeyEvent) => void): void;
}

export type Screen = 'chat' | 'history' | 'projects' | 'settings' | 'users' | 'telemetry';
/** Titles come from the shared shell nav model (src/zer0/design/shellNav.ts), so the phone says what the Mac says. */
export const SCREEN_TITLES: Readonly<Record<Screen, string>> = Object.freeze(Object.fromEntries(SHELL_NAV.map(i => [i.place, i.label])) as Record<Screen, string>);
/** MOCK(rb3): GET /status/telemetry (Helper2) is not served on 4cba950; System status says so plainly and reads nothing. */
export const TELEMETRY_MOCK = 'telemetry: GET /status/telemetry (Helper2) not on 4cba950; the System status screen shows a plain line and sends no request';
export const TELEMETRY_NOT_YET = 'System status is not available from this phone on this Mac yet.';
/** RB3 delta3 (d): Super only when the server's Super flag said so (VerifiedContext.super); anything else is a User (closed default). */
export const roleOf = (context: VerifiedContext | null): ShellRole => (context?.super === true ? 'super' : 'user');
/** RB3 M3: which feature switch (0007 `features`) a work place needs. Admin places need only the Super role. */
const PLACE_FEATURE: Partial<Record<Screen, 'chat' | 'projects'>> = { chat: 'chat', history: 'chat', projects: 'projects' };
/** A place is shown when the role may use it AND, for a work place, its feature is on for this person. */
export const placeAllowed = (context: VerifiedContext | null, place: Screen): boolean => {
 if (!mayUse(roleOf(context), place)) return false;
 const feature = PLACE_FEATURE[place];
 return feature === undefined || featuresOf(context)[feature] === true;
};
export const NOTHING_ON = 'Nothing is switched on for you on this Mac yet. Ask the Mac admin.';
/** RB3 M3: the two remote operations, shown only when /context says powerAvailable (server flag AND canPower; never in RB3).
 *  RB3 clean A11 (Ruling 7): their names are exactly "Restart zeroOS" and "Safety Shutdown". */
export const POWER_LABELS = Object.freeze({ restart: 'Restart zeroOS', shutdown: 'Safety Shutdown' });
/** MOCK(rb3): POST /power/restart and /power/shutdown are not in the phone's signed POST list and need the single-use
 *  passkey step (Helper1 M2, not built). Until then a tap sends nothing and says so. With powerAvailable false (RB3)
 *  the controls are not rendered at all. Super, Power and BioVault switches are never phone actions. */
export const PHONE_POWER_MOCK = 'phone power: POST /power/* not in the phone POST list and the single-use passkey step (M2) is not built; Restart/Shut down send nothing';
export const POWER_NOT_DONE = 'Not done. Restart zeroOS and Safety Shutdown from this phone are not switched on yet.';
/** RB3 B1: the drawer is the shared shell nav (src/zer0/design/shellNav.ts) filtered by role. Rows a person may not
 *  use are hidden, never shown disabled; there are no "not on this phone" or "coming later" rows. */
/** History empty state, approved r06-v2 copy. */
export const NO_MATCHES = 'No matches.';
/** How often the no-MutationObserver fallback re-reads the page (F12). */
const FALLBACK_POLL_MS = 500;
export const NO_PROJECTS = 'No projects yet.';
export const NO_MESSAGES = 'No messages yet. Type below to start.';
/** Status tray tone for Kitty (`.statusline[data-tone]`): never derived from the text. */
export type Tone = 'ok' | 'warn';

export interface PhoneShell {
 /** Layout currently applied ('phone' | 'desktop'). */
 readonly layout: Layout;
 /** In-memory override; `null` follows detection. Nothing is stored. */
 setOverride(layout: Layout | null): void;
 /**
  * The `/context` fields {principal, label, sessionId, repliesAvailable}, or null. Re-validated with parseContext;
  * an invalid or unknown-principal value counts as no context. Any non-null call also clears "Can't reach zeroOS".
  * Only a valid context can show admin rows or power controls; it is dropped when the page signs out.
  */
 setContext(context: VerifiedContext | null): void;
 /** Authoritative power status; only `{state:'stopped', authoritative:true}` shows the stopped screen. */
 showPower(observation: PowerObservation | null): void;
 /** Show "Can't reach zeroOS" and hide content. Never shows the stopped copy. */
 setUnreachable(unreachable: boolean): void;
 navigate(screen: Screen): void;
 openDrawer(): void;
 closeDrawer(): void;
 /** Re-read sign-in state from the page (#content visibility). */
 sync(): void;
 /** Back to desktop layout and stop watching media queries. */
 destroy(): void;
}

/**
 * Mount the phone layout. `document` is the real page (or a test fake); `matchMedia` is injected (bound to window).
 * Desktop stays today's page; phone moves the existing nodes into the r06-v2 shell.
 */
export function mountPhone(page: ShellDocument | Document, matchMedia: MatchMedia | undefined | null): PhoneShell {
 // A real Document satisfies ShellDocument at runtime; its DOM typings are wider than this minimal surface.
 const doc = page as unknown as ShellDocument;
 const root = doc.documentElement;
 const byId = (id: string) => doc.getElementById(id);
 const make = (tag: string, className: string, text?: string) => { const n = doc.createElement(tag); if (className) n.className = className; if (text !== undefined) n.textContent = text; return n; };
 const activate = (node: ShellNode, run: () => void) => {
  node.setAttribute('role', 'button'); node.setAttribute('tabindex', '0');
  node.addEventListener('click', () => run());
  node.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault?.(); run(); } });
 };

 let detected: Layout = detectLayout(matchMedia), override: Layout | null = null, current: Layout = 'desktop';
 let context: VerifiedContext | null = null, power: PowerObservation | null = null, unreachable = false, screen: Screen = 'chat', drawerOpen = false;
 let built: ReturnType<typeof build> | null = null;
 /** RB3 B1: at or above SHELL_WIDE_QUERY (tablets) the drawer is a fixed sidebar like the Mac; below it, a drawer. */
 let wide = false;
 const wideQuery = (() => { try { return typeof matchMedia === 'function' ? matchMedia(SHELL_WIDE_QUERY) ?? null : null; } catch { return null; } })();
 const readWide = () => { try { wide = wideQuery?.matches === true; } catch { wide = false; } };
 readWide();
 const placed: Array<[MarkNode, ShellNode]> = [];
 const hiddenByShell: Array<[ShellNode, boolean]> = [];
 const filtered = new Set<ShellNode>();
 let desktopToggle: ShellNode | null = null;
 const composerPlaced: Array<[MarkNode, ShellNode]> = [];
 let composerFor: string | null = null, composerRow: ShellNode | null = null, canPin = false;
 /** Rows hidden so Chat shows only the target thread; restored on History, desktop and destroy. */
 const singled = new Set<ShellNode>();
 let knownIds: Set<string> | null = null, creatingListener = false;
 /** Pick recency (R2V2-L2): one counter orders explicit picks and the moment each reply was first seen in flight. */
 let seq = 0, pickedAt = 0;
 const flightSince = new Map<string, number>();
 const signinBrand: ShellNode[] = [];
 let alive = true;

 function build() {
  const chrome = make('div', 'phone-chrome');
  const top = make('header', 'p-top'), menu = make('div', 'menu-btn', 'Menu'), title = make('span', 'title', SCREEN_TITLES.chat);
  menu.setAttribute('aria-label', 'Open menu'); menu.setAttribute('aria-controls', 'phone-drawer'); menu.setAttribute('aria-expanded', 'false');
  activate(menu, () => { if (drawerOpen) closeDrawer(); else openDrawer(); });
  top.append(menu, title);
  const scrim = make('div', 'drawer-scrim'); scrim.hidden = true; scrim.setAttribute('aria-label', 'Close menu'); activate(scrim, () => closeDrawer(true)); scrim.setAttribute('tabindex', '-1');
  const drawer = make('nav', 'drawer'); drawer.id = 'phone-drawer'; drawer.hidden = true; drawer.setAttribute('aria-label', 'Phone menu');
  const brand = make('div', 'drawer-id'); brand.append(make('strong', 'drawer-name', 'zeroOS'), make('small', 'drawer-sub', 'Private local AI · this Mac'));
  const navRows = new Map<Screen, ShellNode>(), groupHeads = new Map<string, ShellNode>();
  const rows: ShellNode[] = [];
  for (const item of SHELL_NAV) {
   if (!groupHeads.has(item.group)) { const head = make('div', 'grouphead', SHELL_GROUP_LABELS[item.group]); head.dataset.group = item.group; groupHeads.set(item.group, head); rows.push(head); }
   const place = item.place as Screen, node = make('div', 'navrow');
   node.textContent = item.label; node.dataset.screen = place; activate(node, () => { navigate(place); closeDrawer(); }); navRows.set(place, node);
   rows.push(node);
  }
  const layoutHead = make('div', 'grouphead', 'Layout'), layoutRow = make('div', 'navrow layout-toggle', 'Use full layout');
  activate(layoutRow, () => { closeDrawer(); setOverride('desktop'); });
  const drawerTail = make('div', 'drawer-tail');
  drawer.append(brand, ...rows, layoutHead, layoutRow, drawerTail);

  const statuspair = make('div', 'statuspair'), signinLine = make('span', 'statusline'), connLine = make('span', 'statusline');
  signinLine.dataset.line = 'signin'; connLine.dataset.line = 'connection';
  statuspair.append(signinLine, connLine);
  const stopped = make('div', 'stopped-screen'); stopped.hidden = true;
  const hiddenContent = make('div', 'hidden-content'); hiddenContent.hidden = true;
  chrome.append(top, scrim, drawer, statuspair, stopped, hiddenContent);

  const screens = make('div', 'phone-screens'), sections = new Map<Screen, ShellNode>();
  for (const s of Object.keys(SCREEN_TITLES) as Screen[]) { const section = make('section', 'phone-screen'); section.dataset.screen = s; section.hidden = s !== screen; sections.set(s, section); screens.append(section); }
  const chatTools = make('div', 'phone-chat-tools'), chatList = make('div', 'phone-list');
  const composer = make('div', 'phone-composer');
  const composerActions = make('div', 'actions');
  const chatEmpty = make('p', 'phone-empty', NO_MESSAGES); chatEmpty.hidden = true;
  // First on the Chat screen: below the tools and the thread it would sit under the sticky composer at rest.
  sections.get('chat')!.append(chatEmpty, chatTools, chatList, composer);
  const search = make('input', 'history-search') as ShellNode & { value: string; type: string; placeholder: string };
  search.type = 'search'; search.placeholder = 'Search conversation titles'; search.setAttribute('aria-label', 'Search conversation titles'); search.setAttribute('autocomplete', 'off');
  search.addEventListener('input', () => applyFilter());
  const historyList = make('div', 'phone-list'), historyEmpty = make('p', 'phone-empty', NO_MATCHES); historyEmpty.hidden = true;
  sections.get('history')!.append(search, historyList, historyEmpty);
  historyList.addEventListener('click', event => pickFrom(event.target));
  const projectsBox = make('div', 'phone-projects'), projectsEmpty = make('p', 'phone-empty', NO_PROJECTS); projectsEmpty.hidden = true;
  projectsBox.append(projectsEmpty);
  sections.get('projects')!.append(projectsBox);
  const capabilities = make('div', 'capabilities'), capabilitiesNote = make('p', 'capabilities-note phone-empty');
  const power = make('div', 'phone-power'), powerStatus = make('p', 'phone-empty'); power.hidden = true; power.dataset.mock = 'power';
  powerStatus.setAttribute('role', 'status');
  for (const [kind, label] of Object.entries(POWER_LABELS)) { const control = make('span', 'navrow', label); control.dataset.power = kind; activate(control, () => { if (powerAvailableOf(context)) powerStatus.textContent = POWER_NOT_DONE; }); power.append(control); }
  power.append(powerStatus);
  const nothingOn = make('p', 'phone-empty', NOTHING_ON); nothingOn.hidden = true;
  screens.append(nothingOn);
  sections.get('settings')!.append(make('h2', 'phone-screen-title', 'What this phone can do'), capabilitiesNote, capabilities, power);
  const telemetryNote = make('p', 'phone-empty', TELEMETRY_NOT_YET); telemetryNote.dataset.mock = 'telemetry';
  sections.get('telemetry')!.append(telemetryNote);
  return { chrome, title, menu, scrim, drawer, navRows, groupHeads, drawerTail, signinLine, connLine, statuspair, stopped, hiddenContent, screens, sections, chatTools, chatList, composer, composerActions, search, historyList, historyEmpty, chatEmpty, projectsEmpty, projectsBox, capabilities, capabilitiesNote, power, powerStatus, nothingOn };
 }

 function renderPlanned() {
  if (!built) return;
  for (const [place, row] of built.navRows) row.hidden = !placeAllowed(context, place);
  for (const [group, head] of built.groupHeads) head.hidden = !SHELL_NAV.some(i => i.group === group && placeAllowed(context, i.place as Screen));
  const first = SHELL_NAV.map(i => i.place as Screen).find(p => placeAllowed(context, p));
  built.nothingOn.hidden = first !== undefined;
  if (!placeAllowed(context, screen)) { if (first) show(first); else for (const section of built.sections.values()) section.hidden = true; }
  const caps = deriveCapabilities(context);
  // RB3 M3: Restart / Shut down only with powerAvailable (server flag AND canPower); never rendered in RB3.
  built.power.hidden = !powerAvailableOf(context); if (built.power.hidden) built.powerStatus.textContent = '';
  renderCapabilities(doc, built.capabilities, caps);
  built.capabilitiesNote.textContent = caps.length ? '' : 'This list appears once zeroOS confirms your session on this phone.';
  built.capabilitiesNote.hidden = caps.length > 0;
 }
 function renderNotices() {
  if (!built) return;
  const isStopped = renderStopped(doc, built.stopped, power);
  renderUnreachable(doc, built.hiddenContent, unreachable && !isStopped);
  built.screens.hidden = isStopped || unreachable;
  if (isStopped || unreachable) built.screens.className = 'phone-screens hidden-content'; else built.screens.className = 'phone-screens';
 }
 function sync() {
  const content = byId('content'), signedIn = !!content && !content.hidden;
  // Signed out (main.ts clear() hides #content): forget the context so no capability outlives the session.
  if (!signedIn && context) { context = null; renderPlanned(); }
  if (!built || current !== 'phone') return;
  renderLines(signedIn); renderEmpty(signedIn);
  built.title.textContent = signedIn ? SCREEN_TITLES[screen] : 'Sign in';
 }
 const tone = (node: ShellNode, value: Tone | null) => { if (value) node.dataset.tone = value; else delete node.dataset.tone; };
 /** Status tray. Connected only after a verified /context while signed in; before that neutral text and no tone. */
 function renderLines(signedIn = isSignedIn()) {
  if (!built || current !== 'phone') return;
  const verified = signedIn && !!context && !unreachable;
  built.signinLine.textContent = !signedIn && byId('content')?.dataset.access === 'unconfirmed' ? 'zeroOS: sign-in not confirmed' : signInLine(signedIn); tone(built.signinLine, signedIn ? 'ok' : 'warn');
  built.connLine.textContent = unreachable ? UNREACHABLE_TITLE : connectionLine(verified);
  tone(built.connLine, unreachable ? 'warn' : verified ? 'ok' : null);
 }
 /** Empty states, recomputed after main.ts re-renders #projects / #texts. Only while signed in on the phone layout. */
 function renderEmpty(signedIn = isSignedIn()) {
  if (!built) return;
  const on = current === 'phone' && signedIn, projects = byId('projects'), history = composerRow ? partOf(composerRow, 'reply-history') : null;
  built.projectsEmpty.hidden = !(on && !!projects && projects.children.length === 0);
  built.chatEmpty.hidden = !(on && !!history && history.children.length === 0);
 }
 const rowIds = () => (Array.from(byId('texts')?.children ?? []) as ShellNode[]).map(idOf).filter((id): id is string => !!id);
 function isSignedIn() { const content = byId('content'); return !!content && !content.hidden; }

 const hasClass = (node: ShellNode, name: string) => String(node.className ?? '').split(/\s+/).includes(name);
 const partOf = (row: ShellNode, name: string) => (Array.from(row.children) as ShellNode[]).find(n => hasClass(n, name)) ?? null;
 /** Put the pinned reply box, Send and Stop back where main.ts rendered them. */
 function restoreComposer() {
  composerRow = null;
  for (const [mark, node] of composerPlaced.splice(0).reverse()) mark.replaceWith(node);
  if (built) { built.composerActions.replaceChildren(); built.composer.replaceChildren(); }
 }
 /**
  * Move the target conversation's reply box, Send and Stop into .phone-composer and show only its thread on Chat.
  * Target, in order: the conversation whose reply went in flight (its Stop is shown) after the latest explicit pick;
  * the row New conversation just created; the current target (a History pick sets it); else, if it is gone (or none
  * yet), the first row. Re-renders keep it. An in-flight reply older than the latest pick does not take it back.
  */
 function mountComposer() {
  restoreComposer();
  const texts = byId('texts');
  if (!built || current !== 'phone' || !canPin || !texts) { showThreads(); return; }
  const rows = (Array.from(texts.children) as ShellNode[]).filter(r => partOf(r, 'reply-draft') && partOf(r, 'reply-send'));
  const created = knownIds ? rows.find(r => !knownIds!.has(idOf(r) ?? '')) : undefined;
  if (created) knownIds = null;
  const inFlight = rows.filter(r => { const stop = partOf(r, 'reply-stop'); return !!stop && !stop.hidden; });
  const flying = new Set(inFlight.map(idOf));
  for (const id of [...flightSince.keys()]) if (!flying.has(id)) flightSince.delete(id);
  for (const id of flying) if (id && !flightSince.has(id)) flightSince.set(id, ++seq);
  const since = (r: ShellNode) => flightSince.get(idOf(r) ?? '') ?? 0;
  const flight = inFlight.filter(r => since(r) > pickedAt).sort((a, b) => since(b) - since(a))[0];
  const row = flight ?? created ?? rows.find(r => idOf(r) === composerFor) ?? rows[0];
  if (!row) { showThreads(); renderEmpty(); return; }
  composerFor = idOf(row); composerRow = row;
  const draft = partOf(row, 'reply-draft')!, send = partOf(row, 'reply-send')!, stop = partOf(row, 'reply-stop');
  for (const node of [draft, send, stop]) { if (!node) continue; const mark = doc.createComment('zeroOS phone composer'); node.replaceWith(mark); composerPlaced.push([mark, node]); }
  built.composerActions.replaceChildren(...[send, stop].filter((n): n is ShellNode => !!n));
  built.composer.replaceChildren(draft, built.composerActions);
  showThreads(); renderEmpty();
 }
 /** The row's conversation id (the target row's Send is in the composer). */
 const idOf = (r: ShellNode) => r === composerRow ? composerFor : partOf(r, 'reply-send')?.dataset.replySend ?? null;
 /** Chat shows only the target thread (others `hidden`, not removed). Everywhere else every row is back. */
 function showThreads() {
  const texts = byId('texts');
  const single = !!built && current === 'phone' && screen === 'chat' && !!composerRow && !!texts && composerRow.parentNode === texts;
  for (const row of [...singled]) if (!single || row === composerRow || row.parentNode !== texts) { singled.delete(row); if (row.parentNode === texts || !single) row.hidden = false; }
  if (!single) return;
  for (const row of Array.from(texts!.children) as ShellNode[]) if (row !== composerRow && !singled.has(row)) { singled.add(row); row.hidden = true; }
 }
 /** History & Search: tapping a conversation (not one of its own fields or buttons) makes it the target and opens Chat. */
 function pickFrom(target: unknown) {
  const texts = byId('texts');
  if (!built || current !== 'phone' || screen !== 'history' || !texts) return;
  for (let n = target as ShellNode | null; n && n !== built.historyList; n = n.parentNode as ShellNode | null) {
   if (/^(input|textarea|button|select|label|option)$/i.test(String(n.tagName))) return;
   if (n.parentNode === texts) { const id = idOf(n); if (!id) return; composerFor = id; pickedAt = ++seq; navigate('chat'); mountComposer(); return; }
  }
 }
 /** Hide conversation rows whose title does not match the History search. Rerun after main.ts re-renders #texts. */
 function applyFilter() {
  const texts = byId('texts');
  if (!built || !texts) return;
  for (const row of [...filtered]) if (row.parentNode !== texts) filtered.delete(row);
  const needle = String((built.search as unknown as { value: string }).value ?? '').trim().toLowerCase();
  let shown = 0;
  for (const row of Array.from(texts.children) as ShellNode[]) {
   const title = ((row as unknown as { querySelector?(s: string): { value?: string } | null }).querySelector?.('input')?.value ?? '').toLowerCase();
   const hide = needle !== '' && !title.includes(needle);
   if (hide) { if (!filtered.has(row)) { filtered.add(row); row.hidden = true; } }
   else if (filtered.has(row)) { filtered.delete(row); row.hidden = false; }
   if (!row.hidden) shown++;
  }
  built.historyEmpty.hidden = shown > 0;
 }
 function clearFilter() {
  for (const row of filtered) row.hidden = false;
  filtered.clear();
  if (built) (built.search as unknown as { value: string }).value = '';
 }

 function navigate(next: Screen) {
  if (show(next)) sync();
 }
 /** Switch screens without sync(): renderPlanned runs from setContext before main.ts reveals #content, and sync() would
  *  read that hidden #content as signed out and drop the context it was just given. Returns whether it switched. */
 function show(next: Screen): boolean {
  if (!placeAllowed(context, next)) return false;
  screen = next;
  if (!built || current !== 'phone') return false;
  if (next !== 'history') clearFilter();
  if (next === 'history') showThreads();
  const texts = byId('texts');
  if (texts) (next === 'history' ? built.historyList : built.chatList).append(texts);
  for (const [s, section] of built.sections) section.hidden = s !== next;
  for (const [s, row] of built.navRows) { if (s === next) row.setAttribute('aria-current', 'page'); else row.setAttribute('aria-current', 'false'); }
  if (next === 'history') applyFilter(); else showThreads();
  return true;
 }
 function drawerKeydown(event: KeyEvent) {
  if (event.key === 'Escape') { event.preventDefault?.(); closeDrawer(true); }
 }
 function openDrawer() {
  if (!built || current !== 'phone' || drawerOpen || wide) return;
  doc.addEventListener('keydown', drawerKeydown);
  drawerOpen = true; built.drawer.hidden = false; built.scrim.hidden = false; built.menu.setAttribute('aria-expanded', 'true'); built.menu.setAttribute('aria-label', 'Close menu');
  sync();
 }
 /**
  * Close the drawer. Focus goes back to the menu button when it was in the drawer or on the scrim (hiding them would
  * drop it on <body>), or when `returnFocus` (Escape, scrim). Not while leaving the phone layout: the button is gone.
  */
 function closeDrawer(returnFocus = false) {
  const wasOpen = drawerOpen;
  doc.removeEventListener('keydown', drawerKeydown);
  drawerOpen = false;
  if (!built) return;
  const focused = (doc as unknown as { activeElement?: unknown }).activeElement as ShellNode | null | undefined;
  let inside = false;
  for (let n = focused ?? null; n; n = n.parentNode as ShellNode | null) if (n === built.drawer || n === built.scrim) { inside = true; break; }
  built.drawer.hidden = !(wide && current === 'phone'); built.scrim.hidden = true; built.menu.setAttribute('aria-expanded', 'false'); built.menu.setAttribute('aria-label', 'Open menu');
  if (wasOpen && current === 'phone' && (returnFocus || inside)) built.menu.focus?.();
 }

 /** Move `node` into `target`, leaving a placeholder where it was. */
 function move(node: ShellNode | null, target: ShellNode, label: string) {
  if (!node) return;
  const mark = doc.createComment('zeroOS phone layout: ' + label);
  node.replaceWith(mark);
  placed.push([mark, node]);
  target.append(node);
 }
 const labelOf = (id: string) => { const field = byId(id); const parent = field?.parentNode as ShellNode | null | undefined; return parent && String(parent.tagName).toLowerCase() === 'label' ? parent : field; };

 function enterPhone(): boolean {
  const status = byId('status'), content = byId('content');
  if (!status || !content || !root) return false;
  built ??= build();
  const b = built;
  // Chrome goes where #status was; #status itself moves into the status pair.
  move(status, b.statuspair, 'status');
  const statusMark = placed[placed.length - 1][0] as unknown as ShellNode;
  statusMark.before(b.chrome);
  move(byId('reload'), b.chatTools, 'reload');
  move(byId('reply-availability'), b.chatTools, 'reply-availability');
  move(labelOf('project-select'), b.chatTools, 'project-select');
  const create = byId('create-text');
  // An explicit pick: the next re-render's new row becomes the target. main.ts keeps its own click handler.
  if (create && !creatingListener) { creatingListener = true; create.addEventListener('click', () => { if (current === 'phone' && alive) { knownIds = new Set(rowIds()); pickedAt = ++seq; } }); }
  move(create, b.chatTools, 'create-text');
  move(byId('texts'), b.chatList, 'texts');
  move(byId('projects'), b.projectsBox, 'projects');
  move(byId('users-management'),b.sections.get('users')!,'users-management');
  move(labelOf('project-name'), b.projectsBox, 'project-name');
  move(byId('create-project'), b.projectsBox, 'create-project');
  move(byId('logout'), b.drawerTail, 'logout');
  // Leftover desktop-only pieces (the page header, the Projects/Conversations headings, the empty actions row).
  const main = b.chrome.parentNode as ShellNode | null;
  const leftovers = [
   ...(main ? (Array.from(main.children) as ShellNode[]).filter(n => String(n.tagName).toLowerCase() === 'header' && n !== (b.chrome as unknown)) : []),
   ...(Array.from(content.children) as ShellNode[]),
  ];
  for (const n of leftovers) { hiddenByShell.push([n, n.hidden]); n.hidden = true; }
  content.append(b.screens);
  // Sign-in brand from r06-v2 (purely presentational; Kitty styles .phone-mark and .phone-signin-title).
  const signin = byId('signin'), first = signin ? (Array.from(signin.children) as ShellNode[])[0] : undefined;
  if (first && !signinBrand.length) {
   const mark = make('span', 'phone-mark'); mark.setAttribute('aria-hidden', 'true');
   signinBrand.push(mark, make('p', 'phone-signin-title', 'zeroOS'));
   first.before(...signinBrand);
  }
  return true;
 }
 function leavePhone() {
  closeDrawer(); clearFilter(); restoreComposer(); showThreads(); knownIds = null;
  if (built) { built.projectsEmpty.hidden = true; built.chatEmpty.hidden = true; }
  for (const n of signinBrand.splice(0)) n.remove();
  for (const [node, was] of hiddenByShell.splice(0).reverse()) node.hidden = was;
  for (const [mark, node] of placed.splice(0).reverse()) mark.replaceWith(node);
  if (built) { built.chrome.remove(); built.screens.remove(); }
 }

 function updateDesktopToggle() {
  const want = current === 'desktop' && override === 'desktop' && detected === 'phone';
  if (want && !desktopToggle) {
   const status = byId('status');
   if (!status) return;
   desktopToggle = make('div', 'layout-toggle', 'Use phone layout');
   activate(desktopToggle, () => setOverride(null));
   status.before(desktopToggle);
  } else if (!want && desktopToggle) { desktopToggle.remove(); desktopToggle = null; }
 }
 function apply() {
  let next = resolveLayout(detected, override);
  if (next !== current) {
   if (next === 'phone') { if (!enterPhone()) next = 'desktop'; }
   else leavePhone();
   current = next;
   if (current === 'phone') { renderPlanned(); renderNotices(); navigate(screen); mountComposer(); }
  }
  if (root) root.dataset.layout = current;
  applyWide();
  updateDesktopToggle();
  sync();
 }
 function applyWide() {
  const on = current === 'phone' && !!built;
  if (root) { if (on) root.dataset.shell = wide ? 'wide' : 'narrow'; else delete root.dataset.shell; }
  if (!on || !built) return;
  if (wide) { if (drawerOpen) closeDrawer(); built.drawer.hidden = false; built.scrim.hidden = true; built.menu.hidden = true; }
  else { built.menu.hidden = false; if (!drawerOpen) built.drawer.hidden = true; }
 }
 const onWide = () => { readWide(); applyWide(); };
 try { if (wideQuery?.addEventListener) wideQuery.addEventListener('change', onWide); else wideQuery?.addListener?.(onWide); } catch { /* fixed width */ }
 function setOverride(layout: Layout | null) { override = layout; apply(); }

 // Follow #content visibility so the status lines stay accurate (polled below when there is no MutationObserver).
 const view = (doc as unknown as { defaultView?: { MutationObserver?: new (cb: () => void) => { observe(n: unknown, o: unknown): void; disconnect(): void } } }).defaultView;
 let observer: { disconnect(): void } | null = null;
 try {
  const content = byId('content');
  if (view?.MutationObserver && content) { const o = new view.MutationObserver(() => sync()); o.observe(content, { attributes: true, attributeFilter: ['hidden'] }); observer = o; }
 } catch { observer = null; }
 // main.ts render() empties #texts and appends fresh rows; reapply the History filter to them.
 let textsObserver: { disconnect(): void } | null = null, projectsObserver: { disconnect(): void } | null = null;
 try {
  const list = byId('texts');
  if (view?.MutationObserver && list) { const o = new view.MutationObserver(() => { applyFilter(); mountComposer(); }); o.observe(list, { childList: true }); textsObserver = o; canPin = true; }
  const projectList = byId('projects');
  if (view?.MutationObserver && projectList) { const o = new view.MutationObserver(() => renderEmpty()); o.observe(projectList, { childList: true }); projectsObserver = o; }
 } catch { textsObserver = null; projectsObserver = null; canPin = false; }
 // F12 fallback, only without MutationObserver: poll the same signals on the window's timer (none: no fallback, the
 // static closed default). Pinning stays off here: a re-render between two polls could leave a stale reply box pinned.
 const timers = view as { setInterval?(fn: () => void, ms: number): unknown; clearInterval?(id: unknown): void } | undefined;
 let poll: unknown = null;
 if (!view?.MutationObserver && typeof timers?.setInterval === 'function') {
  let last: unknown[] = [];
  poll = timers.setInterval(() => {
   const now = [isSignedIn(), ...Array.from(byId('texts')?.children ?? []), null, ...Array.from(byId('projects')?.children ?? [])];
   if (now.length === last.length && now.every((v, i) => v === last[i])) return;
   last = now; applyFilter(); sync();
  }, FALLBACK_POLL_MS);
 }
 const unwatch = watchLayout(matchMedia, layout => { detected = layout; apply(); });
 apply();

 return {
  get layout() { return current; },
  setOverride,
  setContext(next) {
   // RB3 delta3 (d): `next` is already the verified projection, whose Super field is named `super` (parseContext mapped capabilities.super).
   const parsed = next ? parseContext(next, 'super') : null;
   context = parsed?.ok ? parsed.context : null;
   if (next) { unreachable = false; renderNotices(); }
   renderPlanned(); renderLines();
  },
  showPower(observation) { power = observation; renderNotices(); },
  setUnreachable(value) { unreachable = value; renderNotices(); renderLines(); },
  navigate,
  openDrawer,
  closeDrawer: () => closeDrawer(),
  sync,
  destroy() { try { if (wideQuery?.removeEventListener) wideQuery.removeEventListener('change', onWide); else wideQuery?.removeListener?.(onWide); } catch { /* none */ } unwatch(); if (poll !== null) timers?.clearInterval?.(poll); poll = null; observer?.disconnect(); textsObserver?.disconnect(); projectsObserver?.disconnect(); canPin = false; alive = false; override = null; detected = 'desktop'; apply(); if (root) delete root.dataset.layout; },
 };
}
