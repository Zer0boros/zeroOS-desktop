/** Closed restart-stable directory identity (Run2, Tier 3 gate 2026-10-16).
 * v1 {path,dev,ino}: boot-scoped, compared exactly as before.
 * v2 adds `volume`: only for directories on the Mac's system Data volume. Its dev is the
 * capture boot's value and is never compared; the current boot's verified Data-volume device
 * is compared instead. Legacy v1 records are never upgraded. */
export type RootDataVolume={kind:'root-data';uuid:string};
export const VOLUME_UUID=/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
export function parseRootDataVolume(v:unknown):RootDataVolume{
 if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('Invalid volume identity.');
 const o=v as Record<string,unknown>,keys=Object.keys(o);
 if(keys.length!==2||o.kind!=='root-data'||typeof o.uuid!=='string'||!VOLUME_UUID.test(o.uuid))throw new Error('Invalid volume identity.');
 return {kind:'root-data',uuid:o.uuid};
}
/** Allowed keys for a closed form that may carry the optional v2 volume. */
export function identityKeys(o:unknown,base:string[]){return o&&typeof o==='object'&&!Array.isArray(o)&&Object.hasOwn(o,'volume')?[...base,'volume']:base;}
