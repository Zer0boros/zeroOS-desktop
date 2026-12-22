// Presentation only. A reachable zeroOS refused this window's local session (401 ZEROOS-SESSION-001).
// The refusal alone does not say why (restart, expiry, sign-out), so the copy never claims a cause.
// Reconnecting stays a deliberate native action: Local services → Reconnect (WindowHost.reconnect()).
// The native ⋯ Local services button sits opposite the window buttons (ChromePresentation): the
// page's `data-zer0-native-chrome` marker names the window-button side.
export const SESSION_ENDED_STATUS = 'Needs reconnecting';
export function localServicesLocation(marker: string | undefined = typeof document === 'undefined' ? undefined : document.documentElement?.dataset?.zer0NativeChrome): string {
  return marker === 'left' ? 'at the top right of this window' : marker === 'right' ? 'at the top left of this window' : 'at the top of this window';
}
export function sessionEndedDirections(where: string = localServicesLocation()): string {
  return `ZER0's local session with zeroOS ended and needs reconnecting. Open Local services (the ⋯ button ${where}) and choose Reconnect.`;
}
