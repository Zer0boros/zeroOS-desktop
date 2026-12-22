/** PRODUCT-05D: phone-browser detection (personal/ui/phoneLayout.ts). Injected matchMedia fakes only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fitFocusedComposer, PHONE_QUERIES, detectLayout, resolveLayout, watchLayout, type MatchMedia } from '../personal/ui/phoneLayout.ts';

type State = { input: boolean; narrow: boolean; landscape: boolean };
function media(initial: State, legacy = false) {
 let state = { ...initial };
 const listeners = new Set<() => void>(), asked: string[] = [];
 const key = (q: string) => (Object.entries(PHONE_QUERIES).find(([, v]) => v === q)?.[0]) as keyof State | undefined;
 const matchMedia: MatchMedia = q => {
  asked.push(q);
  const k = key(q);
  const list = { get matches() { return k ? state[k] : false; } } as { matches: boolean; addEventListener?: unknown; removeEventListener?: unknown; addListener?: unknown; removeListener?: unknown };
  if (legacy) { list.addListener = (fn: () => void) => listeners.add(fn); list.removeListener = (fn: () => void) => listeners.delete(fn); }
  else { list.addEventListener = (_: string, fn: () => void) => listeners.add(fn); list.removeEventListener = (_: string, fn: () => void) => listeners.delete(fn); }
  return list as ReturnType<MatchMedia>;
 };
 return { matchMedia, asked, listeners, set(next: Partial<State>) { state = { ...state, ...next }; for (const fn of [...listeners]) fn(); } };
}

test('detection truth table (RB3 B1): coarse+no-hover, any width (phone and tablet)', () => {
 for (const input of [false, true]) for (const narrow of [false, true]) for (const landscape of [false, true]) {
  // RB3 B1 (retargeted): touch-only devices of any width (phones AND tablets) get the responsive shell.
  const expected = input ? 'phone' : 'desktop';
  assert.equal(detectLayout(media({ input, narrow, landscape }).matchMedia), expected, JSON.stringify({ input, narrow, landscape }));
 }
});

test('the exact approved queries are used, with no user-agent input', () => {
 const m = media({ input: true, narrow: true, landscape: false });
 detectLayout(m.matchMedia);
 assert.deepEqual(PHONE_QUERIES, { input: '(pointer: coarse) and (hover: none)', narrow: '(max-width: 640px)', landscape: '(orientation: landscape) and (max-height: 500px)' });
 assert.ok(m.asked.every(q => (Object.values(PHONE_QUERIES) as string[]).includes(q)));
});

test('a narrow window with a mouse stays desktop', () => {
 assert.equal(detectLayout(media({ input: false, narrow: true, landscape: false }).matchMedia), 'desktop');
});

test('no matchMedia, a throwing matchMedia, or a broken list falls back to desktop', () => {
 assert.equal(detectLayout(undefined), 'desktop');
 assert.equal(detectLayout(null), 'desktop');
 assert.equal(detectLayout((() => { throw Error('synthetic'); }) as MatchMedia), 'desktop');
 assert.equal(detectLayout((() => undefined) as unknown as MatchMedia), 'desktop');
 assert.doesNotThrow(() => watchLayout((() => { throw Error('synthetic'); }) as MatchMedia, () => {})());
 assert.doesNotThrow(() => watchLayout(undefined, () => {})());
});

test('change events re-evaluate (rotation, resize, split view) and unsubscribe cleanly', () => {
 const m = media({ input: true, narrow: true, landscape: false }), seen: string[] = [];
 const stop = watchLayout(m.matchMedia, l => seen.push(l));
 assert.equal(m.listeners.size, 1, 'one shared listener subscribed on the three lists');
 m.set({ narrow: false, landscape: true }); // rotated phone
 m.set({ landscape: false }); // split view wider than 640 px
 m.set({ narrow: true });
 assert.deepEqual(seen.slice(-3), ['phone', 'phone', 'phone'], 'RB3 B1 (retargeted): width changes keep a touch device in the shell');
 m.set({ input: false }); assert.equal(seen.at(-1), 'desktop', 'a mouse/trackpad leaves the shell'); m.set({ input: true });
 stop();
 assert.equal(m.listeners.size, 0);
 m.set({ narrow: false });
 assert.equal(seen.at(-1), 'phone', 'no callback after unsubscribe');
});

test('legacy Safari addListener API is supported', () => {
 const m = media({ input: true, narrow: true, landscape: false }, true), seen: string[] = [];
 const stop = watchLayout(m.matchMedia, l => seen.push(l));
 m.set({ input: false });
 assert.equal(seen.at(-1), 'desktop');
 stop();
 assert.equal(m.listeners.size, 0);
});

test('override wins over detection; null follows detection', () => {
 assert.equal(resolveLayout('phone', 'desktop'), 'desktop');
 assert.equal(resolveLayout('desktop', 'phone'), 'phone');
 assert.equal(resolveLayout('phone', null), 'phone');
 assert.equal(resolveLayout('desktop', null), 'desktop');
});


test('only the focused coarse-pointer composer fits a reduced unzoomed visual viewport', () => {
 const viewport = Object.assign(new EventTarget(), { height: 844, width: 390, offsetTop: 0, scale: 1 });
 const pointer = Object.assign(new EventTarget(), { matches: true });
 const values = new Map<string, string>();
 const shell = {
  hasAttribute: (key: string) => values.has(key),
  setAttribute: (key: string, value: string) => values.set(key, value),
  removeAttribute: (key: string) => values.delete(key),
  style: { setProperty: (key: string, value: string) => values.set(key, value), removeProperty: (key: string) => values.delete(key) },
 };
 const page = Object.assign(new EventTarget(), { activeElement: null as EventTarget | null, documentElement: { clientHeight: 844 }, defaultView: { visualViewport: viewport, innerHeight: 844, matchMedia: () => pointer } });
 const input = Object.assign(new EventTarget(), { ownerDocument: page, closest: () => shell });
 const stop = fitFocusedComposer(input as unknown as HTMLTextAreaElement)!;
 const resize = (height: number, offsetTop: number, scale = 1) => {
  Object.assign(viewport, { height, offsetTop, scale });viewport.dispatchEvent(new Event('resize'));
 };
 resize(442, 32);assert.equal(values.size, 0, 'unfocused');
 page.activeElement=input;input.dispatchEvent(new Event('focus'));
 assert.equal(values.get('--personal-typing-height'), '442px');assert.equal(values.get('--personal-typing-top'), '32px');
 page.defaultView.innerHeight = 442;
 resize(442, 32);
 assert.equal(values.get('--personal-typing-height'), '442px', 'layout remains tall when innerHeight follows the keyboard');
 page.defaultView.innerHeight = 844;
 resize(442, 32, 1.00001);
 assert.equal(values.get('--personal-typing-height'), '442px', 'subpixel scale rounding preserves fitting');
 viewport.offsetTop=40;viewport.dispatchEvent(new Event('scroll'));assert.equal(values.get('--personal-typing-top'), '40px');
 resize(390, 36, 1.5);assert.equal(values.size, 0, 'pinch zoom');
 resize(442, 32);pointer.matches=false;pointer.dispatchEvent(new Event('change'));assert.equal(values.size, 0, 'fine pointer');
 pointer.matches=true;pointer.dispatchEvent(new Event('change'));assert.ok(values.has('data-personal-typing'));
 resize(844, 0);assert.equal(values.size, 0, 'keyboard closed');
 resize(442, 32);
 page.activeElement=null;
 input.dispatchEvent(new Event('blur'));
 assert.equal(values.get('--personal-typing-height'), '442px', 'blur can precede keyboard dismissal');
 resize(632, 12);
 assert.equal(values.get('--personal-typing-height'), '632px', 'follow the keyboard while it is closing');
 resize(844, 0);
 assert.equal(values.size, 0, 'release once the viewport recovers');
 resize(442, 32);
 assert.equal(values.size, 0, 'another resize cannot start fitting an unfocused chat');
 page.activeElement=input; input.dispatchEvent(new Event('focus'));
 page.activeElement=page; page.dispatchEvent(new Event('focusin'));
 assert.equal(values.size, 0, 'focusing another control ends composer adjustment');
 page.activeElement=input;input.dispatchEvent(new Event('focus'));stop();assert.equal(values.size, 0);
 resize(420, 27);assert.equal(values.size, 0, 'retired composer stopped observing');
});
