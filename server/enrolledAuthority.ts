/** Enrolled Personal authority: the origin/RP every stored passkey and invitation was issued for. Readers refuse a selection that differs, so a config edit or old-config restore cannot silently rebase them. */
import fs from 'node:fs';
import {LEGACY_PRIVATE_ORIGIN,LEGACY_PRIVATE_RP,canonicalHttpsOrigin} from '../shared/contracts/privateConnection.js';
import {IDENTITY_FORMAT_VERSION} from './identityFormat.js';
export type EnrolledAuthority=Readonly<{origin:string;rpId:string}>;
export const LEGACY_ENROLLED:EnrolledAuthority=Object.freeze({origin:LEGACY_PRIVATE_ORIGIN,rpId:LEGACY_PRIVATE_RP});
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function parseEnrolledAuthority(v:unknown):EnrolledAuthority{
 if(!record(v)||Object.keys(v).sort().join(',')!=='origin,rpId'||typeof v.rpId!=='string'||canonicalHttpsOrigin(v.origin)?.hostname!==v.rpId)throw Error('Invalid enrolled authority.');
 return Object.freeze({origin:v.origin as string,rpId:v.rpId});
}
/** Any remote credential (any state) or invitation (any state) on the Owner or a registered account. */
export function enrollmentEvidence(store:unknown):boolean{
 if(!record(store))return false;
 const envelopes=[store.remote,...(Array.isArray(store.accounts)?store.accounts.map(a=>record(a)?a.remote:undefined):[])];
 return envelopes.some(e=>record(e)&&(Array.isArray(e.credentials)&&e.credentials.some(c=>!record(c)||(c.kind!=='device-key-v1'&&c.kind!=='device-key-v2'))||Array.isArray(e.invitations)&&e.invitations.some(i=>!record(i)||(i.policy!=='p3-add-device-v1'&&i.policy!=='p3-new-person-v1'))));
}
/** Recorded authority, else legacy when enrollment evidence predates the record, else none. */
export function enrolledAuthority(store:unknown):EnrolledAuthority|null{
 if(record(store)&&Object.hasOwn(store,'enrolledAuthority')){if(typeof store.schemaVersion!=='number'||!Number.isInteger(store.schemaVersion)||store.schemaVersion<3||store.schemaVersion>IDENTITY_FORMAT_VERSION)throw Error('Invalid enrolled authority.');return parseEnrolledAuthority(store.enrolledAuthority);}
 return enrollmentEvidence(store)?LEGACY_ENROLLED:null;
}
export function sameEnrolled(a:EnrolledAuthority,b:{origin:string;rpId:string}){return a.origin===b.origin&&a.rpId===b.rpId;}
export function assertEnrolledAuthority(store:unknown,expected:{origin:string;rpId:string}){
 const e=enrolledAuthority(store);if(e&&!sameEnrolled(e,expected))throw Error('Enrolled Personal authority differs.');
}
/** Guarded regular-file read (no symlink, single link, bounded size); missing returns null. */
export function readRegularStore(file:string,limit=8*1024*1024):unknown|null{
 let fd:number;try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}
 try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size>limit)throw Error('Unsafe Identity store file.');return JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}
}
