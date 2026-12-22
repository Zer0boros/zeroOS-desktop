/** RB3 (X review M-1/M-2, Owner/Auditor H1): the ONE list of Mac confirmations that a session unlock may
 *  cover. Everything else needs a fresh local authentication ('approve-fresh'), on the server and in the
 *  controller (native/zeroos/HostEntryClient.swift reads the same pattern; its tests compare this file). */
export const SESSION_COVERED_KINDS=['lifecycle.recover','identity.revoke-session'] as const;
/** Per-person feature switches (ROLES-ACCESS-MATRIX). Turning one OFF only removes access; turning one ON always asks fresh. */
export const FEATURE_KEYS=['chat','projects','library','memory','imagine','biovault'] as const;
export type FeatureKey=typeof FEATURE_KEYS[number];
// Owner next6: every Mac user/device approval asks fresh; delegated phone policy is unchanged.
// FRESH-AUTH-COVERED-REMOTE (kept byte-identical to HostConfirmation.coveredRemote in Swift)
export const COVERED_REMOTE_PATTERN='^(new person: invite|all phones and browsers: disconnect|person_[0-9a-f]{32}: (invite|cancel|decline|block|unblock|revoke-sessions|revoke-device|revoke super|revoke power|disallow invite|feature (chat|projects|library|memory|imagine|biovault) (on|off)))$';
const COVERED_REMOTE=new RegExp(COVERED_REMOTE_PATTERN);
/** True only for a request a session unlock may approve without a new local authentication. Default-deny. */
export function sessionCoveredEffect(effect:{kind:string;target:string}):boolean{
  if((SESSION_COVERED_KINDS as readonly string[]).includes(effect.kind))return true;
  return effect.kind==='identity.remote'&&COVERED_REMOTE.test(effect.target);
}
