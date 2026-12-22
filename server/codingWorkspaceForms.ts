import {callerHistoryInert} from './codingCallerSettlementForms.js';
/** Closed v2 forms shared by existing PE/Coding owners. No IO/activation/writer. */
import path from 'node:path';
import { createHash } from 'node:crypto';
export type WorkspaceRoot = { path: string; dev: number; ino: number };
export type WorkspaceOperation = 'read' | 'create' | 'edit';
export type WorkspaceScope = { kind: 'root' | 'subtree' | 'file'; path: string };
export type WorkspaceGrant = { id: string; workspaceId: string; root: WorkspaceRoot; scopes: WorkspaceScope[]; operations: WorkspaceOperation[]; revision: number; grantedAt: number; revokedAt: number | null };
export type WorkspaceMaximum = { grantId: string; grantRevision: number; root: WorkspaceRoot; workspaceId: string; scopes: WorkspaceScope[]; operations: WorkspaceOperation[]; budgets: { calls: number; bytes: number } };
export type WorkspaceRecord = { id: string; root: WorkspaceRoot; registeredAt: number };
export type WorkspaceTurn = { id: string; requestText: string; requestSha: string; idempotencyId: string; sessionId: string | null; state: 'admitted' | 'running' | 'completed' | 'stopped' | 'unknown' };
export type WorkspaceThread = { id: string; workspaceId: string; revision: number; turns: WorkspaceTurn[] };
export type WorkspaceArtifact = { sha256: string; kind: 'before' | 'new' | 'read' | 'caller-text' | 'caller-evidence' | 'check-evidence'; bytes: number; relative: string; allocation?: { turnId: string; state: 'reserved' | 'present' } };
export type FileIdentity = { dev: number; ino: number };
export type WorkspaceObserved = { type: 'outcome'; state: 'applied' | 'not_applied' | 'no_change' | 'conflict' | 'unknown'; reason: string; created: string[]; visibleSha?: string; visibleDev?: number; visibleIno?: number; displacedSha?: string; parentPath?: string };
export type WorkspacePrepared = FileIdentity & { type: 'prepared'; parentDev: number; parentIno: number; parentPath: string; pid: number; sec: number; usec: number; created: string[] };
export type WorkspaceNotStarted = { stage: 'verification' | 'fence' | 'spawn'; reason: string };
export type WorkspaceWrite = { id: string; turnId: string; callId: string; op: 'create' | 'edit'; relative: string; root: WorkspaceRoot; parent: string; expected: ({ absent: true } | (FileIdentity & { sha256: string; mode: number; size: number })); newSha256: string; handoff: string; prepared: WorkspacePrepared | null; helper: { pid: number; sec: number; usec: number; exit: number | null; signal: string | null; settled: boolean } | null; notStarted?: WorkspaceNotStarted; state: 'intended' | 'prepared' | 'authorized' | WorkspaceObserved['state']; observed: WorkspaceObserved | null; dispositions: never[] };
/** Positive durable evidence only. Historical missing helper evidence is unknown. */
export function workspaceWriteNotStarted(w: WorkspaceWrite) {
 return !!w.notStarted && ['verification', 'fence', 'spawn'].includes(w.notStarted.stage) && typeof w.notStarted.reason === 'string' && !!w.notStarted.reason && w.helper === null && w.prepared === null && w.state === 'not_applied' && w.observed?.state === 'not_applied' && w.observed.created.length === 0;
}
export const workspaceWriteSettled = (w: WorkspaceWrite) => workspaceWriteNotStarted(w) || !!w.helper?.settled;
export type WorkspaceReservation = { workspaceId: string; turnId: string; writeIds: string[]; state: 'active' | 'blocked' | 'released' };
export type WorkspaceFields = { workspaces: WorkspaceRecord[]; threads: WorkspaceThread[]; writes: WorkspaceWrite[]; artifacts: WorkspaceArtifact[]; reservations: WorkspaceReservation[] };
export const WORKSPACE_LIMITS = Object.freeze({ fileBytes: 262144, storeBytes: 67108864, canonicalBytes: 67108864, artifacts: 10000, handoffs: 256, handoffBytes: 67108864 });
export const workspaceHash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
function bad(): never { throw new Error('Invalid closed workspace form/reference.'); }
export function workspaceObject(v: unknown, keys: string[]): Record<string, unknown> {
 if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !keys.includes(k))) bad();
 return v as Record<string, unknown>;
}
function text(v: unknown, cap = 4096): asserts v is string { if (typeof v !== 'string' || !v || Buffer.byteLength(v) > cap || /\0/.test(v)) bad(); }
function integer(v: unknown): asserts v is number { if (!Number.isSafeInteger(v) || Number(v) < 0) bad(); }
function hash(v: unknown): asserts v is string { if (typeof v !== 'string' || !/^[a-f0-9]{64}$/.test(v)) bad(); }
export function workspaceId(v: unknown): asserts v is string { if (typeof v !== 'string' || !/^(ws|wt|wu|ww|ac|as|ai)_[a-f0-9-]{36}$/.test(v)) bad(); }
export function workspaceRelative(v: unknown): asserts v is string { text(v); if (v.startsWith('/') || v.split('/').some(p => !p || p === '.' || p === '..' || p === '.git') || /[\x00-\x1f\x7f]/.test(v)) bad(); }
export function parseWorkspaceRoot(v: unknown): WorkspaceRoot {
 const o = workspaceObject(v, ['path', 'dev', 'ino']); text(o.path); if (!path.isAbsolute(o.path) || path.resolve(o.path) !== o.path) bad(); integer(o.dev); integer(o.ino); return structuredClone(o) as WorkspaceRoot;
}
export function parseWorkspaceScopes(v: unknown): WorkspaceScope[] {
 if (!Array.isArray(v) || !v.length || v.length > 32) bad();
 return v.map(s => { const o = workspaceObject(s, ['kind', 'path']); if (o.kind === 'root') { if (o.path !== '') bad(); } else { if (!['subtree', 'file'].includes(String(o.kind))) bad(); workspaceRelative(o.path); } return structuredClone(o) as WorkspaceScope; });
}
export function scopeContains(scopes: WorkspaceScope[], relative: string) {
 return scopes.some(s => s.kind === 'root' || s.path === relative || s.kind === 'subtree' && relative.startsWith(s.path + '/'));
}
function operations(v: unknown): asserts v is WorkspaceOperation[] { if (!Array.isArray(v) || !v.length || v.length > 3 || new Set(v).size !== v.length || v.some(o => !['read', 'create', 'edit'].includes(o))) bad(); }
export function parseWorkspaceGrant(v: unknown): WorkspaceGrant {
 const g = workspaceObject(v, ['id', 'workspaceId', 'root', 'scopes', 'operations', 'revision', 'grantedAt', 'revokedAt']); workspaceId(g.id); workspaceId(g.workspaceId); parseWorkspaceRoot(g.root); parseWorkspaceScopes(g.scopes); operations(g.operations); integer(g.revision); if (!g.revision) bad(); integer(g.grantedAt); if (g.revokedAt !== null) integer(g.revokedAt); return structuredClone(g) as WorkspaceGrant;
}
export function parseWorkspaceMaximum(v: unknown): WorkspaceMaximum {
 const g = workspaceObject(v, ['grantId', 'grantRevision', 'root', 'workspaceId', 'scopes', 'operations', 'budgets']); workspaceId(g.grantId); workspaceId(g.workspaceId); integer(g.grantRevision); parseWorkspaceRoot(g.root); parseWorkspaceScopes(g.scopes); operations(g.operations);
 const b = workspaceObject(g.budgets, ['calls', 'bytes']); integer(b.calls); integer(b.bytes); if (!b.calls || b.calls > 24 || b.bytes > WORKSPACE_LIMITS.fileBytes * 24) bad(); return structuredClone(g) as WorkspaceMaximum;
}
export function emptyWorkspaceFields(): WorkspaceFields { return { workspaces: [], threads: [], writes: [], artifacts: [], reservations: [] }; }
export function parseWorkspaceFields(v: unknown, callerKinds = false): WorkspaceFields {
 const f = workspaceObject(v, ['workspaces', 'threads', 'writes', 'artifacts', 'reservations']);
 for (const key of Object.keys(emptyWorkspaceFields())) if (!Array.isArray(f[key]) || (f[key] as unknown[]).length > 10000) bad();
 const state = structuredClone(f) as WorkspaceFields;
 const unique = (ids: string[]) => { if (new Set(ids).size !== ids.length) bad(); };
 for (const w of state.workspaces) { workspaceObject(w, ['id', 'root', 'registeredAt']); workspaceId(w.id); parseWorkspaceRoot(w.root); integer(w.registeredAt); }
 unique(state.workspaces.map(w => w.id)); const turns = new Set<string>();
 for (const t of state.threads) {
  workspaceObject(t, ['id', 'workspaceId', 'revision', 'turns']); workspaceId(t.id); workspaceId(t.workspaceId); integer(t.revision); if (!state.workspaces.some(w => w.id === t.workspaceId) || !Array.isArray(t.turns) || t.turns.length > 10000) bad();
  unique(t.turns.map(u => u.idempotencyId));
  for (const u of t.turns) { workspaceObject(u, ['id', 'requestText', 'requestSha', 'idempotencyId', 'sessionId', 'state']); workspaceId(u.id); text(u.requestText, 32000); if (u.requestText.length > 8000) bad(); hash(u.requestSha); if (workspaceHash(u.requestText) !== u.requestSha) bad(); text(u.idempotencyId, 128); if (u.sessionId !== null) workspaceId(u.sessionId); if (!['admitted', 'running', 'completed', 'stopped', 'unknown'].includes(u.state) || turns.has(u.id)) bad(); turns.add(u.id); }
 }
 unique(state.threads.map(t => t.id));
 for (const a of state.artifacts) { workspaceObject(a, ['sha256', 'kind', 'bytes', 'relative', 'allocation']); hash(a.sha256); integer(a.bytes); if (a.bytes > WORKSPACE_LIMITS.fileBytes || ![ 'before', 'new', 'read', ...(callerKinds ? ['caller-text','caller-evidence','check-evidence'] : []) ].includes(a.kind)) bad(); if (a.relative !== `coding/tasks/workspace-artifacts/${a.sha256}`) bad();
  if (a.allocation !== undefined) { const r = workspaceObject(a.allocation, ['turnId', 'state']); workspaceId(r.turnId); if (!['reserved', 'present'].includes(String(r.state)) || r.state === 'reserved' && !turns.has(r.turnId)) bad(); }
 }
 if (state.artifacts.length > WORKSPACE_LIMITS.artifacts || state.artifacts.reduce((n, a) => n + a.bytes, 0) + Buffer.byteLength(JSON.stringify(state)) > WORKSPACE_LIMITS.canonicalBytes) bad();
 unique(state.artifacts.map(a => a.sha256));
 for (const w of state.writes) {
  workspaceObject(w, ['id', 'turnId', 'callId', 'op', 'relative', 'root', 'parent', 'expected', 'newSha256', 'handoff', 'prepared', 'helper', 'notStarted', 'state', 'observed', 'dispositions']); workspaceId(w.id); workspaceId(w.turnId); workspaceId(w.callId); workspaceRelative(w.relative); parseWorkspaceRoot(w.root); if (!turns.has(w.turnId) || !['create', 'edit'].includes(w.op)) bad(); hash(w.newSha256);
  if (!state.artifacts.some(a => a.sha256 === w.newSha256)) bad();
  if (!w.expected || typeof w.expected !== 'object') bad();
  if ('absent' in w.expected) { workspaceObject(w.expected, ['absent']); if (w.expected.absent !== true || w.op !== 'create') bad(); }
  else { workspaceObject(w.expected, ['dev', 'ino', 'sha256', 'mode', 'size']); integer(w.expected.dev); integer(w.expected.ino); hash(w.expected.sha256); integer(w.expected.mode); integer(w.expected.size); if (w.op !== 'edit' || !state.artifacts.some(a => a.sha256 === ('sha256' in w.expected ? w.expected.sha256 : null))) bad(); }
  if (w.parent !== path.dirname(path.join(w.root.path, w.relative)) || w.handoff !== path.join(w.parent, `.zer0-${w.id.slice(3)}`)) bad();
  if (!['intended', 'prepared', 'authorized', 'applied', 'not_applied', 'no_change', 'conflict', 'unknown'].includes(w.state) || !Array.isArray(w.dispositions) || w.dispositions.length) bad();
  if (w.prepared !== null) { const p = workspaceObject(w.prepared, ['type', 'dev', 'ino', 'parentDev', 'parentIno', 'parentPath', 'pid', 'sec', 'usec', 'created']); if (p.type !== 'prepared') bad(); for (const k of ['dev', 'ino', 'parentDev', 'parentIno', 'pid', 'sec', 'usec']) integer(p[k]); text(p.parentPath); if (!Array.isArray(p.created)) bad(); for (const rel of p.created) workspaceRelative(rel); }
  if (w.helper !== null) { const h = workspaceObject(w.helper, ['pid', 'sec', 'usec', 'exit', 'signal', 'settled']); integer(h.pid); integer(h.sec); integer(h.usec); if (h.exit !== null) integer(h.exit); if (h.signal !== null) text(h.signal, 32); if (typeof h.settled !== 'boolean') bad(); }
  if (w.observed !== null) { const o = workspaceObject(w.observed, ['type', 'state', 'reason', 'created', 'visibleSha', 'visibleDev', 'visibleIno', 'displacedSha', 'parentPath']); if (o.type !== 'outcome' || !['applied', 'not_applied', 'no_change', 'conflict', 'unknown'].includes(String(o.state))) bad(); text(o.reason); if (!Array.isArray(o.created)) bad(); for (const rel of o.created) workspaceRelative(rel); for (const k of ['visibleSha', 'displacedSha']) if (o[k]) hash(o[k]); for (const k of ['visibleDev', 'visibleIno']) if (o[k] !== undefined) integer(o[k]); if (o.parentPath !== undefined) text(o.parentPath); }
  if (w.notStarted !== undefined) { workspaceObject(w.notStarted, ['stage', 'reason']); text(w.notStarted.reason); if (!workspaceWriteNotStarted(w)) bad(); }
 }
 unique(state.writes.map(w => w.id));
 for (const r of state.reservations) { workspaceObject(r, ['workspaceId', 'turnId', 'writeIds', 'state']); workspaceId(r.workspaceId); workspaceId(r.turnId); if (!state.workspaces.some(w => w.id === r.workspaceId) || !turns.has(r.turnId) || !Array.isArray(r.writeIds) || r.writeIds.some(id => !state.writes.some(w => w.id === id && w.turnId === r.turnId)) || !['active', 'blocked', 'released'].includes(r.state)) bad(); }
 unique(state.reservations.map(r => r.turnId)); if (Buffer.byteLength(JSON.stringify(state)) > WORKSPACE_LIMITS.storeBytes) bad(); return state;
}


/* V3 recovery forms. No activation, IO or independent publication authority. */
export type WorkspaceProcessIdentity = { pid: number; sec: number; usec: number; pgid: number; incarnation: string };
export type WorkspaceFixedProfile = { path: string; sha256: string };
export type WorkspaceRecoveryAction = 'continue_from_verified_current_files' | 'keep_workspace_isolated';
export type WorkspaceRecoverySources = { turn: string; reservation: string; slot: string; runtime: string; writes: { id: string; sha256: string }[]; artifacts: { sha256: string; source: string }[] };
export type WorkspaceRecoveryDecision = { idempotencyId: string; turnId: string; action: WorkspaceRecoveryAction; principal: 'local-owner'; at: number; reason: 'Owner confirmed verified current files' | 'Owner kept workspace isolated'; publisher: WorkspaceProcessIdentity; sources: WorkspaceRecoverySources; facts: string[]; evidenceSha: string; retainedBytes: number };
export type WorkspaceFulfilment = { sha256: string; bytes: number; byTurnId: string; at: number; retained: string[] };
export function recoverySlotHash(slot: WorkspaceRecoverySlot) { return workspaceHash(JSON.stringify({ ...slot, fulfilments: [] })); }
export function recoverySourceObjects(fields: WorkspaceFields & WorkspaceRecoveryFields, turnId: string, runtime: string): WorkspaceRecoverySources {
 const turn = fields.threads.flatMap(t => t.turns).find(t => t.id === turnId), reservation = fields.reservations.find(r => r.turnId === turnId), slot = fields.recoverySlots.find(s => s.turnId === turnId);
 if (!turn || !reservation || !slot) bad();
 return { turn: workspaceHash(JSON.stringify(turn)), reservation: workspaceHash(JSON.stringify(reservation)), slot: recoverySlotHash(slot), runtime, writes: fields.writes.filter(w => w.turnId === turnId).map(w => ({id:w.id,sha256:workspaceHash(JSON.stringify(w))})), artifacts: fields.artifacts.filter(a => a.allocation?.turnId === turnId && a.allocation.state === 'reserved').map(a => ({sha256:a.sha256,source:workspaceHash(JSON.stringify(a))})) };
}
function processIdentity(v: unknown) {
 const p = workspaceObject(v, ['pid','sec','usec','pgid','incarnation']); for(const key of ['pid','sec','usec','pgid']) integer(p[key]); workspaceId(p.incarnation);
 if(Number(p.pid)<=1||Number(p.sec)<1||Number(p.pgid)<=1||Number(p.usec)>999999) bad();
}
/** Facts are closed JSON tuple rows, referenced to immutable source indices.
 * They preserve inspectable file/process/topology knowledge in bounded pretty JSON. */
/** Only the Coding store's UUID or historical decimal PID-millisecond namespace.
 * A retained name binds evidence; it never establishes process authority. */
export function isWorkspaceStoreTempSuffix(value: unknown): value is string {
 if(typeof value!=='string')return false;
 if(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value))return true;
 if(!/^[1-9][0-9]{0,9}-[1-9][0-9]{0,15}$/.test(value))return false;
 const [pid,at]=value.split('-').map(Number);return pid<=2147483647&&Number.isSafeInteger(at);
}
export function recoveryFact(row: string): unknown[] {
 text(row, 8192); const f:unknown=JSON.parse(row); if(!Array.isArray(f)||typeof f[0]!=='string')bad();
 const integerAt=(i:number)=>integer(f[i]),hashAt=(i:number)=>hash(f[i]);
 switch(f[0]) {
  case 'completion':if(f.length!==3||f[1]!==1||f[2]!=='completed_bookkeeping_confirmed')bad();break;
  case 'producer': case 'worker': if(f.length!==6||!['absent','replaced','zombie'].includes(String(f[2])))bad(); integerAt(1);integerAt(3);integerAt(4);integerAt(5);break;
  case 'publication':if(f.length!==3||!['not_authorized','historical_outcome'].includes(String(f[2])))bad();integerAt(1);break;
  case 'group':if(f.length!==3||f[2]!=='empty')bad();integerAt(1);break;
  case 'root': case 'parent': if(f.length!==4)bad();integerAt(1);integerAt(2);integerAt(3);break;
  case 'target':case 'handoff':case 'artifact': if(f.length!==3&&f.length!==7)bad();integerAt(1);if(f[2]==='absent'){if(f.length!==3)bad();}else {if(f[2]!=='file'||f.length!==7)bad();integerAt(3);integerAt(4);integerAt(5);hashAt(6);}break;
  case 'dirs':if(f.length!==3||typeof f[2]!=='string'||!/^[da]*$/.test(f[2]))bad();integerAt(1);break;
  case 'store-temp':if(f.length!==6||!isWorkspaceStoreTempSuffix(f[1]))bad();integerAt(2);integerAt(3);integerAt(4);hashAt(5);break;
  case 'temp':if(f.length!==7)bad();integerAt(1);if(typeof f[2]!=='string'||!/^[-a-f0-9]{36}$/.test(f[2]))bad();integerAt(3);integerAt(4);integerAt(5);hashAt(6);break;
  default:bad();
 }
 return f;
}
function parseRecoveryDecisions(value: unknown, fields: WorkspaceFields & WorkspaceRecoveryFields) {
 if(!Array.isArray(value)||value.length>20000)bad();
 const ids=new Set<string>(),last=new Map<string,WorkspaceRecoveryDecision>();
 for(const raw of value) {
  const d=workspaceObject(raw,['idempotencyId','turnId','action','principal','at','reason','publisher','sources','facts','evidenceSha','retainedBytes']) as unknown as WorkspaceRecoveryDecision;
  text(d.idempotencyId,128);workspaceId(d.turnId);integer(d.at);integer(d.retainedBytes);processIdentity(d.publisher);hash(d.evidenceSha);
  if(ids.has(d.idempotencyId)||d.principal!=='local-owner'||!['continue_from_verified_current_files','keep_workspace_isolated'].includes(d.action)||d.reason!==(d.action==='continue_from_verified_current_files'?'Owner confirmed verified current files':'Owner kept workspace isolated'))bad();ids.add(d.idempotencyId);
  workspaceObject(d.sources,['turn','reservation','slot','runtime','writes','artifacts']);hash(d.sources.runtime);
  if(JSON.stringify(d.sources)!==JSON.stringify(recoverySourceObjects(fields,d.turnId,d.sources.runtime)))bad();
  const previous=last.get(d.turnId);if(previous&&(previous.action!=='keep_workspace_isolated'||d.action!=='continue_from_verified_current_files'||d.at<previous.at))bad();last.set(d.turnId,d);
  if(!Array.isArray(d.facts)||workspaceHash(JSON.stringify(d.facts))!==d.evidenceSha)bad();
  const seen=new Set<string>();let retained=0;
  for(const row of d.facts) {
   const f=recoveryFact(row),tag=String(f[0]),idx=Number(f[1]),key=tag+':'+(tag==='store-temp'?f[1]:idx)+(tag==='temp'?':'+f[2]:'');if(seen.has(key))bad();seen.add(key);
   if(['worker','target','handoff','parent','dirs','publication'].includes(tag)&&idx>=d.sources.writes.length)bad();
   if(['artifact','temp'].includes(tag)&&idx>=d.sources.artifacts.length)bad();
   if(tag==='completion'&&(d.action!=='continue_from_verified_current_files'||fields.threads.flatMap(t=>t.turns).find(t=>t.id===d.turnId)?.state!=='completed'))bad();
   if(tag==='producer') {const p=fields.recoverySlots.find(s=>s.turnId===d.turnId)!.producer;if(idx!==0||f[3]!==p.pid||f[4]!==p.sec||f[5]!==p.usec)bad();}
   if(tag==='worker'){const w=fields.writes.find(w=>w.id===d.sources.writes[idx].id)!;if(!w.helper||f[3]!==w.helper.pid||f[4]!==w.helper.sec||f[5]!==w.helper.usec)bad();}
   if(tag==='root'&&idx!==0)bad();if(tag==='publication'){const w=fields.writes.find(w=>w.id===d.sources.writes[idx].id)!;if(f[2]!==(['intended','prepared'].includes(w.state)?'not_authorized':'historical_outcome'))bad();}
   if(tag==='artifact'&&f[2]==='file') {const a=fields.artifacts.find(a=>a.sha256===d.sources.artifacts[idx].sha256)!;if(f[5]!==a.bytes||f[6]!==a.sha256)bad();}
   if(tag==='temp')retained+=Number(f[5]);if(tag==='store-temp')retained+=Number(f[4]);
  }
  if(!seen.has('producer:0')||!d.facts.some(row=>JSON.stringify(['group',fields.recoverySlots.find(s=>s.turnId===d.turnId)!.producer.pgid,'empty'])===row)||retained!==d.retainedBytes)bad();
  for(let i=0;i<d.sources.artifacts.length;i++)if(!seen.has('artifact:'+i))bad();
  for(let i=0;i<d.sources.writes.length;i++) {
   const w=fields.writes.find(w=>w.id===d.sources.writes[i].id)!;if(w.helper&&!seen.has('worker:'+i))bad();
   if(d.action==='continue_from_verified_current_files')for(const tag of ['target','handoff','dirs'])if(!seen.has(tag+':'+i))bad();
  }
  if(d.action==='continue_from_verified_current_files'&&!seen.has('root:0'))bad();
 }
 return structuredClone(value) as WorkspaceRecoveryDecision[];
}
/** The single source-bound predicate. IO consumers additionally check Runtime
 * bindings, present content and publication durability; history never becomes success. */
export function effectiveWorkspaceDisposition(fields: WorkspaceFields & Partial<WorkspaceRecoveryFields>, turnId: string) {
 const d=fields.resolutions?.filter(d=>d.turnId===turnId).at(-1); if(!d)return undefined;
 if(JSON.stringify(d.sources)!==JSON.stringify(recoverySourceObjects(fields as WorkspaceFields & WorkspaceRecoveryFields,turnId,d.sources.runtime)))bad();
 return d;
}
export function workspaceRecoveryCompleted(d:WorkspaceRecoveryDecision) {return d.action==='continue_from_verified_current_files'&&d.facts.some(row=>recoveryFact(row)[0]==='completion');}
export function workspaceArtifactFulfilled(fields: WorkspaceFields & Partial<WorkspaceRecoveryFields>, sha256: string) {return !!fields.recoverySlots?.some(s=>s.fulfilments.some(f=>f.sha256===sha256));}
export function workspaceRecoveryRetainedBytes(fields: Partial<WorkspaceRecoveryFields>) {
 const latest=new Map<string,WorkspaceRecoveryDecision>();for(const d of fields.resolutions??[])latest.set(d.turnId,d);const temps=new Map<string,number>();for(const d of latest.values())for(const row of d.facts){const f=recoveryFact(row);if(f[0]==='temp')temps.set(d.sources.artifacts[Number(f[1])].sha256+':'+f[2],Number(f[5]));if(f[0]==='store-temp')temps.set('store:'+f[1],Number(f[4]));}for(const slot of fields.recoverySlots??[])for(const fulfilment of slot.fulfilments)for(const row of fulfilment.retained){const f=recoveryFact(row);temps.set(fulfilment.sha256+':'+f[2],Number(f[5]));}return [...temps.values()].reduce((a,b)=>a+b,0);
}
export type WorkspaceRecoverySlot = { turnId: string; producer: WorkspaceProcessIdentity; observer: WorkspaceFixedProfile; helper: WorkspaceFixedProfile; allowance: 65536; claims: { writeId: string }[]; fulfilments: WorkspaceFulfilment[] };
export type WorkspaceRecoveryFields = { recoverySlots: WorkspaceRecoverySlot[]; resolutions: WorkspaceRecoveryDecision[] };
export const WORKSPACE_RECOVERY_ALLOWANCE = 65536;
export function parseWorkspaceRecoveryFields(v: unknown, fields: WorkspaceFields): WorkspaceRecoveryFields {
 const f = workspaceObject(v, ['recoverySlots', 'resolutions']);
 if (!Array.isArray(f.recoverySlots) || f.recoverySlots.length > 10000 || !Array.isArray(f.resolutions)) bad();
 const slots = structuredClone(f.recoverySlots) as WorkspaceRecoverySlot[];
 const turns = fields.threads.flatMap(t => t.turns);
 const unique = new Set<string>();
 for (const s of slots) {
  workspaceObject(s, ['turnId', 'producer', 'observer', 'helper', 'allowance', 'claims', 'fulfilments']); workspaceId(s.turnId);
  if (!turns.some(t => t.id === s.turnId) || unique.has(s.turnId) || s.allowance !== WORKSPACE_RECOVERY_ALLOWANCE) bad(); unique.add(s.turnId);
  const producer = workspaceObject(s.producer, ['pid', 'sec', 'usec', 'pgid', 'incarnation']);
  for (const k of ['pid', 'sec', 'usec', 'pgid']) integer(producer[k]);
  if (s.producer.pid <= 1 || s.producer.pgid <= 1 || s.producer.sec < 1 || s.producer.usec > 999999) bad(); workspaceId(s.producer.incarnation);
  for (const profile of [s.helper, s.observer]) { workspaceObject(profile, ['path', 'sha256']); text(profile.path); hash(profile.sha256); if (!path.isAbsolute(profile.path) || path.resolve(profile.path) !== profile.path) bad(); }
  if (!Array.isArray(s.claims) || s.claims.length > 24 || !Array.isArray(s.fulfilments)) bad();
  const claimed = new Set<string>();
  for (const claim of s.claims) { workspaceObject(claim, ['writeId']); workspaceId(claim.writeId); if (claimed.has(claim.writeId) || !fields.writes.some(w => w.id === claim.writeId && w.turnId === s.turnId)) bad(); claimed.add(claim.writeId); }
 }
 const decisions=parseRecoveryDecisions(f.resolutions,{...fields,recoverySlots:slots,resolutions:[]});
 for(const slot of slots) {
  const seen=new Set<string>();for(const fulfilment of slot.fulfilments) {
   workspaceObject(fulfilment,['sha256','bytes','byTurnId','at','retained']);if(!Array.isArray(fulfilment.retained))bad();const temps=new Set<string>();for(const row of fulfilment.retained){const f=recoveryFact(row);if(f[0]!=='temp'||f[1]!==0||temps.has(String(f[2])))bad();temps.add(String(f[2]));}hash(fulfilment.sha256);integer(fulfilment.bytes);integer(fulfilment.at);workspaceId(fulfilment.byTurnId);
   const a=fields.artifacts.find(a=>a.sha256===fulfilment.sha256&&a.allocation?.turnId===slot.turnId&&a.allocation.state==='reserved');
   const decision=decisions.find(d=>d.turnId===slot.turnId&&d.action==='continue_from_verified_current_files');
   if(!a||a.bytes!==fulfilment.bytes||!decision||decision.at>fulfilment.at||seen.has(a.sha256)||fulfilment.byTurnId===slot.turnId||!turns.some(t=>t.id===fulfilment.byTurnId))bad();seen.add(a.sha256);
  }
 }
 // V3/V4 have no implicit V2 upgrade: every admitted workspace turn has custody.
 if (turns.some(t => !unique.has(t.id))) bad();
 return { recoverySlots: slots, resolutions: decisions };
}
/** Effective resolution releases only unused reserve. Metadata/physical evidence
 * and publication space remain charged; IO consumers require durable bindings. */
export function workspaceRecoveryHeadroom(fields: WorkspaceFields & Partial<WorkspaceRecoveryFields>) {
 return (fields.recoverySlots ?? []).reduce((n, s) => {
  const released = fields.reservations.find(r => r.turnId === s.turnId)?.state === 'released'||effectiveWorkspaceDisposition(fields,s.turnId)?.action==='continue_from_verified_current_files';
  // Charge the slot in its real root-array pretty encoding once, inside the
  // allowance. Remaining headroom plus persisted slot cost totals 65536.
  const persisted = [s, ...(fields.resolutions??[]).filter(d=>d.turnId===s.turnId)].reduce((bytes,v)=>bytes+Buffer.byteLength(JSON.stringify(v,null,2).split('\n').map(line=>'    '+line).join('\n'))+2,0);
  if (persisted > s.allowance) throw new Error('Workspace recovery slot capacity exceeded.');
  return released ? n : n + s.allowance - persisted;
 }, 0);
}

export function workspaceScopeBlocked(fields:WorkspaceFields & Partial<WorkspaceRecoveryFields>,target:WorkspaceRoot,workspaceId?:string) {
 const caller=(fields as WorkspaceFields & {caller?:import('./codingCallerForms.js').CallerFields}).caller;
 const checkRetired=(turnId:string)=>{const e=caller?.executions.find(e=>e.turnId===turnId);return !!e&&effectiveWorkspaceDisposition(fields,turnId)?.action!=='keep_workspace_isolated'&&callerHistoryInert(caller,e.id,fields)&&fields.writes.every(w=>w.turnId!==turnId||workspaceWriteSettled(w));};
 const within=(a:string,b:string)=>a===b||b.startsWith(a+'/');
 return fields.reservations.some(r=>r.state!=='released'&&!checkRetired(r.turnId)&&effectiveWorkspaceDisposition(fields,r.turnId)?.action!=='continue_from_verified_current_files'&&(r.workspaceId===workspaceId||fields.workspaces.some(w=>w.id===r.workspaceId&&(within(w.root.path,target.path)||within(target.path,w.root.path)||w.root.dev===target.dev&&w.root.ino===target.ino))));
}

export function workspaceScopeIsolated(fields:WorkspaceFields & Partial<WorkspaceRecoveryFields>,target:WorkspaceRoot) {
 const within=(a:string,b:string)=>a===b||b.startsWith(a+'/');
 return fields.reservations.some(r=>effectiveWorkspaceDisposition(fields,r.turnId)?.action==='keep_workspace_isolated'&&fields.workspaces.some(w=>w.id===r.workspaceId&&(within(w.root.path,target.path)||within(target.path,w.root.path)||w.root.dev===target.dev&&w.root.ino===target.ino)));
}
