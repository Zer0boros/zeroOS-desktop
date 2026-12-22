import {readContentLayout} from './contentLayout.js';
import {consequenceBytes} from '../shared/contracts/nativeConfirmation.js';
import {nativeEffects,effectDescriptor,effectPathIdentity,type EffectConfirmation} from './nativeEffects.js';
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";

import { inventory, compareCopies, validateDestination, verifyKnowledgeConversion } from "./relocationValidation.js";

import { readConfig, writeConfig } from "./config.js";
import { deviceRegistry } from "./deviceDetails.js";

export const LAYOUT_VERSION = 1 as const;

export const ZEROOS_LAYOUT = [
  "conversations",
  "library",
  "projects",
  "biovault",
  "memory",
  "assets",
  "models",
] as const;

export type ZeroOSLayoutDir = (typeof ZEROOS_LAYOUT)[number];
export const MARKER_FILE = ".zeroos-root";
export const ROOT_META_FILE = ".zeroos-root.json";
export const RELOCATION_INCOMPLETE_FILE = ".zeroos-relocation-incomplete.json";

export type DataRootStatus =
  | "available"
  | "missing"
  | "not_writable"
  | "not_mounted";

export type DataRootErrorCode =
  | "UNSAFE_PATH"
  | "CONFIG_STALE"
  | "NOT_MOUNTED"
  | "NOT_WRITABLE"
  | "PATH_MISSING"
  | "MARKER_MISSING"
  | "UNRELATED_CONTENTS"
  | "ALREADY_A_ROOT"
  | "MOVE_SOURCE_INVALID"
  | "MOVE_DEST_NOT_EMPTY"
  | "MOVE_LIFECYCLE_UNSAFE"
  | "MOVE_CONFLICT"
  | "MOVE_SOURCE_NOT_CONFIGURED"
  | "MOVE_PATH_NESTED"
  | "MOVE_COPY_FAILED"
  | "MOVE_CONFIG_FAILED"
  | "MOVE_SOURCE_CLEANUP_FAILED"
  | "MOVE_RUNTIME_DEPENDENCY"
  | "RELOCATION_INCOMPLETE";

export type DataRootError = {
  code: DataRootErrorCode;
  message: string;
};

export type DataRootResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: DataRootError };

export type DataRootInfo = {
  path: string;
  status: DataRootStatus;
  hasMarker: boolean;
  presentDirs: ZeroOSLayoutDir[];
  missingDirs: ZeroOSLayoutDir[];
  hasForeignEntries: boolean;
  usage: DataRootUsage | null;
  relocationState?: "incomplete";
  relocation?: { previousRoot: string; message: string; warning?: string };
};

export type DataRootUsage = {
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPct: number;
};

function normalize(input: string): string {
  if (!input.trim() || /[\0\r\n]/.test(input) || (!path.posix.isAbsolute(input.trim()) && !input.trim().startsWith("~/"))) throw new Error("An absolute folder path is required.");
  const expanded = input.trim().startsWith("~/")
    ? path.join(process.env.HOME ?? "", input.trim().slice(2))
    : input.trim();

  return path.resolve(expanded);
}

function isProbablyNotMountedError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function errorResult(
  code: DataRootErrorCode,
  message: string,
): DataRootResult<never> {
  return { ok: false, error: { code, message } };
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    const stat = await fs.stat(target);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function probeWritable(root: string): Promise<boolean> {
  try {
    await fs.access(root, fsConstants.W_OK);
    const probe = path.join(root, `.zeroos-write-test-${process.pid}-${Date.now()}`);
    await fs.writeFile(probe, "zeroOS write probe\n", { encoding: "utf8", flag: "wx" });
    await fs.unlink(probe);
    return true;
  } catch {
    return false;
  }
}

async function readEntries(root: string): Promise<string[]> {
  return fs.readdir(root);
}

export async function readUsage(root: string): Promise<DataRootUsage | null> {
  try {
    const stats = await fs.statfs(root);
    const blockSize = Number(stats.bsize);
    const totalBytes = Number(stats.blocks) * blockSize;
    const freeBytes = Number(stats.bavail) * blockSize;
    if (!Number.isFinite(totalBytes) || !Number.isFinite(freeBytes) || totalBytes <= 0) return null;
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    return {
      totalBytes,
      freeBytes,
      usedBytes,
      usedPct: Number(((usedBytes / totalBytes) * 100).toFixed(1)),
    };
  } catch {
    return null;
  }
}

async function inspect(rootInput: string, writeProbe = true): Promise<DataRootInfo> {
  const root = normalize(rootInput);

  let rootExists = false;
  try {
    rootExists = await isDirectory(root);
  } catch {
    rootExists = false;
  }

  if (!rootExists) {
    return {
      path: root,
      status: "missing",
      hasMarker: false,
      presentDirs: [],
      missingDirs: [...ZEROOS_LAYOUT],
      hasForeignEntries: false,
      usage: null,
    };
  }

  let entries: string[];
  try {
    entries = await readEntries(root);
  } catch (error) {
    if (isProbablyNotMountedError(error)) {
      return {
        path: root,
        status: "not_mounted",
        hasMarker: false,
        presentDirs: [],
        missingDirs: [...ZEROOS_LAYOUT],
        hasForeignEntries: false,
        usage: null,
      };
    }
    return {
      path: root,
      status: "not_writable",
      hasMarker: false,
      presentDirs: [],
      missingDirs: [...ZEROOS_LAYOUT],
      hasForeignEntries: false,
      usage: null,
    };
  }

  const hasMarker = entries.includes(MARKER_FILE);
  const presentDirs: ZeroOSLayoutDir[] = [];

  for (const dir of ZEROOS_LAYOUT) {
    if (await isDirectory(path.join(root, dir))) {
      presentDirs.push(dir);
    }
  }

  const missingDirs = ZEROOS_LAYOUT.filter((dir) => !presentDirs.includes(dir));
  let contentLayout:ReturnType<typeof readContentLayout>|undefined;
  if(entries.includes('content-layout.json')||entries.includes('personal')||entries.includes('.zeroos-layout-incomplete.json')||entries.includes(ROOT_META_FILE)&&JSON.parse(await fs.readFile(path.join(root,ROOT_META_FILE),'utf8')).layoutVersion===2)contentLayout=readContentLayout(root,2);
  const known = new Set<string>([MARKER_FILE, ROOT_META_FILE, RELOCATION_INCOMPLETE_FILE, ...ZEROOS_LAYOUT]);
  if(contentLayout)for(const name of ['identity','personal','content-layout.json','CONTENT-INVENTORY.json'])known.add(name);
  const hasForeignEntries = entries.some((entry) => !known.has(entry));
  const relocationState = entries.includes(RELOCATION_INCOMPLETE_FILE) ? "incomplete" as const : undefined;

  let status: DataRootStatus = "available";
  if (!(writeProbe ? await probeWritable(root) : await fs.access(root, fsConstants.R_OK | fsConstants.W_OK).then(() => true, () => false))) {
    status = "not_writable";
  }

  return {
    path: root,
    status,
    hasMarker,
    presentDirs,
    missingDirs,
    hasForeignEntries,
    usage: await readUsage(root),
    ...(relocationState ? { relocationState } : {}),
  };
}

async function writeIncompleteRelocationState(root: string, source: string, destination: string) {
  const file = path.join(root, RELOCATION_INCOMPLETE_FILE);
  const handle = await fs.open(file, 'wx', 0o600);
  try {
    await handle.writeFile(`${JSON.stringify({ schemaVersion: 1, status: 'incomplete', source, destination, startedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8');
    await handle.sync();
  } finally { await handle.close(); }
  const directory = await fs.open(root, 'r');
  try { await directory.sync(); } finally { await directory.close(); }
  const identity = await fs.lstat(file);
  if (!identity.isFile() || identity.isSymbolicLink()) throw new Error('Relocation state identity is invalid.');
  return { dev: identity.dev, ino: identity.ino };
}

async function clearIncompleteRelocationState(root: string, expected: { dev: number; ino: number }) {
  const file = path.join(root, RELOCATION_INCOMPLETE_FILE);
  const identity = await fs.lstat(file);
  if (!identity.isFile() || identity.isSymbolicLink() || identity.dev !== expected.dev || identity.ino !== expected.ino) throw new Error('Relocation state was replaced during validation.');
  await fs.unlink(file);
  const directory = await fs.open(root, 'r');
  try { await directory.sync(); } finally { await directory.close(); }
}

async function writeMarker(root: string): Promise<void> {
  await fs.writeFile(path.join(root, MARKER_FILE), "", { flag: "a" });

  const metadata = {
    product: "zeroOS",
    layoutVersion: LAYOUT_VERSION,
    createdAt: new Date().toISOString(),
  };

  await fs.writeFile(
    path.join(root, ROOT_META_FILE),
    `${JSON.stringify(metadata, null, 2)}\n`,
    "utf8",
  );
}

async function ensureLayout(root: string): Promise<void> {
  for (const dir of ZEROOS_LAYOUT) {
    await fs.mkdir(path.join(root, dir), { recursive: true });
  }
}

// Data-root services use serialized writes, but the API remains available while
// the Supervisor is OFF. These leases close the small race where a route write
// could start while a confirmed root relocation is copying files.
let activeMutationLeases = 0;
let moveInProgress = false;
let exclusiveOwner: DataRootMutationLease | null = null;

export type DataRootMutationLease = () => void;

export function acquireDataRootMutation(): DataRootMutationLease | null {
  if (moveInProgress) return null;
  activeMutationLeases += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeMutationLeases = Math.max(0, activeMutationLeases - 1);
  };
}

export function beginDataRootTransition(): DataRootMutationLease | null {
  if (moveInProgress || activeMutationLeases > 0) return null;
  moveInProgress = true;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    moveInProgress = false;
    exclusiveOwner = null;
  };
  exclusiveOwner = release;
  return release;
}

/** Resolve aliases through the nearest existing ancestor before preparing a
 * destination. Never treat a dangling link as a missing directory. */
export async function canonicalRoot(input: string): Promise<string> {
  const absolute = normalize(input);
  try { return await fs.realpath(absolute); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    try { await fs.lstat(absolute); throw new Error('Dangling root link is not a destination.'); }
    catch (probe) { if ((probe as NodeJS.ErrnoException).code !== 'ENOENT') throw probe; }
    const parent = path.dirname(absolute);
    if (parent === absolute) throw error;
    return path.join(await canonicalRoot(parent), path.basename(absolute));
  }
}

export type RootChange = { action: 'select' | 'create' | 'adopt' | 'repair' | 'move'; path?: string; from?: string; to?: string; expectedConfiguredIdentity?: string };

export type RootAuthority = {
  readConfig: typeof readConfig;
  writeConfig: typeof writeConfig;
  home?: string;
  repository?: string;
};
const rootAuthority: RootAuthority = { readConfig, writeConfig };
export type ConfiguredRoot = { path: string; identity: string; populated: boolean; info: DataRootInfo };
export type RootCandidate = DataRootInfo & { configuredIdentity: string; configuredPath: string; current: boolean; currentPopulated: boolean };
const staleRoot = () => errorResult('CONFIG_STALE', 'Data location changed. Refresh and try again.');
function overlaps(a: string, b: string) { return a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep); }

async function safeCandidate(input: string, authority: RootAuthority) {
  const home = authority.home ?? os.homedir();
  const expanded = input.trim().startsWith('~/') ? path.join(home, input.trim().slice(2)) : input;
  if (input.trim().startsWith('//')) throw new Error('Choose a local absolute folder path.');
  const candidate = await canonicalRoot(expanded);
  const homePath = await canonicalRoot(home);
  const repository = await canonicalRoot(authority.repository ?? fileURLToPath(new URL('..', import.meta.url)));
  if (candidate === '/' || candidate === homePath || overlaps(candidate, repository)) {
    throw new Error('The filesystem root, home directory and zeroOS code tree cannot be data-root destinations.');
  }
  const stat = await fs.stat(candidate).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  if (stat && !stat.isDirectory()) throw new Error('This path is a file. Choose a folder.');
  return candidate;
}

/** Read-only observation: no write probe, initialization or configuration write. */
export async function configuredRoot(authority: RootAuthority = rootAuthority): Promise<ConfiguredRoot> {
  const configured = await authority.readConfig();
  const root = await safeCandidate(configured.dataRoot, authority);
  const stat = await fs.stat(root).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  const entries = stat ? await readEntries(root) : [];
  const info = await inspect(root, false);
  const identity = createHash('sha256').update(JSON.stringify([configured.dataRoot, root, stat?.dev, stat?.ino])).digest('hex');
  return { path: root, identity, populated: entries.length > 0, info };
}

export async function inspectCandidate(input: string, authority: RootAuthority = rootAuthority): Promise<DataRootResult<RootCandidate>> {
  try {
    // Validate high-level safety before any status write probe.
    const destination = await safeCandidate(input, authority);
    const configured = await configuredRoot(authority);
    if (destination !== configured.path && overlaps(destination, configured.path)) return errorResult('UNSAFE_PATH', 'Source and destination data roots must not overlap.');
    const current = destination === configured.path;
    const result = current ? { ok: true as const, data: configured.info } : await status(destination);
    if (!result.ok) return result;
    return { ok: true, data: { ...result.data, configuredIdentity: configured.identity, configuredPath: configured.path, current, currentPopulated: configured.populated } };
  } catch (error) {
    return errorResult('UNSAFE_PATH', error instanceof Error ? error.message : 'Unable to inspect that folder.');
  }
}

const confirmedRootChange=Symbol('confirmed-root-change');
function requireRootApproval(approval?:symbol){if(nativeEffects.enabled&&approval!==confirmedRootChange)throw Error('Native root change authority is required.');}

/** Only the Supervisor's exclusive owner may publish a production root change. */
export async function changeAuthority(change: RootChange, owner: DataRootMutationLease, authority: RootAuthority = rootAuthority, prepareMutation: () => Promise<unknown> = async () => undefined, confirmEffect?: EffectConfirmation) {
  if (owner !== exclusiveOwner) throw new Error('Data-root transition ownership is required.');
  const configured = await authority.readConfig();
  const authorize=async(destination:string)=>{
    const describe=async()=>effectDescriptor(`data-root.${change.action}`,destination,
      `${change.action} data root. Current root: ${configured.dataRoot}. Existing OFF and root-safety rules still apply.`,
      {change,configured:await authority.readConfig(),source:await effectPathIdentity(configured.dataRoot),destination:await effectPathIdentity(destination),
       entries:await fs.readdir(destination).then(v=>v.sort(),(e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return null;throw e;})});
    const approved=await describe(),permit=await nativeEffects.confirm(approved,confirmEffect);
    permit.consume(await describe());
    return async()=>{if(consequenceBytes(await describe())!==consequenceBytes(approved))throw Error('Approved root target changed before mutation.');};
  };
  if (change.action === 'move') {
    const revalidate=await authorize(await canonicalRoot(change.to ?? ''));
    await prepareMutation();
    await revalidate();
    return move(await canonicalRoot(change.from ?? ''), await canonicalRoot(change.to ?? ''), {
      lifecycle: 'off', configuredRoot: await canonicalRoot(configured.dataRoot), transitionOwner: owner, nativeApproval:confirmedRootChange,
    });
  }
  const observed = await configuredRoot(authority);
  if (change.action !== 'repair' && change.expectedConfiguredIdentity !== observed.identity) return staleRoot();
  const candidate = await inspectCandidate(change.path || configured.dataRoot, authority);
  if (!candidate.ok) return candidate;
  if (candidate.data.configuredIdentity !== observed.identity) return staleRoot();
  const destination = candidate.data.path;
  if (candidate.data.current && change.action !== 'repair') return { ok: true as const, data: observed.info };
  if (change.action === 'create' && observed.populated) return errorResult('UNSAFE_PATH', 'Moving existing data requires the separate Move confirmation.');
  const revalidate=await authorize(destination);
  await prepareMutation();
  await revalidate();
  const result = change.action === 'select' ? await status(destination)
    : change.action === 'create' ? await create(destination,confirmedRootChange)
      : change.action === 'adopt' ? await adopt(destination,confirmedRootChange) : await repair(destination,confirmedRootChange);
  if (!result.ok) return result;
  if (result.data.relocationState === 'incomplete') return errorResult('RELOCATION_INCOMPLETE', 'This folder contains an unfinished data-root relocation and cannot be selected, adopted, or repaired.');
  if (result.data.status !== 'available' || !result.data.hasMarker || result.data.missingDirs.length) {
    return errorResult('MOVE_SOURCE_INVALID', 'Selecting a root requires a writable, marked, complete zeroOS layout. Use explicit create or repair where appropriate.');
  }
  for (const entry of [MARKER_FILE, ...ZEROOS_LAYOUT]) {
    const stat = await fs.lstat(path.join(destination, entry));
    if (stat.isSymbolicLink() || (entry === MARKER_FILE && !stat.isFile())) return errorResult('MOVE_SOURCE_INVALID', 'Root marker and layout entries must not be symbolic links.');
  }
  if ((await configuredRoot(authority)).identity !== observed.identity) return staleRoot();
  await authority.writeConfig({ dataRoot: destination });
  return { ...result, data: { ...result.data, path: destination } };
}

export function isDataRootMoveInProgress(): boolean {
  return moveInProgress;
}

/** Named placement paths only; never enumerate model installations or load one. */
export async function runtimeRootDependencies() {
  const { mainRuntimeDependencies } = await import('./mlxRuntime.js');
  const { semanticRuntimeDependencies } = await import('./semanticRecall.js');
  return [...mainRuntimeDependencies().map(file => ({ role: 'main/optional-runtime', path: file })),
    ...semanticRuntimeDependencies().map(file => ({ role: 'semantic-runtime', path: file }))];
}

/** Read-only preflight for the fixed stopped setup adapter; never probes by writing. */
export async function inspectForSetup(pathInput:string):Promise<DataRootInfo>{return inspect(await canonicalRoot(pathInput),false);}

export async function status(pathInput: string): Promise<DataRootResult<DataRootInfo>> {
  try {
    const root = await canonicalRoot(pathInput);
    const stat = await fs.stat(root).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
    if (stat && !stat.isDirectory()) return errorResult("UNSAFE_PATH", "This path is a file. Choose a folder.");
    return { ok: true, data: await inspect(root) };
  } catch (error) {
    return errorResult(
      "PATH_MISSING",
      error instanceof Error ? error.message : "Unable to inspect data root.",
    );
  }
}

export async function create(pathInput: string, nativeApproval?:symbol): Promise<DataRootResult<DataRootInfo>> {
  requireRootApproval(nativeApproval);
  const root = normalize(pathInput);
  const info = await inspect(root);

  if (info.status === "not_mounted") {
    return errorResult("NOT_MOUNTED", `${root} is on a volume that is not currently available.`);
  }

  if (await exists(root)) {
    if (info.relocationState === 'incomplete') return errorResult('RELOCATION_INCOMPLETE', `${root} contains an unfinished data-root relocation.`);
    if (info.hasMarker) {
      return errorResult("ALREADY_A_ROOT", `${root} is already a zeroOS root. Use adopt or repair.`);
    }

    const entries = await readEntries(root);
    if (entries.length > 0) {
      return errorResult(
        "UNRELATED_CONTENTS",
        `${root} is not empty and is not marked as a zeroOS root.`,
      );
    }
  } else {
    await fs.mkdir(root, { recursive: true });
  }

  if (!(await probeWritable(root))) {
    return errorResult("NOT_WRITABLE", `${root} cannot be written to.`);
  }

  await writeMarker(root);
  await ensureLayout(root);

  return status(root);
}

export async function adopt(pathInput: string, nativeApproval?:symbol): Promise<DataRootResult<DataRootInfo>> {
  requireRootApproval(nativeApproval);
  const root = normalize(pathInput);
  const info = await inspect(root);

  if (info.status === "missing") {
    return errorResult("PATH_MISSING", `${root} does not exist. Use create instead.`);
  }
  if (info.status === "not_mounted") {
    return errorResult("NOT_MOUNTED", `${root} is on a volume that is not currently available.`);
  }
  if (info.status === "not_writable") {
    return errorResult("NOT_WRITABLE", `${root} cannot be written to.`);
  }
  if (info.relocationState === 'incomplete') return errorResult('RELOCATION_INCOMPLETE', `${root} contains an unfinished data-root relocation and cannot be adopted.`);
  if (info.hasMarker) {
    return { ok: true, data: info };
  }

  return errorResult(
    "MARKER_MISSING",
    `${root} has no zeroOS marker. Adoption requires an existing recognized root.`,
  );
}

export async function repair(pathInput: string, nativeApproval?:symbol): Promise<DataRootResult<DataRootInfo>> {
  requireRootApproval(nativeApproval);
  const root = normalize(pathInput);
  const info = await inspect(root);

  if (info.status === "missing") {
    return errorResult("PATH_MISSING", `${root} does not exist. Use create instead.`);
  }
  if (info.status === "not_mounted") {
    return errorResult("NOT_MOUNTED", `${root} is on a volume that is not currently available.`);
  }
  if (info.status === "not_writable") {
    return errorResult("NOT_WRITABLE", `${root} cannot be written to.`);
  }
  if (info.relocationState === 'incomplete') return errorResult('RELOCATION_INCOMPLETE', `${root} contains an unfinished data-root relocation and cannot be repaired.`);
  if (!info.hasMarker) {
    return errorResult("MARKER_MISSING", `${root} is not a recognized zeroOS root.`);
  }

  await ensureLayout(root);
  return status(root);
}

export async function move(
  fromPathInput: string,
  toPathInput: string,
  options: {
    lifecycle?: string;
    configuredRoot?: string;
    configWriter?: (dataRoot: string) => Promise<unknown>;
    copySource?: (from: string, to: string) => Promise<void>;
    reportDestination?: (root: string) => Promise<DataRootResult<DataRootInfo>>;
    transitionOwner?: DataRootMutationLease;
    nativeApproval?:symbol;
  } = {},
): Promise<DataRootResult<DataRootInfo>> {
  requireRootApproval(options.nativeApproval);
  let from = normalize(fromPathInput);
  let to = normalize(toPathInput);

  if (options.lifecycle !== "off") {
    return errorResult(
      "MOVE_LIFECYCLE_UNSAFE",
      "Data-root moves require zeroOS to be OFF after a clean shutdown. Stop zeroOS and try again.",
    );
  }

  const lease = options.transitionOwner
    ? (options.transitionOwner === exclusiveOwner ? () => undefined : null)
    : beginDataRootTransition();
  if (!lease) {
    return errorResult(
      "MOVE_CONFLICT",
      "A data-root write or another move is still in progress. Try again after it finishes.",
    );
  }

  let destinationPrepared = false;
  let destinationValidated = false;
  let validatedInfo: DataRootInfo | undefined;
  let configurationSwitched = false;

  try {
    from = await canonicalRoot(from);
    to = await canonicalRoot(to);
    const configuredRoot = await canonicalRoot(options.configuredRoot ?? (await readConfig()).dataRoot);
    if (configuredRoot !== from) {
      return errorResult(
        "MOVE_SOURCE_NOT_CONFIGURED",
        `${from} is not the configured zeroOS data root. The configured root was not changed.`,
      );
    }

    if (from === to) {
      return errorResult("ALREADY_A_ROOT", `${to} is already the configured zeroOS root.`);
    }
    if (to.startsWith(`${from}${path.sep}`) || from.startsWith(`${to}${path.sep}`)) {
      return errorResult(
        "MOVE_PATH_NESTED",
        "The source and destination data roots cannot be nested. Choose a separate folder or volume.",
      );
    }

    const sourceInfo = await inspect(from);
    const sourceIdentity = await canonicalRoot(from);
    let placements: Awaited<ReturnType<typeof runtimeRootDependencies>>;
    try { placements = await runtimeRootDependencies(); }
    catch (error) {
      // PRODUCT-03/04 reconciliation: an unconfigured runtime root is a classified,
      // fail-closed refusal (placement unknown), not a generic copy failure.
      const { startupFailureClass } = await import('./runtimePreflight.js');
      const code = startupFailureClass(error);
      if (code === 'UNCLASSIFIED') throw error;
      return errorResult('MOVE_RUNTIME_DEPENDENCY', `Runtime placement could not be determined (${code}). ${(error as Error).message} The configured root was not changed.`);
    }
    for (const dependency of placements) {
      const identity = await canonicalRoot(dependency.path);
      // Preserve both the dependency target and its directory entry. A venv's
      // python is often a symlink to an interpreter outside the venv.
      const entry = path.join(await canonicalRoot(path.dirname(dependency.path)), path.basename(dependency.path));
      let traversesSource = false;
      for (let ancestor = path.resolve(dependency.path); ; ancestor = path.dirname(ancestor)) {
        const resolved = await canonicalRoot(ancestor);
        if (resolved === sourceIdentity || resolved.startsWith(sourceIdentity + path.sep)) traversesSource = true;
        if (path.dirname(ancestor) === ancestor) break;
      }
      if (traversesSource || [identity, entry].some(candidate => candidate === sourceIdentity || candidate.startsWith(sourceIdentity + path.sep)
        || sourceIdentity.startsWith(candidate + path.sep))) {
        return errorResult('MOVE_RUNTIME_DEPENDENCY',
          `Relocation would remove or overlap a required ${dependency.role} placement (${dependency.path}). Copying it does not qualify it as portable. Keep this root until runtime placement is handled explicitly.`);
      }
    }
    const destExists = await exists(to);

    if (sourceInfo.status === "not_mounted") {
      return errorResult("NOT_MOUNTED", `${from} is on a volume that is not currently available.`);
    }
    if (sourceInfo.status === "missing" || !sourceInfo.hasMarker || sourceInfo.missingDirs.length || sourceInfo.relocationState === 'incomplete') {
      return errorResult("MOVE_SOURCE_INVALID", `${from} is not a recognized zeroOS root.`);
    }
    if (sourceInfo.status === "not_writable") {
      return errorResult("NOT_WRITABLE", `${from} cannot be written to.`);
    }

    // Verify all source objects before creating any destination. No link layout
    // is silently dereferenced by cp; supported objects are plain dirs/files.
    // RB3 L4 N-3b: drop any pending device last-seen write so nothing lands in the source tree while it is copied.
    await deviceRegistry.forget();
    const sourceManifest = await inventory(from);
    if (destExists) {
      if ((await readEntries(to)).length) return errorResult('MOVE_DEST_NOT_EMPTY', `${to} is not empty.`);
    } else {
      // Nonrecursive creation reserves exactly this leaf; missing parents require
      // explicit owner preparation, and EEXIST never falls through to overwrite.
      await fs.mkdir(to);
    }
    destinationPrepared = true;
    const destinationIdentity = await fs.lstat(to);
    if (!destinationIdentity.isDirectory() || destinationIdentity.isSymbolicLink()) throw new Error('Destination identity is invalid.');
    if (!(await probeWritable(to))) throw new Error('Destination cannot be written to.');
    const relocationStateIdentity = await writeIncompleteRelocationState(to, from, to);
    const destinationInventory = () => inventory(to, { ignoreRootEntries: [RELOCATION_INCOMPLETE_FILE] });
    const copySource = options.copySource ?? (async (source: string, destination: string) => {
      for (const name of await fs.readdir(source)) {
        await fs.cp(path.join(source, name), path.join(destination, name), { recursive: true, force: false, errorOnExist: true, dereference: false, verbatimSymlinks: true });
      }
    });
    await copySource(from, to);
    compareCopies(sourceManifest, await destinationInventory());
    compareCopies(sourceManifest, await inventory(from));
    // Only this declared conversion may change copied bytes. Its returned hash
    // covers the exact payload generated from the verified copied index.
    const knowledgeBefore = sourceManifest['knowledge/index.json'] ? await fs.readFile(path.join(to, 'knowledge/index.json'), 'utf8') : undefined;
    const convertedIndex = await (await import('./knowledge.js')).prepareKnowledgeRelocation(from, to);
    if (knowledgeBefore !== undefined) await verifyKnowledgeConversion(knowledgeBefore, await fs.readFile(path.join(to, 'knowledge/index.json'), 'utf8'), from, to);
    let finalManifest = await destinationInventory();
    compareCopies(sourceManifest, finalManifest, convertedIndex);
    await validateDestination(to, finalManifest);
    validatedInfo = await inspect(to);
    if (validatedInfo.status !== 'available' || !validatedInfo.hasMarker || validatedInfo.missingDirs.length) throw new Error('Destination is not a usable complete root.');
    // Validation must not initialize, repair, or otherwise mutate either tree.
    finalManifest = await destinationInventory();
    compareCopies(sourceManifest, finalManifest, convertedIndex);
    compareCopies(sourceManifest, await inventory(from));
    const finalIdentity = await fs.lstat(to);
    if (destinationIdentity.dev !== finalIdentity.dev || destinationIdentity.ino !== finalIdentity.ino || finalIdentity.isSymbolicLink()) throw new Error('Destination was replaced during relocation.');
    // Removing the durable blocker is the promotion from an unfinished attempt
    // to a validated, unpublished root. A later explicit adoption is safe if
    // configuration publication now fails; no incomplete copy loses its marker.
    await clearIncompleteRelocationState(to, relocationStateIdentity);
    destinationValidated = true;
    validatedInfo = await inspect(to);
    try {
      const writer = options.configWriter ?? (async (dataRoot: string) => writeConfig({ dataRoot }));
      await writer(to);
      configurationSwitched = true;
      await deviceRegistry.forget(); // RB3 L4 N-3b: reload device last-seen from the new root before reporting done
    } catch (error) {
      // A failing post-promotion wrapper is not proof of rollback. Re-read actual
      // authority without mutating it; preserve both copies even if unreadable.
      let actual: string;
      try { actual = await canonicalRoot((await readConfig()).dataRoot); }
      catch { return errorResult('MOVE_CONFIG_FAILED', 'Configuration publication failed and current authority could not be confirmed. The destination passed validation and both copies are retained; resolve configuration before proceeding.'); }
      if (actual === to) {
        configurationSwitched = true;
        await deviceRegistry.forget(); // RB3 L4 N-3b: reload device last-seen from the new root before reporting done
        return { ok: true, data: { ...validatedInfo, relocation: { previousRoot: from, message: 'New root active; previous copy retained.', warning: `Publication completed but its acknowledgement failed: ${error instanceof Error ? error.message : 'unknown error'}` } } };
      }
      return errorResult('MOVE_CONFIG_FAILED', `Configuration publication failed. Actual authority: ${actual}. Source and validated destination retained; the destination remains eligible for explicit selection or adoption. ${error instanceof Error ? error.message : 'unknown error'}`);
    }
    // Keep the lease through reporting. Never delete the previous rollback copy.
    const report = await (options.reportDestination ?? status)(to);
    if (!report.ok) throw new Error(report.error.message);
    return { ok: true, data: { ...report.data, relocation: { previousRoot: from, message: 'New root active; previous copy retained.' } } };
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'unknown relocation error';
    if (configurationSwitched && validatedInfo) return { ok: true, data: { ...validatedInfo, relocation: { previousRoot: from, message: 'New root active; previous copy retained.', warning: `Post-publication reporting failed: ${detail}` } } };
    return errorResult('MOVE_COPY_FAILED', `Relocation failed before publication: ${detail}. Source and configuration unchanged.${destinationPrepared ? destinationValidated ? ` Validated destination retained at ${to}; it remains eligible for explicit selection or adoption.` : ` Partial destination retained at ${to}; its durable incomplete marker blocks selection, adoption, and repair.` : ''}`);

  } finally {
    // No recursive failure cleanup: even task-created staging can acquire owner
    // content concurrently. Preserve it for explicit inspection/cleanup.
    lease();
  }
}
