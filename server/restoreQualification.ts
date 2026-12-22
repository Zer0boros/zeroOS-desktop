import {readContentLayout,validateContentInventory,type RootLayoutCapability} from './contentLayout.js';
import { readIdentityCheckpoint } from './identity.js';
import { validateCallerAgentSessions } from './agentSessions.js';
import { assertProjectArchiveSettled } from "./projectArchiveTransition.js";
import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";

import { inventory, type CopyManifest } from "./relocationValidation.js";
import { assertBioVaultImportsSettled } from "./biovaultImports.js";

export type QualificationStatus = "PASS" | "DEGRADED" | "FAIL";

export type ServiceQualification = {
  service: string;
  status: QualificationStatus;
  message: string;
};

export type RecoveryPointMetadata = {
  backupSchemaVersion: string;
  createdAt: string;
  includedRuntime: boolean;
  includedConfiguration?: boolean;
  contentLayoutVersion?: number;
  runtimeExcludedByDefault: boolean;
  modelsExcluded: boolean;
  lifecycleMarkerExcluded: boolean;
  /** Computed from the exact verified package manifest by the CLI owner. */
  manifestSha256?: string;
};

export type RestoreQualification = {
  schemaVersion: 1;
  byteObjectIntegrity: "PASS";
  backupName: string;
  recoveryPoint: RecoveryPointMetadata;
  temporaryPath: string;
  checkedAt: string;
  overall: QualificationStatus;
  services: ServiceQualification[];
  /** Produced only by this evidence-aware reader after all owning parsers pass. */
  offlinePromotion?: {
    contract: 'zeroos-protected-checkpoint-v1'|'zeroos-protected-checkpoint-v2';
    content?:{inventoryDigest:string;readerFingerprint:string;descriptorDigest:string;manifestSha256:string};
    identity: 'protected-v2' | 'protected-v3' | 'protected-v4' | 'protected-v5' | 'protected-v6' | 'protected-v7' | 'protected-v8' | 'protected-v9' | 'protected-v10' | 'protected-v11' | 'protected-v12' | 'protected-v13' | 'absent';
    storeVersions: Record<string, { schemaVersion: number; contentVersion?: number }>;
  };
};

export type RestoreQualificationInput = {
  root: string;
  temporaryPath: string;
  backupName: string;
  recoveryPoint: RecoveryPointMetadata;
  now?: () => Date;
  /** Raw verified-package manifest; independently compared with staged bytes. */
  manifestBytes?: string;
};

type StoredWorkspace = { conversations: import("./conversations.js").StoredConversation[] };
type StoredMemory = { memories: Array<{ scope: string; projectId?: string }> };
type StoredProjects = { projects: import("./projects.js").ProjectRecord[] };
type StoredAssets = { history?: Array<{ id: string }>; assets: Array<{ id: string; filename: string; sha256: string }>; pendingDeletes?: Array<{ id: string; filename: string; sha256: string }> };

const REQUIRED_DIRECTORIES = [
  "assets", "biovault", "coding", "continuity", "conversations", "deployment",
  "knowledge", "library", "memory", "permissions", "projects",
] as const;

function safeMessage(error: unknown): string {
  return (error instanceof Error ? error.message : "Validation failed.").replaceAll(/\s+/g, " ").trim().slice(0, 400);
}

function validBackupName(value: string): string {
  const name = path.basename(value);
  if (!name || name !== value || name.length > 240 || /[\x00-\x1f]/.test(name)) throw new Error("Backup identity is invalid.");
  return name;
}

function contains(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function readJson(root: string, relative: string, required = false): Promise<unknown | undefined> {
  const file = path.join(root, relative);
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`${relative} must be a regular file.`);
    return JSON.parse(await fs.readFile(file, "utf8")) as unknown;
  } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    if (required && (error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`Required canonical file is missing: ${relative}.`);
    throw error;
  }
}

function entryFile(entries: CopyManifest, relative: string): { bytes: number; sha256: string } | undefined {
  const entry = entries[relative];
  return entry?.type === "file" ? entry : undefined;
}

function assertDigest(entries: CopyManifest, relative: string, sha256: string, bytes?: number): void {
  const stored = entryFile(entries, relative);
  if (!stored || stored.sha256 !== sha256 || (bytes !== undefined && stored.bytes !== bytes)) {
    throw new Error(`Referenced bytes failed integrity validation: ${relative}.`);
  }
}

export async function qualifyRestoredRoot(input: RestoreQualificationInput): Promise<RestoreQualification> {
  const temporaryPath = path.resolve(input.temporaryPath);
  const root = path.resolve(input.root);
  const backupName = validBackupName(input.backupName);
  if (root !== path.join(temporaryPath, "ZeroOS") || !contains(temporaryPath, root)) throw new Error("Temporary restore root identity is invalid.");
  const services: ServiceQualification[] = [];
  const run = async (service: string, validate: () => Promise<{ message: string; status?: QualificationStatus }>): Promise<void> => {
    try {
      const result = await validate();
      services.push({ service, status: result.status ?? "PASS", message: result.message });
    } catch (error) {
      services.push({ service, status: "FAIL", message: safeMessage(error) });
    }
  };

  let layout:RootLayoutCapability|undefined;
  let packageVerified=false;
  let content:Awaited<ReturnType<typeof validateContentInventory>>|undefined;
  let identityCheckpoint: Awaited<ReturnType<typeof readIdentityCheckpoint>> | undefined;
  let entries: CopyManifest = Object.create(null) as CopyManifest;
  let workspaces: StoredWorkspace[] | undefined;
  let memory: StoredMemory | undefined;
  let projects: StoredProjects | undefined;
  let assets: StoredAssets | undefined;

  await run("Data root", async () => {
    await assertProjectArchiveSettled(root);
    const rootStat = await fs.lstat(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("Restored data root must be a real directory.");
    entries = await inventory(root);
    for (const directory of REQUIRED_DIRECTORIES) {
      if (entries[directory]?.type !== "directory") throw new Error(`Required data-root directory is missing: ${directory}.`);
    }
    const marker = entryFile(entries, ".zeroos-root");
    if (!marker || marker.bytes !== 0) throw new Error("Data-root marker is missing or invalid.");
    const meta = await readJson(root, ".zeroos-root.json", true) as Record<string, unknown>;
    if (!meta || meta.product !== "zeroOS" || ![1,2].includes(Number(meta.layoutVersion)) || typeof meta.createdAt !== "string" || !Number.isFinite(Date.parse(meta.createdAt))) {
      throw new Error("Data-root metadata is invalid.");
    }
    layout=readContentLayout(root);
    const point=input.recoveryPoint;
    if(point.backupSchemaVersion==='4' ? point.includedConfiguration!==true||point.includedRuntime||point.contentLayoutVersion!==layout.layoutVersion : point.backupSchemaVersion!==(layout.layoutVersion===2?'3':'2')||point.includedConfiguration!==undefined||point.contentLayoutVersion!==undefined)throw Error('Backup schema/layout mismatch.');
    if (entries[".zeroos-relocation-incomplete.json"]) throw new Error("An incomplete relocation marker cannot qualify as a recovery root.");
    return { message: `${Object.keys(entries).length} restored objects are regular, contained, and rooted by layout v${layout.layoutVersion}.` };
  });

  await run("Identity", async () => {
    if (!['2','3','4'].includes(input.recoveryPoint.backupSchemaVersion)) throw new Error('Identity qualification requires the supported backup format.');
    const checkpoint = await readIdentityCheckpoint(root);
    if(layout?.layoutVersion===2&&(!checkpoint||checkpoint.store.storeId!==layout.storeId||checkpoint.store.epoch!==layout.epoch||!checkpoint.evidence.operationId))throw Error('Layout2 requires matching protected Identity.');
    identityCheckpoint = checkpoint;
    return { message: checkpoint
      ? 'Identity store and restore evidence v1 validated read-only; intent was not consumed, accounts and holds were not changed.'
      : 'Legacy checkpoint: Identity directory absent; no Identity was initialized.' };
  });

  if(layout?.layoutVersion===2)await run('Personal content',async()=>{
    content=await validateContentInventory(layout!);return {message:'Declared Personal conversations, Projects, optional Library documents, manual Memory notes, BioVault profiles/measurements and generated images, and local stores passed inventory validation.'};
  });

  await run("Conversations", async () => {
    const { readConversationWorkspaceAt,validateCodingOriginalsAt } = await import("./conversations.js");
    await validateCodingOriginalsAt(root);
    const parsed: StoredWorkspace[] = [];
    for (const access of ["user", "advanced", "admin"] as const) {
      // Only a successfully validated layout2 inventory can attest lazy absence.
      // Legacy inventories require Admin during that validation; layout1 stays strict.
      const value = await readJson(root, `conversations/${access}.json`, access === "admin" && !content);
      if (value !== undefined) parsed.push((await readConversationWorkspaceAt(root,access))!);
    }
    const { generatedDocumentLibraryPath } = await import('./generatedDocumentLibrary.js');
    for (const workspace of parsed) for (const chat of workspace.conversations) for (const message of chat.messages) {
      const document = message.generatedDocument;
      if (document && 'storage' in document) assertDigest(entries, generatedDocumentLibraryPath(document), document.sha256, document.sizeBytes);
    }
    workspaces = parsed;
    return { message: `${parsed.length} canonical workspace${parsed.length === 1 ? "" : "s"} validated.` };
  });

  await run("Memory", async () => {
    const value = await readJson(root, "memory/memories.json", true);
    const { parseMemoryStore } = await import("./memory.js");
    memory = parseMemoryStore(value) as StoredMemory;
    return { message: `${memory.memories.length} durable Memory record${memory.memories.length === 1 ? "" : "s"} validated.` };
  });

  await run("Projects", async () => {
    const value = await readJson(root, "projects/index.json");
    if (value === undefined) {
      projects = { projects: [] };
      return { message: "Project store has not been initialized." };
    }
    const { parseProjectsStore } = await import("./projects.js");
    projects = parseProjectsStore(value as Parameters<typeof parseProjectsStore>[0]) as StoredProjects;
    return { message: `${projects.projects.length} Project record${projects.projects.length === 1 ? "" : "s"} validated.` };
  });

  await run("Assets", async () => {
    const value = await readJson(root, "assets/index.json");
    if (value === undefined) {
      if (Object.keys(entries).some((item) => item.startsWith("assets/generated/") && entryFile(entries, item))) throw new Error("Generated asset bytes require canonical asset metadata.");
      assets = { assets: [], pendingDeletes: [] };
      return { message: "Asset store has not been initialized." };
    }
    const { parseAssetsStore } = await import("./assets.js");
    assets = parseAssetsStore(value as Parameters<typeof parseAssetsStore>[0]) as StoredAssets;
    for (const asset of assets.assets) assertDigest(entries, path.join("assets", asset.filename), asset.sha256);
    let manualReview = 0;
    for (const pending of assets.pendingDeletes ?? []) {
      const relative = path.join("assets", pending.filename);
      const existing = entryFile(entries, relative);
      if (existing && existing.sha256 !== pending.sha256) manualReview += 1;
    }
    const pending = assets.pendingDeletes?.length ?? 0;
    return { message: `${assets.assets.length} active asset${assets.assets.length === 1 ? "" : "s"} and ${pending} durable pending cleanup record${pending === 1 ? "" : "s"} validated${manualReview ? `; ${manualReview} remains in its existing manual-review state` : ""}.` };
  });

  await run("Knowledge", async () => {
    const index = await readJson(root, "knowledge/index.json");
    if (index === undefined) {
      if (Object.keys(entries).some((item) => item.startsWith("knowledge/sources/") && entryFile(entries, item))) throw new Error("Managed Knowledge files require their canonical index.");
      return { message: "Knowledge store has not been initialized." };
    }
    const { validateKnowledgeForRestore } = await import("./knowledge.js");
    const result = await validateKnowledgeForRestore(root);
    if (result.unavailableExternalSourceIds.length) {
      return {
        status: "DEGRADED",
        message: `${result.sourceCount} Knowledge sources validated; ${result.unavailableExternalSourceIds.length} approved external source${result.unavailableExternalSourceIds.length === 1 ? " is" : "s are"} unavailable and was not copied or fabricated.`,
      };
    }
    return { message: `${result.sourceCount} Knowledge source${result.sourceCount === 1 ? "" : "s"} and ${result.chunkCount} chunk${result.chunkCount === 1 ? "" : "s"} validated.` };
  });

  await run("BioVault", async () => {
    const value = await readJson(root, "biovault/vault.json");
    const { parseBioVaultStore } = await import("./biovault.js");
    const store = value === undefined ? undefined : parseBioVaultStore(value);
    await assertBioVaultImportsSettled(path.join(root, "biovault"), store?.documents ?? [], value !== undefined);
    if (!store) return { message: "BioVault store has not been initialized." };
    for (const document of store.documents) assertDigest(entries, path.join("biovault", document.id), document.hash, document.bytes);
    return { message: `${store.documents.length} BioVault document${store.documents.length === 1 ? "" : "s"} and ${store.measurements.length} measurement${store.measurements.length === 1 ? "" : "s"} validated.` };
  });

  await run("Continuity", async () => {
    const names = ["manifest.json", "chronicle.json", "model-ledger.json", "evolution.json"];
    const present = names.filter((name) => entryFile(entries, path.join("continuity", name)));
    if (!present.length) return { message: "Continuity store has not been initialized." };
    if (present.length !== names.length) throw new Error("Continuity canonical file set is incomplete.");
    const { parseContinuityFile } = await import("./continuity.js");
    for (const name of names) parseContinuityFile(name, await readJson(root, path.join("continuity", name), true));
    return { message: "Continuity manifest, Chronicle, Model Ledger, and Evolution records validated." };
  });

  await run("Apple Health", async () => {
    const { validateAppleHealthAtRoot } = await import("./appleHealth.js");
    const result = await validateAppleHealthAtRoot(root);
    return result.present
      ? { message: `${result.records} Apple Health series record${result.records === 1 ? "" : "s"} and ${result.ecgFiles} ECG file${result.ecgFiles === 1 ? "" : "s"} validated.` }
      : { message: "Apple Health canonical series has not been imported." };
  });

  for (const [service, relative, module, parser] of [
    ["Permissions", "permissions/store.json", "./permissions.js", "parsePermissionStore"],
    ["Deployment", "deployment/store.json", "./deploymentGate.js", "parseDeploymentStore"],
    ["Coding", "coding/store.json", "./codingAgent.js", "parseCodingStore"],
  ] as const) {
    await run(service, async () => {
      const value = await readJson(root, relative);
      if (value === undefined) return { message: `${service} store has not been initialized.` };
      const owner = await import(module) as Record<string, (input: unknown) => unknown>;
      owner[parser](value);
      if (service === 'Coding') {await (await import('./codingWorkspace.js')).validateWorkspaceArtifacts(root); await (await import('./codingCallerFoundation.js')).validateCallerFoundation(root,true);}
      return { message: `${service} canonical store validated.` };
    });
  }

  await run("Managed captures", async () => {
    const capture=await (await import('./managedCapture.js')).validateManagedCapture(root);
    if(!capture){const store=await (await import('./codingAgent.js')).readCodingCaptureStore(root);if(store.projects.some(p=>p.buildCreated?.version===2))throw new Error('Required managed capture is missing.');}
    const exclusions=capture?(await import('./managedCapture.js')).managedCaptureExclusionLabels(capture):[];
    return {message:capture?`Restored work — read only. ${capture.locations.length} primary bundles; ${capture.failed.length} failed candidates; ${capture.excluded.length} excluded failed drafts. Git bundles do not cover uncommitted worktrees.${exclusions.length?' Completed with exclusions (not protected, restorable or adoptable): '+exclusions.join('; ')+'.':''}`:"No managed capture manifest; external source files are not covered."};
  });

  await run("Agent Runtime", async () => {
    const store = await validateCallerAgentSessions(root);
    return { message: store ? "Runtime execution records and canonical references validated without execution." : "Runtime store is absent before feature use." };
  });

  await run("Cross-service relationships", async () => {
    if (!workspaces || !memory || !projects || !assets) throw new Error("Cross-service relationships could not be established because a required owning parser failed.");
    const allProjects=await (await import('./projects.js')).conversationProjectRecords(root);
    const projectIds = new Set(projects.projects.map((project) => project.id));
    const { effectiveConversationState } = await import("./conversationLifecycle.js");
    const assetIds = new Set([...assets.assets, ...(assets.pendingDeletes ?? []), ...(assets.history ?? [])].map((asset) => asset.id));
    for (const workspace of workspaces) {
      for (const conversation of workspace.conversations) {
        if (conversation.projectId && !allProjects.some(p=>p.id===conversation.projectId&&(!p.experience||p.experience===(conversation.experience??'zeroos')))) throw new Error("Conversation references a missing Project record.");
        effectiveConversationState(conversation, allProjects);
        for (const message of conversation.messages) if (message.assetId && !assetIds.has(message.assetId)) throw new Error("Conversation references a missing active asset.");
      }
    }
    for (const record of memory.memories) {
      if (record.scope === "project" && (!record.projectId || !projectIds.has(record.projectId))) throw new Error("Project-scoped Memory references a missing Project record.");
    }
    return { message: "Conversation, Project, Memory, and active-asset references are consistent." };
  });

  await run("Derived Recall", async () => {
    const files = Object.keys(entries).filter((file) => /^conversations\/(?:recall|semantic)-index-(?:user|advanced|admin)\.json$/.test(file));
    const issues: string[] = [];
    for (const file of files) {
      try {
        const value = await readJson(root, file, true);
        if (path.basename(file).startsWith("semantic-index-")) {
          const { parseSemanticIndex } = await import("./semanticRecall.js");
          parseSemanticIndex(value);
        } else {
          const { parseRecallIndex } = await import("./conversationRecall.js");
          parseRecallIndex(value);
        }
      } catch (error) {
        issues.push(safeMessage(error));
      }
    }
    return issues.length
      ? { status: "DEGRADED", message: `${issues.length} rebuildable Recall index${issues.length === 1 ? " is" : "es are"} invalid; canonical conversations remain authoritative.` }
      : { message: `${files.length} present derived Recall index${files.length === 1 ? "" : "es"} validated without starting a semantic helper.` };
  });

  await run("Machine-local state", async () => {
    const marker = path.join(temporaryPath, ".zeroos", "last-session.json");
    try {
      await fs.lstat(marker);
      throw new Error("Foreign clean-session state is present in the temporary restore.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if(input.recoveryPoint.includedConfiguration){
      const directory=path.join(temporaryPath,'.zeroos');
      // 69191: runtime-preferences.json is optional (older configuration Backups have none; restore then uses defaults).
      const names=(await fs.readdir(directory)).sort().join(',');
      if(names!=='config.json'&&names!=='config.json,runtime-preferences.json')throw Error('Unexpected configuration-only state.');
      if(names.endsWith('runtime-preferences.json')){
        const preferences=await fs.lstat(path.join(directory,'runtime-preferences.json'));
        if(!preferences.isFile()||preferences.isSymbolicLink()||preferences.nlink!==1||preferences.size>4096)throw Error('Unsafe configuration-only evidence.');
      }
      const file=path.join(directory,'config.json'),stat=await fs.lstat(file);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>8192)throw Error('Unsafe configuration-only evidence.');
      const selected=JSON.parse(await fs.readFile(file,'utf8'));
      if(!selected||typeof selected.dataRoot!=='string'||(selected.layoutVersion??1)!==input.recoveryPoint.contentLayoutVersion)throw Error('Invalid configuration-only evidence.');
      return {message:'Exact selected configuration (and Runtime settings, when saved) is retained as inert setup evidence; runtime, other machine-local files and lifecycle marker are excluded. Existing protected Identity content remains captured. No selection was changed.'};
    }
    return { message: input.recoveryPoint.includedRuntime
      ? "Optional machine-local runtime snapshot is retained only as inert evidence; configuration, credentials, paths, and session state were not used for qualification."
      : "Machine-local runtime/configuration/session state was excluded and was not used for qualification." };
  });

  if(layout?.layoutVersion===2&&input.manifestBytes!==undefined)await run('Package content binding',async()=>{
    const raw=input.manifestBytes!;
    if(Buffer.byteLength(raw)>16*1024*1024||!raw.endsWith('\n')||createHash('sha256').update(raw).digest('hex')!==input.recoveryPoint.manifestSha256)throw Error('Package manifest digest differs.');
    // The existing restore script adds these reports outside both captured trees.
    // Inspect their types; exclude only these exact top-level names from package bytes.
    const actual=await inventory(temporaryPath);
    const reports=new Set(['RESTORE-QUALIFICATION.json','RESTORE-INFO.txt']);
    if(Object.keys(actual).some(name=>!['ZeroOS','.zeroos',...reports].includes(name.split('/')[0]))||Object.hasOwn(actual,'.zeroos')!==(input.recoveryPoint.includedRuntime||input.recoveryPoint.includedConfiguration===true))throw Error('Unexpected restore container content.');
    for(const name of reports){const entry=actual[name];if(entry&&(entry.type!=='file'||entry.bytes>1024*1024))throw Error('Invalid generated restore report.');}
    const files=Object.fromEntries(Object.entries(actual).filter(([k,v])=>v.type==='file'&&!reports.has(k)).map(([k,v])=>[k,(v as {sha256:string}).sha256]));
    const declared:Record<string,string>={};
    for(const line of raw.trimEnd().split('\n')){
      const match=/^([a-f0-9]{64}) {2}((?:ZeroOS|\.zeroos)\/[^\r\n]+)$/.exec(line);
      if(!match||Object.hasOwn(declared,match[2]))throw Error('Invalid package manifest entry.');
      declared[match[2]]=match[1];
    }
    if(!isDeepStrictEqual(declared,files)||!isDeepStrictEqual(entries,await inventory(root)))throw Error('Package manifest does not match exact staged bytes.');
    layout!.check();packageVerified=true;return {message:'Exact package manifest matches restored package files and final root bytes; generated top-level reports are separate.'};
  });

  const overall: QualificationStatus = services.some((item) => item.status === "FAIL")
    ? "FAIL"
    : services.some((item) => item.status === "DEGRADED") ? "DEGRADED" : "PASS";
  let offlinePromotion: RestoreQualification['offlinePromotion'];
  const protectedIdentity = identityCheckpoint === null || (identityCheckpoint !== undefined
    && identityCheckpoint.evidence.operationId !== null && identityCheckpoint.evidence.epoch === identityCheckpoint.store.epoch);
  if (protectedIdentity && (layout?.layoutVersion!==2||packageVerified) && services.every(item => item.status === 'PASS' || (item.service === 'Derived Recall' && item.status === 'DEGRADED'))) {
    const storeVersions: NonNullable<RestoreQualification['offlinePromotion']>['storeVersions'] = {};
    const versionFiles=['identity/store.json', 'permissions/store.json', 'coding/store.json', 'agent-sessions/store.json',
      'projects/index.json', 'conversations/user.json', 'conversations/advanced.json', 'conversations/admin.json'];
    const selectedProjects=await readJson(root,'projects/index.json') as {schemaVersion:number}|undefined;
    if(selectedProjects?.schemaVersion===5)versionFiles.push('projects/coding-index.json','projects/legacy-index.json',...['user','advanced','admin'].flatMap(access=>[`conversations/coding-${access}.json`,`conversations/legacy-${access}.json`]));
    for (const relative of versionFiles) {
      const value = await readJson(root, relative) as {schemaVersion: number; contentVersion?: number} | undefined;
      if (value) storeVersions[relative] = {schemaVersion: value.schemaVersion,
        ...(value.contentVersion === undefined ? {} : {contentVersion: value.contentVersion})};
    }
    if(content&&layout?.partitions)for(const part of layout.partitions)for(const relative of ['conversations/user.json','projects/index.json']){const v=await readJson(root,part.relativePath+'/'+relative,true) as {schemaVersion:number};storeVersions[part.relativePath+'/'+relative]={schemaVersion:v.schemaVersion};}
    offlinePromotion = {contract: layout?.layoutVersion===2?'zeroos-protected-checkpoint-v2':'zeroos-protected-checkpoint-v1',...(content?{content:{...content,manifestSha256:input.recoveryPoint.manifestSha256!}}:{}), identity: identityCheckpoint === null ? 'absent' : identityCheckpoint?.store.schemaVersion===13?'protected-v13':identityCheckpoint?.store.schemaVersion===12?'protected-v12':identityCheckpoint?.store.schemaVersion===11?'protected-v11':identityCheckpoint?.store.schemaVersion===10?'protected-v10':identityCheckpoint?.store.schemaVersion===9?'protected-v9':identityCheckpoint?.store.schemaVersion===8?'protected-v8':identityCheckpoint?.store.schemaVersion===7?'protected-v7':identityCheckpoint?.store.schemaVersion===6?'protected-v6':identityCheckpoint?.store.schemaVersion===5?'protected-v5':identityCheckpoint?.store.schemaVersion===4?'protected-v4':identityCheckpoint?.store.schemaVersion===3?'protected-v3':'protected-v2', storeVersions};
  }
  return {
    ...(offlinePromotion ? {offlinePromotion} : {}),
    schemaVersion: 1,
    byteObjectIntegrity: "PASS",
    backupName,
    recoveryPoint: { ...input.recoveryPoint },
    temporaryPath,
    checkedAt: (input.now?.() ?? new Date()).toISOString(),
    overall,
    services,
  };
}

export async function writeQualificationReceipt(file: string, result: RestoreQualification, firstIssue = false): Promise<string> {
  const parent = path.dirname(file);
  if (path.resolve(file) !== path.join(path.resolve(result.temporaryPath), "RESTORE-QUALIFICATION.json")) throw new Error("Qualification receipt path is invalid.");
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  // A fresh reserved restore must never replace another object at its report name.
  // The caller publishes the qualifying result only after the file is synced.
  const output = firstIssue ? file : `${file}.tmp-${process.pid}-${Date.now()}`;
  const handle = await fs.open(output, "wx", 0o600);
  let identity: string;
  try {
    const item = await handle.stat({ bigint: true });
    identity = `${item.dev}:${item.ino}`;
    await handle.writeFile(`${JSON.stringify(result, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (!firstIssue) await fs.rename(output, file);
  return identity;
}
