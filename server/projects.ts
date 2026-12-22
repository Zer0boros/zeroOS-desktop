import {projectIndexName,currentConversationSection,withConversationSection} from './conversationSection.js';
import fs from "node:fs/promises";
import {constants,lstatSync,realpathSync} from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";

import { readConfig } from "./config.js";
import { withProjectArchiveBoundary } from "./projectArchiveBoundary.js";

export type ProjectSourceLink = {id:string;codingProjectId:string;label:string};
export type ProjectRecord = {
  /** Internal read projection only; never persisted or accepted as input authority. */
  experience?: 'zeroos'|'zer0';
  sourceLinks?: ProjectSourceLink[];
  primarySourceId?: string|null;
  id: string;
  name: string;
  note: string;
  updatedAt: number;
  chats: number;
  files: number;
  memory: number;
  agents: number;
  tasks: number;
  state: "active" | "archived" | "deleted";
  archivedAt?: number;
  deletedAt?: number;
  purgeAfter?: number;
  beforeDeleteState?: "active" | "archived";
  beforeDeleteArchivedAt?: number;
  deletionReceipt?: { members: { access: "user" | "advanced" | "admin"; id: string; disposition: "pending" | "recovered" | "purged" }[] };
};

type ProjectStore = {
  schemaVersion: 1 | 2 | 3 | 4 | 5;
  codingSplitVersion?:1;
  codingLegacySha256?:string;
  revision?: number;
  projects: ProjectRecord[];
  savedAt: number;
};

const SCHEMA_VERSION = 3 as const;
export const PROJECT_RECOVERY_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_PROJECTS = 1_000;
const MAX_NAME = 240;
const MAX_NOTE = 2_000;
const MAX_COUNT = 1_000_000;

const emptyStore = (): ProjectStore => ({
  schemaVersion: SCHEMA_VERSION,
  projects: [],
  savedAt: Date.now(),
});

function text(value: unknown, field: string, max: number, allowEmpty = false): string {
  if (typeof value !== "string") throw new Error(`Project ${field} must be text.`);
  const result = value.trim();
  if (!allowEmpty && !result) throw new Error(`Project ${field} cannot be empty.`);
  if (result.length > max || /[\x00-\x1f]/.test(result)) throw new Error(`Project ${field} is invalid.`);
  return result;
}

function count(value: unknown, field: string): number {
  if (!Number.isInteger(value) || Number(value) < 0 || Number(value) > MAX_COUNT) {
    throw new Error(`Project ${field} must be a non-negative integer.`);
  }
  return Number(value);
}

function projectId(value: unknown): string {
  const id = text(value, "id", 120);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) throw new Error("Project id is invalid.");
  return id;
}

export class ProjectStateConflict extends Error {
  readonly status = 409;
  readonly code = "PROJECT_ARCHIVED";
}

function cleanProject(value: unknown, schemaVersion: 1 | 2 | 3 | 4 | 5): ProjectRecord {
  if (!value || typeof value !== "object") throw new Error("Project record is invalid.");
  const item = value as Record<string, unknown>;
  if (typeof item.updatedAt !== "number" || !Number.isFinite(item.updatedAt) || item.updatedAt < 0) {
    throw new Error("Project updatedAt is invalid.");
  }
  if (schemaVersion === 1 && (Object.hasOwn(item, "state") || Object.hasOwn(item, "archivedAt"))) {
    throw new Error("Legacy Project archive state is invalid.");
  }
  if (schemaVersion !== 1 && item.state !== "active" && item.state !== "archived" && !(schemaVersion >= 3 && item.state === "deleted")) {
    throw new Error("Project state is invalid.");
  }
  if (schemaVersion !== 1 && (item.state === "archived"
    ? typeof item.archivedAt !== "number" || !Number.isFinite(item.archivedAt) || item.archivedAt < 0
    : Object.hasOwn(item, "archivedAt"))) {
    throw new Error("Project archivedAt is invalid.");
  }
  const deletionKeys = ["deletedAt", "purgeAfter", "beforeDeleteState", "beforeDeleteArchivedAt", "deletionReceipt"];
  if (item.state !== "deleted" && deletionKeys.some(key => Object.hasOwn(item, key))) throw new Error("Project deletion metadata is invalid.");
  if (item.state === "deleted") {
    if (schemaVersion < 3 || !Number.isSafeInteger(item.deletedAt) || Number(item.deletedAt) < 0
      || !Number.isSafeInteger(item.purgeAfter) || Number(item.purgeAfter) !== Number(item.deletedAt) + PROJECT_RECOVERY_MS
      || (item.beforeDeleteState !== "active" && item.beforeDeleteState !== "archived")
      || (item.beforeDeleteState === "archived"
        ? typeof item.beforeDeleteArchivedAt !== "number" || !Number.isFinite(item.beforeDeleteArchivedAt) || item.beforeDeleteArchivedAt < 0
        : Object.hasOwn(item, "beforeDeleteArchivedAt"))) throw new Error("Project deletion deadline or prior state is invalid.");
    const receipt = item.deletionReceipt as Record<string, unknown> | undefined;
    if (!receipt || typeof receipt !== "object" || Object.keys(receipt).join(",") !== "members" || !Array.isArray(receipt.members))
      throw new Error("Project deletion receipt is invalid.");
    const seen = new Set<string>();
    for (const member of receipt.members as unknown[]) {
      if (!member || typeof member !== "object") throw new Error("Project deletion receipt member is invalid.");
      const row = member as Record<string, unknown>;
      if (Object.keys(row).sort().join(",") !== "access,disposition,id" || !["user", "advanced", "admin"].includes(String(row.access))
        || typeof row.id !== "string" || !row.id || row.id.length > 200 || !["pending", "recovered", "purged"].includes(String(row.disposition)))
        throw new Error("Project deletion receipt member is invalid.");
      const key = `${row.access}:${row.id}`;
      if (seen.has(key)) throw new Error("Project deletion receipt repeats a member.");
      seen.add(key);
    }
  }
  const sources = parseProjectSources(item,schemaVersion);
  return {
    ...sources,
    id: projectId(item.id),
    name: text(item.name, "name", MAX_NAME),
    note: text(item.note, "note", MAX_NOTE, true),
    updatedAt: item.updatedAt,
    chats: count(item.chats, "chats"),
    files: count(item.files, "files"),
    memory: count(item.memory, "memory"),
    agents: count(item.agents, "agents"),
    tasks: count(item.tasks, "tasks"),
    state: schemaVersion === 1 ? "active" : item.state as ProjectRecord["state"],
    ...(schemaVersion !== 1 && item.state === "archived" ? { archivedAt: item.archivedAt as number } : {}),
    ...(schemaVersion >= 3 && item.state === "deleted" ? {
      deletedAt: item.deletedAt as number, purgeAfter: item.purgeAfter as number,
      beforeDeleteState: item.beforeDeleteState as "active" | "archived",
      ...(item.beforeDeleteState === "archived" ? { beforeDeleteArchivedAt: item.beforeDeleteArchivedAt as number } : {}),
      deletionReceipt: structuredClone(item.deletionReceipt) as ProjectRecord["deletionReceipt"],
    } : {}),
  };
}

function cleanStore(value: unknown): ProjectStore {
  if (!value || typeof value !== "object") throw new Error("Project store is invalid.");
  const item = value as Record<string, unknown>;
  if ((item.schemaVersion !== 1 && item.schemaVersion !== 2 && item.schemaVersion !== 3 && item.schemaVersion !== 4 && item.schemaVersion !== 5) || !Array.isArray(item.projects)) {
    throw new Error("Project store schema is unsupported.");
  }
  if (item.projects.length > MAX_PROJECTS) throw new Error(`Project store exceeds ${MAX_PROJECTS} records.`);
  const schemaVersion = item.schemaVersion as 1 | 2 | 3 | 4 | 5;
  if(schemaVersion>=4&&(Object.keys(item).sort().join(',')!==(schemaVersion===5?'codingLegacySha256,codingSplitVersion,projects,revision,savedAt,schemaVersion':'projects,revision,savedAt,schemaVersion')||!Number.isSafeInteger(item.revision)||Number(item.revision)<0))throw new Error('Project revision/envelope invalid.');
  if(schemaVersion===5&&(item.codingSplitVersion!==1||typeof item.codingLegacySha256!=='string'||!/^[a-f0-9]{64}$/.test(item.codingLegacySha256)))throw Error('Invalid Project section selection.');
  const projects = item.projects.map(value => cleanProject(value, schemaVersion));
  const ids = new Set<string>();
  for (const project of projects) {
    if (ids.has(project.id)) throw new Error("Project ids must be unique.");
    ids.add(project.id);
  }
  return {
    schemaVersion,
    ...(schemaVersion>=4?{revision:item.revision as number}:{}),
    ...(schemaVersion===5?{codingSplitVersion:1 as const,codingLegacySha256:item.codingLegacySha256 as string}:{}),
    projects,
    savedAt: typeof item.savedAt === "number" && Number.isFinite(item.savedAt) ? item.savedAt : Date.now(),
  };
}

function parseProjectSources(item:Record<string,unknown>,version:number):Pick<ProjectRecord,'sourceLinks'|'primarySourceId'>{
 if(version<4){if(Object.hasOwn(item,'sourceLinks')||Object.hasOwn(item,'primarySourceId'))throw new Error('Forward Project sources require v4.');return {};}
 if(!Array.isArray(item.sourceLinks)||item.sourceLinks.length>8)throw new Error('Project sources require at most 8 links.');
 const sourceLinks=item.sourceLinks.map(raw=>{if(!raw||typeof raw!=='object'||Object.keys(raw).sort().join(',')!=='codingProjectId,id,label')throw new Error('Project source fields invalid.');const r=raw as Record<string,unknown>;return {id:projectId(r.id),codingProjectId:projectId(r.codingProjectId),label:text(r.label,'source label',240)};});
 if(new Set(sourceLinks.map(s=>s.id)).size!==sourceLinks.length||new Set(sourceLinks.map(s=>s.codingProjectId)).size!==sourceLinks.length||item.primarySourceId!==null&&!sourceLinks.some(s=>s.id===item.primarySourceId))throw new Error('Project source identity/primary invalid.');
 return {sourceLinks,primarySourceId:item.primarySourceId as string|null};
}
function checkRevision(store:ProjectStore,expected:unknown){if(expected!==undefined&&(!Number.isSafeInteger(expected)||expected!==(store.revision??0)))throw new ProjectStateConflict('Project revision changed. Refresh before changing sources.');}
function nextStore(store:ProjectStore,forward=false):ProjectStore{
 if(store.schemaVersion<4&&!forward)return {...store,schemaVersion:3};
 if(store.revision===Number.MAX_SAFE_INTEGER)throw new Error('Project revision exhausted.');
 return {...store,schemaVersion:store.schemaVersion===5?5:4,revision:(store.revision??0)+1,projects:store.projects.map(p=>({...p,sourceLinks:p.sourceLinks??[],primarySourceId:p.primarySourceId??null}))};
}

async function atomicWrite(file: string, store: ProjectStore, validate?:()=>void): Promise<void> {
  const temp = `${file}.tmp-${process.pid}-${validate ? randomUUID() : Date.now()}`;
  const payload = `${JSON.stringify({ ...store, savedAt: Date.now() }, null, 2)}\n`;
  let promoted = false, created = false;
  try {
    validate?.();
    const handle = await fs.open(temp, validate ? constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW : "w", 0o600);
    created = true;
    try {
      await handle.writeFile(payload, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    cleanStore(JSON.parse(await fs.readFile(temp, "utf8")) as unknown);
    validate?.();
    await fs.rename(temp, file);
    promoted = true;
  } finally {
    if (!promoted && (!validate || created)) {
      // Never clean through a lost binding; unowned temp names are not ours to remove.
      let canClean = true;
      try { validate?.(); } catch { canClean = false; }
      if (canClean) await fs.rm(temp, { force: true }).catch(() => undefined);
    }
  }
}

type ProjectOptions={fileName?:(directory:string)=>string|Promise<string>;check?:()=>void;strict?:boolean;checkNewSource?:(root:string,projectId:string)=>Promise<void>;serialize?:<T>(work:()=>Promise<T>)=>Promise<T>};
export function createProjectsService(resolveRoot: () => Promise<string>,options:ProjectOptions={}) {
  const fileName=(directory:string)=>options.fileName?.(directory)??'index.json';
  let queue: Promise<void> = Promise.resolve();
  let persistenceFailure: Error | undefined;

  async function directory(): Promise<string> {
    const root = path.join(await resolveRoot(), "projects");
    options.check?.();
    if(!options.strict)await fs.mkdir(root, { recursive: true, mode: 0o700 });
    if ((await fs.lstat(root)).isSymbolicLink()) throw new Error("Projects directory must not be a symbolic link.");
    if(options.strict&&(realpathSync(root)!==root||!lstatSync(root).isDirectory()))throw Error('Project storage unavailable.');
    return root;
  }

  async function read(root: string): Promise<{ exists: boolean; store: ProjectStore;validate?:()=>void }> {
    try {
      if(options.strict){
        options.check?.();const file=path.join(root,await fileName(root)),dir=lstatSync(root);
        const h=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
        try{
          const stat=await h.stat();if(!stat.isFile()||stat.nlink!==1||stat.size>8*1024*1024)throw Error('Project store unavailable.');
          const bytes=await h.readFile('utf8'),store=cleanStore(JSON.parse(bytes));
          if(store.schemaVersion!==4)throw Error('Personal Project revision required.');
          if(store.projects.some(p=>p.state!=='active'||p.sourceLinks?.length||p.primarySourceId||p.files||p.memory||p.agents||p.tasks))throw Error('Unsupported Personal Project state.');
          const validate=()=>{options.check?.();const d=lstatSync(root),f=lstatSync(file);
            if(!d.isDirectory()||d.isSymbolicLink()||realpathSync(root)!==root||d.dev!==dir.dev||d.ino!==dir.ino||!f.isFile()||f.isSymbolicLink()||f.nlink!==1||f.dev!==stat.dev||f.ino!==stat.ino||f.size!==stat.size||f.mtimeMs!==stat.mtimeMs)throw Error('Project storage changed.');};
          validate();return {exists:true,store,validate};
        }finally{await h.close();options.check?.();}
      }
      return { exists: true, store: cleanStore(JSON.parse(await fs.readFile(path.join(root, await fileName(root)), "utf8")) as unknown) };
    } catch (error) {
      if (!options.strict&&(error as NodeJS.ErrnoException).code === "ENOENT") return { exists: false, store: emptyStore() };
      throw error;
    }
  }

  function serial<T>(operation: () => Promise<T>): Promise<T> {
    if(options.serialize)return options.serialize(operation);
    const result = queue.then(operation);
    queue = result.then(() => undefined, () => undefined);
    return result;
  }

  async function persist(file: string, store: ProjectStore,validate?:()=>void): Promise<void> {
    try {
      await atomicWrite(file, store,validate);
      options.check?.();
      persistenceFailure = undefined;
    } catch (error) {
      persistenceFailure = error instanceof Error ? error : new Error("Project persistence failed.");
      throw error;
    }
  }

  return {
    exclusive:serial,
    async list(): Promise<{ path: string; exists: boolean; projects: ProjectRecord[]; revision:number;validate?:()=>void }> {
      await queue;
      const root = await directory();
      const loaded = await read(root);
      return {
        path: path.join(root, await fileName(root)),
        exists: loaded.exists,
        ...(options.strict?{validate:loaded.validate}:{}),
        revision:loaded.store.revision??0,
        projects: [...loaded.store.projects].sort((a, b) => b.updatedAt - a.updatedAt),
      };
    },

    create(input: Partial<ProjectRecord>, expectedRevision?:number): Promise<ProjectRecord> {
      return serial(async () => {
        const root = await directory();
        const loaded = await read(root);
        checkRevision(loaded.store,expectedRevision);
        loaded.store=nextStore(loaded.store,expectedRevision!==undefined);
        const project = cleanProject({
          ...(loaded.store.schemaVersion>=4?{sourceLinks:[],primarySourceId:null}:{}),
          id: input.id ?? `p_${randomUUID().replaceAll("-", "")}`,
          name: input.name,
          note: input.note ?? "",
          updatedAt: input.updatedAt ?? Date.now(),
          chats: input.chats ?? 0,
          files: input.files ?? 0,
          memory: input.memory ?? 0,
          agents: input.agents ?? 0,
          tasks: input.tasks ?? 0,
          state: "active",
        }, loaded.store.schemaVersion);
        if (loaded.store.projects.some((item) => item.id === project.id)) {
          throw new Error("A project with this id already exists.");
        }
        const next: ProjectStore = { ...loaded.store, projects: [project, ...loaded.store.projects] };
        if (next.projects.length > MAX_PROJECTS) throw new Error(`Project store exceeds ${MAX_PROJECTS} records.`);
        await persist(path.join(root, await fileName(root)), cleanStore(next),loaded.validate);
        return project;
      });
    },

    update(id: unknown, patch: { name?: unknown; note?: unknown }, expectedRevision?:number): Promise<ProjectRecord> {
      return serial(async () => {
        const root = await directory();
        const loaded = await read(root);
        checkRevision(loaded.store,expectedRevision);
        loaded.store=nextStore(loaded.store,expectedRevision!==undefined);
        const projectIdValue = projectId(id);
        const existing = loaded.store.projects.find((item) => item.id === projectIdValue);
        if (!existing) throw new Error("Project not found.");
        if (existing.state !== "active") throw new ProjectStateConflict("Archived or deleted Projects are read-only. Restore this Project first.");
        const project = cleanProject({
          ...existing,
          name: patch.name === undefined ? existing.name : patch.name,
          note: patch.note === undefined ? existing.note : patch.note,
          updatedAt: Date.now(),
        }, loaded.store.schemaVersion);
        const next: ProjectStore = {
          ...loaded.store,
          projects: loaded.store.projects.map((item) => item.id === project.id ? project : item),
        };
        await persist(path.join(root, await fileName(root)), cleanStore(next),loaded.validate);
        return project;
      });
    },

    changeSources(input:Record<string,unknown>,verify:(codingProjectId:string)=>Promise<{label:string}>):Promise<{project:ProjectRecord;revision:number}>{
      const op=input.op,keys=['version','operationId','projectId','expectedRevision','op',op==='attach'?'codingProjectId':'sourceId'];
      if(input.version!==1||!['attach','detach','set-primary'].includes(String(op))||Object.keys(input).length!==keys.length||keys.some(k=>!Object.hasOwn(input,k)))throw new Error('Invalid Project source operation.');
      const id=projectId(input.projectId),operationId=text(input.operationId,'operation',200),selected=op==='attach'?projectId(input.codingProjectId):input.sourceId===null&&op==='set-primary'?null:projectId(input.sourceId);
      return withProjectArchiveBoundary(()=>serial(async()=>{
        const root=await directory(),loaded=await read(root),current=loaded.store.projects.find(p=>p.id===id);
        if(!current||current.state!=='active')throw new ProjectStateConflict('Project unavailable for sources.');
        const links=current.sourceLinks??[],hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
        const prefix='s_'+hash([id,operationId]).slice(0,32)+'_',sourceId=prefix+hash(selected).slice(0,32);
        if(op==='attach'){
          const prior=links.find(l=>l.id.startsWith(prefix));
          if(prior){if(prior.id!==sourceId)throw new ProjectStateConflict('Source operation identity conflicts.');return {project:current,revision:loaded.store.revision??0};}
        }
        checkRevision(loaded.store,input.expectedRevision);
        if(input.expectedRevision===undefined)throw new Error('Project expected revision required.');
        let nextLinks=links,primary=current.primarySourceId??null;
        if(op==='attach'){
          if(links.length>=8)throw new Error('A Project supports at most 8 sources.');
          if(links.some(l=>l.codingProjectId===selected))throw new ProjectStateConflict('Folder already linked. Refresh Projects.');
          await options.checkNewSource?.(path.dirname(root),selected!);
          const verified=await verify(selected!);nextLinks=[...links,{id:sourceId,codingProjectId:selected!,label:text(verified.label,'source label',240)}];
        }else{
          if(selected!==null&&!links.some(l=>l.id===selected))throw new ProjectStateConflict('Source unavailable.');
          if(op==='detach'){nextLinks=links.filter(l=>l.id!==selected);if(primary===selected)primary=null;}
          else primary=selected;
        }
        const next=nextStore(loaded.store,true),project={...current,sourceLinks:nextLinks,primarySourceId:primary,updatedAt:Date.now()};
        next.projects=next.projects.map(p=>p.id===id?project:p);await persist(path.join(root,await fileName(root)),cleanStore(next));return {project,revision:next.revision!};
      }));
    },

    archive(id: unknown, expectedRevision?:number): Promise<ProjectRecord> {
      return transition(id, "archived",expectedRevision);
    },

    restore(id: unknown): Promise<ProjectRecord> {
      return transition(id, "active");
    },

    async flush(): Promise<void> {
      await queue;
      if (persistenceFailure) throw persistenceFailure;
    },
  };

  function transition(id: unknown, target: "active" | "archived",expectedRevision?:number): Promise<ProjectRecord> {
    return withProjectArchiveBoundary(() => serial(async () => {
      const root = await directory();
      const loaded = await read(root);
      if(expectedRevision!==undefined&&(loaded.store.revision??0)!==expectedRevision)throw new ProjectStateConflict('Project revision changed.');
      loaded.store=nextStore(loaded.store);
      const projectIdValue = projectId(id);
      const existing = loaded.store.projects.find(item => item.id === projectIdValue);
      if (!existing) throw new Error("Project not found.");
      if (existing.state === target) return existing;
      const { loadSectionWorkspace } = await import("./conversations.js");
      for (const access of ["user", "advanced", "admin"] as const) {
        const { workspace } = await loadSectionWorkspace(access,currentConversationSection());
        if(expectedRevision!==undefined&&workspace.conversations.some(c=>c.projectId===projectIdValue))throw new ProjectStateConflict('Project still has members. Refresh removal progress.');
        if(workspace.conversations.some(c=>c.projectId===projectIdValue&&(c.codingProjectRef||c.messages.some(m=>m.workRef))))throw new ProjectStateConflict('Coding-linked chats require coordinated Coding lifecycle eligibility; this Project writer is not adapted.');
        if (workspace.conversations.some(conversation => conversation.projectId === projectIdValue && conversation.state !== undefined))
          throw new ProjectStateConflict("This Project has explicit chat lifecycle records. A coordinated Project transition is required.");
      }
      if (target === "archived") {
        const { hasActiveProjectGeneration } = await import("./conversations.js");
        if (hasActiveProjectGeneration(projectIdValue)) {
          throw new ProjectStateConflict("An active Project reply must finish before Archive.");
        }
      }
      const now = Date.now();
      const { archivedAt: _previousArchive, ...stable } = existing;
      const project = cleanProject({ ...stable, state: target, updatedAt: now,
        ...(target === "archived" ? { archivedAt: now } : {}) }, loaded.store.schemaVersion);
      const next: ProjectStore = { ...loaded.store,
        projects: loaded.store.projects.map(item => item.id === projectIdValue ? project : item) };
      await persist(path.join(root, await fileName(root)), cleanStore(next),loaded.validate);
      return project;
    }));
  }
}

export const projects = createProjectsService(async () => (await readConfig()).dataRoot,{
 checkNewSource:async(root,id)=>(await import('./codingSessionDelete.js')).assertCodingFolderCanLink(root,id),
 fileName:async directory=>{if(currentConversationSection()!=='zer0')return 'index.json';try{const anchor=cleanStore(JSON.parse(await fs.readFile(path.join(directory,'index.json'),'utf8')));return anchor.schemaVersion===5?'coding-index.json':'index.json';}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return 'index.json';throw error;}}});
/** Before adoption the legacy Project set is shared historical input. Afterwards each record is mode-owned. */
export async function conversationProjectInventory(root: string): Promise<{ records: ProjectRecord[]; split: boolean }> {
 let raw;
 try {raw = JSON.parse(await fs.readFile(path.join(root, 'projects/index.json'), 'utf8'));}
 catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {records: [], split: false}; throw error;}
 const ordinary = cleanStore(raw);
 if (ordinary.schemaVersion !== 5) return {records: ordinary.projects, split: false};
 const coding = cleanStore(JSON.parse(await fs.readFile(path.join(root, 'projects/coding-index.json'), 'utf8')));
 if (coding.schemaVersion !== 4) throw Error('Invalid Coding Project store.');
 const records = [...ordinary.projects.map(p=>({...p,experience:'zeroos' as const})), ...coding.projects.map(p=>({...p,experience:'zer0' as const}))];
 return {records, split: true};
}
export async function conversationProjectRecords(selectedRoot?:string): Promise<ProjectRecord[]> {
 return (await conversationProjectInventory(selectedRoot ?? (await readConfig()).dataRoot)).records;
}

// Noninitializing parser reused by explicit-root relocation validation.
export { cleanStore as parseProjectsStore };

/** Preserve old intent bytes; only forward Project envelopes gain their own revision. */
export function nextProjectRevision(store:{schemaVersion:number;revision?:number}){if(store.schemaVersion<4)return {};if(!Number.isSafeInteger(store.revision)||store.revision===Number.MAX_SAFE_INTEGER)throw new Error('Project revision exhausted.');return {revision:store.revision!+1};}
