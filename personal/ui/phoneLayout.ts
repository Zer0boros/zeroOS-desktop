/**
 * PRODUCT-05D (Helper2): phone-browser detection for the Personal page.
 *
 * Client-side only, on the existing route `/`. No user-agent sniffing, no URL or storage override (the private
 * guard refuses `/?…` and any fragment other than `#invite=` throws). Layout never changes capabilities or authority.
 *
 * phone = (pointer: coarse) and (hover: none): phones AND tablets get the zeroOS shell (RB3 B1, A 19:50). Its size is
 * handled inside the shell: below 768px a drawer, at or above it a fixed sidebar like the Mac (shellNav SHELL_WIDE_QUERY).
 * (Before RB3 the shell also needed (max-width: 640px) or a short landscape screen, so tablets got the plain page.)
 * Anything else, a missing `matchMedia`, or a throw falls back to desktop (today's page, unchanged).
 *
 * Pure module: `matchMedia` is injected, so tests need no browser.
 */

export type Layout = 'phone' | 'desktop';

export const PHONE_QUERIES = Object.freeze({
 input: '(pointer: coarse) and (hover: none)',
 narrow: '(max-width: 640px)',
 landscape: '(orientation: landscape) and (max-height: 500px)',
});

/** The part of `MediaQueryList` used here. A real `MediaQueryList` satisfies it. */
export interface MediaQueryListLike {
 readonly matches: boolean;
 addEventListener?(type: 'change', listener: () => void): void;
 removeEventListener?(type: 'change', listener: () => void): void;
 /** Legacy Safari (< 14) API. */
 addListener?(listener: () => void): void;
 removeListener?(listener: () => void): void;
}
export type MatchMedia = (query: string) => MediaQueryListLike;

/** Detected layout. Any problem with `matchMedia` means desktop. */
export function detectLayout(matchMedia: MatchMedia | undefined | null): Layout {
 if (typeof matchMedia !== 'function') return 'desktop';
 try {
  const m = (q: string) => matchMedia(q)?.matches === true;
  return m(PHONE_QUERIES.input) ? 'phone' : 'desktop';
 } catch {
  return 'desktop';
 }
}

/** The in-memory override (drawer → Settings) wins over detection. `null` means follow detection. */
export function resolveLayout(detected: Layout, override: Layout | null): Layout {
 return override ?? detected;
}

/**
 * Call `onChange` with the newly detected layout whenever any of the three queries changes (resize, rotation,
 * split view). Uses MediaQueryList `change` events only, never `window` resize listeners.
 * Returns an unsubscribe function. A missing or throwing `matchMedia` subscribes to nothing.
 */
export function watchLayout(matchMedia: MatchMedia | undefined | null, onChange: (layout: Layout) => void): () => void {
 if (typeof matchMedia !== 'function') return () => {};
 const undo: Array<() => void> = [];
 const listener = () => onChange(detectLayout(matchMedia));
 try {
  for (const query of Object.values(PHONE_QUERIES)) {
   const list = matchMedia(query);
   if (!list) continue;
   if (typeof list.addEventListener === 'function') {
    list.addEventListener('change', listener);
    undo.push(() => list.removeEventListener?.('change', listener));
   } else if (typeof list.addListener === 'function') {
    list.addListener(listener);
    undo.push(() => list.removeListener?.(listener));
   }
  }
 } catch {
  // Detection keeps its last value; the page keeps working.
 }
 return () => { for (const u of undo.splice(0)) { try { u(); } catch { /* ignore */ } } };
}

/** Some mobile keyboards reduce the visual viewport without resizing the layout viewport.
 * Keep only the focused Personal chat inside that visible area. Browser zoom retains its normal behavior. */
export function fitFocusedComposer(input: HTMLTextAreaElement) {
 const page = input.ownerDocument, win = page.defaultView, viewport = win?.visualViewport;
 const shell = input.closest<HTMLElement>('.zero-shell');
 if (!win || !viewport || !shell) return;
 const coarse = win.matchMedia('(pointer: coarse)');
 const reset = () => {
  shell.removeAttribute('data-personal-typing');
  shell.style.removeProperty('--personal-typing-height');
  shell.style.removeProperty('--personal-typing-top');
 };
 const update = () => {
  // innerHeight can shrink with the keyboard while the root layout is still full height.
  const layoutHeight = Math.max(page.documentElement.clientHeight, win.innerHeight);
  const zoomed = Math.abs(1 - viewport.scale) * viewport.width > 1;
  const fitting = shell.hasAttribute('data-personal-typing');
  if ((!fitting && page.activeElement !== input) || !coarse.matches || zoomed || viewport.height >= layoutHeight - 1 || viewport.height <= 0) {
   reset();
   return;
  }
  shell.style.setProperty('--personal-typing-height', viewport.height + 'px');
  shell.style.setProperty('--personal-typing-top', viewport.offsetTop + 'px');
  shell.setAttribute('data-personal-typing', '');
 };
 // iOS can blur before restoring the viewport. Keep fitting until it recovers
 // unless another control takes focus.
 const onFocusIn = (event: FocusEvent) => {
  if (event.target !== input && shell.hasAttribute('data-personal-typing')) reset();
 };
 input.addEventListener('focus', update);
 page.addEventListener('focusin', onFocusIn);
 viewport.addEventListener('resize', update);
 viewport.addEventListener('scroll', update);
 coarse.addEventListener('change', update);
 update();
 return () => {
  input.removeEventListener('focus', update);
  page.removeEventListener('focusin', onFocusIn);
  viewport.removeEventListener('resize', update);
  viewport.removeEventListener('scroll', update);
  coarse.removeEventListener('change', update);
  reset();
 };
}
