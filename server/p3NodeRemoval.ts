/** 69169 N2: when a phone is removed in zeroOS, optionally also delete its node from the tailnet through the control API.
 *  OFF by default. Only `ZEROOS_P3_REMOVE_TAILNET_NODE=1` turns it on (needs Owner OK, see DELIVERY-LANE2.md); with it off
 *  nothing here is constructed and phone removal is exactly unchanged. With it on, the local removal has already been
 *  committed before this runs and never depends on it: one attempt per node, no retry, a small in-flight cap, and one
 *  closed log line per attempt. The line never names the node, the person, the reply or an error text. */
import type {InvitationProvider,NodeRemovalResult} from './p3InvitationProvider.js';

export const P3_NODE_REMOVAL_FLAG = 'ZEROOS_P3_REMOVE_TAILNET_NODE';
export const p3NodeRemovalEnabled = (env: NodeJS.ProcessEnv = process.env) => env[P3_NODE_REMOVAL_FLAG] === '1';
export type P3NodeRemovalOutcome = NodeRemovalResult | 'unavailable' | 'busy' | 'repeat';
export const P3_NODE_REMOVAL_LIMITS = Object.freeze({inFlight: 2, remembered: 256});
export const p3NodeRemovalLine = (result: P3NodeRemovalOutcome) => `[identity] phone-node-remove result=${result}`;

export function createP3NodeRemoval(options: {provider: () => InvitationProvider | null; log?: (line: string) => void}) {
  const log = options.log ?? ((line: string) => console.log(line));
  const attempted = new Set<string>();let inFlight = 0;
  const emit = (r: P3NodeRemovalOutcome) => {try {log(p3NodeRemovalLine(r));} catch { /* logging has no authority */ }};
  /** Fire-and-forget; resolves with the outcome for tests. Never throws, never retries. */
  return function removeNode(stableId: string): Promise<P3NodeRemovalOutcome> {
    if (attempted.has(stableId)) {emit('repeat'); return Promise.resolve('repeat');}
    if (inFlight >= P3_NODE_REMOVAL_LIMITS.inFlight) {emit('busy'); return Promise.resolve('busy');}
    let provider: InvitationProvider | null = null;
    try {provider = options.provider(); provider?.check();} catch {provider = null;}
    if (!provider?.removeDevice) {emit('unavailable'); return Promise.resolve('unavailable');}
    if (attempted.size >= P3_NODE_REMOVAL_LIMITS.remembered) attempted.delete(attempted.values().next().value!);
    attempted.add(stableId); inFlight++;
    return provider.removeDevice(stableId).catch((): NodeRemovalResult => 'failed').then(r => {inFlight--; emit(r); return r;});
  };
}
