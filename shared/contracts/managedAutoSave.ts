/** Closed managed automatic-save forms (Run58). PE owns consent; Coding owns
 * task intent and the single completion attempt. None of these is a human review. */
import {closed} from './managedCoding.js';
import {identityKeys,parseRootDataVolume,type RootDataVolume} from './fsIdentity.js';

export type AutoSaveRevocation='owner-disabled'|'area-changed';
/** Standing, revocable PE consent for future completed drafts in ZER0-created
 * folders inside one exact managed area. Separate from area/folder access. */
export type SessionSaveTarget = 'future' | readonly string[];
export type AutoSaveConsent=({version:1;sessionTarget?:never}|{version:2;sessionTarget:SessionSaveTarget}) & {id:string;operationId:string;scope:'managed-area-folders';
 area:{id:string;revision:number;path:string;dev:number;ino:number;volume?:RootDataVolume};dataRoot:{path:string;dev:number;ino:number;volume?:RootDataVolume};
 issuedAt:number;issuedAtRevision:number;excludedProjects:string[];revokedAt:number|null;revocationReason:AutoSaveRevocation|null};
/** Immutable admission snapshot. Provenance for a possible later save, never a dispatch token. */
export type BuildSaveIntent={version:1;consent:AutoSaveConsent;consentDigest:string;projectId:string;allocationKey:string;grantDigest:string;peRevision:number};
export type BuildSavePhase='claimed'|'applying'|'versioning'|'saved'|'refused'|'failed'|'unknown';
export type BuildSaveReason='authority'|'stale-candidate'|'source-drift'|'unsafe-source'|'unsettled'|'cancelled'|'capacity'|'persistence'|'interrupted';
export type BuildSaveAttempt={version:1;id:string;
 authorization:null|{kind:'managed-standing-consent';consentId:string;consentDigest:string;peRevision:number;authorizedAt:number};
 candidateDigest:string|null;claimedAt:number;finishedAt:number|null;phase:BuildSavePhase;effects:'none'|'possible';
 savedVersion:null|{commit:string;parent:string;tree:string};reason:BuildSaveReason|null;detail:string|null};

export const AUTO_SAVE_LIMITS=Object.freeze({consents:1024,excludedProjects:1024,consentBytes:8192,attemptBytes:16384,detailChars:2048});
const PHASES:BuildSavePhase[]=['claimed','applying','versioning','saved','refused','failed','unknown'];
const REASONS:BuildSaveReason[]=['authority','stale-candidate','source-drift','unsafe-source','unsettled','cancelled','capacity','persistence','interrupted'];
function must(ok:unknown,code:string):asserts ok{if(!ok)throw new Error(code);}
function int(v:unknown,min=0){must(Number.isSafeInteger(v)&&Number(v)>=min,'AUTOSAVE_INTEGER');return Number(v);}
function text(v:unknown,re:RegExp){must(typeof v==='string'&&re.test(v),'AUTOSAVE_TEXT');return v as string;}
const ABS=/^\/[^\0]{0,4095}$/,HEX=/^[a-f0-9]{64}$/,COMMIT=/^[a-f0-9]{40,64}$/,ID=/^[A-Za-z0-9_-]{1,200}$/;
function identity(v:unknown){const r=closed(v,identityKeys(v,['path','dev','ino']));return {path:text(r.path,ABS),dev:int(r.dev),ino:int(r.ino),...(r.volume!==undefined?{volume:parseRootDataVolume(r.volume)}:{})};}

export function parseAutoSaveConsent(value:unknown):AutoSaveConsent{
 const sessionVersion=!!value&&typeof value==='object'&&'version' in value&&value.version===2;
 const v=closed(value,['version',...(sessionVersion?['sessionTarget']:[]),'id','operationId','scope','area','dataRoot','issuedAt','issuedAtRevision','excludedProjects','revokedAt','revocationReason']);
 must((v.version===1||v.version===2)&&v.scope==='managed-area-folders','AUTOSAVE_CONSENT_VERSION');
 const target=v.sessionTarget;
 if(v.version===2)must(target==='future'||Array.isArray(target)&&target.length>0&&target.length<=AUTO_SAVE_LIMITS.excludedProjects&&target.every(key=>typeof key==='string'&&HEX.test(key))&&new Set(target).size===target.length,'AUTOSAVE_SESSION_TARGET');
 const a=closed(v.area,identityKeys(v.area,['id','revision','path','dev','ino']));
 must(Array.isArray(v.excludedProjects)&&v.excludedProjects.length<=AUTO_SAVE_LIMITS.excludedProjects&&v.excludedProjects.every(p=>typeof p==='string'&&p.length>0&&p.length<=200)&&new Set(v.excludedProjects).size===v.excludedProjects.length,'AUTOSAVE_EXCLUDED');
 const revokedAt=v.revokedAt===null?null:int(v.revokedAt,1);
 must(revokedAt===null?v.revocationReason===null:v.revocationReason==='owner-disabled'||v.revocationReason==='area-changed','AUTOSAVE_REVOCATION');
 const consent:AutoSaveConsent={...(v.version===1?{version:1 as const}:{version:2 as const,sessionTarget:target==='future'?'future' as const:[...target as string[]]}),id:text(v.id,/^asc_[a-f0-9-]{36}$/),operationId:text(v.operationId,ID),scope:'managed-area-folders',
  area:{id:text(a.id,/^area_[a-f0-9]{64}$/),revision:int(a.revision,1),path:text(a.path,ABS),dev:int(a.dev),ino:int(a.ino),...(a.volume!==undefined?{volume:parseRootDataVolume(a.volume)}:{})},dataRoot:identity(v.dataRoot),
  issuedAt:int(v.issuedAt,1),issuedAtRevision:int(v.issuedAtRevision,1),excludedProjects:[...v.excludedProjects as string[]],revokedAt,revocationReason:v.revocationReason as AutoSaveRevocation|null};
 must(new TextEncoder().encode(JSON.stringify(consent)).length<=AUTO_SAVE_LIMITS.consentBytes,'AUTOSAVE_CONSENT_BYTES');
 return consent;
}
export function parseBuildSaveIntent(value:unknown):BuildSaveIntent{
 const v=closed(value,['version','consent','consentDigest','projectId','allocationKey','grantDigest','peRevision']);must(v.version===1,'AUTOSAVE_INTENT_VERSION');
 const consent=parseAutoSaveConsent(v.consent);must(consent.revokedAt===null,'AUTOSAVE_INTENT_REVOKED');
 const intent={version:1 as const,consent,consentDigest:text(v.consentDigest,HEX),projectId:text(v.projectId,/^[^\0]{1,200}$/),allocationKey:text(v.allocationKey,HEX),grantDigest:text(v.grantDigest,HEX),peRevision:int(v.peRevision,1)};
 must(!consent.excludedProjects.includes(intent.projectId)&&(consent.version===1||consent.sessionTarget==='future'||consent.sessionTarget.includes(intent.allocationKey)),'AUTOSAVE_INTENT_EXCLUDED');return intent;
}
/** Cross-field rules: effects are monotonic; only `saved` claims a verified version. */
export function parseBuildSaveAttempt(value:unknown):BuildSaveAttempt{
 const v=closed(value,['version','id','authorization','candidateDigest','claimedAt','finishedAt','phase','effects','savedVersion','reason','detail']);
 must(v.version===1&&PHASES.includes(v.phase as BuildSavePhase)&&(v.effects==='none'||v.effects==='possible'),'AUTOSAVE_ATTEMPT_FORM');
 let authorization:BuildSaveAttempt['authorization']=null;
 if(v.authorization!==null){const a=closed(v.authorization,['kind','consentId','consentDigest','peRevision','authorizedAt']);must(a.kind==='managed-standing-consent','AUTOSAVE_AUTHORIZATION');
  authorization={kind:'managed-standing-consent',consentId:text(a.consentId,/^asc_[a-f0-9-]{36}$/),consentDigest:text(a.consentDigest,HEX),peRevision:int(a.peRevision,1),authorizedAt:int(a.authorizedAt,1)};}
 let savedVersion:BuildSaveAttempt['savedVersion']=null;
 if(v.savedVersion!==null){const s=closed(v.savedVersion,['commit','parent','tree']);savedVersion={commit:text(s.commit,COMMIT),parent:text(s.parent,COMMIT),tree:text(s.tree,COMMIT)};}
 must(v.reason===null||REASONS.includes(v.reason as BuildSaveReason),'AUTOSAVE_REASON');
 must(v.detail===null||typeof v.detail==='string'&&v.detail.length<=AUTO_SAVE_LIMITS.detailChars&&!v.detail.includes('\0'),'AUTOSAVE_DETAIL');
 const attempt:BuildSaveAttempt={version:1,id:text(v.id,/^asa_[a-f0-9-]{36}$/),authorization,candidateDigest:v.candidateDigest===null?null:text(v.candidateDigest,HEX),
  claimedAt:int(v.claimedAt,1),finishedAt:v.finishedAt===null?null:int(v.finishedAt,1),phase:v.phase as BuildSavePhase,effects:v.effects as 'none'|'possible',savedVersion,reason:v.reason as BuildSaveReason|null,detail:v.detail as string|null};
 const active=['claimed','applying','versioning'].includes(attempt.phase);
 must(active?attempt.finishedAt===null:attempt.finishedAt!==null&&attempt.finishedAt>=attempt.claimedAt,'AUTOSAVE_FINISH');
 must(attempt.phase==='saved'?attempt.savedVersion!==null&&attempt.reason===null&&attempt.effects==='possible':attempt.savedVersion===null,'AUTOSAVE_SAVED');
 must(attempt.phase!=='refused'||attempt.effects==='none'&&attempt.reason!==null,'AUTOSAVE_REFUSED');
 must(!['applying','versioning','unknown'].includes(attempt.phase)||attempt.effects==='possible','AUTOSAVE_EFFECTS');
 must(attempt.phase==='refused'||attempt.authorization!==null&&attempt.candidateDigest!==null,'AUTOSAVE_AUTHORIZATION');
 must(!['failed','unknown'].includes(attempt.phase)||attempt.reason!==null,'AUTOSAVE_REASON');
 must(new TextEncoder().encode(JSON.stringify(attempt)).length<=AUTO_SAVE_LIMITS.attemptBytes,'AUTOSAVE_ATTEMPT_BYTES');
 return attempt;
}
/** Derived presentation only (never stored, never authority). */
export type BuildSaveView={authorization:'standing-consent';state:'not-attempted'|'saving'|'saved'|'refused'|'failed'|'unknown';reason:BuildSaveReason|null;detail:string|null};
export function buildSaveView(intent:BuildSaveIntent|null|undefined,attempt:BuildSaveAttempt|null|undefined):BuildSaveView|undefined{
 if(!intent)return undefined;
 if(!attempt)return {authorization:'standing-consent',state:'not-attempted',reason:null,detail:null};
 const state=attempt.phase==='saved'?'saved':attempt.phase==='refused'?'refused':attempt.phase==='failed'?'failed':attempt.phase==='unknown'?'unknown':'saving';
 return {authorization:'standing-consent',state,reason:attempt.reason,detail:attempt.detail};
}
export type SessionSaveSetting = {areaId:string;areaRevision:number;peRevision:number;name:string;enabled:boolean;canDisable:boolean};
export type SessionSaveCatalog = {name:string|null;defaultSetting:SessionSaveSetting|null;other:SessionSaveSetting[]};
