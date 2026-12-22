/** Presentation only: neither a comparison code nor a URL is approval authority. */
import {LEGACY_PRIVATE_ORIGIN,canonicalHttpsOrigin} from './privateConnection.js';
/** Legacy explicit-preview origin only; a stored profile supplies its own selected origin. */
export const PERSONAL_ORIGIN=LEGACY_PRIVATE_ORIGIN;
function approved(origin:string){if(!canonicalHttpsOrigin(origin))throw Error('Invitation unavailable.');return origin;}
/** `origin` is the server-selected Personal origin (host view or the verified Personal page), never user input. */
export function invitationShareLink(secret:string,origin:string){
 if(!/^[A-Za-z0-9_-]{43}$/.test(secret))throw Error('Invitation unavailable.');
 return approved(origin)+'/#invite='+secret;
}
export function consumeInvitationFragment(location:{origin:string;hash:string;pathname:string;search:string},history:{replaceState(data:unknown,unused:string,url:string):void},expectedOrigin:string){
 const fragment=location.hash;
 if(fragment)history.replaceState(null,'',location.pathname+location.search);
 if(!canonicalHttpsOrigin(expectedOrigin)||location.origin!==expectedOrigin||!fragment)return '';
 const match=/^#invite=([A-Za-z0-9_-]{43})$/.exec(fragment);
 if(!match)throw Error('This invitation link is not valid. Ask for a new device link.');
 return match[1];
}
export function comparisonCode(readBack:string){
 if(!/^[a-f0-9]{64}$/.test(readBack))throw Error('Comparison unavailable.');
 return readBack.slice(0,12).toUpperCase().match(/.{4}/g)!.join('–');
}

/** Display only; the server's invitation/challenge still determines account ownership. */
export function enrollmentAccountName(value:unknown):string{
 return typeof value==='string'&&value.trim().length>0&&value.length<=80?value:'Account name unavailable';
}
