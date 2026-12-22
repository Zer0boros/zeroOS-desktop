/** Prospective Route B saving. PE consent is independent of access; task evidence grants nothing. */
import {parseDirectory,parseScopedBinding,scopedCheck,scopedObject,type DirectoryIdentity,type ScopedBinding} from './scopedAccess.js';
import {parseBuildSaveAttempt,type BuildSaveAttempt} from './managedAutoSave.js';
export type ScopedSaveConsent={version:1;id:string;operationId:string;locationId:string;tenure:string;dataRoot:DirectoryIdentity;policy:'scoped-local-versions';issuedAt:number;issuedAtRevision:number;revokedAt:number|null};
export type ScopedSaveIntent={version:2;consent:ScopedSaveConsent;consentDigest:string;projectId:string;binding:ScopedBinding;grantDigest:string;peRevision:number};
export type ScopedSaveAttempt=Omit<BuildSaveAttempt,'version'|'authorization'>&{version:2;authorization:null|{kind:'scoped-standing-consent';consentId:string;consentDigest:string;peRevision:number;authorizedAt:number}};
export type CompletionSaveAttempt=BuildSaveAttempt|ScopedSaveAttempt;
const integer=(v:unknown)=>scopedCheck(Number.isSafeInteger(v)&&Number(v)>0,'save integer');
const id=(v:unknown)=>scopedCheck(typeof v==='string'&&/^[\w-]{1,200}$/.test(v),'save identity');
const digest=(v:unknown)=>scopedCheck(typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),'save digest');
export function parseScopedSaveConsent(value:unknown):ScopedSaveConsent{
 const v=scopedObject(value,['version','id','operationId','locationId','tenure','dataRoot','policy','issuedAt','issuedAtRevision','revokedAt']);
 scopedCheck(v.version===1&&v.policy==='scoped-local-versions'&&typeof v.id==='string'&&/^ssc_[a-f0-9-]{36}$/.test(v.id),'save policy');for(const k of ['operationId','locationId','tenure'])id(v[k]);integer(v.issuedAt);integer(v.issuedAtRevision);if(v.revokedAt!==null)integer(v.revokedAt);parseDirectory(v.dataRoot);return structuredClone(v) as ScopedSaveConsent;
}
export function parseScopedSaveIntent(value:unknown):ScopedSaveIntent{
 const v=scopedObject(value,['version','consent','consentDigest','projectId','binding','grantDigest','peRevision']);scopedCheck(v.version===2,'save intent version');const c=parseScopedSaveConsent(v.consent),b=parseScopedBinding(v.binding);id(v.projectId);digest(v.consentDigest);digest(v.grantDigest);integer(v.peRevision);
 scopedCheck(c.revokedAt===null&&b.revokedAt===null&&v.projectId===b.projectId&&c.locationId===b.locationId&&c.tenure===b.tenure&&Number(v.peRevision)>=c.issuedAtRevision,'save intent binding');return structuredClone(v) as ScopedSaveIntent;
}
/** Reuse phase/effect bounds, while keeping the old wire parser strictly v1. */
export function parseScopedSaveAttempt(value:unknown):ScopedSaveAttempt{
 const v=scopedObject(value,['version','id','authorization','candidateDigest','claimedAt','finishedAt','phase','effects','savedVersion','reason','detail']);scopedCheck(v.version===2,'save attempt version');let authorization=null;
 if(v.authorization!==null){const a=scopedObject(v.authorization,['kind','consentId','consentDigest','peRevision','authorizedAt']);scopedCheck(a.kind==='scoped-standing-consent'&&typeof a.consentId==='string'&&/^ssc_[a-f0-9-]{36}$/.test(a.consentId),'save authorization');authorization={...a,kind:'managed-standing-consent',consentId:(a.consentId as string).replace(/^ssc_/,'asc_')};}
 parseBuildSaveAttempt({...v,version:1,authorization});return structuredClone(v) as ScopedSaveAttempt;
}
export function parseCompletionSaveAttempt(v:unknown):CompletionSaveAttempt{return (v as {version?:unknown})?.version===2?parseScopedSaveAttempt(v):parseBuildSaveAttempt(v);}
