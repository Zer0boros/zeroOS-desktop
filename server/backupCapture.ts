import {readContentLayout,inspectPersonalStores,createContentInventory} from './contentLayout.js';
import {isPersonalJsonStagePath} from './personalJsonFile.js';
import {isPersonalLibraryStagePath} from './personalLibrary.js';
import {isGeneratedDocumentStagePath} from './generatedDocumentLibrary.js';
import {withPersonalCapture} from './personalContentQueue.js';
import { assertProjectArchiveSettled } from "./projectArchiveTransition.js";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { type PortableCreation, writeCapturedFile } from './portableCreation.js';
import os from "node:os";
import path from "node:path";

type OmissionClass = "personal-staging" | "health-staging" | "desktop-metadata" | "models" | "node_modules" | "runtime";

type DirectoryIdentity = { dev: number; ino: number };

export type StagedDataRootCapture = {
  stagingRoot: string;
  dataRoot: string;
  sourceRoot: string;
  capturedAt: string;
  excludedPaths?: Partial<Record<OmissionClass, number>>;
  managedCoverage?: {locations:number;failed:number;excluded:number;external:string[];unavailableLocations?:import('./managedCapture.js').UnavailableManagedLocation[];areaExclusions?:import('./managedCapture.js').ManagedAreaExclusion[];taskExclusions?:{taskId:string;reason:string}[]};
  cleanup: () => Promise<void>;
};

export type DataRootCaptureOptions = {
  temporaryRoot?: string;
  signal?: AbortSignal;
  /** Enabled Identity is copied last, inside its owning service's writer fence. */
  captureIdentity?: (copyAndProtect: () => Promise<void>) => Promise<void>;
  includeRuntime?: boolean;
  now?: () => Date;
  beforeEntry?: (relativePath: string) => Promise<void>;
  remove?: (target: string) => Promise<void>;
  portableCreation?: PortableCreation;
};

function identity(item: { dev: number; ino: number }): DirectoryIdentity {
  return { dev: item.dev, ino: item.ino };
}

function sameIdentity(left: DirectoryIdentity, right: DirectoryIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function omissionClass(relativePath: string, isDirectory: boolean, includeRuntime: boolean): OmissionClass | undefined {
  const name = path.basename(relativePath);
  if (!isDirectory && (isPersonalLibraryStagePath(relativePath) || isPersonalJsonStagePath(relativePath) ||
      isGeneratedDocumentStagePath(relativePath))) return "personal-staging";
  // Incomplete Health imports are never a published generation.
  if (relativePath === 'biovault/.health-staging' ||
      (relativePath.startsWith('biovault/.health-current-') && name.endsWith('.tmp'))) return "health-staging";
  if (name === ".DS_Store") return "desktop-metadata";
  if (!isDirectory) return;
  // The selected data root owns one model store. Names elsewhere are ordinary data.
  if (relativePath.toLowerCase() === "models") return "models";
  if (name === "node_modules") return "node_modules";
  if (!includeRuntime && relativePath === "runtime") return "runtime";
}

function isSameOrContained(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

/** Resolve an existing path, or resolve its nearest existing ancestor and
 * append the still-missing suffix. This validates placement without creating
 * the proposed staging parent first. */
async function canonicalProspectivePath(input: string): Promise<string> {
  let current = path.resolve(input);
  const missing: string[] = [];
  for (;;) {
    try {
      return path.join(await fs.realpath(current), ...missing);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try {
        await fs.lstat(current);
        throw new Error("The backup staging parent could not be canonically resolved.");
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== "ENOENT") throw statError;
      }
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

function entryUnchanged(
  before: { dev: number; ino: number; mode: number; size: number; mtimeMs: number; ctimeMs: number },
  after: { dev: number; ino: number; mode: number; size: number; mtimeMs: number; ctimeMs: number },
): boolean {
  return before.dev === after.dev && before.ino === after.ino && before.mode === after.mode
    && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}

async function copyTree(
  source: string,
  destination: string,
  relativePath: string,
  options: DataRootCaptureOptions,
  omissions: Map<OmissionClass, number>,
): Promise<void> {
  options.signal?.throwIfAborted();
  const before = await fs.lstat(source);
  if (before.isSymbolicLink()) throw new Error(`Backup capture does not accept symbolic links: ${relativePath || "."}.`);
  await options.beforeEntry?.(relativePath);
  options.signal?.throwIfAborted();
  if (before.isDirectory()) {
    await fs.mkdir(destination, { mode: before.mode & 0o777 });
    if (options.portableCreation) options.portableCreation.add(destination, await fs.lstat(destination, {bigint:true}));
    const entries = (await fs.readdir(source)).sort((left, right) => left.localeCompare(right));
    for (const name of entries) {
      const childRelative = relativePath ? path.join(relativePath, name) : name;
      options.signal?.throwIfAborted();
      if (childRelative === 'identity' && options.captureIdentity) continue;
      const childSource = path.join(source, name);
      const child = await fs.lstat(childSource);
      const omission = omissionClass(childRelative, child.isDirectory(), options.includeRuntime === true);
      if (omission) {
        omissions.set(omission, (omissions.get(omission) ?? 0) + 1);
        continue;
      }
      await copyTree(childSource, path.join(destination, name), childRelative, options, omissions);
    }
    const after = await fs.lstat(source);
    if (!entryUnchanged(before, after)) throw new Error(`Backup source changed during coherent capture: ${relativePath || "."}.`);
    await fs.chmod(destination, before.mode & 0o777);
    await fs.utimes(destination, before.atime, before.mtime);
    return;
  }
  if (!before.isFile()) throw new Error(`Backup capture does not accept special filesystem objects: ${relativePath}.`);
  if (options.portableCreation) {
    const input = await fs.open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!entryUnchanged(before, await input.stat())) throw new Error('Backup source changed before capture.');
      const output = await fs.open(destination,'wx',0o600);
      try {
        for await (const chunk of input.createReadStream({autoClose:false})) await output.writeFile(chunk);
        if (!entryUnchanged(before, await input.stat()) || !entryUnchanged(before, await fs.lstat(source))) {
          throw new Error('Backup source changed during capture.');
        }
        await output.chmod(before.mode & 0o777);
        await output.utimes(before.atime, before.mtime);
        await output.sync();
        options.portableCreation.add(destination, await output.stat({bigint:true}));
      } finally { await output.close(); }
    } finally { await input.close(); }
    return;
  }
  await fs.copyFile(source, destination);
  const after = await fs.lstat(source);
  if (!entryUnchanged(before, after)) throw new Error(`Backup source changed during coherent capture: ${relativePath}.`);
  await fs.chmod(destination, before.mode & 0o777);
  await fs.utimes(destination, before.atime, before.mtime);
}

/** Copy one quiescent data-root generation into an identity-owned temporary
 * directory. Callers must hold mutation admission closed until this resolves. */
async function captureQuiescentDataRoot(
  sourceInput: string,
  options: DataRootCaptureOptions = {},
): Promise<StagedDataRootCapture> {
  options.signal?.throwIfAborted();
  const sourceRoot = await fs.realpath(sourceInput);
  const meta = JSON.parse(await fs.readFile(path.join(sourceRoot,'.zeroos-root.json'),'utf8').catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return '{"layoutVersion":1}';throw e;}));
  const layout=meta.layoutVersion===2?readContentLayout(sourceRoot,2):null;
  if(!layout&&(await fs.readdir(sourceRoot)).some(n=>['personal','content-layout.json','CONTENT-INVENTORY.json','.zeroos-layout-incomplete.json'].includes(n)))throw Error('Forward content requires layout2.');
  const personalBefore=layout?await inspectPersonalStores(layout,true):null;
  if(layout&&!options.captureIdentity)throw Error('Layout2 capture requires the owning Identity writer fence.');
  await assertProjectArchiveSettled(sourceRoot);
  await (await import('./codingWorkspace.js')).assertWorkspaceQuiescent(sourceRoot);
  const sourceStat = await fs.lstat(sourceRoot);
  if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) throw new Error("The backup source is not a real directory.");

  const temporaryInput = options.temporaryRoot ?? os.tmpdir();
  const prospectiveTemporaryRoot = await canonicalProspectivePath(temporaryInput);
  if (isSameOrContained(sourceRoot, prospectiveTemporaryRoot)) {
    throw new Error("The backup staging parent must be outside the authoritative data root.");
  }
  await fs.mkdir(temporaryInput, { recursive: true, mode: 0o700 });
  const temporaryRoot = await fs.realpath(temporaryInput);
  const temporaryStat = await fs.lstat(temporaryRoot);
  if (!temporaryStat.isDirectory() || temporaryStat.isSymbolicLink()) throw new Error("The backup staging parent is not a real directory.");
  if (isSameOrContained(sourceRoot, temporaryRoot)) {
    throw new Error("The backup staging parent must be outside the authoritative data root.");
  }

  const stagingRoot = await fs.mkdtemp(path.join(temporaryRoot, "zeroos-backup-capture-"));
  if (options.portableCreation) options.portableCreation.add(stagingRoot, await fs.lstat(stagingRoot, {bigint:true}));
  const stagingIdentity = identity(await fs.lstat(stagingRoot));
  const dataRoot = path.join(stagingRoot, "ZeroOS");
  const remove = options.remove ?? (async (target: string) => { await fs.rm(target, { recursive: true }); });
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    const relative = path.relative(temporaryRoot, stagingRoot);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Backup staging cleanup escaped its task-owned parent.");
    const current = identity(await fs.lstat(stagingRoot));
    if (!sameIdentity(current, stagingIdentity)) throw new Error("Backup staging identity changed before cleanup.");
    if (options.portableCreation) options.portableCreation.removeWrapper(stagingRoot);
    else await remove(stagingRoot);
    cleaned = true;
  };

  try {
    options.signal?.throwIfAborted();
    const omissions = new Map<OmissionClass, number>();
    await copyTree(sourceRoot, dataRoot, "", options, omissions);
    options.signal?.throwIfAborted();
    for(const rel of ['coding/store.json','permissions/store.json']){const io=await import('./lifecycleStoreIO.js');if(await io.read(sourceRoot,rel)!==await io.read(dataRoot,rel))throw new Error('Managed capture canonical records changed.');}
    const description=await (await import('./codingAgent.js')).describeManagedDependencies(sourceRoot);
    let managedCoverage:StagedDataRootCapture['managedCoverage'];
    if(description.multiArea||description.locations.length||description.failed.length||description.excluded.length||description.unavailableLocations.length||description.areaExclusions.length){
      options.signal?.throwIfAborted();
      const manifest=await (await import('./managedCapture.js')).writeManagedCapture(dataRoot,description,options.portableCreation);
      await (await import('./managedCapture.js')).validateManagedCapture(dataRoot);
      managedCoverage={locations:manifest.locations.length,failed:manifest.failed.length,excluded:manifest.excluded.length,external:description.external,unavailableLocations:manifest.version!==1?manifest.unavailableLocations:[],areaExclusions:manifest.version!==1?manifest.areaExclusions:[],taskExclusions:manifest.excluded};
    }else if(description.external.length)managedCoverage={locations:0,failed:0,excluded:0,external:description.external};
    for(const rel of ['coding/store.json','permissions/store.json','agent-sessions/store.json']){const io=await import('./lifecycleStoreIO.js');if(await io.read(sourceRoot,rel)!==await io.read(dataRoot,rel))throw new Error('Managed capture canonical records changed.');}
    options.signal?.throwIfAborted();
    const protectIdentity = async () => {
      if (options.captureIdentity) await copyTree(path.join(sourceRoot, 'identity'), path.join(dataRoot, 'identity'), 'identity', options, omissions);
      options.signal?.throwIfAborted();
      await (await import('./identity.js')).protectIdentityBackupCapture(sourceRoot, dataRoot, options.portableCreation);
      if(layout){
        layout.check();
        if(JSON.stringify(await inspectPersonalStores(layout,true))!==JSON.stringify(personalBefore))throw Error('Personal content changed during capture.');
        const capturedLayout=readContentLayout(dataRoot,2);
        if(capturedLayout.storeId!==layout.storeId||capturedLayout.epoch!==layout.epoch||capturedLayout.descriptorDigest!==layout.descriptorDigest)throw Error('Captured content authority differs.');
        // A prior checkpoint's inventory is evidence only; regenerate it for
        // this snapshot after all canonical bytes and protected Identity exist.
        const inventory = path.join(dataRoot,'CONTENT-INVENTORY.json');
        if (options.portableCreation) options.portableCreation.removeFile(inventory);
        else await fs.rm(inventory,{force:true});
        await writeCapturedFile(inventory,JSON.stringify(await createContentInventory(capturedLayout))+'\n',options.portableCreation);
      }
      options.signal?.throwIfAborted();
    };
    if (options.captureIdentity) await options.captureIdentity(protectIdentity);
    else await protectIdentity();
    options.signal?.throwIfAborted();
    if(layout){
      const result=await (await import('./restoreQualification.js')).qualifyRestoredRoot({root:dataRoot,temporaryPath:stagingRoot,backupName:'capture',recoveryPoint:{backupSchemaVersion:'3',createdAt:new Date().toISOString(),includedRuntime:options.includeRuntime===true,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});
      if(result.services.some(s=>s.status!=='PASS'&&!(s.service==='Derived Recall'&&s.status==='DEGRADED')))throw Error('Layout2 capture owning-parser qualification failed.');
      layout.check();
    }
    const sourceAfter = identity(await fs.lstat(sourceRoot));
    if (!sameIdentity(sourceAfter, identity(sourceStat))) throw new Error("The authoritative data-root identity changed during backup capture.");
    const excludedPaths = Object.fromEntries(omissions);
    if (!options.portableCreation) {
      // Each omitted directory represents a whole untraversed subtree in the receipt.
      await fs.writeFile(path.join(stagingRoot, "BACKUP-EXCLUSIONS.json"), JSON.stringify(excludedPaths), { flag: "wx", mode: 0o600 });
    }
    return {
      stagingRoot,
      dataRoot,
      managedCoverage,
      sourceRoot,
      capturedAt: (options.now ?? (() => new Date()))().toISOString(),
      excludedPaths,
      cleanup,
    };
  } catch (error) {
    if (options.portableCreation) throw error; // No complete creation receipt exists for partial output.
    try {
      await cleanup();
    } catch (cleanupError) {
      const detail = cleanupError instanceof Error ? cleanupError.message : "unknown cleanup failure";
      throw new Error(`${error instanceof Error ? error.message : "Backup capture failed."} Partial staging cleanup also failed: ${detail}`);
    }
    throw error;
  }
}

export async function captureDataRoot(sourceInput:string,options:DataRootCaptureOptions={}):Promise<StagedDataRootCapture>{
 const root=await fs.realpath(sourceInput);
 return withPersonalCapture(root,()=>captureQuiescentDataRoot(root,options),{signal:options.signal});
}
