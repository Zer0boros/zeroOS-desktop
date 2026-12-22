/** Network r3-4: plain failure lines for the admin-facing Personal tools and Recovery Details sections.
 *  The reader is the Admin, so a failure never hands off to "Contact your Admin". Each line says what happened, why when known,
 *  what to try, and a small code (PT-… or RD-…). The raw transport or server text is never shown. */
import {createPrivateConnectionApi} from './privateConnectionApi';

export type SectionFailureKind='signed-out'|'not-allowed'|'not-confirmed'|'locked'|'unavailable'|'malformed'|'transport';
/** r4: the server's A5.1-1 lock refusal (409 ZEROOS-NETWORK-LOCKED) reads as the one lock line. */
export const SECTION_LOCK_LINE='🔒 Turn zeroOS off to change this.';
export class SectionRequestError extends Error{
 constructor(readonly kind:SectionFailureKind,readonly status?:number){super(`Request failed (${kind}).`);}
}
/** Wraps fetch so a refused or failed request carries its kind. OK replies pass through untouched. */
export function classifiedRequest(request:typeof fetch=(...args)=>fetch(...args)):typeof fetch{
 return async(input,init)=>{
  let response:Response;
  try{response=await request(input,init);}catch{throw new SectionRequestError('transport');}
  if(response.ok)return response;
  if(response.status===401)throw new SectionRequestError('signed-out',401);
  if(response.status===403){
   let code:unknown;try{code=((await response.json()) as {code?:unknown})?.code;}catch{code=undefined;}
   throw new SectionRequestError(code==='ZEROOS-IDENTITY-003'?'not-allowed':'not-confirmed',403);
  }
  if(response.status===409){let code:unknown;try{code=((await response.clone().json()) as {code?:unknown})?.code;}catch{code=undefined;}if(code==='ZEROOS-NETWORK-LOCKED')throw new SectionRequestError('locked',409);}
  throw new SectionRequestError('unavailable',response.status);
 };
}
const kindOf=(e:unknown):SectionFailureKind=>e instanceof SectionRequestError?e.kind:e instanceof Error?'malformed':'transport';
const suffix=(e:unknown)=>{const k=kindOf(e),s=e instanceof SectionRequestError?e.status:undefined;
 return k==='signed-out'?'401':k==='not-allowed'?'403':k==='not-confirmed'?'CONF':k==='unavailable'?String(s&&s>=400&&s<600?s:503):k==='malformed'?'BAD':'NET';};
/** r2-copy (Design): Personal tools failures that need a retry are one short line with their own code.
 *  The next step is this one constant, so a wording change is a one-line swap. */
export const PT_NEXT_STEP='Try again.';
const PT_SHORT={read:"Personal tools isn't working",change:"Personal tools couldn't be changed"} as const;
/** what: the action in plain words, e.g. "read the storage details" or "change Personal tools". */
export function sectionFailureText(prefix:'PT'|'RD',what:string,error:unknown):string{
 const k=kindOf(error);
 if(k==='locked')return SECTION_LOCK_LINE;
 const line=k==='signed-out'?`zeroOS couldn't ${what} because the sign-in on this computer ended. Sign in again, then try again.`
  :k==='not-allowed'?`zeroOS couldn't ${what} because this sign-in isn't the Admin sign-in. Sign in as Admin on this computer, then try again.`
  :prefix==='PT'?`${PT_SHORT[what.startsWith('change')?'change':'read']} (${prefix}-${suffix(error)}). ${PT_NEXT_STEP}`
  :k==='not-confirmed'?`zeroOS couldn't ${what} because the change wasn't confirmed. Try again and confirm it in zeroOS; if it stays, restart zeroOS.`
  :k==='unavailable'?`zeroOS couldn't ${what} right now. Try again in a minute; if it stays, restart zeroOS.`
  :k==='malformed'?`zeroOS couldn't ${what} because the reply didn't make sense. Try restarting zeroOS; if it stays, update zeroOS.`
  :`zeroOS couldn't ${what} because it couldn't reach its own service. Check zeroOS is still on, then try again.`;
 return prefix==='PT'&&k!=='signed-out'&&k!=='not-allowed'?line:`${line} Code ${prefix}-${suffix(error)}`;
}
/** The same private-connection read and change the sections used before, with classified failures. */
export const adminPrivateConnectionApi=createPrivateConnectionApi('http://127.0.0.1:8787',classifiedRequest());
