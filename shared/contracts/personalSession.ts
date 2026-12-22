import {LEGACY_PRIVATE_ORIGIN,canonicalHttpsOrigin} from './privateConnection.js';
/** Remote Personal only. The 12-hour absolute ceiling is interim, not 24 hours. */
export const PERSONAL_SESSION_POLICY=Object.freeze({idleMs:60*60_000,absoluteMs:12*60*60_000});
/** Legacy explicit-preview origin only; resume descriptors are bound to the page's own selected origin. */
export const PERSONAL_SESSION_ORIGIN=LEGACY_PRIVATE_ORIGIN;
/** Nonsecret locator only. Cookie + signing proof + current server session still govern admission. */
export type PersonalResume=Readonly<{version:1;origin:string;sessionId:string;expiresAt:number;browserKey:string}>;
export function personalResume(value:unknown,browserKey:string,origin:string,now=Date.now()):PersonalResume|null {
 if(!canonicalHttpsOrigin(origin))return null;
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(',')!=='browserKey,expiresAt,origin,sessionId,version'||v.version!==1||v.origin!==origin
  ||typeof v.sessionId!=='string'||!/^s_[A-Za-z0-9_-]{12}$/.test(v.sessionId)||v.browserKey!==browserKey||!/^[A-Za-z0-9_-]{87}$/.test(browserKey)
  ||!Number.isSafeInteger(v.expiresAt)||Number(v.expiresAt)<=now||Number(v.expiresAt)>now+PERSONAL_SESSION_POLICY.absoluteMs)return null;
 return {version:1,origin,sessionId:v.sessionId,expiresAt:Number(v.expiresAt),browserKey};
}
