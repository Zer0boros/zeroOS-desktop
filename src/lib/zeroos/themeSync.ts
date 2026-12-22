import type { ThemeName } from "./types";
import type { useZeroOS } from "./store";

/** Same key as the persisted store (store/persistence.ts persistOptions.name). */
export const THEME_STORAGE_KEY = "zeroos-local-v5";

/**
 * W55: keep this tab's in-memory theme in step with a theme another zeroOS tab persisted.
 * zustand persist writes the whole snapshot on every set(), so a tab still holding an old theme
 * would otherwise write it back (for example on pagehide) and the next load would paint it.
 * `storage` events only fire for writes from other tabs. Returns the unsubscribe function.
 */
export function watchStoredTheme(
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  getTheme: () => ThemeName,
  setTheme: (theme: ThemeName) => void,
): () => void {
  const onStorage = (event: Event) => {
    const { key, newValue } = event as StorageEvent;
    if (key !== THEME_STORAGE_KEY || newValue == null) return;
    let theme: unknown;
    try {
      theme = (JSON.parse(newValue) as { state?: { theme?: unknown } } | null)?.state?.theme;
    } catch {
      return;
    }
    if ((theme === "light" || theme === "dark") && theme !== getTheme()) setTheme(theme);
  };
  target.addEventListener("storage", onStorage);
  return () => target.removeEventListener("storage", onStorage);
}

/** The zeroOS store, as far as following another tab's theme needs it. */
export type ThemeStore = Pick<typeof useZeroOS, "getState" | "persist">;

/**
 * W55: this tab's store follows the theme other zeroOS tabs persist (AppShell wires it to window).
 * Low-3: the incoming value is adopted in memory only. Writing it back would store this tab's
 * whole snapshot, which can put an older theme over a newer one the other tab wrote meanwhile,
 * and is itself a new event for the other tab. The next real change in this tab persists as usual.
 */
export function followStoredTheme(
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  store: ThemeStore,
): () => void {
  return watchStoredTheme(target, () => store.getState().theme, (theme) => {
    const { storage } = store.persist.getOptions();
    if (!storage) {
      store.getState().setTheme(theme);
      return;
    }
    store.persist.setOptions({ storage: { ...storage, setItem: () => undefined } });
    try {
      store.getState().setTheme(theme);
    } finally {
      store.persist.setOptions({ storage });
    }
  });
}

/**
 * W56: the theme to use when nothing is stored. Follows the OS light/dark preference
 * (prefers-color-scheme), defaulting to dark. A stored theme always wins (persist merge and the
 * index.html pre-paint script both apply it over this). Guarded so it is safe under node tests.
 */
export function preferredTheme(
  media: ((query: string) => { matches: boolean }) | undefined = typeof globalThis.matchMedia === "function"
    ? (query) => globalThis.matchMedia(query)
    : undefined,
): ThemeName {
  try {
    return media?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
  } catch {
    return "dark";
  }
}
