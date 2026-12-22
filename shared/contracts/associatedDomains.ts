/** Connection09 W61: developer-mode Apple webcredentials association (AASA) for the private RP host.
 * Closed, typed value only. No applinks, appclips, wildcards or any other association service. The app IDs come from the
 * host-selected stored profile (never the browser, environment or request); this module never names a real Team or bundle ID. */
export const AASA_PATH='/.well-known/apple-app-site-association';
export const AASA_MAX_APPS=8;
export const AASA_APP_ID_MAX=160;
export const AASA_MAX_BYTES=131072;
export type AssociatedApps={readonly webcredentials:readonly string[]};
/** <10 upper-case/digit Team ID>.<bundle ID with at least two labels>; no wildcard, no whitespace. */
const APP_ID=/^[A-Z0-9]{10}\.[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const refuse=():never=>{throw Error('Associated apps are invalid.');};
/** Returns a frozen copy (object and array) or throws. Exactly one key, webcredentials: 1..8 unique, bounded, well-formed IDs. */
export function parseAssociatedApps(value:unknown):AssociatedApps{
 if(!value||typeof value!=='object'||Array.isArray(value))return refuse();
 const keys=Object.keys(value);if(keys.length!==1||keys[0]!=='webcredentials')return refuse();
 const apps:unknown=(value as {webcredentials:unknown}).webcredentials;
 if(!Array.isArray(apps)||apps.length<1||apps.length>AASA_MAX_APPS)return refuse();
 const ids=apps as unknown[];
 if(!ids.every((id):id is string=>typeof id==='string'&&id.length<=AASA_APP_ID_MAX&&APP_ID.test(id)))return refuse();
 if(new Set(ids).size!==ids.length)return refuse();
 return Object.freeze({webcredentials:Object.freeze([...ids])});
}
/** Exact served bytes. Re-validates its input so an unvalidated value can never be rendered. */
export function aasaBody(apps:AssociatedApps):string{
 const valid=parseAssociatedApps(apps);
 const body=JSON.stringify({webcredentials:{apps:[...valid.webcredentials]}});
 if(new TextEncoder().encode(body).length>AASA_MAX_BYTES)return refuse();
 return body;
}
