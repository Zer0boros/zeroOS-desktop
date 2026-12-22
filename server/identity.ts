import type { PortableCreation } from './portableCreation.js';
import {parseP3PhoneInvitationRequest,isP3PhoneInvitationMintRequest} from './p3PhoneInvitation.js';
import {sealP3Invitation} from './p3InvitationCrypto.js';
import {serializeP3InvitationContent} from '../shared/contracts/p3Invitation.js';
import type {P3PhoneInvitationRequest,P3PhoneInvitationMintRequest,P3PhoneInvitationResult} from '../shared/contracts/p3PhoneInvitation.js';
import {deviceService,devicePeer,deviceRawKey,deviceBytes,deviceLP,verifyDeviceBootstrap,deviceEnrollmentMessage,deviceLoginMessage,verifyDeviceSignature,sameDeviceBinding,deviceHash,type DeviceBootstrap,type DeviceService,type DeviceBinding,type DeviceKeyAuthority} from './deviceKeyCrypto.js';
import {isDeepStrictEqual} from 'node:util';
import {isPrivateServiceMode,parsePrivateConnection,fixedPrivateProfile,canonicalHttpsOrigin,LEGACY_PRIVATE_AUTHORITY,LEGACY_PRIVATE_ORIGIN,LEGACY_PRIVATE_RP,type PrivateAuthority,type PrivateConnectionProfile,type PrivateConnectionView} from '../shared/contracts/privateConnection.js';
import {observePrivateRoute,parsePrivateRouteStatus} from './privateRouteSelection.js';
const withoutAssociatedApps=(p:PrivateConnectionProfile):PrivateConnectionProfile=>{const {associatedApps:_omitted,...view}=p;return view;};
import {readFileSync,lstatSync,realpathSync} from 'node:fs';
import {readAssociationProposal} from './privateConnectionProposal.js';
import {MANAGEMENT_ACTIONS,MANAGEMENT_POLICY,SUPER_ACTIONS,FEATURE_KEYS,DEFAULT_FEATURES,isBaselineFeature,effectivePersonFeatures,PERSONAL_TOOLS,isPersonalTool,type PersonalTool,isFeatureKey,parsePersonFeatures,featureForPersonalRoute,normalizedInvitation,parseManagementMarker,type ManagementMarker,type PersonCapabilities,type ManagementContext,type ManagementAction,type FeatureKey,type PersonFeatures} from '../shared/contracts/personalManagement.js';
import {isRegisteredPrincipal,isPersonalPrincipal,isPartitionId,REGISTERED_LIMITS,type RegisteredPrincipal,type ContentPrincipal} from '../shared/contracts/registeredPrincipals.js';
import type {RequiredRootBinding} from './identitySelection.js';
import {PERSONAL_SESSION_POLICY} from '../shared/contracts/personalSession.js';
import {MAX_STORED_PASSKEYS,MAX_RETAINED_PASSKEYS,claimBound,invitationClaimMatches,isDeviceCredential,isPasskeyCredential,isDeviceInvitation,isMobileClaim,assertMobileEnvelopeOwner,retiredCredentialDigest,parseRemoteIdentity,perCredentialHandles,type RemoteIdentityStore,type DeviceCredential,type DeviceInvitation} from './identityRemoteStore.js';
import {parseMobileRequest,validateMobileEnrollmentIntent,mobileEnrollmentReadBack,mobileCompareCode,verifyMobileEnrollment,validateMobileApprovalIntent,mobileApprovalIntentHash,verifyMobileApproval,mobileRequestTimeValid} from './p3MobileProtocol.js';
import {mobileClaimFromIntent,mobileCredentialFromIntent,type MobileDeviceCredential} from './identityMobileRecords.js';
import type {MobileEnrollBegin,MobileEnrollmentIntent,MobileApprovalIntent,MobileApprovalData} from '../shared/contracts/p3Mobile.js';
import {parseMobileApprovals,mobileRequestHash,MobileManagementError,MOBILE_APPROVAL_RECORD_LIMITS,type MobileApprovalRecord} from './identityMobileApprovals.js';
import {parseMobileInvitations,mobileInvitationData,invitationActorKey,invitationTerminal,MOBILE_INVITATION_LIMITS,type MobileInvitationRecord,type InvitationActor} from './identityMobileInvitations.js';
import {parseDeviceKeyMints,deviceMintSettled,deviceMintTerminal,deviceMintReceipt,assertDeviceMintObligations,DEVICE_KEY_MINT_LIMITS,DEVICE_MINT_PRUNED_ISSUING_LINE,type DeviceKeyMintRecord} from './identityDeviceKeyMints.js';
import type {InvitationProvider,InvitationKeyResult,InvitationProviderBinding} from './p3InvitationProvider.js';
import {SELF_DELETE_LIMITS,SelfDeleteError,parseSelfDeleteReceipts,selfDeleteBody,selfDeleteNodeId,selfDeletePeerHash,selfDeleteProviderHash,selfDeleteStatusMessage,type SelfDeleteReceipt} from './personalSelfDeletion.js';
import {BAD_RESPONSE_LIMITS,BadResponseError,parsePromptFilters,parseBadResponses,type PromptFilterRecord,type BadResponseRecord} from './promptFilterFeedback.js';
import type {BadResponseInput,BadResponseReceipt,BadResponseView,PromptFilterView} from '../shared/contracts/promptFilterFeedback.js';
import type {SelfDeletePrepared,SelfDeleteStatus} from '../shared/contracts/personalSelfDeletion.js';
import {P3_MOBILE_CONTRACT,type MobileInviteData,type MobileInviteCreate,type MobileCapabilities} from '../shared/contracts/p3Mobile.js';
import {parseP3Json} from './p3HttpProtocol.js';
import {verifyPersonalRegistration,verifyPersonalAuthentication} from './webauthn.js';
import type {RegistrationResponseJSON,AuthenticationResponseJSON} from '@simplewebauthn/server';
import {effectDescriptor} from './nativeEffects.js';
import {DELETE_PENDING,DELETE_COMPLETE,AccountDeletionPending,isDeletedAccount,isRemovedAccount,INVITE_CANCELLED,assertDeletionObligations,deletionIntent,deletionFiles,eraseAccountFiles,inspectDeviceHistory,eraseDeviceHistory} from './accountDeletion.js';
import type {OrdinaryOperations} from './ordinaryOperations.js';
import {purgeSelection,purgeIntent,preparePurgePublication,replayPurgeMarker,purgeLine,purgePrecheck,PurgeFailure,PURGE_BACKOFF_MS,type PurgeLiveness,type PurgeSelection,type PurgeFailureReason} from './accountPurge.js';
import {appendDeletionAudit,deletionAuditRecord,type AuditCounts,type DeletionAuditRecord} from './deletionAudit.js';
// Identity owner, P1 Owner-only core. Single writer over one injected directory; no
// content, Permission Engine, Backup or native authority. Contract and limits:
// docs/architecture-gates/2026-10-19-identity-p1-owner-core.md.
//
// - The store is never created implicitly. Missing => uninitialized (unavailable);
//   unreadable/ambiguous => recovery required, never reset to empty.
// - Sessions are memory-only (W1). Only token hashes are kept; tokens are issued by an
//   in-process call that P2 pairing / P4 passkeys will own. There is no HTTP issuance.
// - R4: an open auth-run generation is recorded durably before any session is admitted;
//   only a full close records it clean. An open generation at startup holds every
//   Personal account with "affected accounts unknown" until a local Admin review.
// - R3: lifecycle and hold are separate; a hold release never changes lifecycle.
// - C4 (P1): (Owner ruling 16) the Mac admin is the only Owner-template account; there is no second one.
import { createHash, randomBytes, randomUUID, randomInt } from 'node:crypto';
import {parseConsequentialEffect,consequenceBytes,type ConsequentialEffect,type EffectPermit} from '../shared/contracts/nativeConfirmation.js';
import { browserPublicKey, parseBrowserProof, validBrowserProof } from './identityBrowserProof.js';
import { IDENTITY_PROOF_WINDOW_MS, type BrowserRequest } from '../shared/contracts/identityProof.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as storeIO from './lifecycleStoreIO.js';
import {assertIdentityFormatSupported,selectIdentityWriteVersion,IdentityFormatNewer,IDENTITY_FORMAT_VERSION,IDENTITY_FORMAT_NEWER,type IdentitySchemaVersion} from './identityFormat.js';
import {PROXY_MISSING} from './clientSource.js';
import {assertInviteCapacity} from './openInvites.js';
import {enrolledAuthority,enrollmentEvidence,parseEnrolledAuthority,sameEnrolled,type EnrolledAuthority} from './enrolledAuthority.js';
import { IDENTITY_UNAVAILABLE, type IdentityContextView } from '../shared/contracts/identity.js';

export const IDENTITY_STORE_FILE = 'store.json';
const SCHEMA_VERSION = 2;
const STUDIO_ID = 'studio';
const STORE_KIND = 'zeroos-identity';
const ACTIVITY_LIMIT = 200;
const ENDED_SESSION_LIMIT = 20;

/** 205 S8-c: before a minted key exists the request is the mint shape (no authKey/keyUntil); content is sealed only from the full shape. */
type CapturedPhoneInvitation=Readonly<{request:P3PhoneInvitationRequest|P3PhoneInvitationMintRequest;storeId:string;epoch:number;generation:number;custody:NonNullable<ReturnType<typeof import('./p3Custody.js').readP3Custody>>}>;
export type Lifecycle = 'pending-confirmation' | 'active' | 'blocked' | 'rejected' | 'retired';
export type Hold = { kind: 'restore' | 'recovery'; reason: string; since: string };
export type OwnerAccount = {
  id: typeof STUDIO_ID; template: 'Mac admin'; displayName: string;
  lifecycle: Lifecycle; reason: string | null; hold: Hold | null; revision: number;
};
export type RegisteredAccount = Omit<OwnerAccount,'id'|'template'> & {id:RegisteredPrincipal;template:'User';partitionId:string;remote:RemoteIdentityStore};
export type IdentityAccount=OwnerAccount|RegisteredAccount;
import {PERSONAL_STORAGE_DEFAULT_MB,isPersonalStorageLimitMb,personalStorageLimitBytes,type PersonalStorageLimitMb} from '../shared/contracts/personalStorage.js';

export type Principal = 'local-admin' | ContentPrincipal;
export type ActivityKind =
  | 'store-initialized' | 'auth-run-opened' | 'signed-out' | 'signed-out-everywhere' | 'session-revoked' | 'pairing-cleared'
  | 'account-provisioned' | 'recovery-hold-applied' | 'restore-hold-applied' | 'hold-released' | 'remote-access-changed' | 'remote-sign-in-refused'
  | 'prompt-filter-changed' | 'super-granted' | 'super-revoked' | 'power-granted' | 'power-revoked' | 'feature-changed' | 'invite-granted' | 'invite-revoked';
/** RB3 L3: per-person roles, stored beside (not inside) the account rows because the Python layout reader exact-checks rows.
 *  An entry exists only when it differs from the default (User, no power, Chat+Projects); `roles` is omitted when empty. */
export type PersonRoles={id:RegisteredPrincipal;super:boolean;superChangedAt:string|null;canPower:boolean;features:PersonFeatures;revision:number;
  /** Owner ruling 6 (rb3-r4): per-person "Can invite", Mac admin only, valid only while the person is an active Super.
   *  Stored only when true; an absent field (every older record) reads as false, no migration. */
  canInvite?:true;
  /** An explicit grant in the versioned private-tools profile. Older true switches do not expose content. */
  reviewedTools?:PersonalTool[];
  storageLimitMb?:PersonalStorageLimitMb};
export type ActivityRecord = { id: string; at: string; actor: Principal | 'system'; kind: ActivityKind; target: string; result: 'confirmed' | 'failed' | 'unknown' | 'refused' };
export type AuthRun = { generation: number; state: 'open' | 'clean'; openedAt: string | null; closedAt: string | null };
type RememberedHostBinding =
  | { ceiling: 'admin'; keyDigest: string }
  | { ceiling: 'content'; keyDigest: string; sessionId: string };
const REMEMBERED_HOST_LIMIT = 4;
const SESSION_ID = /^s_[A-Za-z0-9_-]{12}$/;
export type IdentityStore = {
  schemaVersion: IdentitySchemaVersion; personalStorageVersion?:1; management?:ManagementMarker; roles?:PersonRoles[]; enrolledAuthority?: EnrolledAuthority; remote?: RemoteIdentityStore; kind: typeof STORE_KIND; storeId: string; epoch: number; revision: number;
  selfDeletions?:SelfDeleteReceipt[];
  promptFilters?:PromptFilterRecord[];
  badResponses?:BadResponseRecord[];
  accounts: IdentityAccount[]; authRun: AuthRun; mobileApprovals?:MobileApprovalRecord[]; mobileInvitations?:MobileInvitationRecord[];
  /** 205 S8-c: Add iPhone mint receipts (schemaVersion 11, registered stores only). */
  deviceKeyMints?:DeviceKeyMintRecord[];
  /** Durable R4 evidence: an auth run was found open. Targets are unknown by construction. */
  recovery: { reason: string; since: string; previousGeneration: number } | null;
  activity: ActivityRecord[];
  rememberedHost?: RememberedHostBinding[];
};

type SelfDeletePreparation = {
  account: RegisteredPrincipal;
  context: ReturnType<IdentityRuntime['selfDeleteActor']>['context'];
  reply: SelfDeletePrepared;
  acceptedBefore: number;
  deadline: number;
  committing: boolean;
};
type DeletionPermit = {
  check(): RegisteredAccount;
  commit(): void;
  record?(current:IdentityStore,next:IdentityStore,row:RegisteredAccount):void;
  finishingTicket?: IdentityTicket;
};

export type IdentityIO = {
  read(directory: string): Promise<string | null>;
  /** Connection08: `expected` is the exact store bytes this writer last read or wrote (null: must be absent). A durable
   * implementation refuses when the file differs. If provided, beforeRename must run after the final CAS and before
   * the target can change. A refusal there means the target was left unchanged. */
  write(directory: string, bytes: string, expected?: string | null, beforeRename?: () => void): Promise<void>;
};
/** Reuses the qualified no-symlink read and temp+fsync+rename+dir-fsync write. */
export const durableIdentityIO: IdentityIO = {
  read: (directory) => storeIO.read(directory, IDENTITY_STORE_FILE),
  write: (directory, bytes, expected, beforeRename) => storeIO.durableWriteChecked(directory, IDENTITY_STORE_FILE, bytes, expected, undefined, undefined, beforeRename),
};

const LIFECYCLES: readonly Lifecycle[] = ['pending-confirmation', 'active', 'blocked', 'rejected', 'retired'];
const ACTIVITY_KINDS: readonly ActivityKind[] = ['account-provisioned', 'store-initialized', 'auth-run-opened', 'signed-out', 'signed-out-everywhere', 'session-revoked', 'pairing-cleared', 'recovery-hold-applied', 'restore-hold-applied', 'hold-released','remote-access-changed','remote-sign-in-refused','super-granted','super-revoked','power-granted','power-revoked','feature-changed','invite-granted','invite-revoked','prompt-filter-changed'];

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}
const isText = (value: unknown, max = 400): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isTime = (value: unknown) => isText(value, 40) && !Number.isNaN(Date.parse(value as string));

function parseRememberedHost(value: unknown): RememberedHostBinding[] {
  if (!Array.isArray(value) || value.length > 2 * REMEMBERED_HOST_LIMIT) throw Error('remembered host size');
  const keys = new Set<string>();
  const sessions = new Set<string>();
  let admins = 0;
  let content = 0;
  return value.map((row: unknown) => {
    const ceiling = (row as {ceiling?:unknown} | null)?.ceiling;
    if ((ceiling !== 'admin' && ceiling !== 'content') ||
      !exactKeys(row, ceiling === 'admin' ? ['ceiling', 'keyDigest'] : ['ceiling', 'keyDigest', 'sessionId']) ||
      typeof row.keyDigest !== 'string' || !/^[a-f0-9]{64}$/.test(row.keyDigest)) throw Error('remembered host binding');
    const key = `${ceiling}:${row.keyDigest}`;
    if (keys.has(key)) throw Error('duplicate remembered key');
    keys.add(key);
    if (ceiling === 'admin') {
      if (++admins > REMEMBERED_HOST_LIMIT) throw Error('remembered Admin capacity');
      return { ceiling, keyDigest: row.keyDigest };
    }
    if (++content > REMEMBERED_HOST_LIMIT || typeof row.sessionId !== 'string' ||
      !SESSION_ID.test(row.sessionId) || sessions.has(row.sessionId)) throw Error('remembered content binding');
    sessions.add(row.sessionId);
    return { ceiling, keyDigest: row.keyDigest, sessionId: row.sessionId };
  });
}

function parseHold(value: unknown): Hold | null {
  if (value === null) return null;
  if (!exactKeys(value, ['kind', 'reason', 'since']) || (value.kind !== 'restore' && value.kind !== 'recovery') || !isText(value.reason) || !isTime(value.since)) throw new Error('hold');
  return { kind: value.kind, reason: value.reason, since: value.since as string };
}

/** RB3 L3 closed roles parser: present only when non-empty; every entry names an existing ordinary account once.
 *  canPower needs Super and an active, unblocked person (X review r2 L-3: no transition leaves a person non-active once
 *  active, and set-power refuses anyone not active). A hold is not refused here: restore and recovery hold every account
 *  at once and must keep the store readable; a held person's power is off in effect (authorizePower, personContext). */
function parseRoles(value:unknown,accounts:IdentityAccount[],storageVersion:boolean):PersonRoles[]{
  if(!Array.isArray(value)||value.length<1||value.length>accounts.length)throw Error('roles');
  const seen=new Set<string>();
  return value.map((item:unknown)=>{
    // rb3-r4: canInvite is optional (absent = false) and, when present, exactly true and held like canPower (Super, active, unblocked).
    if(!item||typeof item!=='object')throw Error('role');
    const withInvite=Object.hasOwn(item,'canInvite'),withTools=Object.hasOwn(item,'reviewedTools'),withStorage=Object.hasOwn(item,'storageLimitMb');
    if(!exactKeys(item,['id','super','superChangedAt','canPower','features','revision',...(withInvite?['canInvite']:[]),...(withTools?['reviewedTools']:[]),...(withStorage?['storageLimitMb']:[])]))throw Error('role');
    if(withStorage&&(!storageVersion||!isPersonalStorageLimitMb(item.storageLimitMb)))throw Error('role-storage');
    const reviewed=item.reviewedTools;
    if(withTools&&(!Array.isArray(reviewed)||!reviewed.length||reviewed.length>PERSONAL_TOOLS.length||!reviewed.every(isPersonalTool)||new Set(reviewed).size!==reviewed.length))throw Error('role');
    if(withInvite&&(item.canInvite!==true||!item.super||(accounts.find(a=>a.id===item.id) as RegisteredAccount|undefined)?.remote?.blocked===true||accounts.find(a=>a.id===item.id)?.lifecycle!=='active'))throw Error('role');
    if(!isRegisteredPrincipal(item.id)||seen.has(item.id)||!accounts.some(a=>a.id===item.id)
      ||typeof item.super!=='boolean'||!(item.superChangedAt===null||isTime(item.superChangedAt))||typeof item.canPower!=='boolean'||item.canPower&&!item.super||item.canPower&&(accounts.find(a=>a.id===item.id) as RegisteredAccount).remote?.blocked===true||item.canPower&&accounts.find(a=>a.id===item.id)!.lifecycle!=='active'||!isCount(item.revision)||item.revision<1)throw Error('role');
    const features=parsePersonFeatures(item.features);if(!features)throw Error('role-features');seen.add(item.id);
    return {id:item.id,super:item.super,superChangedAt:item.superChangedAt as string|null,canPower:item.canPower,features,revision:item.revision,...(withInvite?{canInvite:true as const}:{}),...(withTools?{reviewedTools:[...(reviewed as PersonalTool[])]}:{}),...(withStorage?{storageLimitMb:item.storageLimitMb as PersonalStorageLimitMb}:{})};
  });
}
const PERSONAL_TOOLS_MODE = 'personal-granted-tools-v1' as const;
// Connect may offer the full profile only before the first person joins.
// Keep the conservative profile for existing accounts and interrupted older setups.
function phoneSetupProfiles(storeId:string,accounts:IdentityStore['accounts']):PrivateConnectionProfile[]{
  const limited=fixedPrivateProfile(storeId);
  if(accounts.some(a=>isRegisteredPrincipal(a.id)))return [limited];
  return [{...limited,serviceMode:PERSONAL_TOOLS_MODE},limited];
}
function phoneSetupNotice(profile:PrivateConnectionProfile){
  return profile.serviceMode===PERSONAL_TOOLS_MODE
    ? ' Active users get their own Library and Memory. Imagine is allowed by default and needs an image model. Manage individual access in Users & Access.'
    : ' Personal tools stay off. Library and Imagine will be unavailable until you enable Personal tools in Network.';
}
const defaultRoles=(id:RegisteredPrincipal):PersonRoles=>({id,super:false,superChangedAt:null,canPower:false,features:{...DEFAULT_FEATURES},reviewedTools:['imagine'],revision:0});
export function personRoles(store:IdentityStore|null|undefined,id:string):PersonRoles|null{
  if(!store||!isRegisteredPrincipal(id)||!store.accounts.some(a=>a.id===id))return null;
  const found=store.roles?.find(r=>r.id===id);return found?structuredClone(found):defaultRoles(id);
}
// Effective operations returned to clients. A stored switch alone is insufficient.
function availablePersonalFeatures(roles:PersonRoles,standing:boolean,authority:PrivateAuthority):PersonFeatures{
  const available:PersonFeatures={chat:standing,projects:standing,library:false,memory:false,imagine:false,biovault:false};
  if(standing&&authority.personalTools){available.library=true;available.memory=true;}
  if(standing&&authority.personalTools)for(const tool of roles.reviewedTools??[])if(!isBaselineFeature(tool))available[tool]=roles.features[tool];
  return available;
}
/** Writes one entry back. X review r2 L-1: once written (revision >= 1) an entry is kept even when it is the default
 *  again, so `revision` is monotonic and a view taken at 0 (or any earlier value) never matches again (no ABA). The
 *  section stays bounded by the accounts (the parser allows at most one entry per account). Only a never-written default
 *  (revision 0) is not stored, so untouched people still write no roles section. */
function storeRoles(next:IdentityStore,entry:PersonRoles){
  if(entry.canInvite!==true)delete entry.canInvite;
  const rest=(next.roles??[]).filter(r=>r.id!==entry.id),isDefault=!entry.super&&!entry.canPower&&entry.canInvite!==true&&entry.superChangedAt===null&&FEATURE_KEYS.every(k=>entry.features[k]===DEFAULT_FEATURES[k]);
  const all=isDefault&&entry.revision<1?rest:[...rest,entry];if(all.length)next.roles=all;else delete next.roles;
}
/** Closed parser: any unknown, missing or ill-typed field makes the store unreadable. */
export function parseIdentityStore(text: string): IdentityStore {
  if(Buffer.byteLength(text)>REGISTERED_LIMITS.identityBytes)throw Error('Identity encoded budget exceeded.');
  const value = JSON.parse(text) as unknown;
  // Connection08: a version above this reader is refused first, with a distinct machine reason (never opened as empty).
  assertIdentityFormatSupported(value);
  const observedVersion=(value as {schemaVersion?:unknown})?.schemaVersion;
  // Build 205 format admits deviceKeyMints on registered stores and remembered host bindings.
  const verifiedKeys=observedVersion===13;
  const firstInvitationVersion=observedVersion===12||verifiedKeys;
  const mintVersion=observedVersion===11||firstInvitationVersion;
  const policyVersion=observedVersion===10||mintVersion;
  const selfDeleteVersion=observedVersion===9||policyVersion;
  const quotaVersion=observedVersion===8||selfDeleteVersion;
  const mobileVersion=observedVersion===7||quotaVersion;
  const formatVersion=observedVersion===5||observedVersion===6||mobileVersion;
  // At the format version "registered" is a shape (management present), as it already is for every other reader decision.
  const registeredVersion=(value as {schemaVersion?:unknown})?.schemaVersion===4||formatVersion&&value!==null&&typeof value==='object'&&Object.hasOwn(value,'management');
  // v10 can be written by the local Owner's prompt setting without enabling a remote lane.
  // Registered shape and every historical remote version still require the remote marker.
  const remoteVersion=observedVersion===3||observedVersion===4||
    (policyVersion?registeredVersion||Object.hasOwn(value as object,'remote'):formatVersion);
  // Without a registered person the receipt parser admits only a host actor and no target.
  const permitsInvitationReceipt = registeredVersion && mobileVersion || firstInvitationVersion && remoteVersion;
  if (!exactKeys(value, ['schemaVersion', 'kind', 'storeId', 'epoch', 'revision', 'accounts', 'authRun', 'recovery', 'activity',...(remoteVersion?['remote']:[]),...(registeredVersion?['management']:[]),...(remoteVersion&&Object.hasOwn(value as object,'enrolledAuthority')?['enrolledAuthority']:[]),...(registeredVersion&&Object.hasOwn(value as object,'roles')?['roles']:[]),...(registeredVersion&&quotaVersion&&Object.hasOwn(value as object,'personalStorageVersion')?['personalStorageVersion']:[]),...(policyVersion&&Object.hasOwn(value as object,'promptFilters')?['promptFilters']:[]),...(registeredVersion&&policyVersion&&Object.hasOwn(value as object,'badResponses')?['badResponses']:[]),...(registeredVersion&&selfDeleteVersion&&Object.hasOwn(value as object,'selfDeletions')?['selfDeletions']:[]),...(registeredVersion&&mobileVersion&&Object.hasOwn(value as object,'mobileApprovals')?['mobileApprovals']:[]),...(permitsInvitationReceipt&&Object.hasOwn(value as object,'mobileInvitations')?['mobileInvitations']:[]),...(registeredVersion&&mintVersion&&Object.hasOwn(value as object,'deviceKeyMints')?['deviceKeyMints']:[]),...(mintVersion&&Object.hasOwn(value as object,'rememberedHost')?['rememberedHost']:[])])) throw new Error('store');
  if ((!remoteVersion && !policyVersion && value.schemaVersion !== SCHEMA_VERSION) || value.kind !== STORE_KIND || !isText(value.storeId, 80) || !isCount(value.epoch) || !isCount(value.revision)) throw new Error('header');
  const accounts = value.accounts;
  // Ruling 16/19: a store has only the Mac admin plus registered people; there is no data migration.
  if (!Array.isArray(accounts) || (registeredVersion?accounts.length<1||accounts.length>REGISTERED_LIMITS.accounts:accounts.length!==1)) throw new Error('accounts');
  if(registeredVersion)parseManagementMarker(value.management);
  const seenAccounts=new Set<string>(),seenPartitions=new Set<string>();
  const parsed = accounts.map((account: unknown, index): IdentityAccount => {
    const ordinary=registeredVersion&&index>=1;
    if (!exactKeys(account, ['id', 'template', 'displayName', 'lifecycle', 'reason', 'hold', 'revision',...(ordinary?['partitionId','remote']:[])])
      || (ordinary?!isRegisteredPrincipal(account.id)||account.template!=='User':account.id !== STUDIO_ID||account.template!=='Mac admin') || !isText(account.displayName,80)
      || !LIFECYCLES.includes(account.lifecycle as Lifecycle) || !(account.reason === null || isText(account.reason)) || !isCount(account.revision)) throw new Error('account');
    if(seenAccounts.has(account.id as string))throw Error('duplicate account');seenAccounts.add(account.id as string);
    if (index === 0 && account.lifecycle !== 'active') throw new Error('studio-lifecycle');
    if (!ordinary&&(account.lifecycle === 'rejected' || account.lifecycle === 'retired')) throw new Error('owner-terminal');
    const base={id:account.id,template:account.template,displayName:account.displayName,lifecycle:account.lifecycle,reason:account.reason,hold:parseHold(account.hold),revision:account.revision};
    if(ordinary){if(!isPartitionId(account.partitionId)||seenPartitions.has(account.partitionId))throw Error('duplicate or invalid account partition');seenPartitions.add(account.partitionId);return {...base,partitionId:account.partitionId,remote:parseRemoteIdentity(account.remote)} as RegisteredAccount;}
    return base as OwnerAccount;
  });
  const remote=remoteVersion?parseRemoteIdentity(value.remote):undefined;
  for(const account of parsed)if('remote' in account){
    if(account.remote.version===5&&!mobileVersion||account.remote.version===4&&observedVersion!==6&&!mobileVersion)throw new Error('remote-format-version');
    assertMobileEnvelopeOwner(account.remote,value.storeId as string,account.id);
  }
  // Ruling 16: the top-level envelope is only the store's remote-enabled marker; it holds nothing.
  if(remote&&(remote.version>=3||remote.credentials.length||remote.invitations.length))throw new Error('remote');
  if(registeredVersion){const handles=new Set<string>(),credentials=new Set<string>(),envelopes=[remote!,...parsed.filter(a=>a.template==='User').map(a=>(a as RegisteredAccount).remote)];for(const envelope of envelopes){if(handles.has(envelope.userHandle))throw Error('duplicate account user handle');handles.add(envelope.userHandle);for(const c of envelope.credentials){if(credentials.has(c.id))throw Error('duplicate account credential');credentials.add(c.id);}}
    // PC7(a): every per-credential handle is globally unique and never another envelope's legacy handle.
    for(const envelope of envelopes)for(const h of perCredentialHandles(envelope)){if(handles.has(h))throw Error('duplicate credential user handle');handles.add(h);}}
  if(Object.hasOwn(value,'personalStorageVersion')&&value.personalStorageVersion!==1)throw Error('personal-storage-version');
  const roles=registeredVersion&&Object.hasOwn(value,'roles')?parseRoles(value.roles,parsed,quotaVersion):undefined;
  const run = value.authRun;
  if (!exactKeys(run, ['generation', 'state', 'openedAt', 'closedAt']) || !isCount(run.generation) || (run.state !== 'open' && run.state !== 'clean')
    || !(run.openedAt === null || isTime(run.openedAt)) || !(run.closedAt === null || isTime(run.closedAt))) throw new Error('auth-run');
  const recovery = value.recovery;
  if (recovery !== null && (!exactKeys(recovery, ['reason', 'since', 'previousGeneration']) || !isText(recovery.reason) || !isTime(recovery.since) || !isCount(recovery.previousGeneration))) throw new Error('recovery');
  if (!Array.isArray(value.activity) || value.activity.length > ACTIVITY_LIMIT) throw new Error('activity');
  const activity = value.activity.map((item: unknown) => {
    if (!exactKeys(item, ['id', 'at', 'actor', 'kind', 'target', 'result']) || !isText(item.id, 80) || !isTime(item.at)
      || !(['local-admin', 'studio', 'system'].includes(item.actor as string)||registeredVersion&&seenAccounts.has(item.actor as string)) || !ACTIVITY_KINDS.includes(item.kind as ActivityKind)||!policyVersion&&item.kind==='prompt-filter-changed'
      || item.kind==='account-provisioned'&&!registeredVersion || !isText(item.target, 80) || !['confirmed', 'failed', 'unknown', 'refused'].includes(item.result as string)) throw new Error('activity-item');
    return item as ActivityRecord;
  });
  const selfDeletions=Object.hasOwn(value,'selfDeletions')?parseSelfDeleteReceipts(value.selfDeletions,value.epoch as number,
    new Set(parsed.filter(isDeletedAccount).map(a=>a.id))):undefined;
  const currentAccounts=new Set(parsed.filter(a=>a.lifecycle!=='retired').map(a=>a.id));
  const promptFilters=Object.hasOwn(value,'promptFilters')?parsePromptFilters(value.promptFilters,currentAccounts):undefined;
  const badResponses=Object.hasOwn(value,'badResponses')?parseBadResponses(value.badResponses,currentAccounts):undefined;
  return {
    ...(promptFilters?{promptFilters}:{}),...(badResponses?{badResponses}:{}),
    ...(selfDeletions?{selfDeletions}:{}),
    schemaVersion: formatVersion?observedVersion as IdentitySchemaVersion:registeredVersion?4:remoteVersion?3:2,...(value.personalStorageVersion===1?{personalStorageVersion:1 as const}:{}),...(remote?{remote}:{}),...(Object.hasOwn(value,'enrolledAuthority')?{enrolledAuthority:parseEnrolledAuthority(value.enrolledAuthority)}:{}),...(registeredVersion?{management:parseManagementMarker(value.management)}:{}),...(roles?{roles}:{}), kind: STORE_KIND, storeId: value.storeId as string, epoch: value.epoch as number, revision: value.revision as number,
    accounts: parsed,...(Object.hasOwn(value,'mobileApprovals')?{mobileApprovals:parseMobileApprovals(value.mobileApprovals,value.storeId as string,parsed.map(a=>a.id))}:{}),...(Object.hasOwn(value,'mobileInvitations')?{mobileInvitations:parseMobileInvitations(value.mobileInvitations,value.storeId as string,parsed.map(a=>a.id),verifiedKeys)}:{}),
    ...(Object.hasOwn(value,'deviceKeyMints')?{deviceKeyMints:parseDeviceKeyMints(value.deviceKeyMints,value.storeId as string,parsed.map(a=>a.id),new Set(Array.isArray(value.mobileInvitations)?(value.mobileInvitations as {operationId?:unknown}[]).map(r=>String(r?.operationId)):[]),verifiedKeys)}:{}),
    authRun: run as AuthRun,
    recovery: recovery as IdentityStore['recovery'],
    activity,
    ...(Object.hasOwn(value,'rememberedHost')?{rememberedHost:parseRememberedHost(value.rememberedHost)}:{}),
  };
}

export const IDENTITY_RESTORE_FILE = 'restore-promotion.json';
export type RestoreEvidence = { schemaVersion: 1; kind: 'zeroos-identity-restore'; storeId: string; epoch: number; operationId: string | null };
export function parseRestoreEvidence(text: string, store: Pick<IdentityStore, 'storeId' | 'epoch'>): RestoreEvidence {
  const value: unknown = JSON.parse(text);
  if (!isText(store.storeId, 80) || !Number.isSafeInteger(store.epoch) || store.epoch < 1 || store.epoch >= Number.MAX_SAFE_INTEGER
    || !exactKeys(value, ['schemaVersion', 'kind', 'storeId', 'epoch', 'operationId'])
    || value.schemaVersion !== 1 || value.kind !== 'zeroos-identity-restore' || value.storeId !== store.storeId
    || !isCount(value.epoch) || (value.epoch as number) > store.epoch
    || (value.operationId === null ? value.epoch !== 0 : typeof value.operationId !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.operationId)
      || value.epoch === 0)) throw new Error('Restore evidence is missing, invalid or mismatched.');
  return value as RestoreEvidence;
}

/** Backup owns both the quiescent source selection and its unpublished copy.
 * Identity prepares only the copy's existing restore evidence. Canonical store
 * bytes and the live evidence stay untouched; open() remains the sole consumer. */
export async function protectIdentityBackupCapture(sourceRoot: string, capturedRoot: string, portableCreation?: PortableCreation): Promise<void> {
  const source = path.join(sourceRoot, 'identity'), captured = path.join(capturedRoot, 'identity');
  const inspect = async (directory: string) => {
    try { return await storeIO.rootIdentity(directory); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  };
  const before = await inspect(source), copy = await inspect(captured);
  if (!before && !copy) return; // Legacy absence never initializes Identity.
  if (!before || !copy || before.path === copy.path || (before.dev === copy.dev && before.ino === copy.ino)
    || before.path.startsWith(copy.path + path.sep) || copy.path.startsWith(before.path + path.sep)) throw new Error('Identity capture requires separate real directories.');
  const storeBytes = await storeIO.read(source, 'store.json');
  const prior = await storeIO.read(source, IDENTITY_RESTORE_FILE);
  if (storeBytes === null || prior === null) throw new Error('Identity capture metadata is incomplete.');
  const store = parseIdentityStore(storeBytes);
  parseRestoreEvidence(prior, store);
  if (await storeIO.read(captured, 'store.json') !== storeBytes || await storeIO.read(captured, IDENTITY_RESTORE_FILE) !== prior) throw new Error('Identity changed during capture.');
  const pending: RestoreEvidence = { schemaVersion: 1, kind: 'zeroos-identity-restore', storeId: store.storeId, epoch: store.epoch, operationId: randomUUID() };
  const bytes = `${JSON.stringify(pending)}\n`;
  parseRestoreEvidence(bytes, store);
  await storeIO.durableWriteChecked(captured, IDENTITY_RESTORE_FILE, bytes, undefined, undefined, portableCreation);
  const sameDirectory = (a: typeof before, b: typeof before | null) => !!a && !!b && a.path === b.path && a.dev === b.dev && a.ino === b.ino;
  if (!sameDirectory(before, await inspect(source)) || !sameDirectory(copy, await inspect(captured))
    || await storeIO.read(source, 'store.json') !== storeBytes || await storeIO.read(source, IDENTITY_RESTORE_FILE) !== prior
    || await storeIO.read(captured, 'store.json') !== storeBytes || await storeIO.read(captured, IDENTITY_RESTORE_FILE) !== bytes) throw new Error('Identity capture changed before publication.');
}

/** Read-only qualification shared with capture. Absence is legacy, never initialization. */
export async function readIdentityCheckpoint(root: string): Promise<{ store: IdentityStore; evidence: RestoreEvidence } | null> {
  const parent = await storeIO.rootIdentity(root);
  const directory = path.join(parent.path, 'identity');
  let before: Awaited<ReturnType<typeof storeIO.rootIdentity>>;
  try { before = await storeIO.rootIdentity(directory); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  for (const name of [IDENTITY_STORE_FILE, IDENTITY_RESTORE_FILE]) {
    const item = await fs.lstat(path.join(directory, name));
    if (!item.isFile() || item.isSymbolicLink() || item.nlink !== 1) throw new Error('Identity checkpoint requires unlinked regular files.');
  }
  const raw = await storeIO.read(directory, IDENTITY_STORE_FILE);
  const intent = await storeIO.read(directory, IDENTITY_RESTORE_FILE);
  if (raw === null || intent === null) throw new Error('Identity checkpoint is incomplete.');
  const store = parseIdentityStore(raw), evidence = parseRestoreEvidence(intent, store);
  const after = await storeIO.rootIdentity(directory), parentAfter = await storeIO.rootIdentity(root);
  if (before.dev !== after.dev || before.ino !== after.ino || parent.dev !== parentAfter.dev || parent.ino !== parentAfter.ino
    || raw !== await storeIO.read(directory, IDENTITY_STORE_FILE) || intent !== await storeIO.read(directory, IDENTITY_RESTORE_FILE)) {
    throw new Error('Identity checkpoint changed during validation.');
  }
  return { store, evidence };
}

export type IdentityCaptureFence = {
  signal: AbortSignal;
  assertCurrent(): void;
  wait<T>(work: Promise<T>): Promise<T>;
  release(): void;
};

const serialize = (store: IdentityStore) => `${JSON.stringify(store, null, 2)}\n`;
/** Canonical store encoding (Connection08 C08-Q18: test helpers write through the product writer and this encoding). */
export const serializeIdentityStore = serialize;

/**
 * Explicit, one-time creation of an Owner-only store. P1 has no production caller: tests
 * and the development preview use disposable directories; P2 activation will own the
 * real location together with Backup coverage. Refuses to overwrite anything.
 */
export async function initializeIdentityStore(directory: string, options: { now?: () => number; io?: IdentityIO; remotePreview?: boolean } = {}) {
  const io = options.io ?? durableIdentityIO;
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  if (await io.read(directory) !== null) throw new Error('An identity store already exists; it was not changed.');
  const at = new Date((options.now ?? Date.now)()).toISOString();
  const store: IdentityStore = {
    schemaVersion: options.remotePreview?3:SCHEMA_VERSION,...(options.remotePreview?{remote:{version:1 as const,revision:1,blocked:false,userHandle:randomBytes(32).toString('base64url'),credentials:[],invitations:[]}}:{}), kind: STORE_KIND, storeId: randomUUID(), epoch: 1, revision: 1,
    accounts: [
      { id: STUDIO_ID, template: 'Mac admin', displayName: 'Local Admin', lifecycle: 'active', reason: null, hold: null, revision: 1 },
    ],
    authRun: { generation: 0, state: 'clean', openedAt: null, closedAt: null },
    recovery: null,
    activity: [{ id: randomUUID(), at, actor: 'system', kind: 'store-initialized', target: STUDIO_ID, result: 'confirmed' }],
  };
  // Origin evidence is created before the store. A partial initialization is never
  // retried implicitly. Existing v2 without evidence requires separate qualification.
  if (await storeIO.read(directory, IDENTITY_RESTORE_FILE) !== null) throw new Error('Restore evidence already exists; nothing was overwritten.');
  await storeIO.durableWriteChecked(directory, IDENTITY_RESTORE_FILE, `${JSON.stringify({ schemaVersion: 1, kind: 'zeroos-identity-restore', storeId: store.storeId, epoch: 0, operationId: null })}\n`);
  // C08-Q7: a new store starts at the older version (2, or 3 with the remote envelope).
  await io.write(directory, serialize(store), null);
  return store;
}

// ---------------------------------------------------------------------------
// Runtime

export type ContextKind = 'admin' | 'personal';
export type Audience = 'host-local' | 'private-personal';
export type Lifetime = { idleMs: number; absoluteMs: number };
export type IdentityState = 'disabled' | 'uninitialized' | 'ready' | 'unreadable' | 'closed';

/** Native owners implement these in P2b. No production implementation or issuer exists. */
/** resume: remembered ZER0 re-entry. The frozen helper signs only zeroos-request-v1 for its bound
 * session, so possession is that request proof; body is the sha256 of the exact request bytes. */
export type HostEntryResume = { reauthorize?: true; sessionId: string; proof: string; request: BrowserRequest; body: string };
export type HostEntryInput = { description: string; entry?: string; browserKey?: string; signature?: string; resume?: HostEntryResume };
export type HostPairApproval = 'approve-fresh' | 'approve-known';
/** `replaces`: sha256 of the saved ZER0 key the Mac named in its "replace the oldest" approval (206 fix 6). */
export type HostPairReplacement = { beginPublication(): boolean; saved(): void };
export type HostEntryAuthority = { authorize(input: HostEntryInput): Promise<{
  admin: boolean; approval?: HostPairApproval; replaces?: string; replacement?: HostPairReplacement; beginAdminPublication?:()=>boolean; adminSaved?:()=>void; valid(): boolean;
} | null> };
export type ConfirmationBinding = { operationId: string; sessionId: string; operation: Operation; accountRevision: number; epoch: number };
export type EffectConfirmationBinding = {operationId:string;sessionId:string;actor:string;context:'admin';accountRevision:number;storeId:string;epoch:number;effect:Readonly<ConsequentialEffect>;sessionKey?:string};
export type NativeConfirmation = { confirmEffect?(binding:Readonly<EffectConfirmationBinding>,signal?:AbortSignal):Promise<{valid():boolean}|null>; confirm(binding: Readonly<ConfirmationBinding>, signal?: AbortSignal): Promise<{ valid(): boolean } | null> };

export type ManagementAuthorizer=(action:ManagementAction)=>Promise<{allowed:boolean;grantRevision:number;check():void}>;
/** RB3 L3 (X N-5): host-wide open-invite cap a Super's phone invite is checked against (same value as Helper2's OPEN_INVITE_LIMIT). */
const PERSON_INVITE_LIMIT = 32;
export type IdentityRuntimeOptions = {
  /** Disposable-test injection; production uses the existing ordinary admission owner. */
  ordinaryOperations?: OrdinaryOperations;
  /** Verified fixed-service composition; never supplied by a request. Missing custody remains unavailable. */
  invitationProvider?:()=>InvitationProvider|null;
  /** 69169 N2: only set when ZEROOS_P3_REMOVE_TAILNET_NODE=1. Called with a removed phone's stored stable ID after the
   *  local removal committed; it must not throw or block and has no say in the removal. Absent = unchanged behaviour. */
  removedPhoneNode?:(stableId:string)=>void;
  /** Existing node removal opt-in plus bound provider custody are required for self-deletion. */
  selfDeleteNodeRemoval?:boolean;
  /** 69169 purge: disposable-test fault injection inside the purge publication (and, for the audit log, right after a
   *  Delete user's audit append: 'delete-after-audit'). Never supplied by production. */
  purgeFault?:(point:string)=>void;
  /** 69169 purge: tests that characterize pre-purge stores set false. Production never sets it (default on). */
  hiddenAccountPurge?:boolean;
  /** 69169 deletion audit log (deletionAudit.ts): the bound configuration directory (`<workspace>/.zeroos`). Composition
   *  supplies it whenever Identity is enabled; null = required but unresolved, so every removal is refused
   *  (reason=audit-write). Absent = no audit log (disposable test seams that predate it). */
  deletionAuditDirectory?:string|null;
  /** M5: phone link READY (child frame only). Supplied by composition; absent = ungated (tests/legacy without a phone link). */
  phoneLinkReady?:()=>boolean;
  /** 69167 L1: observation-only phone-link status for capability reads; must never validate or retire the link. Falls back to phoneLinkReady. */
  phoneLinkStatus?:()=>boolean;
  /** Inactive P3 seam: trusted composition only. No production caller supplies it. */
  deviceKeyAuthority?: DeviceKeyAuthority;
  /** Synthetic seam for the fixed local Self-only observer; never request-supplied authority. */
  observePrivateRoute?: (signal?:AbortSignal)=>Promise<unknown>;
  /** 205 S8-b: synthetic seam for the fixed Tailscale HTTPS exchange of Connect / Start again. No production caller supplies it. */
  p3TailnetExchange?: import('./p3InvitationProvider.js').ProviderExchange;
  /** Enabled only by verified disposable preview composition; general production stays closed. */
  remotePreview?: boolean;
  /** Process-selected Personal origin/RP from the verified composition. Absent means the explicit legacy preview tuple. Never request-derived. */
  privateAuthority?: PrivateAuthority;
  /** Owner-approved disposable connection test only; supplied by verified composition. */
  previewSessionControls?: () => void;
  /** Verified package/root scope, rechecked inside the existing writer. */
  assertRemoteScope?: () => void;
  /** Verified production root during startup media settlement. */
  assertStartupMediaScope?: () => void;
  /** Same selected package/configuration custody during this owner's fenced account publication only. */
  assertRemotePublicationScope?: () => void;
  hostEntryAuthority?: HostEntryAuthority;
  nativeConfirmation?: NativeConfirmation;
  /** null disables Identity (P1 production composition). */
  directory: string | null;
  /** Server-selected audience of this listener; a session for another audience is refused. */
  listenerAudience: Audience;
  /** Policy values are injected by the caller; P1 defines no production defaults. */
  lifetimes?: Record<ContextKind, Lifetime>;
  reviewTtlMs?: number;
  now?: () => number;
  io?: IdentityIO;
  /** RB3 L3 (X N-2, Helper2 delta2): resolves a phone's opaque per-session device handle, already scoped to what the caller
   *  may act on and re-checked live (Helper2's `resolvePhoneDeviceHandle(runtime, ticket, handle)` in
   *  server/routes/helper2Rb3.ts). Absent means a phone revoke-device is always refused (nothing changed).
   *  Production: privateListener.ts createPrivateHandler calls `attachPhoneDevices({resolvePhoneDevice: resolvePhoneDeviceHandle, deviceRegistry})`;
   *  this option overrides it (tests only). identity.ts re-checks the result anyway (defence in depth). */
  resolvePhoneDevice?: PhoneDeviceResolver;
  /** RB3 L3 (22:06, X L-4): Helper2's last-seen registry (server/deviceDetails.ts `deviceRegistry`), told when a phone session ends. */
  deviceRegistry?: DeviceSignOutSink;
};
/** Structural seam for Helper2's `resolvePhoneDeviceHandle(runtime, ticket, handle)` (routes/helper2Rb3.ts; its 4th `deps` defaults; returns its DeviceRef or null). */
export type PhoneDeviceResolver = (runtime: IdentityRuntime, ticket: IdentityTicket, handle: unknown) => {account: string; credentialId: string} | null;
/** Structural seam for Helper2's `DeviceRegistry.signedOut({account, credentialId})` (sync now; a later Promise form is accepted and its rejection ignored). */
export type DeviceSignOutSink = {signedOut(i: {account: string; credentialId: string}): void | Promise<void>; drainForDeletion?():Promise<void>; purgeAccount?(account:string):Promise<void>};

type Session = {
  deviceKeyBinding?: DeviceBinding;
  remoteCredential?: {id:string;revision:number;accountRevision:number};
  account: IdentityAccount['id']; hostCeiling?: 'admin'|'content'; admin?: Session; tokenHash: string; browserKey?: string;
  proofClock?: number; id: string; principal: Principal; context: ContextKind; audience: Audience; description: string;
  trustedLocalConfirmation: boolean; epoch: number; issuedAt: number; lastSeen: number; lifetime: Lifetime;
  state: 'active' | 'expired' | 'revoked'; endedAt: number | null; revokedByTicket: number | null;
};

export type IdentityTicket = {
  readonly id: number;
  readonly session: Readonly<Session>;
  /** Re-checked immediately before any identity data is delivered (late-delivery fence). */
  valid(): boolean;
  release(): void;
  /** better-chats-1: stop requiring this request's own connection (P3) to be open; session and link checks remain. */
  detachIngress?(): boolean;
};

/** Internal content provenance. Structural tickets and released requests cannot mint scopes. */
export type IdentityContentProof = Readonly<{
  principal:ContentPrincipal; partitionId?:string; audience:Audience; root:string; storeId:string;
  epoch:number; accountRevision:number; sessionId:string; check():void; promptFilterEnabled():boolean;
}>;
export type IdentityManagementProof=Readonly<{principal:RegisteredPrincipal;role:'super';storeId:string;epoch:number;accountRevision:number;sessionId:string;grantRevision:number;grants:readonly ManagementAction[];check():void}>;
const managementProofs=new WeakMap<IdentityTicket,IdentityManagementProof>();
export function identityManagementProof(ticket:IdentityTicket){const proof=managementProofs.get(ticket);if(!proof)throw new IdentityRefusal('Management unavailable.');proof.check();return proof;}
const contentProofs=new WeakMap<IdentityTicket,IdentityContentProof>();
/** RB3 L3: the one shared feature check. Keyed by store id so the host dispatcher (no runtime handle) and the
 *  private listener ask the same live Identity owner. No principal skips this check (RB3 r5 A1). */
const featureOwners=new Map<string,WeakRef<{personFeatureEnabled(principal:string,accountRevision:number,feature:FeatureKey):boolean}>>();
export function personalFeatureEnabled(scope:{principal:string;storeId:string;accountRevision:number},feature:FeatureKey):boolean{
  const owner=featureOwners.get(scope.storeId)?.deref();return owner?owner.personFeatureEnabled(scope.principal,scope.accountRevision,feature):false;
}
export function personalRouteAllowed(scope:{principal:string;storeId:string;accountRevision:number},target:string):boolean{
  if(!isPersonalPrincipal(scope.principal))return false;
  const feature=featureForPersonalRoute(target);return feature!==null&&personalFeatureEnabled(scope,feature);
}
export function identityContentProof(ticket:IdentityTicket):IdentityContentProof {
  const proof=contentProofs.get(ticket);if(!proof)throw new IdentityRefusal('Content ticket provenance unavailable.');
  proof.check();return proof;
}

export type OperationKind =
  | 'invite' | 'cancel-invite' | 'approve' | 'reject' | 'block' | 'unblock' | 'retire' | 'review-hold' | 'change-grants'
  | 'revoke-session' | 'sign-out' | 'sign-out-everywhere' | 'review-delegation' | 'revoke-delegation';
export const OPERATION_KINDS: readonly OperationKind[] = ['invite', 'cancel-invite', 'approve', 'reject', 'block', 'unblock', 'retire', 'review-hold', 'change-grants', 'revoke-session', 'sign-out', 'sign-out-everywhere', 'review-delegation', 'revoke-delegation'];
export type Operation = { kind: OperationKind; targetId?: string; expectedRevision?: number; sessionId?: string };

export type Unavailable = { status: 'unavailable'; reason: string };
export type ExactEffect = { operationId: string; title: string; target: string; context: string; revision: number; will: string[]; willNot: string[]; expiresInSeconds: number };
export type ReviewResult = Unavailable | { status: 'ready'; effect: ExactEffect };
export type Outcome = Unavailable | { status: 'refused' | 'failed' | 'unknown'; reason: string } | { status: 'confirmed'; readBack: string };

type Review = {
  operationId: string; operation: Operation; actorSessionId: string; actorContext: ContextKind;
  accountRevision: number; epoch: number; expiresAt: number; used: boolean;
};

const DISPLAY: Partial<Record<Principal, string>> = { 'local-admin': 'Local Admin', studio: 'Local Admin' };
/** Display label only: the stored session description stays 'Personal device'. */
const SESSION_DISPLAY_DESCRIPTION: Readonly<Record<string, string>> = { 'Personal device': 'Personal sign-in' };
const sessionDisplayDescription = (description: string) => SESSION_DISPLAY_DESCRIPTION[description] ?? description;
/** 69167: one fixed-shape server log line for identity failures. Free text is logged ONLY for our own refusals
 *  (IdentityRefusal / MobileManagementError), and even then masked (keys, emails, IPs, hosts, paths, opaque tokens).
 *  Every other error (provider, network, fs) logs class + code only, never its message (CR MED-1). */
const maskFailureText=(raw:string)=>raw.replace(/tskey-[A-Za-z0-9_-]+/g,'<key>')
  .replace(/[^\s@'"<>]+@[^\s'"<>]+/g,'<email>').replace(/\[?(?:[0-9a-f]{0,4}:){2,7}[0-9a-f.]*(?:%\w+)?\]?(?::\d+)?/gi,'<ip>').replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g,'<ip>')
  .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:arpa|net|com|org|io|ts\.net|local|[a-z]{2,})\b/gi,'<host>')
  .replace(/(?:~|\/)[^\s'"`,;)]*/g,'<path>').replace(/[A-Za-z0-9_+=-]{32,}/g,'<opaque>').replace(/[\r\n\t]+/g,' ').replace(/"/g,"'").slice(0,240);
/** iOS 1112 L3.2: fixed event names for every invite create/publish/finish/cancel failure path. */
export type IdentityFailureEvent='writer-latched'|'phone-invite-failed'|'phone-invite-refused'|'phone-invite-settle-failed'|'phone-invite-settled-caller-gone'|'invite-failed'|'invite-cancel-failed'|'device-invite-failed'|'invite-key-revoke-failed'|'device-mint-refused'|'device-mint-failed'|'device-mint-settle-failed'|'device-mint-key-revoke-failed';
export function identityFailureLine(event:IdentityFailureEvent,error:unknown,detail=''):string{
  const code=error instanceof MobileManagementError?error.code:typeof (error as {code?:unknown})?.code==='string'&&/^[A-Z][A-Z0-9_]{1,40}$/.test((error as {code:string}).code)?(error as {code:string}).code:'none';
  const reason=error instanceof IdentityRefusal||error instanceof MobileManagementError?maskFailureText(error.message):'<withheld>';
  return `[identity] ${event} at=${new Date().toISOString()} class=${error instanceof Error?error.constructor.name:'unknown'} code=${code}${detail?' '+detail:''} reason="${reason}"`;
}
/** One line per failure object: an error that crosses several wrappers is logged once, by the innermost. */
const loggedFailures=new WeakSet<object>();
function logIdentityFailure(event:IdentityFailureEvent,error:unknown,detail=''){
  if(error&&typeof error==='object'){if(loggedFailures.has(error))return;loggedFailures.add(error);}
  console.error(identityFailureLine(event,error,detail));
}
/** The error that leaves a settled failure path was already reported by that path. */
function markLogged<T>(error:T):T{if(error&&typeof error==='object')loggedFailures.add(error);return error;}
/** Fixed-shape settlement line: every value comes from the parsed record's closed enums, never from free text. */
export function inviteSettledLine(r:{stage:string;reason:string;cleanup:string}|undefined):string{
  const pick=(v:unknown,allowed:readonly string[])=>typeof v==='string'&&allowed.includes(v)?v:'none';
  return `[identity] phone-invite-settled at=${new Date().toISOString()} stage=${pick(r?.stage,['reserved','issuing','key-issued','person-created','prepared','not-created','unknown'])} reason=${pick(r?.reason,['none','provider-unavailable','provider-uncertain','publication-uncertain','delivery-unavailable','permission-changed','expired','capacity','lookup-unavailable'])} cleanup=${pick(r?.cleanup,['none','revoked','unknown'])}`;
}
/** ios1112 4(b): one fixed line per automatic key revocation attempt. No key id, key or tailnet value is logged. */
export function inviteKeyRevokeLine(result:'revoked'|'not-revoked',stage:string,record:'memory'):string{
  const st=['person-created','prepared','not-created','unknown','key-issued'].includes(stage)?stage:'none';
  return `[identity] invite-key-revoke at=${new Date().toISOString()} result=${result} stage=${st} record=${record}`;
}
/** 205 S8-c: fixed-shape Add iPhone mint settlement line (closed enums only, no ids, keys or tailnet values). */
export function deviceMintSettledLine(r:{stage:string;reason:string;cleanup:string}|undefined):string{
  const pick=(v:unknown,allowed:readonly string[])=>typeof v==='string'&&allowed.includes(v)?v:'none';
  return `[identity] device-mint-settled at=${new Date().toISOString()} stage=${pick(r?.stage,['reserved','issuing','key-issued','prepared','not-created','unknown'])} reason=${pick(r?.reason,['none','provider-unavailable','provider-uncertain','publication-uncertain','permission-changed','expired'])} cleanup=${pick(r?.cleanup,['none','revoked','unknown'])}`;
}
const NOT_IN_P1 = 'Not available in this build: Admin-only identity core. Nothing was sent and nothing changed.';
const NO_SECOND_OWNER = 'There is no such account: only the Admin and registered people exist.';

export class IdentityRefusal extends Error {}
export class RememberedPairingEnded extends IdentityRefusal {}
export class RememberedPairingsFull extends IdentityRefusal {}
/** 206 fix 6: an approved pairing whose Identity write failed. Never shown as "not approved". */
export class RememberedPairingNotSaved extends IdentityRefusal {}
/** 69169 B5: the invitation itself is unknown, used (also by another phone), cancelled, expired, not for this server or
 *  its person is not eligible. One class for all of these so the reply never tells which, or who used it. */
export class DeviceInvitationRefusal extends IdentityRefusal {constructor(){super('Device invitation unavailable.');}}
export class PersonalToolRefusal extends IdentityRefusal {}
export class PasskeyCapacityRefusal extends IdentityRefusal {
  constructor(reason:'full'|'busy'|'history'|'pending-recovery'='full') {
    super(reason==='history' ? 'Passkey recovery history is full. This account cannot add another passkey. Use an existing approved passkey if available. No invite was created.' :
      reason==='pending-recovery' ? 'A replacement is already in progress. Finish or cancel that request before trying again.' :
      reason==='busy' ? 'A passkey is already being created for this account. Finish that attempt or try Add sign-in again in two minutes. No invite was created.' : `This account has reached its limit of ${MAX_STORED_PASSKEYS} stored passkeys. No invite was created. In Users & Access, revoke a sign-in you no longer use and select Add sign-in again.`);
  }
}
/** Internal provenance: only the existing writer's attempted IO may create this. */
class IdentityWriteUncertainty extends Error {}
class PairingPublicationCancelled extends IdentityRefusal {}

const unavailable = (reason: string): Unavailable => ({ status: 'unavailable', reason });
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

type DeviceChallenge={id:string;kind:'enroll'|'login';account:ContentPrincipal;credentialId:string;invitationId?:string;challenge:string;nonce?:string;proofKey:string;binding:DeviceBinding;storeId:string;epoch:number;generation:number;remoteRevision:number;accountRevision:number;credentialRevision?:number;expiresAt:number;deadline:number;verifying?:boolean;mobileIntent?:MobileEnrollmentIntent};

export class IdentityRuntime {
  private readonly deviceService:DeviceService|undefined;
  private readonly deviceAuthorize:DeviceKeyAuthority['authorize']|undefined;
  private readonly deviceChallenges=new Map<string,DeviceChallenge>();
  private readonly approvalChallenges=new Map<string,{intent:MobileApprovalIntent;proofKey:string;deadline:number;verifying:boolean}>();
  private readonly deviceNonces=new Map<string,number>();
  private stateValue: IdentityState;
  // At most128 live session buckets ×512 nonces =65536 entries. Ended sessions release
  // their bucket; one content session cannot spend another session's proof budget.
  private readonly browserProofNonces = new Map<string, Map<string, number>>();
  private remoteClock = 0;
  private readonly remoteChanging = new Set<ContentPrincipal>();
  private readonly selfDeletePreparations = new Map<RegisteredPrincipal,SelfDeletePreparation>();
  private selfDeleteBudgets = new Map<string,number>();
  private selfDeleteBudgetUntil = 0;
  private selfDeleteNonces = new Map<string,number>();
  private selfDeleteNodeRetry = new Map<string,number>();
  private reportBudget = new Map<RegisteredPrincipal,number>();
  private reportBudgetUntil = 0;
  private reportAttempts = 0;
  private readonly mobileInvitationOwners = new Set<string>();
  /** 205 S8-c: Add iPhone mint rows owned by a live operation in this process (gate §4). */
  private readonly deviceMintOwners = new Set<string>();
  private mobileInvitationBusy=false;
  private p3ConfigurationBusy=false;
  private managementChanging=false;
  /** Keep the background compactor out of the combined create-and-invite operation. */
  private purgeFence=0;
  /** 69169 CR MED-1: after a failed attempt, the rows it tried are left alone until the store revision changes, at least
   *  PURGE_BACKOFF_MS passes, or the process restarts (memory only). `ids === null` means every row (device history). */
  private purgeBackoff:{revision:number;until:number;ids:Set<string>|null;receipts:boolean}|null=null;
  private readonly remoteOptionBudget=new Map<string,{until:number;count:number}>();
  private readonly invitationGuesses=new Map<string,{until:number;count:number}>();
  private invitationGuessTotal={until:0,count:0};
  private remoteOptionTotal={until:0,count:0};
  private readonly remoteChallenges=new Map<string,{id:string;challenge:string;kind:'enroll'|'login';browserKey:string;storeId:string;generation:number;account?:ContentPrincipal;epoch:number;revision:number;accountRevision:number;credentialId?:string;invitationId?:string;userHandle?:string;verifying?:boolean;expiresAt:number;deadline:number}>();
  private openStarted = false;
  private closing: Promise<'disabled' | 'clean' | 'left-open' | 'unknown'> | null = null;
  private store: IdentityStore | null = null;
  private latchReason: string | null = null;
  private capture: { cancel(reason: string): void } | null = null;
  private captureTask: { cancel(reason: string): void } | null = null;
  private openedGeneration: number | null = null;
  private restorePending = 0;
  private hostGeneration = 0;
  private deniedRememberedHost = new Set<string>();
  private readonly sessions = new Map<string, Session>();
  private readonly byId = new Map<string, Session>();
  private readonly ended: Session[] = [];
  private readonly reviews = new Map<string, Review>();
  private readonly inflight = new Map<number, Session>();
  private nextTicket = 1;
  private writes: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;
  private readonly io: IdentityIO;

  /** One immutable origin/RP tuple for every challenge and WebAuthn verification in this process. */
  readonly privateAuthority: PrivateAuthority;
  /** RB3 L3 (X N-2, L-4; NEEDS-r4): the phone-device seams attached by the private listener at composition time. */
  private phoneDevices: {resolvePhoneDevice?: PhoneDeviceResolver; deviceRegistry?: DeviceSignOutSink} = {};
  /** RB3 L3: wire Helper2's `resolvePhoneDeviceHandle` and `deviceRegistry` (createPrivateHandler calls this once). Options win when given (tests). */
  attachPhoneDevices(seams: {resolvePhoneDevice: PhoneDeviceResolver; deviceRegistry: DeviceSignOutSink}) { this.phoneDevices = {resolvePhoneDevice: seams.resolvePhoneDevice, deviceRegistry: seams.deviceRegistry}; }
  private phoneDeviceResolver(): PhoneDeviceResolver | undefined { return this.options.resolvePhoneDevice ?? this.phoneDevices.resolvePhoneDevice; }
  private deviceSignOutSink(): DeviceSignOutSink | undefined { return this.options.deviceRegistry ?? this.phoneDevices.deviceRegistry; }
  constructor(private readonly options: IdentityRuntimeOptions) {
    this.deviceService=options.deviceKeyAuthority?deviceService(options.deviceKeyAuthority.service):undefined;
    this.deviceAuthorize=options.deviceKeyAuthority?.authorize.bind(options.deviceKeyAuthority);
    const a = options.privateAuthority ?? LEGACY_PRIVATE_AUTHORITY, url = canonicalHttpsOrigin(a.origin);
    if (!url || url.hostname !== a.rpId || url.host !== a.host || (url.port === '' ? 443 : Number(url.port)) !== a.port || !['legacy-preview','stored-profile'].includes(a.mode)) throw new Error('Invalid private authority.');
    this.privateAuthority = Object.freeze({mode:a.mode,origin:a.origin,rpId:a.rpId,host:a.host,port:a.port,...(a.mode==='stored-profile'&&a.personalTools===true?{personalTools:true as const}:{})});
    this.now = options.now ?? Date.now;
    this.io = options.io ?? durableIdentityIO;
    this.stateValue = options.directory === null ? 'disabled' : 'uninitialized';
    if (options.directory !== null && !options.lifetimes) throw new Error('Identity lifetimes must be supplied by the caller.');
  }

  /** Connection08: exact store bytes last read or written by this writer (undefined before a successful read). */
  private diskBytes: string | null | undefined = undefined;
  private formatNewer: number | null = null;
  get state() { return this.stateValue; }
  /**
   * Connection08 (C08-Q13): machine-readable condition beside the state. No user wording here (open C08-Q8).
   * - identity-format-newer: the store was written by a newer reader; state stays 'unreadable' and nothing is written.
   * - identity-authority-mismatch: the store is enrolled for a different Personal connection; state stays 'ready',
   *   every write (including sign-in) is refused by bindEnrolled and the bytes stay unchanged.
   */
  condition(): {code:'identity-format-newer';observed:number;supported:number}|{code:'identity-authority-mismatch'}|null {
    if (this.stateValue === 'unreadable' && this.formatNewer !== null) return {code:IDENTITY_FORMAT_NEWER,observed:this.formatNewer,supported:IDENTITY_FORMAT_VERSION};
    if (this.stateValue === 'ready' && this.store) { const enrolled = enrolledAuthority(this.store); if (enrolled && !sameEnrolled(enrolled, this.privateAuthority)) return {code:'identity-authority-mismatch'}; }
    return null;
  }
  get latched() { return this.latchReason; }
  get recoveryRequired() { return this.stateValue === 'unreadable' || Boolean(this.store?.recovery) || this.latchReason !== null; }
  private readonly setupTickets=new WeakSet<IdentityTicket>();
  /** Read-only copy for tests and the P2 Backup integration. */
  snapshot(): IdentityStore | null { return this.store ? structuredClone(this.store) : null; }

  private iso(at = this.now()) { return new Date(at).toISOString(); }
  private account(id: string | undefined) { return this.store!.accounts.find(account => account.id === id); }
  private reviewedAccount(operation: Operation, session: Readonly<Session>) { return this.account(operation.targetId) ?? this.account(session.account)!; }

  unavailableReason(): string | null {
    switch (this.stateValue) {
      case 'disabled': return IDENTITY_UNAVAILABLE.disabled;
      case 'uninitialized': return IDENTITY_UNAVAILABLE.uninitialized;
      case 'unreadable': return IDENTITY_UNAVAILABLE.unreadable;
      case 'closed': return IDENTITY_UNAVAILABLE.closed;
      default: return null;
    }
  }

  /**
   * Serialized single writer. `build` runs inside the chain against the current store,
   * so concurrent mutations cannot lose each other; memory changes only after the
   * durable write succeeds. A failed write latches the writer for this process.
   */
  /** Records the profile origin/RP at the first remote invitation or credential; refuses any write when the enrolled authority differs. Legacy stays unrecorded (inferred), so legacy bytes are unchanged. */
  private bindEnrolled(next:IdentityStore):IdentityStore{
    const prior=enrolledAuthority(this.store);
    if(prior&&!sameEnrolled(prior,this.privateAuthority)||next.enrolledAuthority&&!sameEnrolled(next.enrolledAuthority,this.privateAuthority))throw new IdentityRefusal('Enrolled Personal authority differs from this connection.');
    if(this.store&&Object.hasOwn(this.store,'enrolledAuthority')&&(!next.enrolledAuthority||!sameEnrolled(next.enrolledAuthority,parseEnrolledAuthority(this.store.enrolledAuthority))))throw new IdentityRefusal('Enrolled Personal authority record cannot be removed or changed.');
    if(prior||!enrollmentEvidence(next)||next.enrolledAuthority||this.privateAuthority.mode!=='stored-profile'||!next.remote)return next;
    return {...next,enrolledAuthority:Object.freeze({origin:this.privateAuthority.origin,rpId:this.privateAuthority.rpId})};
  }
  private mutate(build: (current: IdentityStore) => IdentityStore|Promise<IdentityStore>,publication?:{before():Promise<void>;after(bytes:string):Promise<void>}, beforeRename?:()=>void): Promise<IdentityStore> {
    // Refuse at admission, not inside the queue: already-admitted writes must drain.
    if (this.capture) return Promise.reject(new IdentityRefusal('Identity backup capture is in progress. Try again after it settles.'));
    // Bulk copying does not freeze this writer. A new write invalidates that Backup.
    this.captureTask?.cancel('Identity changed during backup bulk capture.');
    const run = this.writes.then(async () => {
      if (this.latchReason) throw new IdentityRefusal(this.latchReason);
      const built=build(this.store!);
      let next = built instanceof Promise ? await built : built;
      if (next === this.store) return next;
      next = this.bindEnrolled(next);
      // Connection08: the single write-version rule on every mutate (C08-Q4b/Q5; never downgrades).
      const version = selectIdentityWriteVersion(this.store, next);
      if (next.schemaVersion !== version) next = {...next, schemaVersion: version};
      const bytes = serialize(next);
      // Never write bytes this build's own reader would refuse; refused before any publication and without latching.
      try { parseIdentityStore(bytes); } catch { throw new IdentityRefusal('This identity change does not form a valid store; nothing was saved.'); }
      try {
        if (publication) await publication.before();
        await this.io.write(this.options.directory!, bytes, this.diskBytes, beforeRename);
        if (publication) await publication.after(bytes);
      } catch (error) {
        if (error instanceof PairingPublicationCancelled) throw error;
        // Audit F9: the latch reason can reach clients through issuanceReady(); carry only the error class and a coded
        // errno, never its free text (paths). The fixed-shape writer-latched line below is the local detail.
        const latchCode=error instanceof Error&&error.message.startsWith(storeIO.IDENTITY_STORE_CHANGED)?storeIO.IDENTITY_STORE_CHANGED:typeof (error as {code?:unknown})?.code==='string'&&/^[A-Z][A-Z0-9_]{1,40}$/.test((error as {code:string}).code)?(error as {code:string}).code:'none';
        const latchClass=error instanceof Error?error.constructor.name.replace(/[^A-Za-z0-9]/g,'').slice(0,40)||'Error':'unknown';
        this.latchReason = `An identity write failed (${latchClass}, code=${latchCode}). Recovery is required.`;
        // 69167: the latch reason was never logged; record the fixed-shape line before refusing every later write.
        console.error(identityFailureLine('writer-latched',error));
        throw new IdentityWriteUncertainty(this.latchReason, { cause: error });
      }
      this.store = next;
      this.diskBytes = bytes;
      return next;
    });
    this.writes = run.catch(() => undefined);
    return run;
  }

  /** Sole-writer fence. Never waits on request tickets or holds a live writer lease. */
  async beginBackupCapture(root: string, timeoutMs = 30_000): Promise<IdentityCaptureFence> {
    if (this.capture || !Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new IdentityRefusal('Identity capture is busy or its deadline is invalid.');
    if (this.stateValue !== 'disabled') this.issuanceReady();
    const controller = new AbortController();
    const deadline = performance.now() + timeoutMs;
    const record = { cancel: (reason: string) => { controller.abort(new IdentityRefusal(reason)); release(); } };
    const release = () => { clearTimeout(timer); if (this.capture === record) this.capture = null; };
    this.capture = record;
    const timer = setTimeout(() => record.cancel('Identity capture deadline exceeded.'), timeoutMs);
    const assertCurrent = () => {
      if (performance.now() >= deadline) record.cancel('Identity capture deadline exceeded.');
      if (controller.signal.aborted) throw controller.signal.reason;
      if (this.capture !== record || !['ready', 'disabled'].includes(this.stateValue) || this.latchReason) throw new IdentityRefusal('Identity capture is no longer current.');
    };
    const fence: IdentityCaptureFence = {
      signal: controller.signal, assertCurrent, release,
      wait: <T>(work: Promise<T>) => new Promise<T>((resolve, reject) => {
        const abort = () => { cleanup(); reject(controller.signal.reason); };
        const cleanup = () => controller.signal.removeEventListener('abort', abort);
        controller.signal.addEventListener('abort', abort, { once: true });
        if (controller.signal.aborted) abort();
        work.then(value => { cleanup(); try { assertCurrent(); resolve(value); } catch (error) { reject(error); } }, error => { cleanup(); reject(error); });
      }),
    };
    try {
      await fence.wait(this.writes);
      if(this.store?.selfDeletions?.some(r=>r.account!==null||r.network!==null))throw new IdentityRefusal('Account deletion has outstanding cleanup. Try Backup again when it settles.');
      await fence.wait((async () => {
        const checkpoint = await readIdentityCheckpoint(root);
        if (this.options.directory === null) {
          if (checkpoint) throw new IdentityRefusal('Identity-bearing Backup requires its ready Identity writer.');
        } else {
          const actual = await storeIO.rootIdentity(this.options.directory);
          const expected = await storeIO.rootIdentity(path.join(root, 'identity'));
          if (actual.dev !== expected.dev || actual.ino !== expected.ino || actual.path !== expected.path
            || !checkpoint || !isDeepStrictEqual(checkpoint.store,this.store)) throw new IdentityRefusal('Identity capture root or durable state does not match its writer.');
        }
      })());
      assertCurrent();
      return fence;
    } catch (error) { record.cancel('Identity capture refused.'); throw error; }
  }

  /** Task lifetime across unfrozen bulk copying and the short writer fences. */
  beginBackupCaptureTask(): IdentityCaptureFence {
    this.issuanceReady();
    if (this.captureTask || this.capture) throw new IdentityRefusal('Identity capture is busy.');
    const controller = new AbortController();
    const release = () => { if (this.captureTask === record) this.captureTask = null; };
    const record = { cancel: (reason: string) => { controller.abort(new IdentityRefusal(reason)); release(); } };
    this.captureTask = record;
    const assertCurrent = () => {
      controller.signal.throwIfAborted();
      if (this.captureTask !== record || this.stateValue !== 'ready' || this.latchReason || this.restorePending) {
        throw new IdentityRefusal('Identity backup task is no longer current.');
      }
    };
    return {
      signal: controller.signal, assertCurrent, release,
      wait: <T>(work: Promise<T>) => new Promise<T>((resolve, reject) => {
        const cleanup = () => controller.signal.removeEventListener('abort', abort);
        const abort = () => { cleanup(); reject(controller.signal.reason); };
        controller.signal.addEventListener('abort', abort, { once: true });
        if (controller.signal.aborted) abort();
        work.then(value => { cleanup(); try { assertCurrent(); resolve(value); } catch (error) { reject(error); } },
          error => { cleanup(); reject(error); });
      }),
    };
  }

  cancelBackupCapture(reason = 'Identity capture cancelled by safety shutdown or authority loss.'): void {
    this.capture?.cancel(reason);
    this.captureTask?.cancel(reason);
  }

  private withActivity(store: IdentityStore, actor: ActivityRecord['actor'], kind: ActivityKind, target: string, result: ActivityRecord['result'] = 'confirmed'): IdentityStore {
    const record: ActivityRecord = { id: randomUUID(), at: this.iso(), actor, kind, target, result };
    return { ...store, revision: store.revision + 1, activity: [...store.activity, record].slice(-ACTIVITY_LIMIT) };
  }

  /** Startup: read previous auth-run evidence before anything is admitted. */
  async open(): Promise<IdentityState> {
    if (this.openStarted || this.stateValue === 'closed') return this.stateValue;
    this.openStarted = true;
    if (this.options.directory === null) return this.stateValue;
    let text: string | null;
    try { text = await this.io.read(this.options.directory); }
    catch { if (this.state !== 'closed') this.stateValue = 'unreadable'; return this.stateValue; }
    if (this.state === 'closed') return this.stateValue;
    if (text === null) { this.stateValue = 'uninitialized'; return this.stateValue; }
    // 69169 purge: a purge interrupted by a crash is rolled back or completed before the fence check below; any other
    // marker (provisioning, relocation) or a mismatch keeps the existing fail-closed refusal.
    try { const replayed=await replayPurgeMarker(path.dirname(this.options.directory)); if(replayed==='rolled-back'||replayed==='completed'){
      text=await this.io.read(this.options.directory);
      if(text===null)throw Error('Identity missing after account purge replay.');
      console.error(purgeLine('done',0,0,'replay'));
    }else if(replayed==='discarded')console.error(purgeLine('discarded',0,0,'replay')); }
    catch { console.error(purgeLine('failed',0,0,'replay','io')); this.stateValue = 'unreadable'; return this.stateValue; }
    if ((this.state as IdentityState) === 'closed') return this.stateValue;
    // SSE #2: a provisioning publication interrupted by a crash, Stop or a lost Admin session is rolled back or completed
    // from its marker's hashes; any mismatch keeps the fail-closed refusal below and changes nothing.
    try { const {replayProvisionMarker,provisionReplayLine}=await import('./provisionReplay.js');const replayed=await replayProvisionMarker(path.dirname(this.options.directory));
      if(replayed==='rolled-back'||replayed==='completed'){text=await this.io.read(this.options.directory);if(text===null)throw Error('Identity missing after provisioning replay.');console.error(provisionReplayLine(replayed));} }
    catch (error) { const {provisionReplayLine,ProvisionReplayRefusal}=await import('./provisionReplay.js');console.error(provisionReplayLine('refused',error instanceof ProvisionReplayRefusal?error.reason:'io')); this.stateValue = 'unreadable'; return this.stateValue; }
    if ((this.state as IdentityState) === 'closed') return this.stateValue;
    try { if(await fs.lstat(path.join(this.options.directory,'..','.zeroos-layout-incomplete.json')).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;}))throw Error('Registered setup incomplete');this.store = parseIdentityStore(text); this.diskBytes = text; }
    catch (error) { if (error instanceof IdentityFormatNewer) this.formatNewer = error.observed; this.store = null; this.stateValue = 'unreadable'; return this.stateValue; }
    let evidence: RestoreEvidence, restoreBytes: string;
    try {
      const raw = await storeIO.read(this.options.directory, IDENTITY_RESTORE_FILE);
      if (raw === null) throw new Error('Restore evidence missing');
      evidence = parseRestoreEvidence(raw, this.store);
      restoreBytes = raw;
    } catch { this.stateValue = 'unreadable'; return this.stateValue; }
    if ((this.state as IdentityState) === 'closed') return this.stateValue;
    // Connection08 F-R1: only after the store was read and accepted, drop this writer's own stale temp left by a killed process.
    await storeIO.removeStaleCheckedTemps(this.options.directory, IDENTITY_STORE_FILE).catch(() => undefined);
    if ((this.state as IdentityState) === 'closed') return this.stateValue;
    // A committed erase intent is replayed before any identity/content admission.
    try { await this.replayAccountDeletions(); }
    catch { this.latchReason = new AccountDeletionPending().message; this.stateValue = 'unreadable'; const ordinary=this.options.ordinaryOperations??(await import('./ordinaryOperations.js')).ordinaryOperations; ordinary.close(); ordinary.failFinalization(this.latchReason); return this.stateValue; }
    if ((this.state as IdentityState) === 'closed') return this.stateValue;
    if(this.store!.management&&this.options.assertStartupMediaScope){
      try{
        await this.recoverStartupMedia(restoreBytes);
      }catch{
        console.error('[identity] Personal media recovery paused: startup authority or layout unavailable.');
      }
    }
    if ((this.state as IdentityState) === 'closed') return this.stateValue;
    this.stateValue = 'ready';
    if (evidence.operationId !== null && evidence.epoch === this.store.epoch) {
      try { await this.applyRestoreHold('Offline restore promotion requires review on this computer.'); }
      catch { if ((this.state as IdentityState) !== 'closed') this.stateValue = 'unreadable'; return this.stateValue; }
    }
    const store = this.store;
    if (store.authRun.state === 'open' && store.recovery?.previousGeneration !== store.authRun.generation) {
      const since = this.iso();
      const reason = 'zeroOS stopped without closing sign-in safely. Affected accounts unknown; review required on this computer.';
      // Preserve existing holds and lifecycle, independently for every content account.
      const accounts = store.accounts.map(account => account.hold || isRemovedAccount(account) ? account : {
        ...account, hold: { kind: 'recovery' as const, reason, since }, revision: account.revision + 1,
      }) as IdentityStore['accounts'];
      const recovery = { reason, since, previousGeneration: store.authRun.generation };
      // A sign-out could have ended in memory just before the interruption. The hold and
      // removal share one durable publication so a later review cannot revive that binding.
      const held = { accounts, recovery, ...(store.rememberedHost?{rememberedHost:store.rememberedHost.filter(row=>row.ceiling==='admin')}:{}) };
      await this.mutate((current) => this.withActivity({ ...current, ...held }, 'system', 'recovery-hold-applied', 'all-content'))
        .catch(() => { this.store = { ...store, ...held }; });
    }
    // Compact explicitly cancelled accounts and completed deletion shells before issuing any session.
    // A pending recovery or restore review skips compaction.
    await this.startupPurge();
    return this.stateValue;
  }

  private requireReady(): string | null {
    return this.unavailableReason();
  }

  private accountEffective(id: IdentityAccount['id']) {
    const account = this.account(id);
    return !!account && account.lifecycle === 'active' && account.hold === null;
  }

  /** Explicit host-coordinated source foundation. No production HTTP/setup caller. */
  async provisionRegisteredAccount(ticket:IdentityTicket,binding:RequiredRootBinding,input:{displayName:string;expectedRevision:number}){
    const proposal=structuredClone(input);
    const root=path.dirname(this.options.directory??'');
    const guard=()=>{this.issuanceReady();if(this.inflight.get(ticket.id)!==ticket.session||!this.live(ticket.session as Session)||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||ticket.session.hostCeiling!=='admin'||binding.selection.root!==root||this.store!.recovery||this.account(STUDIO_ID)?.hold)throw new IdentityRefusal('Trusted selected host provisioning required.');binding.assertRoot(root);};
    return this.provisionRegisteredCore(binding,proposal,guard,ticket.session.principal);
  }
  /** `hookGuard` is the fence the publication hooks run (default: `guard`). A throw inside those hooks latches the
   *  Identity writer and can strand the layout marker, so callers whose `guard` includes request liveness pass a
   *  durable-only hookGuard and check liveness before (guard) and after the writer turn themselves (audit F2 / S1). */
  private async provisionRegisteredCore(binding:RequiredRootBinding,proposal:{displayName:string;expectedRevision:number},guard:()=>void,actor:IdentityStore['activity'][number]['actor'],hookGuard:()=>void=guard){
    const root=path.dirname(this.options.directory??'');
    guard();if(!exactKeys(proposal,['displayName','expectedRevision'])||!isText(proposal.displayName,80)||proposal.displayName.trim()!==proposal.displayName||!isCount(proposal.expectedRevision))throw new IdentityRefusal('Invalid registered account proposal.');
    const {withPersonalCapture}=await import('./personalContentQueue.js');
    this.purgeFence++;
    try{return await withPersonalCapture(root,async()=>{
      let plan:Awaited<ReturnType<typeof import('./registeredProvisioning.js').prepareRegisteredProvision>>;
      let result!:RegisteredAccount;
      await this.mutate(async current=>{
        guard();if(current.revision!==proposal.expectedRevision)throw new IdentityRefusal('Registered directory revision changed.');
        const {prepareRegisteredProvision}=await import('./registeredProvisioning.js');
        plan=await prepareRegisteredProvision(root,binding,current,proposal.displayName,hookGuard,this.iso(),actor);
        result=plan.account!;return plan.next;
      },{before:()=>plan.publish(),after:bytes=>plan.finish(bytes)});
      return {id:result.id,partitionId:result.partitionId,displayName:result.displayName,lifecycle:result.lifecycle,revision:result.revision};
    });}finally{this.purgeFence--;}
  }

  /** One host credential. Proof is injected, and checked again at the writer turn. */
  async issueHostSession(input: HostEntryInput): Promise<{ token: string; sessionId: string }> {
    const generation = this.hostGeneration;
    const epoch = this.store?.epoch;
    this.issuanceReady();
    if (this.options.listenerAudience !== 'host-local' || !this.options.hostEntryAuthority) throw new IdentityRefusal('Trusted host entry is unavailable.');
    if (input.browserKey !== undefined) browserPublicKey(input.browserKey);
    const proof = await this.options.hostEntryAuthority.authorize(input);
    const valid = () => Boolean(proof?.valid()) && generation === this.hostGeneration && epoch === this.store?.epoch;
    if (!proof || !valid()) throw new IdentityRefusal('Host entry ended or changed.');
    if (input.browserKey && !proof.approval) throw new IdentityRefusal('Native pairing approval is required.');
    const pairing = proof.approval && input.browserKey ? { approval:proof.approval, sessionId:input.resume?.sessionId, reauthorize:input.resume?.reauthorize, replaces:proof.replaces, replacement:proof.replacement,beginAdminPublication:proof.beginAdminPublication, adminSaved:proof.adminSaved } : undefined;
    if (input.resume && !pairing) throw new IdentityRefusal('Remembered entry is unavailable.');
    return this.issue(input.description, STUDIO_ID, proof.admin, valid, input.browserKey, pairing);
  }

  private issuanceReady() {
    const reason = this.requireReady() ?? this.latchReason;
    if (reason) throw new IdentityRefusal(reason);
    if (this.restorePending) throw new IdentityRefusal('A restore is being applied. Try again when it finishes.');
  }

  private async issue(description: string, account: IdentityAccount['id'], admin: boolean, proofValid: () => boolean, browserKey?: string, pairing?: {approval:HostPairApproval; sessionId?:string; reauthorize?:true; replaces?:string; replacement?:HostPairReplacement; beginAdminPublication?:()=>boolean; adminSaved?:()=>void}, remoteCredential?: Session['remoteCredential'],deviceKeyBinding?:DeviceBinding) {
    const resumeId = pairing?.sessionId;
    this.issuanceReady();
    // Remembered content re-entry keeps the helper-bound id; only the token is new.
    if (resumeId !== undefined && (admin || !browserKey || this.options.listenerAudience !== 'host-local' || !SESSION_ID.test(resumeId))) throw new IdentityRefusal('Remembered entry is unavailable.');
    if (!isText(description, 120)) throw new IdentityRefusal('A session description is required.');
    if (!admin && !this.accountEffective(account)) throw new IdentityRefusal('Content is held. A local Admin review is required.');
    const admittedEpoch = this.store!.epoch;
    await this.ensureAuthRunOpen(account);
    let issued!: { token: string; session: Session };
    let replaced: RememberedHostBinding | undefined;
    const replacement = pairing?.replacement;
    const startAdmin=pairing?.beginAdminPublication;
    if(startAdmin && (!admin || replacement || resumeId!==undefined))throw new IdentityRefusal('Invalid administration request.');
    const beforeRename = startAdmin ? (() => {
      // A personal hold must not prevent Studio from reviewing it.
      if(!proofValid() || account!==STUDIO_ID || this.account(account)?.lifecycle!=='active' || !startAdmin()) throw new PairingPublicationCancelled('Admin entry ended before save.');
    }) : replacement && (() => {
      if (!proofValid() || !this.accountEffective(account) || !replacement.beginPublication()) {
        throw new PairingPublicationCancelled('The replacement was cancelled or expired before it was saved.');
      }
    });
    try { await this.mutate(current => {
      this.issuanceReady();
      if (current.epoch !== admittedEpoch || !proofValid()) throw new IdentityRefusal('A restore or host change invalidated sign-in.');
      if (!admin && !this.accountEffective(account)) throw new IdentityRefusal('Content is held. A local Admin review is required.');
      const ceiling = admin ? 'admin' : 'content';
      const sessionId = resumeId ?? `s_${randomBytes(9).toString('base64url')}`;
      let next = current;
      if (pairing) {
        const keyDigest = hash(browserKey!);
        const rows = current.rememberedHost ?? [];
        const match = rows.find(row=>row.ceiling===ceiling && row.keyDigest===keyDigest);
        // The helper's public label is fixed. Never take over a live or remembered identity.
        // Authorization is fresh, content-only, and issuance still generates a new random token.
        if (pairing.reauthorize && (!replacement || pairing.approval !== 'approve-fresh' || !resumeId || pairing.replaces ||
            this.byId.has(resumeId) || this.deniedRememberedHost.has(resumeId) ||
            rows.some(row=>row.keyDigest===keyDigest || (row.ceiling==='content' && row.sessionId===resumeId)) ||
            [...this.byId.values()].some(session=>session.browserKey===browserKey))) throw new RememberedPairingEnded();
        if (pairing.approval === 'approve-known') {
          if (!match || this.deniedRememberedHost.has(this.rememberedDenialId(match)) ||
            (match.ceiling === 'content' && match.sessionId !== resumeId)) throw new RememberedPairingEnded();
        } else {
          if (resumeId !== undefined && !pairing.reauthorize) throw new RememberedPairingEnded();
          let remaining = rows.filter(row=>row!==match);
          // 206 fix 6: the Mac's "replace the oldest" approval names one other saved ZER0 key. Remove exactly
          // that row in this same write; if it is not here and four remain, the refusal below still applies.
          if (pairing.replaces !== undefined) {
            if (admin || !replacement || pairing.replaces === keyDigest) throw new IdentityRefusal('Remembered entry is unavailable.');
            replaced = remaining.find(row=>row.ceiling==='content' && row.keyDigest===pairing.replaces);
            remaining = remaining.filter(row=>row!==replaced);
          }
          if (remaining.filter(row=>row.ceiling===ceiling).length >= REMEMBERED_HOST_LIMIT) {
            throw new RememberedPairingsFull();
          }
          const binding: RememberedHostBinding = admin ? { ceiling:'admin', keyDigest } : { ceiling:'content', keyDigest, sessionId };
          next = { ...current, rememberedHost:[...remaining,binding] };
        }
      }
      const prior = resumeId === undefined ? undefined : this.byId.get(resumeId);
      if (prior && (prior.browserKey !== browserKey || prior.account !== account || prior.hostCeiling !== 'content' || prior.admin)) throw new IdentityRefusal('Remembered entry conflicts with another session.');
      if (browserKey && this.options.listenerAudience === 'host-local') {
        for (const previous of this.byId.values()) {
          if (previous.audience === 'host-local' && previous.account === account && previous.browserKey === browserKey && previous.hostCeiling === (admin ? 'admin' : 'content')) this.endBundle(previous, 'revoked');
        }
      }
      this.prune();
      if (resumeId !== undefined && this.byId.has(resumeId)) throw new IdentityRefusal('Remembered entry conflicts with another session.');
      if (this.byId.size >= 128) throw new IdentityRefusal('Session limit reached. End a session before signing in.');
      const token = randomBytes(32).toString('base64url');
      const at = this.now();
      const session: Session = {
        id: sessionId, browserKey, hostCeiling: ceiling, account, principal: account, context: 'personal',
        audience: remoteCredential?'private-personal':this.options.listenerAudience,...(remoteCredential?{remoteCredential}:{}),...(deviceKeyBinding?{deviceKeyBinding:Object.freeze({...deviceKeyBinding})}:{}), description, trustedLocalConfirmation: false, tokenHash: hash(token),
        epoch: admittedEpoch, issuedAt: at, lastSeen: at, lifetime: remoteCredential?PERSONAL_SESSION_POLICY:this.options.lifetimes!.personal,
        state: this.accountEffective(account) ? 'active' : 'revoked', endedAt: this.accountEffective(account) ? null : at, revokedByTicket: null,
      };
      if (admin) session.admin = { ...session, principal: 'local-admin', context: 'admin', state: 'active', endedAt: null, lifetime: this.options.lifetimes!.admin };
      issued = { token, session };
      return next;
    }, undefined, beforeRename); } catch (error) {
      // The Owner approved; a failed write is not a refusal. The writer latch stays as it is. (A plain
      // try/await keeps the original tick count: concurrent issuance relies on it, identityBrowserProof Run29.)
      if (pairing && error instanceof IdentityWriteUncertainty) throw new RememberedPairingNotSaved('zeroOS could not save this pairing.', { cause: error });
      throw error;
    }
    // The replaced pairing is gone from disk: end its live session too (never before the write succeeded).
    const replacedSession = replaced?.ceiling === 'content' ? this.byId.get(replaced.sessionId) : undefined;
    if (replacedSession && replacedSession.audience === 'host-local' && replacedSession.hostCeiling === 'content') this.endBundle(replacedSession, 'revoked');
    // Native custody follows the durable save. A later Stop or expiry can still deny the browser a token.
    if(startAdmin)pairing?.adminSaved?.();
    replacement?.saved();
    this.issuanceReady();
    if (this.store?.epoch !== admittedEpoch || !proofValid()) throw new IdentityRefusal('A restore or host change invalidated sign-in.');
    if (!admin && !this.accountEffective(account)) throw new IdentityRefusal('Content is held. A local Admin review is required.');
    if (admin && browserKey && pairing?.approval === 'approve-fresh') this.deniedRememberedHost.delete(hash(browserKey));
    this.sessions.set(issued.session.tokenHash, issued.session);
    this.byId.set(issued.session.id, issued.session);
    return { token:issued.token, sessionId:issued.session.id };
  }

  private async recordRemoteRefusal(account?:ContentPrincipal){
    if(account===undefined)return;try{await this.mutate(current=>{this.remoteReady(false,account);return this.withActivity(current,'system','remote-sign-in-refused',account,'refused');});}catch{/* Existing latch/close owns uncertainty; never admit on an audit failure. */}
  }
  // Ruling 16: there is no default account; an omitted account (the removed second Owner) is refused.
  private remoteEnvelope(store:IdentityStore,account:ContentPrincipal|undefined):RemoteIdentityStore {
    const row=account===undefined?undefined:store.accounts.find(a=>a.id===account),remote=row&&'remote' in row?row.remote:undefined;
    if(!isPersonalPrincipal(account)||!row||!remote)throw new IdentityRefusal('Personal sign-in unavailable.');return remote;
  }
  /** Every remote operation asserts the full scope (rb3-r6 v3: the fenced scope-skip had no caller and is removed). */
  private remoteBase(){
    this.issuanceReady();this.options.assertRemoteScope?.();
    if(!this.options.remotePreview||!this.store?.remote)throw new IdentityRefusal('Personal sign-in unavailable.');
    this.remoteClock=Math.max(this.remoteClock,this.now());
  }
  private remoteReady(allowBlocked=false,account?:ContentPrincipal) {
    this.remoteBase();const r=this.remoteEnvelope(this.store!,account);
    if(this.remoteChanging.has(account!)||!allowBlocked&&r.blocked)throw new IdentityRefusal('Personal sign-in unavailable.');return r;
  }
  private remoteEffective(account?:ContentPrincipal,enrollment=false){
    const r=this.remoteReady(false,account),a=this.account(account)!;
    if(a.hold||!(a.lifecycle==='active'||enrollment&&isRegisteredPrincipal(account)&&a.lifecycle==='pending-confirmation'))throw new IdentityRefusal('Personal sign-in unavailable.');return r;
  }
  /** D04b-5: the one liveness derivation. live = active, or pending and still approvable; revoked is never live. A pending row
   *  is approvable only while unexpired, bound to the current epoch/auth run, and its invitation is spent for the current epoch,
   *  auth run and account revision under its policy. previewApproval relaxes only the invitation-policy clause, exactly as the
   *  disposable preview approve path always has. */
  private remoteCredentialStatus(store:IdentityStore,account:ContentPrincipal,c:RemoteIdentityStore['credentials'][number],previewApproval=false):'active'|'revoked'|'pending'|'expired'|'cancelled'{
    if(c.state!=='pending')return c.state;if(c.expiresAt<=this.remoteClock)return 'expired';
    const row=store.accounts.find(a=>a.id===account),i=this.remoteEnvelope(store,account).invitations.find(x=>x.id===c.invitationId);
    if(isDeviceCredential(c)&&(!i||!isDeviceInvitation(i)||!i.claim||i.claim.credentialId!==c.id||i.claim.ceremonyId!==c.ceremonyId||i.claim.challenge!==c.challenge||i.claim.proofKey!==c.proofKey||i.claim.ceremonyUntil!==c.ceremonyUntil||!sameDeviceBinding({...i,...i.claim},c)))return 'cancelled';
    return !row||c.epoch!==store.epoch||c.generation!==store.authRun.generation||!i||i.state!=='spent'||i.epoch!==store.epoch||i.generation!==store.authRun.generation||i.accountRevision!==row.revision
      ||!(previewApproval||(claimBound(i)?invitationClaimMatches(i,c.browserDigest):i.expiresAt>this.remoteClock))?'cancelled':'pending';
  }
  private remoteCredentialLive(store:IdentityStore,account:ContentPrincipal,c:RemoteIdentityStore['credentials'][number],previewApproval=false){const s=this.remoteCredentialStatus(store,account,c,previewApproval);return s==='active'||s==='pending';}
  /** PC7(a): every handle in use anywhere in the store (envelope legacy handles and per-credential handles) plus outstanding enrolment challenges. */
  private remoteHandlesInUse(store:IdentityStore){const used=new Set<string>();for(const a of store.accounts.filter(a=>isPersonalPrincipal(a.id))){const r=this.remoteEnvelope(store,a.id);used.add(r.userHandle);for(const h of perCredentialHandles(r))used.add(h);}for(const c of this.remoteChallenges.values())if(c.userHandle)used.add(c.userHandle);return used;}
  /** RB3 L3 (X N-5): open (prepared, unexpired, current) plus in-review invites of registered people. */
  private personInviteCount(store:IdentityStore){let n=0;for(const a of store.accounts){if(!isRegisteredPrincipal(a.id))continue;const r=(a as RegisteredAccount).remote;
    for(const i of r.invitations){const current=i.epoch===store.epoch&&i.generation===store.authRun.generation&&i.accountRevision===a.revision;
      if(i.state==='prepared'&&i.expiresAt>this.remoteClock&&current||r.credentials.some(c=>c.invitationId===i.id&&this.remoteCredentialStatus(store,a.id,c)==='pending'))n++;}}return n;}
  private remoteAccounts(){return this.store!.accounts.filter(a=>isPersonalPrincipal(a.id)).map(a=>({account:a.id,remote:this.remoteEnvelope(this.store!,a.id)}));}
  remoteMetadata(ticket:IdentityTicket){
    if(this.inflight.get(ticket.id)!==ticket.session||!this.live(ticket.session as Session)||ticket.session.context!=='admin'||ticket.session.audience!=='host-local')throw new IdentityRefusal('Local Admin required.');
    // Ruling 16: the store-level envelope is only the remote-enabled marker and never holds credentials or invitations.
    this.remoteBase();const r=this.store!.remote!;
    return {blocked:r.blocked,revision:r.revision,serverNow:this.remoteClock,sessionControls:this.hasPreviewSessionControls,
      credentials:[] as {id:string;state:RemoteIdentityStore['credentials'][number]['state'];status:'active'|'revoked'|'pending'|'expired'|'cancelled';readBack:string;expiresAt:number;signedIn:boolean}[],
      invitations:[] as {id:string;state:RemoteIdentityStore['invitations'][number]['state'];expiresAt:number}[]};
  }
  get hasPreviewSessionControls(){return this.options.remotePreview===true&&typeof this.options.previewSessionControls==='function'&&typeof this.options.assertRemoteScope==='function';}
  assertPreviewSessionControls(ticket:IdentityTicket,signal?:AbortSignal){
    if(!this.hasPreviewSessionControls||signal?.aborted)throw new IdentityRefusal('Disposable preview session unavailable.');
    this.options.previewSessionControls!();this.remoteMetadata(ticket);
    if(ticket.session.hostCeiling!=='admin')throw new IdentityRefusal('Local Admin required.');
  }
  /** Exact native wait outside the writer; all targets are reconstructed from canonical state. */
  private async remoteChange(ticket:IdentityTicket,action:string,target:string,build:(current:IdentityStore)=>IdentityStore,signal?:AbortSignal,previewSession=false,account?:ContentPrincipal){
    const remote=this.remoteReady(true,account),revision=remote.revision,accountRevision=this.account(account)!.revision;
    const effect=effectDescriptor('identity.remote',`${account}: ${action}`,
      `Apply ${action} to Personal remote access only. Existing local access, content and recovery holds are preserved. Exact target/read-back: ${target}`,
      {action,target,account,revision,accountRevision,storeId:this.store!.storeId,epoch:this.store!.epoch},120000);
    const storeRevision=this.store!.revision,storeId=this.store!.storeId,epoch=this.store!.epoch;
    if(previewSession){
      if(!['create invitation','approve credential'].includes(action))throw new IdentityRefusal('Preview action unavailable.');
      this.assertPreviewSessionControls(ticket,signal);
    }
    const proof=previewSession?null:await this.confirmEffect(ticket,effect,signal);let changed=false;
    try{await this.mutate(current=>{
      this.remoteReady(true,account);
      if(signal?.aborted||this.remoteEnvelope(current,account).revision!==revision||this.account(account)!.revision!==accountRevision||this.inflight.get(ticket.id)!==ticket.session||!ticket.valid())throw new IdentityRefusal('Remote approval changed.');
      if(previewSession){this.assertPreviewSessionControls(ticket,signal);if(current.revision!==storeRevision||current.storeId!==storeId||current.epoch!==epoch)throw new IdentityRefusal('Preview approval changed.');}
      else proof!.consume(effect);
      const next=build(structuredClone(current));next.revision=current.revision+1;this.remoteEnvelope(next,account).revision=revision+1;
      parseIdentityStore(serialize({...next,schemaVersion:selectIdentityWriteVersion(current,next)}));this.remoteChanging.add(account!);changed=true;
      return this.withActivity(next,ticket.session.principal,'remote-access-changed',isRegisteredPrincipal(account)?account+': '+action:action);
    });}finally{if(changed)this.remoteChanging.delete(account!);}
  }
  /** P3 M-a preparation: only a native-confirmed invite, never a session. */
  async prepareRemoteInvitation(ticket:IdentityTicket,signal?:AbortSignal,account?:ContentPrincipal){return this.prepareInvitation(ticket,signal,false,account);}
  async preparePreviewInvitation(ticket:IdentityTicket,signal?:AbortSignal){this.assertPreviewSessionControls(ticket,signal);return this.prepareInvitation(ticket,signal,true);}
  private async prepareInvitation(ticket:IdentityTicket,signal:AbortSignal|undefined,previewSession:boolean,account?:ContentPrincipal){
    try{return await this.prepareInvitationCore(ticket,signal,previewSession,account);}catch(error){logIdentityFailure('invite-failed',error,'action=remote-invite');throw error;}
  }
  private async prepareInvitationCore(ticket:IdentityTicket,signal:AbortSignal|undefined,previewSession:boolean,account?:ContentPrincipal){
    const secret=randomBytes(32).toString('base64url'),id=randomBytes(16).toString('base64url');
    await this.remoteChange(ticket,'create invitation',id,current=>{
      this.remoteEffective(account,true);const r=this.remoteEnvelope(current,account);
      this.assertEnrollmentCapacity(account,r);
      r.invitations=r.invitations.filter(i=>i.expiresAt>this.remoteClock||r.credentials.some(c=>c.invitationId===i.id&&c.state==='pending'&&c.expiresAt>this.remoteClock));
      if(r.invitations.length>=32)throw new IdentityRefusal('Invitation limit reached.');
      try{assertInviteCapacity(current,this.remoteClock);}catch{throw new IdentityRefusal('Invitation limit reached.');} // RB3 L4: host-wide cap of 32 open + in-review
      r.invitations.push({id,secretHash:hash(secret),state:'prepared',expiresAt:this.remoteClock+15*60_000,epoch:current.epoch,accountRevision:this.account(account)!.revision,generation:current.authRun.generation,...(r.version!==1?{policy:'legacy' as const,codeHash:null,claimedAt:null,browserDigest:null}:{})});return current;
    },signal,previewSession,account);return {id,secret,expiresAt:this.remoteEnvelope(this.store!,account).invitations.find(i=>i.id===id)!.expiresAt};
  }
  async revokeRemoteInvitation(ticket:IdentityTicket,id:string,signal?:AbortSignal,account?:ContentPrincipal){
    try{await this.revokeRemoteInvitationCore(ticket,id,signal,account);}catch(error){logIdentityFailure('invite-cancel-failed',error,'action=remote-revoke');throw error;}
  }
  private async revokeRemoteInvitationCore(ticket:IdentityTicket,id:string,signal?:AbortSignal,account?:ContentPrincipal){
    await this.remoteChange(ticket,'revoke invitation',id,current=>{const i=this.remoteEnvelope(current,account).invitations.find(i=>i.id===id);if(!i)throw new IdentityRefusal('Invitation unavailable.');i.state='revoked';return current;},signal,false,account);
  }
  private chargeRemoteOptions(browserKey:string){
    browserPublicKey(browserKey);this.remoteBase();
    const now=this.remoteClock,key=hash(browserKey);
    for(const [k,v]of this.remoteOptionBudget)if(v.until<=now)this.remoteOptionBudget.delete(k);
    if(this.remoteOptionTotal.until<=now)this.remoteOptionTotal={until:now+120000,count:0};
    const row=this.remoteOptionBudget.get(key)??{until:now+120000,count:0};
    if(this.remoteOptionTotal.count>=128||row.count>=8)throw new IdentityRefusal('Sign-in busy.');
    this.remoteOptionTotal.count++;row.count++;this.remoteOptionBudget.set(key,row);
  }
  private checkCredentialRoom(account:ContentPrincipal|undefined,r:RemoteIdentityStore,recoveryDigest?:string){
    if(!recoveryDigest){
      if(r.credentials.length>=MAX_STORED_PASSKEYS)throw new PasskeyCapacityRefusal();
      return;
    }
    if(!isRegisteredPrincipal(account)||this.account(account)?.lifecycle!=='active'||r.credentials.length<MAX_STORED_PASSKEYS||
      !r.credentials.some(c=>isPasskeyCredential(c)&&c.state==='revoked'&&retiredCredentialDigest(c)===recoveryDigest))throw new IdentityRefusal('Recovery target changed.');
    if(r.credentials.length>=MAX_RETAINED_PASSKEYS)throw new PasskeyCapacityRefusal('history');
    if(r.credentials.filter(c=>this.remoteCredentialLive(this.store!,account,c)).length>=MAX_STORED_PASSKEYS)throw new PasskeyCapacityRefusal();
  }
  private assertEnrollmentCapacity(account:ContentPrincipal|undefined,r:RemoteIdentityStore,recoveryDigest?:string){
    this.checkCredentialRoom(account,r,recoveryDigest);
    for(const c of this.deviceChallenges.values()){if(c.kind!=='enroll'||c.account!==account)continue;try{this.checkDeviceChallenge(c);}catch{continue;}throw new PasskeyCapacityRefusal('busy');}
    for(const c of this.remoteChallenges.values()){
      if(c.kind!=='enroll'||c.account!==account)continue;
      // A claim increments the account revision. Spending another invitation now
      // would invalidate this person's live challenge, even below the limit.
      try{this.checkRemoteChallenge(c);}catch(error){if(error instanceof IdentityRefusal)continue;throw error;}
      throw new PasskeyCapacityRefusal('busy');
    }
  }
  private createRemoteChallenge(kind:'enroll'|'login',browserKey:string,account?:ContentPrincipal,credentialId?:string,invitationId?:string,invitationExpiry=Infinity,claimRevision?:number){
    browserPublicKey(browserKey);this.remoteBase();const r=account?this.remoteEffective(account,kind==='enroll'):undefined;
    for(const [id,c] of this.remoteChallenges)if(c.expiresAt<=this.remoteClock||c.deadline<=performance.now())this.remoteChallenges.delete(id);
    this.deviceChallengeRoom(browserKey);
    const id=randomBytes(16).toString('base64url'),challenge=randomBytes(32).toString('base64url'),expiresAt=Math.min(this.remoteClock+120000,invitationExpiry);
    // PC7(a): enrolment issues a fresh random 32-byte handle per credential, unique across the store; login never returns a handle
    // (discoverable credentials; the account is resolved from the credential id and that credential's own handle at finish).
    let userHandle:string|undefined;
    if(kind==='enroll'){const used=this.remoteHandlesInUse(this.store!);for(let attempt=0;attempt<8&&!userHandle;attempt++){const candidate=randomBytes(32).toString('base64url');if(!used.has(candidate))userHandle=candidate;}if(!userHandle)throw new IdentityRefusal('Sign-in busy.');}
    // D04b-6: only the enrolling account's own live credentials, omitted when empty and for a new-account invitation.
    const exclude=kind==='enroll'&&account&&this.account(account)!.lifecycle!=='pending-confirmation'?r!.credentials.filter(isPasskeyCredential).filter(c=>this.remoteCredentialLive(this.store!,account,c,this.hasPreviewSessionControls)).map(c=>({type:'public-key' as const,id:c.id})):[];
    this.remoteChallenges.set(id,{id,challenge,kind,browserKey,account,credentialId,invitationId,userHandle,storeId:this.store!.storeId,generation:this.store!.authRun.generation,epoch:this.store!.epoch,revision:claimRevision??r?.revision??0,accountRevision:account?this.account(account)!.revision:0,expiresAt,deadline:performance.now()+Math.min(120000,expiresAt-this.remoteClock)});
    return {id,challenge,rpId:this.privateAuthority.rpId,origin:this.privateAuthority.origin,...(userHandle?{userHandle,displayName:this.account(account!)!.displayName}:{}),expiresAt,...(exclude.length?{excludeCredentials:exclude}:{})};
  }
  private consumeRemoteChallenge(id:string,kind:'enroll'|'login'){
    const c=this.remoteChallenges.get(id);
    if(!c||c.kind!==kind||c.verifying)throw new IdentityRefusal('Sign-in unavailable.');
    try{this.checkRemoteChallenge(c);}catch(error){this.remoteChallenges.delete(id);throw error;}
    if(kind==='enroll')c.verifying=true;
    else this.remoteChallenges.delete(id);
    return c;
  }
  private checkRemoteChallenge(c:{kind:'enroll'|'login';storeId:string;generation:number;account?:ContentPrincipal;epoch:number;revision:number;accountRevision:number;expiresAt:number;deadline:number;invitationId?:string;browserKey?:string}){
    this.remoteBase();
    if(c.storeId!==this.store!.storeId||c.epoch!==this.store!.epoch||c.generation!==this.store!.authRun.generation||this.remoteClock>=c.expiresAt||performance.now()>=c.deadline)throw new IdentityRefusal('Sign-in expired or changed.');
    if(!c.account){if(c.kind!=='login'||c.invitationId)throw new IdentityRefusal('Sign-in unavailable.');return;}
    const r=this.remoteEffective(c.account,c.kind==='enroll');
    if(c.revision!==r.revision||c.accountRevision!==this.account(c.account)!.revision)throw new IdentityRefusal('Sign-in expired or changed.');
    if(c.invitationId&&!r.invitations.some(i=>i.id===c.invitationId&&i.state==='spent'&&(claimBound(i)?invitationClaimMatches(i,hash(c.browserKey??'')):i.expiresAt>this.remoteClock)&&i.epoch===c.epoch&&i.accountRevision===c.accountRevision&&i.generation===c.generation))throw new IdentityRefusal('Invitation changed.');
  }
  /** Reservation resolves only the secret's canonical account; caller supplies no identity/path. */
  private chargeInvitationGuess(browserKey:string,source:string){
    const now=this.remoteClock,p=MANAGEMENT_POLICY;
    for(const [key,row]of this.invitationGuesses)if(row.until<=now)this.invitationGuesses.delete(key);
    if(this.invitationGuessTotal.until<=now)this.invitationGuessTotal={until:now+p.guessWindowMs,count:0};
    const keys=[['browser:'+hash(browserKey),p.browserGuesses],['source:'+hash(source),p.sourceGuesses]] as const;
    if(this.invitationGuessTotal.count>=p.totalGuesses||keys.some(([key,limit])=>(this.invitationGuesses.get(key)?.count??0)>=limit))throw new IdentityRefusal('Invitation unavailable.');
    this.invitationGuessTotal.count++;for(const [key]of keys){const row=this.invitationGuesses.get(key)??{until:now+p.guessWindowMs,count:0};row.count++;this.invitationGuesses.set(key,row);}
  }
  async beginRemoteEnrollment(secret:string,browserKey:string,source:string=PROXY_MISSING){
    this.chargeRemoteOptions(browserKey);const input=normalizedInvitation(secret);if(!input)throw new IdentityRefusal('Invitation unavailable.');
    if(input.kind==='code')this.chargeInvitationGuess(browserKey,source);
    const matches=(i:RemoteIdentityStore['invitations'][number])=>!isDeviceInvitation(i)&&(input.kind==='code'?i.codeHash===hash(input.value):i.secretHash===hash(input.value));
    const match=this.remoteAccounts().filter(a=>a.remote.invitations.some(matches));
    if(match.length!==1)throw new IdentityRefusal('Invitation unavailable.');const account=match[0].account;
    this.remoteEffective(account,true);await this.ensureAuthRunOpen(account);
    let reserved:ReturnType<IdentityRuntime['createRemoteChallenge']>|undefined;
    try{
      await this.mutate(current=>{
        this.remoteEffective(account,true);const r=this.remoteEnvelope(current,account),i=r.invitations.find(matches);
        if(!i||i.state!=='prepared'||i.expiresAt<=this.remoteClock||i.epoch!==current.epoch||i.accountRevision!==this.account(account)!.revision||i.generation!==current.authRun.generation)throw new IdentityRefusal('Invitation unavailable.');
        try{this.assertEnrollmentCapacity(account,r,i.retiredCredentialDigest);}catch(error){if(error instanceof PasskeyCapacityRefusal)throw new IdentityRefusal('Invitation unavailable.');throw error;}
        const next=structuredClone(current),remote=this.remoteEnvelope(next,account),claimed=remote.invitations.find(x=>x.id===i.id)!;
        claimed.state='spent';
        if(!isDeviceInvitation(claimed)&&claimBound(claimed)){claimed.claimedAt=this.remoteClock;claimed.browserDigest=hash(browserKey);}
        remote.revision++;next.revision++;
        reserved=this.createRemoteChallenge('enroll',browserKey,account,undefined,i.id,claimBound(i)?Infinity:i.expiresAt,remote.revision);
        return next;
      });
      return reserved!;
    }catch(error){if(reserved)this.remoteChallenges.delete(reserved.id);throw error;}
  }
  async finishRemoteEnrollment(id:string,response:RegistrationResponseJSON){
    const c=this.consumeRemoteChallenge(id,'enroll'),account=c.account!,userHandle=c.userHandle;let key:Awaited<ReturnType<typeof verifyPersonalRegistration>>;
    try{
      if(!userHandle)throw new IdentityRefusal('Sign-in unavailable.');
      try{key=await verifyPersonalRegistration(response,c.challenge,userHandle,this.privateAuthority);}catch{await this.recordRemoteRefusal(account);throw new IdentityRefusal('Sign-in unavailable.');}
      const readBack=hash(JSON.stringify([id,account,c.invitationId,c.expiresAt,key,hash(c.browserKey),c.storeId,c.epoch,c.accountRevision]));
      await this.mutate(current=>{
        if(this.remoteChallenges.get(id)!==c)throw new IdentityRefusal('Sign-in unavailable.');
        this.checkRemoteChallenge(c);const next=structuredClone(current),r=this.remoteEnvelope(next,account);
        const invite=r.invitations.find(i=>i.id===c.invitationId)!;
        try{this.checkCredentialRoom(account,r,invite.retiredCredentialDigest);}catch{throw new IdentityRefusal('Credential unavailable.');}
        if(this.remoteAccounts().some(a=>a.remote.credentials.some(k=>k.id===key.id))||key.userHandle!==userHandle||this.remoteAccounts().some(a=>a.remote.userHandle===userHandle||a.remote.credentials.some(k=>k.userHandle===userHandle)))throw new IdentityRefusal('Credential unavailable.');
        r.credentials.push({...key,invitationId:c.invitationId!,state:'pending',revision:1,browserDigest:hash(c.browserKey),readBack,expiresAt:this.hasPreviewSessionControls||claimBound(invite)?this.remoteClock+MANAGEMENT_POLICY.reviewMs:c.expiresAt,epoch:current.epoch,generation:current.authRun.generation});r.revision++;next.revision++;return next;
      });return {id:key.id,readBack,expiresAt:this.remoteEnvelope(this.store!,account).credentials.find(k=>k.id===key.id)!.expiresAt};
    }finally{this.remoteChallenges.delete(id);}
  }
  async approveRemoteCredential(ticket:IdentityTicket,id:string,readBack:string,signal?:AbortSignal,account?:ContentPrincipal){return this.approveCredential(ticket,id,readBack,signal,false,account);}
  async approvePreviewCredential(ticket:IdentityTicket,id:string,readBack:string,signal?:AbortSignal,account?:ContentPrincipal){this.assertPreviewSessionControls(ticket,signal);return this.approveCredential(ticket,id,readBack,signal,true,account);}
  private async approveCredential(ticket:IdentityTicket,id:string,readBack:string,signal:AbortSignal|undefined,previewSession:boolean,account?:ContentPrincipal){
    const key=this.remoteEffective(account,true).credentials.find(k=>k.id===id);
    if(!key||isDeviceCredential(key)&&previewSession||this.remoteEffective(account,true).invitations.find(i=>i.id===key.invitationId)?.policy==='host-recovery-v1'||key.readBack!==readBack||this.remoteCredentialStatus(this.store!,account!,key,previewSession)!=='pending')throw new IdentityRefusal('Enrollment unavailable.');
    await this.remoteChange(ticket,'approve credential',JSON.stringify({id,readBack,browserDigest:key.browserDigest,publicKey:isDeviceCredential(key)?key.publicKeySPKI:key.publicKey}),current=>{
      this.remoteEffective(account,true);const c=this.remoteEnvelope(current,account).credentials.find(k=>k.id===id)!;
      if(this.remoteEnvelope(current,account).invitations.find(i=>i.id===c.invitationId)?.policy==='host-recovery-v1'||c.readBack!==readBack||this.remoteCredentialStatus(current,account!,c,previewSession)!=='pending')throw new IdentityRefusal('Enrollment expired.');c.state='active';c.revision++;const row=current.accounts.find(a=>a.id===account)!;if(isRegisteredPrincipal(account)&&row.lifecycle==='pending-confirmation'){row.lifecycle='active';row.revision++;}return current;
    },signal,previewSession,account);
  }
  async setRemoteBlocked(ticket:IdentityTicket,blocked:boolean,signal?:AbortSignal,account?:ContentPrincipal){
    if(typeof blocked!=='boolean'||isRegisteredPrincipal(account)&&!blocked)throw new IdentityRefusal('Invalid remote action.');
    await this.remoteChange(ticket,blocked?'block remote access':'unblock remote access',String(blocked),current=>{
      this.remoteEnvelope(current,account).blocked=blocked;current.accounts.find(a=>a.id===account)!.revision++;return current;
    },signal,false,account);for(const [id,c]of this.remoteChallenges)if(c.account===account)this.remoteChallenges.delete(id);for(const s of this.byId.values())if(s.remoteCredential&&s.account===account)this.endBundle(s,'revoked');
  }
  async revokeRemoteCredential(ticket:IdentityTicket,id:string,signal?:AbortSignal,account?:ContentPrincipal){
    await this.remoteChange(ticket,'revoke credential',id,current=>{const c=this.remoteEnvelope(current,account).credentials.find(k=>k.id===id);if(!c)throw new IdentityRefusal('Credential unavailable.');c.state='revoked';c.revision++;return current;},signal,false,account);
  }
  async recoverRemoteCredentials(ticket:IdentityTicket,signal?:AbortSignal,account?:ContentPrincipal){
    await this.remoteChange(ticket,'recover lost credentials','all Personal credentials',current=>{
      const r=this.remoteEnvelope(current,account);for(const c of r.credentials){c.state='revoked';c.revision++;}for(const i of r.invitations)i.state='revoked';current.accounts.find(a=>a.id===account)!.revision++;return current;
    },signal,false,account);for(const [id,c]of this.remoteChallenges)if(c.account===account)this.remoteChallenges.delete(id);for(const s of this.byId.values())if(s.remoteCredential&&s.account===account)this.endBundle(s,'revoked');
  }
  beginRemoteAuthentication(credentialId:string|undefined,browserKey:string){
    this.chargeRemoteOptions(browserKey);let account:ContentPrincipal|undefined;
    if(credentialId!==undefined){const matches=this.remoteAccounts().filter(a=>a.remote.credentials.some(c=>isPasskeyCredential(c)&&c.id===credentialId&&c.state==='active'));if(matches.length!==1)throw new IdentityRefusal('Sign-in unavailable.');account=matches[0].account;this.remoteEffective(account);}
    return this.createRemoteChallenge('login',browserKey,account,credentialId);
  }
  async finishRemoteAuthentication(id:string,response:AuthenticationResponseJSON){
    const c=this.consumeRemoteChallenge(id,'login'),matches=this.remoteAccounts().filter(a=>a.remote.credentials.some(k=>k.id===(c.credentialId??response.id)));
    if(matches.length!==1||c.credentialId!==undefined&&response.id!==c.credentialId)throw new IdentityRefusal('Sign-in unavailable.');
    const account=matches[0].account,r=this.remoteEffective(account),credential=r.credentials.find(k=>k.id===response.id);
    if(!credential||!isPasskeyCredential(credential)||credential.state!=='active'||c.account!==undefined&&c.account!==account)throw new IdentityRefusal('Sign-in unavailable.');
    // Discoverable credential selects its canonical owner before asynchronous crypto, never a client identity.
    if(c.account===undefined){c.account=account;c.revision=r.revision;c.accountRevision=this.account(account)!.revision;}
    this.checkRemoteChallenge(c);let result:Awaited<ReturnType<typeof verifyPersonalAuthentication>>;
    try{result=await verifyPersonalAuthentication(response,c.challenge,credential,this.privateAuthority);}catch{await this.recordRemoteRefusal(account);throw new IdentityRefusal('Sign-in unavailable.');}
    await this.mutate(current=>{
      this.checkRemoteChallenge(c);const next=structuredClone(current),remote=this.remoteEnvelope(next,account),key=remote.credentials.find(k=>k.id===credential.id)!;
      if(!isPasskeyCredential(key)||key.state!=='active'||key.revision!==credential.revision)throw new IdentityRefusal('Credential changed.');key.counter=result.counter;key.backedUp=result.backedUp;remote.revision++;next.revision++;return next;
    });
    const epoch=this.store!.epoch,revision=this.remoteEnvelope(this.store!,account).revision,accountRevision=this.account(account)!.revision;
    return this.issue('Personal browser',account,false,()=>{
      const r=this.remoteEffective(account),key=r.credentials.find(k=>k.id===credential.id);
      return r.revision===revision&&this.store!.storeId===c.storeId&&this.store!.epoch===epoch&&key?.state==='active'&&key.revision===credential.revision&&this.account(account)!.revision===accountRevision&&this.remoteClock<c.expiresAt&&performance.now()<c.deadline;
    },c.browserKey,undefined,{id:credential.id,revision:credential.revision,accountRevision});
  }

  /** Inactive P3 owner methods. Only constructor composition can recognize ingress; no production caller exists. */
  private deviceIngress(handle:unknown,deletionStatus=false){
    const ready=()=>{
      if(!deletionStatus){this.remoteBase();return;}
      // A locally latched eraser may still report a checked, durable pending receipt.
      if(this.stateValue!=='ready'||this.restorePending||!this.options.remotePreview||!this.store?.remote||this.closing)throw new SelfDeleteError('ready');
      this.options.assertRemoteScope?.();this.remoteClock=Math.max(this.remoteClock,this.now());
    };
    ready();if(!this.deviceService||!this.deviceAuthorize)throw new IdentityRefusal('Device access unavailable.');
    const proof=this.deviceAuthorize(handle);if(!proof||typeof proof.valid!=='function')throw new IdentityRefusal('Device access unavailable.');
    const valid=proof.valid.bind(proof),peer=devicePeer({stableId:proof.stableId,nodeKey:proof.nodeKey,tag:proof.tag},this.deviceService.serverId);
    const binding=Object.freeze({...this.deviceService,...peer});
    const check=()=>{ready();if(!valid())throw new IdentityRefusal('Device access changed.');};check();
    // better-chats-1: the same checks minus this one connection being open (link generation and resource only).
    const linkValid=typeof proof.linkValid==='function'?proof.linkValid.bind(proof):undefined;
    const checkLink=linkValid?()=>{ready();if(!linkValid())throw new IdentityRefusal('Device access changed.');}:undefined;
    return {binding,check,checkLink};
  }
  /** Public construction metadata only; never an admission token or a legacy origin update. */
  get deviceServiceDescriptor(){return this.deviceService??null;}
  resolveDeviceEnrollment(handle:unknown,credentialId:string,proofKey:string):{kind:'bound';status:'pending'|'approved'|'declined'|'expired'}|{kind:'unbound'|'unavailable'} {
    if(this.remoteIdentityTransient(undefined))return {kind:'unavailable'};
    try{const ingress=this.deviceIngress(handle);browserPublicKey(proofKey);let hit:{account:ContentPrincipal;key:RemoteIdentityStore['credentials'][number]}|undefined;
      for(const {account,remote}of this.remoteAccounts())for(const key of remote.credentials)if(key.id===credentialId&&!hit)hit={account,key};
      if(!hit||!isDeviceCredential(hit.key)||hit.key.proofKey!==proofKey||!sameDeviceBinding(hit.key,ingress.binding))return {kind:'unbound'};
      if(this.remoteChanging.has(hit.account))return {kind:'unavailable'};const status=this.remoteRequestStatus(credentialId);ingress.check();return status?{kind:'bound',status}:{kind:'unavailable'};
    }catch{return {kind:'unbound'};}
  }
  /** P3 error projection is lane/peer scoped and read-only; unknown session never means unknown device key. */
  deviceSessionState(handle:unknown,token:string|undefined):'live'|'ended'|'unbound'|'unavailable'{
    if(this.remoteIdentityTransient(token))return 'unavailable';
    try{const ingress=this.deviceIngress(handle);if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))return 'unbound';
      const session=this.sessions.get(hash(token));if(!session)return 'ended';if(!session.deviceKeyBinding||!sameDeviceBinding(session.deviceKeyBinding,ingress.binding))return 'unbound';return this.live(session,false)?'live':'ended';
    }catch{return 'unbound';}
  }
  deviceProofRefusal(handle:unknown,token:string|undefined,encoded:string|undefined,request:BrowserRequest):'clock'|'proof'|null {
    return this.deviceSessionState(handle,token)==='live'?this.remoteProofRefusal(token,encoded,request):null;
  }
  private deviceBootstrap(handle:unknown,target:'/enroll/begin'|'/login/begin',body:string,proof:unknown){
    const ingress=this.deviceIngress(handle);
    // Charge the existing options budget before signature work, never a client-supplied source address.
    if(!proof||typeof proof!=='object'||typeof (proof as DeviceBootstrap).browserKey!=='string')throw new IdentityRefusal('Device request unavailable.');
    const proofKey=deviceRawKey((proof as DeviceBootstrap).browserKey);this.chargeRemoteOptions(proofKey);
    const p=verifyDeviceBootstrap(this.deviceService!,target,body,proof,this.remoteClock),key=hash(proofKey)+':'+p.nonce;
    for(const [nonce,until]of this.deviceNonces)if(until<this.remoteClock)this.deviceNonces.delete(nonce);
    if(this.deviceNonces.has(key)||this.deviceNonces.size>=8192)throw new IdentityRefusal('Device request unavailable.');
    this.deviceNonces.set(key,this.remoteClock+60000);return {...ingress,proofKey};
  }
  private checkDeviceChallenge(c:DeviceChallenge){
    this.remoteBase();const r=this.remoteEffective(c.account,c.kind==='enroll');
    if(c.storeId!==this.store!.storeId||c.epoch!==this.store!.epoch||c.generation!==this.store!.authRun.generation||c.remoteRevision!==r.revision||c.accountRevision!==this.account(c.account)!.revision||this.remoteClock>=c.expiresAt||performance.now()>=c.deadline)throw new IdentityRefusal('Device request changed.');
    if(c.kind==='enroll'){
      const i=r.invitations.find(i=>i.id===c.invitationId);
      if(!i||!isDeviceInvitation(i)||i.state!=='spent'||!i.claim||i.claim.ceremonyId!==c.id||i.claim.credentialId!==c.credentialId||i.claim.challenge!==c.challenge||i.claim.proofKey!==c.proofKey||i.accountRevision!==c.accountRevision||i.epoch!==c.epoch||i.generation!==c.generation||!sameDeviceBinding({...i,...i.claim},c.binding))throw new IdentityRefusal('Device invitation changed.');
      this.deviceEnrollmentEligible(c.account,i);
      if(c.mobileIntent?!isMobileClaim(i.claim)||mobileEnrollmentReadBack(i.claim.enrollmentIntent)!==mobileEnrollmentReadBack(c.mobileIntent):isMobileClaim(i.claim))throw new IdentityRefusal('Device invitation changed.');
    }
  }
  private deviceEnrollmentEligible(account:ContentPrincipal,i:DeviceInvitation){
    const r=this.remoteEffective(account,true),row=this.account(account)!;
    if(i.policy==='p3-new-person-v1'?(row.lifecycle!=='pending-confirmation'||r.credentials.some(c=>c.state==='active')||this.store!.roles?.some(v=>v.id===account&&v.super)):row.lifecycle!=='active')throw new DeviceInvitationRefusal();
  }
  private deviceChallengeRoom(proofKey:string){
    for(const [id,c]of this.deviceChallenges)if(c.expiresAt<=this.remoteClock||c.deadline<=performance.now())this.deviceChallenges.delete(id);
    for(const [id,c]of this.remoteChallenges)if(c.expiresAt<=this.remoteClock||c.deadline<=performance.now())this.remoteChallenges.delete(id);
    for(const [id,c]of this.approvalChallenges)if(c.intent.expiresAt<=this.remoteClock||c.deadline<=performance.now())this.approvalChallenges.delete(id);
    if(this.remoteChallenges.size+this.deviceChallenges.size+this.approvalChallenges.size>=128||[...this.remoteChallenges.values()].filter(c=>c.browserKey===proofKey).length+[...this.deviceChallenges.values()].filter(c=>c.proofKey===proofKey).length+[...this.approvalChallenges.values()].filter(c=>c.proofKey===proofKey).length>=8)throw new IdentityRefusal('Sign-in busy.');
  }
  /** Read-only cleanup projection. Existing receipts, not browser state, own key IDs.
   * Replayed exact-ID DELETE is safe after restart; no account/node is deleted. */
  /** ios1112 4(b) / CR MED-1: keys this process already revoked (operationId:keyId). Memory only, never persisted. */
  private readonly revokedInvitationKeys=new Set<string>();
  // A confirmed exact DELETE is stronger evidence than an already absent key.
  private readonly confirmedInvitationKeys=new Set<string>();
  private readonly invitationKeyRevoked=(r:MobileInvitationRecord)=>r.keyId!==null&&this.revokedInvitationKeys.has(r.operationId+':'+r.keyId);
  invitationKeyCleanupCandidates(): {id:string;revoke:()=>Promise<boolean>}[] {
    this.remoteBase();
    if(this.mobileInvitationBusy||this.p3ConfigurationBusy||this.managementChanging||this.closing)return [];
    const provider=this.options.invitationProvider?.();if(!provider)return [];
    provider.check();
    const matchesProvider=(r:MobileInvitationRecord)=>isDeepStrictEqual(r.binding,provider.binding)||!!(r.keyId&&provider.revocationAuthorized?.({operationId:r.operationId,keyId:r.keyId,binding:r.binding}));
    const eligible=(r:MobileInvitationRecord)=>{
      // The local clock can invalidate a claim, but it cannot establish whether the provider still has its key.
      if(!r.keyId||r.cleanup==='revoked'||this.invitationKeyRevoked(r)||this.mobileInvitationOwners.has(r.operationId)||!matchesProvider(r))return false;
      if(r.stage!=='prepared')return true; // interrupted, unowned creation
      const row=this.store!.accounts.find(a=>a.id===r.targetId);
      const invite=row&&'remote' in row?row.remote.invitations.find(i=>i.id===r.invitationId):undefined;
      return !invite||invite.state!=='prepared'||invite.expiresAt<=this.remoteClock||invite.epoch!==this.store!.epoch||invite.generation!==this.store!.authRun.generation||invite.accountRevision!==row!.revision||row!.lifecycle!=='pending-confirmation';
    };
    return (this.store!.mobileInvitations??[]).filter(eligible).map(r=>({id:r.operationId+':'+r.keyId,revoke:async()=>{
      this.remoteBase();provider.check();
      const current=this.store!.mobileInvitations?.find(v=>v.operationId===r.operationId);
      if(this.closing||this.mobileInvitationBusy||this.p3ConfigurationBusy||this.managementChanging||!current||current.keyId!==r.keyId||!eligible(current)||!isDeepStrictEqual(this.options.invitationProvider?.()?.binding,provider.binding))return false;
      // ios1112 4(b): every automatic revocation of a failed/cancelled invite's key is logged. CR MED-1 (v3): the outcome
      // is kept in memory only (this process skips the key afterwards). Nothing is written through the latching identity
      // writer, so a store write failure can never latch Identity here. After a restart the exact-ID DELETE runs once more
      // (idempotent), which is the base behaviour.
      let ok:boolean,confirmed=false;
      try{ok=await provider.revoke(r.keyId!,()=>{confirmed=true;});}catch(error){logIdentityFailure('invite-key-revoke-failed',error,`stage=${current.stage}`);throw error;}
      if(ok)this.revokedInvitationKeys.add(r.operationId+':'+r.keyId);
      if(ok&&confirmed)this.confirmedInvitationKeys.add(r.operationId+':'+r.keyId);
      console.error(inviteKeyRevokeLine(ok?'revoked':'not-revoked',current.stage,'memory'));
      return ok;
    }}));
  }
  /** 205 S8-c (gate §4.6): Add iPhone mint keys, with the same guards, provider match and memory-only outcome as above.
   * The exact-ID DELETE runs once the add-device invitation is no longer prepared and live; a 404 counts. */
  private readonly deviceMintKeyRevoked=(r:DeviceKeyMintRecord)=>r.keyId!==null&&this.revokedInvitationKeys.has(r.operationId+':'+r.keyId);
  deviceKeyMintCleanupCandidates(): {id:string;revoke:()=>Promise<boolean>}[] {
    this.remoteBase();
    if(this.mobileInvitationBusy||this.p3ConfigurationBusy||this.managementChanging||this.closing)return [];
    const provider=this.options.invitationProvider?.();if(!provider)return [];
    provider.check();
    const matchesProvider=(r:DeviceKeyMintRecord)=>isDeepStrictEqual(r.binding,provider.binding)||!!(r.keyId&&provider.revocationAuthorized?.({operationId:r.operationId,keyId:r.keyId,binding:r.binding}));
    const eligible=(r:DeviceKeyMintRecord)=>{
      if(!r.keyId||r.cleanup==='revoked'||this.deviceMintKeyRevoked(r)||this.deviceMintOwners.has(r.operationId)||!matchesProvider(r))return false;
      if(r.stage!=='prepared')return true; // interrupted, unowned mint
      const row=this.store!.accounts.find(a=>a.id===r.targetId);
      const invite=row&&'remote' in row?row.remote.invitations.find(i=>i.id===r.invitationId):undefined;
      return !invite||!isDeviceInvitation(invite)||invite.state!=='prepared'||invite.expiresAt<=this.remoteClock||invite.epoch!==this.store!.epoch||invite.generation!==this.store!.authRun.generation||invite.accountRevision!==row!.revision||row!.lifecycle!=='active';
    };
    return (this.store!.deviceKeyMints??[]).filter(eligible).map(r=>({id:r.operationId+':'+r.keyId,revoke:async()=>{
      this.remoteBase();provider.check();
      const current=this.store!.deviceKeyMints?.find(v=>v.operationId===r.operationId);
      if(this.closing||this.mobileInvitationBusy||this.p3ConfigurationBusy||this.managementChanging||!current||current.keyId!==r.keyId||!eligible(current)||!isDeepStrictEqual(this.options.invitationProvider?.()?.binding,provider.binding))return false;
      let ok:boolean,confirmed=false;
      try{ok=await provider.revoke(r.keyId!,()=>{confirmed=true;});}catch(error){logIdentityFailure('device-mint-key-revoke-failed',error,`stage=${current.stage}`);throw error;}
      if(ok)this.revokedInvitationKeys.add(r.operationId+':'+r.keyId);
      if(ok&&confirmed)this.confirmedInvitationKeys.add(r.operationId+':'+r.keyId);
      console.error(inviteKeyRevokeLine(ok?'revoked':'not-revoked',current.stage,'memory'));
      return ok;
    }}));
  }
  private mobileInvitationActor(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown,host=false):InvitationActor{
    if(this.latchReason)throw new MobileManagementError('MOBILE_UNKNOWN');
    try{this.assertManagementBinding(binding);this.remoteBase();
      if(host){this.hostUsersTicket(ticket);return {kind:'host',sessionId:ticket.session.id};}
      const proof=identityManagementProof(ticket),ingress=this.deviceIngress(handle),accountId=ticket.session.account,credential=ticket.session.remoteCredential;
      if(!this.mayInviteFromPhone(ticket)||!proof.grants.includes('users.invite')||!isRegisteredPrincipal(accountId)||!credential||!ticket.session.deviceKeyBinding||!sameDeviceBinding(ticket.session.deviceKeyBinding,ingress.binding)||this.inflight.get(ticket.id)!==ticket.session||!ticket.valid())throw Error('actor');
      const row=this.account(accountId)!,roles=personRoles(this.store,accountId)!,key=this.remoteEffective(accountId).credentials.find(k=>k.id===credential.id);
      if(!key||!isDeviceCredential(key)||key.state!=='active'||key.revision!==credential.revision)throw Error('key');
      ingress.check();return {kind:'phone',accountId,accountRevision:row.revision,sessionId:ticket.session.id,credentialId:key.id,credentialRevision:key.revision,grantRevision:proof.grantRevision,rolesRevision:roles.revision,peer:{stableId:ingress.binding.stableId,nodeKey:ingress.binding.nodeKey,tag:ingress.binding.tag}};
    }catch(error){throw error instanceof MobileManagementError?error:new MobileManagementError('MOBILE_NOT_PERMITTED');}
  }
  private invitationHistory(record:MobileInvitationRecord,actor:InvitationActor,binding:RequiredRootBinding){
    return invitationActorKey(record.actor)===invitationActorKey(actor)&&record.binding.storeId===this.store!.storeId&&record.epoch===this.store!.epoch&&record.binding.serverId===this.deviceService?.serverId&&record.binding.origin===this.deviceService?.origin&&record.binding.configurationSha256===hash(readFileSync(path.join(binding.selection.configurationDirectory,'config.json'),'utf8'))&&(actor.kind!=='phone'||record.actor.kind==='phone'&&isDeepStrictEqual(record.actor.peer,actor.peer));
  }
  mobileInvitationStatus(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown,raw:Buffer):MobileInviteData{
    const actor=this.mobileInvitationActor(ticket,binding,handle);let input;
    try{input=parseMobileRequest('/users/phone-invitations/status',raw);}catch{throw new MobileManagementError('MOBILE_INVALID');}
    const record=this.store!.mobileInvitations?.find(r=>r.request.requestId===input.requestId&&invitationActorKey(r.actor)===invitationActorKey(actor));
    return mobileInvitationData(input.requestId,this.remoteClock,record&&this.invitationHistory(record,actor,binding)?record:undefined,!!record&&this.mobileInvitationOwners.has(record.operationId));
  }
  hostMobileInvitationStatus(ticket:IdentityTicket,binding:RequiredRootBinding,raw:Buffer):MobileInviteData{
    const actor=this.mobileInvitationActor(ticket,binding,undefined,true);let input;
    try{input=parseMobileRequest('/users/phone-invitations/status',raw);}catch{throw new MobileManagementError('MOBILE_INVALID');}
    const record=this.store!.mobileInvitations?.find(r=>r.request.requestId===input.requestId&&invitationActorKey(r.actor)===invitationActorKey(actor));
    return mobileInvitationData(input.requestId,this.remoteClock,record&&this.invitationHistory(record,actor,binding)?record:undefined,!!record&&this.mobileInvitationOwners.has(record.operationId));
  }
  mobileCapabilities(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown):MobileCapabilities{
    let invite:MobileCapabilities['invite']='not-permitted',approve:MobileCapabilities['approve']='not-permitted';
    try{this.mobileInvitationActor(ticket,binding,handle);invite='provider-unavailable';const provider=this.options.assertRemoteScope&&!this.options.assertRemotePublicationScope?null:this.options.invitationProvider?.();if(provider){provider.check();if(provider.binding.storeId===this.store!.storeId&&provider.binding.serverId===this.deviceService?.serverId&&provider.binding.origin===this.deviceService.origin)invite=this.mobileInvitationBusy||this.p3ConfigurationBusy||!this.phoneLinkStatus()?'temporarily-unavailable':'ready';}}catch(error){if(error instanceof MobileManagementError&&error.code==='MOBILE_UNKNOWN')invite='temporarily-unavailable';}
    try{this.mobileApprovalActor(ticket,binding,handle);approve='ready';}catch(error){if(error instanceof MobileManagementError)approve=error.code==='MOBILE_APPROVAL_KEY_UNAVAILABLE'?'approval-key-unavailable':error.code==='MOBILE_UNKNOWN'?'temporarily-unavailable':'not-permitted';}
    return {version:1,contract:P3_MOBILE_CONTRACT,invite,approve};
  }
  /** The native consumer has its own issued host actor; it never pretends to be a privileged phone. */
  async hostCreateMobileInvitation(ticket:IdentityTicket,binding:RequiredRootBinding,raw:Buffer,signal?:AbortSignal){
    try{return await this.hostCreateMobileInvitationEntry(ticket,binding,raw,signal);}catch(error){logIdentityFailure('phone-invite-refused',error,'actor=host');throw error;}
  }
  private async hostCreateMobileInvitationEntry(ticket:IdentityTicket,binding:RequiredRootBinding,raw:Buffer,signal?:AbortSignal){
    this.mobileInvitationActor(ticket,binding,undefined,true);
    let input:MobileInviteCreate;try{input=Object.freeze(parseMobileRequest('/users/phone-invitations',raw));}catch{throw new MobileManagementError('MOBILE_INVALID');}
    // Existing exact replay is a read, so it needs no new native confirmation.
    if(!this.store!.mobileInvitations?.some(r=>r.actor.kind==='host'&&r.actor.sessionId===ticket.session.id&&r.request.requestId===input.requestId))await this.hostConfirm(ticket,'new person: invite',signal);
    return this.createMobileInvitationCore(ticket,binding,undefined,input,signal,true);
  }
  async createMobileInvitation(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown,raw:Buffer,signal?:AbortSignal):Promise<MobileInviteData>{
    try{return await this.createMobileInvitationEntry(ticket,binding,handle,raw,signal);}catch(error){logIdentityFailure('phone-invite-refused',error,'actor=phone');throw error;}
  }
  private async createMobileInvitationEntry(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown,raw:Buffer,signal?:AbortSignal):Promise<MobileInviteData>{
    this.mobileInvitationActor(ticket,binding,handle);let input:MobileInviteCreate;
    try{input=Object.freeze(parseMobileRequest('/users/phone-invitations',raw));}catch{throw new MobileManagementError('MOBILE_INVALID');}
    return this.createMobileInvitationCore(ticket,binding,handle,input,signal,false);
  }
  private async createMobileInvitationCore(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown,input:MobileInviteCreate,signal:AbortSignal|undefined,host:boolean):Promise<MobileInviteData>{
    const actor=this.mobileInvitationActor(ticket,binding,handle,host);
    const requestHash=mobileRequestHash(input),old=this.store!.mobileInvitations?.find(r=>r.request.requestId===input.requestId&&invitationActorKey(r.actor)===invitationActorKey(actor));
    if(old){if(old.requestHash!==requestHash||!this.invitationHistory(old,actor,binding))throw new MobileManagementError('MOBILE_STALE');return mobileInvitationData(input.requestId,this.remoteClock,old,this.mobileInvitationOwners.has(old.operationId));}
    if(this.mobileInvitationBusy||this.p3ConfigurationBusy)throw new MobileManagementError('MOBILE_BUSY');
    if(this.options.assertRemoteScope&&!this.options.assertRemotePublicationScope)throw new MobileManagementError('MOBILE_PROVIDER_UNAVAILABLE');
    let provider:InvitationProvider|null;try{provider=this.options.invitationProvider?.()??null;provider?.check();}catch{provider=null;}
    if(!provider)throw new MobileManagementError('MOBILE_PROVIDER_UNAVAILABLE');
    // M5: refuse before any reservation or key mint while the phone link is not READY.
    this.assertPhoneLinkReady();
    const captured=provider,epoch=this.store!.epoch,generation=this.store!.authRun.generation,root=path.dirname(this.options.directory!),operationId=randomUUID();
    const settlement=()=>{this.issuanceReady();this.assertManagementBinding(binding);captured.check();if(this.store!.storeId!==captured.binding.storeId||this.store!.epoch!==epoch||this.store!.authRun.generation!==generation||this.deviceService?.serverId!==captured.binding.serverId||this.deviceService.origin!==captured.binding.origin||hash(readFileSync(path.join(binding.selection.configurationDirectory,'config.json'),'utf8'))!==captured.binding.configurationSha256)throw new MobileManagementError('MOBILE_UNKNOWN');};
    // M5: every later step (mint check, publication, final delivery) re-checks READY outside the publication hooks (see 69167 below); loss after mint is settled by the catch/cleanup owner.
    // 69167: the registered publisher runs its guard inside the writer's publication hooks, where any throw latches the
    // writer. Volatile phone-link readiness is therefore NOT part of that guard; it is re-checked at the frontiers
    // outside the hooks (mint, post-publication, final delivery build), where a loss is a clean refusal that the
    // catch below settles: committed person, delivery refused, exact minted key revoked, no latch.
    // Audit F2: request liveness (a phone disconnect, or the listener's 12 s deadline: both abort `signal`) is NOT authority.
    // Inside the publication hooks a throw latches the writer, so the in-hook guards check only authority; liveness is
    // checked before the writer turn and again right after it, where a loss is the clean committed-person settlement below.
    const provisioningAuthority=()=>{settlement();if(!isDeepStrictEqual(actor,this.mobileInvitationActor(ticket,binding,handle,host)))throw new MobileManagementError('MOBILE_NOT_PERMITTED');};
    const live=()=>{if(signal?.aborted)throw new MobileManagementError('MOBILE_NOT_PERMITTED');};
    const authority=()=>{provisioningAuthority();live();this.assertPhoneLinkReady();};
    // Only the registered publisher consumes this guard while its own marker intentionally fences ordinary readers.
    // It retains the original ticket/session and constructor-owned peer proof without recursive layout admission.
    // Audit F2 (phone path): the fence that may run inside the publication hooks checks only durable authority -- selected
    // root/configuration custody, provider binding, store/epoch/generation, and the actor's durable account, role, grant and
    // credential revisions. Request liveness (ticket, session, inflight, the P3 peer proof whose socket a disconnect or the
    // 12 s deadline destroys) is checked by publicationAuthority/authority before and after the writer turn only.
    const actorFence=()=>{
      if(actor.kind==='host')return;
      if(!isRegisteredPrincipal(actor.accountId))throw new MobileManagementError('MOBILE_NOT_PERMITTED');
      const account=this.account(actor.accountId),roles=personRoles(this.store,actor.accountId),key=account&&this.remoteEnvelope(this.store!,actor.accountId).credentials.find(k=>k.id===actor.credentialId);
      if(account?.revision!==actor.accountRevision||roles?.revision!==actor.rolesRevision||roles.revision!==actor.grantRevision||!key||!isDeviceCredential(key)||key.state!=='active'||key.revision!==actor.credentialRevision)throw new MobileManagementError('MOBILE_NOT_PERMITTED');
    };
    const hookAuthority=()=>{settlement();actorFence();};
    const publicationFence=()=>{
      this.issuanceReady();this.options.assertRemotePublicationScope?.();binding.assertRoot(root);
      const file=path.join(binding.selection.configurationDirectory,'config.json'),raw=readFileSync(file,'utf8'),config=JSON.parse(raw);
      if(binding.selection.root!==root||config.dataRoot!==root||config.layoutVersion!==2)throw new MobileManagementError('MOBILE_UNKNOWN');
      binding.assertConfigurationCustody(file,raw);captured.check();
      if(this.store!.recovery||this.account(STUDIO_ID)?.hold||this.store!.storeId!==captured.binding.storeId||this.store!.epoch!==epoch||this.store!.authRun.generation!==generation||this.deviceService?.serverId!==captured.binding.serverId||this.deviceService.origin!==captured.binding.origin||hash(raw)!==captured.binding.configurationSha256)throw new MobileManagementError('MOBILE_NOT_PERMITTED');
    };
    const publicationAuthority=()=>{
      publicationFence();
      actorFence();
      if(actor.kind==='host'){this.hostUsersTicket(ticket);return;}
      const session=ticket.session,proof=this.deviceAuthorize?.(handle);
      if(this.inflight.get(ticket.id)!==session||!this.live(session as Session)||session.id!==actor.sessionId||session.context!=='personal'||session.audience!=='private-personal'||session.account!==actor.accountId||session.principal!==actor.accountId||!this.mayInviteFromPhone(ticket)||session.remoteCredential?.id!==actor.credentialId||session.remoteCredential.revision!==actor.credentialRevision||!proof||!proof.valid())throw new MobileManagementError('MOBILE_NOT_PERMITTED');
      const peer=devicePeer({stableId:proof.stableId,nodeKey:proof.nodeKey,tag:proof.tag},captured.binding.serverId);
      if(!isDeepStrictEqual(peer,actor.peer)||!session.deviceKeyBinding||!sameDeviceBinding(session.deviceKeyBinding,{...this.deviceService!,...peer}))throw new MobileManagementError('MOBILE_NOT_PERMITTED');
    };
    const update=async(change:(r:MobileInvitationRecord)=>void)=>this.mutate(current=>{settlement();const next=structuredClone(current),r=next.mobileInvitations?.find(r=>r.operationId===operationId);if(!r)throw new MobileManagementError('MOBILE_UNKNOWN');change(r);next.revision++;return next;});
    const record=()=>this.store!.mobileInvitations?.find(r=>r.operationId===operationId);
    let admitted=false,key:InvitationKeyResult|undefined,prepared=false;
    this.mobileInvitationBusy=true;
    try{
      await this.mutate(current=>{authority();if(this.now()<this.remoteClock)throw new MobileManagementError('MOBILE_UNKNOWN');if(!mobileRequestTimeValid(input.requestId,this.remoteClock))throw new MobileManagementError('MOBILE_EXPIRED');if(current.revision!==input.expectedRevision||actor.kind==='phone'&&input.grantRevision!==actor.grantRevision)throw new MobileManagementError('MOBILE_STALE');
        const rows=current.mobileInvitations??[],unresolved=rows.filter(r=>!invitationTerminal(r)).length,terminal=rows.length-unresolved;
        if(unresolved>=MOBILE_INVITATION_LIMITS.unresolved||terminal>=MOBILE_INVITATION_LIMITS.terminal||Buffer.byteLength(JSON.stringify(rows))+MOBILE_INVITATION_LIMITS.completionBytes>MOBILE_INVITATION_LIMITS.bytes||Buffer.byteLength(serialize(current))+MOBILE_INVITATION_LIMITS.completionBytes>REGISTERED_LIMITS.identityBytes||current.accounts.length>=REGISTERED_LIMITS.accounts)throw new MobileManagementError('MOBILE_BUSY');assertInviteCapacity(current,this.remoteClock);
        const r:MobileInvitationRecord={version:1,operationId,request:input,requestHash,actor,binding:{...captured.binding},epoch,generation,admittedAt:this.remoteClock,stage:'reserved',reason:'none',keyId:null,keyUntil:null,targetId:null,invitationId:null,expiresAt:null,cleanup:'none'};
        const next=structuredClone(current);next.mobileInvitations=[...rows,r];next.revision++;this.mobileInvitationOwners.add(operationId);admitted=true;return next;
      });
      await update(r=>{authority();r.stage='issuing';});
      key=await captured.issue(authority,signal);
      if(key.state==='not-issued'){await update(r=>{r.stage='not-created';r.reason='provider-unavailable';});console.error(inviteSettledLine(record()));return mobileInvitationData(input.requestId,this.remoteClock,record());}
      await update(r=>{r.keyId=key!.state==='not-issued'?null:key!.keyId;r.keyUntil=key!.state==='not-issued'?null:key!.keyUntil;r.stage=key!.state==='issued'?'key-issued':'unknown';r.reason=key!.state==='issued'?'none':'provider-uncertain';});
      if(key.state!=='issued')throw new MobileManagementError('MOBILE_UNKNOWN');
      authority();publicationAuthority();const issued=key;
      const {withPersonalCapture}=await import('./personalContentQueue.js');
      await withPersonalCapture(root,async()=>{
        let plan:Awaited<ReturnType<typeof import('./registeredProvisioning.js').prepareRegisteredProvision>>;
        await this.mutate(async current=>{authority();const r=current.mobileInvitations!.find(r=>r.operationId===operationId);if(r?.stage!=='key-issued')throw new MobileManagementError('MOBILE_STALE');const {prepareRegisteredProvision}=await import('./registeredProvisioning.js');plan=await prepareRegisteredProvision(root,binding,current,input.displayName,hookAuthority,this.iso(),ticket.session.principal,{mobileInvitationOperationId:operationId,assertPublication:publicationFence});return plan.next;},{before:()=>plan.publish(),after:bytes=>plan.finish(bytes)});
      });
      authority();const id=randomBytes(16).toString('base64url'),claim=randomBytes(32).toString('base64url');let delivery:MobileInviteData['delivery']=null;
      await this.mutate(current=>{authority();const next=structuredClone(current),r=next.mobileInvitations!.find(r=>r.operationId===operationId)!;
        if(r.stage!=='person-created'||!isRegisteredPrincipal(r.targetId))throw new MobileManagementError('MOBILE_STALE');const row=next.accounts.find(a=>a.id===r.targetId) as RegisteredAccount;
        if(row.lifecycle!=='pending-confirmation'||row.hold||row.remote.credentials.length||row.remote.invitations.length||personRoles(next,row.id)?.super)throw new MobileManagementError('MOBILE_STALE');assertInviteCapacity(current,this.remoteClock);
        const expiresAt=Math.min(this.remoteClock+300000,issued.keyUntil);if(expiresAt<=this.remoteClock)throw new MobileManagementError('MOBILE_EXPIRED');
        const sealed=sealP3Invitation({v:1,kind:'new-person',serverId:captured.binding.serverId,origin:captured.binding.origin,caPin:captured.binding.caPin,authKey:issued.key,claim,inviteId:id,claimUntil:expiresAt,keyUntil:issued.keyUntil});
        row.remote.version=5;row.remote.revision++;row.remote.invitations.push({policy:'p3-new-person-v1',id,secretHash:hash(claim),state:'prepared',expiresAt,epoch,accountRevision:row.revision,generation,serverId:captured.binding.serverId,origin:captured.binding.origin,claim:null});
        Object.assign(r,{stage:'prepared',invitationId:id,expiresAt});next.revision++;delivery={...sealed,keyUntil:issued.keyUntil};return next;
      });prepared=true;authority();return {...mobileInvitationData(input.requestId,this.remoteClock,record()),reason:'none',delivery};
    }catch(error){
      if(!admitted){logIdentityFailure('phone-invite-refused',error,'stage=admission');throw markLogged(error instanceof MobileManagementError?error:new MobileManagementError('MOBILE_UNKNOWN'));}
      logIdentityFailure('phone-invite-failed',error,`stage=${record()?.stage??'none'} latched=${this.latchReason?'yes':'no'}`);
      // A durable prepared package may already have been delivered: never revoke it on response loss.
      if(prepared||record()?.stage==='prepared'||this.latchReason)throw markLogged(new MobileManagementError('MOBILE_UNKNOWN'));
      const known=key&&key.state!=='not-issued'?key.keyId:null;
      try{settlement();let revoked=false;if(known)revoked=await captured.revoke(known);settlement();
        await update(r=>{if(known){r.keyId=known;r.keyUntil=key&&key.state!=='not-issued'?key.keyUntil:null;r.cleanup=revoked?'revoked':'unknown';}
          const noIssuedKey=key?.state==='not-issued'||!key&&r.stage==='reserved';r.stage=revoked||noIssuedKey?r.targetId?'person-created':'not-created':'unknown';r.reason=error instanceof MobileManagementError&&error.code==='MOBILE_NOT_PERMITTED'?'permission-changed':known&&!revoked?'provider-uncertain':error instanceof MobileManagementError&&error.code==='MOBILE_P3_NOT_READY'&&r.targetId?'delivery-unavailable':'publication-uncertain';});
        console.error(inviteSettledLine(record()));
      }catch(settleError){logIdentityFailure('phone-invite-settle-failed',settleError,`stage=${record()?.stage??'none'} latched=${this.latchReason?'yes':'no'}`);throw markLogged(new MobileManagementError('MOBILE_UNKNOWN'));}
      // Settlement may outlive the actor. Its result must not disclose data to a revoked caller. Audit A5: the settlement
      // above is durable and already logged (invite-settled); a gone caller here is not a settle failure, so say so.
      try{this.mobileInvitationActor(ticket,binding,handle,host);}
      catch(actorError){logIdentityFailure('phone-invite-settled-caller-gone',actorError,`stage=${record()?.stage??'none'} cleanup=${record()?.cleanup??'none'} reply=MOBILE_UNKNOWN`);throw markLogged(new MobileManagementError('MOBILE_UNKNOWN'));}
      return mobileInvitationData(input.requestId,this.remoteClock,record());
    }finally{this.mobileInvitationOwners.delete(operationId);this.mobileInvitationBusy=false;}
  }
  /** M5: the phone link READY state (child frame only). Ungated when the composition supplies no phone link. */
  phoneLinkStatus():boolean{if(!this.options.phoneLinkStatus)return this.phoneLinkReady();try{return this.options.phoneLinkStatus()===true;}catch{return false;}}
  phoneLinkReady():boolean{try{return this.options.phoneLinkReady?this.options.phoneLinkReady()===true:true;}catch{return false;}}
  private assertPhoneLinkReady(){if(!this.phoneLinkReady())throw new MobileManagementError('MOBILE_P3_NOT_READY');}
  /** P3 mobile operations keep authority in Identity, not in a phone-provided role or selected target. */
  private mobileApprovalActor(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown){
    if(this.latchReason)throw new MobileManagementError('MOBILE_UNKNOWN');
    let proof:ReturnType<typeof identityManagementProof>,ingress:ReturnType<IdentityRuntime['deviceIngress']>;
    try{proof=identityManagementProof(ticket);ingress=this.deviceIngress(handle);this.assertManagementBinding(binding);
      if(!proof.grants.includes('users.approve')||this.inflight.get(ticket.id)!==ticket.session||!ticket.valid()||!ticket.session.deviceKeyBinding||!sameDeviceBinding(ticket.session.deviceKeyBinding,ingress.binding))throw Error('actor');
    }catch{throw new MobileManagementError('MOBILE_NOT_PERMITTED');}
    const account=ticket.session.account,row=this.account(account),credential=ticket.session.remoteCredential;
    if(!isRegisteredPrincipal(account)||!row||!credential)throw new MobileManagementError('MOBILE_NOT_PERMITTED');
    const remote=this.remoteEffective(account),key=remote.credentials.find(c=>c.id===credential.id),roles=personRoles(this.store,account)!;
    if(!key||key.kind!=='device-key-v2'||key.state!=='active'||key.revision!==credential.revision||key.approvalKeyRevision<1)throw new MobileManagementError('MOBILE_APPROVAL_KEY_UNAVAILABLE');
    if(!roles.super)throw new MobileManagementError('MOBILE_NOT_PERMITTED');
    const configurationSha256=hash(readFileSync(path.join(binding.selection.configurationDirectory,'config.json'),'utf8'));
    const actor={accountId:account,accountRevision:row.revision,sessionId:ticket.session.id,credentialId:key.id,credentialRevision:key.revision,approvalKeyId:key.approvalKeyId,approvalKeyRevision:key.approvalKeyRevision,grantRevision:proof.grantRevision,rolesRevision:roles.revision,peer:{stableId:ingress.binding.stableId,nodeKey:ingress.binding.nodeKey,tag:ingress.binding.tag}};
    return {actor,key,configurationSha256,ingress};
  }
  private mobileApprovalTarget(target:{targetId:string;accountRevision:number;remoteRevision:number;credentialId:string;readBack:string},actorId:string){
    if(!isRegisteredPrincipal(target.targetId)||target.targetId===actorId)throw new MobileManagementError('MOBILE_NOT_PERMITTED');
    const row=this.account(target.targetId),r=this.remoteEffective(target.targetId,true),key=r.credentials.find(c=>c.id===target.credentialId),roles=personRoles(this.store,target.targetId)!;
    if(!row||row.lifecycle!=='pending-confirmation'||roles.super||roles.canPower||r.credentials.some(c=>c.state==='active')||!key||!isDeviceCredential(key))throw new MobileManagementError('MOBILE_NOT_PERMITTED');
    const i=r.invitations.find(i=>i.id===key.invitationId);
    if(!i||!isDeviceInvitation(i)||i.policy!=='p3-new-person-v1')throw new MobileManagementError('MOBILE_NOT_PERMITTED');
    if(row.revision!==target.accountRevision||r.revision!==target.remoteRevision||key.readBack!==target.readBack||this.remoteCredentialStatus(this.store!,target.targetId,key)!=='pending')throw new MobileManagementError('MOBILE_STALE');
    return {key,target:{...target,invitationId:i.id,credentialRevision:key.revision,approvalKeyId:key.kind==='device-key-v2'?key.approvalKeyId:null,displayName:row.displayName}};
  }
  private checkMobileApproval(intent:MobileApprovalIntent,ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown){
    const a=this.mobileApprovalActor(ticket,binding,handle),c=this.approvalChallenges.get(intent.challengeId);
    if(!c||this.remoteClock>=intent.expiresAt||performance.now()>=c.deadline)throw new MobileManagementError('MOBILE_EXPIRED');
    if(intent.storeId!==this.store!.storeId||intent.epoch!==this.store!.epoch||intent.generation!==this.store!.authRun.generation||intent.serverId!==this.deviceService!.serverId||intent.origin!==this.deviceService!.origin||intent.configurationSha256!==a.configurationSha256||!isDeepStrictEqual(intent.actor,a.actor)||!isDeepStrictEqual(intent.target,this.mobileApprovalTarget(intent.target,a.actor.accountId).target))throw new MobileManagementError('MOBILE_STALE');
    a.ingress.check();return a;
  }
  private mobileApprovalHistory(record:MobileApprovalRecord,a:ReturnType<IdentityRuntime['mobileApprovalActor']>){
    const i=record.intent;
    // Auth generation/session are historical for receipts, but restore/root/service/credential are never crossed.
    return i.storeId===this.store!.storeId&&i.epoch===this.store!.epoch&&i.serverId===this.deviceService!.serverId&&i.origin===this.deviceService!.origin&&i.configurationSha256===a.configurationSha256&&i.actor.accountId===a.actor.accountId&&i.actor.credentialId===a.actor.credentialId&&i.actor.approvalKeyId===a.actor.approvalKeyId&&i.actor.approvalKeyRevision===a.actor.approvalKeyRevision&&isDeepStrictEqual(i.actor.peer,a.actor.peer);
  }
  private approvalData(challengeId:string,state:MobileApprovalData['state'],record?:MobileApprovalRecord):MobileApprovalData{
    let receipt:MobileApprovalData['receipt']=null,targetActive: boolean|null=null;
    if(state==='approved'&&record?.state==='approved'){
      receipt=record.receipt;const row=this.account(record.intent.target.targetId as RegisteredPrincipal),r=row&&'remote' in row?row.remote:undefined,key=r?.credentials.find(c=>c.id===record.intent.target.credentialId);
      targetActive=!!row&&row.lifecycle==='active'&&!row.hold&&!this.store!.recovery&&r?.blocked===false&&key?.state==='active';
    }
    return {version:1,challengeId,state,checkedAt:this.remoteClock,receipt,targetActive};
  }
  async mobileApprovalChallenge(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown,raw:Buffer){
    const a=this.mobileApprovalActor(ticket,binding,handle);
    let input:ReturnType<typeof parseMobileRequest<'/users/approvals/challenge'>>;
    try{input=parseMobileRequest('/users/approvals/challenge',raw);}catch{throw new MobileManagementError('MOBILE_INVALID');}
    const requestHash=mobileRequestHash(input);let answer:MobileApprovalIntent|undefined,admitted=false;
    try{await this.mutate(current=>{
      const live=this.mobileApprovalActor(ticket,binding,handle);
      const old=current.mobileApprovals?.find(r=>r.intent.actor.accountId===a.actor.accountId&&r.intent.actor.credentialId===a.actor.credentialId&&r.intent.requestId===input.requestId);
      if(old){if(old.requestHash!==requestHash||old.state!=='reserved'||!this.approvalChallenges.has(old.intent.challengeId)||this.approvalChallenges.get(old.intent.challengeId)!.verifying)throw new MobileManagementError('MOBILE_STALE');this.checkMobileApproval(old.intent,ticket,binding,handle);answer=old.intent;return current;}
      if(this.now()<this.remoteClock)throw new MobileManagementError('MOBILE_UNKNOWN');
      if(!mobileRequestTimeValid(input.requestId,this.remoteClock))throw new MobileManagementError('MOBILE_EXPIRED');
      if(input.grantRevision!==live.actor.grantRevision)throw new MobileManagementError('MOBILE_STALE');
      const target=this.mobileApprovalTarget(input.target,live.actor.accountId),s=ticket.session;
      try{this.chargeRemoteOptions(live.key.proofKey);this.deviceChallengeRoom(live.key.proofKey);}catch{throw new MobileManagementError('MOBILE_BUSY');}
      const expiresAt=Math.min(this.remoteClock+60000,target.key.expiresAt,s.issuedAt+s.lifetime.absoluteMs,s.lastSeen+s.lifetime.idleMs);
      if(expiresAt<=this.remoteClock)throw new MobileManagementError('MOBILE_EXPIRED');
      answer=validateMobileApprovalIntent({version:1,requestId:input.requestId,challengeId:randomBytes(16).toString('base64url'),nonce:randomBytes(32).toString('base64url'),issuedAt:this.remoteClock,expiresAt,serverId:this.deviceService!.serverId,origin:this.deviceService!.origin,storeId:current.storeId,epoch:current.epoch,generation:current.authRun.generation,configurationSha256:live.configurationSha256,actor:live.actor,target:target.target});
      const record:MobileApprovalRecord={intent:answer,requestHash,state:'reserved',receipt:null,signatureHash:null};
      const records=[...(current.mobileApprovals??[]),record];
      if(records.length>MOBILE_APPROVAL_RECORD_LIMITS.records||Buffer.byteLength(JSON.stringify(records))>MOBILE_APPROVAL_RECORD_LIMITS.bytes)throw new MobileManagementError('MOBILE_BUSY');
      const next=structuredClone(current);next.mobileApprovals=records;next.revision++;
      if(Buffer.byteLength(serialize(next))>REGISTERED_LIMITS.identityBytes)throw new MobileManagementError('MOBILE_BUSY');
      live.ingress.check();this.approvalChallenges.set(answer.challengeId,{intent:answer,proofKey:live.key.proofKey,deadline:performance.now()+(expiresAt-this.remoteClock),verifying:false});admitted=true;return next;
    });
    this.checkMobileApproval(answer!,ticket,binding,handle);return {version:1 as const,intent:answer!};
    }catch(error){if(admitted){if(answer)this.approvalChallenges.delete(answer.challengeId);throw new MobileManagementError('MOBILE_UNKNOWN');}if(error instanceof MobileManagementError)throw error;throw new MobileManagementError('MOBILE_UNKNOWN');}
  }
  mobileApprovalStatus(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown,raw:Buffer):MobileApprovalData{
    const a=this.mobileApprovalActor(ticket,binding,handle);let input;
    try{input=parseMobileRequest('/users/approvals/status',raw);}catch{throw new MobileManagementError('MOBILE_INVALID');}
    const record=this.store!.mobileApprovals?.find(r=>r.intent.challengeId===input.challengeId);
    if(!record||record.intent.actor.accountId!==a.actor.accountId||record.intent.actor.credentialId!==a.actor.credentialId)return this.approvalData(input.challengeId,'unknown');
    if(!this.mobileApprovalHistory(record,a))return this.approvalData(input.challengeId,'stale');
    if(record.state==='approved')return this.approvalData(input.challengeId,'approved',record);
    if(record.state==='consumed')return this.approvalData(input.challengeId,this.approvalChallenges.get(input.challengeId)?.verifying?'unknown':'stale');
    if(this.remoteClock>=record.intent.expiresAt)return this.approvalData(input.challengeId,'expired');
    if(record.intent.generation!==this.store!.authRun.generation)return this.approvalData(input.challengeId,'stale');
    const c=this.approvalChallenges.get(input.challengeId);
    if(!c||c.verifying)return this.approvalData(input.challengeId,'unknown');
    // Fresh status sessions are allowed; a live ceremony is still owned by its original session.
    const original=this.byId.get(record.intent.actor.sessionId);
    if(!original||!this.live(original,false))return this.approvalData(input.challengeId,'stale');
    try{const target=this.mobileApprovalTarget(record.intent.target,a.actor.accountId);if(!isDeepStrictEqual(target.target,record.intent.target)||a.actor.rolesRevision!==record.intent.actor.rolesRevision||a.actor.accountRevision!==record.intent.actor.accountRevision||a.actor.credentialRevision!==record.intent.actor.credentialRevision||a.actor.grantRevision!==record.intent.actor.grantRevision||performance.now()>=c.deadline)return this.approvalData(input.challengeId,'stale');}catch{return this.approvalData(input.challengeId,'stale');}
    a.ingress.check();return this.approvalData(input.challengeId,'pending');
  }
  async mobileApprovalComplete(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown,raw:Buffer):Promise<MobileApprovalData>{
    const a=this.mobileApprovalActor(ticket,binding,handle);
    // Validate framing here as well as HTTP; consume a recognizable own nonce before signature validation.
    let body:Record<string,unknown>;try{body=parseP3Json(raw,8192,true) as Record<string,unknown>;}catch{throw new MobileManagementError('MOBILE_INVALID');}
    if(!exactKeys(body,['version','challengeId','signature'])||body.version!==1||typeof body.challengeId!=='string'||!/^[A-Za-z0-9_-]{22}$/.test(body.challengeId))throw new MobileManagementError('MOBILE_INVALID');
    const id=body.challengeId,record=this.store!.mobileApprovals?.find(r=>r.intent.challengeId===id);
    if(!record||!this.mobileApprovalHistory(record,a)||record.intent.actor.sessionId!==a.actor.sessionId||record.intent.generation!==this.store!.authRun.generation)throw new MobileManagementError('MOBILE_STALE');
    if(record.state==='approved'){
      if(typeof body.signature!=='string'||hash(body.signature)!==record.signatureHash)throw new MobileManagementError('MOBILE_STALE');
      a.ingress.check();return this.approvalData(id,'approved',record);
    }
    const c=this.approvalChallenges.get(id);
    if(record.state==='consumed')return this.approvalData(id,c?.verifying?'unknown':'stale');
    if(!c||c.verifying)return this.approvalData(id,'unknown');
    this.checkMobileApproval(record.intent,ticket,binding,handle);c.verifying=true;
    let consumed=false,changing=false,published=false;
    try{
      await this.mutate(current=>{this.checkMobileApproval(record.intent,ticket,binding,handle);const next=structuredClone(current),r=next.mobileApprovals!.find(r=>r.intent.challengeId===id)!;if(r.state!=='reserved')throw new MobileManagementError('MOBILE_STALE');r.state='consumed';next.revision++;return next;});consumed=true;
      if(!verifyMobileApproval(record.intent,body,a.key.enrollmentIntent.approvalKey.publicKey))return this.approvalData(id,'stale');
      await this.mutate(current=>{
        this.checkMobileApproval(record.intent,ticket,binding,handle);
        const next=structuredClone(current),r=next.mobileApprovals!.find(r=>r.intent.challengeId===id)!;
        if(r.state!=='consumed')throw new MobileManagementError('MOBILE_STALE');
        const row=next.accounts.find(r=>r.id===record.intent.target.targetId) as RegisteredAccount,key=row.remote.credentials.find(k=>k.id===record.intent.target.credentialId)!;
        key.state='active';key.revision++;row.lifecycle='active';row.revision++;row.remote.revision++;next.revision++;
        const receipt={challengeId:id,intentSha256:mobileApprovalIntentHash(record.intent),targetId:row.id,credentialId:key.id,approvedAt:this.remoteClock,accountRevision:row.revision,remoteRevision:row.remote.revision,credentialRevision:key.revision};
        Object.assign(r,{state:'approved',receipt,signatureHash:hash(body.signature as string)});
        this.remoteChanging.add(row.id);changing=true;
        return this.withActivity(next,ticket.session.principal,'remote-access-changed',row.id+': approve');
      });
      published=true;this.mobileApprovalActor(ticket,binding,handle);a.ingress.check();return this.approvalData(id,'approved',this.store!.mobileApprovals!.find(r=>r.intent.challengeId===id));
    }catch(error){if(published||error instanceof IdentityWriteUncertainty||this.latchReason)throw new MobileManagementError('MOBILE_UNKNOWN');if(consumed)return this.approvalData(id,'stale');throw error instanceof MobileManagementError?error:new MobileManagementError('MOBILE_UNKNOWN');}
    finally{this.approvalChallenges.delete(id);if(changing)this.remoteChanging.delete(record.intent.target.targetId as RegisteredPrincipal);}
  }

  async prepareDeviceInvitation(ticket:IdentityTicket,account:RegisteredPrincipal,binding:RequiredRootBinding,signal?:AbortSignal){
    try{const {id,secret,expiresAt}=await this.prepareDeviceInvitationCore(ticket,account,binding,signal);return {id,secret,expiresAt};}
    catch(error){logIdentityFailure('device-invite-failed',error,'action=device-invite');throw error;}
  }
  /** Fixed host producer. The returned one-shot synchronous projection is the final delivery fence, not a publisher. */
  async prepareSealedDeviceInvitation(ticket:IdentityTicket,binding:RequiredRootBinding,input:unknown,signal?:AbortSignal):Promise<()=>P3PhoneInvitationResult>{
    try{
      if(!this.phoneLinkReady())throw new IdentityRefusal('Phone link not ready.');
      const request=parseP3PhoneInvitationRequest(input);this.hostUsersTicket(ticket);this.assertManagementBinding(binding);this.remoteEffective(request.targetId);
      const storeId=this.store!.storeId,epoch=this.store!.epoch,generation=this.store!.authRun.generation;
      const release=(binding.selection.personalAccess??binding.selection.personalPreview)?.release;if(!release)throw new IdentityRefusal('Selected phone package unavailable.');
      const {loadP3Artifacts}=await import('./p3Artifacts.js'),{readP3Custody}=await import('./p3Custody.js'),artifacts=await loadP3Artifacts(binding,release);
      if(!artifacts)throw new IdentityRefusal('Phone service unavailable.');const custody=readP3Custody(binding,storeId,artifacts);if(!custody||custody.view.state!=='configured')throw new IdentityRefusal('Configured phone service required.');
      const captured:CapturedPhoneInvitation=Object.freeze({request,storeId,epoch,generation,custody});this.checkPhoneInvitation(ticket,binding,captured,signal);
      if(isP3PhoneInvitationMintRequest(request))return await this.mintDeviceInvitation(ticket,binding,captured,request,signal);
      const prepared=await this.prepareDeviceInvitationCore(ticket,request.targetId,binding,signal,captured);let delivered=false;
      return ()=>{if(delivered)return {status:'prepared-but-undelivered'};delivered=true;
        try{if(!this.phoneLinkReady())throw new IdentityRefusal('Phone link not ready.');this.checkPhoneInvitation(ticket,binding,captured,signal,prepared);return {status:'prepared',targetId:request.targetId,invitation:{id:prepared.id,...prepared.sealed!,expiresAt:prepared.expiresAt,keyUntil:request.keyUntil}};}
        catch{return {status:'prepared-but-undelivered'};}
      };
    }catch(error){logIdentityFailure('device-invite-failed',error,'action=sealed-device-invite');const result:P3PhoneInvitationResult={status:error instanceof IdentityWriteUncertainty?'unknown':'not-created'};return ()=>result;}
  }
  /** 205 S8-c (gate 2026-12-07-205-add-iphone-mint.md §4): Add iPhone with a saved invite client mints its own one-off phone key
   * and seals the SAME add-device invitation (prepareDeviceInvitationCore, content unchanged). One run at a time under
   * mobileInvitationBusy. Turns: A reserve (+prune settled), issuing, B key-issued, C invitation + row prepared in one write,
   * D on failure before C: revoke the exact key, then record cleanup and the outcome. After C nothing is revoked on response loss. */
  private async mintDeviceInvitation(ticket:IdentityTicket,binding:RequiredRootBinding,captured:CapturedPhoneInvitation,request:P3PhoneInvitationMintRequest,signal?:AbortSignal):Promise<()=>P3PhoneInvitationResult>{
    const view=captured.custody.view;if(view.state!=='configured')throw new IdentityRefusal('Configured phone service required.');
    if(this.mobileInvitationBusy||this.p3ConfigurationBusy)throw new IdentityRefusal('Phone invitations are busy.');
    let found:InvitationProvider|null;try{found=this.options.invitationProvider?.()??null;found?.check();}catch{found=null;}
    // The saved invite client must be exactly the one the screen showed, bound to this store, service, custody and configuration.
    const expected:Omit<InvitationProviderBinding,'tailnetId'>={storeId:captured.storeId,serverId:view.serverId,origin:view.origin,caPin:view.caPin,configurationSha256:request.configurationSha256,custodySha256:view.recordSha256,providerSha256:request.providerFingerprint};
    if(!found||(Object.keys(expected) as (keyof typeof expected)[]).some(k=>found!.binding[k]!==expected[k]))throw new IdentityRefusal('Invite client changed.');
    const provider=found,operationId=randomUUID(),{epoch,generation}=captured,target=request.targetId;
    // Receipts are always recordable while this is the same store; file custody is checked by `authority`, not here.
    const settlement=()=>{this.issuanceReady();if(this.store!.storeId!==captured.storeId||this.store!.epoch!==epoch||this.store!.authRun.generation!==generation)throw new IdentityRefusal('Phone invitation authority changed.');};
    let authorityLost=false;
    const authority=()=>{try{settlement();this.checkPhoneInvitation(ticket,binding,captured,signal);provider.check();if(!this.phoneLinkReady())throw new IdentityRefusal('Phone link not ready.');}catch(error){authorityLost=true;throw error;}};
    const update=(change:(r:DeviceKeyMintRecord)=>void)=>this.mutate(current=>{settlement();const next=structuredClone(current),r=next.deviceKeyMints?.find(r=>r.operationId===operationId);if(!r)throw new IdentityRefusal('Phone invitation record changed.');change(r);next.revision++;return next;});
    const record=()=>this.store!.deviceKeyMints?.find(r=>r.operationId===operationId);
    let admitted=false,key:InvitationKeyResult|undefined;
    this.mobileInvitationBusy=true;
    try{
      try{
        await this.mutate(current=>{authority();
          const rows=(current.deviceKeyMints??[]).filter(r=>{
            if(!deviceMintSettled(r,this.deviceMintOwners.has(r.operationId),this.deviceMintKeyRevoked))return true;
            if(r.stage==='issuing')console.error(DEVICE_MINT_PRUNED_ISSUING_LINE);return false;
          });
          if(rows.filter(r=>r.targetId===target).length>=DEVICE_KEY_MINT_LIMITS.perTarget||rows.filter(r=>!deviceMintTerminal(r)).length>=DEVICE_KEY_MINT_LIMITS.unsettled||rows.length>=DEVICE_KEY_MINT_LIMITS.rows||
            Buffer.byteLength(JSON.stringify(rows))+MOBILE_INVITATION_LIMITS.completionBytes>DEVICE_KEY_MINT_LIMITS.bytes||Buffer.byteLength(serialize(current))+MOBILE_INVITATION_LIMITS.completionBytes>REGISTERED_LIMITS.identityBytes)throw new IdentityRefusal('Phone invitations are busy.');
          const r:DeviceKeyMintRecord={version:1,operationId,targetId:target,binding:{...provider.binding},epoch,generation,admittedAt:this.remoteClock,stage:'reserved',reason:'none',keyId:null,keyUntil:null,invitationId:null,expiresAt:null,cleanup:'none'};
          const next=structuredClone(current);next.deviceKeyMints=[...rows,r];next.revision++;this.deviceMintOwners.add(operationId);admitted=true;return next;
        });
      }catch(error){logIdentityFailure('device-mint-refused',error,'stage=admission');throw markLogged(error);}
      await update(r=>{authority();r.stage='issuing';});
      key=await provider.issue(authority,signal);
      if(key.state==='not-issued'){await update(r=>{r.stage='not-created';r.reason='provider-unavailable';});console.error(deviceMintSettledLine(record()));return ()=>({status:'not-created'});}
      await update(r=>{r.keyId=key!.state==='not-issued'?null:key!.keyId;r.keyUntil=key!.state==='not-issued'?null:key!.keyUntil;r.stage=key!.state==='issued'?'key-issued':'unknown';r.reason=key!.state==='issued'?'none':'provider-uncertain';});
      if(key.state!=='issued')throw new IdentityRefusal('Phone key uncertain.');
      authority();const issued=key;
      const full:P3PhoneInvitationRequest=Object.freeze({targetId:target,accountRevision:request.accountRevision,remoteRevision:request.remoteRevision,configurationSha256:request.configurationSha256,recordSha256:request.recordSha256,authKey:issued.key,keyUntil:issued.keyUntil});
      const minted:CapturedPhoneInvitation=Object.freeze({...captured,request:full});
      const prepared=await this.prepareDeviceInvitationCore(ticket,target,binding,signal,minted,{operationId});let delivered=false;
      return ()=>{if(delivered)return {status:'prepared-but-undelivered'};delivered=true;
        try{if(!this.phoneLinkReady())throw new IdentityRefusal('Phone link not ready.');this.checkPhoneInvitation(ticket,binding,minted,signal,prepared);return {status:'prepared',targetId:target,invitation:{id:prepared.id,...prepared.sealed!,expiresAt:prepared.expiresAt,keyUntil:issued.keyUntil}};}
        catch{return {status:'prepared-but-undelivered'};}
      };
    }catch(error){
      if(!admitted)throw error;
      logIdentityFailure('device-mint-failed',error,`stage=${record()?.stage??'none'} latched=${this.latchReason?'yes':'no'}`);
      // A durable prepared invitation may already exist: never revoke its key on response loss (as the new-person path).
      if(record()?.stage==='prepared'||this.latchReason){const result:P3PhoneInvitationResult={status:record()?.stage==='prepared'&&!this.latchReason?'prepared-but-undelivered':'unknown'};return ()=>result;}
      const known=key&&key.state!=='not-issued'?key.keyId:null,until=key&&key.state!=='not-issued'?key.keyUntil:null;
      try{settlement();let revoked=false;
        if(known){try{provider.check();revoked=await provider.revoke(known);}catch{revoked=false;}if(revoked)this.revokedInvitationKeys.add(operationId+':'+known);}
        await update(r=>{if(known){r.keyId=known;r.keyUntil=until;r.cleanup=revoked?'revoked':'unknown';}
          r.stage=revoked||!known?'not-created':'unknown';
          r.reason=known&&!revoked||key?.state==='unknown'?'provider-uncertain':authorityLost||error instanceof IdentityRefusal?'permission-changed':'publication-uncertain';});
        console.error(deviceMintSettledLine(record()));
      }catch(settleError){logIdentityFailure('device-mint-settle-failed',settleError,`stage=${record()?.stage??'none'} latched=${this.latchReason?'yes':'no'}`);return ()=>({status:'unknown'});}
      return ()=>({status:'not-created'});
    }finally{this.deviceMintOwners.delete(operationId);this.mobileInvitationBusy=false;}
  }
  private checkPhoneInvitation(ticket:IdentityTicket,binding:RequiredRootBinding,captured:CapturedPhoneInvitation,signal?:AbortSignal,prepared?:{id:string;expiresAt:number}){
    this.hostUsersTicket(ticket);this.assertManagementBinding(binding);const {request,custody}=captured,view=custody.view;
    const file=path.join(binding.selection.configurationDirectory,'config.json'),raw=readFileSync(file,'utf8');binding.assertConfigurationFile(file,raw);custody.check();
    // Filesystem currentness checks can cross a deadline; refresh the existing clock at the comparison boundary.
    const remote=this.remoteEffective(request.targetId),account=this.account(request.targetId)!;
    if(signal?.aborted||this.store!.recovery||this.account(STUDIO_ID)?.hold||this.store!.storeId!==captured.storeId||this.store!.epoch!==captured.epoch||this.store!.authRun.generation!==captured.generation||account.revision!==request.accountRevision||remote.revision!==request.remoteRevision+(prepared?1:0)||hash(raw)!==request.configurationSha256||view.state!=='configured'||view.recordSha256!==request.recordSha256||!this.deviceAuthorize||this.deviceService?.serverId!==view.serverId||this.deviceService.origin!==view.origin||('keyUntil' in request&&request.keyUntil<=this.remoteClock))throw new IdentityRefusal('Phone invitation authority changed.');
    if(prepared){const claim=remote.invitations.find(i=>i.id===prepared.id);if(!claim||!isDeviceInvitation(claim)||claim.state!=='prepared'||claim.expiresAt!==prepared.expiresAt||claim.expiresAt<=this.remoteClock||claim.epoch!==captured.epoch||claim.generation!==captured.generation||claim.accountRevision!==request.accountRevision||claim.serverId!==view.serverId||claim.origin!==view.origin)throw new IdentityRefusal('Phone invitation delivery changed.');}
  }
  /** One claim/capacity/native-proof writer for both the existing raw fixture API and fixed sealed host producer. */
  private async prepareDeviceInvitationCore(ticket:IdentityTicket,account:RegisteredPrincipal,binding:RequiredRootBinding,signal?:AbortSignal,captured?:CapturedPhoneInvitation,mint?:{operationId:string}){
    this.hostUsersTicket(ticket);this.assertManagementBinding(binding);this.remoteEffective(account);
    if(captured&&!('authKey' in captured.request))throw new IdentityRefusal('Phone key unavailable.');const full=captured?.request as P3PhoneInvitationRequest|undefined;
    const service=this.deviceService;if(!service||!this.deviceAuthorize)throw new IdentityRefusal('Device access unavailable.');
    const id=randomBytes(16).toString('base64url'),secret=randomBytes(32).toString('base64url');let expiresAt=0,sealed:Readonly<{text:string;passphrase:string}>|undefined;
    const content=(claimUntil:number)=>{const view=captured!.custody.view;if(view.state!=='configured')throw new IdentityRefusal('Phone service changed.');return {v:1,kind:'add-device',...service,caPin:view.caPin,authKey:full!.authKey,claim:secret,inviteId:id,claimUntil,keyUntil:full!.keyUntil};};
    if(captured){this.checkPhoneInvitation(ticket,binding,captured,signal);serializeP3InvitationContent(content(this.remoteClock+MANAGEMENT_POLICY.claimMs));}
    const target={kind:'p3-add-device-v1',...service,...(captured?{configurationSha256:captured.request.configurationSha256,recordSha256:captured.request.recordSha256,custody:captured.custody.view,keyUntil:full!.keyUntil,claimMs:MANAGEMENT_POLICY.claimMs}:{})};
    await this.remoteChange(ticket,'create invitation',JSON.stringify(target),current=>{
      this.hostUsersTicket(ticket);this.assertManagementBinding(binding);this.remoteEffective(account);if(captured)this.checkPhoneInvitation(ticket,binding,captured,signal);
      const r=this.remoteEnvelope(current,account);this.assertEnrollmentCapacity(account,r);
      r.invitations=r.invitations.filter(i=>i.expiresAt>this.remoteClock||r.credentials.some(c=>c.invitationId===i.id&&c.state==='pending'&&c.expiresAt>this.remoteClock));
      if(r.invitations.length>=32)throw new IdentityRefusal('Invitation limit reached.');assertInviteCapacity(current,this.remoteClock);
      expiresAt=this.remoteClock+MANAGEMENT_POLICY.claimMs;r.version=Math.max(r.version,4) as 4|5;
      if(captured){sealed=sealP3Invitation(content(expiresAt));this.checkPhoneInvitation(ticket,binding,captured,signal);}
      // 205 S8-c Turn C (gate §4.4): the mint row becomes prepared in this same atomic write.
      if(mint){const m=current.deviceKeyMints?.find(m=>m.operationId===mint.operationId);if(m?.stage!=='key-issued'||m.targetId!==account||m.keyUntil===null||expiresAt>m.keyUntil)throw new IdentityRefusal('Phone invitation record changed.');Object.assign(m,{stage:'prepared',invitationId:id,expiresAt});}
      r.invitations.push({policy:'p3-add-device-v1',id,secretHash:hash(secret),state:'prepared',expiresAt,epoch:current.epoch,accountRevision:this.account(account)!.revision,generation:current.authRun.generation,...service,claim:null});return current;
    },signal,false,account);return {id,secret,expiresAt,sealed};
  }
  async beginDeviceEnrollment(handle:unknown,invitation:string,browserKey:string,proof:unknown){
    return this.deviceEnrollmentReply(await this.beginDeviceEnrollmentCore(handle,invitation,browserKey,proof));
  }
  async beginMobileDeviceEnrollment(handle:unknown,raw:Uint8Array,proof:unknown){
    const request=parseMobileRequest('/enroll/begin',raw);
    const c=await this.beginDeviceEnrollmentCore(handle,request.invitation,request.browserKey,proof,{request,raw:Buffer.from(raw).toString('utf8')});
    return {kind:'device-key-v2' as const,intent:c.mobileIntent!};
  }
  private async beginDeviceEnrollmentCore(handle:unknown,invitation:string,browserKey:string,proof:unknown,mobile?:{request:MobileEnrollBegin;raw:string}):Promise<DeviceChallenge>{
    deviceBytes(invitation,32);deviceRawKey(browserKey);
    const ingress=this.deviceBootstrap(handle,'/enroll/begin',mobile?.raw??JSON.stringify({browserKey,invitation,kind:'device-key'}),proof);
    if(deviceRawKey(browserKey)!==ingress.proofKey)throw new IdentityRefusal('Device request unavailable.');
    if(this.selfDeleteNodeReserved(this.store!,ingress.binding.stableId))throw new DeviceInvitationRefusal();
    this.chargeInvitationGuess(ingress.proofKey,'node:'+hash(ingress.binding.stableId));
    const secretHash=hash(invitation),matches=this.remoteAccounts().filter(a=>a.remote.invitations.some(i=>isDeviceInvitation(i)&&i.secretHash===secretHash));
    if(matches.length!==1)throw new DeviceInvitationRefusal();const account=matches[0].account;
    // Cancelling the last invitation can also retire its recipient. Return the same
    // invitation refusal as for an unknown claim before the account check hides it.
    if(matches[0].remote.invitations.some(i=>isDeviceInvitation(i)&&i.secretHash===secretHash&&i.state==='revoked'))throw new DeviceInvitationRefusal();
    this.remoteEffective(account,true);await this.ensureAuthRunOpen(account);ingress.check();
    const original=this.remoteEnvelope(this.store!,account).invitations.find(i=>isDeviceInvitation(i)&&i.secretHash===secretHash) as DeviceInvitation;
    if(!original)throw new DeviceInvitationRefusal();this.deviceEnrollmentEligible(account,original);
    if(original.state==='spent'&&original.claim){const c=this.deviceChallenges.get(original.claim.ceremonyId);if(c&&c.kind==='enroll'&&!c.verifying&&c.proofKey===ingress.proofKey&&sameDeviceBinding(c.binding,ingress.binding)&&
      (mobile?!!c.mobileIntent&&c.mobileIntent.publicKey===mobile.request.publicKey&&c.mobileIntent.approvalKey.publicKey===mobile.request.approvalKey.publicKey:!c.mobileIntent)){this.checkDeviceChallenge(c);return c;}throw new DeviceInvitationRefusal();}
    let reserved:DeviceChallenge|undefined;
    try{await this.mutate(current=>{
      ingress.check();this.remoteEffective(account,true);
      if(this.selfDeleteNodeReserved(current,ingress.binding.stableId))throw new DeviceInvitationRefusal();
      const r=this.remoteEnvelope(current,account),i=r.invitations.find(i=>isDeviceInvitation(i)&&i.secretHash===secretHash);
      if(!i||!isDeviceInvitation(i)||i.state!=='prepared'||i.expiresAt<=this.remoteClock||i.epoch!==current.epoch||i.generation!==current.authRun.generation||i.accountRevision!==this.account(account)!.revision||i.serverId!==ingress.binding.serverId||i.origin!==ingress.binding.origin)throw new DeviceInvitationRefusal();
      this.deviceEnrollmentEligible(account,i);
      this.assertEnrollmentCapacity(account,r);this.deviceChallengeRoom(ingress.proofKey);
      let credentialId='';for(let n=0;n<8&&!credentialId;n++){const id=randomBytes(16).toString('base64url');if(!this.remoteAccounts().some(a=>a.remote.credentials.some(c=>c.id===id)||a.remote.invitations.some(i=>isDeviceInvitation(i)&&i.claim?.credentialId===id)))credentialId=id;}if(!credentialId)throw new IdentityRefusal('Device invitation unavailable.');
      const id=randomBytes(16).toString('base64url'),challenge=randomBytes(32).toString('base64url'),expiresAt=this.remoteClock+120000;
      const mobileIntent=mobile?validateMobileEnrollmentIntent({version:2,serverId:ingress.binding.serverId,origin:ingress.binding.origin,storeId:current.storeId,epoch:current.epoch,generation:current.authRun.generation,targetId:account,accountRevision:this.account(account)!.revision,invitationId:i.id,ceremonyId:id,credentialId,challenge,issuedAt:this.remoteClock,expiresAt,peer:{stableId:ingress.binding.stableId,nodeKey:ingress.binding.nodeKey,tag:ingress.binding.tag},browserKey,publicKey:mobile.request.publicKey,approvalKey:mobile.request.approvalKey,displayName:this.account(account)!.displayName}):undefined;
      const next=structuredClone(current),remote=this.remoteEnvelope(next,account),claimed=remote.invitations.find(v=>v.id===i.id) as DeviceInvitation;
      claimed.state='spent';claimed.claim=mobileIntent?mobileClaimFromIntent(mobileIntent):{at:this.remoteClock,browserDigest:hash(ingress.proofKey),proofKey:ingress.proofKey,stableId:ingress.binding.stableId,nodeKey:ingress.binding.nodeKey,tag:ingress.binding.tag,ceremonyId:id,credentialId,challenge,ceremonyUntil:expiresAt};if(mobileIntent)remote.version=5;remote.revision++;next.revision++;
      reserved={id,kind:'enroll',account,credentialId,invitationId:i.id,challenge,proofKey:ingress.proofKey,binding:ingress.binding,storeId:current.storeId,epoch:current.epoch,generation:current.authRun.generation,remoteRevision:remote.revision,accountRevision:this.account(account)!.revision,expiresAt,deadline:performance.now()+120000,...(mobileIntent?{mobileIntent}:{})};this.deviceChallenges.set(id,reserved);return next;
    });ingress.check();return reserved!;}catch(error){if(reserved)this.deviceChallenges.delete(reserved.id);throw error;}
  }
  private deviceEnrollmentReply(c:DeviceChallenge){return {id:c.id,credentialId:c.credentialId,challenge:c.challenge,expiresAt:c.expiresAt,serverId:c.binding.serverId};}
  async finishDeviceEnrollment(handle:unknown,id:string,publicKeySPKI:string,signature:string){
    deviceBytes(id,16);deviceRawKey(publicKeySPKI);const ingress=this.deviceIngress(handle);
    // Exact result reconciliation, not a second enrollment. It never clears a writer latch or extends a deadline.
    const existing=this.remoteAccounts().flatMap(a=>a.remote.credentials.filter(isDeviceCredential).filter(k=>k.kind==='device-key-v1'&&k.ceremonyId===id).map(key=>({account:a.account,key})));
    if(existing.length){
      if(existing.length!==1)throw new IdentityRefusal('Device request unavailable.');const {account,key}=existing[0];this.remoteEffective(account,true);
      const i=this.remoteEnvelope(this.store!,account).invitations.find(i=>i.id===key.invitationId),status=this.remoteCredentialStatus(this.store!,account,key);
      if(key.publicKeySPKI!==publicKeySPKI||!sameDeviceBinding(key,ingress.binding)||this.remoteClock>=key.ceremonyUntil||key.epoch!==this.store!.epoch||key.generation!==this.store!.authRun.generation||!i||!isDeviceInvitation(i)||i.state!=='spent'||i.accountRevision!==this.account(account)!.revision||!['pending','active'].includes(status)||!verifyDeviceSignature(publicKeySPKI,signature,deviceEnrollmentMessage(key)))throw new IdentityRefusal('Device request unavailable.');
      ingress.check();return {id:key.id,readBack:key.readBack,expiresAt:key.expiresAt};
    }
    const c=this.deviceChallenges.get(id);if(!c||c.kind!=='enroll'||c.mobileIntent||c.verifying||!sameDeviceBinding(c.binding,ingress.binding))throw new IdentityRefusal('Device request unavailable.');
    c.verifying=true;
    try{
      this.checkDeviceChallenge(c);const message=deviceEnrollmentMessage({serverId:c.binding.serverId,ceremonyId:id,challenge:c.challenge,invitationId:c.invitationId!,publicKeySPKI,proofKey:c.proofKey});
      if(!verifyDeviceSignature(publicKeySPKI,signature,message))throw new IdentityRefusal('Device request unavailable.');
      let result!:DeviceCredential;
      await this.mutate(current=>{
        ingress.check();if(this.deviceChallenges.get(id)!==c)throw new IdentityRefusal('Device request changed.');this.checkDeviceChallenge(c);
        const next=structuredClone(current),r=this.remoteEnvelope(next,c.account);this.checkCredentialRoom(c.account,r);
        if(this.remoteAccounts().some(a=>a.remote.credentials.some(k=>k.id===c.credentialId)))throw new IdentityRefusal('Device request unavailable.');
        const readBack=hash(JSON.stringify(['zeroos-device-approval-v1',current.storeId,c.epoch,c.generation,c.account,c.accountRevision,c.invitationId,c.id,c.credentialId,c.challenge,c.expiresAt,publicKeySPKI,c.proofKey,c.binding.serverId,c.binding.origin,c.binding.stableId,c.binding.nodeKey,c.binding.tag]));
        result={kind:'device-key-v1',id:c.credentialId,publicKeySPKI,proofKey:c.proofKey,state:'pending',revision:1,browserDigest:hash(c.proofKey),readBack,invitationId:c.invitationId!,expiresAt:this.remoteClock+MANAGEMENT_POLICY.reviewMs,epoch:c.epoch,generation:c.generation,...c.binding,ceremonyId:c.id,challenge:c.challenge,ceremonyUntil:c.expiresAt,enrollmentTranscriptHash:deviceHash(message)};
        r.credentials.push(result);r.revision++;next.revision++;return next;
      });ingress.check();return {id:result.id,readBack:result.readBack,expiresAt:result.expiresAt};
    }finally{this.deviceChallenges.delete(id);}
  }
  async finishMobileDeviceEnrollment(handle:unknown,raw:Uint8Array){
    const finish=parseMobileRequest('/enroll/finish',raw),ingress=this.deviceIngress(handle),id=finish.id;
    const existing=this.remoteAccounts().flatMap(a=>a.remote.credentials.filter((k):k is MobileDeviceCredential=>k.kind==='device-key-v2'&&k.ceremonyId===id).map(key=>({account:a.account,key})));
    const reconcile=(account:ContentPrincipal,key:MobileDeviceCredential)=>{
      this.remoteEffective(account,true);const i=this.remoteEnvelope(this.store!,account).invitations.find(i=>i.id===key.invitationId),status=this.remoteCredentialStatus(this.store!,account,key);
      if(!sameDeviceBinding(key,ingress.binding)||this.remoteClock>=key.ceremonyUntil||key.epoch!==this.store!.epoch||key.generation!==this.store!.authRun.generation||key.enrollmentIntent.storeId!==this.store!.storeId||key.enrollmentIntent.accountRevision!==this.account(account)!.revision||!i||!isDeviceInvitation(i)||i.state!=='spent'||!i.claim||!isMobileClaim(i.claim)||mobileEnrollmentReadBack(i.claim.enrollmentIntent)!==key.readBack||!['pending','active'].includes(status)||!verifyMobileEnrollment(key.enrollmentIntent,finish))throw new IdentityRefusal('Device request unavailable.');
      ingress.check();return {kind:'device-key-v2' as const,credentialId:key.id,readBack:key.readBack,compareCode:mobileCompareCode(key.readBack),expiresAt:key.expiresAt,approvalKeyId:key.approvalKeyId};
    };
    // Reconciliation reads the committed binding only; it cannot extend or recreate a ceremony.
    if(existing.length){if(existing.length!==1)throw new IdentityRefusal('Device request unavailable.');return reconcile(existing[0].account,existing[0].key);}
    const c=this.deviceChallenges.get(id);
    if(!c||c.kind!=='enroll'||!c.mobileIntent||c.verifying||!sameDeviceBinding(c.binding,ingress.binding))throw new IdentityRefusal('Device request unavailable.');
    c.verifying=true;
    try{
      this.checkDeviceChallenge(c);if(!verifyMobileEnrollment(c.mobileIntent,finish))throw new IdentityRefusal('Device request unavailable.');
      let result!:MobileDeviceCredential;
      await this.mutate(current=>{
        ingress.check();if(this.deviceChallenges.get(id)!==c)throw new IdentityRefusal('Device request changed.');this.checkDeviceChallenge(c);
        const next=structuredClone(current),r=this.remoteEnvelope(next,c.account);this.checkCredentialRoom(c.account,r);
        if(this.remoteAccounts().some(a=>a.remote.credentials.some(k=>k.id===c.credentialId)))throw new IdentityRefusal('Device request unavailable.');
        result=mobileCredentialFromIntent(c.mobileIntent!,this.remoteClock);r.credentials.push(result);r.version=5;r.revision++;next.revision++;return next;
      });
      const saved=this.remoteEnvelope(this.store!,c.account).credentials.find(k=>k.id===result.id);
      if(!saved||saved.kind!=='device-key-v2')throw new IdentityRefusal('Device request changed.');return reconcile(c.account,saved);
    }finally{this.deviceChallenges.delete(id);}
  }
  async beginDeviceAuthentication(handle:unknown,credentialId:string,proof:unknown){
    deviceBytes(credentialId,16);const ingress=this.deviceBootstrap(handle,'/login/begin',JSON.stringify({credentialId,kind:'device-key'}),proof);
    const matches=this.remoteAccounts().filter(a=>a.remote.credentials.some(c=>c.id===credentialId&&isDeviceCredential(c)&&c.state==='active'));
    if(matches.length!==1)throw new IdentityRefusal('Device request unavailable.');const account=matches[0].account;
    this.remoteEffective(account);await this.ensureAuthRunOpen(account);ingress.check();
    const r=this.remoteEffective(account),key=r.credentials.find(c=>c.id===credentialId);
    if(!key||!isDeviceCredential(key)||key.state!=='active'||key.proofKey!==ingress.proofKey||!sameDeviceBinding(key,ingress.binding))throw new IdentityRefusal('Device request unavailable.');
    this.deviceChallengeRoom(ingress.proofKey);const id=randomBytes(16).toString('base64url'),challenge=randomBytes(32).toString('base64url'),nonce=randomBytes(16).toString('base64url'),expiresAt=this.remoteClock+120000;
    this.deviceChallenges.set(id,{id,kind:'login',account,credentialId,challenge,nonce,proofKey:ingress.proofKey,binding:ingress.binding,storeId:this.store!.storeId,epoch:this.store!.epoch,generation:this.store!.authRun.generation,remoteRevision:r.revision,accountRevision:this.account(account)!.revision,credentialRevision:key.revision,expiresAt,deadline:performance.now()+120000});
    return {id,challenge,nonce,expiresAt,serverId:ingress.binding.serverId};
  }
  async finishDeviceAuthentication(handle:unknown,id:string,signature:string){
    deviceBytes(id,16);const ingress=this.deviceIngress(handle),c=this.deviceChallenges.get(id);
    if(!c||c.kind!=='login'||!sameDeviceBinding(c.binding,ingress.binding))throw new IdentityRefusal('Device request unavailable.');this.deviceChallenges.delete(id);this.checkDeviceChallenge(c);
    const key=this.remoteEffective(c.account).credentials.find(k=>k.id===c.credentialId);
    if(!key||!isDeviceCredential(key)||key.state!=='active'||key.revision!==c.credentialRevision||key.proofKey!==c.proofKey||!sameDeviceBinding(key,c.binding)||!verifyDeviceSignature(key.publicKeySPKI,signature,deviceLoginMessage({serverId:c.binding.serverId,id:c.id,credentialId:c.credentialId,challenge:c.challenge,nonce:c.nonce!})))throw new IdentityRefusal('Device request unavailable.');
    return this.issue('Personal device',c.account,false,()=>{
      try{ingress.check();this.checkDeviceChallenge(c);const current=this.remoteEffective(c.account).credentials.find(k=>k.id===c.credentialId);return !!current&&isDeviceCredential(current)&&current.state==='active'&&current.revision===c.credentialRevision&&sameDeviceBinding(current,c.binding);}catch{return false;}
    },c.proofKey,undefined,{id:key.id,revision:key.revision,accountRevision:c.accountRevision},c.binding);
  }
  verifyDeviceRequest(token:string|undefined,encoded:string|undefined,request:BrowserRequest,handle:unknown):boolean {
    try{const ingress=this.deviceIngress(handle),session=token?this.sessions.get(hash(token)):undefined;
      if(!session?.deviceKeyBinding||!sameDeviceBinding(session.deviceKeyBinding,ingress.binding)||!request.url.startsWith(ingress.binding.origin+'/'))return false;
      ingress.check();return this.verifyRequest(token,encoded,request,'content',true);
    }catch{return false;}
  }
  admitDeviceRemote(token:string|undefined,handle:unknown,meaningfulActivity=true):IdentityTicket|null {
    try{const ingress=this.deviceIngress(handle);return this.admitAudience(token,'personal','private-personal',meaningfulActivity,ingress);}catch{return null;}
  }

  /** Native lane readiness binds entry and confirmation to current in-memory authority. */
  hostEntryEpoch(): number | null {
    return this.stateValue === 'ready' && !this.latchReason && !this.restorePending ? this.store!.epoch : null;
  }

  /** HTTP proof never grants authority or refreshes passive session activity. */
  verifyBrowserRequest(token: string | undefined, encoded: string | undefined, request: BrowserRequest, ceiling?: 'admin'|'content'): boolean {
    return this.verifyRequest(token,encoded,request,ceiling,false);
  }
  private verifyRequest(token:string|undefined,encoded:string|undefined,request:BrowserRequest,ceiling:'admin'|'content'|undefined,deviceLane:boolean):boolean {
    if (!token || this.stateValue !== 'ready') return false;
    const session = this.sessions.get(hash(token));
    const proof = parseBrowserProof(encoded);
    if (Boolean(session?.deviceKeyBinding)!==deviceLane || (ceiling!==undefined&&session?.hostCeiling!==ceiling)||!session?.browserKey || !proof || proof.sessionId !== session.id || !this.bundleLive(session)) return false;
    // A fresh authorized session may recover after rollback; an existing session
    // never lowers its floor, so pruned replay entries cannot become fresh again.
    const now = session.proofClock = Math.max(session.proofClock ?? session.issuedAt, this.now());
    if (Math.abs(now - proof.at) > IDENTITY_PROOF_WINDOW_MS || !validBrowserProof(session.browserKey, proof, request)) return false;
    let nonces = this.browserProofNonces.get(session.id);
    if (!nonces) { nonces = new Map(); this.browserProofNonces.set(session.id, nonces); }
    for (const [nonce, expiry] of nonces) if (expiry < now) nonces.delete(nonce);
    if (nonces.has(proof.nonce) || nonces.size >= 512) return false;
    nonces.set(proof.nonce, proof.at + IDENTITY_PROOF_WINDOW_MS);
    return true;
  }

  /** rb3-r1 (AppArchitect 14:21 CET, R1): why a well-formed phone proof was refused while its session is still LIVE, for the
   *  private listener's 401 ZEROOS-IDENTITY-005 (not a sign-out). Only when the proof is provably signed by THIS session's
   *  browser key for this exact request (signature valid over its own claims): 'clock' = `at` is outside
   *  IDENTITY_PROOF_WINDOW_MS of the session's proof clock (same rule as verifyBrowserRequest); 'proof' = a reused nonce, a
   *  full nonce table, or a claimed body digest that does not match the body sent. null = everything else, and the caller
   *  keeps 001: no live private-personal session, Identity transient, no well-formed proof, another session id, or a
   *  signature that does not verify for this request. A bad signature cannot be told apart from a wrong browser key (a
   *  replaced key or a stale tab, personalResumePage.test.ts), which this browser can never recover from, so it stays a
   *  sign-out. Reads only; ends nothing, records no activity and stores no nonce. */
  remoteProofRefusal(token: string | undefined, encoded: string | undefined, request: BrowserRequest): 'clock' | 'proof' | null {
    if (!this.remoteSessionLive(token)) return null;
    const proof = parseBrowserProof(encoded), session = this.sessions.get(hash(token!));
    if (!proof || !session?.browserKey || proof.sessionId !== session.id || !validBrowserProof(session.browserKey, proof, request)) return null;
    const now = Math.max(session.proofClock ?? session.issuedAt, this.now());
    return Math.abs(now - proof.at) > IDENTITY_PROOF_WINDOW_MS ? 'clock' : 'proof';
  }

  /** Loss of the retained host lane ends Admin, never eligible content or jobs. */
  endHostAdmin() {
    this.cancelBackupCapture();
    this.hostGeneration++;
    for (const session of this.byId.values()) if (session.audience === 'host-local' && session.admin) this.endSession(session.admin, 'revoked');
  }

  async forgetHostSessions() {
    if (this.stateValue === 'disabled') return;
    this.cancelBackupCapture();
    this.hostGeneration++;
    for (const session of this.byId.values()) if (session.audience === 'host-local') this.endBundle(session,'revoked');
    try {
      this.issuanceReady();
      await this.mutate(current => current.rememberedHost?.length === 0 ? current : { ...current, rememberedHost:[] });
    } catch (error) {
      this.denyRememberedHost('all', true);
      throw error;
    }
  }

  revokeAdmin(sessionId: string) {
    this.cancelBackupCapture();
    const session = this.byId.get(sessionId)?.admin;
    if (session) this.endSession(session, 'revoked');
  }

  suspendHost() {
    this.cancelBackupCapture();
    this.hostGeneration++;
    for (const session of this.byId.values()) if (session.audience === 'host-local') this.endBundle(session, 'revoked');
  }

  private endBundle(session: Session, state: 'expired' | 'revoked', ticket: number | null = null) {
    const root = this.byId.get(session.id) ?? session;
    this.endSession(root, state, root === session ? ticket : null);
    if (root.admin) this.endSession(root.admin, state, root.admin === session ? ticket : null);
  }

  private bundleLive(root: Session) {
    const content = this.live(root);
    const admin = root.admin ? this.live(root.admin) : false;
    return content || admin; // Session management only; never route authorization.
  }

  private prune() {
    for (const [id, root] of this.byId) {
      const content = this.live(root), admin = root.admin ? this.live(root.admin) : false;
      if (!content && !admin) { this.byId.delete(id); this.sessions.delete(root.tokenHash); this.browserProofNonces.delete(id); }
    }
    for (const [id, review] of this.reviews) if (review.used || this.now() > review.expiresAt) this.reviews.delete(id);
  }

  /** R4: durably open a new generation before the first admission (and after any clean close). */
  private async ensureAuthRunOpen(actor: Principal) {
    const opened = (store: IdentityStore) => this.openedGeneration !== null && store.authRun.state === 'open' && store.authRun.generation === this.openedGeneration;
    if (opened(this.store!)) return;
    try {
      await this.mutate((current) => {
        if (opened(current)) return current;
        const generation = current.authRun.generation + 1;
        // Recorded inside the chain so a concurrent issuance sees it; a failed write latches.
        this.openedGeneration = generation;
        return this.withActivity({ ...current, authRun: { generation, state: 'open', openedAt: this.iso(), closedAt: null } }, actor, 'auth-run-opened', `generation-${generation}`);
      });
    } catch {
      throw new IdentityRefusal(this.latchReason ?? 'Sign-in could not be recorded safely; nothing was admitted.');
    }
  }

  private endSession(session: Session, state: 'expired' | 'revoked', ticket: number | null = null) {
    if (session.state !== 'active') return;
    session.state = state;
    session.endedAt = this.now();
    session.revokedByTicket = ticket;
    // RB3 L3 (22:06, X L-4): every end of a phone session (expiry, revoke-sessions, block, revoke-device, Super off, restore/latch)
    // tells Helper2's last-seen registry, so the Mac never shows "signed in" for an ended session. Only when no other active session
    // of the same device remains (a device that signed in again stays "signed in"). View-only; never blocks the end.
    const device = session.remoteCredential;
    const sink = this.deviceSignOutSink();
    if (device && sink && ![...this.byId.values()].some(s => s !== session && s.state === 'active' && s.account === session.account && s.remoteCredential?.id === device.id))
      try { void Promise.resolve(sink.signedOut({account: session.account, credentialId: device.id})).catch(() => {}); } catch { /* view-only */ }
    for (const [id, review] of this.reviews) {
      if (review.actorSessionId === session.id && review.actorContext === session.context) this.reviews.delete(id);
    }
    const root = this.byId.get(session.id) ?? session;
    if (root.state !== 'active' && root.admin?.state !== 'active' && !this.ended.includes(root)) {
      this.browserProofNonces.delete(root.id);
      this.ended.push(root);
      if (this.ended.length > ENDED_SESSION_LIMIT) this.ended.shift();
    }
  }

  private live(session: Session, expire = true, selfDeleteFence?:RegisteredPrincipal) {
    if (session.state !== 'active') return false;
    if (session.context === 'personal' && !this.accountEffective(session.account)) {
      if (expire) this.endSession(session, 'revoked');
      return false;
    }
    const at = session.remoteCredential?Math.max(this.remoteClock,this.now()):this.now();
    if(session.remoteCredential){
      this.remoteClock=at;const remote=this.store?this.remoteEnvelope(this.store,session.account):undefined,c=remote?.credentials.find(c=>c.id===session.remoteCredential!.id);
      if(c&&(isDeviceCredential(c)!==Boolean(session.deviceKeyBinding)||isDeviceCredential(c)&&(!this.deviceService||!session.deviceKeyBinding||!sameDeviceBinding(c,session.deviceKeyBinding)||c.serverId!==this.deviceService.serverId||c.origin!==this.deviceService.origin)))return false;
      if((this.remoteChanging.has(session.account)&&session.account!==selfDeleteFence)||this.latchReason||this.restorePending||!this.options.remotePreview||remote?.blocked||!c||c.state!=='active'||c.revision!==session.remoteCredential.revision||this.account(session.account)?.revision!==session.remoteCredential.accountRevision)return false;
    }
    if (this.stateValue !== 'ready' || session.epoch !== this.store!.epoch) return false;
    if (session.remoteCredential ? at - session.lastSeen >= session.lifetime.idleMs || at - session.issuedAt >= session.lifetime.absoluteMs
      : at - session.lastSeen > session.lifetime.idleMs || at - session.issuedAt > session.lifetime.absoluteMs) {
      if (expire) this.endSession(session, 'expired');
      return false;
    }
    return true;
  }

  /** Resolves a presented credential to a server-owned session, or null. */
  admit(token: string | undefined, required: ContextKind = 'personal'): IdentityTicket | null {
    return this.admitAudience(token,required,this.options.listenerAudience,true);
  }
  /** RB3 r3 (Builder delta3 item 2): true only when a well-formed phone session token names no live session for a lasting
   *  reason: never issued in this process (or dropped: signed out, restart), revoked (device, block, sign-out-all),
   *  expired, or bound to an older credential, account revision or store epoch. False while Identity is not ready,
   *  latched, restoring, mid-change for that person, or without the remote preview: those are transient, so the phone
   *  keeps its session and gets the ordinary refusal. Reads only; ends nothing and records no activity. */
  remoteSessionEnded(token:string|undefined):boolean{
    if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token)||this.remoteIdentityTransient(token))return false;
    const session=this.sessions.get(hash(token));if(!session)return true;
    if(session.audience!=='private-personal')return false;
    return !this.live(session,false);
  }
  /** RB3 r3 ruling R-1 (A 02:12, X REVIEW-builder-rb3-delta4 option a): true only when a well-formed phone session token
   *  names a live private-personal session and Identity is not in a transient state. Lets the listener answer 401
   *  ZEROOS-IDENTITY-001 to a live-session request whose proof is missing, malformed or wrong. Reads only; ends nothing. */
  remoteSessionLive(token:string|undefined):boolean{
    if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token)||this.remoteIdentityTransient(token))return false;
    const session=this.sessions.get(hash(token));
    return !!session&&session.audience==='private-personal'&&this.live(session,false);
  }
  /** RB3 r3 (X delta3 review rec. 2): true while Identity cannot give a lasting answer for this phone request: not
   *  ready, latched, restoring, without the remote preview, or mid-change for the person the token names. The listener
   *  keeps the opaque 403 then, so a phone is not signed out by a transient state. Reads only. */
  remoteIdentityTransient(token:string|undefined):boolean{
    if(this.stateValue!=='ready'||this.latchReason||this.restorePending||!this.options.remotePreview||!this.store)return true;
    const session=typeof token==='string'&&token.length>0&&token.length<=200?this.sessions.get(hash(token)):undefined;
    return !!session&&this.remoteChanging.has(session.account);
  }
  /** RB3 r3 (Helper2 NEEDS-r6 item 3; A 01:43 rulings b, c): the waiting phone's request status by credential id, for
   *  GET /enrollment/status after Helper2's enrollmentStatus has verified the browser-key proof and the binding. Reads only
   *  (advances only the monotonic remote clock, like every remote read); no clone, no new stored field.
   *  approved = an active credential of an active, unblocked person; declined = revoked (a Mac decline and a later removal
   *  read the same), cancelled (epoch, auth run, invitation or account revision no longer matches, e.g. a reset or a
   *  cancelled invitation) or the person is blocked, rejected or retired; expired = pending past its expiry on the server
   *  clock; pending = still approvable. null = unknown id, or Identity not ready, latched, restoring or without the remote
   *  preview (transient: the caller keeps its own answer). */
  remoteRequestStatus(credentialId:string):'pending'|'approved'|'declined'|'expired'|null{
    if(this.stateValue!=='ready'||this.latchReason||this.restorePending||!this.options.remotePreview||!this.store||typeof credentialId!=='string'||!credentialId)return null;
    const store=this.store;this.remoteClock=Math.max(this.remoteClock,this.now());
    for(const a of store.accounts){
      if(!isPersonalPrincipal(a.id))continue;
      const env='remote' in a?(a as RegisteredAccount).remote:undefined,c=env?.credentials.find(k=>k.id===credentialId);
      if(!env||!c)continue;
      const s=this.remoteCredentialStatus(store,a.id,c);
      if(s==='expired')return 'expired';
      if(s==='revoked'||s==='cancelled'||env.blocked||a.lifecycle==='blocked'||a.lifecycle==='rejected'||a.lifecycle==='retired')return 'declined';
      return s==='active'?'approved':'pending';
    }
    return null;
  }
  admitRemote(token:string|undefined,meaningfulActivity=true):IdentityTicket|null {return this.admitAudience(token,'personal','private-personal',meaningfulActivity);}
  private admitAudience(token:string|undefined,required:ContextKind,audience:Audience,meaningfulActivity:boolean,device?:{binding:DeviceBinding;check():void;checkLink?:()=>void}):IdentityTicket|null {
    if (!token || this.stateValue !== 'ready') return null;
    const root = this.sessions.get(hash(token));
    const session = required === 'admin' ? root?.admin : root;
    let detached=false;
    const requestValid=()=>{try{if(Boolean(session?.deviceKeyBinding)!==Boolean(device))return false;if(device){if(detached)device.checkLink!();else device.check();if(!session?.deviceKeyBinding||!sameDeviceBinding(session.deviceKeyBinding,device.binding))return false;}return true;}catch{return false;}};
    if (!session || session.audience!==audience || !this.live(session)||!requestValid()) return null;
    if(meaningfulActivity)session.lastSeen = session.remoteCredential?Math.max(this.remoteClock,this.now()):this.now();
    const id = this.nextTicket++;
    this.inflight.set(id, session);
    const ticket:IdentityTicket = {
      id, session,
      valid: () => requestValid()&&(this.live(session) || (session.state === 'revoked' && session.revokedByTicket === id)),
      release: () => { this.inflight.delete(id); },
      // better-chats-1: a /chat run whose own connection closed keeps its session authority (session live, same
      // device binding, link still current) but no longer requires that connection. One-way; nothing is delivered.
      detachIngress: () => {
        if(detached)return true;if(!session||!this.live(session))return false;
        if(device){if(!device.checkLink)return false;try{device.checkLink();}catch{return false;}}
        detached=true;return true;
      },
    };
    this.setupTickets.add(ticket);
    if(session.context==='personal'&&(session.principal==='studio'||isPersonalPrincipal(session.principal))) {
      const principal=session.principal,audience=session.audience,storeId=this.store!.storeId,epoch=this.store!.epoch;
      const account=session.account,accountRevision=this.account(account)!.revision,sessionId=session.id;
      const registered=this.account(account);const partitionId=registered&&'partitionId' in registered?registered.partitionId:undefined;
      const check=()=>{
          if(!requestValid()||this.inflight.get(id)!==session||!this.live(session)||this.store!.storeId!==storeId||this.store!.epoch!==epoch
            ||this.account(account)?.revision!==accountRevision||session.account!==account||session.principal!==principal
            ||session.audience!==audience||session.context!=='personal'||session.id!==sessionId)
            throw new IdentityRefusal('Content admission ended or changed.');
        };
      contentProofs.set(ticket,Object.freeze({principal,partitionId,audience,storeId,epoch,accountRevision,sessionId,
        root:path.dirname(this.options.directory!),check,promptFilterEnabled:()=>{
          check();
          this.issuanceReady();
          return this.promptFilterFor(registered!).on;
        }}));
      featureOwners.set(storeId,new WeakRef(this));
    }
    const ownRoles=isRegisteredPrincipal(session.account)?personRoles(this.store,session.account):null,ownRow=ownRoles?this.account(session.account) as RegisteredAccount:null;
    if(ownRoles?.super&&ownRow&&session.principal===session.account&&session.audience==='private-personal'&&session.remoteCredential&&session.context==='personal'&&ownRow.lifecycle==='active'&&!ownRow.hold&&!ownRow.remote.blocked){
      const account=session.account as RegisteredPrincipal,storeId=this.store!.storeId,epoch=this.store!.epoch,accountRevision=ownRow.revision,grantRevision=ownRoles.revision,grants=Object.freeze([...SUPER_ACTIONS]);
      managementProofs.set(ticket,Object.freeze({principal:account,role:'super',storeId,epoch,accountRevision,sessionId:session.id,grantRevision,grants,check:()=>{
        const current=personRoles(this.store,account),row=this.account(account) as RegisteredAccount|undefined;
        if(!requestValid()||this.remoteChanging.has(account)||this.inflight.get(id)!==session||!this.live(session)||this.store!.storeId!==storeId||this.store!.epoch!==epoch||row?.revision!==accountRevision||row.lifecycle!=='active'||row.hold||row.remote.blocked||!current?.super||current.revision!==grantRevision)throw new IdentityRefusal('Management unavailable.');
      }}));
    }
    return ticket;
  }

  /** Native proof stays in this process and is consumed at one existing owner's frontier. */
  async confirmEffect(ticket:IdentityTicket,raw:ConsequentialEffect,signal?:AbortSignal):Promise<EffectPermit & {check():void}> {
    return this.confirmBoundEffect(ticket,raw,signal);
  }

  // A confirmed key replacement may first commit its exact cleanup rows. Only
  // the already-consumed proof can check that one precomputed store instance.
  // All other effects remain restricted to the original revision.
  private async confirmBoundEffect(ticket:IdentityTicket,raw:ConsequentialEffect,signal?:AbortSignal,settlement?:IdentityStore) {
    const effect=parseConsequentialEffect(raw),session=ticket.session as Session;
    const ready=()=>!signal?.aborted&&!this.requireReady()&&session.context==='admin'&&session.audience==='host-local'&&session.hostCeiling==='admin'&&this.live(session);
    if(!ready()||this.inflight.get(ticket.id)!==session||!this.options.nativeConfirmation?.confirmEffect)throw Error('NATIVE_EFFECT_AUTHORITY');
    const epoch=this.store!.epoch,storeId=this.store!.storeId,revision=this.store!.revision;
    const expires=this.now()+effect.ttlMs,deadline=performance.now()+effect.ttlMs;
    const proof=await this.options.nativeConfirmation.confirmEffect(Object.freeze({operationId:`op_${randomBytes(12).toString('base64url')}`,sessionId:session.id,actor:session.principal,context:'admin',accountRevision:revision,storeId,epoch,effect,...(session.browserKey?{sessionKey:session.browserKey}:{})}),signal);
    let used=false;
    const valid=()=>ready()&&this.store!.epoch===epoch&&this.store!.storeId===storeId&&
      (this.store!.revision===revision||used&&settlement!==undefined&&this.store===settlement&&settlement.revision===revision+1)&&this.now()<expires&&performance.now()<deadline&&proof?.valid()===true;
    if(!valid())throw Error('NATIVE_EFFECT_REFUSED');
    const expected=consequenceBytes(effect);
    return Object.freeze({check:()=>{if(!valid())throw Error('NATIVE_EFFECT_STALE');},consume:(current:ConsequentialEffect)=>{
      if(used)throw Error('NATIVE_EFFECT_SPENT');used=true;
      if(!valid()||consequenceBytes(current)!==expected)throw Error('NATIVE_EFFECT_STALE');
    }});
  }

  context(ticket: IdentityTicket): { status: 'ready'; context: IdentityContextView } {
    return this.contextView(ticket.session);
  }

  /** Passive, synchronous projection: no activity, inflight ticket or expiry side effect.
   * scope=content only reduces scope; it is not a trusted surface identity. */
  observeContext(token: string | undefined, contentOnly = false) {
    if (!token || this.stateValue !== 'ready') return null;
    const root = this.sessions.get(hash(token));
    if (!root) return null;
    const session = !contentOnly && root.admin && this.live(root.admin, false) ? root.admin : root;
    return this.live(session, false) ? this.contextView(session, contentOnly, true) : null;
  }

  private contextView(session: Session, contentOnly = false, passive = false): { status: 'ready'; context: IdentityContextView } {
    return { status: 'ready', context: {
      principal: session.principal, context: session.context, displayName: this.account(session.account)?.displayName??DISPLAY[session.principal]??'Account', audience: session.audience,
      sessionId: session.id, trustedLocalConfirmation: false, account: session.account,
      subcontexts: { content: this.byId.has(session.id) && this.live(this.byId.get(session.id)!, !passive), admin: !contentOnly && Boolean(this.byId.get(session.id)?.admin && this.live(this.byId.get(session.id)!.admin!, !passive)) },
      recoveryRequired: this.recoveryRequired, writer: this.latchReason ? 'latched' : 'ok',
    } };
  }

  directory(ticket: IdentityTicket) {
    if (ticket.session.context !== 'admin') return null;
    const grants = Object.fromEntries(['chat', 'library', 'memory', 'research', 'health', 'images'].map((id) => [id, 'unqualified']));
    return {
      status: 'ready' as const,
      people: this.store!.accounts.map(owner => ({ id: owner.id, displayName: owner.displayName, template: owner.template, lifecycle: owner.lifecycle, hold: owner.hold ? { kind: owner.hold.kind, reason: owner.hold.reason } : null, ...(owner.reason ? { reason: owner.reason } : {}), passkeys: 0, grants, revision: owner.revision })),
      holdNotice: this.store!.recovery ? { kind: 'unknown-targets' as const } : null,
    };
  }

  private sessionView(session: Session) {
    const state = this.bundleLive(session) ? 'active' : session.state;
    const ago = Math.max(0, Math.round((this.now() - (session.endedAt ?? session.lastSeen)) / 60_000));
    const when = ago === 0 ? 'now' : `${ago} min ago`;
    return {
      id: session.id, description: sessionDisplayDescription(session.description), audience: session.audience, state,
      lastActivity: state === 'active' ? `Active ${when}` : `${session.state === 'revoked' ? 'Ended' : 'Expired'} ${when}`,
    };
  }

  sessionsFor(ticket: IdentityTicket, scope: { own: true } | { personId: string }) {
    let principal: Principal;
    if ('own' in scope) principal = ticket.session.account;
    else if (ticket.session.context === 'admin' && this.account(scope.personId)) principal = scope.personId as OwnerAccount['id'];
    else return null;
    const all = [...this.byId.values()].filter((session) => session.principal === principal);
    const active = all.filter((session) => this.bundleLive(session));
    const ended = this.ended.filter((session) => session.principal === principal && !this.bundleLive(session));
    return { status: 'ready' as const, sessions: [...active, ...ended.reverse()].map((session) => this.sessionView(session)) };
  }

  activity(ticket: IdentityTicket) {
    if (ticket.session.context !== 'admin') return null;
    const summary: Record<ActivityKind, string> = {
      'store-initialized': 'Identity store created', 'auth-run-opened': 'Sign-in opened for this zeroOS run',
      'signed-out': 'Signed out of one session', 'signed-out-everywhere': 'Signed out everywhere', 'session-revoked': 'Session revoked',
      'pairing-cleared': 'ZER0 pairing cleared',
      'recovery-hold-applied': 'Recovery hold: zeroOS stopped without closing sign-in', 'restore-hold-applied': 'Restore hold applied', 'hold-released': 'Hold reviewed and released',
      'remote-access-changed': 'Personal remote access changed', 'remote-sign-in-refused': 'Personal sign-in refused',
      'account-provisioned': 'Private account provisioned',
      'super-granted': 'Super turned on for a person', 'super-revoked': 'Super turned off for a person',
      'power-granted': 'Restart and shutdown permission turned on', 'power-revoked': 'Restart and shutdown permission turned off',
      'invite-granted': 'Invite permission turned on', 'invite-revoked': 'Invite permission turned off',
      'feature-changed': 'Personal feature switch changed',
      'prompt-filter-changed': 'Prompt filter changed',
    };
    return { status: 'ready' as const, events: [...this.store!.activity].reverse().map((record) => ({
      id: record.id, at: record.at, actor: record.actor === 'system' ? 'zeroOS' : DISPLAY[record.actor]??this.account(record.actor)?.displayName??'Account', summary: `${summary[record.kind]} · ${record.target}`, result: record.result,
    })) };
  }

  /** RB3 L3: live feature switch for one registered person at the exact account revision a content scope was minted for. */
  personFeatureEnabled(principal:string,accountRevision:number,feature:FeatureKey):boolean{
    if(this.stateValue!=='ready'||!isRegisteredPrincipal(principal)||!isFeatureKey(feature))return false;
    const row=this.account(principal);if(!row||row.revision!==accountRevision)return false;
    // Owner 7 November: baseline access follows account standing, not legacy per-tool flags.
    if(isBaselineFeature(feature))return row.lifecycle==='active'&&!row.hold&&(row as RegisteredAccount).remote.blocked!==true;
    return personRoles(this.store,principal)?.features[feature]===true;
  }
  /** Every sensitive Personal tool operation carries a live roles revision through final delivery or publication. */
  authorizePersonalTool(ticket:IdentityTicket,tool:PersonalTool):{revision:number;tool:PersonalTool;check():void;storageLimitBytes():number|null;prepareStorage():Promise<void>}{
    const account=ticket.session.account;
    const evaluate=()=>{
      if(!isPersonalTool(tool)||!this.privateAuthority.personalTools||!isRegisteredPrincipal(account)||!ticket.valid()||this.remoteChanging.has(account)
        ||ticket.session.audience!=='private-personal'||ticket.session.context!=='personal'||ticket.session.principal!==account||!ticket.session.remoteCredential
        ||this.inflight.get(ticket.id)!==ticket.session||!this.live(ticket.session as Session))throw new PersonalToolRefusal('Personal feature unavailable.');
      const roles=personRoles(this.store,account),row=this.account(account) as RegisteredAccount|undefined;
      const standing=row?.lifecycle==='active'&&!row.hold&&row.remote.blocked!==true;
      if(this.stateValue!=='ready'||!roles||!availablePersonalFeatures(roles,standing,this.privateAuthority)[tool])throw new PersonalToolRefusal('Personal feature unavailable.');
      return roles.revision;
    };
    const revision=evaluate();
    const check=()=>{if(evaluate()!==revision)throw new PersonalToolRefusal('Personal permission changed.');};
    const prepareStorage=async()=>{
      check();
      if(this.store?.personalStorageVersion!==1)await this.mutate(current=>{
        check();
        return current.personalStorageVersion===1?current:{...current,personalStorageVersion:1,revision:current.revision+1};
      });
      check();
    };
    return {revision,tool,check,prepareStorage,storageLimitBytes:()=>{check();return personalStorageLimitBytes(personRoles(this.store,account)!.storageLimitMb);}};
  }

  /** RB3 L3: remote Restart / Safety Shutdown permission. Only a registered Super person with canPower, active, unblocked,
   *  on a live signed-in phone session. The Owner's own phone is not covered (open item for the Owner). */
  authorizePower(ticket:IdentityTicket):{check():void}{
    const session=ticket.session as Session,account=session.account;
    const evaluate=()=>{
      const roles=isRegisteredPrincipal(account)?personRoles(this.store,account):null,row=roles?this.account(account) as RegisteredAccount:null;
      if(this.stateValue!=='ready'||!ticket.valid()||this.inflight.get(ticket.id)!==session||!this.live(session)||session.audience!=='private-personal'||!session.remoteCredential||session.context!=='personal'||session.principal!==account
        ||!roles||!row||!roles.super||!roles.canPower||row.lifecycle!=='active'||row.hold||row.remote.blocked||this.remoteChanging.has(account as RegisteredPrincipal))throw new IdentityRefusal('Power unavailable.');
      return roles.revision;
    };
    const revision=evaluate();
    return Object.freeze({check:()=>{if(evaluate()!==revision)throw new IdentityRefusal('Power unavailable.');}});
  }
  /** RB3 L3 (0007): the signed-in person's own switches for the phone UI (GET /context). Read live from the ticket's own
   *  row only; never another person's. Same answers as the shared route check: the Owner's phone has every feature and
   *  no restart/shutdown permission in this lane. `canPower` is the stored per-person permission (only ever true with
   *  Super); the power routes additionally need the server flag. Undefined when the ticket is not live. */
  personContext(ticket:IdentityTicket):{features:PersonFeatures;availableFeatures?:PersonFeatures;toolGrantRevision?:number;canPower:boolean;capabilities:PersonCapabilities}|undefined{
    if(this.stateValue!=='ready'||!ticket.valid())return undefined;const account=ticket.session.account;
    // RB3 r3 / rb3-r4 (Owner ruling 6): `capabilities.super` is true only for an active registered person holding an explicit
    // stored Super grant (their own store.roles entry), the same on every device and session; `capabilities.invite` needs
    // canInvite on that same record.
    const roles=isRegisteredPrincipal(account)?personRoles(this.store,account):null;if(!roles)return undefined;
    // X review r2 L-3: the effective permission; a held, blocked or not-active person has none (the stored switch is kept).
    const row=this.account(account) as RegisteredAccount|undefined,standing=row?.lifecycle==='active'&&!row.hold&&row.remote?.blocked!==true;
    // rb3-r4: invite is true only for super && canInvite (same standing rule), so it is the same on every device of the person.
    const availableFeatures=availablePersonalFeatures(roles,standing,this.privateAuthority);
    return {features:effectivePersonFeatures(roles.features,standing),...(this.privateAuthority.personalTools?{availableFeatures,toolGrantRevision:roles.revision}:{}),canPower:roles.super&&roles.canPower&&standing,capabilities:{super:roles.super&&standing,invite:roles.super&&roles.canInvite===true&&standing}};
  }
  /** rb3-r4 (Owner ruling 6): may this phone/desktop session create an invite? Only the session's own registered person,
   *  an active (not held, not blocked) Super whose own record has canInvite. No Owner or admin-phone branch: the Owner's
   *  phone has no per-person record, so it reads false. The Mac admin (host) never asks this. */
  private mayInviteFromPhone(ticket:IdentityTicket):boolean{
    const session=ticket.session,account=session.account;
    if(!isRegisteredPrincipal(account)||session.principal!==account)return false;
    const roles=personRoles(this.store,account),row=this.account(account) as RegisteredAccount|undefined;
    return !!roles&&roles.super&&roles.canInvite===true&&!!row&&row.lifecycle==='active'&&!row.hold&&row.remote?.blocked!==true&&!this.remoteChanging.has(account);
  }
  /** rb3-r5 F1: users.invite is listed only while the person's own capabilities.invite is true (Super with Can invite). */
  managementContext(ticket:IdentityTicket):ManagementContext|undefined{try{const p=identityManagementProof(ticket),invite=this.personContext(ticket)?.capabilities.invite===true;return {version:1,grantRevision:p.grantRevision,actions:p.grants.filter(a=>a!=='users.invite'||invite)};}catch{return undefined;}}
  /** Current host-only setup projection. A copied ticket is not an issued admission. */
  /** Same issued local ticket/native owner as setup; remote enablement is not required. */
  private assertPrivateConnectionTicket(ticket:IdentityTicket,binding:RequiredRootBinding){
    this.issuanceReady();const root=path.dirname(this.options.directory??'');
    if(!this.setupTickets.has(ticket)||this.inflight.get(ticket.id)!==ticket.session||!this.live(ticket.session as Session)||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||ticket.session.hostCeiling!=='admin'||binding.selection.root!==root||this.account(STUDIO_ID)?.hold)throw new IdentityRefusal('Trusted local host configuration required.');
    binding.assertRoot(root);return root;
  }
  privateConnectionSetup(ticket:IdentityTicket,binding:RequiredRootBinding):PrivateConnectionView {return this.privateConnectionStored(ticket,binding).view;}
  /** Connection09 W61: the stored associatedApps slot is host-file custody only. The view (browser projection) never carries it. */
  private privateConnectionStored(ticket:IdentityTicket,binding:RequiredRootBinding):{view:PrivateConnectionView;stored:PrivateConnectionProfile|null} {
    const root=this.assertPrivateConnectionTicket(ticket,binding),file=path.join(binding.selection.configurationDirectory,'config.json'),raw=readFileSync(file,'utf8');binding.assertConfigurationFile(file,raw);
    const selected=JSON.parse(raw);if(selected.dataRoot!==root)throw new IdentityRefusal('Configuration root differs.');
    const stored=selected.privateConnection?parsePrivateConnection(selected.privateConnection,true) as PrivateConnectionProfile:null;
    if(stored&&stored.storeId!==this.store!.storeId)throw new IdentityRefusal('Profile belongs to another store.');
    let associationProposal:PrivateConnectionView['associationProposal'];
    if(stored)try{associationProposal={sha256:readAssociationProposal(binding,stored.storeId,hash(raw),this.store!.revision).sha256};}catch{/* Invalid/missing host input is never browser-visible app data. */}
    return {stored,view:{status:'ready',root,storeId:this.store!.storeId,epoch:this.store!.epoch,revision:this.store!.revision,configurationSha256:hash(raw),profile:stored&&withoutAssociatedApps(stored),legacyOrigin:binding.selection.personalPreview?LEGACY_PRIVATE_ORIGIN:null,...(associationProposal?{associationProposal}:{})}};
  }
  /** Only a spent or explicitly revoked claim may enter the foreground
   * read-only check. No inference from a local expiry or a missing account. */
  private phoneSettingsKeys(){
    const invites=this.store!.mobileInvitations??[],mints=this.store!.deviceKeyMints??[];
    if(invites.some(r=>this.mobileInvitationOwners.has(r.operationId)||!invitationTerminal(r))||
       mints.some(r=>this.deviceMintOwners.has(r.operationId)||!deviceMintTerminal(r)))
      throw new IdentityRefusal('Finish the pending phone setup before changing network settings.');
    const result=(r:MobileInvitationRecord|DeviceKeyMintRecord)=>{
      const cleaned=r.keyId!==null&&this.confirmedInvitationKeys.has(r.operationId+':'+r.keyId);
      const row=this.store!.accounts.find(a=>a.id===r.targetId);
      const invite=row&&'remote' in row?row.remote.invitations.find(i=>i.id===r.invitationId):undefined;
      // Pruning a spent invitation must not strand its active, exactly bound phone.
      // This permits a read-only check, never proof of cleanup by itself.
      const canVerify=r.stage==='prepared'&&(invite
        ?isDeviceInvitation(invite)&&(invite.state==='spent'||invite.state==='revoked')
        :!!row&&'remote' in row&&row.remote.credentials.some(c=>isDeviceCredential(c)&&c.state==='active'&&
          c.invitationId===r.invitationId&&c.serverId===r.binding.serverId&&c.origin===r.binding.origin));
      return {receipt:{operationId:r.operationId,keyId:r.keyId,binding:r.binding,cleanup:r.cleanup},cleaned,canVerify};
    };
    return [...invites.map(result),...mints.map(result)];
  }
  async configurePrivateConnection(ticket:IdentityTicket,binding:RequiredRootBinding,input:unknown,signal?:AbortSignal,stopped?:import('./supervisor.js').StoppedHostConfiguration):Promise<PrivateConnectionView>{
    const authorize=()=>this.preparePrivateConnection(ticket,binding,input,signal,!!stopped);
    return stopped?stopped({kind:'private-connection',authorize}):(await authorize()).publish();
  }
  private async preparePrivateConnection(ticket:IdentityTicket,binding:RequiredRootBinding,input:unknown,signal:AbortSignal|undefined,retirePrivateTransport:boolean){
    // Every authority read stays on privateConnectionSetup (the counted/drift-checked seam). The stored slot is read separately
    // and is only used when it comes from the exact configuration bytes this proposal was made against.
    const initial=this.privateConnectionSetup(ticket,binding),{view:slotView,stored}=this.privateConnectionStored(ticket,binding);
    if(slotView.configurationSha256!==initial.configurationSha256)throw new IdentityRefusal('Stale configuration proposal.');
    if(!input||typeof input!=='object'||Array.isArray(input))throw new IdentityRefusal('Closed profile proposal required.');
    const keys=Object.keys(input).sort().join(','),associationOnly=keys==='associationProposalSha256,configurationSha256,expectedRevision',routeOnly=keys==='configurationSha256,expectedRevision,routeAction',modeOnly=keys==='configurationSha256,expectedRevision,serviceMode';
    if(!associationOnly&&!routeOnly&&!modeOnly&&keys!=='configurationSha256,expectedRevision,profile')throw new IdentityRefusal('Closed profile proposal required.');
    const proposal=input as {configurationSha256:string;expectedRevision:number;profile?:unknown;associationProposalSha256?:unknown;routeAction?:unknown;serviceMode?:unknown};
    if(proposal.configurationSha256!==initial.configurationSha256||proposal.expectedRevision!==initial.revision)throw new IdentityRefusal('Stale configuration proposal.');
    if(associationOnly&&(!stored||typeof proposal.associationProposalSha256!=='string'||! /^[a-f0-9]{64}$/.test(proposal.associationProposalSha256)))throw new IdentityRefusal('Prepared phone association required.');
    if(modeOnly&&(!stored||!isPrivateServiceMode(proposal.serviceMode)||proposal.serviceMode===stored.serviceMode))throw new IdentityRefusal('A different supported mode and saved private profile are required.');
    // 205 S8-a D2b (gate §9.1): with no stored profile, select-current publishes the shared fixed profile plus the route in this
    // one write, only on a store born with the remote section (D3 refuses schema 2). Every other route-only case is unchanged.
    if(routeOnly&&!stored&&(proposal.routeAction!=='select-current'||!this.store!.remote))throw new IdentityRefusal('A selected loopback private profile is required.');
    if(routeOnly&&stored&&(stored.bindAddress!=='127.0.0.1'||stored.listenPort===undefined))throw new IdentityRefusal('A selected loopback private profile is required.');
    if(routeOnly&&proposal.routeAction!=='select-current'&&proposal.routeAction!=='remove')throw new IdentityRefusal('Closed route action required.');
    if(routeOnly&&proposal.routeAction==='remove'&&!stored?.routeBinding)throw new IdentityRefusal('No saved private route.');
    const readOwnRoute=async()=>parsePrivateRouteStatus(await (this.options.observePrivateRoute??observePrivateRoute)(signal));
    if(signal?.aborted)throw new IdentityRefusal('Configuration cancelled.');
    const route=routeOnly?(proposal.routeAction==='remove'?undefined:await readOwnRoute()):stored?.routeBinding;
    const checkOwnRoute=async()=>{if(routeOnly&&route&&JSON.stringify(await readOwnRoute())!==JSON.stringify(route))throw new IdentityRefusal('This computer’s private route changed.');};
    const prepared=associationOnly?readAssociationProposal(binding,initial.storeId,initial.configurationSha256,initial.revision):undefined;
    if(prepared&&prepared.sha256!==proposal.associationProposalSha256)throw new IdentityRefusal('Prepared phone association changed.');
    // The proposal can never carry associatedApps (parsePrivateConnection(stored=false) refuses it). A republish keeps the
    // previous stored slot only for the same rpId (the AASA is served for that RP); an rpId change drops it (X review C09 L1).
    // check() below pins the configuration bytes it was read from; the effect text discloses kept/dropped to the Owner.
    const proposed=modeOnly?{...stored!,serviceMode:proposal.serviceMode}:associationOnly?stored!:routeOnly?stored??fixedPrivateProfile(initial.storeId):parsePrivateConnection(proposal.profile);
    if(!modeOnly&&proposed.serviceMode!==(stored?.serviceMode??'personal-text-projects'))throw new IdentityRefusal('Change personal tools using the service setting.');
    const slotApps=stored?.associatedApps?.webcredentials.length??0,keepApps=slotApps>0&&stored!.rpId===proposed.rpId;
    const profile={...proposed,...(route?{version:2 as const,routeBinding:route}:{}),storeId:initial.storeId,...(keepApps?{associatedApps:stored!.associatedApps}:{}),...(prepared?{associatedApps:prepared.associatedApps}:{})} as PrivateConnectionProfile;
    if(routeOnly&&!route){delete profile.routeBinding;profile.version=1;}
    parsePrivateConnection(profile,true);
    const appsText=keepApps?`kept (${slotApps})`:slotApps?`dropped (${slotApps}) because the RP changed`:'none';
    const check=()=>{
      if(signal?.aborted)throw new IdentityRefusal('Configuration cancelled.');
      const current=this.privateConnectionSetup(ticket,binding);
      if(current.configurationSha256!==initial.configurationSha256||current.storeId!==initial.storeId||current.epoch!==initial.epoch||current.revision!==initial.revision)throw new IdentityRefusal('Configuration authority changed.');
      if(prepared){const currentFile=readAssociationProposal(binding,initial.storeId,initial.configurationSha256,initial.revision);if(currentFile.sha256!==prepared.sha256||currentFile.identity!==prepared.identity)throw new IdentityRefusal('Prepared phone association changed.');}
      const enrolled=enrolledAuthority(this.store);
      if(enrolled&&!sameEnrolled(enrolled,profile))throw new IdentityRefusal('Enrolled origin/RP migration is not authorized.');
    };
    check();
    const previous=stored?.routeBinding;
    const routeText=!routeOnly?'':!route?`Remove the saved private route after restart. Network: ${previous!.tailnetDnsName}. Node: ${previous!.nodeId}. Address: ${previous!.ipv4}. Private access will remain unavailable until a route is selected again. Accounts, passkeys and content stay unchanged. No service starts now.`:previous?`Replace the saved private route after restart. Previous network: ${previous.tailnetDnsName}; node: ${previous.nodeId}; address: ${previous.ipv4}. New network: ${route.tailnetDnsName}; node: ${route.nodeId}; address: ${route.ipv4}. No service starts now.`:`Use this computer’s Tailscale connection for private access after restart. Network: ${route.tailnetDnsName}. Node: ${route.nodeId}. Address: ${route.ipv4}. No service starts now.`;
    const {stagePrivateConnection,nextPrivateConnectionConfig}=await import('./config.js');
    const savePhone=await (await import('./p3InvitationCustody.js')).planPhoneSettingsSave(binding,initial.storeId,
      hash(nextPrivateConnectionConfig(readFileSync(path.join(binding.selection.configurationDirectory,'config.json'),'utf8'),profile)),
      ()=>this.phoneSettingsKeys(),this.options.invitationProvider?.()??null);
    if(savePhone?.effect&&!retirePrivateTransport)throw new IdentityRefusal('Stop private transport before updating phone settings.');
    const modeText=(profile.serviceMode===PERSONAL_TOOLS_MODE?'Enable Personal tools after restart. People get their own Library, Memory and individually granted tools.':'Turn off personal tools after restart. Chat stays available.');
    const phoneText=(savePhone.effect?.requiresVerification?' Check used invitation keys with Tailscale before saving. No keys will be deleted.':'')+(savePhone.effect?' Keep the existing invitation client and paired phones. If interrupted, confirm this same setting again to finish.':'');
    const details=modeOnly?modeText:prepared?`Replace only the phone app association for next process selection. Previous: ${stored?.associatedApps?.webcredentials.join(', ')||'none'}. New: ${prepared.associatedApps.webcredentials[0]}. Other connection settings, accounts and passkeys stay unchanged. No service starts.`:`Save only for next process selection. No service starts. Root: ${initial.root}. Origin: ${profile.origin}. RP: ${profile.rpId}. Bind: ${profile.bindAddress}.${profile.listenPort!==undefined?` Listen port: ${profile.listenPort} (loopback; a local forwarder carries 443).`:''} Revision: ${initial.revision}. Associated apps: ${appsText}.${routeText?' '+routeText:''}`;
    const effect=effectDescriptor('identity.remote','Private connection profile',details+phoneText+(retirePrivateTransport?' The private connection will pause while these settings are saved. Restart zeroOS to apply them.':''),{root:initial.root,storeId:initial.storeId,epoch:initial.epoch,revision:initial.revision,configurationSha256:initial.configurationSha256,profile,...(savePhone?.effect?{invitation:savePhone.effect}:{}),...(retirePrivateTransport?{retirement:'owned-private-transport'}:{}),...(routeOnly?{routeAction:proposal.routeAction}:{}),...(prepared?{proposal:{sha256:prepared.sha256,identity:prepared.identity}}:{})},120000);
    const proof=await this.confirmEffect(ticket,effect,signal);check();await checkOwnRoute();
    await savePhone.verify?.(()=>{check();proof.check();savePhone.check();},signal);
    const {publishPrivateConnection,privateConnectionCertificatePaths}=await import('./config.js');if(profile.certificate.provider==='external-pem')privateConnectionCertificatePaths(binding,profile);let published='',publishedIdentity:readonly[number,number]|undefined;
    const publicationFile=path.join(binding.selection.configurationDirectory,'config.json');
    let consumed=false;
    const consume=()=>{check();proof.check();if(!consumed){proof.consume(effect);consumed=true;}};
    return {
      check:async()=>{check();proof.check();await checkOwnRoute();check();proof.check();savePhone?.check();},
      consumeBeforeRetirement:consume,
      published:()=>{
        proof.check();this.issuanceReady();
        if(signal?.aborted||!this.setupTickets.has(ticket)||this.inflight.get(ticket.id)!==ticket.session||!this.live(ticket.session as Session)||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||ticket.session.hostCeiling!=='admin'||this.account(STUDIO_ID)?.hold||this.store!.storeId!==initial.storeId||this.store!.epoch!==initial.epoch||this.store!.revision!==initial.revision)throw new IdentityRefusal('Configuration settlement authority changed.');
        const identityFile=path.join(initial.root,'identity/store.json'),identityStat=lstatSync(identityFile);
        if(!identityStat.isFile()||identityStat.isSymbolicLink()||identityStat.nlink!==1||realpathSync(identityFile)!==identityFile||readFileSync(identityFile,'utf8')!==this.diskBytes)throw new IdentityRefusal('Configuration settlement Identity changed.');
        savePhone?.published();
        const stat=lstatSync(publicationFile);
        if(!publishedIdentity||!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||realpathSync(publicationFile)!==publicationFile||stat.dev!==publishedIdentity[0]||stat.ino!==publishedIdentity[1]||readFileSync(publicationFile,'utf8')!==published)throw new IdentityRefusal('Published configuration changed before settlement.');
      },
      publish:async()=>{
        await this.mutate(async current=>{if(routeOnly){check();proof.check();await checkOwnRoute();}check();proof.check();const file=path.join(binding.selection.configurationDirectory,'config.json'),raw=readFileSync(file,'utf8');
          savePhone?.check();
          if(savePhone?.commit){
            const stage=stagePrivateConnection(binding,raw,profile);
            try{
              if(hash(stage.next)!==savePhone.effect.nextHash)throw new IdentityRefusal('Phone settings changed.');
              savePhone.commit(()=>{stage.check();consume();binding.retireConfiguration();});
              stage.commit();published=stage.next;savePhone.published();
            }finally{stage.discard();}
          }else published=publishPrivateConnection(binding,raw,profile,consume);
          const stat=lstatSync(file);publishedIdentity=[stat.dev,stat.ino];return current;});
        const {associationProposal:_pending,...view}=initial;
        return {...view,status:'restart-required' as const,configurationSha256:hash(published),profile:withoutAssociatedApps(profile)};
      }
    };
  }
  /** 205 S8-e (gate §9.3, D6): the public root certificate of the workspace's private CA, read only through the existing
   *  existingPrivateCa custody checks (which read root.crt and only the metadata of root.key). Never returns root.key. */
  async privateCaCertificate(ticket:IdentityTicket,binding:RequiredRootBinding){
    this.assertPrivateConnectionTicket(ticket,binding);
    const {existingPrivateCa}=await import('./privateTransport.js'),{X509Certificate}=await import('node:crypto');
    const bytes=await existingPrivateCa(path.join(binding.selection.workspaceParent,'private-ca'));
    this.assertPrivateConnectionTicket(ticket,binding);
    return {certificate:bytes.toString('utf8'),sha256:new X509Certificate(bytes).fingerprint256};
  }
  /** 206 route 2 (S8-d, docs/architecture-gates/2026-12-08-206-route2-name-service.md): the live state of zeroOS's own
   *  name service, read-only from the launcher child's status file in the release's runtime folder. Starts nothing. */
  async privateDnsStatus(ticket:IdentityTicket,binding:RequiredRootBinding):Promise<import('../shared/contracts/privateDns.js').PrivateDnsStatus>{
    const ipv4=this.privateConnectionSetup(ticket,binding).profile?.routeBinding?.ipv4,release=binding.selection.personalAccess?.release;
    const {readPrivateDnsStatus}=await import('./privateDnsStatus.js');
    const status=!ipv4?{state:'not-set-up' as const,lastAnsweredAt:null,answeredBefore:false}:release?readPrivateDnsStatus(release,ipv4):{state:'unknown' as const,lastAnsweredAt:null,answeredBefore:false};
    this.assertPrivateConnectionTicket(ticket,binding);
    return status;
  }
  /** Separate phone-service setup uses the same issued host ticket and fresh native owner. */
  async p3SetupView(ticket:IdentityTicket,binding:RequiredRootBinding){
    const base=this.privateConnectionSetup(ticket,binding),{loadP3Artifacts}=await import('./p3Artifacts.js'),{readP3Custody,P3CustodyUnavailable}=await import('./p3Custody.js'),{P3ArtifactUnavailable}=await import('./p3NativePeer.js');
    const release=(binding.selection.personalAccess??binding.selection.personalPreview)?.release;
    let custody:import('./p3Custody.js').P3CustodyView|{state:'not-set-up'|'old-data'|'no-package'}|{state:'incomplete';finish:boolean}={state:'unavailable'},provider:import('./p3InvitationCustody.js').P3ProviderView={state:'unavailable'};
    // 205 S8-a (gate §5.8): name the state instead of 'unavailable'. A schema-2 store (no remote section) is refused, never
    // converted (D3); an installed Personal package without a stored profile is 'not-set-up' (loadPersonalAccess would be null).
    if(!release)custody={state:'no-package'};
    else if(!this.store!.remote)custody={state:'old-data'};
    // 205 S8-b (gate §6): an unfinished Connect reads 'incomplete' (never ready), with Finish only when just the profile is missing.
    else if(!base.profile&&binding.selection.personalAccess!==undefined)custody=await this.p3Unfinished(binding,base.storeId,release,false)??{state:'not-set-up'};
    else try{const artifacts=await loadP3Artifacts(binding,release);if(artifacts){const selected=readP3Custody(binding,base.storeId,artifacts);custody=selected?.view??{state:'absent'};if(selected?.view.state==='configured'){const {readP3InvitationCustody}=await import('./p3InvitationCustody.js');try{provider=readP3InvitationCustody(binding,base.storeId,selected,artifacts).view;}catch{/* Optional provider custody does not disable the existing service. */}}}}catch(error){if(!(error instanceof P3CustodyUnavailable)&&!(error instanceof P3ArtifactUnavailable))throw error;}
    if(release&&base.profile&&binding.selection.personalAccess!==undefined&&(custody.state==='unavailable'||custody.state==='absent'))custody=await this.p3Unfinished(binding,base.storeId,release,true)??custody;
    this.assertPrivateConnectionTicket(ticket,binding);
    return {status:'ready' as const,storeId:base.storeId,epoch:base.epoch,revision:base.revision,configurationSha256:base.configurationSha256,custody,provider};
  }
  /** 205 S8-b (§6): this store's unfinished-Connect state, or null when there is nothing unfinished. Read-only. With a stored
   *  profile: a slot without its record, or saved invite key files without a slot. Without one: any slot; finish only when the
   *  configured record and the saved invite key are exactly bound to the config.json that saving the fixed profile would write. */
  private async p3Unfinished(binding:RequiredRootBinding,storeId:string,release:string,profiled:boolean):Promise<{state:'incomplete';finish:boolean}|null>{
    const {p3SlotPresence,readP3Custody}=await import('./p3Custody.js'),{p3InvitationCustodyPaths,p3ConnectCredentialsBound}=await import('./p3InvitationCustody.js');
    // A workspace that cannot hold custody has nothing unfinished; Connect itself refuses there (planP3ConnectCustody).
    let present:ReturnType<typeof p3SlotPresence>;try{present=p3SlotPresence(binding,storeId,p3InvitationCustodyPaths(binding,storeId).slot);}catch{return null;}
    if(profiled)return (present.p3&&!present.bundle)||(!present.p3&&present.provider)?{state:'incomplete',finish:false}:null;
    if(!present.p3&&!present.provider)return null;
    let finish=false;
    try{const {loadP3Artifacts}=await import('./p3Artifacts.js'),{nextPrivateConnectionConfig}=await import('./config.js'),artifacts=await loadP3Artifacts(binding,release,storeId),persisted=artifacts?readP3Custody(binding,storeId,artifacts):null;
      if(persisted?.view.state==='configured'){const file=path.join(binding.selection.configurationDirectory,'config.json'),raw=readFileSync(file,'utf8');binding.assertConfigurationFile(file,raw);
        finish=phoneSetupProfiles(storeId,this.store!.accounts).some(profile=>{
          try{return p3ConnectCredentialsBound(binding,storeId,persisted,hash(nextPrivateConnectionConfig(raw,profile)))!==null;}
          catch{return false;}
        });}
    }catch{finish=false;}
    return {state:'incomplete',finish};
  }
  async configureP3Setup(ticket:IdentityTicket,binding:RequiredRootBinding,input:unknown,signal:AbortSignal|undefined,stopped:import('./supervisor.js').StoppedHostConfiguration){
    const operation=input&&typeof input==='object'&&!Array.isArray(input)?(input as {operation?:unknown}).operation:undefined;
    if(operation==='connect'||operation==='start-over'||operation==='finish')return this.connectP3(ticket,binding,input as Record<string,unknown>,signal,stopped);
    return this.configureP3Operation(ticket,binding,input,signal,stopped,false);
  }
  /** L262 keeps Start again on the existing stopped host owner, with local custody as its only publication. */
  private async connectP3(ticket:IdentityTicket,binding:RequiredRootBinding,input:Record<string,unknown>,signal:AbortSignal|undefined,stopped:import('./supervisor.js').StoppedHostConfiguration){
    if(!stopped)throw new IdentityRefusal('Stopped host configuration required.');
    if(this.p3ConfigurationBusy||this.mobileInvitationBusy||this.mobileInvitationOwners.size)throw new IdentityRefusal('Phone setup is busy.');
    const {P3ConnectRefusal,tailnetAdmin,serverKeyDescription,phoneClientDescription}=await import('./p3EasySetup.js');
    const operation=input.operation as 'connect'|'start-over'|'finish',finish=operation==='finish',startOver=operation==='start-over';
    const closed=exactKeys(input,['operation','expectedRevision','configurationSha256',...(operation==='connect'?['setupKey','networkId']:[])]),expectedRevision=input.expectedRevision,configurationSha256=input.configurationSha256;
    // The person's two values are captured once; the body object is not kept.
    const setupKey=operation==='connect'?input.setupKey:undefined,networkId=operation==='connect'?input.networkId:undefined;
    this.p3ConfigurationBusy=true;let publicationAttempted=false;
    type SetupView=import('../shared/contracts/p3Setup.js').P3SetupView;
    type SetupResult=Omit<SetupView,'custody'>&{custody:SetupView['custody']|import('./p3Custody.js').P3CustodyView};
    try{return await stopped<SetupResult>({kind:'p3-setup',authorize:async()=>{
      const initial=await this.p3SetupView(ticket,binding),access=binding.selection.personalAccess,state=initial.custody;
      if(state.state==='old-data')throw new IdentityRefusal('This data was made by an older setup and cannot connect iPhones in this version.');
      if(!closed||expectedRevision!==initial.revision||configurationSha256!==initial.configurationSha256||!access)throw new IdentityRefusal('Stale phone setup proposal.');
      const configFile=path.join(binding.selection.configurationDirectory,'config.json'),configBytes=readFileSync(configFile,'utf8'),configStat=lstatSync(configFile),rootStat=lstatSync(binding.selection.root);binding.assertConfigurationFile(configFile,configBytes);
      const selected=JSON.parse(configBytes) as {privateConnection?:unknown},stored=selected.privateConnection?parsePrivateConnection(selected.privateConnection,true) as PrivateConnectionProfile:null;
      const profiles=phoneSetupProfiles(initial.storeId,this.store!.accounts);
      const fixed=stored?{...fixedPrivateProfile(initial.storeId),serviceMode:stored.serviceMode}:profiles[0];
      if(operation==='connect'?!(state.state==='not-set-up'||state.state==='absent'):operation==='start-over'?state.state!=='incomplete':!(state.state==='incomplete'&&state.finish&&!stored))throw new IdentityRefusal('Stale phone setup proposal.');
      const authority=()=>{
        this.assertPrivateConnectionTicket(ticket,binding);
        if(signal?.aborted||this.store!.storeId!==initial.storeId||this.store!.epoch!==initial.epoch||this.store!.revision!==initial.revision)throw new IdentityRefusal('Phone setup authority changed.');
        const raw=readFileSync(configFile,'utf8');binding.assertConfigurationFile(configFile,raw);if(raw!==configBytes||hash(raw)!==initial.configurationSha256)throw new IdentityRefusal('Phone setup configuration changed.');
      };
      authority();
      const {nextPrivateConnectionConfig,stagePrivateConnection,publishPrivateConnection}=await import('./config.js');
      const done=(finalSha256:string,custody:import('./p3Custody.js').P3CustodyView,fingerprint:string)=>({status:'restart-required' as const,storeId:initial.storeId,epoch:initial.epoch,revision:initial.revision,configurationSha256:finalSha256,custody,provider:{state:'configured' as const,fingerprint}});
      const settled=(finalConfig:string,files:()=>void)=>{
        if(signal?.aborted||!this.setupTickets.has(ticket)||this.inflight.get(ticket.id)!==ticket.session||!this.live(ticket.session as Session)||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||ticket.session.hostCeiling!=='admin'||this.account(STUDIO_ID)?.hold||this.store!.storeId!==initial.storeId||this.store!.epoch!==initial.epoch||this.store!.revision!==initial.revision)throw new IdentityRefusal('Phone setup settlement authority changed.');
        const root=lstatSync(binding.selection.root),config=lstatSync(configFile),identityFile=path.join(binding.selection.root,'identity/store.json'),identity=lstatSync(identityFile);
        if(root.dev!==rootStat.dev||root.ino!==rootStat.ino||realpathSync(binding.selection.root)!==binding.selection.root||!config.isFile()||config.isSymbolicLink()||config.nlink!==1||realpathSync(configFile)!==configFile||readFileSync(configFile,'utf8')!==finalConfig||(finalConfig===configBytes&&(config.dev!==configStat.dev||config.ino!==configStat.ino))||!identity.isFile()||identity.isSymbolicLink()||identity.nlink!==1||realpathSync(identityFile)!==identityFile||readFileSync(identityFile,'utf8')!==this.diskBytes)throw new IdentityRefusal('Phone setup settlement changed.');
        files();
      };
      if(startOver){
        const {planP3SetAside}=await import('./p3Custody.js');
        const {p3InvitationCustodyPaths}=await import('./p3InvitationCustody.js');
        const aside=planP3SetAside(binding,initial.storeId,p3InvitationCustodyPaths(binding,initial.storeId).slot);
        const effect=effectDescriptor('identity.remote','Start iPhone setup again',
          'Start iPhone setup again. zeroOS moves the unfinished setup files aside on this computer. Your Tailscale network stays as it is.',
          {storeId:initial.storeId,epoch:initial.epoch,revision:initial.revision,configurationSha256:initial.configurationSha256,operation,previous:aside.serverIds},120000);
        let proof:Awaited<ReturnType<typeof this.confirmEffect>>;
        try{proof=await this.confirmEffect(ticket,effect,signal);}catch{throw new P3ConnectRefusal('E11');}
        let consumed=false;
        const check=async()=>{authority();proof.check();aside.check();};
        const consume=()=>{authority();proof.check();aside.check();if(!consumed){proof.consume(effect);consumed=true;}};
        await check();
        return {check,consumeBeforeRetirement:consume,published:()=>{proof.check();this.issuanceReady();settled(configBytes,aside.published);},publish:async()=>{
          await this.mutate(async current=>{
            await check();consume();publicationAttempted=true;
            try{aside.move();}catch{throw new P3ConnectRefusal('E9');}
            finally{binding.retireConfiguration();}
            return current;
          });
          return {status:'restart-required' as const,storeId:initial.storeId,epoch:initial.epoch,revision:initial.revision,configurationSha256:initial.configurationSha256,
            custody:{state:stored?'absent' as const:'not-set-up' as const},provider:{state:'absent' as const},
            cleanup:{dedicated:true,items:aside.serverIds.flatMap(id=>[
              {kind:'device' as const,name:'zeroos-'+id},{kind:'key' as const,name:serverKeyDescription(id)},{kind:'client' as const,name:phoneClientDescription(id)},
            ])}};
        }};
      }
      // Only Connect and Finish publish a profile or need the pinned setup peers.
      if(stored){
        const {version:_version,routeBinding:_route,...rest}=stored,{version:_fixedVersion,...fixedRest}=fixed;
        if(!isDeepStrictEqual(rest,fixedRest))throw new P3ConnectRefusal('EP');
      }
      const {loadP3Artifacts}=await import('./p3Artifacts.js'),artifacts=await loadP3Artifacts(binding,access.release,initial.storeId);if(!artifacts)throw new IdentityRefusal('Phone setup artifacts unavailable.');
      if(finish){
        // Finish (§6): only the missing profile; no setup key, nothing on Tailscale.
        const {readP3Custody}=await import('./p3Custody.js'),{p3ConnectCredentialsBound}=await import('./p3InvitationCustody.js'),persisted=readP3Custody(binding,initial.storeId,artifacts);
        if(persisted?.view.state!=='configured')throw new IdentityRefusal('Stale phone setup proposal.');
        // Resume only the exact configuration bound to the original confirmation.
        const match=profiles.flatMap(profile=>{
          try{return [{profile,fingerprint:p3ConnectCredentialsBound(binding,initial.storeId,persisted,hash(nextPrivateConnectionConfig(configBytes,profile)))}];}
          catch{return [];}
        }).find(item=>item.fingerprint!==null);
        if(!match||match.fingerprint===null)throw new IdentityRefusal('Stale phone setup proposal.');
        const {profile:resumeProfile,fingerprint}=match;
        const effect=effectDescriptor('identity.remote','Finish iPhone access','Finish iPhone access. zeroOS saves the phone settings the last setup did not save. Nothing is sent to Tailscale. Afterwards, turn zeroOS on.'+phoneSetupNotice(resumeProfile),{storeId:initial.storeId,epoch:initial.epoch,revision:initial.revision,configurationSha256:initial.configurationSha256,operation,recordSha256:persisted.view.state==='configured'?persisted.view.recordSha256:null,profile:resumeProfile},120000);
        let proof:Awaited<ReturnType<IdentityRuntime['confirmEffect']>>;try{proof=await this.confirmEffect(ticket,effect,signal);}catch{throw new P3ConnectRefusal('E11');}
        let consumed=false;const consume=()=>{authority();proof.check();persisted.check();if(!consumed){proof.consume(effect);consumed=true;}};
        const check=async()=>{authority();proof.check();persisted.check();};await check();
        let published='';
        return {check,consumeBeforeRetirement:consume,published:()=>{proof.check();this.issuanceReady();settled(published,()=>{artifacts.assertFilesCurrentSync();persisted.checkFiles();});},publish:async()=>{
          await this.mutate(async current=>{await check();publicationAttempted=true;published=publishPrivateConnection(binding,configBytes,resumeProfile,consume);return current;});
          return done(hash(published),persisted.view,fingerprint);
        }};
      }
      // Connect. E1 and E4 (shape) refuse before any request.
      if(!stored)nextPrivateConnectionConfig(configBytes,fixed); // Check size before any remote effects.
      const admin=tailnetAdmin(setupKey,networkId,this.options.p3TailnetExchange,signal);
      const {planP3ConnectCustody}=await import('./p3Custody.js'),{stageP3ConnectCredentials}=await import('./p3InvitationCustody.js');
      const plan=planP3ConnectCustody(binding,initial.storeId,artifacts,signal);
      // §5.3: every zeroOS-only check, read-only, before the native confirmation. A refusal writes nothing anywhere.
      const inspection=await admin.inspect();authority();plan.check();
      await admin.validate(plan.serverId);authority();
      const effect=effectDescriptor('identity.remote','Connect iPhone access',
        'Connect iPhone access. zeroOS will set the access rules of your new Tailscale network (it is empty), connect this computer to it, create a key for inviting iPhones, and save the phone settings. The setup key is used now and not saved. Afterwards, turn zeroOS on.'+phoneSetupNotice(fixed),
        {storeId:initial.storeId,epoch:initial.epoch,revision:initial.revision,configurationSha256:initial.configurationSha256,operation,serverId:plan.serverId,generation:plan.generation,networkId,profile:stored?'kept':fixed,artifacts:{helper:artifacts.helper.sha256,child:artifacts.child.sha256,setup:artifacts.setup.sha256,enroll:artifacts.enroll?.sha256??null}},120000);
      let proof:Awaited<ReturnType<typeof this.confirmEffect>>;try{proof=await this.confirmEffect(ticket,effect,signal);}catch{throw new P3ConnectRefusal('E11');}
      let consumed=false;const consume=()=>{authority();proof.check();if(!consumed){proof.consume(effect);consumed=true;}};
      const check=async()=>{authority();proof.check();plan.check();};await check();
      let staged:Awaited<ReturnType<typeof plan.stage>>|undefined,credentials:ReturnType<typeof stageP3ConnectCredentials>|undefined,finalConfig=configBytes;
      return {check,consumeBeforeRetirement:consume,published:()=>{proof.check();this.issuanceReady();settled(finalConfig,()=>{artifacts.assertFilesCurrentSync();credentials!.published();staged!.published();});},publish:async()=>{
        let result:ReturnType<typeof done>|undefined;
        await this.mutate(async current=>{await check();consume();publicationAttempted=true;
          // The unpublished config.json stage is ours; it is discarded whenever its rename did not happen (as publishPrivateConnection does).
          let configStage:ReturnType<typeof stagePrivateConnection>|null=null;
          try{
            const frontier=()=>{authority();proof.check();};
            let serverKeyIssued=false;
            const writePolicy=async()=>{
              frontier();
              try{await admin.writePolicy(plan.serverId,inspection);}
              catch(error){throw error instanceof P3ConnectRefusal&&error.code==='E6'?error:new P3ConnectRefusal('E9');}
            };
            try{staged=await plan.stage(frontier,writePolicy,async()=>{const key=await admin.mintServerKey(plan.serverId);serverKeyIssued=true;return {expectedTailnetId:networkId as string,authKey:key.key};});}
            catch(error){throw error instanceof P3ConnectRefusal?error:new P3ConnectRefusal(serverKeyIssued?'E8':'E9');}
            const client=await admin.createInviteClient(plan.serverId);
            configStage=stored?null:stagePrivateConnection(binding,configBytes,fixed);finalConfig=configStage?.next??configBytes;
            credentials=stageP3ConnectCredentials(binding,initial.storeId,{storeId:initial.storeId,serverId:plan.serverId,origin:staged.view.origin,caPin:staged.view.caPin,tailnetId:staged.node.tailnetId,configurationSha256:hash(finalConfig),custodySha256:staged.view.recordSha256},client);
            frontier();staged.check();credentials.check();configStage?.check();
            // The one retirement; no ordinary binding assertion is legal after it. The last rename is the commit point.
            binding.retireConfiguration();
            credentials.commit();staged.commit();configStage?.commit();
            result=done(hash(finalConfig),staged.view,credentials.fingerprint);
          }catch(error){configStage?.discard();throw error instanceof P3ConnectRefusal?error:new P3ConnectRefusal('E9');}
          return current;});
        return result!;
      }};
    }});}finally{if(!publicationAttempted)this.p3ConfigurationBusy=false;}
  }
  async enrollP3Node(ticket:IdentityTicket,binding:RequiredRootBinding,input:unknown,signal:AbortSignal|undefined,stopped:import('./supervisor.js').StoppedHostConfiguration){return this.configureP3Operation(ticket,binding,input,signal,stopped,true);}
  private prepareInvitationSettlement(current:IdentityStore,operations:readonly string[]):IdentityStore{
    const ids=new Set(operations);
    const record=<T extends MobileInvitationRecord|DeviceKeyMintRecord>(row:T):T=>{
      if(!ids.delete(row.operationId))return row;
      if(row.stage!=='prepared'||row.cleanup!=='none'||!row.keyId)throw new IdentityRefusal('Invitation key changed.');
      return {...row,cleanup:'revoked'};
    };
    const next=this.bindEnrolled({...current,revision:current.revision+1,
      ...(current.mobileInvitations?{mobileInvitations:current.mobileInvitations.map(record)}:{}),
      ...(current.deviceKeyMints?{deviceKeyMints:current.deviceKeyMints.map(record)}:{})});
    if(ids.size||operations.length===0)throw new IdentityRefusal('Invitation key missing.');
    next.schemaVersion=selectIdentityWriteVersion(current,next);
    parseIdentityStore(serialize(next));
    return next;
  }
  private async configureP3Operation(ticket:IdentityTicket,binding:RequiredRootBinding,input:unknown,signal:AbortSignal|undefined,stopped:import('./supervisor.js').StoppedHostConfiguration,enrollment:boolean){
    if(!stopped)throw new IdentityRefusal('Stopped host configuration required.');
    if(this.p3ConfigurationBusy||this.mobileInvitationBusy||this.mobileInvitationOwners.size)throw new IdentityRefusal('Phone setup is busy.');
    if(!input||typeof input!=='object'||Array.isArray(input))throw new IdentityRefusal('Closed phone setup required.');
    const body=structuredClone(input) as Record<string,unknown>,operation=enrollment?'enroll':body.operation,providerOperation=operation==='provider'||operation==='replace-provider';
    this.p3ConfigurationBusy=true;let publicationAttempted=false;
    try{return await stopped({kind:'p3-setup',authorize:async()=>{
      const initial=await this.p3SetupView(ticket,binding);
      if(initial.custody.state==='old-data')throw new IdentityRefusal('This data was made by an older setup and cannot connect iPhones in this version.');
      if((operation!=='prepare'&&operation!=='configure'&&operation!=='enroll'&&!providerOperation)||(!enrollment&&operation==='enroll')||!exactKeys(body,[...(enrollment?[]:['operation']),'expectedRevision','configurationSha256','recordSha256',...(operation==='configure'?['node']:providerOperation?['providerFingerprint','clientId','clientSecret','networkRequirementsConfirmed']:enrollment?['expectedTailnetId','authKey']:[])])||body.expectedRevision!==initial.revision||body.configurationSha256!==initial.configurationSha256||body.recordSha256!==('recordSha256' in initial.custody?initial.custody.recordSha256:null))throw new IdentityRefusal('Stale phone setup proposal.');
      const release=(binding.selection.personalAccess??binding.selection.personalPreview)?.release;if(!release)throw new IdentityRefusal('Selected Personal package required.');
      const {loadP3Artifacts}=await import('./p3Artifacts.js'),{planP3Custody}=await import('./p3Custody.js'),artifacts=await loadP3Artifacts(binding,release);if(!artifacts)throw new IdentityRefusal('Phone setup artifacts unavailable.');
      const {readP3Custody}=await import('./p3Custody.js'),{planP3InvitationCustody}=await import('./p3InvitationCustody.js');
      const selected=providerOperation?readP3Custody(binding,initial.storeId,artifacts):null;
      if(providerOperation&&(!selected||initial.custody.state!=='configured'))throw new IdentityRefusal('Configured phone service required.');
      // 69169 N5: replace only an already saved invite client key, compared against the one in use now.
      if(operation==='replace-provider'&&(initial.provider.state!=='configured'||body.providerFingerprint!==initial.provider.fingerprint))throw new IdentityRefusal('Stale phone setup proposal.');
      const replacing=providerOperation&&initial.provider.state==='configured';
      let expectedRevision=initial.revision;
      const plan=providerOperation?planP3InvitationCustody(binding,initial.storeId,selected!,artifacts,{clientId:body.clientId,clientSecret:body.clientSecret,networkRequirementsConfirmed:body.networkRequirementsConfirmed},body.providerFingerprint,replacing,()=>[...(this.store!.mobileInvitations??[]),...(this.store!.deviceKeyMints??[]).map(deviceMintReceipt)],{provider:this.options.invitationProvider?.()??null,rows:()=>this.phoneSettingsKeys()}):planP3Custody(binding,initial.storeId,artifacts,operation,enrollment?{expectedTailnetId:body.expectedTailnetId,authKey:body.authKey}:body.node,signal);
      const configFile=path.join(binding.selection.configurationDirectory,'config.json'),configBytes=readFileSync(configFile,'utf8'),configStat=lstatSync(configFile),rootStat=lstatSync(binding.selection.root);
      const authority=()=>{
        this.assertPrivateConnectionTicket(ticket,binding);
        if(signal?.aborted||this.store!.storeId!==initial.storeId||this.store!.epoch!==initial.epoch||this.store!.revision!==expectedRevision)throw new IdentityRefusal('Phone setup authority changed.');
        const raw=readFileSync(configFile,'utf8');binding.assertConfigurationFile(configFile,raw);if(raw!==configBytes||hash(raw)!==initial.configurationSha256)throw new IdentityRefusal('Phone setup configuration changed.');
      };
      authority();plan.check();
      const verificationText='requiresVerification' in plan&&plan.requiresVerification?'Check used invitation keys with Tailscale before saving. No keys will be deleted. ':'';
      const original=this.store!;
      const settlement='settlements' in plan&&plan.settlements.length?this.prepareInvitationSettlement(original,plan.settlements):undefined;
      const cleanupText=settlement?'Keep verified key cleanup with the invitation history. Earlier versions cannot open this updated account store. ':'';
      const effect=effectDescriptor('identity.remote','iPhone service setup',verificationText+cleanupText+(enrollment?'Enroll this separate iPhone service into the selected dedicated network using the supplied server key. A node or partial state may remain if enrollment fails. Restart zeroOS afterward.':replacing?'Replace the saved invite client key for the selected service network. The old key stops being used here at once; the server join key, certificates and settings stay unchanged. No key is created now. Restart zeroOS afterward.':operation==='provider'?'Save private invitation credentials for the selected dedicated service network. The network must restrict phone access to this service and have Tailnet Lock disabled. This is your setup confirmation, not an automatic policy audit. No key is created now. Restart zeroOS afterward.':operation==='prepare'?'Prepare a separate iPhone service identity. Restart zeroOS before selecting its dedicated node. Existing accounts and browser connection settings stay unchanged.':'Select the already-owned dedicated iPhone node. Restart zeroOS to use this selection. No network enrollment or service starts now.'),{storeId:initial.storeId,epoch:initial.epoch,revision:initial.revision,configurationSha256:initial.configurationSha256,recordSha256:body.recordSha256,proposal:plan.proposal,...(settlement?{settlementSha256:hash(serialize(settlement))}:{}),artifacts:{helper:artifacts.helper.sha256,child:artifacts.child.sha256,setup:artifacts.setup.sha256,...(enrollment?{enroll:artifacts.enroll!.sha256}:{})}},120000);
      const proof=await this.confirmBoundEffect(ticket,effect,signal,settlement);let consumed=false;
      if('verify' in plan)await plan.verify(()=>{authority();proof.check();plan.check();},signal);
      const consume=()=>{authority();proof.check();if(!consumed){proof.consume(effect);consumed=true;}};
      const check=async()=>{authority();proof.check();plan.check();};await check();
      return {check,consumeBeforeRetirement:consume,published:()=>{
        proof.check();this.issuanceReady();
        if(signal?.aborted||!this.setupTickets.has(ticket)||this.inflight.get(ticket.id)!==ticket.session||!this.live(ticket.session as Session)||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||ticket.session.hostCeiling!=='admin'||this.account(STUDIO_ID)?.hold||this.store!.storeId!==initial.storeId||this.store!.epoch!==initial.epoch||this.store!.revision!==expectedRevision)throw new IdentityRefusal('Phone setup settlement authority changed.');
        const root=lstatSync(binding.selection.root),config=lstatSync(configFile),identityFile=path.join(binding.selection.root,'identity/store.json'),identity=lstatSync(identityFile);
        if(root.dev!==rootStat.dev||root.ino!==rootStat.ino||realpathSync(binding.selection.root)!==binding.selection.root||!config.isFile()||config.isSymbolicLink()||config.nlink!==1||config.dev!==configStat.dev||config.ino!==configStat.ino||realpathSync(configFile)!==configFile||readFileSync(configFile,'utf8')!==configBytes||!identity.isFile()||identity.isSymbolicLink()||identity.nlink!==1||realpathSync(identityFile)!==identityFile||readFileSync(identityFile,'utf8')!==this.diskBytes)throw new IdentityRefusal('Phone setup settlement changed.');
        artifacts.assertFilesCurrentSync();plan.published();
      },publish:async()=>{
        let published:import('./p3Custody.js').P3CustodyView|import('./p3InvitationCustody.js').P3ProviderView|undefined;
        if(settlement&&'settlements' in plan){
          // An interruption after settlement leaves the old client safe to retry.
          const saved=await this.mutate(current=>{
            consume();plan.beforeSettlement();
            if(current!==original)throw new IdentityRefusal('Invitation key changed.');
            return settlement;
          },undefined,()=>{authority();proof.check();plan.beforeSettlement();});
          if(saved!==settlement)throw new IdentityRefusal('Invitation cleanup changed.');
          expectedRevision++;
          if(saved.revision!==expectedRevision||saved.schemaVersion!==13)throw new IdentityRefusal('Invitation cleanup changed.');
          plan.settled();
        }
        await this.mutate(async current=>{await check();consume();publicationAttempted=true;published=await plan.publish(()=>{authority();proof.check();});return current;});
        return {...initial,revision:expectedRevision,status:'restart-required' as const,...(providerOperation?{provider:published as import('./p3InvitationCustody.js').P3ProviderView}:{custody:published as import('./p3Custody.js').P3CustodyView})};
      }};
    }});}finally{if(!publicationAttempted)this.p3ConfigurationBusy=false;}
  }
  private assertManagementBinding(binding:RequiredRootBinding,allowLegacyLayout=false){
    const root=path.dirname(this.options.directory??''),file=path.join(binding.selection.configurationDirectory,'config.json'),raw=readFileSync(file,'utf8');if(binding.selection.root!==root||JSON.parse(raw).dataRoot!==root||!(allowLegacyLayout?[1,2]:[2]).includes(JSON.parse(raw).layoutVersion))throw new IdentityRefusal('Management root changed.');binding.assertRoot(root);binding.assertConfigurationFile(file,raw);const disk=parseIdentityStore(readFileSync(path.join(root,'identity/store.json'),'utf8'));if(disk.storeId!==this.store!.storeId||disk.epoch!==this.store!.epoch)throw new IdentityRefusal('Management root changed.');
  }
  async manageAccount(ticket:IdentityTicket,input:unknown,binding:RequiredRootBinding,authorize?:ManagementAuthorizer,host=false,created=false,superApprove=false,recoveryDigest?:string):Promise<{status:'confirmed';targetId?:string;invitation?:{id:string;secret:string;code:string;expiresAt:number};policy?:string}>{
    const action=input&&typeof input==='object'?(input as {action?:unknown}).action:undefined;
    if(action!=='invite'&&action!=='cancel')return this.manageAccountCore(ticket,input,binding,authorize,host,created,superApprove,recoveryDigest);
    try{return await this.manageAccountCore(ticket,input,binding,authorize,host,created,superApprove,recoveryDigest);}
    catch(error){logIdentityFailure(action==='invite'?'invite-failed':'invite-cancel-failed',error,`action=${action} actor=${host?'host':'phone'}`);throw error;}
  }
  private async manageAccountCore(ticket:IdentityTicket,input:unknown,binding:RequiredRootBinding,authorize?:ManagementAuthorizer,host=false,created=false,superApprove=false,recoveryDigest?:string):Promise<{status:'confirmed';targetId?:string;invitation?:{id:string;secret:string;code:string;expiresAt:number};policy?:string}>{
    const authority=authorize??(async(action:ManagementAction)=>{const {authorizePersonalManagement}=await import('./permissions.js');return authorizePersonalManagement(ticket,action);});
    const body=structuredClone(input) as Record<string,unknown>;
    if(!body||typeof body!=='object'||Array.isArray(body)||typeof body.action!=='string'||!['invite','cancel','approve','decline','block','revoke-sessions','revoke-device','unblock','set-feature'].includes(body.action))throw new IdentityRefusal('Management unavailable.');
    if(body.action==='approve'&&!host&&ticket.session.deviceKeyBinding)throw new IdentityRefusal('Fresh mobile approval required.');
    if(body.action==='invite'&&exactKeys(body,['version','action','grantRevision','displayName','expectedRevision'])){
      // rb3-r4 (Owner ruling 6): from any phone or desktop browser, inviting needs an active Super with canInvite on their own record.
      if(!host&&!this.mayInviteFromPhone(ticket))throw new IdentityRefusal('Management unavailable.');
      const decision=await authority('users.invite');if(!decision.allowed||body.version!==1||decision.grantRevision!==body.grantRevision)throw new IdentityRefusal('Management unavailable.');
      // Audit S1 (same class as F2): decision.check() includes request liveness (ticket, inflight, live session and, on the
      // P3 listener, the peer proof whose socket a disconnect or the deadline destroys). It runs before the writer turn
      // (guard) and right after it, never inside the publication hooks. The hooks get a durable-only fence: the actor's
      // durable roles/grant/account revisions, store/epoch, selected root and recovery state.
      const actorId=ticket.session.account,storeId=this.store!.storeId,epoch=this.store!.epoch,actorRevision=!host&&isRegisteredPrincipal(actorId)?this.account(actorId)?.revision:undefined,actorCredential=ticket.session.remoteCredential;
      const root=path.dirname(this.options.directory??''),hookGuard=()=>{
        this.issuanceReady();
        if(this.store!.storeId!==storeId||this.store!.epoch!==epoch)throw new IdentityRefusal('Management unavailable.');
        if(!host){
          const key=actorCredential?this.remoteEnvelope(this.store!,actorId).credentials.find(k=>k.id===actorCredential.id):undefined;
          // Delta N1: saved fields only (as actorFence). mayInviteFromPhone also reads the in-memory remoteChanging set,
          // which a concurrent Mac Admin delete of this Super sets mid-write; that is checked in guard, before and after.
          const roles=personRoles(this.store,actorId),row=isRegisteredPrincipal(actorId)?this.account(actorId) as RegisteredAccount|undefined:undefined;
          if(!isRegisteredPrincipal(actorId)||ticket.session.principal!==actorId||!roles?.super||roles.canInvite!==true||!row||row.lifecycle!=='active'||row.hold||row.remote?.blocked===true
            ||roles.revision!==decision.grantRevision||this.account(actorId)?.revision!==actorRevision||(actorCredential&&(!key||key.state!=='active'||key.revision!==actorCredential.revision)))throw new IdentityRefusal('Management unavailable.');
        }
        if(binding.selection.root!==root||this.store!.recovery||this.account(STUDIO_ID)?.hold)throw new IdentityRefusal('Management provisioning unavailable.');binding.assertRoot(root);
      },guard=()=>{decision.check();if(!host&&!this.mayInviteFromPhone(ticket))throw new IdentityRefusal('Management unavailable.');hookGuard();};
      // Keep the background compactor out of the whole create-and-invite operation.
      this.purgeFence++;
      try{
      const target=await this.provisionRegisteredCore(binding,{displayName:body.displayName as string,expectedRevision:body.expectedRevision as number},guard,ticket.session.principal,hookGuard);
      // After the writer turn: a lost request settles as the committed pending person with no invitation (69167/F2
      // semantics: no latch, no marker; Mac Admin can re-invite or delete). Nothing is delivered to a gone caller.
      decision.check();if(!host&&!this.mayInviteFromPhone(ticket))throw new IdentityRefusal('Management unavailable.');
      // A later invitation failure leaves the pending account available for Mac Admin to re-invite.
      const account=this.account(target.id) as RegisteredAccount,result=await this.manageAccount(ticket,{version:1,action:'invite',grantRevision:body.grantRevision,targetId:target.id,accountRevision:account.revision,remoteRevision:account.remote.revision},binding,authorize,host,true);return {...result,targetId:target.id};
      }finally{this.purgeFence--;}
    }
    const action=body.action,fields=['version','action','grantRevision','targetId','accountRevision','remoteRevision',...(action==='cancel'?['invitationId']:action==='approve'?['credentialId','readBack']:action==='decline'||action==='revoke-device'&&host?['credentialId']:action==='revoke-device'?['handle']:action==='set-feature'?['feature','on','rolesRevision']:[])];
    if(!exactKeys(body,fields)||body.version!==1||!isRegisteredPrincipal(body.targetId)||!isCount(body.accountRevision)||!isCount(body.remoteRevision)||!isCount(body.grantRevision)||action==='set-feature'&&(!isCount(body.rolesRevision)||!isFeatureKey(body.feature)||body.feature==='chat'||isBaselineFeature(body.feature)&&body.on!==true||body.feature==='biovault'&&!host||typeof body.on!=='boolean'))throw new IdentityRefusal('Management unavailable.');
    // RB3 L3 (X review H1): re-inviting an EXISTING person (invite with targetId) is never a phone action. From a phone or
    // desktop browser an invite may only create a new person (displayName form); otherwise it could add a device to someone
    // else's account. Only the Mac admin keeps the targeted invite. rb3-r4 (Owner ruling 4, Auditor FA-o) and rb3-r5 A1/A2: no Owner-phone
    // exception; ruling 16: there is no second Owner account at all.
    const superActor=!host;
    if(action==='invite'&&superActor&&!created)throw new IdentityRefusal('Management unavailable.');
    if(action==='invite'&&superActor&&!this.mayInviteFromPhone(ticket))throw new IdentityRefusal('Management unavailable.');
    // RB3 L3 (22:06, X N-2): the phone never holds a credential id. revoke-device names the device by Helper2's opaque handle, minted for
    // THIS viewing session; it is resolved here and re-authorised: it must name a device of the targeted person, never the Owner.
    // A forged, stale (other session / restart) or other caller's handle resolves to null and is refused with nothing changed.
    let deviceId=body.credentialId;
    if(action==='revoke-device'&&!host){let ref:{account:string;credentialId:string}|null=null;try{ref=this.phoneDeviceResolver()?.(this,ticket,body.handle)??null;}catch{ref=null;}
      if(!ref||!isRegisteredPrincipal(ref.account)||ref.account!==body.targetId||this.account(ref.account)?.lifecycle!=='active')throw new IdentityRefusal('Management unavailable.');deviceId=ref.credentialId;}
    // revoke-device is authorized as users.revoke-sessions (same session-ending power, narrower: one device); no new grant to migrate.
    const account=body.targetId,decision=await authority((action==='set-feature'?'users.features':action==='revoke-device'?'users.revoke-sessions':'users.'+action) as ManagementAction);
    if(!decision.allowed||decision.grantRevision!==body.grantRevision)throw new IdentityRefusal('Management unavailable.');
    const guard=()=>{decision.check();this.assertManagementBinding(binding);if(action==='unblock'){this.remoteReady(true,account);const a=this.account(account);if(!a||a.hold||a.lifecycle!=='active')throw new IdentityRefusal('Unblock unavailable.');}else this.remoteEffective(account,true);const row=this.account(account)!;if(row.revision!==body.accountRevision||this.remoteEnvelope(this.store!,account).revision!==body.remoteRevision)throw new IdentityRefusal('Management target changed.');
      // RB3 L3: from the phone nobody acts on a Super (another Super, a blocked Super, or themselves); the Owner is not a target at all.
      if(!host&&personRoles(this.store,account)?.super)throw new IdentityRefusal('Management unavailable.');
      // X review L2: set-feature is a compare-and-swap on the person's roles revision; a stale view never overwrites a newer switch.
      if(action==='set-feature'&&personRoles(this.store,account)!.revision!==body.rolesRevision)throw new IdentityRefusal('Management target changed.');
      // A revoked last device never makes an established person eligible for first-enrollment approval.
      if(action==='approve'&&!host&&this.remoteEnvelope(this.store!,account).credentials.some(c=>c.id===body.credentialId&&isDeviceCredential(c)))throw new IdentityRefusal('Local Admin required.');
      if(action==='approve'&&!host&&(row.lifecycle!=='pending-confirmation'||this.remoteEnvelope(this.store!,account).credentials.some(c=>c.state==='active')))throw new IdentityRefusal('Management unavailable.');
      // X r2 M-1(b), decided by Ruling 8: no phone, the Owner's included, re-invites (targeted invite) a person who already
      // has an approved device, so no phone can start an enrollment onto that person; only the Mac admin does. Checked in the guard,
      // so it is re-checked inside the write.
      if(action==='invite'&&!host&&!created&&this.remoteEnvelope(this.store!,account).credentials.some(c=>c.state==='active'))throw new IdentityRefusal('Management unavailable.');
      // rb3-r4 (Owner ruling 6): re-checked inside the write, so turning canInvite or Super off mid-request refuses the invite.
      if(action==='invite'&&!host&&!this.mayInviteFromPhone(ticket))throw new IdentityRefusal('Management unavailable.');
      // RB3 L3 (X review M1): a device for a Super or power person is approved only under the fresh-only '<id>: approve credential' prompt (native's fresh-only label; decision 'approve-fresh').
      if(action==='approve'&&!superApprove&&(personRoles(this.store,account)?.super||personRoles(this.store,account)?.canPower))throw new IdentityRefusal('Management target changed.');};guard();
    // Old clients may still send a baseline-on action. Validate authority/CAS first, then do nothing.
    if(action==='set-feature'&&isBaselineFeature(body.feature))return {status:'confirmed',targetId:account};
    // Same value is a no-op (nothing written, no activity); a stale revision has already been refused above.
    const tool=isPersonalTool(body.feature)?body.feature:undefined;
    const rolesBefore=personRoles(this.store,account)!;
    const unreviewedTool=action==='set-feature'&&tool!==undefined&&this.privateAuthority.personalTools===true&&!rolesBefore.reviewedTools?.includes(tool);
    if(unreviewedTool&&!host&&rolesBefore.features[tool!])throw new IdentityRefusal('This existing grant needs Admin review on this computer.');
    const needsReview=unreviewedTool&&body.on===true;
    if(action==='set-feature'&&!needsReview&&personRoles(this.store,account)!.features[body.feature as FeatureKey]===body.on)return {status:'confirmed',targetId:account};
    let invitation:{id:string;secret:string;code:string;expiresAt:number}|undefined,changed=false,removedNode:string|undefined;
    try{await this.mutate(current=>{
      guard();const next=structuredClone(current),row=next.accounts.find(a=>a.id===account)!,r=this.remoteEnvelope(next,account);
      if(action==='invite'){
        if(recoveryDigest&&(!host||created))throw new IdentityRefusal('Management unavailable.');
        if(recoveryDigest&&r.invitations.some(i=>i.policy==='host-recovery-v1'&&i.epoch===current.epoch&&i.generation===current.authRun.generation&&i.accountRevision===row.revision&&
          (i.state==='prepared'&&i.expiresAt>this.remoteClock||r.credentials.some(c=>c.invitationId===i.id&&this.remoteCredentialStatus(current,account,c)==='pending'))))throw new PasskeyCapacityRefusal('pending-recovery');
        this.assertEnrollmentCapacity(account,r,recoveryDigest);
        if(r.version===1){r.version=2;r.invitations=r.invitations.map(i=>({...i,policy:'legacy',codeHash:null,claimedAt:null,browserDigest:null}));}
        if(recoveryDigest&&r.version<4)r.version=3;
        r.invitations=r.invitations.filter(i=>i.expiresAt>this.remoteClock||r.credentials.some(c=>c.invitationId===i.id&&c.state==='pending'&&c.expiresAt>this.remoteClock));if(r.invitations.length>=32)throw new IdentityRefusal('Invitation capacity unavailable.');
        if(!superActor){try{assertInviteCapacity(current,this.remoteClock);}catch{throw new IdentityRefusal('Invitation capacity unavailable.');}} // RB3 L4: host-wide cap of 32 open + in-review
        // RB3 L3 (22:06, X N-5): a Super's host-wide invite capacity counts registered people's open/in-review invites only, never the
        // Owner's rows, so a capacity refusal cannot reveal that Owner invites exist. Helper2's host-wide assertInviteCapacity
        // (counts Owner rows) runs only on the Mac/Owner path (NEEDS-r2/r4 N-5 gating).
        if(superActor&&this.personInviteCount(current)>=PERSON_INVITE_LIMIT)throw new IdentityRefusal('Invitation capacity unavailable.');
        let code='';for(let attempt=0;attempt<16;attempt++){const candidate=String(randomInt(100000000)).padStart(8,'0');if(!this.remoteAccounts().some(a=>a.remote.invitations.some(i=>i.codeHash===hash(candidate)))){code=candidate;break;}}if(!code)throw new IdentityRefusal('Invitation unavailable.');
        const secret=randomBytes(32).toString('base64url'),id=randomBytes(16).toString('base64url'),expiresAt=this.remoteClock+MANAGEMENT_POLICY.claimMs;
        r.invitations.push({id,secretHash:hash(secret),codeHash:hash(code),state:'prepared',expiresAt,epoch:current.epoch,accountRevision:row.revision,generation:current.authRun.generation,...(recoveryDigest?{policy:'host-recovery-v1' as const,retiredCredentialDigest:recoveryDigest}:{policy:'candidate-v1' as const}),claimedAt:null,browserDigest:null});invitation={id,secret,code:code.slice(0,4)+'-'+code.slice(4),expiresAt};
      }else if(action==='cancel'){
        const invite=r.invitations.find(i=>i.id===body.invitationId);if(!invite||invite.state==='revoked'||!host&&invite.policy==='host-recovery-v1')throw new IdentityRefusal('Invitation unavailable.');invite.state='revoked';
        // ios1112 4(a) PREPARE-ONLY: cancelling the last open invite of a never-approved person also retires that person
        // (owner requirement: cancelling removes the person). Only when nothing else is open: no approved key, no other live invite,
        // no other still-approvable pending key, no hold. Their pending keys from this invite end with it.
        if(row.lifecycle==='pending-confirmation'&&!row.hold&&!r.credentials.some(c=>c.state==='active')&&
          !r.invitations.some(i=>i.id!==invite.id&&i.state==='prepared'&&i.expiresAt>this.remoteClock)&&
          !r.credentials.some(c=>c.state==='pending'&&c.invitationId!==invite.id&&this.remoteCredentialStatus(next,account,c)==='pending')){
          for(const c of r.credentials)if(c.state==='pending'){c.state='revoked';c.revision++;}
          row.lifecycle='retired';row.reason=INVITE_CANCELLED;row.revision++;
        }
      }else if(action==='approve'||action==='decline'){
        const key=r.credentials.find(c=>c.id===body.credentialId);
        const intent=key&&r.invitations.find(i=>i.id===key.invitationId);
        if(action==='approve'&&intent?.retiredCredentialDigest!==recoveryDigest)throw new IdentityRefusal('Recovery target changed.');
        if(intent?.policy==='host-recovery-v1'&&(!host||!r.credentials.some(c=>isPasskeyCredential(c)&&c.state==='revoked'&&retiredCredentialDigest(c)===intent.retiredCredentialDigest)))throw new IdentityRefusal('Management unavailable.');
        if(action==='approve'&&r.credentials.filter(c=>c.state==='active').length>=MAX_STORED_PASSKEYS)throw new IdentityRefusal('Enrollment unavailable.');
        if(!key||this.remoteCredentialStatus(next,account,key)!=='pending'||action==='approve'&&key.readBack!==body.readBack)throw new IdentityRefusal('Enrollment unavailable.');
        key.state=action==='approve'?'active':'revoked';key.revision++;if(row.lifecycle==='pending-confirmation'){row.lifecycle=action==='approve'?'active':'rejected';row.revision++;}
      }else if(action==='revoke-device'){
        // One approved device: its credential is revoked (credential revision bump). The account revision is NOT bumped, so the person's other devices stay signed in.
        const key=r.credentials.find(c=>c.id===deviceId);if(!key||key.state!=='active')throw new IdentityRefusal('Credential unavailable.');key.state='revoked';key.revision++;
        // MED-1: hand the node over only when no other active sign-in in any account still uses it (checked against the post-revoke state).
        removedNode=isDeviceCredential(key)&&!next.accounts.some(a=>isPersonalPrincipal(a.id)&&'remote' in a&&a.remote.credentials.some(c=>c.state==='active'&&isDeviceCredential(c)&&c.stableId===key.stableId))?key.stableId:undefined;
      }else if(action==='unblock'){
        if(!r.blocked||row.lifecycle!=='active')throw new IdentityRefusal('Unblock unavailable.');r.blocked=false;row.revision++;
      }else if(action==='set-feature'){
        const roles=personRoles(next,account)!,feature=body.feature as FeatureKey;if(roles.features[feature]===body.on&&!needsReview)throw new IdentityRefusal('Feature unchanged.');
        if(tool&&body.on===false&&roles.reviewedTools){
          roles.reviewedTools=roles.reviewedTools.filter(reviewed=>reviewed!==tool);
          if(!roles.reviewedTools.length)delete roles.reviewedTools;
        }else if(needsReview&&tool)roles.reviewedTools=[...(roles.reviewedTools??[]),tool];
        // A switch is read live on every request; it does not bump the account or remote revision, so it never ends sessions.
        roles.features[feature]=body.on as boolean;roles.revision++;storeRoles(next,roles);
      }else{
        // Block keeps a stored Super flag (contract L67) but always clears the restart/shutdown permission.
        if(action==='block'){r.blocked=true;const roles=personRoles(next,account)!;if(roles.canPower||roles.canInvite){roles.canPower=false;delete roles.canInvite;roles.revision++;storeRoles(next,roles);}}row.revision++;}
      if(action!=='set-feature')r.revision++;next.revision++;parseIdentityStore(serialize(next));this.remoteChanging.add(account!);changed=true;
      return action==='set-feature'?this.withActivity(next,ticket.session.principal,'feature-changed',`${account}: ${String(body.feature)} ${body.on?'on':'off'}`):this.withActivity(next,ticket.session.principal,'remote-access-changed',account+': '+action);
    });}finally{if(changed)this.remoteChanging.delete(account!);}
    if(action==='revoke-device')for(const s of this.byId.values())if(s.remoteCredential?.id===deviceId&&s.account===account)this.endBundle(s,'revoked');
    if(action==='revoke-device'&&removedNode&&this.options.removedPhoneNode)try{this.options.removedPhoneNode(removedNode);}catch{/* N2 never affects the committed local removal. */}
    if(action==='block'||action==='revoke-sessions'){for(const [id,c]of this.remoteChallenges)if(c.account===account)this.remoteChallenges.delete(id);for(const s of this.byId.values())if(s.remoteCredential&&s.account===account)this.endBundle(s,'revoked');}
    return {status:'confirmed' as const,...(action==='set-feature'?{targetId:account}:{}),...(invitation?{invitation,policy:MANAGEMENT_POLICY.status}:{})};
  }
  async listManagedAccounts(ticket:IdentityTicket,binding:RequiredRootBinding,cursor?:string){
    const {authorizePersonalManagement}=await import('./permissions.js'),decision=authorizePersonalManagement(ticket,'users.list');if(!decision.allowed)throw new IdentityRefusal('Management unavailable.');decision.check();this.assertManagementBinding(binding);
    let offset=0;if(cursor!==undefined){let value;try{value=JSON.parse(Buffer.from(cursor,'base64url').toString());}catch{throw new IdentityRefusal('Management list changed.');}if(!exactKeys(value,['revision','offset'])||value.revision!==this.store!.revision||!isCount(value.offset)||value.offset%64)throw new IdentityRefusal('Management list changed.');offset=value.offset;}
    const rows=this.store!.accounts.filter(a=>isRegisteredPrincipal(a.id)&&!isRemovedAccount(a)),page=rows.slice(offset,offset+64).map(a=>this.managedRow(a,false));
    decision.check();this.assertManagementBinding(binding);return {version:1,grantRevision:decision.grantRevision,revision:this.store!.revision,people:page,nextCursor:offset+page.length<rows.length?Buffer.from(JSON.stringify({revision:this.store!.revision,offset:offset+page.length})).toString('base64url'):null};
  }
  private managedRow(a:IdentityStore['accounts'][number],includeHostRecovery=true){{
      const account=a as RegisteredAccount,r=account.remote;
      const invites=includeHostRecovery?r.invitations:r.invitations.filter(i=>i.policy!=='host-recovery-v1');
      const pending=r.credentials.filter(c=>c.state==='pending'&&(includeHostRecovery||invites.some(i=>i.id===c.invitationId))).map(c=>({id:c.id,readBack:c.readBack,expiresAt:c.expiresAt,status:this.remoteCredentialStatus(this.store!,a.id,c)}));
      return {id:a.id,name:a.displayName,accountRevision:a.revision,remoteRevision:r.revision,status:a.hold?'held':r.blocked||a.lifecycle==='blocked'?'blocked':a.lifecycle==='rejected'?'declined':a.lifecycle==='retired'?'retired':a.lifecycle==='active'?'approved':pending.some(p=>p.status==='pending')?'pending':r.invitations.some(i=>i.state==='prepared'&&i.expiresAt>this.remoteClock)?'invited':pending.some(p=>p.status==='expired')||r.invitations.some(i=>i.state==='prepared'&&i.expiresAt<=this.remoteClock)?'expired':'created',signedIn:[...this.byId.values()].some(s=>s.account===a.id&&s.remoteCredential&&this.live(s,false)),invitations:invites.map(i=>({id:i.id,status:i.state==='prepared'&&i.expiresAt<=this.remoteClock?'expired':i.state,expiresAt:i.expiresAt})),pending,
        ...((roles)=>({super:roles.super,superChangedAt:roles.superChangedAt===null?null:Date.parse(roles.superChangedAt),canPower:roles.canPower,canInvite:roles.canInvite===true,features:effectivePersonFeatures(roles.features,a.lifecycle==='active'&&!a.hold&&r.blocked!==true),rolesRevision:roles.revision,approvedCredentials:r.credentials.filter(c=>c.state==='active').length}))(personRoles(this.store,a.id)!)};
  }}
  /** Owner t519u (2026-10-30): Users & Access for the admin on this Mac. Every change still carries one exact native
   *  confirmation through HostEntry; the zeroOS controller covers ordinary ones with its single per-session unlock,
   *  a Super grant always asks for a fresh local authentication, and a block needs none (hostEntry.ts). */
  private hostUsersTicket(ticket:IdentityTicket){
    if(this.inflight.get(ticket.id)!==ticket.session||!this.live(ticket.session as Session)||ticket.session.context!=='admin'||ticket.session.audience!=='host-local'||ticket.session.hostCeiling!=='admin'||!ticket.valid())throw new IdentityRefusal('Local Admin required.');
  }
  private async hostConfirm(ticket:IdentityTicket,target:string,signal?:AbortSignal,recovery?:Record<string,unknown>){
    this.hostUsersTicket(ticket);
    const details=target.endsWith(': delete user')?'This person and their chats, images, files, projects, Memory and BioVault data will be removed completely. Backups and exports you already made are kept. This can’t be undone.':`Users & Access on this computer: ${target}.`;
    const effect=effectDescriptor('identity.remote',target,details,{target,storeId:this.store!.storeId,epoch:this.store!.epoch,revision:this.store!.revision,...(recovery?{recovery}:{})},120000);
    const proof=await this.confirmEffect(ticket,effect,signal);proof.consume(effect);this.hostUsersTicket(ticket);
  }
  hostUsersView(ticket:IdentityTicket,binding:RequiredRootBinding){
    this.hostUsersTicket(ticket);this.assertManagementBinding(binding,true);
    const owner=this.store!.management?this.remoteMetadata(ticket):{blocked:false,revision:0,credentials:[],invitations:[]},people=this.store!.accounts.filter(a=>isRegisteredPrincipal(a.id)&&!isRemovedAccount(a)).map(a=>{
      const roles=personRoles(this.store,a.id);
      const row={...this.managedRow(a),promptFilter:this.promptFilterFor(a),storageLimitMb:roles?.storageLimitMb===null?null:roles?.storageLimitMb??PERSONAL_STORAGE_DEFAULT_MB};
      if(this.privateAuthority.personalTools&&roles){
        const needsReview=PERSONAL_TOOLS.filter(tool=>!isBaselineFeature(tool)&&roles.features[tool]&&!roles.reviewedTools?.includes(tool));
        if(needsReview.length)return {...row,needsReview};
      }
      return row;
    });
    return {version:1 as const,badResponseVersion:1 as const,serverNow:this.remoteClock,reviewMs:MANAGEMENT_POLICY.reviewMs,revision:this.store!.revision,origin:this.privateAuthority.origin,
      owner:{blocked:owner.blocked,revision:owner.revision,credentials:owner.credentials,invitations:owner.invitations,promptFilter:this.promptFilterFor(this.account(STUDIO_ID)!)},people};
  }
  /** 69169 purge: the live facts the pure selection needs. Read-only. */
  private purgeLiveness():PurgeLiveness{
    this.remoteClock=Math.max(this.remoteClock,this.now());const now=this.remoteClock;
    const b=this.purgeBackoff,backedOff=b&&b.revision===this.store!.revision&&this.now()<b.until?b:null;if(!backedOff)this.purgeBackoff=null;
    const challenged=(id:string)=>[...this.remoteChallenges.values()].some(c=>c.account===id&&c.expiresAt>now)||[...this.deviceChallenges.values()].some(c=>c.account===id&&c.expiresAt>now)||
      [...this.approvalChallenges.values()].some(c=>(c.intent.target.targetId===id||c.intent.actor.accountId===id)&&c.intent.expiresAt>now);
    return {now,
      busy:id=>(backedOff!==null&&(backedOff.ids===null||backedOff.ids.has(id)))||this.remoteChanging.has(id as ContentPrincipal)||challenged(id)||[...this.inflight.values()].some(s=>s.account===id),
      revokedInMemory:this.invitationKeyRevoked,
      owned:r=>this.mobileInvitationOwners.has(r.operationId),
      deviceMintSettled:r=>deviceMintSettled(r,this.deviceMintOwners.has(r.operationId),this.deviceMintKeyRevoked)};
  }
  /** 69169 deletion audit: what a removal takes away from one person, by kind (counts only, no names or ids). */
  private async deletionAuditCounts(root:string,store:IdentityStore,row:RegisteredAccount):Promise<AuditCounts>{
    const linked=(store.mobileInvitations??[]).filter(m=>m.targetId===row.id||m.actor.kind==='phone'&&m.actor.accountId===row.id).length
      +(store.mobileApprovals??[]).filter(a=>a.intent.actor.accountId===row.id||a.intent.target.targetId===row.id).length;
    const devices=await inspectDeviceHistory(root).then(plan=>plan?plan.devices.filter(d=>d.account===row.id).length:0,()=>0);
    const sessions=[...this.byId.values()].filter(s=>s.account===row.id&&s.state==='active').length;
    const folder=lstatSync(path.join(root,'personal',row.partitionId),{throwIfNoEntry:false})?.isDirectory()?1:0;
    return {roles:store.roles?.some(r=>r.id===row.id)?1:0,inviteKeys:row.remote.invitations.length,receipts:linked,devices,credentials:row.remote.credentials.length,sessions,folders:folder};
  }
  /** Written and fsynced before the identity commit; throws DeletionAuditFailure (the caller refuses the removal). */
  private async writeDeletionAudit(records:readonly DeletionAuditRecord[]){
    if(this.options.deletionAuditDirectory===undefined||!records.length)return;
    await appendDeletionAudit(this.options.deletionAuditDirectory,records,this.store!.accounts);
  }
  /** Nothing else may be changing people, and no review (recovery/restore) may be pending. */
  private purgeBlocked(){
    return this.options.hiddenAccountPurge===false||this.stateValue!=='ready'||!this.store||!this.options.directory||this.store.management===undefined||!!this.latchReason||!!this.closing||!!this.capture||this.restorePending>0||
      this.managementChanging||this.mobileInvitationBusy||this.p3ConfigurationBusy||this.purgeFence>0||!!this.store.recovery||!!this.account(STUDIO_ID)?.hold;
  }
  /** 69169 purge, read-only: would the sweep remove anything now? Polled by the 2 s cleanup loop. */
  hiddenAccountPurgeCandidates():boolean{
    if(this.purgeBlocked())return false;
    const s=this.purgeCandidates(this.store!);return s.accounts.length+s.receipts.length>0;
  }
  /** 69169 purge, the cleanup loop's turn. The caller (InvitationKeyCleanup in index.ts) holds the background ordinary
   *  lease and the data-root lease. Returns the number of people removed. Never throws. */
  async sweepHiddenAccounts():Promise<number>{return this.purgeHiddenAccounts('sweep');}
  private async startupPurge(){
    if(this.purgeBlocked()||!this.hiddenAccountPurgeCandidates())return;
    const {acquireDataRootMutation}=await import('./dataRoot.js');
    const release=acquireDataRootMutation();if(!release){console.error(purgeLine('skipped',0,0,'startup'));return;}
    try{await this.purgeHiddenAccounts('startup');}finally{release();}
  }
  private backOffPurge(ids:readonly string[]|null,receipts:boolean){
    const prior=this.purgeBackoff&&this.purgeBackoff.revision===this.store?.revision?this.purgeBackoff:null;
    this.purgeBackoff={revision:this.store?.revision??-1,until:this.now()+PURGE_BACKOFF_MS,
      ids:ids===null||prior?.ids===null?null:new Set([...(prior?.ids??[]),...ids]),receipts:receipts||!!prior?.receipts};
  }
  /** The selection, minus whatever a recent failure backed off (purgeLiveness drops backed-off rows). */
  private purgeCandidates(store:IdentityStore,live=this.purgeLiveness(),scope?:string):PurgeSelection{
    // 69169 E: a purge scoped to one person (right after its Delete user) treats everyone else as busy and takes no receipts.
    const selection=purgeSelection(store,scope===undefined?live:{...live,busy:id=>id!==scope||live.busy(id)}),b=this.purgeBackoff;
    return b?.receipts||scope!==undefined?{accounts:selection.accounts,receipts:[]}:selection;
  }
  private async purgeHiddenAccounts(stage:'startup'|'sweep'|'delete',scope?:string):Promise<number>{
    if(this.purgeBlocked())return 0;
    const root=path.dirname(this.options.directory!);
    let selection:PurgeSelection=this.purgeCandidates(this.store!,undefined,scope);
    if(!selection.accounts.length&&!selection.receipts.length)return 0;
    // CR MED-1 (a): every folder and device-history check first, with no side effect at all. Rows that fail are backed
    // off and logged once; the others may still go.
    const pre=await purgePrecheck(root,selection.accounts).catch(()=>({failed:selection.accounts.map(a=>a.id),deviceHistory:true}));
    if(!pre.deviceHistory&&selection.accounts.length){this.backOffPurge(null,false);console.error(purgeLine('failed',0,0,stage,'device-history'));return 0;}
    if(pre.failed.length){this.backOffPurge(pre.failed,false);console.error(purgeLine('failed',0,0,stage,'folder-not-empty'));
      selection=this.purgeCandidates(this.store!,undefined,scope);if(!selection.accounts.length&&!selection.receipts.length)return 0;}
    let ids:ContentPrincipal[]=[];
    // Audit F4: another management step may have started during the precheck I/O. Re-check synchronously so this
    // purge only ever clears a flag it set itself.
    if(this.purgeBlocked())return 0;
    this.managementChanging=true;
    try{
      const {withPersonalCapture}=await import('./personalContentQueue.js');
      // CR MED-1: personal-content saving is closed only for this commit window; withPersonalCapture reopens it in its
      // finally on success and on failure alike.
      await withPersonalCapture(root,async()=>{
        await this.deviceSignOutSink()?.drainForDeletion?.();
        // Re-select after the drains; nothing else can change people now (managementChanging).
        const live=this.purgeLiveness(),again=this.purgeCandidates(this.store!,live,scope);
        if(again.accounts.map(a=>a.id).join()!==selection.accounts.map(a=>a.id).join()||again.receipts.join()!==selection.receipts.join())throw new PurgeFailure('target-changed');
        ids=selection.accounts.map(a=>a.id as ContentPrincipal);for(const id of ids)this.remoteChanging.add(id);
        try{
          // 69169 deletion audit: one record per removed person, durable before the store commit; no record, no removal.
          if(ids.length){
            const store=this.store!,records:DeletionAuditRecord[]=[];
            for(const row of selection.accounts){
              const reason=row.reason===INVITE_CANCELLED?'cancelled':'deleted-row';
              records.push(deletionAuditRecord({accountId:row.id,displayName:row.displayName,kind:'system-purge',reason,removed:await this.deletionAuditCounts(root,store,row),now:this.now()}));
            }
            await this.writeDeletionAudit(records).catch(()=>{throw new PurgeFailure('audit-write');});
          }
          let hooks:Awaited<ReturnType<typeof preparePurgePublication>>|undefined;
          const build=async(current:IdentityStore)=>{
            const turn=purgeSelection(current,{...live,busy:id=>!ids.includes(id as ContentPrincipal)&&(scope!==undefined||live.busy(id))}),inTurn=this.purgeBackoff?.receipts||scope!==undefined?{...turn,receipts:[]}:turn;
            if(inTurn.accounts.map(a=>a.id).join()!==ids.join()||inTurn.receipts.join()!==selection.receipts.join())throw new PurgeFailure('target-changed');
            const next=purgeIntent(current,inTurn);
            for(const r of next.selfDeletions??[])if(r.account!==null&&ids.includes(r.account)) {
              r.account=null;r.localAt=Math.max(r.acceptedAt,this.now());
              if(!r.network)r.completedAt=r.localAt;
            }
            parseIdentityStore(serialize(next));
            if(inTurn.accounts.length)hooks=await preparePurgePublication(root,current,next,inTurn.accounts,()=>{if(this.closing)throw new IdentityRefusal('Purge stopped.');},this.options.purgeFault);
            return next;
          };
          // Receipts alone touch only the identity store; people also change the layout and folders (fenced publication).
          // The writer may replace a hook's error with its latch error; keep the hook's closed reason.
          let hookFailure:PurgeFailure|undefined;
          const hook=async(work:()=>Promise<void>)=>{try{await work();}catch(error){if(error instanceof PurgeFailure)hookFailure=error;throw error;}};
          try{if(ids.length)await this.mutate(build,{before:()=>hook(()=>hooks!.before()),after:bytes=>hook(()=>hooks!.after(bytes))});else await this.mutate(build);}
          catch(error){throw hookFailure??(error instanceof PurgeFailure?error:new PurgeFailure('store-write'));}
        }finally{for(const id of ids)this.remoteChanging.delete(id);}
      });
    }catch(error){
      const reason:PurgeFailureReason=error instanceof PurgeFailure?error.reason:'io';
      this.backOffPurge(selection.accounts.map(a=>a.id),true);
      console.error(purgeLine('failed',0,0,stage,reason));return 0;
    }finally{this.managementChanging=false;}
    // The purge's own commit is not a reason to retry rows it backed off in this same attempt.
    if(pre.failed.length&&this.purgeBackoff)this.purgeBackoff.revision=this.store!.revision;
    // CR MED-1: sessions, reviews, challenges and caches of the removed people are dropped only after the commit.
    for(const id of ids)await this.forgetDeletedAccount(id,root).catch(()=>undefined);
    console.error(purgeLine('done',selection.accounts.length,selection.receipts.length,stage));
    return selection.accounts.length;
  }
  /** Forget runtime copies only after every ordinary/content writer has drained. */
  private async forgetDeletedAccount(account:string,root:string){
    const {purgeAccountChatCache}=await import('./chatRequests.js');
    const sessionIds=new Set<string>(),browserKeys=new Set<string>(),proofKeys=new Set<string>();
    for(const session of [...this.byId.values(),...this.ended])if(session.account===account){
      sessionIds.add(session.id);if(session.browserKey)browserKeys.add(hash(session.browserKey));
      this.endBundle(session,'revoked');
    }
    for(const [key,session]of this.sessions)if(session.account===account)this.sessions.delete(key);
    for(const [key,session]of this.byId)if(session.account===account)this.byId.delete(key);
    for(let index=this.ended.length-1;index>=0;index--)if(this.ended[index].account===account)this.ended.splice(index,1);
    for(const id of sessionIds)this.browserProofNonces.delete(id);
    for(const [key,review]of this.reviews)if(sessionIds.has(review.actorSessionId)||review.operation.targetId===account||sessionIds.has(review.operation.sessionId??''))this.reviews.delete(key);
    for(const [key,challenge]of this.deviceChallenges)if(challenge.account===account){proofKeys.add(hash(challenge.proofKey));this.deviceChallenges.delete(key);}
    for(const [key,challenge]of this.remoteChallenges)if(challenge.account===account){browserKeys.add(hash(challenge.browserKey));this.remoteChallenges.delete(key);}
    for(const [key,challenge]of this.approvalChallenges)if(challenge.intent.actor.accountId===account||challenge.intent.target.targetId===account){proofKeys.add(hash(challenge.proofKey));this.approvalChallenges.delete(key);}
    for(const key of this.deviceNonces.keys())if([...proofKeys].some(prefix=>key.startsWith(prefix+':')))this.deviceNonces.delete(key);
    for(const key of browserKeys){this.remoteOptionBudget.delete(key);this.invitationGuesses.delete('browser:'+key);}
    purgeAccountChatCache(root,account);
    await this.deviceSignOutSink()?.purgeAccount?.(account);
  }
  private async finishAccountDeletion(root:string,account:string){
    const {assertAccountChatSettled}=await import('./chatRequests.js');
    const row=this.store!.accounts.find(a=>a.id===account);
    if(!row||!isRegisteredPrincipal(row.id)||row.reason!==DELETE_PENDING||!isDeletedAccount(row))throw new AccountDeletionPending();
    const expected=this.diskBytes,file=path.join(root,'identity',IDENTITY_STORE_FILE),rowRevision=row.revision;
    // Root/content writers are fenced by the caller. Recheck exact canonical
    // authority after each await and immediately before each destructive syscall.
    // This detects an external replacement; it does not claim hostile-fs atomicity.
    const assertAuthority=()=>{
      const current=this.store?.accounts.find(a=>a.id===account),stat=lstatSync(file);
      if(expected===null||this.diskBytes!==expected||!current||current.revision!==rowRevision||current.reason!==DELETE_PENDING||!isDeletedAccount(current)||
        !stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.uid!==process.getuid?.()||realpathSync(file)!==file||readFileSync(file,'utf8')!==expected)throw new AccountDeletionPending();
    };
    assertAuthority();assertAccountChatSettled(root,account);
    await this.forgetDeletedAccount(account,root);assertAuthority();
    await eraseAccountFiles(root,row as RegisteredAccount,assertAuthority);
    await eraseDeviceHistory(root,account,assertAuthority);
    await this.mutate(store=>{
      assertAuthority();const next=structuredClone(store),target=next.accounts.find(a=>a.id===account);
      if(!target||!isDeletedAccount(target)||target.reason!==DELETE_PENDING)throw new AccountDeletionPending();
      target.reason=DELETE_COMPLETE;target.revision++;next.revision++;return next;
    });
  }
  private async recoverStartupMedia(restoreBytes:string){
    const root=path.dirname(this.options.directory!);
    const {acquireDataRootMutation}=await import('./dataRoot.js');
    const {withPersonalCapture,personalCaptureRoot}=await import('./personalContentQueue.js');
    const {readContentLayout,checkedLayoutPartitions}=await import('./contentLayout.js');
    const {settleInterruptedPersonalMedia}=await import('./personalMediaFiles.js');
    const release=acquireDataRootMutation();
    if(!release)throw Error('Personal media recovery root is busy.');
    try{
      await withPersonalCapture(root,async capture=>{
        const layout=readContentLayout(root,2),parts=checkedLayoutPartitions(layout);
        const expected=this.diskBytes,store=this.store!;
        const readCurrent=(name:string,bytes:string)=>{
          const file=path.join(this.options.directory!,name),stat=lstatSync(file);
          return stat.isFile()&&stat.nlink===1&&stat.uid===process.getuid?.()&&realpathSync(file)===file&&readFileSync(file,'utf8')===bytes;
        };
        const check=()=>{
          this.options.assertStartupMediaScope?.();
          if(this.closing||this.stateValue==='closed'||personalCaptureRoot(capture)!==root||this.store!==store||typeof expected!=='string'||
            layout.storeId!==store.storeId||layout.epoch!==store.epoch||this.diskBytes!==expected||
            !readCurrent(IDENTITY_STORE_FILE,expected)||!readCurrent(IDENTITY_RESTORE_FILE,restoreBytes))throw Error('Personal media startup authority ended.');
          layout.check();
        };
        check();
        for(const part of parts){
          try{settleInterruptedPersonalMedia(path.join(root,part.relativePath),check);}
          catch{
            check();
            console.error('[identity] Personal media recovery refused a partition with unverified content.');
          }
        }
      });
    }finally{release();}
  }

  /** open() calls this before publishing ready or issuing any sessions. */
  private async replayAccountDeletions(){
    const pending=this.store?.accounts.filter(a=>isDeletedAccount(a)&&a.reason===DELETE_PENDING)??[];
    if(!pending.length)return;
    const {acquireDataRootMutation}=await import('./dataRoot.js');
    const {withPersonalCapture}=await import('./personalContentQueue.js');
    const root=path.dirname(this.options.directory!);
    const releaseRoot=acquireDataRootMutation();if(!releaseRoot)throw new AccountDeletionPending();
    try{
      await withPersonalCapture(root,async()=>{
        await this.deviceSignOutSink()?.drainForDeletion?.();
        for(const row of pending)await this.finishAccountDeletion(root,row.id);
      });
    }finally{releaseRoot();}
  }
  private selfDeleteProvider(store:IdentityStore,binding?:{serverId:string;origin:string;configurationSha256:string}) {
    try {
      const provider=this.options.invitationProvider?.();
      if(!this.options.selfDeleteNodeRemoval||this.options.hiddenAccountPurge===false||!provider?.removeDevice||provider.binding.storeId!==store.storeId||
        binding&&(provider.binding.serverId!==binding.serverId||provider.binding.origin!==binding.origin||
          provider.binding.configurationSha256!==binding.configurationSha256))throw Error('provider');
      provider.check();
      return provider;
    } catch {throw new SelfDeleteError('ready');}
  }
  private selfDeleteActor(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown,underFence=false) {
    const session=ticket.session,account=session.account;
    if(!isRegisteredPrincipal(account)||session.principal!==account||session.context!=='personal'||session.audience!=='private-personal'||
      !session.deviceKeyBinding||!session.remoteCredential||!this.setupTickets.has(ticket)||this.inflight.get(ticket.id)!==session)throw new SelfDeleteError('unavailable');
    let ingress:ReturnType<IdentityRuntime['deviceIngress']>;
    try {ingress=this.deviceIngress(handle);this.assertManagementBinding(binding);}
    catch {throw new SelfDeleteError('ready');}
    const store=this.store!,row=this.account(account) as RegisteredAccount|undefined;
    if(store.recovery||this.account(STUDIO_ID)?.hold||row?.hold)throw new SelfDeleteError('held');
    if(!row||row.lifecycle!=='active'||this.closing||!sameDeviceBinding(session.deviceKeyBinding,ingress.binding)||
      !this.live(session as Session,false,underFence?account:undefined)||(!underFence&&!ticket.valid()))throw new SelfDeleteError('changed');
    const key=row.remote.credentials.find(k=>k.id===session.remoteCredential!.id);
    if(!key||key.kind!=='device-key-v2'||key.state!=='active'||!sameDeviceBinding(key,ingress.binding))throw new SelfDeleteError('unavailable');
    const configurationSha256=hash(readFileSync(path.join(binding.selection.configurationDirectory,'config.json'),'utf8'));
    const service={serverId:ingress.binding.serverId,origin:ingress.binding.origin};
    const provider=this.selfDeleteProvider(store,{...service,configurationSha256});
    if(!selfDeleteNodeId(ingress.binding.stableId))throw new SelfDeleteError('unavailable');
    const context={account,accountRevision:row.revision,remoteRevision:row.remote.revision,keyId:key.id,keyRevision:key.revision,
      approvalKeyId:key.approvalKeyId,approvalKeyRevision:key.approvalKeyRevision,approvalKey:key.enrollmentIntent.approvalKey.publicKey,
      statusKey:key.publicKeySPKI,sessionId:session.id,storeId:store.storeId,epoch:store.epoch,generation:store.authRun.generation,
      peer:ingress.binding,peerHash:selfDeletePeerHash(ingress.binding),service,configurationSha256,
      providerHash:selfDeleteProviderHash(provider.binding)};
    return {context,row};
  }
  selfDeleteCapability(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown):1|undefined {
    if(!this.options.selfDeleteNodeRemoval||!this.options.invitationProvider?.())return undefined;
    try {this.selfDeleteActor(ticket,binding,handle);return 1;}catch{return undefined;}
  }
  private selfDeleteCharge(bucket:string,max:number) {
    const now=this.remoteClock;
    if(now>=this.selfDeleteBudgetUntil) {
      this.selfDeleteBudgets.clear();this.selfDeleteBudgetUntil=now+SELF_DELETE_LIMITS.statusWindowMs;
    }
    const count=this.selfDeleteBudgets.get(bucket)??0;
    const totalKey=bucket.split(':',1)[0]+':total',total=this.selfDeleteBudgets.get(totalKey)??0;
    if(count>=max||total>=SELF_DELETE_LIMITS.totalAttempts)throw new SelfDeleteError('limited');
    this.selfDeleteBudgets.set(bucket,count+1);this.selfDeleteBudgets.set(totalKey,total+1);
  }
  private selfDeleteLivePreparation(p:SelfDeletePreparation) {
    return this.remoteClock<p.acceptedBefore&&performance.now()<p.deadline;
  }
  selfDeleteBegin(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown,raw:Buffer):SelfDeletePrepared {
    const {operationId}=selfDeleteBody('begin',raw);
    const {context:c,row}=this.selfDeleteActor(ticket,binding,handle);
    this.selfDeleteCharge('write:'+c.account,SELF_DELETE_LIMITS.attempts);
    if(this.managementChanging||this.capture||this.mobileInvitationBusy||this.p3ConfigurationBusy)throw new SelfDeleteError('busy');
    for(const [account,p] of this.selfDeletePreparations)if(!p.committing&&!this.selfDeleteLivePreparation(p))this.selfDeletePreparations.delete(account);
    const previous=this.selfDeletePreparations.get(c.account);
    if(previous) {
      if(previous.reply.operationId===operationId&&isDeepStrictEqual(previous.context,c)&&this.selfDeleteLivePreparation(previous))
        return previous.reply;
      if(previous.committing||isDeepStrictEqual(previous.context,c))throw new SelfDeleteError('busy');
      // A revoked proof or changed account context never holds a fresh session hostage.
      this.selfDeletePreparations.delete(c.account);
    }
    if(this.store!.selfDeletions?.some(r=>r.operationId===operationId)||
      [...this.selfDeletePreparations.values()].some(p=>p.reply.operationId===operationId))throw new SelfDeleteError('changed');
    if(this.selfDeletePreparations.size>=SELF_DELETE_LIMITS.preparations)throw new SelfDeleteError('busy');
    const challengeId=randomBytes(16).toString('base64url'),challenge=randomBytes(32).toString('base64url'),receipt=randomBytes(32).toString('base64url');
    const expiresAt=this.remoteClock+SELF_DELETE_LIMITS.challengeMs;
    const confirmation=deviceLP(['zeroos-personal-delete-v1',c.service.serverId,c.service.origin,c.storeId,String(c.epoch),String(c.generation),
      c.account,String(c.accountRevision),String(c.remoteRevision),c.sessionId,c.keyId,String(c.keyRevision),c.approvalKeyId,String(c.approvalKeyRevision),
      c.peer.stableId,c.peer.nodeKey,c.peer.tag,c.configurationSha256,operationId,deviceBytes(challengeId,16),deviceBytes(challenge,32),
      hash(receipt),String(expiresAt)]).toString('base64url');
    const reply=Object.freeze({operationId,challengeId,challenge,expiresInSeconds:SELF_DELETE_LIMITS.challengeMs/1000,accountLabel:row.displayName,receipt,confirmation});
    this.selfDeletePreparations.set(c.account,{account:c.account,context:c,reply,acceptedBefore:expiresAt,deadline:performance.now()+SELF_DELETE_LIMITS.challengeMs,committing:false});
    return reply;
  }
  async selfDeleteFinish(ticket:IdentityTicket,binding:RequiredRootBinding,handle:unknown,raw:Buffer,signal:AbortSignal):Promise<SelfDeleteStatus> {
    const body=selfDeleteBody('finish',raw),actor=this.selfDeleteActor(ticket,binding,handle),c=actor.context;
    this.selfDeleteCharge('write:'+c.account,SELF_DELETE_LIMITS.attempts);
    const prepared=this.selfDeletePreparations.get(c.account);
    if(!prepared||!this.selfDeleteLivePreparation(prepared)||prepared.reply.operationId!==body.operationId||prepared.reply.challengeId!==body.challengeId||
      !isDeepStrictEqual(prepared.context,c)||!verifyDeviceSignature(c.approvalKey,body.signature,Buffer.from(prepared.reply.confirmation,'base64url')))
      throw new SelfDeleteError('changed');
    if(prepared.committing||this.capture)throw new SelfDeleteError('busy');
    prepared.committing=true;
    let published=false;
    try {
      await this.deleteRegisteredAccount(c.account,{
        finishingTicket:ticket,
        check:()=>{
          if(signal.aborted)throw new SelfDeleteError('changed');
          const current=this.selfDeleteActor(ticket,binding,handle,true);
          this.assertSelfDeleteCheckpoint(binding.selection.root);
          if(!isDeepStrictEqual(c,current.context)||!this.selfDeleteLivePreparation(prepared))throw new SelfDeleteError('changed');
          return current.row;
        },
        record:(store,next,row)=>{
          const now=this.remoteClock;
          const retained=(store.selfDeletions??[]).filter(r=>r.completedAt===null||now-r.completedAt<SELF_DELETE_LIMITS.retentionMs);
          if(retained.some(r=>r.operationId===body.operationId))throw new SelfDeleteError('changed');
          if(retained.length>=SELF_DELETE_LIMITS.records)throw new SelfDeleteError('busy');
          const nodes=this.selfDeleteOwnedNodes(store,row,c.service);
          next.selfDeletions=[...structuredClone(retained),{operationId:body.operationId,receiptHash:hash(prepared.reply.receipt),
            statusKey:c.statusKey,peerHash:c.peerHash,service:c.service,epoch:c.epoch,acceptedAt:now,
            account:c.account,localAt:null,completedAt:null,network:nodes.length?{providerHash:c.providerHash,nodes,
              initiator:nodes.includes(c.peer.stableId)?c.peer.stableId:null}:null}];
        },
        commit:()=>{published=true;},
      });
    } catch(error) {
      if(published) {
        // Read only our checked durable publication. A write that may have renamed but was never confirmed remains uncertain.
        if(this.store!.selfDeletions?.some(r=>r.operationId===body.operationId))return {operationId:body.operationId,status:'pending',retryAfterSeconds:SELF_DELETE_LIMITS.pollSeconds};
        throw new SelfDeleteError('uncertain');
      }
      if(error instanceof SelfDeleteError)throw error;
      throw new SelfDeleteError('busy');
    } finally {
      prepared.committing=false;
      if(published)this.selfDeletePreparations.delete(c.account);
    }
    return {operationId:body.operationId,status:'pending',retryAfterSeconds:SELF_DELETE_LIMITS.pollSeconds};
  }
  selfDeleteStatus(binding:RequiredRootBinding,handle:unknown,raw:Buffer):SelfDeleteStatus {
    const request=selfDeleteBody('status',raw);
    let ingress:ReturnType<IdentityRuntime['deviceIngress']>;
    try {ingress=this.deviceIngress(handle,true);this.assertManagementBinding(binding);}
    catch {throw new SelfDeleteError('ready');}
    const now=this.remoteClock,peerHash=selfDeletePeerHash(ingress.binding),store=this.store!;
    this.selfDeleteCharge('status:'+peerHash,SELF_DELETE_LIMITS.attempts);
    const receiptHash=hash(request.receipt);
    const row=store.selfDeletions?.find(r=>r.operationId===request.operationId&&r.epoch===store.epoch&&r.peerHash===peerHash&&r.receiptHash===receiptHash);
    const prepare=row?undefined:[...this.selfDeletePreparations.values()].find(p=>p.reply.operationId===request.operationId&&
      p.context.epoch===store.epoch&&p.context.peerHash===peerHash&&hash(p.reply.receipt)===receiptHash&&this.selfDeleteLivePreparation(p));
    const key=row?.statusKey??prepare?.context.statusKey;
    if(!key||row?.completedAt!=null&&now-row.completedAt>=SELF_DELETE_LIMITS.retentionMs||Math.abs(now-request.at)>SELF_DELETE_LIMITS.statusWindowMs||
      !verifyDeviceSignature(key,request.signature,selfDeleteStatusMessage(ingress.binding,request)))throw new SelfDeleteError('unavailable');
    const nonce=request.operationId+':'+request.nonce;
    for(const [id,expires] of this.selfDeleteNonces)if(expires<now)this.selfDeleteNonces.delete(id);
    if(this.selfDeleteNonces.has(nonce)||this.selfDeleteNonces.size>=SELF_DELETE_LIMITS.totalAttempts*3)throw new SelfDeleteError('unavailable');
    ingress.check();this.selfDeleteNonces.set(nonce,request.at+SELF_DELETE_LIMITS.statusWindowMs);
    const operationId=request.operationId;
    if(!row) {
      if(prepare!.committing)throw new SelfDeleteError('uncertain');
      return {operationId,status:'notAccepted'};
    }
    this.assertSelfDeleteCheckpoint(binding.selection.root);
    if(row.localAt===null)return {operationId,status:'pending',retryAfterSeconds:SELF_DELETE_LIMITS.pollSeconds};
    return row.completedAt===null?{operationId,status:'localDeleted',localDeletedAt:this.iso(row.localAt),retryAfterSeconds:SELF_DELETE_LIMITS.pollSeconds}
      :{operationId,status:'deleted',completedAt:this.iso(row.completedAt)};
  }
  private assertSelfDeleteCheckpoint(root:string) {
    const file=path.join(root,'identity',IDENTITY_STORE_FILE);
    try {
      const stat=lstatSync(file);
      if(lstatSync(path.join(root,'.zeroos-layout-incomplete.json'),{throwIfNoEntry:false})||!stat.isFile()||
        stat.nlink!==1||stat.uid!==process.getuid?.()||realpathSync(file)!==file||readFileSync(file,'utf8')!==this.diskBytes)throw Error('checkpoint');
    } catch {throw new SelfDeleteError('ready');}
  }
  /** Called by the existing bounded provider loop under its ordinary and selected-root leases. */
  selfDeleteNetworkCandidates(): {id:string;revoke:()=>Promise<boolean>}[] {
    if(this.stateValue!=='ready'||this.latchReason||this.restorePending||this.closing||this.capture||
      this.managementChanging||this.mobileInvitationBusy||this.p3ConfigurationBusy||!this.store?.selfDeletions)return [];
    const store=this.store;
    const wall=this.remoteClock=Math.max(this.remoteClock,this.now());
    const expired=store.selfDeletions!.some(r=>r.completedAt!==null&&wall-r.completedAt>=SELF_DELETE_LIMITS.retentionMs);
    const cleanup=expired?[{id:'self-delete:expiry',revoke:async()=>{
      await this.mutate(current=>{
        const kept=(current.selfDeletions??[]).filter(r=>r.completedAt===null||wall-r.completedAt<SELF_DELETE_LIMITS.retentionMs);
        if(kept.length===current.selfDeletions?.length)return current;
        const next={...current,revision:current.revision+1};
        if(kept.length)next.selfDeletions=kept;else delete next.selfDeletions;
        return next;
      });
      // Allows another pass when a different receipt later expires.
      return false;
    }}]:[];
    let provider:InvitationProvider;
    try {provider=this.selfDeleteProvider(store);}
    catch {return cleanup;}
    const providerHash=selfDeleteProviderHash(provider.binding);
    for(const [id,retry] of this.selfDeleteNodeRetry)if(retry<=performance.now())this.selfDeleteNodeRetry.delete(id);
    for(const r of store.selfDeletions!) {
      if(store.recovery||this.account(STUDIO_ID)?.hold||r.epoch!==store.epoch||r.localAt===null||r.network?.providerHash!==providerHash)continue;
      for(const stableId of r.network.nodes) {
        if(stableId===r.network.initiator&&(r.network.nodes.length>1||wall-r.localAt<SELF_DELETE_LIMITS.graceMs))continue;
        const id='self-delete:'+r.operationId+':'+stableId;
        if(this.selfDeleteNodeRetry.has(id))continue;
        cleanup.push({id,revoke:async()=>{
          const check=()=>{
            const current=this.store!,row=current.selfDeletions?.find(item=>item.operationId===r.operationId);
            if(this.stateValue!=='ready'||this.latchReason||this.restorePending||this.closing||this.capture||this.managementChanging||
              this.mobileInvitationBusy||this.p3ConfigurationBusy||current.recovery||this.account(STUDIO_ID)?.hold||!row||row.epoch!==current.epoch||row.localAt===null||
              row.network?.providerHash!==providerHash||!row.network.nodes.includes(stableId)||this.selfDeleteNodeUsed(current,stableId)||
              this.selfDeleteProvider(current)!==provider)throw new SelfDeleteError('ready');
            this.assertSelfDeleteCheckpoint(path.dirname(this.options.directory!));
          };
          this.selfDeleteNodeRetry.set(id,performance.now()+SELF_DELETE_LIMITS.nodeRetryMs);
          try {
            check();
            const outcome=await provider.removeDevice!(stableId,check);
            if(outcome!=='removed'&&outcome!=='not-found')return false;
            await this.mutate(current=>{
              check();
              const next=structuredClone(current),row=next.selfDeletions!.find(item=>item.operationId===r.operationId)!;
              row.network!.nodes=row.network!.nodes.filter(id=>id!==stableId);
              if(!row.network!.nodes.length){row.network=null;row.completedAt=Math.max(row.localAt!,this.now());}
              next.revision++;
              return next;
            });
            this.selfDeleteNodeRetry.delete(id);
            return true;
          } catch {return false;}
        }});
      }
    }
    return cleanup;
  }
  private selfDeleteNodeReserved(store:IdentityStore,stableId:string) {
    return (store.selfDeletions??[]).some(r=>r.network?.nodes.includes(stableId));
  }
  private selfDeleteNodeUsed(store:IdentityStore,stableId:string,except?:RegisteredPrincipal) {
    return store.accounts.some(a=>a.id!==except&&'remote' in a&&(
      a.remote.credentials.some(k=>isDeviceCredential(k)&&k.state!=='revoked'&&k.stableId===stableId)||
      a.remote.invitations.some(i=>isDeviceInvitation(i)&&i.claim?.stableId===stableId&&i.expiresAt>this.remoteClock)));
  }
  private selfDeleteOwnedNodes(store:IdentityStore,row:RegisteredAccount,service:{serverId:string;origin:string}) {
    const owned=new Set<string>();
    const add=(id:string)=>{if(!selfDeleteNodeId(id))throw new SelfDeleteError('unavailable');owned.add(id);};
    for(const k of row.remote.credentials)if(isDeviceCredential(k)&&k.serverId===service.serverId&&k.origin===service.origin)add(k.stableId);
    for(const i of row.remote.invitations)if(isDeviceInvitation(i)&&i.serverId===service.serverId&&i.origin===service.origin&&i.claim)add(i.claim.stableId);
    return [...owned].filter(id=>!this.selfDeleteNodeReserved(store,id)&&!this.selfDeleteNodeUsed(store,id,row.id));
  }
  private async hostDeleteUser(ticket:IdentityTicket,body:Record<string,unknown>,binding:RequiredRootBinding,signal?:AbortSignal){
    if(!exactKeys(body,['action','targetId','accountRevision','remoteRevision'])||!isRegisteredPrincipal(body.targetId)||!isCount(body.accountRevision)||!isCount(body.remoteRevision))throw new IdentityRefusal('Deletion target changed.');
    const account=body.targetId,storeId=this.store!.storeId,epoch=this.store!.epoch,revision=this.store!.revision;
    const check=()=>{
      signal?.throwIfAborted();this.hostUsersTicket(ticket);this.issuanceReady();this.assertManagementBinding(binding);
      if(this.closing||this.store!.storeId!==storeId||this.store!.epoch!==epoch||this.store!.revision!==revision)throw new IdentityRefusal('Deletion review changed. Refresh and try again.');
      const row=this.store!.accounts.find(a=>a.id===account);
      if(!row||!('remote' in row)||isDeletedAccount(row)||row.hold||row.revision!==body.accountRevision||row.remote.revision!==body.remoteRevision)throw new IdentityRefusal('Deletion target changed.');
      assertDeletionObligations(this.store!,account,this.invitationKeyRevoked);assertDeviceMintObligations(this.store!,account,r=>this.deviceMintOwners.has(r.operationId),this.deviceMintKeyRevoked);return row as RegisteredAccount;
    };
    if(this.managementChanging||this.mobileInvitationBusy||this.p3ConfigurationBusy)throw new IdentityRefusal('Another management operation is running.');
    check();
    const target=`${account}: delete user`,effect=effectDescriptor('identity.remote',target,
      'This person and their chats, images, files, projects, Memory and BioVault data will be removed completely. Backups and exports you already made are kept. This can’t be undone.',
      {target,storeId,epoch,revision},120000);
    // Keep the fresh native proof through drains/preflight; consume only at the
    // serialized durable-retirement frontier, never in the generic early helper.
    const proof=await this.confirmEffect(ticket,effect,signal);check();proof.check();
    await this.deleteRegisteredAccount(account,{check:()=>{proof.check();return check();},commit:()=>proof.consume(effect)});
    return {status:'confirmed' as const,targetId:account};
  }
  private async deleteRegisteredAccount(account:RegisteredPrincipal,permit:DeletionPermit) {
    // Load operational owners at deletion time to avoid Identity/Chat import cycles.
    const {ordinaryOperations}=await import('./ordinaryOperations.js');
    const {acquireDataRootMutation}=await import('./dataRoot.js');
    const {withPersonalCapture}=await import('./personalContentQueue.js');
    const {readContentLayout,inspectPersonalStores}=await import('./contentLayout.js');
    const {assertAccountChatSettled}=await import('./chatRequests.js');
    const root=path.dirname(this.options.directory!);
    const check=()=>{const row=permit.check();assertDeletionObligations(this.store!,account,this.invitationKeyRevoked);assertDeviceMintObligations(this.store!,account,r=>this.deviceMintOwners.has(r.operationId),this.deviceMintKeyRevoked);return row;};
    if(this.managementChanging||this.mobileInvitationBusy||this.p3ConfigurationBusy)throw permit.finishingTicket?new SelfDeleteError('busy'):new IdentityRefusal('Another management operation is running.');
    this.managementChanging=true;this.remoteChanging.add(account);
    const ordinary=this.options.ordinaryOperations??ordinaryOperations,lease=ordinary.acquire();
    const releaseRoot=lease?acquireDataRootMutation():null;
    let capture:ReturnType<OrdinaryOperations['beginCapture']>=null,intentAttempted=false,deleted=false;
    try{
      if(!lease||!releaseRoot)throw permit.finishingTicket?new SelfDeleteError('busy'):new IdentityRefusal('Account data is busy.');
      await lease.prepare();check();capture=ordinary.beginCapture(lease);
      if(!capture)throw permit.finishingTicket?new SelfDeleteError('busy'):new IdentityRefusal('Account data is busy.');
      await capture.drain();
      await withPersonalCapture(root,async token=>{
        const assertCurrent=()=>{capture!.assertCurrent();token.check();return check();};
        assertCurrent();await this.deviceSignOutSink()?.drainForDeletion?.();
        const row=assertCurrent();
        await inspectPersonalStores(readContentLayout(root,2),true);
        const files=await deletionFiles(root,row);await files.check();await inspectDeviceHistory(root);
        assertAccountChatSettled(root,account);
        if([...this.inflight].some(([id,session])=>session.account===account&&id!==permit.finishingTicket?.id))throw permit.finishingTicket?new SelfDeleteError('busy'):new IdentityRefusal('This user still has an operation in progress. Try again after it finishes.');
        assertCurrent();
        // 69169 deletion audit: the record is durable before the retirement commit; if it cannot be written, nothing is deleted.
        const record=deletionAuditRecord({accountId:row.id,displayName:row.displayName,kind:'manual-delete',removed:await this.deletionAuditCounts(root,this.store!,row),now:this.now()});
        await this.writeDeletionAudit([record]).catch(()=>{console.error(`[identity] account-delete at=${new Date().toISOString()} result=refused reason=audit-write`);throw new IdentityRefusal("Delete user isn't working. Contact your Admin.");});
        this.options.purgeFault?.('delete-after-audit');
        assertCurrent();
        await this.mutate(store=>{
          const row=assertCurrent(),next=deletionIntent(store,account);
          permit.record?.(store,next,row);
          parseIdentityStore(serialize({...next,schemaVersion:selectIdentityWriteVersion(store,next)}));
          permit.commit();intentAttempted=true;return next;
        });
        // Once retirement is durable, client cancellation cannot abandon cleanup.
        await this.finishAccountDeletion(root,account);
      },{signal:capture.signal});
      deleted=true;
    }catch(error){
      if(intentAttempted){const pending=new AccountDeletionPending();this.latchReason=pending.message;ordinary.close();ordinary.failFinalization(pending.message);throw pending;}
      throw error;
    }finally{
      capture?.release();this.remoteChanging.delete(account);this.managementChanging=false;
      // 69169 E: no hidden row is left behind a Delete user. Still under this request's ordinary and data-root leases, the
      // guarded purge removes the retired shell (row, roles, layout entry, folder) right after the delete committed. If a
      // precondition blocks it (another management or restore operation, a recovery/Owner hold, a capture, a network key
      // revocation still waiting: keys always go first, or a backoff), nothing happens here and the 2 s cleanup loop removes
      // the shell on a later tick once the block clears (purgeReason 'deleted'). It never changes this response.
      try{if(deleted){permit.finishingTicket?.release();await this.purgeAfterDelete(account);}}finally{releaseRoot?.();lease?.release();}
    }
  }
  private async purgeAfterDelete(account:string){
    try{
      if(this.purgeBlocked())return;
      if(this.invitationKeyCleanupCandidates().length||this.deviceKeyMintCleanupCandidates().length)return;
      await this.purgeHiddenAccounts('delete',account);
    }catch{/* left for the cleanup loop */}
  }
  async hostManage(ticket:IdentityTicket,input:unknown,binding:RequiredRootBinding,signal?:AbortSignal):Promise<{status:'confirmed';targetId?:string;invitation?:{id:string;secret:string;code?:string;expiresAt:number}}>{
    this.hostUsersTicket(ticket);
    const body=input as Record<string,unknown>,id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,1366}$/.test(v);
    if(!body||typeof body!=='object'||Array.isArray(body)||typeof body.action!=='string')throw new IdentityRefusal('Management unavailable.');
    const action=body.action;
    if(action==='delete-user')return this.hostDeleteUser(ticket,body,binding,signal);
    if(['invite','cancel','approve','decline','block','revoke-sessions','revoke-device'].includes(action)){
      // Registered people (template User). One confirmation per request, covered by the session unlock.
      const superApprove=action==='approve'&&isRegisteredPrincipal(body.targetId)&&((r)=>!!(r?.super||r?.canPower))(personRoles(this.store,body.targetId));
      const target=isRegisteredPrincipal(body.targetId)?this.account(body.targetId) as RegisteredAccount:undefined;
      const retired=action==='invite'&&target?.lifecycle==='active'&&target.remote.credentials.length>=MAX_STORED_PASSKEYS?target.remote.credentials.find(c=>isPasskeyCredential(c)&&c.state==='revoked'):undefined;
      const recoveryDigest=retired&&isPasskeyCredential(retired)?retiredCredentialDigest(retired):undefined;
      const pending=action==='approve'&&target?.remote.credentials.find(c=>c.id===body.credentialId);
      const approvalDigest=pending?target!.remote.invitations.find(i=>i.id===pending.invitationId)?.retiredCredentialDigest:undefined;
      const recovery=recoveryDigest||approvalDigest?{target:body.targetId,accountRevision:body.accountRevision,remoteRevision:body.remoteRevision,retiredCredentialDigest:recoveryDigest||approvalDigest,...(approvalDigest?{credentialId:body.credentialId,readBack:body.readBack}:{})}:undefined;
      let granted=false;const fresh=action==='invite'&&body.targetId===undefined,label=fresh?'new person: invite':recoveryDigest?`${body.targetId}: recover passkey`:superApprove?`${String(body.targetId)}: approve credential`:`${String(body.targetId)}: ${action}`;
      const authorize:ManagementAuthorizer=async()=>{if(!granted){await this.hostConfirm(ticket,label,signal,recovery);granted=true;}return {allowed:true,grantRevision:1,check:()=>this.hostUsersTicket(ticket)};};
      const request=fresh?{version:1,action,grantRevision:1,displayName:body.displayName,expectedRevision:this.store!.revision}:{...body,version:1,grantRevision:1};
      return this.manageAccount(ticket,request,binding,authorize,true,false,superApprove,recoveryDigest||approvalDigest);
    }
    if(action==='set-feature'){
      // RB3 L3: per-person switch from the Mac. Covered by the session unlock; same value is a no-op without a prompt.
      const keys=['action','targetId','accountRevision','remoteRevision','rolesRevision','feature','on'];
      if(!exactKeys(body,keys)||!isRegisteredPrincipal(body.targetId)||!isFeatureKey(body.feature)||body.feature==='chat'||isBaselineFeature(body.feature)&&body.on!==true||typeof body.on!=='boolean')throw new IdentityRefusal('Management unavailable.');
      let granted=false;const label=`${body.targetId}: feature ${body.feature} ${body.on?'on':'off'}`;
      const authorize:ManagementAuthorizer=async()=>{const roles=personRoles(this.store,body.targetId as string);
        const review=isPersonalTool(body.feature)&&!isBaselineFeature(body.feature)&&body.on===true&&this.privateAuthority.personalTools===true&&!roles?.reviewedTools?.includes(body.feature);
        if(!granted&&!isBaselineFeature(body.feature)&&(review||roles?.features[body.feature as FeatureKey]!==body.on)){await this.hostConfirm(ticket,label,signal);granted=true;}return {allowed:true,grantRevision:1,check:()=>this.hostUsersTicket(ticket)};};
      return this.manageAccount(ticket,{...body,version:1,grantRevision:1},binding,authorize,true);
    }
    if(action==='set-prompt-filter')return this.hostSetPromptFilter(ticket,body,binding,signal);
    if(action==='set-storage-limit')return this.hostSetStorageLimit(ticket,body,binding,signal);
    if(action==='set-super'||action==='set-power'||action==='set-invite')return this.hostSetRole(ticket,body,binding,signal);
    if(action==='unblock'){
      const account=body.targetId;if(!isRegisteredPrincipal(account)||Object.keys(body).sort().join(',')!=='action,targetId')throw new IdentityRefusal('Management unavailable.');
      await this.hostConfirm(ticket,`${account}: unblock`,signal);let changed=false;
      try{await this.mutate(current=>{
        this.hostUsersTicket(ticket);this.assertManagementBinding(binding);const next=structuredClone(current),row=next.accounts.find(a=>a.id===account),r=row?this.remoteEnvelope(next,account):null;
        if(!row||!r||!r.blocked||row.lifecycle!=='active')throw new IdentityRefusal('Unblock unavailable.');
        r.blocked=false;row.revision++;r.revision++;next.revision++;parseIdentityStore(serialize(next));this.remoteChanging.add(account!);changed=true;return this.withActivity(next,ticket.session.principal,'remote-access-changed',account+': unblock');
      });}finally{if(changed)this.remoteChanging.delete(account!);}
      return {status:'confirmed'};
    }
    // RB3 r3 (X review r2): the unreachable super-approve / super-decline handlers are removed (refused like any unknown
    // action); Builder delta2 0023 drops the client calls and the contract members.
    if(action==='disconnect-all'&&Object.keys(body).join()==='action'){
      await this.hostConfirm(ticket,'all phones and browsers: disconnect',signal);
      this.remoteChallenges.clear();for(const s of this.byId.values())if(s.remoteCredential)this.endBundle(s,'revoked');
      return {status:'confirmed'};
    }
    throw new IdentityRefusal('Management unavailable.');
  }

  /** RB3 L3: Super and restart/shutdown permission, Mac admin only. ON needs a fresh native authentication (enforced on
   *  the server in HostEntry.respond via requiresFreshAuthentication: only 'approve-fresh' resolves the prompt, RB3 L1 shape); OFF is covered by the session unlock. Turning Super off clears canPower and canInvite.
   *  rb3-r1 (R2, AppArchitect 14:21 CET): EVERY change here, ON or OFF (granting Super, power or Can invite included), bumps the
   *  person's account revision (row.revision++ below), so it ends every session of that person (live() compares the session's
   *  accountRevision); Super OFF also ends them explicitly. Keeping sessions alive through a promotion is a next-build item.
   *  Same value: no-op. Stale revisions / bad target: refused (route maps to 409). */
  private promptFilterFor(row:IdentityAccount):PromptFilterView {
    const setting=this.store!.promptFilters?.find(p=>p.account===row.id);
    return {on:setting?.on??true,revision:setting?.revision??0,accountRevision:row.revision};
  }
  private async hostSetPromptFilter(ticket:IdentityTicket,body:Record<string,unknown>,binding:RequiredRootBinding,signal?:AbortSignal) {
    const target=body.targetId,on=body.on;
    if(!exactKeys(body,['action','targetId','accountRevision','filterRevision','on'])||
      (target!==STUDIO_ID&&!isRegisteredPrincipal(target))||typeof on!=='boolean'||
      !isCount(body.accountRevision)||!isCount(body.filterRevision))throw new IdentityRefusal('Prompt filter setting unavailable.');
    const initial=this.store!;
    const check=()=>{
      signal?.throwIfAborted();this.hostUsersTicket(ticket);this.issuanceReady();
      this.assertManagementBinding(binding,true);
      const row=this.account(target);
      if(!row||row.lifecycle==='retired'||row.hold||this.account(STUDIO_ID)?.hold||this.closing||
        this.store!.epoch!==initial.epoch||this.store!.storeId!==initial.storeId||row.revision!==body.accountRevision)
        throw new IdentityRefusal('Prompt filter setting changed.');
      const setting=this.promptFilterFor(row);
      if(setting.revision!==body.filterRevision)throw new IdentityRefusal('Prompt filter setting changed.');
      return setting;
    };
    const saved=check();
    if(saved.on===on)return {status:'confirmed' as const,targetId:target};
    const label=target+': disable prompt filter';
    const effect=effectDescriptor('identity.remote',label,'Turn off prompt checks for this account on this zeroOS server.',
      {target,storeId:initial.storeId,epoch:initial.epoch,accountRevision:saved.accountRevision,filterRevision:saved.revision,on},120000);
    const proof=on?undefined:await this.confirmEffect(ticket,effect,signal);
    await this.mutate(current=>{
      check();
      const next=structuredClone(current);
      next.promptFilters=[...(next.promptFilters??[]).filter(p=>p.account!==target),{account:target,on,revision:saved.revision+1}];
      proof?.consume(effect);
      return this.withActivity(next,ticket.session.principal,'prompt-filter-changed',target+(on?': on':': off'));
    });
    return {status:'confirmed' as const,targetId:target};
  }
  hostBadResponses(ticket:IdentityTicket,binding:RequiredRootBinding):BadResponseView[] {
    this.hostUsersTicket(ticket);this.issuanceReady();this.assertManagementBinding(binding,true);
    return [...this.store!.badResponses??[]].reverse().map(r=>({
      reportId:r.reportId,kind:r.kind,reporter:this.account(r.account)?.displayName??'Account',at:this.iso(r.at),
    }));
  }
  async recordBadResponse(ticket:IdentityTicket,input:BadResponseInput,checkItem:()=>Promise<()=>void>):Promise<BadResponseReceipt> {
    const proof=identityContentProof(ticket),account=proof.principal;
    if(!isRegisteredPrincipal(account)||!ticket.session.deviceKeyBinding||proof.audience!=='private-personal')throw new BadResponseError('unavailable');
    this.remoteClock=Math.max(this.remoteClock,this.now());
    if(this.remoteClock>=this.reportBudgetUntil) {
      this.reportBudget.clear();this.reportAttempts=0;this.reportBudgetUntil=this.remoteClock+BAD_RESPONSE_LIMITS.windowMs;
    }
    const attempts=this.reportBudget.get(account)??0;
    if(attempts>=BAD_RESPONSE_LIMITS.accountAttempts||this.reportAttempts>=BAD_RESPONSE_LIMITS.globalAttempts)throw new BadResponseError('limited');
    this.reportBudget.set(account,attempts+1);this.reportAttempts++;
    const itemHash=hash(JSON.stringify(input.kind==='image'?['bad-response-image-v1',input.imageId]:
      ['bad-response-reply-v1',input.conversationId,input.messageId]));
    let reportId:string|undefined;
    const check=await checkItem();
    try {
      await this.mutate(current=>{
        proof.check();this.issuanceReady();check();
        const reports=current.badResponses??[];
        reportId=reports.find(r=>r.account===account&&r.kind===input.kind&&r.itemHash===itemHash)?.reportId;
        if(reportId)return current;
        if(reports.length>=BAD_RESPONSE_LIMITS.all||reports.filter(r=>r.account===account).length>=BAD_RESPONSE_LIMITS.byAccount)throw new BadResponseError('limited');
        reportId=randomUUID();
        return {...current,revision:current.revision+1,badResponses:[...reports,{reportId,account,kind:input.kind,itemHash,at:this.now()}]};
      });
    } catch(error) {throw error instanceof BadResponseError?error:new BadResponseError('ready');}
    return {version:1,status:'recorded',reportId:reportId!};
  }
  private async hostSetStorageLimit(ticket:IdentityTicket,body:Record<string,unknown>,binding:RequiredRootBinding,signal?:AbortSignal){
    const account=body.targetId,limit=body.storageLimitMb;
    if(!exactKeys(body,['action','targetId','accountRevision','remoteRevision','rolesRevision','storageLimitMb'])||
        !isRegisteredPrincipal(account)||!isCount(body.accountRevision)||!isCount(body.remoteRevision)||!isCount(body.rolesRevision)||!isPersonalStorageLimitMb(limit))throw new IdentityRefusal('Invalid Personal storage limit.');
    const eligible=()=>{
      this.hostUsersTicket(ticket);this.assertManagementBinding(binding);this.remoteEffective(account,true);
      const row=this.account(account) as RegisteredAccount|undefined,roles=personRoles(this.store,account);
      if(!row||!roles||row.revision!==body.accountRevision||row.remote.revision!==body.remoteRevision||roles.revision!==body.rolesRevision)throw new IdentityRefusal('Management target changed.');
      return roles;
    };
    if(personalStorageLimitBytes(eligible().storageLimitMb)===personalStorageLimitBytes(limit))return {status:'confirmed' as const,targetId:account};
    await this.hostConfirm(ticket,`${account}: storage ${limit===null?'Unlimited':`${limit} MB`}`,signal);
    let changed=false;
    try{await this.mutate(current=>{
      const roles=eligible();
      if(signal?.aborted||this.remoteChanging.has(account))throw new IdentityRefusal('Management target changed.');
      const next=structuredClone(current);
      roles.storageLimitMb=limit;roles.revision++;storeRoles(next,roles);next.revision++;
      this.remoteChanging.add(account);changed=true;
      return this.withActivity(next,ticket.session.principal,'feature-changed',`${account}: storage`);
    });}finally{if(changed)this.remoteChanging.delete(account);}
    return {status:'confirmed' as const,targetId:account};
  }
  private async hostSetRole(ticket:IdentityTicket,body:Record<string,unknown>,binding:RequiredRootBinding,signal?:AbortSignal):Promise<{status:'confirmed';targetId:string}>{
    const kind=body.action==='set-super'?'super':body.action==='set-invite'?'canInvite':'canPower',value=body[kind],account=body.targetId;
    if(!exactKeys(body,['action','targetId','accountRevision','remoteRevision','rolesRevision',kind])||typeof value!=='boolean'||!isRegisteredPrincipal(account)||!isCount(body.accountRevision)||!isCount(body.remoteRevision)||!isCount(body.rolesRevision))throw new IdentityRefusal('Management unavailable.');
    const guard=()=>{
      this.hostUsersTicket(ticket);this.assertManagementBinding(binding);this.remoteEffective(account,true);
      const row=this.account(account) as RegisteredAccount|undefined;if(!row||row.revision!==body.accountRevision||row.remote.revision!==body.remoteRevision)throw new IdentityRefusal('Management target changed.');
      const roles=personRoles(this.store,account)!;if(roles.revision!==body.rolesRevision)throw new IdentityRefusal('Management target changed.');
      if(value){
        // A grant needs an active, unblocked, unheld person with at least one approved credential; power also needs Super.
        if(row.lifecycle!=='active'||row.hold||row.remote.blocked||!row.remote.credentials.some(c=>c.state==='active'))throw new IdentityRefusal('Role target unavailable.');
        if(kind==='canPower'&&!roles.super)throw new IdentityRefusal('Power requires Super.');
        // rb3-r4 (Owner ruling 6): "Can invite" is valid only for an active Super; refused for anyone else.
        if(kind==='canInvite'&&!roles.super)throw new IdentityRefusal('Invite requires Super.');
      }
      return roles;
    };
    const stateOf=(r:PersonRoles)=>kind==='canInvite'?r.canInvite===true:r[kind];
    const before=guard();if(stateOf(before)===value)return {status:'confirmed',targetId:account};
    // rb3-r4: "Can invite" ON is '<id>: allow invite' (fresh-only, hostEntry isInviteGrantEffect); OFF '<id>: disallow invite' (session-covered).
    await this.hostConfirm(ticket,kind==='canInvite'?`${account}: ${value?'allow':'disallow'} invite`:`${account}: ${value?'grant':'revoke'} ${kind==='super'?'super':'power'}`,signal);
    let changed=false;
    try{await this.mutate(current=>{
      guard();const next=structuredClone(current),row=next.accounts.find(a=>a.id===account) as RegisteredAccount,roles=personRoles(next,account)!;
      if(stateOf(roles)===value)throw new IdentityRefusal('Management target changed.');
      // Turning Super off clears canPower and canInvite (Owner ruling 6).
      if(kind==='super'){roles.super=value;roles.superChangedAt=this.iso();if(!value){roles.canPower=false;delete roles.canInvite;}}else if(kind==='canInvite'){if(value)roles.canInvite=true;else delete roles.canInvite;}else roles.canPower=value;
      roles.revision++;storeRoles(next,roles);row.revision++;row.remote.revision++;next.revision++;
      parseIdentityStore(serialize({...next,schemaVersion:selectIdentityWriteVersion(current,next)}));this.remoteChanging.add(account!);changed=true;
      return this.withActivity(next,ticket.session.principal,kind==='super'?(value?'super-granted':'super-revoked'):kind==='canInvite'?(value?'invite-granted':'invite-revoked'):(value?'power-granted':'power-revoked'),account);
    });}finally{if(changed)this.remoteChanging.delete(account!);}
    if(kind==='super'&&!value){for(const [id,c]of this.remoteChallenges)if(c.account===account)this.remoteChallenges.delete(id);for(const s of this.byId.values())if(s.remoteCredential&&s.account===account)this.endBundle(s,'revoked');}
    return {status:'confirmed',targetId:account};
  }

  /** Server-side exact effect; binds actor, context, target, revision, epoch and expiry. */
  review(ticket: IdentityTicket, operation: Operation): ReviewResult {
    const reason = this.requireReady();
    if (reason) return unavailable(reason);
    if (!ticket.valid()) return unavailable('This identity session ended.');
    const checked = this.check(ticket, operation);
    if ('reason' in checked) return unavailable(checked.reason);
    const operationId = `op_${randomBytes(12).toString('base64url')}`;
    const ttl = this.options.reviewTtlMs ?? 0;
    if (ttl <= 0) return unavailable('Operation review is not configured.');
    this.prune();
    if (this.reviews.size >= 256) return unavailable('Too many pending reviews. Wait for expiry.');
    const account = this.reviewedAccount(operation, ticket.session);
    this.reviews.set(operationId, {
      operationId, operation: { ...operation }, actorSessionId: ticket.session.id, actorContext: ticket.session.context,
      accountRevision: account.revision, epoch: this.store!.epoch, expiresAt: this.now() + ttl, used: false,
    });
    return { status: 'ready', effect: { operationId, ...checked.effect, revision: account.revision, context: `${DISPLAY[ticket.session.principal]} · this computer`, expiresInSeconds: Math.floor(ttl / 1000) } };
  }

  private check(ticket: Pick<IdentityTicket, 'session'>, operation: Operation): { reason: string } | { effect: Omit<ExactEffect, 'operationId' | 'revision' | 'context' | 'expiresInSeconds'> } {
    const session = ticket.session;
    const owner = this.reviewedAccount(operation, session);
    switch (operation.kind) {
      case 'sign-out':
        return { effect: { title: 'Sign out', target: sessionDisplayDescription(session.description), will: ['End this session now', ...(this.rememberedContentId(session)?['Require a new pairing to reconnect ZER0']:[])], willNot: ['Sign out your other sessions', 'Change any account, hold or permission'] } };
      case 'sign-out-everywhere':
        return { effect: { title: 'Sign out everywhere', target: this.account(session.account)?.displayName??DISPLAY[session.principal]??'Account', will: [`End every ${DISPLAY[session.principal]} session, including this one`, ...(session.account===STUDIO_ID?['Require a new pairing for every remembered ZER0']:[])], willNot: ['Change any account, hold or permission', 'Delete any content'] } };
      case 'revoke-session': {
        const target = operation.sessionId ? this.byId.get(operation.sessionId) : undefined;
        if (!target || !this.bundleLive(target)) return { reason: 'That session is not active.' };
        if (target.id === session.id) return { reason: 'This is the session you are using. Use Sign out to end it.' };
        if (target.account !== session.account && session.context !== 'admin') return { reason: 'You can revoke only your own sessions.' };
        return { effect: { title: 'Revoke session', target: sessionDisplayDescription(target.description), will: ['End that session now', ...(this.rememberedContentId(target)?['Require a new pairing to reconnect ZER0']:[])], willNot: ['End this session', 'Change any account, hold or permission'] } };
      }
      case 'review-hold':
        if (session.context !== 'admin') return { reason: 'Only the Local Admin on this computer can review a hold.' };
        if (!this.options.nativeConfirmation) return { reason: 'A trusted local confirmation is required to review a hold. It is not available in this build.' };
        if (!this.account(operation.targetId) || !owner.hold) return { reason: 'There is no hold to review for this account.' };
        if (operation.expectedRevision !== owner.revision) return { reason: 'This account changed. Reopen it and review again.' };
        return { effect: { title: `Release ${owner.hold.kind} hold`, target: owner.displayName,
          will: [`Release the ${owner.hold.kind} hold on ${owner.displayName}`, ...(this.store!.recovery ? ['Record your recovery decision: affected accounts were unknown'] : [])],
          willNot: [`Change lifecycle (stays ${owner.lifecycle})`, 'Grant or change any permission', 'Restore any ended session'] } };
      case 'block': case 'retire': case 'reject': case 'unblock':
        return { reason: operation.targetId === STUDIO_ID ? 'Local Admin cannot be blocked, retired or rejected. Sign out its sessions instead.' : operation.targetId === undefined ? NO_SECOND_OWNER : 'That person does not exist.' };
      case 'review-delegation': case 'revoke-delegation':
        return { reason: IDENTITY_UNAVAILABLE.delegation };
      default:
        return { reason: NOT_IN_P1 };
    }
  }

  /** Commit rechecks every review binding; only a server read-back is `confirmed`. */
  async commit(ticket: IdentityTicket, operation: Operation, operationId: string, signal?: AbortSignal): Promise<Outcome> {
    const reason = this.requireReady();
    if (reason) return unavailable(reason);
    if (!ticket.valid()) return { status: 'refused', reason: 'This identity session ended. Nothing changed.' };
    const review = this.reviews.get(operationId);
    if (!review) return { status: 'refused', reason: 'This review is unknown or has expired. Nothing changed.' };
    if (review.used) return { status: 'refused', reason: 'This review was already used. Nothing changed.' };
    review.used = true;
    const session = ticket.session as Session;
    const refusal = this.authorityRefusal(review, operationId, session, operation);
    if (refusal) return { status: 'refused', reason: refusal };
    switch (operation.kind) {
      case 'sign-out': {
        this.endBundle(session, 'revoked', ticket.id);
        // Owner L310: ZER0 has no sign-out; ending its own pairing (Clear client pairing) is recorded as "pairing cleared".
        const pairing = this.rememberedContentId(session);
        return this.recordAfterRevocation(session.principal, pairing ? 'pairing-cleared' : 'signed-out', session.id, pairing ? 'ZER0 pairing cleared.' : 'Signed out of this session.', pairing);
      }
      case 'sign-out-everywhere': {
        const targets = [...this.byId.values()].filter((item) => item.account === session.account && (item.state === 'active' || item.admin?.state === 'active'));
        for (const item of targets) this.endBundle(item.id === session.id ? session : item, 'revoked', item.id === session.id ? ticket.id : null);
        return this.recordAfterRevocation(session.principal, 'signed-out-everywhere', session.principal, `Signed out ${targets.length} session${targets.length === 1 ? '' : 's'}.`, session.account === STUDIO_ID ? 'all' : undefined);
      }
      case 'revoke-session': {
        const target = this.byId.get(operation.sessionId!)!;
        if(target.account!==session.account){
          const describe=()=>effectDescriptor('identity.revoke-session',target.id,
            `End the selected ${DISPLAY[target.principal]} session. No content or permissions are changed.`,
            {operation,operationId,targetId:target.id,account:target.account,state:target.state,revision:this.reviewedAccount(operation,session).revision},Math.min(120000,Math.floor(review.expiresAt-this.now())));
          try {const effect=describe(),proof=await this.confirmEffect(ticket,effect,signal);
            if(this.authorityRefusal(review,operationId,session,operation)||this.byId.get(target.id)!==target)throw Error('Session changed.');
            // Keep the exact original expiry, while revalidating the actual target fields.
            proof.consume({...describe(),ttlMs:effect.ttlMs});
          }catch{return {status:'refused',reason:'Native session revocation was denied, expired or changed. Nothing changed.'};}
        }
        this.endBundle(target, 'revoked');
        return this.recordAfterRevocation(session.principal, 'session-revoked', target.id, 'Session ended.', this.rememberedContentId(target));
      }
      case 'review-hold':
        return this.releaseHold(review, operationId, session, operation, signal);
      default:
        return { status: 'refused', reason: NOT_IN_P1 };
    }
  }

  private rememberedContentId(session: Session) {
    if (session.audience === 'host-local' && session.hostCeiling === 'content' && session.browserKey) return session.id;
  }

  private rememberedDenialId(row: RememberedHostBinding): string {
    return row.ceiling === 'content' ? row.sessionId : row.keyDigest;
  }

  private denyRememberedHost(target: string, includeAdmin = false) {
    // Refusal before IO can leave the writer usable and the old rows on disk.
    // Use only IDs still in the ledger, with separate formats for both ceilings.
    const denied = new Set<string>();
    for (const row of this.store?.rememberedHost ?? []) {
      const id = this.rememberedDenialId(row);
      const affected = row.ceiling === 'admin' ? includeAdmin : target === 'all' || row.sessionId === target;
      if (affected || this.deniedRememberedHost.has(id)) denied.add(id);
    }
    this.deniedRememberedHost = denied;
  }

  private async recordAfterRevocation(actor: Principal, kind: ActivityKind, target: string, readBack: string, remembered?: string): Promise<Outcome> {
    this.cancelBackupCapture('Identity capture cancelled by revocation.');
    if (remembered !== undefined) this.hostGeneration++;
    try {
      await this.mutate(current => {
        if (remembered !== undefined && current.rememberedHost) {
          const rememberedHost = current.rememberedHost.filter(row=>row.ceiling==='admin' || (remembered!=='all' && row.sessionId!==remembered));
          current = { ...current, rememberedHost };
        }
        return this.withActivity(current, actor, kind, target);
      });
    } catch {
      if (remembered !== undefined) {
        this.denyRememberedHost(remembered);
        const action = kind === 'session-revoked' ? 'the session revocation' : 'sign-out';
        return { status:'unknown', reason:`zeroOS could not save ${action}. Live access ended. Restart zeroOS and follow any recovery instructions in Users & Access on this computer.` };
      }
      return { status:'confirmed', readBack:`${readBack} The activity record could not be saved: recovery is required.` };
    }
    return { status: 'confirmed', readBack };
  }

  /** Strict authority, not the own-ticket response exception. Reused at the writer turn. */
  private authorityRefusal(review: Review, operationId: string, session: Session, operation: Operation): string | null {
    if (this.reviews.get(operationId) !== review) return 'This review is no longer current. Nothing changed.';
    if (!this.live(session)) return 'This identity session ended. Nothing changed.';
    if (review.actorSessionId !== session.id || review.actorContext !== session.context) return 'This review belongs to another session. Nothing changed.';
    if (JSON.stringify(review.operation) !== JSON.stringify(operation)) return 'The operation differs from what was reviewed. Nothing changed.';
    if (this.now() > review.expiresAt) return 'This review expired. Review again.';
    if (review.epoch !== this.store!.epoch || review.accountRevision !== this.reviewedAccount(operation, session).revision) return 'The account changed since review. Nothing changed.';
    const checked = this.check({ session }, operation);
    return 'reason' in checked ? checked.reason : null;
  }

  /** The complete recovery decision linearizes inside build, before durable IO starts. */
  private async releaseHold(review: Review, operationId: string, session: Session, operation: Operation, signal?: AbortSignal): Promise<Outcome> {
    const refused = (): Outcome => ({ status: 'refused', reason: 'Confirmation, account or sign-in is no longer valid. Nothing changed.' });
    let proof: Awaited<ReturnType<NativeConfirmation['confirm']>>;
    try {
      if (signal?.aborted || this.latchReason) return refused();
      proof = await this.options.nativeConfirmation?.confirm(Object.freeze({ operationId, sessionId: session.id,
        operation: Object.freeze({ ...operation }), accountRevision: review.accountRevision, epoch: review.epoch }), signal) ?? null;
      if (signal?.aborted || !proof?.valid()) return refused();
    } catch { return refused(); } // Proven pre-IO: no durable uncertainty or latch.
    try {
      await this.mutate((current) => {
        // These checks run at the serialized decision point, before the writer's IO.
        // A throwing native proof is a refusal, not an attempted durable operation.
        try {
          if (signal?.aborted || !proof?.valid() || this.authorityRefusal(review, operationId, session, operation)) throw new IdentityRefusal('stale');
        } catch { throw new IdentityRefusal('Confirmation or authority ended before the write.'); }
        const accounts = current.accounts.map(account => account.id === operation.targetId ? { ...account, hold: null, revision: account.revision + 1 } : account) as IdentityStore['accounts'];
        const recovery = accounts.some(account => account.hold !== null) ? current.recovery : null;
        return this.withActivity({ ...current, accounts, recovery }, session.principal, 'hold-released', operation.targetId!);
      });
    } catch (error) {
      if (!(error instanceof IdentityWriteUncertainty)) return refused();
      return { status: 'unknown', reason: 'A durable hold-release write was attempted but completion is uncertain. Access remains held in this process; recovery is required.' };
    }
    const owner = this.reviewedAccount(operation, session);
    return { status: 'confirmed', readBack: `Read back: ${owner.displayName} is ${owner.lifecycle}, no hold (revision ${owner.revision}).` };
  }

  /**
   * R3 restore semantics as an Identity function (P2 wires it into Backup restore):
   * fresh epoch, every session and pending review invalidated, every person held,
   * lifecycle and reasons preserved exactly.
   */
  async applyRestoreHold(reason: string): Promise<void> {
    if (this.capture) throw new IdentityRefusal('Identity backup capture is in progress.');
    const ready = this.requireReady();
    if (ready) throw new IdentityRefusal(ready);
    this.cancelBackupCapture('Identity backup cancelled by restore.');
    const since = this.iso();
    this.restorePending++;
    for (const session of this.byId.values()) this.endBundle(session, 'revoked');
    this.reviews.clear();
    try {
      await this.mutate((current) => {
        const accounts = current.accounts.map(account => account.hold || isRemovedAccount(account) ? account : ({ ...account, hold: { kind: 'restore' as const, reason, since }, revision: account.revision + 1 })) as IdentityStore['accounts'];
        return this.withActivity({ ...current, epoch: current.epoch + 1, accounts, ...(current.rememberedHost?{rememberedHost:[]}:{}) }, 'system', 'restore-hold-applied', 'all-content');
      });
    } finally { this.restorePending--; }
  }

  /**
   * Close freezes admission before a bounded drain. The clean build is the commit
   * point: after it, IO may finish late, so unconfirmed completion is unknown.
   * left-open guarantees that this close never passed that point; it does not cancel IO.
   */
  close(options: { timeoutMs: number }): Promise<'disabled' | 'clean' | 'left-open' | 'unknown'> {
    return this.closing ??= this.closeOnce(options);
  }

  private async closeOnce({ timeoutMs }: { timeoutMs: number }): Promise<'disabled' | 'clean' | 'left-open' | 'unknown'> {
    this.cancelBackupCapture();
    if (this.stateValue !== 'ready') { if (this.stateValue !== 'disabled') this.stateValue = 'closed'; return this.stateValue === 'disabled' ? 'disabled' : 'left-open'; }
    this.stateValue = 'closed';
    for (const session of this.byId.values()) this.endBundle(session, 'revoked');
    this.reviews.clear();
    const deadline = Date.now() + timeoutMs;
    const close = { phase: 'draining' as 'draining' | 'finalizing' | 'abandoned' };
    const finish = async (): Promise<'clean' | 'left-open' | 'unknown'> => {
      while (this.inflight.size > 0) {
        if (close.phase === 'abandoned' || Date.now() > deadline) { close.phase = 'abandoned'; return 'left-open'; }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      try {
        await this.mutate((current) => {
          if (close.phase === 'abandoned' || this.stateValue !== 'closed' || this.inflight.size !== 0 || [...this.byId.values()].some(s => s.state === 'active' || s.admin?.state === 'active') || this.openedGeneration === null || current.authRun.state !== 'open' || current.authRun.generation !== this.openedGeneration) throw new IdentityRefusal('left-open');
          // All facts certified by clean are true and frozen before uninterruptible IO.
          close.phase = 'finalizing';
          return { ...current, revision: current.revision + 1, authRun: { ...current.authRun, state: 'clean', closedAt: this.iso() } };
        });
      } catch { return close.phase === 'finalizing' ? 'unknown' : 'left-open'; }
      return 'clean';
    };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'left-open' | 'unknown'>((resolve) => {
      timer = setTimeout(() => {
        if (close.phase === 'finalizing') resolve('unknown');
        else { close.phase = 'abandoned'; resolve('left-open'); }
      }, timeoutMs);
    });
    try { return await Promise.race([finish(), timeout]); }
    finally { clearTimeout(timer); }
  }
}

export function createIdentityRuntime(options: IdentityRuntimeOptions) {
  return new IdentityRuntime(options);
}
