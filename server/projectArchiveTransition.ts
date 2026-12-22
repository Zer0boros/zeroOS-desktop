import {projectTransitionFiles,projectIntentName,projectIndexName,withConversationSection} from './conversationSection.js';
import {nextProjectRevision} from './projects.js';
import { purgeClock } from './purgeClock.js';
import { parsePurgeIntent, replayPurge, type PurgeIntent } from './projectPurge.js';
export { commitExpiryPurge } from './projectPurge.js';
import { read, rootIdentity, durableWrite } from './lifecycleStoreIO.js';
import { sameRoot, stableIdentity } from './fsIdentity.js';
import { identityKeys, parseRootDataVolume } from '../shared/contracts/fsIdentity.js';
const validVolume=(r:object)=>{if(!('volume'in r))return true;try{parseRootDataVolume((r as {volume:unknown}).volume);return true;}catch{return false;}};
import { withProjectArchiveBoundary } from './projectArchiveBoundary.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { ProjectArchiveReview, ProjectChatKey } from '../shared/contracts/projectArchive.js';
import { PROJECT_RECOVERY_MS } from './projects.js';

const accesses = ['user', 'advanced', 'admin'] as const;

export const projectArchiveIntentFile = 'projects/archive-transition.json';
const hash = (bytes: string | null) => bytes === null ? null : createHash('sha256').update(bytes).digest('hex');
const key = (item: ProjectChatKey) => JSON.stringify([item.access, item.id]);
const encode = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
export class ProjectArchiveConflict extends Error { readonly status = 409; }
const conflict = () => new ProjectArchiveConflict('Project review changed or is unavailable. Reopen Archive and review again.');
export class ProjectArchiveDeletedMembersConflict extends ProjectArchiveConflict {
  readonly code = 'ZEROOS-PROJECT-ARCHIVE-DELETED-MEMBERS';
  constructor() {
    super('This Project still has chats in Recently Deleted. Restore those chats before archiving the Project.');
  }
}
export class ProjectDeleteDeletedMembersConflict extends ProjectArchiveConflict {
  readonly code = 'ZEROOS-PROJECT-DELETE-DELETED-MEMBERS';
  constructor() {
    super('This Project still has chats in Recently Deleted. Restore those chats before deleting the Project.');
  }
}

type Fingerprint = { file: string; before: string | null; after: string | null; version: string | null };
type ArchiveIntent = {
  schemaVersion: 1; kind: 'selective-project-archive'; id: string;
  root: { path: string; dev: number; ino: number; volume?: import("../shared/contracts/fsIdentity.js").RootDataVolume };
  projectId: string; sourceState: 'active'; token: string; at: number;
  selected: ProjectChatKey[]; unselected: ProjectChatKey[];
  files: Fingerprint[]; progress: number; state: 'in_progress' | 'completed';
};
type LifecycleIntent = {
  schemaVersion: 2; kind: 'project-delete' | 'project-restore' | 'project-unarchive'; id: string;
  root: { path: string; dev: number; ino: number; volume?: import("../shared/contracts/fsIdentity.js").RootDataVolume };
  projectId: string; sourceState: 'active' | 'archived' | 'deleted'; token: string; at: number;
  sourceArchivedAt?: number;
  selected: ProjectChatKey[]; unselected: ProjectChatKey[];
  files: Fingerprint[]; progress: number; state: 'in_progress' | 'completed';
};
type Intent = ArchiveIntent | LifecycleIntent | PurgeIntent;
type StepHook = (step: string) => Promise<void>;

function parseKeys(value: unknown): ProjectChatKey[] {
  if (!Array.isArray(value)) throw conflict();
  const seen = new Set<string>();
  return value.map(item => {
    if (!item || typeof item !== 'object' || Object.keys(item).sort().join(',') !== 'access,id'
      || !accesses.includes(item.access) || typeof item.id !== 'string' || !item.id || item.id.length > 200) throw conflict();
    const result = { access: item.access, id: item.id } as ProjectChatKey;
    if (seen.has(key(result))) throw conflict();
    seen.add(key(result)); return result;
  }).sort((a,b) => key(a).localeCompare(key(b)));
}
function exactKeys(value: object, keys: string[]) { return Object.keys(value).sort().join(',') === keys.sort().join(','); }
function parseArchiveIntent(value: unknown): ArchiveIntent {
  if (!value || typeof value !== 'object') throw new Error('Project archive intent is malformed.');
  const v = value as ArchiveIntent;
  if (!exactKeys(v, ['schemaVersion','kind','id','root','projectId','sourceState','token','at','selected','unselected','files','progress','state']) || v.schemaVersion !== 1 || v.kind !== 'selective-project-archive' || typeof v.id !== 'string' || !/^[0-9a-f-]{36}$/.test(v.id)
    || !v.root || !exactKeys(v.root,identityKeys(v.root,['path','dev','ino'])) || !validVolume(v.root) || typeof v.root.path !== 'string' || !Number.isSafeInteger(v.root.dev) || !Number.isSafeInteger(v.root.ino)
    || typeof v.projectId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(v.projectId)
    || v.sourceState !== 'active' || !/^[0-9a-f]{64}$/.test(v.token) || !Number.isSafeInteger(v.at) || v.at < 0
    || !Array.isArray(v.files) || v.files.length !== 4 || !Number.isInteger(v.progress) || v.progress < 0 || v.progress > 4
    || (v.state !== 'in_progress' && v.state !== 'completed') || (v.state === 'completed' && v.progress !== 4))
    throw new Error('Project archive intent is malformed.');
  const selected = parseKeys(v.selected), unselected = parseKeys(v.unselected);
  const selectedKeys = new Set(selected.map(key));
  if (unselected.some(item => selectedKeys.has(key(item)))) throw new Error('Project archive intent selection overlaps.');
  for (const [i,f] of v.files.entries()) if (!f || !exactKeys(f,['file','before','after','version']) || f.file !== projectTransitionFiles()[i]
    || ![f.before,f.after,f.version].every(h => h === null || typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)))
    throw new Error('Project archive intent fingerprints are malformed.');
  if (v.files[3].before === null || v.files[3].after === null || reviewToken(v.projectId,v.root,v.files.map(f=>({hash:f.before,version:f.version}))) !== v.token)
    throw new Error('Project archive intent authority is malformed.');
  return { ...v, selected, unselected };
}
function lifecycleToken(kind: LifecycleIntent['kind'], projectId: string, root: Intent['root'], identities: {hash:string|null;version:string|null}[]) {
  return hash(JSON.stringify({kind,projectId,root,identities}))!;
}
function parseLifecycleIntent(value: unknown): LifecycleIntent {
  if (!value || typeof value !== 'object') throw new Error('Project lifecycle intent is malformed.');
  const v = value as LifecycleIntent;
  if (!exactKeys(v, ['schemaVersion','kind','id','root','projectId','sourceState','token','at','selected','unselected','files','progress','state',
    ...(v.kind==='project-delete' && v.sourceState==='archived'?['sourceArchivedAt']:[])])
    || v.schemaVersion !== 2 || (v.kind !== 'project-delete' && v.kind !== 'project-restore' && v.kind !== 'project-unarchive')
    || typeof v.id !== 'string' || !/^[0-9a-f-]{36}$/.test(v.id)
    || !v.root || !exactKeys(v.root,identityKeys(v.root,['path','dev','ino'])) || !validVolume(v.root) || typeof v.root.path !== 'string'
    || !Number.isSafeInteger(v.root.dev) || !Number.isSafeInteger(v.root.ino)
    || typeof v.projectId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(v.projectId)
    || (v.kind === 'project-delete' ? v.sourceState !== 'active' && v.sourceState !== 'archived'
      : v.kind === 'project-unarchive' ? v.sourceState !== 'archived' : v.sourceState !== 'deleted')
    || typeof v.token !== 'string' || !/^[0-9a-f]{64}$/.test(v.token)
    || !Number.isSafeInteger(v.at) || v.at < 0
    || (v.kind==='project-delete' && v.sourceState==='archived'
      ? typeof v.sourceArchivedAt!=='number' || !Number.isFinite(v.sourceArchivedAt) || v.sourceArchivedAt<0
      : Object.hasOwn(v,'sourceArchivedAt'))
    || !Array.isArray(v.files) || v.files.length !== 4 || !Number.isInteger(v.progress) || v.progress < 0 || v.progress > 4
    || (v.state !== 'in_progress' && v.state !== 'completed') || (v.state === 'completed' && v.progress !== 4))
    throw new Error('Project lifecycle intent is malformed.');
  const selected = parseKeys(v.selected), unselected = parseKeys(v.unselected);
  const selectedKeys = new Set(selected.map(key));
  if (unselected.some(item => selectedKeys.has(key(item)))) throw new Error('Project lifecycle selection overlaps.');
  for (const [i,f] of v.files.entries()) if (!f || !exactKeys(f,['file','before','after','version']) || f.file !== projectTransitionFiles()[i]
    || ![f.before,f.after,f.version].every(h => h === null || typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)))
    throw new Error('Project lifecycle intent fingerprints are malformed.');
  if (v.files[3].before === null || v.files[3].after === null
    || lifecycleToken(v.kind,v.projectId,v.root,v.files.map(f=>({hash:f.before,version:f.version}))) !== v.token)
    throw new Error('Project lifecycle intent authority is malformed.');
  return {...v,selected,unselected};
}
async function intentAt(root: string) {
  const bytes = await read(root, projectIntentName());
  if (bytes === null) return undefined;
  const parsed = JSON.parse(bytes) as { schemaVersion?: unknown };
  return parsed.schemaVersion === 3 ? parsePurgeIntent(parsed) : parsed.schemaVersion === 2 ? parseLifecycleIntent(parsed) : parseArchiveIntent(parsed);
}
export async function assertProjectArchiveSettled(root: string) {
 for(const section of ['zeroos','zer0'] as const)await withConversationSection(section,async()=>{
  const intent=await intentAt(root);if(intent&&intent.state!=='completed')throw new Error('Project archive is incomplete. Restart zeroOS to recover before continuing.');
 });
}
function reviewToken(projectId: string, root: Intent['root'], identities: {hash:string|null;version:string|null}[]) { return hash(JSON.stringify({ projectId, root, identities }))!; }
async function snapshot(root: string, projectId: string) {
  const identity = stableIdentity(await rootIdentity(root));
  const bytes = await Promise.all(projectTransitionFiles().map(file => read(root,file)));
  if (bytes[3] === null) throw conflict();
  const { parseProjectsStore } = await import('./projects.js');
  const { parseStoredWorkspace } = await import('./conversations.js');
  const { effectiveConversationState } = await import('./conversationLifecycle.js');
  const projects = parseProjectsStore(JSON.parse(bytes[3]));
  const project = projects.projects.find(p => p.id === projectId);
  if (!project || project.state !== 'active') throw conflict();
  const members: ProjectArchiveReview['members'] = [];
  const revisions: ProjectArchiveReview['revisions'] = { user: 0, advanced: 0, admin: 0 };
  let hasDeletedMember = false;
  for (const [i,access] of accesses.entries()) {
    if (bytes[i] === null) continue;
    const workspace = parseStoredWorkspace(access,JSON.parse(bytes[i]!));
    revisions[access] = workspace.revision;
    for (const chat of workspace.conversations.filter(c => c.projectId === projectId)) {
      if(chat.codingProjectRef||chat.messages.some(m=>m.workRef))throw new ProjectArchiveConflict('Coding-linked chats require coordinated Coding lifecycle eligibility; this Project writer is not adapted.');
      if(chat.archiveCause?.kind==='member')continue;
      const state = effectiveConversationState(chat,projects.projects);
      if (state === 'deleted') { hasDeletedMember = true; continue; }
      if (state !== 'active') throw conflict();
      members.push({ access, id: chat.id, title: chat.title });
    }
  }
  if (hasDeletedMember) throw new ProjectArchiveDeletedMembersConflict();
  const versions = await Promise.all(projectTransitionFiles().map(async (file,i) => {
    if (bytes[i] === null) return null;
    const info = await fs.stat(path.join(root,file),{bigint:true});
    return hash(JSON.stringify([info.dev,info.ino,info.mtimeNs,info.ctimeNs,info.size].map(String)));
  }));
  return { bytes, project, members, revisions, versions, token: reviewToken(projectId,identity,bytes.map((b,i)=>({hash:hash(b),version:versions[i]}))) };
}
export async function reviewProjectArchive(root: string, projectId: string): Promise<ProjectArchiveReview> {
  return withProjectArchiveBoundary(async () => {
    await assertProjectArchiveSettled(root);
    const source = await snapshot(root,projectId);
    return { project: source.project, token: source.token, revisions: source.revisions, members: source.members };
  });
}
async function targetBytes(intent: Pick<ArchiveIntent,'projectId'|'at'|'selected'|'unselected'>, index: number, source: string | null): Promise<string | null> {
  if (source === null) return null;
  const { parseProjectsStore } = await import('./projects.js');
  const { parseStoredWorkspace } = await import('./conversations.js');
  const raw = JSON.parse(source);
  if (index === 3) {
    const parsed = parseProjectsStore(raw);
    const project = parsed.projects.find(p => p.id === intent.projectId);
    if (!project || project.state !== 'active') throw conflict();
    const target = { ...raw, ...nextProjectRevision(parsed), schemaVersion: Math.max(raw.schemaVersion,2), savedAt: intent.at, projects: parsed.projects.map(p => p.id === intent.projectId
      ? { ...p, state: 'archived', archivedAt: intent.at, updatedAt: intent.at } : p) };
    parseProjectsStore(target); return encode(target);
  }
  const access = accesses[index];
  const ids = new Set(intent.unselected.filter(c => c.access === access).map(c => c.id));
  const selected = new Set(intent.selected.filter(c => c.access === access).map(c => c.id));
  const hasExplicitSelected = parsedSelected(source,access,selected);
  if (!ids.size && !hasExplicitSelected) return source;
  const workspace = parseStoredWorkspace(access,raw);
  if (workspace.revision === Number.MAX_SAFE_INTEGER) throw new Error('Workspace revision exhausted.');
  const found = new Set<string>();
  const target = { ...raw, revision: workspace.revision + 1, savedAt: intent.at,
    conversations: raw.conversations.map((chat: {id:string;projectId?:string;state?:string}) => {
      if (selected.has(chat.id) && chat.state==='active') {
        if (chat.projectId!==intent.projectId) throw conflict();
        return {...chat,state:'archived',archivedAt:intent.at,archiveCause:{kind:'project',projectId:intent.projectId}};
      }
      if (!ids.has(chat.id)) return chat;
      if (chat.projectId !== intent.projectId) throw conflict();
      found.add(chat.id);
      const { projectId: _projectId, ...detached } = chat; return detached;
    }) };
  if (found.size !== ids.size) throw conflict();
  parseStoredWorkspace(access,target); return encode(target);
}
function parsedSelected(source: string, access: typeof accesses[number], selected: Set<string>) {
  if (!selected.size) return false;
  const {conversations}=JSON.parse(source) as {conversations:{id:string;state?:string}[]};
  void access;
  return conversations.some(c=>selected.has(c.id)&&c.state==='active');
}
async function replay(root: string, intent: ArchiveIntent, afterStep?: StepHook) {
  if (!sameRoot(intent.root, await rootIdentity(root))) throw new Error('Project archive root identity changed.');
  const { parseStoredWorkspace } = await import('./conversations.js');
  // Validate the whole durable frontier before any resumed write, including unchanged stores.
  for (const [i,file] of intent.files.entries()) {
    const bytes = await read(root,file.file), digest = hash(bytes);
    if (i < intent.progress ? digest !== file.after : digest !== file.before && digest !== file.after)
      throw new Error('Project archive recovery cannot establish canonical authority.');
    if (i < 3) {
      const access = accesses[i];
      const selected = intent.selected.filter(c=>c.access===access).map(c=>c.id);
      const unselected = intent.unselected.filter(c=>c.access===access).map(c=>c.id);
      const workspace = bytes === null ? undefined : parseStoredWorkspace(access,JSON.parse(bytes));
      const members = workspace?.conversations.filter(c=>c.projectId===intent.projectId&&c.archiveCause?.kind!=='member') ?? [];
      const isAfter = digest === file.after && file.after !== file.before;
      const expected = isAfter ? selected : [...selected,...unselected];
      if (JSON.stringify(members.map(c=>c.id).sort()) !== JSON.stringify([...expected].sort())
        || members.some(c=>c.state!==undefined && (isAfter ? c.state!=='archived' : c.state!=='active'))
        || isAfter && unselected.some(id=>!workspace?.conversations.some(c=>c.id===id&&!c.projectId&&(c.state===undefined||c.state==='active'))))
        throw new Error('Project archive recovery membership proof failed.');
    }
  }
  for (let i=intent.progress; i<4; i++) {
    const file = intent.files[i]; const source = await read(root,file.file);
    if (hash(source) !== file.after) {
      if (hash(source) !== file.before) throw conflict();
      const target = await targetBytes(intent,i,source);
      if (target === null || hash(target) !== file.after) throw new Error('Project archive target proof failed.');
      await durableWrite(root,file.file,target);
      await afterStep?.(`write:${i}`);
    }
    intent.progress = i+1;
    await durableWrite(root,projectIntentName(),encode(intent));
    await afterStep?.(`progress:${i}`);
  }
  intent.state = 'completed';
  await durableWrite(root,projectIntentName(),encode(intent));
  await afterStep?.('completed');
}
/** Caller owns closed/drained ordinary admission and a pinned data-root lease. */
export async function commitProjectArchive(root: string, projectId: string, token: unknown, selection: unknown, afterStep?: StepHook) {
  return withProjectArchiveBoundary(async () => {
    const { parseProjectsStore } = await import('./projects.js');
    const selected = parseKeys(selection);
    const prior = await intentAt(root);
    if (prior && prior.state !== 'completed') throw new Error('Project archive is incomplete. Restart zeroOS to recover before continuing.');
    if (prior?.kind === 'selective-project-archive' && prior.token === token && prior.projectId === projectId && JSON.stringify(prior.selected) === JSON.stringify(selected)) {
      if (!sameRoot(prior.root, await rootIdentity(root))) throw conflict();
      if (!(await Promise.all(prior.files.map(async f => hash(await read(root,f.file)) === f.after))).every(Boolean)) throw conflict();
      return parseProjectsStore(JSON.parse((await read(root,`projects/${projectIndexName()}`))!)).projects.find(p=>p.id===projectId)!;
    }
    const source = await snapshot(root,projectId).catch(error => {
      if (error instanceof ProjectArchiveDeletedMembersConflict) throw conflict();
      throw error;
    });
    if (typeof token !== 'string' || source.token !== token) throw conflict();
    const members = new Set(source.members.map(key));
    if (selected.some(item => !members.has(key(item)))) throw conflict();
    const selectedSet = new Set(selected.map(key));
    const unselected = source.members.filter(item => !selectedSet.has(key(item))).map(({access,id})=>({access,id}));
    const intent: ArchiveIntent = {schemaVersion:1,kind:'selective-project-archive',id:randomUUID(), root:stableIdentity(await rootIdentity(root)),
      projectId,sourceState:'active',token,at:Date.now(),selected,unselected,files:[],progress:0,state:'in_progress'};
    intent.files = await Promise.all(projectTransitionFiles().map(async (file,i)=>({file,before:hash(source.bytes[i]),after:hash(await targetBytes(intent,i,source.bytes[i])),version:source.versions[i]})));
    parseArchiveIntent(intent);
    await durableWrite(root,projectIntentName(),encode(intent));
    await afterStep?.('intent');
    await replay(root,intent,afterStep);
    return parseProjectsStore(JSON.parse((await read(root,`projects/${projectIndexName()}`))!)).projects.find(p=>p.id===projectId)!;
  });
}
/** Supervisor invokes only after admission drains and before integrity/READY. */
export async function recoverProjectArchive(root: string, afterStep?: StepHook) {
 return withProjectArchiveBoundary(async()=>{
  for(const section of ['zeroos','zer0'] as const)await withConversationSection(section,async()=>{
   const intent=await intentAt(root);if(!intent||intent.state==='completed')return;
   if(intent.kind==='expiry-purge')await replayPurge(root,intent,afterStep);
   else if(intent.kind==='selective-project-archive')await replay(root,intent,afterStep);
   else await replayLifecycle(root,intent,afterStep);
  });
 });
}

async function lifecycleSnapshot(root: string, projectId: string, kind: LifecycleIntent['kind']) {
  const identity = stableIdentity(await rootIdentity(root));
  const bytes = await Promise.all(projectTransitionFiles().map(file => read(root,file)));
  if (bytes[3] === null) throw conflict();
  const { parseProjectsStore } = await import('./projects.js');
  const { parseStoredWorkspace } = await import('./conversations.js');
  const { effectiveConversationState } = await import('./conversationLifecycle.js');
  const parsed = parseProjectsStore(JSON.parse(bytes[3]));
  const project = parsed.projects.find(p=>p.id===projectId);
  if (!project || (kind === 'project-delete' ? project.state === 'deleted'
    : kind === 'project-unarchive' ? project.state !== 'archived' : project.state !== 'deleted')) throw conflict();
  if (kind === 'project-restore' && (!Number.isSafeInteger(project.purgeAfter) || (await purgeClock.requireTime(root)) >= project.purgeAfter!))
    throw new ProjectArchiveConflict('Recovery deadline passed; pending permanent deletion.');
  const members: ProjectArchiveReview['members'] = [];
  const revisions: ProjectArchiveReview['revisions'] = {user:0,advanced:0,admin:0};
  let hasDeletedMember = false;
  for (const [i,access] of accesses.entries()) {
    if (bytes[i] === null) continue;
    const workspace = parseStoredWorkspace(access,JSON.parse(bytes[i]!));
    revisions[access] = workspace.revision;
    for (const chat of workspace.conversations.filter(c=>c.projectId===projectId)) {
      if(chat.codingProjectRef||chat.messages.some(m=>m.workRef))throw new ProjectArchiveConflict('Coding-linked chats require coordinated Coding lifecycle eligibility; this Project writer is not adapted.');
      if(chat.archiveCause?.kind==='member'){if(kind==='project-delete')throw new ProjectArchiveConflict('Restore or explicitly detach independently archived members before Project deletion.');continue;}
      const state = effectiveConversationState(chat,parsed.projects);
      if (kind === 'project-delete' && state === 'deleted') { hasDeletedMember = true; continue; }
      if (kind === 'project-delete' && state !== project.state) throw conflict();
      if (kind === 'project-restore' && state !== 'deleted') throw conflict();
      if (kind === 'project-unarchive' && state !== 'archived') throw conflict();
      members.push({access,id:chat.id,title:chat.title});
    }
  }
  if (hasDeletedMember) throw new ProjectDeleteDeletedMembersConflict();
  if (kind === 'project-restore') {
    const actual = new Set(members.map(key));
    const pending = project.deletionReceipt?.members.filter(m=>m.disposition==='pending') ?? [];
    const expected = new Set(pending.map(key));
    if (pending.some(m=>!actual.has(key(m)))) throw new ProjectArchiveConflict('Deleted Project has unavailable chats; review their recovery before Restore.');
    if (actual.size!==expected.size || members.some(m=>!expected.has(key(m))))
      throw new ProjectArchiveConflict('Deleted Project membership differs from its deletion receipt. Recovery requires review.');
  }
  const versions = await Promise.all(projectTransitionFiles().map(async (file,i)=> {
    if (bytes[i] === null) return null;
    const info = await fs.stat(path.join(root,file),{bigint:true});
    return hash(JSON.stringify([info.dev,info.ino,info.mtimeNs,info.ctimeNs,info.size].map(String)));
  }));
  return {bytes,project,members,revisions,versions,token:lifecycleToken(kind,projectId,identity,bytes.map((b,i)=>({hash:hash(b),version:versions[i]})))};
}

export async function reviewProjectLifecycle(root: string, projectId: string, kind: LifecycleIntent['kind']): Promise<ProjectArchiveReview> {
  return withProjectArchiveBoundary(async()=> {
    await assertProjectArchiveSettled(root);
    const source = await lifecycleSnapshot(root,projectId,kind);
    return {project:source.project,token:source.token,revisions:source.revisions,members:source.members};
  });
}

async function lifecycleTargetBytes(intent: LifecycleIntent, index: number, source: string|null): Promise<string|null> {
  if (source === null) return null;
  const { parseProjectsStore } = await import('./projects.js');
  const { parseStoredWorkspace } = await import('./conversations.js');
  const raw = JSON.parse(source);
  if (index === 3) {
    const parsed = parseProjectsStore(raw);
    const project = parsed.projects.find(p=>p.id===intent.projectId);
    if (!project || project.state !== intent.sourceState) throw conflict();
    let changed;
    if (intent.kind === 'project-delete') {
      const {archivedAt: _archivedAt, ...stable} = project;
      changed = {...stable,state:'deleted',deletedAt:intent.at,purgeAfter:intent.at+PROJECT_RECOVERY_MS,
        beforeDeleteState:project.state,
        ...(project.state==='archived'?{beforeDeleteArchivedAt:project.archivedAt}:{}),
        deletionReceipt:{members:intent.selected.map(item=>({...item,disposition:'pending'}))}};
    } else if (intent.kind === 'project-restore') {
      const {deletedAt:_deletedAt,purgeAfter:_purgeAfter,beforeDeleteState:_beforeDeleteState,
        beforeDeleteArchivedAt:_beforeDeleteArchivedAt,deletionReceipt:_receipt,...stable} = project;
      changed = {...stable,state:project.beforeDeleteState,
        ...(project.beforeDeleteState==='archived'?{archivedAt:project.beforeDeleteArchivedAt}:{}),updatedAt:intent.at};
    } else {
      const {archivedAt:_archivedAt,...stable}=project;
      changed={...stable,state:'active',updatedAt:intent.at};
    }
    const target = {...raw,...nextProjectRevision(parsed),schemaVersion:Math.max(raw.schemaVersion,3),savedAt:intent.at,
      projects:parsed.projects.map(p=>p.id===intent.projectId?changed:p)};
    parseProjectsStore(target);return encode(target);
  }
  const access = accesses[index];
  const selected = new Set(intent.selected.filter(c=>c.access===access).map(c=>c.id));
  const unselected = new Set(intent.unselected.filter(c=>c.access===access).map(c=>c.id));
  if (!selected.size && (intent.kind!=='project-delete' || !unselected.size)) return source;
  const workspace = parseStoredWorkspace(access,raw);
  if (workspace.revision===Number.MAX_SAFE_INTEGER) throw new Error('Workspace revision exhausted.');
  const found = new Set<string>();
  const target = {...raw,schemaVersion:Math.max(3,workspace.schemaVersion),revision:workspace.revision+1,savedAt:intent.at,
    conversations:raw.conversations.map((chat: Record<string,unknown>)=> {
      if (!selected.has(chat.id as string) && !unselected.has(chat.id as string)) return chat;
      if (chat.projectId!==intent.projectId) throw conflict();
      found.add(chat.id as string);
      if (intent.kind==='project-delete') {
        const {state:_state,archivedAt:_archivedAt,archiveCause:_archiveCause,projectId:_projectId,...stable} = chat;
        if (selected.has(chat.id as string)) return {...stable,projectId:intent.projectId,state:'deleted',deletedAt:intent.at,
          purgeAfter:intent.at+PROJECT_RECOVERY_MS,beforeDeleteState:intent.sourceState,
          ...(intent.sourceState==='archived'?{beforeDeleteArchivedAt:chat.archivedAt??intent.sourceArchivedAt,
            beforeDeleteArchiveCause:chat.archiveCause??{kind:'project',projectId:intent.projectId}}:{})};
        return {...stable,state:'active'};
      }
      if (intent.kind==='project-unarchive') {
        if (!selected.has(chat.id as string) || chat.state===undefined) return chat;
        if (chat.state!=='archived') throw conflict();
        const {archivedAt:_archivedAt,archiveCause:_archiveCause,...stable}=chat;
        return {...stable,state:'active'};
      }
      if (!selected.has(chat.id as string) || chat.state!=='deleted') return chat;
      const {deletedAt:_deletedAt,purgeAfter:_purgeAfter,beforeDeleteState:_beforeDeleteState,
        beforeDeleteArchivedAt:_beforeDeleteArchivedAt,beforeDeleteArchiveCause:_beforeDeleteArchiveCause,...stable} = chat;
      return {...stable,state:chat.beforeDeleteState,
        ...(chat.beforeDeleteState==='archived'?{archivedAt:chat.beforeDeleteArchivedAt,archiveCause:chat.beforeDeleteArchiveCause}:{})};
    })};
  if (found.size!==selected.size+unselected.size) throw conflict();
  parseStoredWorkspace(access,target);return encode(target);
}

async function replayLifecycle(root: string, intent: LifecycleIntent, afterStep?: StepHook) {
  if (!sameRoot(intent.root, await rootIdentity(root))) throw new Error('Project lifecycle root identity changed.');
  const {parseStoredWorkspace} = await import('./conversations.js');
  const {parseProjectsStore} = await import('./projects.js');
  for (const [i,file] of intent.files.entries()) {
    const bytes = await read(root,file.file), digest = hash(bytes);
    if (i<intent.progress ? digest!==file.after : digest!==file.before && digest!==file.after)
      throw new Error('Project lifecycle recovery cannot establish canonical authority.');
    if (bytes!==null) {
      if (i===3) parseProjectsStore(JSON.parse(bytes));
      else {
        const workspace = parseStoredWorkspace(accesses[i],JSON.parse(bytes));
        const after = digest===file.after && file.after!==file.before;
        for (const member of intent.selected.filter(c=>c.access===accesses[i])) {
          const chat=workspace.conversations.find(c=>c.id===member.id&&c.projectId===intent.projectId);
          if (!chat || after && (intent.kind==='project-delete' ? chat.state!=='deleted'
            : intent.kind==='project-restore' ? chat.state==='deleted' : chat.state==='archived'))
            throw new Error('Project lifecycle recovery membership proof failed.');
        }
      }
    }
  }
  for (let i=intent.progress;i<4;i++) {
    const file=intent.files[i],source=await read(root,file.file);
    if (hash(source)!==file.after) {
      if (hash(source)!==file.before) throw conflict();
      const target=await lifecycleTargetBytes(intent,i,source);
      if (target===null || hash(target)!==file.after) throw new Error('Project lifecycle target proof failed.');
      await durableWrite(root,file.file,target);
      await afterStep?.(`write:${i}`);
    }
    intent.progress=i+1;
    await durableWrite(root,projectIntentName(),encode(intent));
    await afterStep?.(`progress:${i}`);
  }
  intent.state='completed';
  await durableWrite(root,projectIntentName(),encode(intent));
  await afterStep?.('completed');
}

/** Caller owns closed/drained ordinary admission and a pinned data-root lease. */
export async function commitProjectLifecycle(root: string, projectId: string, kind: LifecycleIntent['kind'], token: unknown,
  selection: unknown, afterStep?: StepHook) {
  return withProjectArchiveBoundary(async()=> {
    const {parseProjectsStore}=await import('./projects.js');
    const selected=parseKeys(selection);
    const prior=await intentAt(root);
    if (prior && prior.state!=='completed') throw new Error('Project lifecycle is incomplete. Restart zeroOS to recover before continuing.');
    if (prior?.kind===kind && prior.token===token && prior.projectId===projectId
      && JSON.stringify(prior.selected)===JSON.stringify(selected)) {
      if (!sameRoot(prior.root, await rootIdentity(root))
        || !(await Promise.all(prior.files.map(async f=>hash(await read(root,f.file))===f.after))).every(Boolean)) throw conflict();
      return parseProjectsStore(JSON.parse((await read(root,`projects/${projectIndexName()}`))!)).projects.find(p=>p.id===projectId)!;
    }
    const source=await lifecycleSnapshot(root,projectId,kind).catch(error=> {
      if (kind==='project-delete' && error instanceof ProjectDeleteDeletedMembersConflict) throw conflict();
      throw error;
    });
    if (typeof token!=='string' || source.token!==token) throw conflict();
    const members=new Set(source.members.map(key));
    if (selected.some(item=>!members.has(key(item)))) throw conflict();
    if (kind==='project-unarchive' && selected.length!==members.size) throw conflict();
    const selectedSet=new Set(selected.map(key));
    const unselected=source.members.filter(item=>!selectedSet.has(key(item))).map(({access,id})=>({access,id}));
    const intent:LifecycleIntent={schemaVersion:2,kind,id:randomUUID(),root:stableIdentity(await rootIdentity(root)),projectId,
      sourceState:source.project.state,token,at:Date.now(),
      ...(kind==='project-delete' && source.project.state==='archived'?{sourceArchivedAt:source.project.archivedAt}:{}),
      selected,unselected,files:[],progress:0,state:'in_progress'};
    intent.files=await Promise.all(projectTransitionFiles().map(async(file,i)=>({file,before:hash(source.bytes[i]),
      after:hash(await lifecycleTargetBytes(intent,i,source.bytes[i])),version:source.versions[i]})));
    parseLifecycleIntent(intent);
    await durableWrite(root,projectIntentName(),encode(intent));
    await afterStep?.('intent');
    await replayLifecycle(root,intent,afterStep);
    return parseProjectsStore(JSON.parse((await read(root,`projects/${projectIndexName()}`))!)).projects.find(p=>p.id===projectId)!;
  });
}
