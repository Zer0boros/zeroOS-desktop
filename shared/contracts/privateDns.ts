/** 206 route 2 (S8-d, D5 option a; docs/architecture-gates/2026-12-08-206-route2-name-service.md): the live state of
 *  zeroOS's own name service for zeroos.home.arpa, for step 4 of Network → Other computers (browser).
 *  Host-local Mac admin GET only. Read-only: it reports what the launcher's child wrote; it never starts or stops anything.
 *  - not-set-up: no route (Set up, step 2, not done);
 *  - answering: the name service runs on this Mac; lastAnsweredAt is when it last answered another computer this session
 *    (null = not yet); answeredBefore: another computer found zeroOS at this address in an earlier session too;
 *  - port-busy: another program holds the name-lookup port (E-R3);
 *  - not-running: nothing answers (zeroOS off, Tailscale not ready, or stopped);
 *  - unknown: the status could not be read safely. */
export const PRIVATE_DNS_STATUS_ENDPOINT='/identity/private-dns-status';
export type PrivateDnsState='not-set-up'|'answering'|'port-busy'|'not-running'|'unknown';
export type PrivateDnsStatus={state:PrivateDnsState;lastAnsweredAt:string|null;answeredBefore:boolean};
export const PRIVATE_DNS_STATES:readonly PrivateDnsState[]=['not-set-up','answering','port-busy','not-running','unknown'];
export function parsePrivateDnsStatus(value:unknown):PrivateDnsStatus{
 const v=value as Record<string,unknown>;
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='answeredBefore,lastAnsweredAt,state'||!PRIVATE_DNS_STATES.includes(v.state as PrivateDnsState))throw Error('Name service status unavailable.');
 if(v.lastAnsweredAt!==null&&(typeof v.lastAnsweredAt!=='string'||v.state!=='answering'||Number.isNaN(Date.parse(v.lastAnsweredAt))))throw Error('Name service status unavailable.');
 if(typeof v.answeredBefore!=='boolean'||v.answeredBefore&&v.state!=='answering')throw Error('Name service status unavailable.');
 return {state:v.state as PrivateDnsState,lastAnsweredAt:v.lastAnsweredAt as string|null,answeredBefore:v.answeredBefore};
}
