import {createHash, randomUUID} from 'node:crypto';
import sync, {type BigIntStats} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {releaseVariants, type Variant} from './firstRunVariants.js';
import type {FirstRunChoice,FirstRunResult} from '../shared/contracts/modelLibrary.js';
import {stableIdentity} from './fsIdentity.js';
import {captureMediaWorkspace} from './mediaWorkspace.js';
import {parseP3Json} from './p3HttpProtocol.js';
import {configFilePath, readConfig} from './config.js';
import {discardOwnedStage} from './lifecycleStoreIO.js';
import {getCachedRuntimePreferences} from './runtimePreferences.js';
import {defaultRamLimits, modelFitsWithReserve, type RuntimePreferencesView} from '../shared/contracts/runtimePreferences.js';
import {browseModelFolder, FolderPickerTimedOut} from './storageFolderChooser.js';
import {
  createLocalTransformerVerifier, canonicalModelDirectory, contained, discoverLocalModels, inspectMediaArtifact, inspectModelArtifact, measureVariant, observeModelFolder, readModelVolume,
  relativeModelPath, safeModelName, sameModelFolder, volumeForModelDirectory,
  type DiscoveredModel, type ModelArtifact, type ModelDetails, type ModelFolderIdentity,
} from './modelLibraryScan.js';
import {
  MODEL_ROLES, type CodingModelChoices, type ModelAvailability, type ModelEntryView, type ModelFit,
  type ImageProfile, type MediaRole, type ModelFolderView, type ModelLibraryAction, type ModelLibraryView, type ModelRole,
} from '../shared/contracts/modelLibrary.js';

import {LOCAL_IMAGE} from '../shared/contracts/modelLibrary.js';
import {supportsLocalTransformer} from './imageSizes.js';
import mediaProfiles from '../shared/media-model-profiles.json' with {type:'json'};
import { PERSONAL_MODEL_SELECTION_COPY } from '../shared/contracts/personalReply.js';

export class ModelLibraryError extends Error {
  override name = 'ModelLibraryError';
  constructor(message: string, readonly code?: 'STORE_NEWER' | 'STORE_CORRUPT',
    readonly selectionIssue?: 'missing' | 'unavailable', readonly role: ModelRole = 'chat') { super(message); }

  userMessage(macAdmin: boolean): string {
    if (!this.selectionIssue || macAdmin) return this.message;
    if (this.role === 'chat') return PERSONAL_MODEL_SELECTION_COPY[
      this.selectionIssue === 'missing' ? 'PERSONAL_MODEL_MISSING' : 'PERSONAL_MODEL_UNAVAILABLE'];
    const roleName = this.role === 'coding' ? 'Coding' : 'Research';
    return this.selectionIssue === 'missing'
      ? `${roleName} needs a model. Contact your Admin.`
      : `${roleName} isn't working. Contact your Admin.`;
  }
}

export type ApprovedLocalModel = Readonly<ModelDetails & {
  id: string;
  modelPath: string;
  modelSnapshot: string;
  modelFingerprint: string;
  locatorKind: 'hf-snapshot' | 'approved-directory';
  revalidate(): Promise<void>;
}>;

type TextSelectionObservation =
  | { state: 'unset' }
  | { state: 'unavailable'; fit: ModelFit }
  | { state: 'available'; model: ApprovedLocalModel };

type Folder = {
  id: string;
  name: string;
  directory: string;
  identity: ModelFolderIdentity | null;
  builtIn: boolean;
  exact?: boolean;
};
type Approval = {
  id: string;
  folderId: string;
  relative: string;
  identity: ModelFolderIdentity;
  fingerprint: string;
  details: ModelDetails;
  profile?: ImageProfile;
};
// A legacy approval still needs its exact digest. Never convert a mismatched
// record on refresh or infer which part of the old inventory changed.
function matchesApproval(artifact: ModelArtifact, expected: string) {
  return artifact.approvalFingerprint === expected || artifact.inventoryFingerprint === expected;
}

type Library = {
  version: 1 | 2;
  folders: Folder[];
  approvals: Approval[];
  assignments: ModelLibraryView['assignments'];
  overrides: {key: string; modelId: string}[];
  autoPick: boolean;
};

type BuiltInSource = {directory: string; exact?: boolean};
type FoundFolder = {folder: Folder; location: string | null; identity: ModelFolderIdentity | null; availability: 'available' | 'disconnected' | 'changed'};
type Candidate = {found: FoundFolder; relative: string; artifact?: ModelArtifact; view: ModelEntryView};
type Check = () => void;
type Options = {
  configurationDirectory?: () => string;
  builtInSources?: () => Promise<BuiltInSource[]>;
  restrictedRoots?: () => Promise<{dataRoot?: string; modelRoot?: string}>;
  pickFolder?: typeof browseModelFolder;
  volumeForPath?: typeof volumeForModelDirectory;
  observeFolder?: typeof observeModelFolder;
  systemDataUuid?: (directory:string, identity:ModelFolderIdentity) => string | null;
  findVolume?: typeof readModelVolume;
  totalMemory?: () => number;
  captureMediaSelection?: typeof captureMediaWorkspace;
  compatibleLoader?: () => Promise<boolean>;
  ramPolicy?: () => Pick<RuntimePreferencesView['ram'], 'limits'>;
};

const STORE = 'model-library.json';
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_FOLDERS = 16, MAX_APPROVALS = 512, MAX_OVERRIDES = 4096;
const ID = /^[0-9a-f]{64}$/;
const VOLUME = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const DECIMAL = /^\d{1,24}$/;
const empty = (): Library => ({
  version: 1, folders: [], approvals: [], assignments: {chat: null, coding: null, research: null}, overrides: [], autoPick: false,
});
const libraryError = (message: string) => new ModelLibraryError(message);
const newerStore = () => new ModelLibraryError('These model settings need a newer version of zeroOS.', 'STORE_NEWER');
const invalidStore = () => new ModelLibraryError('Model settings could not be read safely.', 'STORE_CORRUPT');
const unavailable = () => libraryError('The selected model or its folder has changed. Choose an available model in Settings.');
const openFlags = sync.constants.O_RDONLY | sync.constants.O_NOFOLLOW | sync.constants.O_NONBLOCK;

function fingerprint(...fields: string[]) {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

const modelId = (folderId: string, relative: string) => fingerprint('zeroos-local-model', folderId, relative);
const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const isRole = (value: unknown): value is ModelRole => (MODEL_ROLES as readonly unknown[]).includes(value);
const isPath = (value: unknown): value is string => typeof value === 'string' && Buffer.byteLength(value) <= 4096
  && !value.includes('\0') && path.isAbsolute(value) && path.normalize(value) === value;
const isName = (value: unknown): value is string => typeof value === 'string' && value === safeModelName(value, '') && value.length > 0;
const isSize = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max;
const isDecimal = (value: unknown): value is string => typeof value === 'string' && DECIMAL.test(value);
const overlaps = (a: string, b: string) => contained(a, b) || contained(b, a);
const statIdentity = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
const sameRead = (a: BigIntStats, b: BigIntStats) => statIdentity(a, b) && a.mtimeNs === b.mtimeNs
  && a.ctimeNs === b.ctimeNs && a.size === b.size && a.nlink === b.nlink && a.mode === b.mode;

function record(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== fields.length
    || fields.some(key => !Object.hasOwn(value, key))) throw invalidStore();
  return value as Record<string, unknown>;
}

function identityFrom(input: unknown): ModelFolderIdentity {
  const {inode, birth, device, volume} = record(input, ['inode', 'birth', 'device', 'volume']);
  if (!isDecimal(inode) || inode === '0' || !isDecimal(birth) || birth === '0') throw invalidStore();
  if (volume === null && isDecimal(device)) return {inode, birth, device, volume};
  const {uuid, relative} = record(volume, ['uuid', 'relative']);
  if (device !== null || typeof uuid !== 'string' || !VOLUME.test(uuid) || !relativeModelPath(relative)) throw invalidStore();
  return {inode, birth, device, volume: {uuid, relative}};
}

function detailsFrom(input: unknown): ModelDetails {
  const {name, architecture, parameters, quantizationBits, contextTokens, sizeBytes, memoryBytes} = record(input,
    ['name', 'architecture', 'parameters', 'quantizationBits', 'contextTokens', 'sizeBytes', 'memoryBytes']);
  if (!isName(name) || (architecture !== null && !isName(architecture)) || (parameters !== null && !isSize(parameters))
    || (quantizationBits !== null && !isSize(quantizationBits, 16)) || (contextTokens !== null && !isSize(contextTokens))
    || !isSize(sizeBytes) || (memoryBytes !== null && !isSize(memoryBytes))) throw invalidStore();
  return {name, architecture, parameters, quantizationBits, contextTokens, sizeBytes, memoryBytes};
}

type SharedApproval = Approval;
type SharedLibrary = Omit<Library, 'version' | 'assignments' | 'approvals'> & {
  version: 1 | 2;
  assignments: Record<ModelRole | 'vision' | 'image', string | null>;
  approvals: SharedApproval[];
};

/** Decode a settings snapshot. Reading an assignment grants no permission to load its model. */
function isImageProfile(value: unknown): value is ImageProfile {
  return mediaProfiles.some(row => row.role === 'image' && row.id === value);
}

export function decodeSharedLibrary(bytes: Buffer, visionArchitectures: ReadonlySet<string>): SharedLibrary {
  try {
    return decodeSnapshot(bytes, visionArchitectures);
  } catch (error) {
    if (error instanceof ModelLibraryError) throw error;
    throw invalidStore();
  }
}

function decodeSnapshot(bytes: Buffer, visionArchitectures: ReadonlySet<string>): SharedLibrary {
  if (bytes.length > MAX_BYTES) throw invalidStore();
  // The v1 reader accepted one leading UTF-8 BOM. Keep that behavior for existing stores.
  const content = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  const parsed = parseP3Json(content, MAX_BYTES);
  if (parsed && typeof parsed === 'object' && 'version' in parsed
    && typeof parsed.version === 'number' && Number.isSafeInteger(parsed.version) && parsed.version > 2) {
    throw newerStore();
  }
  const input = record(parsed,
    ['version', 'folders', 'approvals', 'assignments', 'overrides', 'autoPick']);
  if ((input.version !== 1 && input.version !== 2) || typeof input.autoPick !== 'boolean'
    || !Array.isArray(input.folders) || input.folders.length > MAX_FOLDERS
    || !Array.isArray(input.approvals) || input.approvals.length > MAX_APPROVALS
    || !Array.isArray(input.overrides) || input.overrides.length > MAX_OVERRIDES) throw invalidStore();
  const folders: Folder[] = input.folders.map(row => {
    const {id, name, directory, identity, builtIn} = record(row, ['id', 'name', 'directory', 'identity', 'builtIn']);
    if (!isId(id) || !isName(name) || !isPath(directory) || builtIn !== false) throw invalidStore();
    return {id, name, directory, identity: identityFrom(identity), builtIn};
  });
  const version = input.version;
  const approvals: SharedApproval[] = input.approvals.map(row => {
    const tagged = version === 2 && row && typeof row === 'object' && Object.hasOwn(row, 'profile');
    const fields = ['id', 'folderId', 'relative', 'identity', 'fingerprint', 'details'];
    if (tagged) fields.push('profile');
    const {id, folderId, relative, identity, fingerprint: pinned, details, profile} = record(row, fields);
    if (!isId(id) || !isId(folderId) || !relativeModelPath(relative) || id !== modelId(folderId, relative) || !isId(pinned)) throw invalidStore();
    const approval = {id, folderId, relative, identity: identityFrom(identity), fingerprint: pinned, details: detailsFrom(details)};
    if (!tagged) return approval;
    if (!isImageProfile(profile)) throw invalidStore();
    return {...approval, profile};
  });
  const approved = new Map(approvals.map(row => [row.id, row]));
  const selected = (value: unknown, role: ModelRole | 'vision' | 'image') => {
    if (!isId(value)) throw invalidStore();
    const row = approved.get(value);
    if (!row || (role === 'image') !== (row.profile !== undefined)) throw invalidStore();
    if (role === 'vision' && (!row.details.architecture || !visionArchitectures.has(row.details.architecture))) {
      throw invalidStore();
    }
    return value;
  };
  const roles = version === 1 ? [...MODEL_ROLES] : [...MODEL_ROLES, 'vision', 'image'];
  const assignments = record(input.assignments, roles);
  const assignment = (role: ModelRole | 'vision' | 'image') =>
    assignments[role] === null ? null : selected(assignments[role], role);
  const overrides = input.overrides.map(row => {
    const {key, modelId} = record(row, ['key', 'modelId']);
    if (!isId(key)) throw invalidStore();
    return {key, modelId: selected(modelId, 'coding')};
  });
  if (new Set(folders.map(row => row.id)).size !== folders.length || approved.size !== approvals.length
    || new Set(overrides.map(row => row.key)).size !== overrides.length) throw invalidStore();
  return {version, folders, approvals, assignments: {
    chat: assignment('chat'), coding: assignment('coding'), research: assignment('research'),
    vision: version === 1 ? null : assignment('vision'), image: version === 1 ? null : assignment('image'),
  }, overrides, autoPick: input.autoPick};
}

function decode(bytes: Buffer): Library {
  const snapshot = decodeSharedLibrary(bytes, new Set(['Qwen3VLForConditionalGeneration']));
  if (snapshot.version === 2) return snapshot;
  const {chat, coding, research} = snapshot.assignments;
  return {...snapshot, version: 1, assignments: {chat, coding, research}};
}

function parseAction(value: unknown): ModelLibraryAction {
  const action = (value as {action?: unknown} | null)?.action;
  try {
    switch (action) {
      case 'choose-folder': record(value, ['action']); return {action};
      case 'remove-folder': {
        const {folderId} = record(value, ['action', 'folderId']);
        if (isId(folderId)) return {action, folderId};
        break;
      }
      case 'approve-local-image': {
        const {modelId, offer} = record(value, ['action','modelId','offer']);
        if (isId(modelId) && isId(offer)) return {action,modelId,offer};
        break;
      }
      case 'approve':
      case 'remove': {
        const {modelId} = record(value, ['action', 'modelId']);
        if (isId(modelId)) return {action, modelId};
        break;
      }
      case 'assign': {
        const hasRevision = value !== null && typeof value === 'object' && Object.hasOwn(value, 'selectionRevision');
        const {role, modelId, selectionRevision} = record(value,
          hasRevision ? ['action', 'role', 'modelId', 'selectionRevision'] : ['action', 'role', 'modelId']);
        if ((isRole(role) || role === 'vision' || role === 'image') && (modelId === null || isId(modelId)) && (!hasRevision || isId(selectionRevision))) {
          return {action, role, modelId, selectionRevision: selectionRevision as string | undefined};
        }
        break;
      }
      case 'auto-pick': {
        const {enabled} = record(value, ['action', 'enabled']);
        if (typeof enabled === 'boolean') return {action, enabled};
      }
    }
  } catch { /* Treat a malformed action differently from an unreadable settings file. */ }
  throw libraryError('Choose a valid model setting.');
}

function requireStoreStat(info: BigIntStats, directory: boolean) {
  if (info.uid !== BigInt(process.getuid?.() ?? 0) || (info.mode & 0o022n) !== 0n
    || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n || info.size > BigInt(MAX_BYTES))) throw invalidStore();
}

function readBytes(directory: string): Buffer | null {
  const root = sync.lstatSync(directory, {bigint: true, throwIfNoEntry: false});
  if (!root) return null;
  requireStoreStat(root, true);
  if (sync.realpathSync(directory) !== directory) throw invalidStore();
  const file = path.join(directory, STORE), entry = sync.lstatSync(file, {bigint: true, throwIfNoEntry: false});
  if (!entry) return null;
  requireStoreStat(entry, false);
  const handle = sync.openSync(file, openFlags);
  try {
    const before = sync.fstatSync(handle, {bigint: true});
    if (!sameRead(entry, before)) throw invalidStore();
    const bytes = Buffer.alloc(Number(entry.size) + 1);
    let position = 0;
    while (position < bytes.length) {
      const count = sync.readSync(handle, bytes, position, bytes.length - position, position);
      if (count === 0) break;
      position += count;
    }
    if (position !== Number(entry.size) || !sameRead(before, sync.fstatSync(handle, {bigint: true}))
      || !sameRead(before, sync.lstatSync(file, {bigint: true}))
      || !statIdentity(root, sync.lstatSync(directory, {bigint: true}))
      || sync.realpathSync(directory) !== directory) throw invalidStore();
    return bytes.subarray(0, position);
  } finally { sync.closeSync(handle); }
}

function load(directory: string) {
  try {
    if (!isPath(directory)) throw invalidStore();
    const bytes = readBytes(directory);
    return {bytes, store: bytes ? decode(bytes) : empty()};
  } catch (error) {
    if (error instanceof ModelLibraryError && error.code === 'STORE_NEWER') throw error;
    throw invalidStore();
  }
}

async function publish(directory: string, store: Library, previous: Buffer | null, check: Check, published: Check) {
  const bytes = Buffer.from(JSON.stringify(store) + '\n');
  if (bytes.length > MAX_BYTES) throw libraryError('There are too many saved model settings.');
  decode(bytes);
  const file = path.join(directory, STORE), stage = file + '.tmp-' + randomUUID();
  let owned: BigIntStats | undefined, renamed = false;
  try {
    check();
    const parent = path.dirname(directory);
    if (sync.realpathSync(parent) !== parent) throw invalidStore();
    if (!sync.lstatSync(directory, {throwIfNoEntry: false})) sync.mkdirSync(directory, {mode: 0o700});
    const root = sync.lstatSync(directory, {bigint: true});
    requireStoreStat(root, true);
    if (sync.realpathSync(directory) !== directory) throw invalidStore();
    const handle = await fs.open(stage, 'wx', 0o600);
    try {
      owned = await handle.stat({bigint: true});
      await handle.writeFile(bytes);
      await handle.sync();
    } finally { await handle.close(); }
    const current = readBytes(directory);
    if (current === null ? previous !== null : !previous?.equals(current)) {
      throw libraryError('Model settings changed. Try again.');
    }
    const entry = sync.lstatSync(stage, {bigint: true});
    requireStoreStat(entry, false);
    if (!statIdentity(owned, entry) || !statIdentity(root, sync.lstatSync(directory, {bigint: true}))) throw invalidStore();
    check();
    sync.renameSync(stage, file);
    renamed = true;
    published();
    const parentHandle = sync.openSync(directory, sync.constants.O_RDONLY | sync.constants.O_NOFOLLOW);
    try { sync.fsyncSync(parentHandle); } finally { sync.closeSync(parentHandle); }
    if (!load(directory).bytes?.equals(bytes)) throw libraryError('Model settings changed. Reload Models.');
  } catch (error) {
    if (renamed) {
      // The rename is visible even if the directory sync failed. Reconcile from the same
      // authoritative reader that each subsequent model admission uses.
      const current = load(directory);
      if (!current.bytes?.equals(bytes)) throw libraryError('Model settings changed. Reload Models.');
      throw libraryError('Model settings were written. Disk durability is uncertain. Reload Models.');
    }
    if (owned) try { discardOwnedStage(stage, owned); } catch { /* Retain disputed output. */ }
    if (error instanceof ModelLibraryError) throw error;
    throw libraryError('Model settings could not be saved safely.');
  }
}

async function defaultSources(): Promise<BuiltInSource[]> {
  const home = os.homedir();
  const hfHome = process.env.HF_HOME || path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'huggingface');
  const dataRoot = (await readConfig()).dataRoot;
  const cache = process.env.HF_HUB_CACHE || process.env.HUGGINGFACE_HUB_CACHE || path.join(hfHome, 'hub');
  const expand = (value: string) => value.startsWith('~/') ? path.join(home, value.slice(2)) : value;
  return [{directory: expand(cache)}, {directory: path.join(dataRoot, 'models')}];
}

const GIB = 1024 ** 3;

// A draft has no conversation ID until first Send. Keep the revision valid for that
// transition, but never for a different workspace, access level or store revision.
function codingRevision(revision: string, access: string, scopeKey = '') {
  return fingerprint('zeroos-coding-model-selection', revision, access, scopeKey);
}

function overrideKey(access: string, conversationId: string, scopeKey = '') {
  if (typeof access !== 'string' || Buffer.byteLength(access) > 1024 || !access
    || typeof conversationId !== 'string' || Buffer.byteLength(conversationId) > 512 || !conversationId
    || typeof scopeKey !== 'string' || Buffer.byteLength(scopeKey) > 4096) {
    throw libraryError('Choose a Coding chat first.');
  }
  return fingerprint('zeroos-coding-model-chat', scopeKey, access, conversationId);
}

export function createModelLibrary({
  configurationDirectory = () => path.dirname(configFilePath()),
  builtInSources = defaultSources,
  captureMediaSelection = captureMediaWorkspace,
  restrictedRoots = async () => {
    const {dataRoot} = await readConfig();
    return {dataRoot, modelRoot: path.join(dataRoot, 'models')};
  },
  pickFolder = browseModelFolder,
  volumeForPath = volumeForModelDirectory,
  observeFolder = observeModelFolder,
  systemDataUuid = (directory, identity) => stableIdentity({
    path:directory, dev:Number(identity.device), ino:Number(identity.inode),
  }).volume?.uuid.toLowerCase() ?? null,
  findVolume = readModelVolume,
  totalMemory = os.totalmem,
  compatibleLoader = async () => {
    const {checkRuntimeRelease} = await import('./runtimePrerequisites.js');
    return (await checkRuntimeRelease('mlx')).comparison === 'matches';
  },
  ramPolicy = () => {
    const selected = getCachedRuntimePreferences().ram;
    const totalGb = totalMemory() / GIB;
    return totalGb === selected.totalGb ? selected : {limits:defaultRamLimits(totalGb)};
  },
}: Options = {}) {
  const {prove:proveLocal, lookup:cachedLocal} = createLocalTransformerVerifier();

  function enableMedia(store: Library, directory: string) {
    const guard = captureMediaSelection(directory);
    if (!guard) throw libraryError('This installation could not confirm the workspace for media models.');
    guard();
    if (store.version === 1) {
      store.version = 2;
      store.assignments = {...store.assignments, vision:null, image:null};
    }
    return guard;
  }
  function fitOnMac(memory: number | null, total: number): ModelFit {
    if (memory === null || !Number.isFinite(total) || total <= 0) return 'unknown';
    // 206 fix 4: the same "model + reserve" rule the load uses, applied to the Mac's installed memory.
    return modelFitsWithReserve(memory / GIB, total / GIB, ramPolicy().limits) ? 'fits' : 'too-large';
  }
  let writer: Promise<unknown> = Promise.resolve();
  function serialize<T>(operation: () => Promise<T>) {
    const pending = writer.then(operation);
    writer = pending.catch(() => undefined);
    return pending;
  }

  type Selected = {row:Candidate; variant:Variant; files:()=>void; choice:FirstRunChoice; required:number};
  type Authority = {sessionId:string;check():void};
  type PendingOffer = {id:string;digest:string;session:string;epoch:object;expires:number;pin:string;
    revision:string;priorWrite:string;dataRoot:string;chat:Selected;coding:Selected|null;issuing:()=>void};
  const pending = new Map<string,PendingOffer>();
  let writeRevision = 0;
  const selectionEpoch = randomUUID();
  function selectionRevision(directory: string, bytes: Buffer | null) {
    const stamps = [directory, path.join(directory, 'config.json'), path.join(directory, STORE)].map((file, index) => {
      const row = sync.lstatSync(file, {bigint: true, throwIfNoEntry: false});
      return row && [row.dev, row.ino, row.birthtimeNs, ...(index ? [row.size, row.ctimeNs, row.mtimeNs] : [])].map(String);
    });
    return fingerprint(selectionEpoch, directory, String(writeRevision), JSON.stringify(stamps),
      bytes ? createHash('sha256').update(bytes).digest('hex') : 'absent');
  }

  function checkSelection(directory: string, expected: string) {
    if (directory !== configurationDirectory() || selectionRevision(directory, readBytes(directory)) !== expected) {
      throw libraryError('Model settings changed. Reload Models and choose again.');
    }
  }

  type RolePin = {storeRevision: string; version: number};
  const mediaPins: Partial<Record<MediaRole,RolePin>> = {};
  const roles = ['vision','image'] as const;
  const observedMedia: Partial<Record<MediaRole,{id:string; check:Check}>> = {};

  function roleContents(store: Library, role: MediaRole) {
    const id = store.assignments[role];
    const approval = store.approvals.find(row=>row.id === id);
    return JSON.stringify([id, approval, store.folders.find(row=>row.id === approval?.folderId)]);
  }

  function publishLibrary(directory: string, store: Library, previous: Buffer | null, check: Check) {
    const original = previous ? decode(previous) : empty();
    const before = selectionRevision(directory,previous);
    return publish(directory,store,previous,check,() => {
      writeRevision++;
      const after = selectionRevision(directory,readBytes(directory));
      for (const role of roles) {
        const pin = mediaPins[role];
        if (!pin) continue;
        if (pin.storeRevision !== before || roleContents(original,role) !== roleContents(store,role)) {
          pin.version++;
          delete observedMedia[role];
        }
        pin.storeRevision = after;
      }
    });
  }

  function captureMediaRole(directory: string, role: MediaRole, bytes: Buffer | null) {
    const revision = selectionRevision(directory,bytes);
    let pin = mediaPins[role];
    if (!pin || pin.storeRevision !== revision) {
      pin = {storeRevision:revision, version:(pin?.version ?? 0)+1};
      mediaPins[role] = pin;
    }
    const version = pin.version;
    return () => {
      if (mediaPins[role] !== pin || pin.version !== version) throw unavailable();
      checkSelection(directory,pin.storeRevision);
    };
  }

  function captureModelFiles(directory: string, profileId: string): Check {
    const profile = mediaProfiles.find(row=>row.id === profileId);
    if (!profile) throw unavailable();
    const paths = new Set([directory]);
    for (const row of profile.files) {
      const file = path.join(directory,row.file);
      paths.add(path.dirname(file));
      paths.add(file);
    }
    const identity = (file: string) => {
      const stat = sync.statSync(file,{bigint:true});
      const link = sync.lstatSync(file,{bigint:true});
      return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs,link.ino,link.ctimeNs].join('/');
    };
    const previous = [...paths].map(file=>[file,identity(file)] as const);
    return () => {
      if (previous.some(([file,stamp])=>identity(file) !== stamp)) throw unavailable();
    };
  }

  const changedOffer = () => libraryError('The model offer changed. Review it again.');
  function revision(directory:string, dataRoot:string, bytes:Buffer|null, trackAbsent:boolean) {
    if (!dataRoot || configurationDirectory() !== directory) throw changedOffer();
    function stamp(file:string, content:boolean) {
      const row = sync.lstatSync(file,{bigint:true,throwIfNoEntry:false});
      if (!row) return null;
      if (sync.realpathSync(file)!==file) throw changedOffer();
      return [row.dev,row.ino,row.birthtimeNs,...(content?[row.size,row.ctimeNs,row.mtimeNs]:[])].map(String);
    }
    const root=stamp(directory,trackAbsent && bytes === null),data=stamp(dataRoot,false);
    if (!root || !data) throw changedOffer();
    return fingerprint(directory,dataRoot,JSON.stringify([root,data,stamp(path.join(directory,STORE),true),
      stamp(path.join(directory,'config.json'),true)]),String(writeRevision),bytes?createHash('sha256').update(bytes).digest('hex'):'absent');
  }

  async function firstRunOffer(admin:Authority, check:Check, epoch:object,
    preferred?:{chatId:string;codingId:string|null}):Promise<FirstRunResult> {
    admin.check();check();
    const catalog=releaseVariants();
    pending.delete(admin.sessionId);
    if (!catalog) return {state:'release-list-unavailable'};
    if (!catalog.variants.length) return {state:'no-qualified-model'};
    const directory=configurationDirectory(), {store,bytes}=load(directory);
    if (store.assignments.chat || !await compatibleLoader()) return {state:'not-offered'};
    const {dataRoot} = await restrictedRoots();
    if (!dataRoot) throw changedOffer();
    const prior=revision(directory,dataRoot,bytes,true);
    const priorWrite=revision(directory,dataRoot,bytes,false);
    const candidates:Selected[]=[];
    const total=totalMemory();
    for (const row of (await inventory(store)).models.values()) {
      check();
      if (!row.artifact || !row.found.identity || row.view.availability!=='available' || row.view.fit!=='fits') continue;
      const artifact=row.artifact;
      const localNeed=row.view.memoryBytes;
      if (!localNeed) continue;
      const matches=catalog.variants.filter(v=>v.weightBytes===row.view.sizeBytes &&
        total>=v.testedMemoryGiB*GIB && fitOnMac(Math.max(v.memoryBytes,localNeed),total)==='fits' &&
        (artifact.modelSnapshot ? v.layout==='hf-snapshot' && v.revision===artifact.modelSnapshot &&
          path.basename(path.dirname(path.dirname(artifact.modelPath)))==='models--'+v.repository.replace('/','--')
          : v.layout==='approved-directory'));
      if (!matches.length) continue;
      try {
        const measured=await measureVariant(artifact.modelPath,matches[0],check);
        const exact=matches.filter(v=>v.closureSHA256===measured.digest);
        if (exact.length!==1) continue;
        const candidate=exact[0],required=Math.max(candidate.memoryBytes,localNeed);
        candidates.push({row,variant:candidate,required,files:measured.checkFiles,choice:{id:row.view.id,
          name:candidate.name,variant:candidate.variant,revision:candidate.revision}});
      } catch {check();}
    }
    check();admin.check();
    if (dataRoot !== (await restrictedRoots()).dataRoot || prior!==revision(directory,dataRoot,load(directory).bytes,true)) throw changedOffer();
    candidates.sort((a,b)=>a.required-b.required || a.choice.id.localeCompare(b.choice.id));
    const chats=candidates.filter(c=>c.variant.chatEvidence), codings=store.assignments.coding?[]:candidates.filter(c=>c.variant.codingEvidence);
    if (!chats.length) return {state:'no-qualified-model'};
    const chat=preferred?chats.find(c=>c.choice.id===preferred.chatId):chats[0];
    const coding=preferred?(preferred.codingId?codings.find(c=>c.choice.id===preferred.codingId):null):
      codings.find(c=>c===chat)??codings[0]??null;
    if (!chat || coding===undefined) throw changedOffer();
    const issued={chat:chat.choice,coding:coding?.choice??null};
    const id=randomUUID(),digest=fingerprint(id,catalog.pin,admin.sessionId,prior,JSON.stringify(issued),
      chat.row.artifact!.approvalFingerprint,coding?.row.artifact?.approvalFingerprint??'');
    for (const [session,token] of pending) if (token.expires<=Date.now()) pending.delete(session);
    if (pending.size>=32) pending.delete(pending.keys().next().value!);
    pending.set(admin.sessionId,{id,digest,session:admin.sessionId,epoch,expires:Date.now()+120000,pin:catalog.pin,
      revision:prior,priorWrite,dataRoot,chat,coding,issuing:admin.check});
    return {state:'offer',offerId:id,digest,...issued,choices:{chat:chats.map(c=>c.choice),coding:codings.map(c=>c.choice)}};
  }

  function confirmFirstRun(admin:Authority, check:Check, epoch:object, id:string,digest:string, transition:Check) {
    const offer=pending.get(admin.sessionId);
    if (!offer || offer.id!==id || offer.digest!==digest || offer.epoch!==epoch) throw changedOffer();
    pending.delete(admin.sessionId);
    return serialize(async()=>{
      const stillCurrent=()=>{
        check();admin.check();offer.issuing();transition();
        if (Date.now()>=offer.expires || releaseVariants()?.pin!==offer.pin) throw changedOffer();
      };
      stillCurrent();
      const directory=configurationDirectory(),{store,bytes}=load(directory);
      if (store.assignments.chat || (offer.coding && store.assignments.coding) || (await restrictedRoots()).dataRoot!==offer.dataRoot || revision(directory,offer.dataRoot,bytes,true)!==offer.revision) throw changedOffer();
      const selected=new Map<string,Selected>([[offer.chat.choice.id,offer.chat]]);
      if (offer.coding) selected.set(offer.coding.choice.id,offer.coding);
      for (const selectedRow of selected.values()) {
        const {row,required}=selectedRow;
        if (!row.artifact || !row.found.identity || fitOnMac(required,totalMemory())!=='fits') throw changedOffer();
        const current=await verify(row.found.folder,row.found.identity,row.relative,row.artifact.approvalFingerprint,undefined,'observation');
        recordApproval(store, {id:row.view.id,folderId:row.found.folder.id,relative:row.relative,identity:row.found.identity,
          details:row.artifact.details}, row.found.folder, current);
      }
      store.assignments.chat=offer.chat.choice.id;
      if (offer.coding) store.assignments.coding=offer.coding.choice.id;
      if (!await compatibleLoader() || revision(directory,offer.dataRoot,readBytes(directory),true)!==offer.revision) throw changedOffer();
      await publishLibrary(directory,store,bytes,()=>{
        stillCurrent();
        if (revision(directory,offer.dataRoot,readBytes(directory),false)!==offer.priorWrite) throw changedOffer();
        for (const item of selected.values()) {
          if (totalMemory() < item.variant.testedMemoryGiB * GIB || fitOnMac(item.required,totalMemory()) !== 'fits') throw changedOffer();
          item.files();
        }
      });
      const saved = revision(directory,offer.dataRoot,readBytes(directory),false);
      // The writer is now free. A simultaneous reassignment or revocation invalidates
      // this specific post-save load, even if the same model ID is selected again.
      return (model?:Pick<ApprovedLocalModel,'id'|'modelFingerprint'>) => {
        check(); admin.check(); transition();
        if (revision(directory,offer.dataRoot,readBytes(directory),false)!==saved ||
            model && (model.id!==offer.chat.choice.id || model.modelFingerprint!==offer.chat.row.artifact!.modelFingerprint)) {
          throw changedOffer();
        }
        offer.chat.files();
      };
    });
  }

  async function allowed(directory: string) {
    const {dataRoot, modelRoot} = await restrictedRoots();
    // macOS exposes an additional namespace for the same APFS Data volume.
    // Do not select that alias to work around the protected canonical roots.
    return isPath(directory) && !['/', '/Volumes', os.homedir()].includes(directory)
      && !contained('/System/Volumes/Data', directory)
      && !overlaps(directory, configurationDirectory())
      && (!dataRoot || !overlaps(directory, dataRoot) || !!modelRoot && contained(modelRoot, directory));
  }

  // System Data pins use the entire canonical path relative to /. An external
  // source is relative to its own mount, never the complete system path.
  function systemPin(folder: Folder, identity:ModelFolderIdentity | null) {
    return identity?.volume?.relative === folder.directory.slice(1);
  }

  function durablePin(folder: Folder, identity: ModelFolderIdentity): ModelFolderIdentity {
    const relative = folder.directory.slice(1);
    if (!identity.device || !relativeModelPath(relative)) return identity;
    const uuid = systemDataUuid(folder.directory, identity);
    if (!uuid || !VOLUME.test(uuid)) return identity;
    return {...identity, device:null, volume:{uuid, relative}};
  }

  // Built-ins derive authority from each approval. A picked folder has its own
  // registration as well. Never replace it with a conflicting model identity.
  function approvedFolder(folder: Folder, identity: ModelFolderIdentity): Folder {
    if (folder.builtIn) return {...folder, identity};
    return folder.identity && sameModelFolder(folder.identity, identity) ? folder : {...folder, identity:null};
  }

  async function sources(store: Library): Promise<Folder[]> {
    const built: Folder[] = [];
    for (const {directory, exact} of await builtInSources()) {
      if (!await allowed(directory) || built.some(row => contained(row.directory, directory))) continue;
      const id = fingerprint('zeroos-model-source', directory);
      const candidates = store.approvals.filter(row => row.folderId === id);
      const previous = candidates.find(row => row.identity.volume?.relative === directory.slice(1)) ?? candidates[0];
      const identity = previous ? previous.identity : await observeFolder(directory, volumeForPath).catch(() => null);
      built.push({id, name: safeModelName(path.basename(directory), 'Local models'), directory, identity, builtIn: true, exact});
    }
    return [...built, ...store.folders];
  }

  async function locate(folder: Folder): Promise<FoundFolder> {
    const result = {folder, location: null, identity: null} as const;
    const pinned = folder.identity;
    if (!pinned) return {...result, availability: 'changed'};
    let directory = folder.directory;
    const system = systemPin(folder, pinned);
    if (pinned.volume && !system) {
      const relative = pinned.volume.relative;
      if (relative !== '.' && !folder.directory.endsWith('/' + relative)) return {...result, availability:'changed'};
      const volume = await findVolume(pinned.volume.uuid).catch(() => null);
      if (!volume || volume.uuid.toLowerCase() !== pinned.volume.uuid) return {...result, availability: 'disconnected'};
      directory = path.resolve(volume.mount, pinned.volume.relative);
    }
    if (!await allowed(directory)) return {...result, availability: 'changed'};
    try {
      const identity = await observeFolder(directory, volumeForPath);
      if (system ? identity.device && sameModelFolder(durablePin(folder, identity), pinned) : sameModelFolder(identity, pinned)) {
        return {folder, location: directory, identity, availability: 'available'};
      }
    } catch { /* A missing or replaced folder cannot supply files. */ }
    return {...result, availability: 'changed'};
  }

  async function legacyRenewal(source:FoundFolder, approval:Approval):Promise<Candidate | null> {
    const {folder} = source, old = approval.identity;
    if (!folder.builtIn || !old.device || !await allowed(folder.directory)) return null;
    try {
      const current = await observeFolder(folder.directory, volumeForPath);
      if (!current.device || current.device === old.device || old.inode !== current.inode || old.birth !== current.birth) return null;
      const pin = durablePin(folder, current);
      if (!systemPin(folder, pin) || folder.identity?.volume && !sameModelFolder(pin, folder.identity)) return null;
      // A legacy device number cannot authorize a scan of this source. Inspect only the
      // individually approved leaf, and keep it unavailable until new explicit approval.
      const artifact = await verify(folder, pin, approval.relative, approval.fingerprint, approval.profile);
      const mediaRole = approval.profile ? 'image' : undefined;
      if (mediaRole && !captureMediaSelection(configurationDirectory())) return null;
      return {found:{...source, location:folder.directory, identity:pin}, relative:approval.relative, artifact,
        view:{...approval.details, ...(mediaRole ? {mediaRole} : {}), id:approval.id, folderId:folder.id, approved:true,
          fit:fitOnMac(approval.details.memoryBytes,totalMemory()), availability:'changed', reapprovalAvailable:true, approvalVolumeChanged:true}};
    } catch { return null; }
  }

  async function inventory(store: Library, offerRevision?: string) {
    const found = await Promise.all((await sources(store)).map(locate));
    const approved = new Map(store.approvals.map(row => [row.id, row]));
    const models = new Map<string, Candidate>();
    const folderViews: ModelFolderView[] = [];
    const total = totalMemory();
    for (const source of found) {
      const {folder, location, identity} = source;
      if (!folder.builtIn || location || store.approvals.some(row => row.folderId === folder.id)) {
        folderViews.push({id: folder.id, name: folder.name, builtIn: folder.builtIn,
          ...(location && !folder.builtIn && folder.identity?.device && !folder.identity.volume ? {recheckAfterRestart: true} : {}),
          external: !!folder.identity?.volume && !systemPin(folder, folder.identity), available: !!location});
      }
      if (!location || !identity || !folder.identity) continue;
      let rows: DiscoveredModel[] = [];
      try {
        if (folder.exact) {
          const artifact = await inspectModelArtifact(location, location, true);
          rows = [{relative: '.', details: artifact.details, artifact}];
        } else rows = await discoverLocalModels(location);
        const after = await locate(folder);
        if (after.location !== location || !after.identity || !sameModelFolder(after.identity, identity)) continue;
      } catch { continue; }
      const durable = folder.builtIn ? durablePin(folder, identity) : folder.identity;
      for (const candidate of rows) {
        const id = modelId(folder.id, candidate.relative), previous = approved.get(id);
        if (previous && !approvedFolder(folder, previous.identity).identity) continue;
        const differentFolder = previous && !sameModelFolder(identity, previous.identity) && !sameModelFolder(durable, previous.identity);
        if (differentFolder && systemPin(folder, durable)) continue;
        // Listing a folder must never stream every multi-GB model. A cold
        // selection is unverified until resolveMedia checks the persisted pin.
        const priorLocal = previous?.profile && previous.details.architecture === LOCAL_IMAGE;
        const localCandidate = priorLocal && !differentFolder && !folder.builtIn
          && candidate.artifact?.localTransformerAvailable ? candidate.artifact : undefined;
        const proof = localCandidate && cachedLocal(localCandidate);
        const verifyOnLoad = !!localCandidate && !proof;
        const changed = previous && (differentFolder || !candidate.artifact || (priorLocal
          ? !localCandidate || !!proof && !matchesApproval(proof,previous.fingerprint)
          : !matchesApproval(candidate.artifact, previous.fingerprint)));
        const details = priorLocal ? previous.details : candidate.details;
        const mediaRole = priorLocal ? 'image' : candidate.artifact?.mediaProfile === 'qwen3-vl-2b-4bit-mlx' ? 'vision' :
          candidate.artifact?.mediaProfile ? 'image' : undefined;
        const selectable = mediaRole !== 'image' || !!captureMediaSelection(configurationDirectory());
        models.set(id, {found: source, relative: candidate.relative, artifact: candidate.artifact,
          view: {...details, ...(verifyOnLoad ? {verifyOnLoad:true} : {}), ...(offerRevision && !previous && !folder.builtIn && candidate.artifact?.localTransformerAvailable ? {
            localTransformerOffer:fingerprint('local-transformer-offer',offerRevision,id,candidate.artifact.modelFingerprint),
            name:safeModelName(path.basename(candidate.artifact.modelPath)),
          } : {}),
            ...(mediaRole ? {mediaRole} : {}), id, folderId: folder.id, approved: !!previous, fit: fitOnMac(details.memoryBytes, total),
            ...(changed && candidate.artifact && selectable && previous?.details.architecture !== LOCAL_IMAGE ? {reapprovalAvailable: true} : {}),
            availability: changed ? 'changed' : selectable && candidate.artifact ? 'available' : 'unsupported'}});
      }
    }
    for (const approval of store.approvals) {
      if (models.has(approval.id)) continue;
      const source = found.find(row => row.folder.id === approval.folderId) ?? {
        folder: {id: approval.folderId, name: 'Local models', directory: '', identity: approval.identity, builtIn: true},
        location: null, identity: null, availability: 'changed',
      };
      const renewal = await legacyRenewal(source, approval);
      if (renewal) {
        models.set(approval.id, renewal);
        continue;
      }
      const availability: ModelAvailability = source.availability === 'disconnected' ? 'disconnected' : 'changed';
      models.set(approval.id, {found: source, relative: approval.relative,
        view: {...approval.details, ...(approval.profile ? {mediaRole:'image' as const} : {}), id: approval.id, folderId: approval.folderId, approved: true,
          fit: fitOnMac(approval.details.memoryBytes, total), availability}});
    }
    return {folderViews, models};
  }

  async function view(store: Library, selectionRevision: string): Promise<ModelLibraryView> {
    const {folderViews, models} = await inventory(store, selectionRevision);
    return {folders: folderViews, models: [...models.values()].map(row => row.view).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
      mediaSetupAvailable: !!captureMediaSelection(configurationDirectory()),
      assignments: store.assignments, autoPick: store.autoPick, selectionRevision};
  }

  function revoke(store: Library, id: string) {
    store.approvals = store.approvals.filter(row => row.id !== id);
    store.overrides = store.overrides.filter(row => row.modelId !== id);
    for (const role of [...MODEL_ROLES, 'vision', 'image'] as const) if (store.assignments[role] === id) store.assignments[role] = null;
  }

  function recordApproval(store: Library, observed: Omit<Approval, 'fingerprint'>, folder: Folder, artifact: ModelArtifact) {
    // Manual approvals use the registration checked by verify. A later UUID
    // observation cannot silently upgrade a device-only registration.
    const identity = folder.builtIn ? durablePin(folder, observed.identity) : folder.identity;
    if (!identity) throw unavailable();
    const approval = {...observed, identity,
      fingerprint: artifact.inventoryFingerprint ?? artifact.approvalFingerprint};
    const index = store.approvals.findIndex(row => row.id === approval.id);
    const previous = store.approvals[index];
    if (previous && matchesApproval(artifact, previous.fingerprint) &&
        (sameModelFolder(previous.identity, approval.identity) || sameModelFolder(previous.identity, observed.identity))) {
      store.approvals[index] = approval;
      return;
    }
    if (previous) revoke(store, approval.id);
    store.approvals.push(approval);
  }

  async function getModelLibrary() {
    const directory = configurationDirectory(), {store, bytes} = load(directory);
    return view(store, selectionRevision(directory, bytes));
  }

  async function updateModelLibrary(input: unknown, check: Check): Promise<ModelLibraryView> {
    const action = parseAction(input);
    const directory = configurationDirectory();
    check();
    const originalRoot = sync.lstatSync(directory, {bigint: true, throwIfNoEntry: false});
    if (originalRoot) requireStoreStat(originalRoot, true);
    const expected = action.action === 'approve-local-image' ? selectionRevision(directory, readBytes(directory)) : action.action === 'assign'
      ? action.selectionRevision ?? selectionRevision(directory, readBytes(directory)) : undefined;
    const picked = action.action === 'choose-folder' ? await pickFolder().catch(error => {
      if (error instanceof FolderPickerTimedOut) throw libraryError('The folder picker timed out. Click Choose folder again.');
      throw libraryError('The folder picker could not open. Try again.');
    }) : null;
    if (picked?.cancelled) { check(); return getModelLibrary(); }
    return serialize(async () => {
      check();
      if (directory !== configurationDirectory()) throw invalidStore();
      const currentRoot = sync.lstatSync(directory, {bigint: true, throwIfNoEntry: false});
      if (originalRoot && (!currentRoot || !statIdentity(originalRoot, currentRoot))) throw invalidStore();
      const {store, bytes} = load(directory);
      if (expected !== undefined) checkSelection(directory, expected);
      let checkMedia: Check | undefined;
      switch (action.action) {
        case 'choose-folder': {
          if (!picked || picked.cancelled || !await allowed(picked.path)) throw libraryError('Choose a folder that contains local models.');
          const info = await observeModelFolder(picked.path, volumeForPath).catch(() => null);
          if (!info) throw libraryError('The selected folder could not be verified.');
          const existing = await sources(store);
          for (const folder of existing) {
            const source = await locate(folder);
            if (source.location && overlaps(picked.path, source.location)) throw libraryError('This folder is already covered by a model folder.');
            if (folder.identity && sameModelFolder(folder.identity, info)) throw libraryError('This folder is already listed.');
          }
          if (store.folders.length >= MAX_FOLDERS) throw libraryError('There are too many model folders.');
          const added: Folder = {id: fingerprint('zeroos-owner-model-folder', randomUUID()),
            name: safeModelName(path.basename(picked.path), 'Model folder'), directory: picked.path, identity: info, builtIn: false};
          added.identity = durablePin(added, info);
          const checked = await locate(added);
          if (checked.location !== picked.path || !checked.identity || !sameModelFolder(info, checked.identity)) throw unavailable();
          store.folders.push(added);
          break;
        }
        case 'remove-folder': {
          if (!store.folders.some(row => row.id === action.folderId)) throw libraryError('Choose an added model folder.');
          store.folders = store.folders.filter(row => row.id !== action.folderId);
          for (const approval of store.approvals) if (approval.folderId === action.folderId) revoke(store, approval.id);
          break;
        }
        case 'approve-local-image':
        case 'approve': {
          const row = (await inventory(store, expected)).models.get(action.modelId);
          if (!row?.artifact || !row.found.identity || !row.found.location) throw unavailable();
          const {found, artifact, relative} = row;
          const identity = row.found.identity;
          const imageProfile = artifact.mediaProfile && artifact.mediaProfile !== 'qwen3-vl-2b-4bit-mlx' ? artifact.mediaProfile : undefined;
          if (imageProfile) checkMedia = enableMedia(store, directory);
          const local = action.action === 'approve-local-image';
          if (local && action.offer !== row.view.localTransformerOffer) throw changedOffer();
          // Hold the observation from before the first await through publication.
          if (local) {
            if (!imageProfile || !checkMedia) throw unavailable();
            const stillCurrent = captureModelFiles(artifact.modelPath, imageProfile);
            const workspace = checkMedia;
            checkMedia = () => { workspace(); stillCurrent(); };
          }
          const current = await verify(found.folder, identity, relative, artifact.approvalFingerprint, imageProfile, 'observation', local);
          if (local && current.localTransformer?.length !== 2) throw unavailable();
          if (store.approvals.length >= MAX_APPROVALS && !row.view.approved) throw libraryError('There are too many approved models.');
          recordApproval(store, {id: action.modelId, folderId: found.folder.id, identity, relative,
            details: current.details, ...(imageProfile ? {profile:imageProfile} : {})}, found.folder, current);
          break;
        }
        case 'remove': revoke(store, action.modelId); break;
        case 'assign':
          if (action.role === 'vision' || action.role === 'image') {
            if (action.modelId === null && !store.assignments[action.role]) return getModelLibrary();
            checkMedia = enableMedia(store, directory);
            if (action.modelId) await resolveMedia(store, action.role, action.modelId, true);
            store.assignments[action.role] = action.modelId;
            break;
          }
          if (action.modelId === null && store.assignments[action.role] === null) return getModelLibrary();
          if (action.modelId) await resolveApproved(store, action.modelId);
          store.assignments[action.role] = action.modelId;
          break;
        case 'auto-pick': store.autoPick = action.enabled; break;
      }
      await publishLibrary(directory, store, bytes, () => {
        check();
        checkMedia?.();
        if (expected !== undefined) checkSelection(directory, expected);
      });
      return getModelLibrary();
    });
  }

  async function verify(folder: Folder, identity: ModelFolderIdentity, relative: string, expected: string,
    profile?: ImageProfile, input: 'approval' | 'observation' = 'approval', local = false) {
    // During approval, verify both the picked folder registration and the
    // current operation's raw device observation. Do not persist the latter.
    const observed = input === 'observation' && !folder.builtIn;
    const pinned = observed ? folder : approvedFolder(folder, identity);
    const first = await locate(pinned);
    if (first.availability === 'disconnected') throw libraryError('The selected model is unavailable because its drive is disconnected.');
    if (!first.location || !first.identity || (observed && !sameModelFolder(identity, first.identity))) throw unavailable();
    try {
      const dir = path.resolve(first.location,relative);
      // Include the full image hash during explicit approval between the same
      // two folder probes as the artifact check.
      if (local && (folder.builtIn || !supportsLocalTransformer(profile))) throw unavailable();
      const stillCurrent = local && profile ? captureModelFiles(dir,profile) : undefined;
      const offer = profile ? await inspectMediaArtifact(dir, first.location, !local && input === 'observation')
        : await inspectModelArtifact(dir, first.location);
      if (!offer || (profile && offer.mediaProfile !== profile)) throw unavailable();
      const artifact = local ? await proveLocal(offer, first.location, input === 'observation') : offer;
      const last = await locate(pinned);
      stillCurrent?.();
      if (last.location === first.location && last.identity && sameModelFolder(first.identity, last.identity)
        && matchesApproval(local && input === 'observation' ? offer : artifact, expected)) {
        return {...artifact, sourceLocation:first.location, sourceIdentity:first.identity};
      }
    } catch { /* Only safe, plain availability errors leave the model library. */ }
    throw unavailable();
  }

  async function resolveApproved(store: Library, id: string): Promise<ApprovedLocalModel> {
    const approval = store.approvals.find(row => row.id === id);
    if (!approval || approval.profile) throw libraryError('Approve this model in Settings before using it.');
    const folder = (await sources(store)).find(row => row.id === approval.folderId);
    if (!folder) throw unavailable();
    const artifact = await verify(folder, approval.identity, approval.relative, approval.fingerprint);
    if (fitOnMac(approval.details.memoryBytes, totalMemory()) !== 'fits') {
      throw libraryError('This model is too big to use on this computer.');
    }
    return {...approval.details, id, modelPath: artifact.modelPath,
      modelSnapshot: artifact.modelSnapshot ?? fingerprint(id, approval.fingerprint).slice(0, 40),
      modelFingerprint: artifact.modelFingerprint, locatorKind: artifact.modelSnapshot ? 'hf-snapshot' : 'approved-directory',
      async revalidate() {
        const current = await verify(folder, approval.identity, approval.relative, approval.fingerprint);
        if (current.modelPath !== artifact.modelPath || current.modelFingerprint !== artifact.modelFingerprint) throw unavailable();
      }};
  }

  async function resolveMedia(store: Library, role: MediaRole, id: string, confirmFiles: boolean) {
    const approval = store.approvals.find(row=>row.id===id);
    if (!approval || (role==='image')!==!!approval.profile) throw unavailable();
    const folder = (await sources(store)).find(row=>row.id===approval.folderId);
    if (!folder) throw unavailable();
    const local = role === 'image' && approval.details.architecture === LOCAL_IMAGE;
    const artifact = await verify(folder,approval.identity,approval.relative,approval.fingerprint,approval.profile,'approval',local);
    const stillCurrent = local && approval.profile ? captureModelFiles(artifact.modelPath,approval.profile) : undefined;
    const offer = await inspectMediaArtifact(artifact.modelPath, artifact.sourceLocation, !local && confirmFiles);
    const media = local && offer ? await proveLocal(offer, artifact.sourceLocation, confirmFiles) : offer;
    if (role === 'image' && (!media || media.modelFingerprint !== artifact.modelFingerprint
        || media.approvalFingerprint !== approval.fingerprint)) throw unavailable();
    const located = await locate(approvedFolder(folder, approval.identity));
    stillCurrent?.();
    if (located.location !== artifact.sourceLocation || !located.identity || !sameModelFolder(located.identity, artifact.sourceIdentity)) throw unavailable();
    if (!media?.mediaProfile || media.mediaProfile !== (role==='image'?approval.profile:'qwen3-vl-2b-4bit-mlx')) throw unavailable();
    if (fitOnMac(local ? media.details.memoryBytes : approval.details.memoryBytes,totalMemory())!=='fits') throw libraryError('This model is too big to use on this computer.');
    return {id, name:approval.details.name, profile:media.mediaProfile, modelPath:artifact.modelPath,
      ...(media.localTransformer ? {localTransformer:media.localTransformer} : {}), modelFingerprint:artifact.modelFingerprint};
  }

  function getSelectedMediaModels() {
    const result: Partial<Record<MediaRole,{id:string; name:string; profile:string; available:boolean}>> = {};
    try {
      const directory = configurationDirectory();
      if (!captureMediaSelection(directory)) return result;
      const {store} = load(directory);
      for (const role of ['vision','image'] as const) {
        const entry = store.approvals.find(row=>row.id === store.assignments[role]);
        if (!entry) continue;
        const observed = observedMedia[role];
        let available = false;
        if (observed?.id === entry.id) {
          try { observed.check(); available = true; } catch { delete observedMedia[role]; }
        }
        result[role] = {id:entry.id, name:entry.details.name, available,
          profile:entry.profile ?? 'qwen3-vl-2b-4bit-mlx'};
      }
    } catch { /* No active settings or workspace. */ }
    return result;
  }

  function captureMediaRequest(role: MediaRole) {
    const directory = configurationDirectory();
    const {store,bytes} = load(directory);
    const guard = captureMediaSelection(directory);
    const checkRole = captureMediaRole(directory,role,bytes);
    const assigned = store.approvals.find(entry=>entry.id === store.assignments[role]);
    return {profile:assigned?.profile, check:() => {
      if (!guard || !assigned) throw libraryError('Choose an approved '+(role === 'image' ? 'Imagine' : 'Vision')+' model in Settings → Models.');
      guard();
      checkRole();
    }};
  }

  async function resolveMediaSelection(role: MediaRole) {
    const directory=configurationDirectory();
    const {store,bytes}=load(directory);
    const id=store.assignments[role];
    if (!id) throw libraryError('Choose an approved '+(role==='vision'?'Vision':'Imagine')+' model in Settings → Models.');
    const guard=captureMediaSelection(directory);
    if (!guard) throw unavailable();
    const checkRole = captureMediaRole(directory,role,bytes);
    const selected = await resolveMedia(store,role,id,false);
    const checkFiles = captureModelFiles(selected.modelPath,selected.profile);
    const check = () => { guard(); checkRole(); checkFiles(); };
    check();
    observedMedia[role] = {id,check};
    function publish<T>(commit: () => Promise<T>): Promise<T> {
      return serialize(async () => {
        check();
        return commit();
      });
    }
    return {...selected,check,checkWorkspace:guard,publish};
  }

  async function refreshMediaAvailability() {
    const choices = getSelectedMediaModels();
    await Promise.all(roles.map(async role => {
      if (choices[role] && !choices[role]?.available) {
        try { await resolveMediaSelection(role); } catch { /* Missing or changed inputs stay unavailable. */ }
      }
    }));
    return getSelectedMediaModels();
  }

  async function resolveApprovedModel(id: string) {
    return resolveApproved(load(configurationDirectory()).store, id);
  }

  async function getCodingModelChoices(access: string, conversationId?: string, scopeKey?: string | null): Promise<CodingModelChoices> {
    const directory = configurationDirectory(), {store, bytes} = load(directory);
    const shown = codingRevision(selectionRevision(directory, bytes), access, scopeKey === null ? 'unverified' : scopeKey);
    // Opaque keys cannot tell us which chat owns an override when identity is unavailable.
    if (scopeKey === null && store.overrides.length) {
      return {models: [], assignment: null, override: null, selectionRevision: shown, autoPick: false, preferenceStatus: 'unverified'};
    }
    const key = conversationId && scopeKey !== null ? overrideKey(access, conversationId, scopeKey) : null;
    const knownFolders = await sources(store);
    const models: CodingModelChoices['models'] = [];
    const memory = totalMemory();
    for (const approval of store.approvals) {
      if (approval.profile) continue;
      const folder = knownFolders.find(row => row.id === approval.folderId);
      let availability: ModelAvailability = 'changed';
      if (folder) {
        const result = await locate(approvedFolder(folder, approval.identity));
        if (result.availability === 'disconnected') availability = 'disconnected';
        else if (result.location) {
          try {
            await verify(folder, approval.identity, approval.relative, approval.fingerprint);
            availability = 'available';
          } catch { /* A changed model is still listed as approved. */ }
        }
      }
      models.push({id: approval.id, name: approval.details.name, availability, fit: fitOnMac(approval.details.memoryBytes, memory)});
    }
    models.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
    if (scopeKey === null) {
      return {models: models.filter(model => model.id === store.assignments.coding), assignment: store.assignments.coding,
        override: null, selectionRevision: shown, autoPick: false, preferenceStatus: 'default-only'};
    }
    return {models, assignment: store.assignments.coding, override: store.overrides.find(row => row.key === key)?.modelId ?? null,
      selectionRevision: shown, autoPick: store.autoPick};
  }

  async function setCodingModelOverride(access: string, conversationId: string, id: string | null, check: Check,
    scopeKey?: string | null, observedRevision?: string) {
    if (scopeKey === null) throw libraryError('Cannot verify this workspace for a chat-specific choice. Reopen zeroOS and try again.');
    const key = overrideKey(access, conversationId, scopeKey);
    const directory = configurationDirectory(), expected = selectionRevision(directory, readBytes(directory));
    if (observedRevision !== undefined && observedRevision !== codingRevision(expected, access, scopeKey)) {
      throw libraryError('Model settings changed. Reload Models and choose again.');
    }
    return serialize(async () => {
      check();
      checkSelection(directory, expected);
      const {store, bytes} = load(directory);
      if (id === null && !store.overrides.some(row => row.key === key)) return getCodingModelChoices(access, conversationId, scopeKey);
      if (id !== null) {
        if (!isId(id)) throw libraryError('Choose a valid model.');
        await resolveApproved(store, id);
      }
      store.overrides = store.overrides.filter(row => row.key !== key);
      if (id !== null) {
        if (store.overrides.length >= MAX_OVERRIDES) throw libraryError('There are too many chat model choices.');
        store.overrides.push({key, modelId: id});
      }
      await publishLibrary(directory, store, bytes, () => {
        check();
        checkSelection(directory, expected);
      });
      return getCodingModelChoices(access, conversationId, scopeKey);
    });
  }

  async function selectModel(role: ModelRole, access?: string, conversationId?: string, scopeKey?: string | null) {
    if (!isRole(role)) throw libraryError('Choose a valid model assignment.');
    const {store} = load(configurationDirectory());
    if (role === 'coding' && scopeKey === null && store.overrides.length) {
      throw libraryError('Cannot verify the saved model choice for this chat. Reopen zeroOS and try again.');
    }
    const key = role === 'coding' && access && conversationId && scopeKey !== null ? overrideKey(access, conversationId, scopeKey) : null;
    const override = key ? store.overrides.find(row => row.key === key)?.modelId : null;
    const id = override ?? store.assignments[role];
    if (!id) return null;
    // An assigned or chosen model that is stale, changed, disconnected or too big is still refused here.
    return {model: await resolveApproved(store, id), source: override ? 'chat-override' as const : 'assignment' as const, autoPick: scopeKey !== null && store.autoPick};
  }

  async function resolveModelSelection(role: ModelRole, access?: string, conversationId?: string, scopeKey?: string | null) {
    const selected = await selectModel(role, access, conversationId, scopeKey).catch(error => {
      if (error instanceof ModelLibraryError && !error.code) {
        throw new ModelLibraryError(error.message, undefined, 'unavailable', role);
      }
      throw error;
    });
    if (!selected) throw new ModelLibraryError('Choose an approved model for ' + role + ' in Settings.', undefined, 'missing', role);
    return selected;
  }

  function getModelAssignments() { return load(configurationDirectory()).store.assignments; }

  // Bounded observation of saved defaults. It never picks a different model or creates an approval.
  async function observeTextSelections(): Promise<Record<ModelRole, TextSelectionObservation>> {
    const directory = configurationDirectory();
    const settings = [directory, path.join(directory, 'config.json'), path.join(directory, STORE)];
    const stat = (name: string) => sync.lstatSync(name, {bigint: true, throwIfNoEntry: false});
    const same = (name: string, before: BigIntStats | undefined) => {
      const current = stat(name);
      return before && current ? sameRead(before, current) : before === current;
    };
    const settingsBefore = settings.map(stat);
    const {store} = load(directory);
    const {dataRoot} = await restrictedRoots();
    const dataBefore = dataRoot ? stat(dataRoot) : undefined;
    if (dataRoot && !dataBefore?.isDirectory()) throw invalidStore();

    async function selected(role: ModelRole): Promise<TextSelectionObservation> {
      const id = store.assignments[role];
      if (!id) return {state: 'unset'};
      const approval = store.approvals.find(row => row.id === id);
      if (!approval) throw invalidStore();
      const fit = fitOnMac(approval.details.memoryBytes, totalMemory());
      if (fit !== 'fits') return {state: 'unavailable', fit};
      try { return {state: 'available', model: await resolveApproved(store, id)}; }
      catch (error) {
        if (error instanceof ModelLibraryError && !error.code) return {state: 'unavailable', fit};
        throw error;
      }
    }

    const [chat, coding, research] = await Promise.all([selected('chat'), selected('coding'), selected('research')]);
    const after = await restrictedRoots();
    const dataNow = dataRoot ? stat(dataRoot) : undefined;
    if (after.dataRoot !== dataRoot || configurationDirectory() !== directory
        || !settings.every((name, index) => same(name, settingsBefore[index]))
        || (dataRoot && (!dataBefore || !dataNow?.isDirectory() || !statIdentity(dataBefore, dataNow)))) throw invalidStore();
    return {chat, coding, research};
  }

  return {firstRunOffer, confirmFirstRun, getModelAssignments, getModelLibrary, updateModelLibrary, getCodingModelChoices, setCodingModelOverride,
    resolveApprovedModel, getSelectedMediaModels, captureMediaRequest, refreshMediaAvailability, resolveMediaSelection, resolveModelSelection, observeTextSelections};
}

export const {
  firstRunOffer, confirmFirstRun, getModelAssignments, getModelLibrary, updateModelLibrary, getCodingModelChoices, setCodingModelOverride,
  resolveApprovedModel, getSelectedMediaModels, captureMediaRequest, refreshMediaAvailability, resolveMediaSelection, resolveModelSelection, observeTextSelections,
} = createModelLibrary();
