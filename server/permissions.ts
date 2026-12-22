import {identityManagementProof,type IdentityTicket} from './identity.js';
import {MANAGEMENT_ACTIONS,type ManagementAction} from '../shared/contracts/personalManagement.js';
import {parseScopedSaveConsent,type ScopedSaveConsent,type ScopedSaveIntent} from '../shared/contracts/scopedSave.js';
import {lstatSync,realpathSync,readFileSync} from 'node:fs';
import {SCOPED_LIMITS,parseScopedLocation,parseScopedBinding,locationCovers,withinScope,scopedCheck,scopedObject,type ScopedLocation,type ScopedBinding,type RepositoryIdentity} from '../shared/contracts/scopedAccess.js';
import os from 'node:os';
import {qualificationWorkspaceParent} from './qualification.js';
import {createHash} from 'node:crypto';
import {canonicalDirectory} from './codingBuildProject.js';
import {parseAutoSaveConsent,AUTO_SAVE_LIMITS,type AutoSaveConsent} from '../shared/contracts/managedAutoSave.js';
import {randomUUID} from 'node:crypto';
import {MANAGED_AREA_COLLISION,closed,defaultManagedLimits,parseManagedArea,parseManagedLimits,validateManagedLimits,type ManagedArea} from '../shared/contracts/managedCoding.js';
import {productMust as check} from './codingProductForms.js';
import { callerObject, callerInteger } from './callerContracts.js';
import { callerHash, callerId, callerRequire as must } from './callerContracts.js';
import { parseCallerAuthority, parseCallerDecision, type CallerGrant, type CallerDecision } from './callerAuthorityForms.js';
import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from 'node:util';
import { workspaceScopeIsolated, workspaceHash, parseWorkspaceGrant, parseWorkspaceRoot, parseWorkspaceMaximum, scopeContains, workspaceRelative, type WorkspaceGrant, type WorkspaceMaximum, type WorkspaceOperation } from './codingWorkspaceForms.js';

import { readConfig } from "./config.js";
import { ordinaryOperations } from './ordinaryOperations.js';
import { read as readCanonical, durableWrite as writeCanonical, rootIdentity } from './lifecycleStoreIO.js';
import { sameDirectory, sameRecorded, sameRepository, sameRoot, stableIdentity, stableRepository } from './fsIdentity.js';

export type PermissionAction =
  | "coding.project.approve"
  | "coding.project.revoke"
  | "coding.project.read"
  | "coding.task.create"
  | "coding.task.manage"
  | "coding.candidate.inspect"
  | "coding.candidate.review"
  | "coding.candidate.merge"
  | "deployment.prepare"
  | "deployment.approve"
  | "deployment.release"
  | "coding.deploy";

export type ProjectGrant = {
  projectId: string;
  path: string;
  allowedRoots: string[];
  grantedAt: number;
  revokedAt?: number;
  scopedBinding?: ScopedBinding;
};

export type PermissionStore = {
  schemaVersion: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  scopedSave?:{version:1;consents:ScopedSaveConsent[]};
  scopedLocations?:ScopedLocation[];
  scopedBindings?:ScopedBinding[];
  variant?:1|2|3;
  managedAreas?:ManagedArea[];
  /** Present only in explicit multi-area PE6; null means no chosen default. */
  defaultAreaId?:string|null;
  autoSaveConsents?:AutoSaveConsent[];
  callerGrants?: CallerGrant[];
  callerDecisions?: CallerDecision[];
  revision?: number;
  workspaceGrants?: WorkspaceGrant[];
  principal: "local-owner";
  grants: ProjectGrant[];
  savedAt: number;
};

const SCHEMA_VERSION = 1 as const;
const PRINCIPAL = "local-owner" as const;
/** Display label for the single local principal (the Mac admin). The raw PRINCIPAL id is internal only. */
export const PRINCIPAL_LABEL = "Mac admin" as const;
/** Display label only (Design Reviewer, 217 copy sweep): the stored PRINCIPAL_LABEL stays "Mac admin". */
export const PRINCIPAL_DISPLAY_LABEL: Readonly<Record<string, string>> = Object.freeze({ "Mac admin": "Admin" });
const ACTIONS: PermissionAction[] = [
  "coding.project.approve",
  "coding.project.revoke",
  "coding.project.read",
  "coding.task.create",
  "coding.task.manage",
  "coding.candidate.inspect",
  "coding.candidate.review",
  "coding.candidate.merge",
  "deployment.prepare",
  "deployment.approve",
  "deployment.release",
  "coding.deploy",
];

let writeChain: Promise<void> = Promise.resolve();

async function permissionDir() {
  const config = await readConfig();
  return path.join(config.dataRoot, "permissions");
}

async function storePath() {
  return path.join(await permissionDir(), "store.json");
}

function emptyStore(): PermissionStore {
  return { schemaVersion: SCHEMA_VERSION, principal: PRINCIPAL, grants: [], savedAt: 0 };
}

/** PE7 = PE6 plus restart-stable (v2) identities (2026-10-16 gate). Older schemas never carry
 * them, so every older reader refuses a PE7 store before effects. */
function hasStableIdentity(s:PermissionStore){return !!(s.managedAreas?.some(a=>a.volume||a.dataRoot.volume)||s.autoSaveConsents?.some(c=>c.area.volume||c.dataRoot.volume)||s.scopedLocations?.some(l=>l.directory.volume||l.dataRoot.volume)||s.scopedBindings?.some(b=>b.repository.volume)||s.scopedSave?.consents.some(c=>c.dataRoot.volume));}
/** In-memory writer form: a store that now holds a new v2 identity is PE7. */
function cleanStore(value: unknown, multiAreaLegacyAdapter=false): PermissionStore {
  const v=value as PermissionStore|null;
  if(v&&typeof v==='object'&&v.schemaVersion!==7&&hasStableIdentity(v))return parseStoredPermissions({...asScoped(v),schemaVersion:7},multiAreaLegacyAdapter);
  return parseStoredPermissions(value,multiAreaLegacyAdapter);
}
/** Stored bytes: a schema older than 7 carrying a v2 identity is refused. */
function parseStoredPermissions(value: unknown, multiAreaLegacyAdapter=false): PermissionStore {
  if(value&&typeof value==='object'&&(value as Record<string,unknown>).schemaVersion===7)return {...cleanStoreCore({...value as Record<string,unknown>,schemaVersion:6},multiAreaLegacyAdapter),schemaVersion:7};
  const parsed=cleanStoreCore(value,multiAreaLegacyAdapter);scopedCheck(!hasStableIdentity(parsed),'restart-stable identity requires PE7');return parsed;
}
function cleanStoreCore(value: unknown, multiAreaLegacyAdapter=false): PermissionStore {
  if (!value || typeof value !== "object") throw new Error("Permission store is invalid.");
  const item = value as Record<string, unknown>;
  if(item.schemaVersion===6){
    const rest:Record<string,unknown>={...item,schemaVersion:5};delete rest.scopedLocations;delete rest.scopedBindings;delete rest.scopedSave;delete rest.defaultAreaId;
    const multi=Object.hasOwn(item,'defaultAreaId'),legacy=cleanStoreCore(rest,multi);
    if(multi){
      const areas=legacy.managedAreas!;
      scopedCheck(areas.length<=SCOPED_LIMITS.locations&& (item.defaultAreaId===null||typeof item.defaultAreaId==='string'&&areas.some(a=>a.id===item.defaultAreaId)),'managed default/capacity');
      const active=areas.filter(a=>a.revokedAt===null);for(let i=0;i<active.length;i++)for(let j=i+1;j<active.length;j++)scopedCheck(!withinScope(active[i].path,active[j].path)&&!withinScope(active[j].path,active[i].path),'overlapping managed areas');
    }
    scopedCheck(Array.isArray(item.scopedLocations)&&Array.isArray(item.scopedBindings),'missing slots');
    const locations=item.scopedLocations.map(parseScopedLocation),bindings=item.scopedBindings.map(parseScopedBinding);
    scopedCheck(locations.length<=SCOPED_LIMITS.locations&&bindings.length<=SCOPED_LIMITS.bindings,'capacity');
    scopedCheck(new Set(locations.map(l=>l.id)).size===locations.length&&new Set(bindings.map(b=>b.projectId)).size===bindings.length&&new Set(bindings.map(b=>b.id)).size===bindings.length,'duplicate slots');
    for(const l of locations)scopedCheck(l.revision<=legacy.revision!,'future revision');
    for(const b of bindings){const l=locations.find(l=>l.id===b.locationId);scopedCheck(l&&b.revision<=legacy.revision!&&locationCovers(l,b.repository),'binding outside location');if(b.revokedAt===null)scopedCheck(l.revokedAt===null&&l.tenure===b.tenure,'stale active binding');}
    let scopedSave:PermissionStore['scopedSave'];
    if(item.scopedSave!==undefined){const v=scopedObject(item.scopedSave,['version','consents']);scopedCheck(v.version===1&&Array.isArray(v.consents)&&v.consents.length<=SCOPED_LIMITS.bindings,'save slots');const consents=(v.consents as unknown[]).map(parseScopedSaveConsent);scopedCheck(new Set(consents.map(c=>c.locationId)).size===consents.length&&new Set(consents.map(c=>c.id)).size===consents.length,'duplicate save slots');for(const c of consents){const l=locations.find(l=>l.id===c.locationId);scopedCheck(l&&c.issuedAtRevision<=legacy.revision!&&(c.revokedAt!==null||l.revokedAt===null&&l.tenure===c.tenure&&sameRecorded(l.dataRoot,c.dataRoot)),'save location changed');}scopedSave={version:1,consents};}
    const active=locations.filter(l=>l.revokedAt===null);for(let i=0;i<active.length;i++)for(let j=i+1;j<active.length;j++)scopedCheck(!withinScope(active[i].directory.path,active[j].directory.path)&&!withinScope(active[j].directory.path,active[i].directory.path),'overlapping locations');
    // Reserve longest timestamp for every tombstone, so revocation always fits.
    scopedCheck(Buffer.byteLength(JSON.stringify({...item,...(multi?{revision:Number.MAX_SAFE_INTEGER,savedAt:Number.MAX_SAFE_INTEGER,managedAreas:legacy.managedAreas!.map(a=>({...a,revision:Number.MAX_SAFE_INTEGER,revokedAt:Number.MAX_SAFE_INTEGER})),grants:legacy.grants.map(g=>({...g,revokedAt:Number.MAX_SAFE_INTEGER})),autoSaveConsents:legacy.autoSaveConsents!.map(c=>({...c,revokedAt:Number.MAX_SAFE_INTEGER,revocationReason:'owner-disabled'}))}:{}),...(scopedSave?{scopedSave:{...scopedSave,consents:scopedSave.consents.map(c=>({...c,revokedAt:Number.MAX_SAFE_INTEGER}))}}:{}),scopedLocations:locations.map(l=>({...l,revokedAt:Number.MAX_SAFE_INTEGER})),scopedBindings:bindings.map(b=>({...b,revokedAt:Number.MAX_SAFE_INTEGER}))},null,2))<=SCOPED_LIMITS.bytes,'payload capacity');
    return {...legacy,schemaVersion:6,...(multi?{defaultAreaId:item.defaultAreaId as string|null}:{}),scopedLocations:locations,scopedBindings:bindings,...(scopedSave?{scopedSave}:{})};
  }
  if(item.schemaVersion===5){
    // PE5 = PE4 plus required standing automatic-save consent slots. Sticky once written.
    if(!Array.isArray(item.autoSaveConsents))throw new Error('Invalid PE5 automatic-save consents.');
    const rest:Record<string,unknown>={...item,schemaVersion:4};delete rest.autoSaveConsents;
    const parsed=cleanStoreCore(rest,multiAreaLegacyAdapter),consents=item.autoSaveConsents.map(parseAutoSaveConsent);
    if(consents.length>AUTO_SAVE_LIMITS.consents||new Set(consents.map(c=>c.id)).size!==consents.length||new Set(consents.map(c=>c.area.id)).size!==consents.length)throw new Error('Invalid automatic-save consent identity.');
    for(const c of consents){
      if(c.issuedAtRevision>parsed.revision!||c.revokedAt===null&&!parsed.managedAreas!.some(a=>a.id===c.area.id&&a.revokedAt===null&&a.revision===c.area.revision&&a.path===c.area.path&&a.dev===c.area.dev&&a.ino===c.area.ino&&isDeepStrictEqual(a.volume,c.area.volume)&&isDeepStrictEqual(a.dataRoot,c.dataRoot)))throw new Error('Automatic-save consent is not bound to its current area.');
    }
    return {...parsed,schemaVersion:5,autoSaveConsents:consents};
  }
  if(item.schemaVersion===4){
    const variant=item.variant;if(variant!==1&&variant!==2&&variant!==3)throw new Error('Invalid PE legacy variant.');
    const keys=['schemaVersion','variant','principal','grants','savedAt','revision','managedAreas',...(variant>=2?['workspaceGrants']:[]),...(variant===3?['callerGrants','callerDecisions']:[])];closed(item,keys);
    if(!Number.isSafeInteger(item.revision)||Number(item.revision)<1||!Array.isArray(item.managedAreas))throw new Error('Invalid managed PE revision.');
    const legacy:Record<string,unknown>={...item,schemaVersion:variant};delete legacy.variant;delete legacy.managedAreas;if(variant===1)delete legacy.revision;
    const parsed=cleanStoreCore(legacy),areas=item.managedAreas.map(parseManagedArea);
    if(new Set(areas.map(a=>a.id)).size!==areas.length||!multiAreaLegacyAdapter&&areas.filter(a=>a.revokedAt===null).length>1||areas.some(a=>a.revision>Number(item.revision)))throw new Error('Invalid managed area identity/revision.');
    return {...parsed,schemaVersion:4,variant,revision:Number(item.revision),managedAreas:areas};
  }
  if(item.schemaVersion===3){callerObject(item,['schemaVersion','principal','revision','grants','workspaceGrants','savedAt','callerGrants','callerDecisions']);callerInteger(item.savedAt);}
  if ((item.schemaVersion !== 1 && item.schemaVersion !== 2 && item.schemaVersion !== 3) || item.principal !== PRINCIPAL) {
    throw new Error("Permission store schema is unsupported.");
  }
  if (!Array.isArray(item.grants)) throw new Error("Permission grants are missing.");
  const grants = item.grants.map((candidate) => {
    if (!candidate || typeof candidate !== "object") throw new Error("Permission grant is invalid.");
    const grant = candidate as Record<string, unknown>;
    if (typeof grant.projectId !== "string" || !grant.projectId.trim()) throw new Error("Permission project ID is invalid.");
    if (typeof grant.path !== "string" || !path.isAbsolute(grant.path)) throw new Error("Permission project path is invalid.");
    if (!Array.isArray(grant.allowedRoots) || grant.allowedRoots.length === 0 || grant.allowedRoots.some((root) => typeof root !== "string" || !root.trim())) {
      throw new Error("Permission allowed roots are invalid.");
    }
    return {
      projectId: grant.projectId,
      path: grant.path,
      allowedRoots: grant.allowedRoots.map(String),
      grantedAt: typeof grant.grantedAt === "number" ? grant.grantedAt : Date.now(),
      ...(typeof grant.revokedAt === "number" ? { revokedAt: grant.revokedAt } : {}),
    } satisfies ProjectGrant;
  });
  if (new Set(grants.map((grant) => grant.projectId)).size !== grants.length) throw new Error("Permission project IDs must be unique.");
  if (item.schemaVersion === 2 || item.schemaVersion === 3) {
    if (Object.keys(item).some(k => !['schemaVersion', 'principal', 'revision', 'grants', 'workspaceGrants', 'savedAt', ...(item.schemaVersion===3?['callerGrants','callerDecisions']:[])].includes(k))) throw new Error('Unknown workspace PE field.');
    if (!Number.isSafeInteger(item.revision) || Number(item.revision) < 0 || !Array.isArray(item.workspaceGrants)) throw new Error('Invalid workspace PE revision/grants.');
    const workspaceGrants = item.workspaceGrants.map(parseWorkspaceGrant);
    if (new Set(workspaceGrants.map(g => g.id)).size !== workspaceGrants.length || workspaceGrants.some(g => g.revision > Number(item.revision))) throw new Error('Invalid workspace grant revisions/identity.');
    return { ...(item.schemaVersion===3?parseCallerAuthority({callerGrants:item.callerGrants,callerDecisions:item.callerDecisions},Number(item.revision)):{}), schemaVersion: item.schemaVersion, principal: PRINCIPAL, grants, workspaceGrants, revision: Number(item.revision), savedAt: typeof item.savedAt === 'number' ? item.savedAt : 0 };
  }
  return { schemaVersion: SCHEMA_VERSION, principal: PRINCIPAL, grants, savedAt: typeof item.savedAt === "number" ? item.savedAt : 0 };
}

async function readStore(root?: string): Promise<PermissionStore> {
  try {
    const bytes = root ? await readCanonical(root, 'permissions/store.json') : await fs.readFile(await storePath(), 'utf8');
    return bytes === null ? emptyStore() : parseStoredPermissions(JSON.parse(bytes) as unknown);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyStore();
    throw error;
  }
}

async function writeStore(store: PermissionStore, root?: string, effectGuard?:()=>void) {
  // A new restart-stable identity is written only as PE7 (sticky; records are never rewritten).
  if(hasStableIdentity(store)&&store.schemaVersion!==7)store={...asScoped(store),schemaVersion:7};
  cleanStore(store);
  const dir = root ? path.join(root, 'permissions') : await permissionDir();
  const file = root ? path.join(dir, 'store.json') : await storePath();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`;
  const payload = `${JSON.stringify({ ...store, savedAt: Date.now() }, null, 2)}\n`;
  if (root) { await writeCanonical(root, 'permissions/store.json', payload); return; }
  const handle = await fs.open(temp, "w", 0o600);
  try {
    await handle.writeFile(payload, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try{
    parseStoredPermissions(JSON.parse(await fs.readFile(temp, "utf8")) as unknown);
    effectGuard?.();
    await fs.rename(temp, file);
  }catch(error){
    if(effectGuard)await fs.unlink(temp).catch(()=>undefined);
    throw error;
  }
}

function queueWrite(mutator: (store: PermissionStore) => PermissionStore, root?: string): Promise<void> {
  const next = writeChain.catch(() => undefined).then(async () => {
    const previous = await readStore(root), next = mutator(previous);
    if (previous.schemaVersion >= 2) next.revision = previous.revision! + 1;
    await writeStore(next, root);
  });
  writeChain = next;
  return next;
}

export async function flushPermissionWrites(): Promise<void> {
  await writeChain.catch(() => undefined);
}

export async function ensurePermissionStore() {
  const store = await readStore();
  if (store.savedAt === 0) await queueWrite((current) => current);
  return { ok: true as const, path: await storePath() };
}

// Observers can only lose authority; signals are not grants. Invalidate in-flight
// read views synchronously when an existing PE approval change is requested.
const authoritySignals = new Map<string, AbortController>();
const pendingAuthorityWrites = new Map<string, number>();
export function projectAuthoritySignal(projectId: string): AbortSignal {
  let controller = authoritySignals.get(projectId);
  if (!controller) { controller = new AbortController(); authoritySignals.set(projectId, controller); }
  return controller.signal;
}
function changingAuthority(projectId: string) {
  authoritySignals.get(projectId)?.abort(); authoritySignals.delete(projectId);
  pendingAuthorityWrites.set(projectId, (pendingAuthorityWrites.get(projectId) ?? 0) + 1);
  return () => {
    const count = pendingAuthorityWrites.get(projectId)! - 1;
    if (count) pendingAuthorityWrites.set(projectId, count); else pendingAuthorityWrites.delete(projectId);
  };
}

export async function grantProject(input: { projectId: string; path: string; allowedRoots: string[] }, managedArea?:ManagedArea,effectGuard?:()=>void,expectedPeRevision?:number,neverGranted=false) {
  if (!input.projectId.trim() || !path.isAbsolute(input.path) || input.allowedRoots.length === 0) {
    throw new Error("A project ID, absolute path and allowed roots are required for approval.");
  }
  const grant: ProjectGrant = { projectId: input.projectId, path: input.path, allowedRoots: [...input.allowedRoots], grantedAt: Date.now() };
  const settled = changingAuthority(input.projectId);
  try { await queueWrite((store) => {effectGuard?.();if(store.scopedBindings?.some(b=>b.projectId===input.projectId))throw new Error('Scoped project requires explicit scoped reallow; legacy grant cannot replace it.');if(neverGranted&&store.grants.some(g=>g.projectId===input.projectId))throw new Error('Folder grant already exists; explicit approval is required.');if(expectedPeRevision!==undefined&&store.revision!==expectedPeRevision)throw new Error('Folder approval changed. Inspect again; nothing was replayed.');if(managedArea&&(!isDeepStrictEqual(store.managedAreas?.find(a=>a.id===managedArea.id),managedArea)||managedArea.revokedAt!==null||path.dirname(input.path)!==managedArea.path))throw new Error('Managed consent changed before grant.');return { ...store, ...excludeFromAutoSave(store,store.grants.some(item=>item.projectId===grant.projectId)?grant.projectId:null), grants: [...store.grants.filter((item) => item.projectId !== grant.projectId), grant] };}); } finally { settled(); }
  return grant;
}

export async function revokeProject(projectId: string) {
  if (!projectId.trim()) throw new Error("A project ID is required to revoke approval.");
  let revoked: ProjectGrant | undefined;
  const settled = changingAuthority(projectId);
  try {
    // Invalidate existing readers before the asynchronous legacy/scoped lookup.
    if((await readStore()).scopedBindings?.some(b=>b.projectId===projectId))return await revokeScopedProject(projectId);
    await queueWrite((store) => ({
    ...store, ...excludeFromAutoSave(store,store.grants.some(g=>g.projectId===projectId)?projectId:null),
    grants: store.grants.map((grant) => {
      if (grant.projectId !== projectId) return grant;
      revoked = { ...grant, revokedAt: Date.now() };
      return revoked;
    }),
  }));
  } finally { settled(); }
  if (!revoked) throw new Error("Project approval was not found.");
  return revoked;
}

export function authorize(action: PermissionAction, projectId?: string) { return authorizeCore(action, projectId); }
export function authorizeAtRoot(root: string, action: PermissionAction, projectId?: string) { return authorizeCore(action, projectId, root); }
async function authorizeCore(action: PermissionAction, projectId?: string, root?: string) {
  if (!ACTIONS.includes(action)) return { allowed: false, reason: "Unknown permission action." };
  if (action === "deployment.release" || action === "coding.deploy") {
    return { allowed: false, reason: "Deployment release is disabled until the governed release executor is implemented." };
  }
  if (action === "coding.project.approve" || action === "coding.project.revoke") {
    return { allowed: true, principal: PRINCIPAL };
  }
  if (projectId && pendingAuthorityWrites.has(projectId)) return { allowed: false, reason: "Project approval is changing." };
  const store = await readStore(root);
  if (projectId && pendingAuthorityWrites.has(projectId)) return { allowed: false, reason: "Project approval is changing." };
  if(projectId&&store.scopedBindings?.some(b=>b.projectId===projectId)){try{scopedGrant(store,projectId,await rootIdentity(root??(await readConfig()).dataRoot));return {allowed:true,principal:PRINCIPAL,projectId};}catch{return {allowed:false,reason:'Scoped project access is revoked, stale or unavailable.'};}}
  const grant = projectId ? store.grants.find((item) => item.projectId === projectId && !item.revokedAt) : undefined;
  if (!grant) return { allowed: false, reason: "No active project approval exists for this operation." };
  return { allowed: true, principal: PRINCIPAL, projectId };
}

export function status() { return statusCore(); }
export function statusAtRoot(root: string) { return statusCore(root); }
async function statusCore(root?: string) {
  const store = await readStore(root);
  return {
    principal: PRINCIPAL, // internal wire id, compared by code; never display it
    principalLabel: PRINCIPAL_DISPLAY_LABEL[PRINCIPAL_LABEL] ?? PRINCIPAL_LABEL, // RB3 r6 v3 (pre-check N1): the only principal text a screen may show
    roles: ["mac-admin"], // RB3 r5 A7: no Owner/reviewer/operator role model; the legacy status names the Mac admin only
    grants: store.schemaVersion>=6?effectiveProjectGrants(store,await rootIdentity(root??(await readConfig()).dataRoot)):store.grants,
    policy: {
      default: "deny",
      // zer0a-gates: no standing consent replaces Review/Apply any more (old consents are inert).
      merge: store.autoSaveConsents?.some(c=>c.version===2&&c.revokedAt===null) ? "human-approved-or-managed-standing-consent" : "human-approved-only",
      deployment: "denied",
      network: "denied",
      arbitraryShell: "denied",
    },
    storePath: root ? path.join(root, "permissions/store.json") : await storePath(),
  };
}

// Pure parser reused by noninitializing relocation reads.
export function parsePermissionStore(value:unknown){return parseStoredPermissions(value);}

// Internal workspace API. No fixture activation is exported or reachable here.
async function workspaceMutation<T>(root: string, action: () => Promise<T>): Promise<T> {
 const lease = ordinaryOperations.acquire(); if (!lease) throw new Error('Workspace lifecycle admission closed.');
 let release: (() => void) | null = null;
 try { release = (await import('./dataRoot.js')).acquireDataRootMutation(); if (!release) throw new Error('Workspace lifecycle admission closed.');
  await lease.prepare(); const coding = await import('./codingAgent.js'); coding.assertWorkspaceDataRoot(await rootIdentity(root)); return await action(); }
 finally { release?.(); lease.release(); }
}
export async function workspacePermissionVersion(root: string) { return permissionVariant(await readStore(root)); }
export async function grantWorkspaceAtRoot(root: string, input: Omit<WorkspaceGrant, 'revision' | 'grantedAt' | 'revokedAt'>) {
  const key = `workspace:${root}:${input.workspaceId}`, settled = changingAuthority(key);
  let grant!: WorkspaceGrant;
  try { await workspaceMutation(root, async () => { const coding = await (await import('./codingAgent.js')).readCodingWorkspaceStore(root);
   await (await import('./codingWorkspaceAuthority.js')).assertWorkspaceRootAllowed(root, input.root.path);
   if (!coding.workspaces.some(w => w.id === input.workspaceId && isDeepStrictEqual(w.root, input.root))) throw new Error('Workspace approval root does not match registration.');
   await queueWrite(store => {
    if (permissionVariant(store) !== 2 && permissionVariant(store) !== 3) throw new Error('not_activated');
    grant = parseWorkspaceGrant({ ...input, revision: store.revision! + 1, grantedAt: Date.now(), revokedAt: null });
    return { ...store, workspaceGrants: [...store.workspaceGrants!.filter(g => g.id !== grant.id), grant] };
  }, root); }); } finally { settled(); }
  return grant;
}
export async function revokeWorkspaceAtRoot(root: string, workspaceId: string) {
 const key = `workspace:${root}:${workspaceId}`, settled = changingAuthority(key);
 try { await workspaceMutation(root, async () => { await (await import('./codingAgent.js')).readCodingWorkspaceStore(root); await queueWrite(store => {
  if (permissionVariant(store) !== 2 && permissionVariant(store) !== 3) throw new Error('not_activated');
  return { ...store, workspaceGrants: store.workspaceGrants!.map(g => g.workspaceId === workspaceId ? { ...g, revision: store.revision! + 1, revokedAt: Date.now() } : g) };
 }, root); }); } finally { settled(); }
}
export async function freezeWorkspaceGrant(root: string, workspaceId: string, grantId: string): Promise<WorkspaceMaximum> {
 const coding = await (await import('./codingAgent.js')).readCodingWorkspaceStore(root);
 const store = await readStore(root); if (permissionVariant(store) !== 2 && permissionVariant(store) !== 3) throw new Error('not_activated');
 const grant = store.workspaceGrants!.find(g => g.id === grantId && g.workspaceId === workspaceId && g.revokedAt === null);
 if (!grant) throw new Error('No workspace approval.');
 await (await import('./codingWorkspaceAuthority.js')).assertWorkspaceRootAllowed(root, grant.root.path);
 if(workspaceScopeIsolated(coding,grant.root))throw new Error('Workspace remains isolated.');
 if (!coding.workspaces.some(w => w.id === workspaceId && isDeepStrictEqual(w.root, grant.root))) throw new Error('Workspace approval root does not match registration.');
 return parseWorkspaceMaximum({ grantId, grantRevision: grant.revision, root: grant.root, workspaceId, scopes: grant.scopes, operations: grant.operations, budgets: { calls: 24, bytes: 24 * 262144 } });
}
export async function authorizeWorkspaceEffect(root: string, maximum: WorkspaceMaximum, op: WorkspaceOperation, relative: string): Promise<() => void> {
 parseWorkspaceMaximum(maximum); workspaceRelative(relative);
 const key = `workspace:${root}:${maximum.workspaceId}`;
 const signal = projectAuthoritySignal(key);
 const fence = () => { signal.throwIfAborted(); if (pendingAuthorityWrites.has(key)) throw new Error('Workspace approval is changing.'); };
 fence(); const store = await readStore(root); fence();
 if (permissionVariant(store) !== 2 && permissionVariant(store) !== 3) throw new Error('not_activated');
 const grant = store.workspaceGrants!.find(g => g.id === maximum.grantId && g.workspaceId === maximum.workspaceId && g.revokedAt === null);
 if (!grant || grant.revision < maximum.grantRevision || !isDeepStrictEqual(parseWorkspaceRoot(grant.root), maximum.root)
   || !grant.operations.includes(op) || !maximum.operations.includes(op) || !scopeContains(grant.scopes, relative) || !scopeContains(maximum.scopes, relative)) throw new Error('Workspace operation outside current/frozen approval.');
 await (await import('./codingWorkspaceAuthority.js')).assertWorkspaceRootAllowed(root, grant.root.path);
 const coding = await (await import('./codingAgent.js')).readCodingWorkspaceStore(root);
 if(workspaceScopeIsolated(coding,maximum.root))throw new Error('Workspace remains isolated.');
 if (!coding.workspaces.some(w => w.id === maximum.workspaceId && isDeepStrictEqual(w.root, maximum.root))) throw new Error('Workspace registration changed.');
 const st = await fs.lstat(grant.root.path);
 if (!st.isDirectory() || st.isSymbolicLink() || st.dev !== grant.root.dev || st.ino !== grant.root.ino || await fs.realpath(grant.root.path) !== grant.root.path) throw new Error('Workspace root identity changed.');
 fence(); return fence;
}

/** Authenticated local Mac admin's explicit incident-only consent, independent of
 * execution grants. Revocation is preserved and never grants work authority. */
export async function inspectWorkspaceRecoveryConsent(root:string,turnId:string) {
 const store=await readStore(root);if(permissionVariant(store)!==2&&permissionVariant(store)!==3||store.principal!=='local-owner')throw new Error('RECOVERY_AUTHORITY_DENIED');
 const coding=await (await import('./codingAgent.js')).readCodingWorkspaceStore(root);
 if(coding.schemaVersion!==3&&coding.schemaVersion!==4&&coding.schemaVersion!==5||!coding.recoverySlots?.some(s=>s.turnId===turnId))throw new Error('RECOVERY_AUTHORITY_DENIED');
 return {principal:PRINCIPAL,authority:workspaceHash(JSON.stringify(store))};
}

export function assertWorkspacePermissionQuiescent() {if(pendingAuthorityWrites.size)throw new Error('THREAD_EXPIRY_PE_PENDING');}

/** Pure validation of a previously published decision, never a new authority decision. */
export function boundCallerAccessDecision(pe:PermissionStore,a:import('./codingCallerForms.js').CallerAccess,workspaceId:string):CallerDecision|null{
 const handoff=pe.callerDecisions?.find(d=>d.requestId===a.id),ack=a.decisionRef;
 if(handoff&&ack)must(callerHash(handoff)===callerHash(ack),'DECISION_CONFLICT');
 const value=handoff??ack;if(!value)return null;const d=parseCallerDecision(value);
 must(d.requestId===a.id&&d.requestDigest===a.requestDigest&&d.targetDigest===callerHash(a.target)&&d.sourceRevision>=a.sourcePeRevision&&d.resultRevision<=pe.revision!,'DECISION_BINDING');
 must(ack?a.ackDigest===callerHash(d):a.state==='pending'&&a.ackDigest===null,'DECISION_ACK');
 if(d.grantRef){
  const g=pe.callerGrants?.find(g=>g.id===d.grantRef!.id);must(g&&g.workspaceId===workspaceId&&isDeepStrictEqual(g.root,a.target.rootIdentity)&&g.operations.length===1&&g.operations[0]===a.operation&&g.scopes.length===1&&g.scopes[0].path===a.target.relative&&g.scopes[0].kind===a.extent,'DECISION_GRANT');
  // Revocation changes only revision/revokedAt. Verify the original immutable
  // grant payload against the recorded hash without restoring its authority.
  must(g.revokedAt===null?g.revision===d.resultRevision:g.revision>d.resultRevision,'DECISION_GRANT_REVISION');
  must(callerHash({...g,revision:d.resultRevision,revokedAt:null})===d.grantRef.sha256,'DECISION_GRANT_DIGEST');
 }
 return d;
}

/** Internal caller decision handoff. Shares the existing PE serialized owner.
 * A trusted metadata observer is mandatory; there is no public/model route. */
async function decideCallerAccessSerialized(root:string,input:{requestId:string;decision:'accept'|'decline';expectedRevision:number;grant:CallerGrant|null;previewDigest?:string},observeTarget:()=>Promise<import('./callerContracts.js').CallerTarget>,incident?:()=>Promise<void>) {

 const {parseCallerGrant,parseCallerDecision}=await import('./callerAuthorityForms.js');
 const coding=await import('./codingAgent.js');let result!:CallerDecision;
 {
  const action=writeChain.catch(()=>undefined).then(async()=>{
   if(incident)await incident();
   const code=await coding.readCodingWorkspaceStore(root),previous=await readStore(root);must(code.schemaVersion===5&&permissionVariant(previous)===3,'CALLER_VERSION');
   const a=code.caller!.access.find(a=>a.id===input.requestId);must(a,'PENDING');
   const e=code.caller!.executions.find(e=>e.id===a.executionId),thread=code.threads.find(t=>t.id===a.threadId);
   must(e&&thread&&e.threadId===a.threadId&&e.turnId===a.turnId&&e.pendingAccessId===a.id&&(incident||e.outcome==='awaiting_access'&&e.phase==='terminal'&&e.publication.acknowledged),'ACCESS_ACTIVE');
   const prior=boundCallerAccessDecision(previous,a,thread.workspaceId);
   if(prior){must(prior.decision===input.decision,'DECISION_CONFLICT');result=prior;return;}
   // Request revision is immutable provenance; only acceptance consumes current PE concurrency.
   must(a.state==='pending'&&previous.revision!>=a.sourcePeRevision,'PENDING');
   if(input.decision==='accept')must(previous.revision===input.expectedRevision,'STALE_REVISION');
   let grant:CallerGrant|null=null;
   if(input.decision==='accept'){
    must(input.grant!==null,'GRANT');grant=parseCallerGrant({...input.grant,revision:previous.revision!+1,grantedAt:Date.now(),revokedAt:null});
    must(code.workspaces.some(w=>w.id===grant!.workspaceId&&isDeepStrictEqual(w.root,grant!.root)),'REGISTERED_ROOT');
    must(!previous.callerGrants!.some(g=>g.id===grant!.id),'GRANT_ID_REUSE');
    must(grant.workspaceId===thread.workspaceId&&isDeepStrictEqual(grant.root,a.target.rootIdentity)&&grant.operations.length===1&&grant.operations[0]===a.operation&&grant.scopes.length===1&&grant.scopes[0].path===a.target.relative&&grant.scopes[0].kind===a.extent,'ACCESS_GRANT');
    if(a.operation==='check')must(grant.checkProfiles.some(p=>p.id===a.profileId),'PROFILE');
    await (await import('./codingWorkspaceAuthority.js')).assertWorkspaceRootAllowed(root,grant.root.path);
    if(input.previewDigest!==undefined){
     const preview={operations:grant.operations,scopes:grant.scopes,checkProfiles:grant.checkProfiles.map(({id,revision,sha256,inputScopeIds})=>({id,revision,sha256,inputScopeIds}))};
     check(input.previewDigest===callerHash({request:a.requestDigest,workspace:grant.workspaceId,peRevision:previous.revision,...preview}),'STALE_VIEW');
     await(await import('./codingWorkspace.js')).assertProductWorkspaceSetup(root,grant.root,code);
    }
   }else must(input.grant===null,'DECLINE_GRANT');
   if(input.decision==='accept')must(callerHash(await observeTarget())===callerHash(a.target),'STALE_TARGET');
   result=parseCallerDecision({kind:'caller-decision',version:1,id:callerId('pd'),requestId:a.id,requestDigest:a.requestDigest,decision:input.decision,principal:'local-owner',sourceRevision:previous.revision,resultRevision:previous.revision!+1,targetDigest:callerHash(a.target),grantRef:grant?{owner:'pe',id:grant.id,sha256:callerHash(grant)}:null,at:Date.now()});
   const next=cleanStore({...previous,revision:result.resultRevision,callerGrants:grant?[...previous.callerGrants!.filter(g=>g.id!==grant.id),grant]:previous.callerGrants,callerDecisions:[...previous.callerDecisions!,result]});
   // Semantic/capacity refusal precedes mutation. This writer never runs a caller.
   await writeStore(next,root);
  });writeChain=action;await action;
 }return structuredClone(result);
}
async function pruneCallerDecisionSerialized(root:string,requestId:string,ackDigest:string,incident?:()=>Promise<void>){const action=writeChain.catch(()=>undefined).then(async()=>{if(incident)await incident();const code=await (await import('./codingAgent.js')).readCodingWorkspaceStore(root),previous=await readStore(root);must(permissionVariant(previous)===3&&code.schemaVersion===5,'VERSION');const a=code.caller!.access.find(a=>a.id===requestId);must(a&&a.ackDigest===ackDigest&&a.decisionRef!==null&&callerHash(a.decisionRef)===ackDigest,'ACK');const handoff=previous.callerDecisions!.find(d=>d.requestId===requestId);if(!handoff)return;must(callerHash(handoff)===ackDigest,'ACK_CONFLICT');await writeStore(cleanStore({...previous,callerDecisions:previous.callerDecisions!.filter(d=>d.requestId!==requestId),revision:previous.revision!+1}),root);});writeChain=action;await action;}
type CallerAccessInput={requestId:string;decision:'accept'|'decline';expectedRevision:number;grant:CallerGrant|null;previewDigest?:string};
export async function decideCallerAccess(root:string,input:CallerAccessInput,observeTarget:()=>Promise<import('./callerContracts.js').CallerTarget>){return workspaceMutation(root,()=>decideCallerAccessSerialized(root,input,observeTarget));}
export async function pruneCallerDecision(root:string,requestId:string,ackDigest:string){return workspaceMutation(root,()=>pruneCallerDecisionSerialized(root,requestId,ackDigest));}
/** Closed incident lane on the same PE queue. Never accepts a grant or caller-provided eligibility. */
export async function resolveIncidentCallerAccess(root:string,executionId:string,requestId:string,expectedDecision:string|null){
 const inspect=async()=>{
  const {observeRetiredCallerAccess}=await import('./codingCallerDecision.js');
  const state=await observeRetiredCallerAccess(root,executionId);
  must(state.access.id===requestId&&(expectedDecision===null?state.decision===null:state.decision!==null&&callerHash(state.decision)===expectedDecision),'ACCESS_INCIDENT_CHANGED');
  await (await import('./supervisor.js')).prepareWorkspaceRecoveryPublication();
  (await import('./codingAgent.js')).assertWorkspaceDataRoot(state.root);
  return state;
 };
 const state=await inspect();
 return decideCallerAccessSerialized(root,{requestId,decision:state.decision?.decision??'decline',expectedRevision:state.peRevision,grant:null},async()=>{throw new Error('INCIDENT_TARGET_OBSERVATION_FORBIDDEN');},async()=>{await inspect();});
}
export async function pruneIncidentCallerAccess(root:string,executionId:string,requestId:string,ackDigest:string){
 return pruneCallerDecisionSerialized(root,requestId,ackDigest,async()=>{
  const state=await (await import('./codingCallerDecision.js')).observeRetiredCallerAccess(root,executionId);
  must(state.access.id===requestId&&state.decision!==null&&callerHash(state.decision)===ackDigest,'ACCESS_INCIDENT_CHANGED');
  await (await import('./supervisor.js')).prepareWorkspaceRecoveryPublication();
  (await import('./codingAgent.js')).assertWorkspaceDataRoot(state.root);
 });
}
export async function readCallerPermissions(root:string){const store=await readStore(root);return {...store,schemaVersion:permissionVariant(store)};}
export async function revokeCallerGrant(root:string,workspaceId:string,grantId:string){const done=changingAuthority(`workspace:${root}:${workspaceId}`);try{const store=await readStore(root),grant=store.callerGrants?.find(g=>g.id===grantId&&g.workspaceId===workspaceId);if(!grant)throw new Error('CALLER_GRANT_MISSING');await workspaceMutation(root,()=>queueWrite(current=>{if(permissionVariant(current)!==3)throw new Error('CALLER_VERSION');return {...current,callerGrants:current.callerGrants!.map(g=>g.id===grantId?{...g,revision:current.revision!+1,revokedAt:Date.now()}:g)};},root));}finally{done();}}
/** Read-only frozen maximum and dispatch predicate; no caller is admitted. */
export async function freezeCallerAuthorityAtRoot(root:string,workspaceId:string,grantIds:string[]){const {parseFrozenCallerAuthority}=await import('./callerAuthorityForms.js');const code=await (await import('./codingAgent.js')).readCodingWorkspaceStore(root),pe=await readStore(root);must(code.schemaVersion===5&&permissionVariant(pe)===3,'VERSION');const workspace=code.workspaces.find(w=>w.id===workspaceId);must(workspace,'WORKSPACE');must(grantIds.length>0&&grantIds.length<=8&&new Set(grantIds).size===grantIds.length,'FROZEN_COUNT');const grants=grantIds.map(id=>{const caller=pe.callerGrants!.find(g=>g.id===id);if(caller)return {source:'caller' as const,grant:caller};const old=pe.workspaceGrants!.find(g=>g.id===id);must(old,'GRANT');return {source:'workspace' as const,grant:old};});return parseFrozenCallerAuthority({workspaceId,root:workspace.root,grants});}
export async function callerAuthorityAtRoot(root:string,frozen:import('./callerAuthorityForms.js').FrozenCallerAuthority,request:Parameters<typeof import('./callerAuthorityForms.js').callerAuthorityAllows>[2]){const {callerAuthorityAllows}=await import('./callerAuthorityForms.js');const key=`workspace:${root}:${frozen.workspaceId}`,signal=projectAuthoritySignal(key);signal.throwIfAborted();must(!pendingAuthorityWrites.has(key),'AUTHORITY_CHANGING');const current=await readStore(root);signal.throwIfAborted();must(permissionVariant(current)===3,'VERSION');return callerAuthorityAllows(frozen,current,request);}

/** N-F Owner adapters: only this existing PE writer can publish authority. */
async function productAuthorityMutation<T>(root:string,workspaceId:string,action:(store:PermissionStore)=>Promise<{result:T;next?:PermissionStore}>):Promise<T>{
 const done=changingAuthority(`workspace:${root}:${workspaceId}`);let result!:T;
 try{await workspaceMutation(root,async()=>{check((await import('./supervisor.js')).canAcceptAIRequests(),'LIFECYCLE_UNAVAILABLE');const work=writeChain.catch(()=>undefined).then(async()=>{const current=await readStore(root);const response=await action(current);if(response.next)await writeStore(cleanStore(response.next),root);result=response.result;});writeChain=work;await work;});}finally{done();}return result;
}
function productGrantShape(grant:Pick<CallerGrant,'workspaceId'|'root'|'operations'|'scopes'|'checkProfiles'>){return{workspaceId:grant.workspaceId,root:grant.root,operations:[...grant.operations].sort(),scopes:[...grant.scopes].sort((a,b)=>a.id.localeCompare(b.id)),checkProfiles:grant.checkProfiles.map(p=>({...p,inputScopeIds:[...p.inputScopeIds].sort()})).sort((a,b)=>a.id.localeCompare(b.id))};}
export async function issueProductCallerGrant(root:string,input:import('./codingProductActionForms.js').GrantRequest){
 const {parseProductAction}=await import('./codingProductActionForms.js');parseProductAction('grants',input);const {parseCallerGrant}=await import('./callerAuthorityForms.js');
 return productAuthorityMutation(root,input.workspaceId,async pe=>{
  const code=await(await import('./codingAgent.js')).readCodingWorkspaceStore(root);check(code.schemaVersion===5&&permissionVariant(pe)===3,'NOT_ACTIVATED');const workspace=code.workspaces.find(w=>w.id===input.workspaceId);check(workspace,'NOT_FOUND');check(callerHash(workspace.root)===input.rootBinding,'STALE_VIEW');await(await import('./codingWorkspace.js')).assertProductWorkspaceSetup(root,workspace.root,code);
  const binding=input.checkProfiles.length?await(await import('./codingCallerProfileRead.js')).readCallerProfileBinding():null;
  const profiles=input.checkProfiles.map(p=>{check(binding&&binding.dependencyApprovalRefs.length>0&&binding.profiles.some(d=>d.available&&d.id===p.id&&d.revision===p.revision&&d.sha256===p.sha256),'PROFILE_UNAVAILABLE');return{...p,dependencyApprovalRefs:binding!.dependencyApprovalRefs};});
  const grant=parseCallerGrant({kind:'caller-grant',version:1,id:input.grantId,workspaceId:workspace.id,root:workspace.root,operations:input.operations,scopes:input.scopes,checkProfiles:profiles,revision:pe.revision!+1,grantedAt:Date.now(),revokedAt:null});
  const prior=pe.callerGrants!.find(g=>g.id===input.grantId);if(prior){check(prior.revokedAt===null&&isDeepStrictEqual(productGrantShape(prior),productGrantShape(grant)),'STALE_VIEW');return{result:{workspaceId:workspace.id,grantId:prior.id,revision:prior.revision,peRevision:pe.revision!,created:false}};}
  check(pe.revision===input.expectedRevision,'STALE_VIEW');const fresh=await(await import('./codingAgent.js')).readCodingWorkspaceStore(root);check(isDeepStrictEqual(fresh.workspaces.find(w=>w.id===workspace.id),workspace),'STALE_VIEW');await(await import('./codingWorkspace.js')).assertProductWorkspaceSetup(root,workspace.root,fresh);
  return{result:{workspaceId:workspace.id,grantId:grant.id,revision:grant.revision,peRevision:grant.revision,created:true},next:{...pe,revision:grant.revision,callerGrants:[...pe.callerGrants!,grant]}};
 });
}
export async function revokeProductCallerGrant(root:string,input:import('./codingProductActionForms.js').RevokeRequest){
 const {parseProductAction}=await import('./codingProductActionForms.js');parseProductAction('revoke-grant',input);
 return productAuthorityMutation(root,input.workspaceId,async pe=>{const code=await(await import('./codingAgent.js')).readCodingWorkspaceStore(root);check(code.schemaVersion===5&&permissionVariant(pe)===3,'NOT_ACTIVATED');const grant=pe.callerGrants!.find(g=>g.id===input.grantId&&g.workspaceId===input.workspaceId);check(grant,'NOT_FOUND');
  if(grant.revokedAt!==null){check(input.expectedRevision===grant.revision-1||input.expectedRevision===pe.revision,'STALE_VIEW');return{result:{workspaceId:grant.workspaceId,grantId:grant.id,revision:grant.revision,peRevision:pe.revision!,revokedAt:grant.revokedAt}};}
  check(pe.revision===input.expectedRevision,'STALE_VIEW');const revoked={...grant,revision:pe.revision!+1,revokedAt:Date.now()};return{result:{workspaceId:grant.workspaceId,grantId:grant.id,revision:revoked.revision,peRevision:revoked.revision,revokedAt:revoked.revokedAt},next:{...pe,revision:revoked.revision,callerGrants:pe.callerGrants!.map(g=>g.id===grant.id?revoked:g)}};
 });
}

/** Client consent/preview only. PE derives the precise requested authority. */
export async function decideProductCallerAccess(root:string,input:import('./codingProductActionForms.js').AccessRequest){
 const {parseProductAction}=await import('./codingProductActionForms.js');parseProductAction('access-decision',input);return workspaceMutation(root,async()=>{check((await import('./supervisor.js')).canAcceptAIRequests(),'LIFECYCLE_UNAVAILABLE');const coding=await import('./codingAgent.js');const code=await coding.readCodingWorkspaceStore(root),pe=await readStore(root);check(code.schemaVersion===5&&permissionVariant(pe)===3,'NOT_ACTIVATED');const a=code.caller!.access.find(a=>a.id===input.requestId);check(a,'NOT_FOUND');
 const thread=code.threads.find(t=>t.id===a.threadId),ws=code.workspaces.find(w=>w.id===thread?.workspaceId);check(ws&&isDeepStrictEqual(ws.root,a.target.rootIdentity));const prior=boundCallerAccessDecision(pe,a,ws.id);check(!prior||prior.decision===input.decision,'STALE_VIEW');let grant:CallerGrant|null=null;
 if(input.decision==='accept'&&!prior){
  check(input.expectedRevision===pe.revision,'STALE_VIEW');await(await import('./codingWorkspace.js')).assertProductWorkspaceSetup(root,ws.root,code);
  // A single requested CHECK extent cannot cover the fixed profile's root inputs.
  check(a.operation!=='check','PROFILE_UNAVAILABLE');
  const profiles:CallerGrant['checkProfiles']=[];
  const {parseCallerGrant}=await import('./callerAuthorityForms.js');grant=parseCallerGrant({kind:'caller-grant',version:1,id:callerId('cg'),workspaceId:ws.id,root:ws.root,operations:[a.operation],scopes:[{id:a.id,kind:a.extent,path:a.target.relative}],checkProfiles:profiles,revision:pe.revision!+1,grantedAt:Date.now(),revokedAt:null});
  const preview={operations:[a.operation],scopes:[{id:a.id,kind:a.extent,path:a.target.relative}],checkProfiles:profiles.map(({id,revision,sha256,inputScopeIds})=>({id,revision,sha256,inputScopeIds}))};check(input.previewDigest===callerHash({request:a.requestDigest,workspace:ws.id,peRevision:pe.revision,...preview}),'STALE_VIEW');
 }
 const receipt=await(await import('./codingCallerDecision.js')).decideAndAcknowledgeCallerAccess(root,{requestId:input.requestId,decision:input.decision,expectedRevision:input.expectedRevision,grant,...(input.decision==='accept'&&!prior?{previewDigest:input.previewDigest!}:{})});
 return{requestId:a.id,decision:receipt.decision,state:receipt.decision==='accept'?'accepted' as const:'declined' as const,grantId:receipt.grantRef?.id??null,peRevision:(await readStore(root)).revision!,acknowledged:true as const};
});
}

export function permissionVariant(store:PermissionStore){return store.schemaVersion>=4?store.variant!:store.schemaVersion;}
const contains=(root:string,child:string)=>{const rel=path.relative(root,child);return rel!==''&&!rel.startsWith('..')&&!path.isAbsolute(rel);};
export async function verifyManagedArea(area:ManagedArea){
 const store=await readStore(),current=store.managedAreas?.find(a=>a.id===area.id);
 if(!isDeepStrictEqual(current,area)||area.revokedAt!==null)throw new Error('Managed area consent changed or was revoked.');
 const identity=await canonicalDirectory(area.path),root=await rootIdentity((await readConfig()).dataRoot);
 if(!sameDirectory(area,identity)||!sameRoot(area.dataRoot,root))throw new Error('Managed area or data-root identity changed.');
 return area;
}
/** Undefined selects the explicit default (legacy singleton when absent); an ID never falls back. */
export function resolveManagedArea(store:PermissionStore,areaId?:string){
 const selected=areaId===undefined?store.defaultAreaId:areaId;
 return store.managedAreas?.find(a=>a.revokedAt===null&&(selected===undefined||a.id===selected))??null;
}
/** Read-only: active approvals whose recorded folder identity no longer verifies (moved,
 * replaced, restored, another disk, or a boot-scoped approval after a restart). Never grants. */
async function managedNeedsReapproval(store:PermissionStore){
 const root=await rootIdentity((await readConfig()).dataRoot).catch(()=>null),stale:string[]=[];
 for(const a of store.managedAreas??[])if(a.revokedAt===null){const ok=root!==null&&sameRoot(a.dataRoot,root)&&await canonicalDirectory(a.path).then(id=>sameDirectory(a,id),()=>false);if(!ok)stale.push(a.id);}
 return stale;
}
function scopedNeedsReapproval(locations:ScopedLocation[],root:{path:string;dev:number;ino:number}|null){
 return locations.filter(l=>{if(l.revokedAt!==null)return false;try{const st=lstatSync(l.directory.path);return !(root&&sameRoot(l.dataRoot,root)&&st.isDirectory()&&!st.isSymbolicLink()&&realpathSync(l.directory.path)===l.directory.path&&sameRoot(l.directory,{path:l.directory.path,dev:st.dev,ino:st.ino}));}catch{return true;}}).map(l=>l.id);
}
export async function readManagedArea(parent?:string,areaId?:string){
 const store=await readStore(),area=resolveManagedArea(store,areaId);
 const parentPath=parent??qualificationWorkspaceParent();await canonicalDirectory(parentPath);
 const volume=await (await import('./dataRoot.js')).readUsage(parent?parentPath:area?.path??parentPath);
 if(!volume)throw new Error('Managed area volume unavailable.');
 return {area,areas:store.managedAreas??[],needsReapproval:await managedNeedsReapproval(store),defaultAreaId:store.defaultAreaId===undefined?resolveManagedArea(store)?.id??null:store.defaultAreaId,peRevision:store.revision??0,volume,defaults:{parentPath:path.join(parentPath,'zeroOS Workspaces'),limits:defaultManagedLimits(volume)}};
}
/** Called under Coding control/data-root lease. PE retains the one serialized writer. */
export class ManagedAreaCollision extends Error {
 readonly code=MANAGED_AREA_COLLISION;
 constructor(directory:string){super(`Existing unregistered managed area was kept: ${directory}. This populated folder is not approved in the current profile. Choose another existing parent under Location and limits, or use a new project folder for this chat. No folder or permission was changed.`);}
}
export async function mutateManagedArea(raw:Record<string,unknown>,effectGuard?:()=>void){
 const common=['version','operationId','expectedPeRevision','op'];
 const keys=raw.op==='allow'?[...common,'parent',...(raw.version===2?['makeDefault']:[]),...(Object.hasOwn(raw,'limits')?['limits']:[]),...(Object.hasOwn(raw,'adoptExistingContents')?['adoptExistingContents']:[])]:raw.op==='set-limits'?[...common,'areaId','expectedRevision','limits']:raw.op==='revoke'||raw.version===2&&raw.op==='set-default'?[...common,'areaId','expectedRevision']:[];
 closed(raw,keys);if(raw.version!==1&&raw.version!==2||raw.version===2&&raw.op==='allow'&&typeof raw.makeDefault!=='boolean'||typeof raw.operationId!=='string'||!/^[a-zA-Z0-9_-]{1,200}$/.test(raw.operationId)||!Number.isSafeInteger(raw.expectedPeRevision)||Object.hasOwn(raw,'adoptExistingContents')&&raw.adoptExistingContents!==true)throw new Error('Invalid managed-area operation.');
 let result!:ManagedArea,peRevision=0;
 const action=writeChain.catch(()=>undefined).then(async()=>{
  const root=await rootIdentity((await readConfig()).dataRoot),prior=await readStore(),store=raw.version===2?{...asScoped(prior),defaultAreaId:prior.defaultAreaId===undefined?resolveManagedArea(prior)?.id??null:prior.defaultAreaId}:prior;
  if((store.revision??0)!==raw.expectedPeRevision)throw new Error('Managed permission revision changed. Refresh; nothing was replayed.');
  const revision=(store.revision??0)+1,areas=store.managedAreas??[];peRevision=revision;
  if(raw.op==='allow'){
   if(raw.version===1&&areas.some(a=>a.revokedAt===null))throw new Error('An area is already allowed.');
   const parent=raw.parent==='home'?qualificationWorkspaceParent():String(closed(raw.parent,['path']).path),identity=await canonicalDirectory(parent),directory=path.join(parent,'zeroOS Workspaces');
   if(directory==='/'||directory===os.homedir()||directory===root.path||contains(directory,root.path)||contains(root.path,directory))throw new Error('Managed area overlaps data root.');
   const issuedId='area_'+createHash('sha256').update(root.path+'\0'+raw.operationId).digest('hex');
   if(areas.some(a=>a.id===issuedId&&a.path!==directory))throw new Error('Managed approval operation identity already belongs to another area.');
   if(areas.some(a=>a.revokedAt===null&&(withinScope(a.path,directory)||withinScope(directory,a.path))))throw new Error('Managed areas overlap.');
   if(store.defaultAreaId!==undefined&&areas.length>=SCOPED_LIMITS.locations&&!areas.some(a=>a.path===directory))throw new Error('Managed area capacity reached.');
   const volume=await (await import('./dataRoot.js')).readUsage(parent);if(!volume)throw new Error('Managed volume unavailable.');
   const limits=validateManagedLimits(raw.limits===undefined?defaultManagedLimits(volume):parseManagedLimits(raw.limits),volume);
   if(!isDeepStrictEqual(await canonicalDirectory(parent),identity))throw new Error('Managed parent changed.');
   effectGuard?.();
   try{await fs.mkdir(directory,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
    const existing=await canonicalDirectory(directory);if((await fs.readdir(directory)).length&&!areas.some(a=>a.path===directory&&a.revokedAt!==null&&a.dev===existing.dev&&a.ino===existing.ino)){
     // Explicit re-adoption of a populated folder whose earlier area was revoked: same path and
     // inode, and the folder is now on the verified system Data volume (v2). Fresh area only.
     const captured=stableIdentity({path:directory,...existing});
     if(raw.adoptExistingContents!==true||!captured.volume||!areas.some(a=>a.path===directory&&a.revokedAt!==null&&a.ino===existing.ino&&(a.volume===undefined||a.volume.uuid===captured.volume!.uuid)))throw new ManagedAreaCollision(directory);
    }
   }
   const own=await canonicalDirectory(directory);
   if(!isDeepStrictEqual(await canonicalDirectory(parent),identity)||!isDeepStrictEqual(await rootIdentity((await readConfig()).dataRoot),root))throw new Error(`Managed area retained after identity change: ${directory}`);
   result=parseManagedArea({id:areas.find(a=>a.path===directory&&a.dev===own.dev&&a.ino===own.ino)?.id??issuedId,...stableIdentity({path:directory,...own}),dataRoot:stableIdentity(root),limits,revision,grantedAt:Date.now(),revokedAt:null});

  }else{
   const area=areas.find(a=>a.id===raw.areaId);if(!area||area.revokedAt!==null||area.revision!==raw.expectedRevision)throw new Error('Managed area changed or is unavailable.');
   if(raw.op==='set-default'){
    await verifyManagedArea(area);result=area;await writeStore(cleanStore({...store,revision,defaultAreaId:area.id}),undefined,effectGuard);return;
   }
   if(raw.op==='set-limits'){
    const volume=await(await import('./dataRoot.js')).readUsage(area.path);if(!volume)throw new Error('Managed volume unavailable.');
    const limits=validateManagedLimits(parseManagedLimits(raw.limits),volume);if(limits.freeFloorBytes<area.limits.freeFloorBytes)throw new Error('Free-space floor can only be raised.');
    result={...area,limits,revision};
   }else result={...area,revision,revokedAt:Date.now()};
  }
  const changed=raw.op==='revoke'?store.grants.filter(g=>!g.revokedAt&&contains(result.path,g.path)):[],releases=changed.map(g=>changingAuthority(g.projectId));
  // Any area change (limits/revision or revocation) ends standing consent bound to the old area revision.
  const consents=store.autoSaveConsents?.map(c=>c.revokedAt===null&&c.area.id===result.id?{...c,revokedAt:Date.now(),revocationReason:'area-changed' as const}:c);
  if(consents?.some((c,i)=>c!==store.autoSaveConsents![i]))releases.push(changingAuthority(autoSaveKey(result.id)));
  try{await writeStore(cleanStore({...store,schemaVersion:store.schemaVersion>=6?store.schemaVersion:store.schemaVersion===5?5:4,variant:permissionVariant(store),revision,...(raw.version===2&&raw.op==='allow'&&raw.makeDefault?{defaultAreaId:result.id}:{}),managedAreas:[...areas.filter(a=>a.id!==result.id),result],...(consents?{autoSaveConsents:consents}:{}),grants:store.grants.map(g=>changed.includes(g)?{...g,revokedAt:result.revokedAt!}:g)}),undefined,effectGuard);}finally{releases.forEach(release=>release());}
 });writeChain=action;await action;return {area:result,peRevision};
}

/* Run58 managed automatic saving. One standing-consent slot per managed area,
 * written only by this serialized PE writer. Consent never grants folder access;
 * folder grants never imply consent. Missing/invalid consent never means allowed. */
const autoSaveKey=(areaId:string)=>`managed-save:${areaId}`;
/** A replaced or revoked folder grant leaves the consent's first grant tenure. */
function excludeFromAutoSave(store:PermissionStore,projectId:string|null):Partial<PermissionStore>{
 if(!projectId||!store.autoSaveConsents?.some(c=>c.revokedAt===null))return {};
 return {autoSaveConsents:store.autoSaveConsents.map(c=>{
  if(c.revokedAt!==null||c.excludedProjects.includes(projectId)||store.defaultAreaId!==undefined&&!store.grants.some(g=>g.projectId===projectId&&path.dirname(g.path)===c.area.path))return c;
  // Bounded exclusion list (count and encoded bytes); at capacity, fail closed by
  // ending consent so the grant write itself (including a revocation) never fails.
  const next={...c,excludedProjects:[...c.excludedProjects,projectId]};
  return c.excludedProjects.length>=AUTO_SAVE_LIMITS.excludedProjects||!consentFits(next)?{...c,revokedAt:Date.now(),revocationReason:'owner-disabled' as const}:next;
 })};
}
/** Stored consents keep their byte bound when exclusions are added (inert history, see below). */
const consentFits=(consent:AutoSaveConsent)=>new TextEncoder().encode(JSON.stringify({...consent,revokedAt:Number.MAX_SAFE_INTEGER,revocationReason:'owner-disabled'})).length<=AUTO_SAVE_LIMITS.consentBytes;
export function autoSaveGrantDigest(grant:ProjectGrant){return createHash('sha256').update(JSON.stringify(['zeroos-managed-autosave-grant-v1',grant.projectId,grant.path,grant.allowedRoots,grant.grantedAt,grant.revokedAt??null])).digest('hex');}
/** Digest of the immutable issued identity; exclusions/revocation are checked live. */
export function autoSaveConsentDigest(consent:AutoSaveConsent){const c=parseAutoSaveConsent(consent);return createHash('sha256').update(JSON.stringify(['zeroos-managed-autosave-consent-v1',c.version,c.id,c.operationId,c.scope,[c.area.id,c.area.revision,c.area.path,c.area.dev,c.area.ino,...(c.area.volume?[c.area.volume.uuid]:[])],[c.dataRoot.path,c.dataRoot.dev,c.dataRoot.ino,...(c.dataRoot.volume?[c.dataRoot.volume.uuid]:[])],c.issuedAt,c.issuedAtRevision,...(c.version===2?[c.sessionTarget]:[])])).digest('hex');}
type SessionSelection = 'future' | 'disable' | {allocationKey:string};
export type RegisteredSessionFolder = {id:string;path:string;areaId?:string;allocationKey?:string};
function sessionCovers(consent:AutoSaveConsent,key:string){
 return consent.version===2&&consent.revokedAt===null&&(consent.sessionTarget==='future'||consent.sessionTarget.includes(key));
}
/** Every current grant can be turned off from Settings, including a one-time area with no default. */
export async function readSessionSaveCatalog():Promise<import('../shared/contracts/managedAutoSave.js').SessionSaveCatalog>{
 const store=await readStore(),preferred=resolveManagedArea(store),stale=new Set(await managedNeedsReapproval(store));
 const rows=(store.managedAreas??[]).filter(area=>area.revokedAt===null).map(area=>{
  const consent=store.autoSaveConsents?.find(c=>c.area.id===area.id&&c.version===2&&c.revokedAt===null);
  const name=path.basename(area.path)==='zeroOS Workspaces'?path.basename(path.dirname(area.path)):path.basename(area.path);
  return {areaId:area.id,areaRevision:area.revision,peRevision:store.revision??0,name,enabled:consent?.sessionTarget==='future',canDisable:!!consent};
 });
 const selected=preferred&&!stale.has(preferred.id)?rows.find(row=>row.areaId===preferred.id)??null:null;
 return {name:selected?.name??null,defaultSetting:selected,other:rows.filter(row=>row.canDisable&&(row.areaId!==selected?.areaId||!row.enabled))};
}
export async function observedSessionSaveArea(id:unknown){
 const store=await readStore();
 return {area:store.managedAreas?.find(a=>a.id===id&&a.revokedAt===null),peRevision:store.revision,defaultId:resolveManagedArea(store)?.id};
}

/** Only the Coding owner can supply the inventory, while its allocation lock is held. */
export async function setSessionSaveConsent(area:ManagedArea,expectedPeRevision:number,choice:SessionSelection,
 registered:readonly RegisteredSessionFolder[],guard:()=>void,requireDefault=false){
 const release=changingAuthority(autoSaveKey(area.id));
 try{
  const action=writeChain.catch(()=>undefined).then(async()=>{
   guard();
   const store=await readStore(),recorded=store.managedAreas?.find(a=>a.id===area.id);
   if(store.revision!==expectedPeRevision||!isDeepStrictEqual(area,recorded)||area.revokedAt!==null
    ||requireDefault&&resolveManagedArea(store)?.id!==area.id)throw new Error('The working folder setting changed. Read it again.');
   const old=store.autoSaveConsents?.find(c=>c.area.id===area.id);
   const active=old?.version===2&&old.revokedAt===null?old:undefined;
   if(choice==='disable'){
    if(!active)return;
    await writeStore(cleanStore({...store,revision:expectedPeRevision+1,autoSaveConsents:store.autoSaveConsents!.map(c=>c.id===active.id?{...c,revokedAt:Date.now(),revocationReason:'owner-disabled' as const}:c)}),undefined,guard);
    return;
   }
   if(!sameDirectory(area,await canonicalDirectory(area.path))||!sameRoot(area.dataRoot,await rootIdentity((await readConfig()).dataRoot)))
    throw new Error('The working folder or data root changed.');
   if(typeof choice==='object'&&!/^[a-f0-9]{64}$/.test(choice.allocationKey))throw new Error('Invalid managed session identity.');
   if(active&&(active.sessionTarget==='future'||typeof choice==='object'&&sessionCovers(active,choice.allocationKey)))return;
   const excluded=new Set<string>(active?.excludedProjects);
   const previouslyEligible=new Set(registered.filter(p=>active&&p.areaId===area.id&&p.allocationKey&&sessionCovers(active,p.allocationKey)
    &&!excluded.has(p.id)&&store.grants.some(g=>g.projectId===p.id&&g.path===p.path&&g.revokedAt===undefined)).map(p=>p.id));
   const folders=[...registered.map(p=>({id:p.id,path:p.path})),...store.grants.map(g=>({id:g.projectId,path:g.path}))];
   for(const folder of folders)if(path.dirname(folder.path)===area.path&&!previouslyEligible.has(folder.id))excluded.add(folder.id);
   const remaining=(store.autoSaveConsents??[]).filter(c=>c.area.id!==area.id);
   if(remaining.length>=AUTO_SAVE_LIMITS.consents||excluded.size>AUTO_SAVE_LIMITS.excludedProjects)throw new Error('Too many existing folders to enable automatic saving safely.');
   const target=choice==='future'?'future':[...(active&&active.sessionTarget!=='future'?active.sessionTarget:[]),choice.allocationKey];
   const issued=parseAutoSaveConsent({version:2,id:'asc_'+randomUUID(),operationId:randomUUID(),scope:'managed-area-folders',sessionTarget:target,
    area:{id:area.id,revision:area.revision,path:area.path,dev:area.dev,ino:area.ino,...(area.volume?{volume:area.volume}:{})},
    dataRoot:area.dataRoot,issuedAt:Date.now(),issuedAtRevision:expectedPeRevision+1,excludedProjects:[...excluded].sort(),revokedAt:null,revocationReason:null});
   if(!consentFits(issued))throw new Error('Too many existing folders to enable automatic saving safely.');
   await writeStore(cleanStore({...store,schemaVersion:store.schemaVersion>=6?store.schemaVersion:5,variant:permissionVariant(store),revision:expectedPeRevision+1,managedAreas:store.managedAreas!,autoSaveConsents:[...remaining,issued]}),undefined,guard);
  });
  writeChain=action;await action;
 }finally{release();}
}

export type ManagedAutoSaveAuthority={consent:AutoSaveConsent;consentDigest:string;grant:ProjectGrant;grantDigest:string;peRevision:number;fence:()=>void};
/** Current standing authority for one exact ZER0-created folder. The returned
 * synchronous fence must be called immediately before every effect/publication. */
export async function authorizeManagedAutoSave(projectId:string,folder:{path:string;areaId:string;allocationKey:string},expected?:{consentDigest:string;grantDigest:string}):Promise<ManagedAutoSaveAuthority>{
 const projectSignal=projectAuthoritySignal(projectId),areaKey=autoSaveKey(folder.areaId),saveSignal=projectAuthoritySignal(areaKey);
 const fence=()=>{projectSignal.throwIfAborted();saveSignal.throwIfAborted();if(pendingAuthorityWrites.has(projectId)||pendingAuthorityWrites.has(areaKey))throw new Error('Automatic-save authority is changing.');};
 fence();const store=await readStore();fence();
 const consent=store.autoSaveConsents?.find(c=>c.area.id===folder.areaId&&c.revokedAt===null),area=store.managedAreas?.find(a=>a.id===folder.areaId&&a.revokedAt===null);
 const grant=store.grants.find(g=>g.projectId===projectId&&!g.revokedAt);
 if(!consent||consent.version!==2||!area||!grant||!sessionCovers(consent,folder.allocationKey)||consent.excludedProjects.includes(projectId)||area.revision!==consent.area.revision||path.dirname(folder.path)!==area.path||grant.path!==folder.path||path.basename(folder.path)!=='zer0-'+folder.allocationKey.slice(0,12))throw new Error('Automatic saving is not currently allowed for this folder.');
 const identity=await canonicalDirectory(area.path),root=await rootIdentity((await readConfig()).dataRoot);
 if(!sameDirectory(consent.area,identity)||!sameRoot(consent.dataRoot,root))throw new Error('Managed area or data-root identity changed.');
 const result={consent:structuredClone(consent),consentDigest:autoSaveConsentDigest(consent),grant:structuredClone(grant),grantDigest:autoSaveGrantDigest(grant),peRevision:store.revision!,fence};
 if(expected&&(expected.consentDigest!==result.consentDigest||expected.grantDigest!==result.grantDigest))throw new Error('Automatic-save consent or folder grant changed since this task was admitted.');
 fence();return result;
}


/** Pure current authority projection; identity checks are synchronous effect fences. */
export function scopedGrant(store:PermissionStore,projectId:string,root:{path:string;dev:number;ino:number}):ProjectGrant{
 const b=store.scopedBindings?.find(b=>b.projectId===projectId),l=store.scopedLocations?.find(l=>l.id===b?.locationId);
 scopedCheck(b&&l&&b.revokedAt===null&&l.revokedAt===null&&b.tenure===l.tenure&&!pendingAuthorityWrites.has(projectId)&&!pendingAuthorityWrites.has('scope:'+l.id),'revoked or changing binding');
 checkScopedRepository(l,b,root);
 return {projectId,path:b.repository.path,allowedRoots:[],grantedAt:b.grantedAt,scopedBinding:structuredClone(b)};
}
function checkScopedRepository(l:ScopedLocation,b:ScopedBinding,root:{path:string;dev:number;ino:number}){
 scopedCheck(sameRoot(l.dataRoot,root)&&locationCovers(l,b.repository),'root or scope changed');
 const observe=(p:string)=>{const st=lstatSync(p);scopedCheck(st.isDirectory()&&!st.isSymbolicLink()&&realpathSync(p)===p,'directory identity changed');return {path:p,dev:st.dev,ino:st.ino};};
 const r=observe(root.path);scopedCheck(r.dev===root.dev&&r.ino===root.ino,'directory identity changed');
 scopedCheck(sameRoot(l.directory,observe(l.directory.path))&&sameRepository(b.repository,observe(b.repository.path),observe(b.repository.commonPath)),'directory identity changed');
 const dot=path.join(b.repository.path,'.git'),st=lstatSync(dot);scopedCheck(!st.isSymbolicLink(),'Git routing changed');
 let gitDirectory=dot;
 if(st.isFile()){scopedCheck(st.nlink===1&&st.size<=8192,'Git routing file unavailable');const match=/^gitdir: (.+)\n?$/.exec(readFileSync(dot,'utf8'));scopedCheck(match,'Git routing unavailable');gitDirectory=path.resolve(b.repository.path,match[1].trim());}
 scopedCheck(realpathSync(gitDirectory)===gitDirectory&&withinScope(b.repository.commonPath,gitDirectory),'Git directory escaped binding');
 const head=path.join(gitDirectory,'HEAD'),headStat=lstatSync(head);scopedCheck(headStat.isFile()&&!headStat.isSymbolicLink()&&headStat.nlink===1&&headStat.size<=2048,'Git HEAD unavailable');
 scopedCheck(readFileSync(head,'utf8').trim()==='ref: refs/heads/'+b.branch,'named branch changed');
}

/** A fresh location may permit observation of an old command's process custody.
 * This does not grant any capability on the project or revive its old binding. */
export function checkScopedReallowObservation(store:PermissionStore, root:{path:string;dev:number;ino:number},
  location:ScopedLocation, previous:ScopedBinding, revision:number) {
 scopedCheck(store.revision===revision && location.revokedAt===null && previous.revokedAt!==null
   && isDeepStrictEqual(store.scopedLocations?.find(row=>row.id===location.id),location)
   && isDeepStrictEqual(store.scopedBindings?.find(row=>row.projectId===previous.projectId),previous)
   && !pendingAuthorityWrites.has(previous.projectId) && !pendingAuthorityWrites.has('scope:'+location.id),
   'scoped recovery selection changed');
 checkScopedRepository(location,previous,root);
}
export function effectiveProjectGrants(store:PermissionStore,root:{path:string;dev:number;ino:number}):ProjectGrant[]{
 const grants=store.grants.filter(g=>!store.scopedBindings?.some(b=>b.projectId===g.projectId));
 for(const b of store.scopedBindings??[]){try{grants.push(scopedGrant(store,b.projectId,root));}catch{/* Retain slot, never fallback. */}}
 return grants;
}
export async function scopedAccessStatus(capturedRoot?:string){const s=await readStore(capturedRoot),root=await rootIdentity(capturedRoot??(await readConfig()).dataRoot).catch(()=>null);return {peRevision:s.revision??0,locations:s.scopedLocations??[],needsReapproval:scopedNeedsReapproval(s.scopedLocations??[],root),bindings:s.scopedBindings??[],revokedProjectIds:[...new Set([...s.grants.filter(g=>g.revokedAt!==undefined&&!s.scopedBindings?.some(b=>b.projectId===g.projectId&&b.revokedAt===null)).map(g=>g.projectId),...(s.scopedBindings??[]).filter(b=>b.revokedAt!==null).map(b=>b.projectId)])]};}
function asScoped(s:PermissionStore):PermissionStore{return {...s,schemaVersion:s.schemaVersion===7?7:6,variant:permissionVariant(s) as 1|2|3,revision:s.revision??0,managedAreas:s.managedAreas??[],autoSaveConsents:s.autoSaveConsents??[],scopedLocations:s.scopedLocations??[],scopedBindings:s.scopedBindings??[]};}
export async function mutateScopedLocation(raw:Record<string,unknown>,effectGuard?:()=>void){
 scopedObject(raw,raw.op==='allow'?['version','op','operationId','expectedPeRevision','path','kind','confirm']:['version','op','locationId','expectedPeRevision']);
 scopedCheck(raw.version===1&&(raw.op==='allow'||raw.op==='revoke'),'invalid control');
 const done=raw.op==='revoke'?changingAuthority('scope:'+String(raw.locationId)):()=>{};let result!:ScopedLocation;
 try{const pending=writeChain.catch(()=>undefined).then(async()=>{
 const prior=await readStore(),root=await rootIdentity((await readConfig()).dataRoot);scopedCheck((prior.revision??0)===raw.expectedPeRevision,'stale permission revision');
 const s=asScoped(prior),revision=s.revision!+1;
 if(raw.op==='allow'){
 scopedCheck(raw.confirm===true&&(raw.kind==='recursive-parent'||raw.kind==='exact-project'),'explicit scope confirmation required');
 const directory=String(raw.path),identity=await canonicalDirectory(directory);
 scopedCheck(directory!=='/'&&directory!==os.homedir()&&!withinScope(root.path,directory)&&!withinScope(directory,root.path),'protected root');
 const old=s.scopedLocations!.find(l=>l.directory.path===directory);
 scopedCheck(!s.scopedLocations!.some(l=>l.revokedAt===null&&(withinScope(l.directory.path,directory)||withinScope(directory,l.directory.path))),'overlapping scope already approved');
 result=parseScopedLocation({version:1,id:old?.id??'loc_'+randomUUID(),tenure:'ten_'+randomUUID(),operationId:raw.operationId,kind:raw.kind,directory:stableIdentity({path:directory,...identity}),dataRoot:stableIdentity(root),revision,grantedAt:Date.now(),revokedAt:null});
 scopedCheck(isDeepStrictEqual(await canonicalDirectory(directory),identity),'location changed');
 }else{const old=s.scopedLocations!.find(l=>l.id===raw.locationId);scopedCheck(old&&old.revokedAt===null,'location revoked or unavailable');result={...old,revision,revokedAt:Date.now()};}
 const bindings=s.scopedBindings!.map(b=>b.locationId===result.id&&b.revokedAt===null?{...b,revokedAt:Date.now()}:b);
 await writeStore(cleanStore({...s,revision,scopedLocations:[...s.scopedLocations!.filter(l=>l.id!==result.id),result],scopedBindings:bindings,...(s.scopedSave?{scopedSave:{...s.scopedSave,consents:s.scopedSave.consents.map(c=>c.locationId===result.id&&c.revokedAt===null?{...c,revokedAt:Date.now()}:c)}}:{})}),undefined,effectGuard);
 });writeChain=pending;await pending;}finally{done();}return result;
}
export async function enrollScopedBinding(input:{projectId:string;repository:RepositoryIdentity;branch:string;locationId:string;expectedPeRevision:number;reallow?:boolean},effectGuard?:()=>void){
 let result!:ScopedBinding;const done=changingAuthority(input.projectId);
 try{const pending=writeChain.catch(()=>undefined).then(async()=>{
 const prior=await readStore();scopedCheck(prior.schemaVersion>=6&&prior.revision===input.expectedPeRevision,'stale scoped revision');
 const l=prior.scopedLocations!.find(l=>l.id===input.locationId),old=prior.scopedBindings!.find(b=>b.projectId===input.projectId);
 scopedCheck(l&&l.revokedAt===null&&locationCovers(l,input.repository),'project or Git common directory outside approved scope');
 scopedCheck(!old||old.revokedAt===null||input.reallow===true,'revoked project requires explicit reallow');
 scopedCheck(!prior.grants.some(g=>g.projectId===input.projectId&&g.revokedAt!==undefined)||input.reallow===true,'legacy revoked project requires explicit reallow');
 const revision=prior.revision!+1;result=parseScopedBinding({version:1,id:'bind_'+randomUUID(),projectId:input.projectId,locationId:l.id,tenure:l.tenure,repository:stableRepository(input.repository),branch:input.branch,scope:{version:1,kind:'repository-tree'},revision,grantedAt:Date.now(),revokedAt:null});
 const next=cleanStore({...prior,revision,...excludeFromAutoSave(prior,input.projectId),scopedBindings:[...prior.scopedBindings!.filter(b=>b.projectId!==input.projectId),result]});
 // The project's pending flag is ours; check all persisted identities explicitly.
 const root=await rootIdentity((await readConfig()).dataRoot);scopedCheck(sameRoot(l.dataRoot,root)&&sameDirectory(l.directory,await canonicalDirectory(l.directory.path)),'location/root changed');
 for(const d of [{path:input.repository.path,dev:input.repository.device,ino:input.repository.inode},{path:input.repository.commonPath,dev:input.repository.commonDevice,ino:input.repository.commonInode}]){const st=lstatSync(d.path);scopedCheck(!st.isSymbolicLink()&&st.isDirectory()&&realpathSync(d.path)===d.path&&st.dev===d.dev&&st.ino===d.ino,'repository changed');}
 await writeStore(next,undefined,effectGuard);
 });writeChain=pending;await pending;}finally{done();}return result;
}
/** Compensate only the exact PE records this local chooser issued. An
 * independent revoke, another tenure, and unrelated writer effects remain. */
export async function rollbackPickedScope(effects:{
 location?:{issued:ScopedLocation;previous?:ScopedLocation};
 binding?:{issued:ScopedBinding;previous?:ScopedBinding};
},rootGuard:()=>void){
 const pending=writeChain.catch(()=>undefined).then(async()=>{
  rootGuard();
  const store=await readStore();
  const {location,binding}=effects;
  let bindings=store.scopedBindings??[],locations=store.scopedLocations??[];
  if(binding&&isDeepStrictEqual(bindings.find(row=>row.projectId===binding.issued.projectId),binding.issued)){
   bindings=bindings.filter(row=>row.projectId!==binding.issued.projectId);
   if(binding.previous)bindings.push(binding.previous);
  }
  if(location&&isDeepStrictEqual(locations.find(row=>row.id===location.issued.id),location.issued)){
   const owned=location.issued;
   const linked=[...bindings,...(store.scopedSave?.consents??[])].filter(row=>row.locationId===owned.id&&row.tenure===owned.tenure);
   scopedCheck(linked.every(row=>row.revokedAt!==null),'new work uses the selected location');
   // Retain a tombstone for a concurrent revocation rather than deleting its record.
   locations=locations.flatMap(row=>row.id!==owned.id?[row]:linked.length?[{...row,revokedAt:Date.now(),revision:(store.revision??0)+1}]:location.previous?[location.previous]:[]);
  }
  const changedBinding=!isDeepStrictEqual(bindings,store.scopedBindings??[]),changedLocation=!isDeepStrictEqual(locations,store.scopedLocations??[]);
  if(!changedBinding&&!changedLocation)return;
  const endBinding=changedBinding&&binding?changingAuthority(binding.issued.projectId):undefined;
  const endLocation=changedLocation&&location?changingAuthority('scope:'+location.issued.id):undefined;
  try{await writeStore(cleanStore({...store,revision:(store.revision??0)+1,scopedBindings:bindings,scopedLocations:locations}),undefined,rootGuard);}
  finally{endLocation?.();endBinding?.();}
 });
 writeChain=pending;
 await pending;
}
async function revokeScopedProject(projectId:string){const done=changingAuthority(projectId);let result!:ScopedBinding;try{await queueWrite(s=>{const b=s.scopedBindings?.find(b=>b.projectId===projectId);scopedCheck(b,'binding missing');result={...b,revokedAt:Date.now()};return {...s,scopedBindings:s.scopedBindings!.map(b=>b.projectId===projectId?result:b)};});}finally{done();}return {projectId,path:result.repository.path,allowedRoots:[],grantedAt:result.grantedAt,revokedAt:result.revokedAt!,scopedBinding:result};}

/** Separate prospective save choice. Disable does not revoke project access. */
export async function scopedSaveStatus(){const s=await readStore();return {version:1 as const,peRevision:s.revision??0,consents:s.scopedSave?.consents??[]};}
export async function setScopedSave(raw:Record<string,unknown>){
 scopedObject(raw,raw.op==='enable'?['version','op','operationId','locationId','expectedPeRevision','confirmLocalVersions']:['version','op','locationId','expectedPeRevision']);scopedCheck(raw.version===1&&(raw.op==='enable'||raw.op==='disable'),'save control');
 const done=changingAuthority('scope-save:'+String(raw.locationId));
 try{const action=writeChain.catch(()=>undefined).then(async()=>{const s=await readStore();scopedCheck(s.schemaVersion>=6&&s.revision===raw.expectedPeRevision,'stale save revision');const l=s.scopedLocations!.find(l=>l.id===raw.locationId);scopedCheck(l,'save location missing');const old=s.scopedSave?.consents.find(c=>c.locationId===l.id),revision=s.revision!+1;let consent:ScopedSaveConsent;
 if(raw.op==='enable'){scopedCheck(raw.confirmLocalVersions===true&&l.revokedAt===null,'explicit local-version consent required');scopedCheck(!old||old.revokedAt!==null,'saving already enabled; reconcile by read');const root=await rootIdentity((await readConfig()).dataRoot);scopedCheck(sameRoot(l.dataRoot,root)&&sameDirectory(l.directory,await canonicalDirectory(l.directory.path)),'save location/root changed');consent=parseScopedSaveConsent({version:1,id:'ssc_'+randomUUID(),operationId:raw.operationId,locationId:l.id,tenure:l.tenure,dataRoot:l.dataRoot.volume?stableIdentity(root):root,policy:'scoped-local-versions',issuedAt:Date.now(),issuedAtRevision:revision,revokedAt:null});}
 else{scopedCheck(old&&old.revokedAt===null,'saving already disabled or unavailable');consent={...old,revokedAt:Date.now()};}
 await writeStore(cleanStore({...s,revision,scopedSave:{version:1,consents:[...(s.scopedSave?.consents??[]).filter(c=>c.locationId!==l.id),consent]}}));});writeChain=action;await action;}finally{done();}return scopedSaveStatus();
}
const scopedSaveHash=(kind:string,value:unknown)=>createHash('sha256').update(JSON.stringify([kind,1,value])).digest('hex');
export async function authorizeScopedSave(projectId:string,expected?:ScopedSaveIntent){
 const root=await rootIdentity((await readConfig()).dataRoot);
 const observe=()=>{const s=parseStoredPermissions(JSON.parse(readFileSync(path.join(root.path,'permissions/store.json'),'utf8'))),grant=scopedGrant(s,projectId,root),binding=grant.scopedBinding!;
 const consent=s.scopedSave?.consents.find(c=>c.locationId===binding.locationId);scopedCheck(consent&&consent.revokedAt===null&&consent.tenure===binding.tenure&&sameRoot(consent.dataRoot,root)&&!pendingAuthorityWrites.has('scope-save:'+binding.locationId),'scoped saving disabled or changed');
 const consentDigest=scopedSaveHash('scoped-save-consent',consent),grantDigest=scopedSaveHash('scoped-save-binding',binding);if(expected)scopedCheck(expected.projectId===projectId&&expected.consentDigest===consentDigest&&expected.grantDigest===grantDigest&&isDeepStrictEqual(expected.binding,binding),'admitted save consent changed');return {consent,consentDigest,grantDigest,binding,peRevision:s.revision!};};
 const captured=observe();return {...captured,fence:()=>{const now=observe();scopedCheck(now.consentDigest===captured.consentDigest&&now.grantDigest===captured.grantDigest,'save authority changed');}};
}

/** Personal management is a separate narrow PE decision over current Identity provenance.
 * No local-owner/Coding store, client role flag or generic Admin delegation participates. */
export function authorizePersonalManagement(ticket:IdentityTicket,action:ManagementAction){
 try{const proof=identityManagementProof(ticket);if(!MANAGEMENT_ACTIONS.includes(action)||!proof.grants.includes(action))throw Error('denied');const check=()=>{const current=identityManagementProof(ticket);if(current!==proof||!current.grants.includes(action))throw Error('Management changed.');};check();return {allowed:true as const,grantRevision:proof.grantRevision,check};}catch{return {allowed:false as const,reason:'Management unavailable.'};}
}
