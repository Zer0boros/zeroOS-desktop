/** 69169 C1 (Network page A5.1-1): one observation-only probe for "is zeroOS running", which the API uses to enforce
 *  the page rules. Home network and Expert (Browser address) settings change only while zeroOS is off; Phone access
 *  and Restart stay live. The Supervisor registers the probe when it loads. With no probe (a composition without a
 *  Supervisor) the state is 'unknown': the route then falls through to the existing stopped-host owner, which stays
 *  the authority for every configuration write. */
export type HostRunState = 'off' | 'running' | 'changing';
let probe: (() => HostRunState) | undefined;
export function registerHostRunState(read: () => HostRunState): void {probe = read;}
export function hostRunState(): HostRunState | 'unknown' {
  try {const value = probe?.(); return value === 'off' || value === 'running' || value === 'changing' ? value : 'unknown';} catch {return 'unknown';}
}
/** The one lock line (Design ruling v5.1: users don't know the term "OFF screen"). */
export const HOST_SETTINGS_LOCKED_CODE = 'ZEROOS-NETWORK-LOCKED';
export const HOST_SETTINGS_LOCKED_COPY = 'Turn zeroOS off to change this.';
