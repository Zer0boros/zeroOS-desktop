import { useSyncExternalStore } from 'react';

const query = '(prefers-reduced-motion: reduce)';
const snapshot = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.(query).matches);
function subscribe(onChange: () => void) {
  const media = typeof window === 'undefined' ? undefined : window.matchMedia?.(query);
  media?.addEventListener('change', onChange);
  return () => media?.removeEventListener('change', onChange);
}

/** The same preference as the centralized CSS; it also discards suppressed entrance cues. */
export function useChatReducedMotion() {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}
