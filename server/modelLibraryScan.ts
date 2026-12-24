import {createHash} from 'node:crypto';
import {constants, type BigIntStats} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {LOCAL_IMAGE} from '../shared/contracts/modelLibrary.js';
import {previewImageMemoryBytes, supportsLocalTransformer} from './imageSizes.js';
import {confirmedCommand} from './confirmedCommand.js';
import mediaProfiles from '../shared/media-model-profiles.json' with {type:'json'};
import type {MediaProfile, ModelEntryView} from '../shared/contracts/modelLibrary.js';

export type ModelDetails = Omit<ModelEntryView, 'id' | 'folderId' | 'availability' | 'fit' | 'approved' | 'mediaRole' | 'reapprovalAvailable' | 'approvalVolumeChanged' | 'localTransformerOffer' | 'verifyOnLoad'>;
export type ModelVolume = Readonly<{uuid: string; mount: string}>;
export type ModelFolderIdentity = Readonly<{
  inode: string; birth: string; device: string | null; volume: {uuid: string; relative: string} | null;
}>;
export type ModelArtifact = Readonly<{
  details: ModelDetails;
  modelPath: string;
  modelSnapshot: string | null;
  modelFingerprint: string;
  /** Exact observation for in-progress approvals and existing v1 pins. */
  approvalFingerprint: string;
  /** Stable between scans of the same complete text model inventory. */
  inventoryFingerprint?: string;
  mediaProfile?: MediaProfile;
  localTransformer?: readonly string[];
  localTransformerAvailable?: boolean;
}>;
export type DiscoveredModel = {relative: string; details: ModelDetails; artifact?: ModelArtifact};

const GIB = 1024 ** 3;
const MAX_SCANNED = 12_000;
const MAX_MODELS = 128;
const MAX_DEPTH = 7;
const MAX_INVENTORY = 2_048;
const CONFIG_BYTES = 1024 ** 2;
const INDEX_BYTES = 16 * CONFIG_BYTES;
const SHARD_HEADER_BYTES = CONFIG_BYTES, TOTAL_HEADER_BYTES = 8 * CONFIG_BYTES;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HF_STORE = /^models--[\p{L}\p{N}_.-]+--[\p{L}\p{N}_.-]+$/u;
const HF_COMMIT = /^[0-9a-f]{40}$/;
const BLOB_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const TOKENS = ['tokenizer.json', 'tokenizer.model', 'spiece.model', 'tokenizer.tiktoken', 'tiktoken.model', 'vocab.json'] as const;
const SKIPPED = new Set(['blobs', 'refs', 'node_modules', 'cache', '__pycache__']);
const invalidFiles = () => new Error('The model files could not be verified.');
const unavailableFolder = () => new Error('The model folder is unavailable.');

export function contained(root: string, entry: string) {
  const relative = path.relative(root, entry);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

export function relativeModelPath(value: unknown): value is string {
  return typeof value === 'string' && Buffer.byteLength(value) <= 2048 && !path.isAbsolute(value)
    && !value.includes('\0') && (value === '.' || value.split('/').every(piece => piece !== '' && piece !== '.' && piece !== '..'));
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidFiles();
  return value as Record<string, unknown>;
}

export async function canonicalModelDirectory(input: string) {
  if (!path.isAbsolute(input) || input.includes('\0') || path.normalize(input) !== input) throw unavailableFolder();
  const info = await fs.lstat(input, {bigint: true});
  if (!info.isDirectory() || await fs.realpath(input) !== input) throw unavailableFolder();
  return info;
}

function sameIdentity(left: BigIntStats, right: BigIntStats) {
  return left.dev === right.dev && left.ino === right.ino && left.birthtimeNs === right.birthtimeNs;
}

function sameStat(left: BigIntStats, right: BigIntStats) {
  return sameIdentity(left, right) && left.mode === right.mode && left.size === right.size
    && left.nlink === right.nlink && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

function plistField(xml: string, key: 'VolumeUUID' | 'MountPoint') {
  const item = xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1];
  return item?.replace(/&(?:amp|lt|gt|quot|apos);/g, value =>
    ({'&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'"} as Record<string, string>)[value]);
}

/** An exact read-only query. Returned path and inode are checked again before use. */
export async function readModelVolume(query: string): Promise<ModelVolume | null> {
  if (process.platform !== 'darwin') return null;
  const {stdout} = await confirmedCommand('/usr/sbin/diskutil', ['info', '-plist', query], {timeout: 3500, maxBuffer: 128 * 1024});
  const uuid = plistField(stdout, 'VolumeUUID'), mount = plistField(stdout, 'MountPoint');
  if (!uuid || !UUID.test(uuid) || !mount || mount === '/' || !path.isAbsolute(mount) || path.normalize(mount) !== mount) return null;
  return {uuid: uuid.toLowerCase(), mount};
}

export async function volumeForModelDirectory(directory: string): Promise<ModelVolume | null> {
  if (process.platform !== 'darwin') return null;
  const volumeName = directory.match(/^\/Volumes\/([^/]+)(?:\/|$)/)?.[1];
  if (volumeName) {
    const mount = path.join('/Volumes', volumeName);
    const volume = await readModelVolume(mount);
    if (!volume || volume.mount !== mount) throw unavailableFolder();
    return volume;
  }
  // macOS allows an external filesystem to mount somewhere other than /Volumes.
  const [here, home] = await Promise.all([fs.stat(directory, {bigint: true}), fs.stat(os.homedir(), {bigint: true})]);
  if (here.dev === home.dev) return null;
  let mount = directory;
  while (path.dirname(mount) !== mount && (await fs.stat(path.dirname(mount), {bigint: true})).dev === here.dev) {
    mount = path.dirname(mount);
  }
  const volume = await readModelVolume(mount);
  if (!volume || volume.mount !== mount) throw unavailableFolder();
  return volume;
}

export async function observeModelFolder(input: string, volumeForPath = volumeForModelDirectory): Promise<ModelFolderIdentity> {
  const info = await canonicalModelDirectory(input);
  const volume = await volumeForPath(input);
  if (!sameIdentity(info, await canonicalModelDirectory(input))) throw unavailableFolder();
  if (info.ino <= 0n || info.birthtimeNs <= 0n) throw unavailableFolder();
  if (volume && (!UUID.test(volume.uuid) || !contained(volume.mount, input)
    || (await canonicalModelDirectory(volume.mount)).dev !== info.dev)) throw unavailableFolder();
  return {
    inode: String(info.ino), birth: String(info.birthtimeNs), device: volume ? null : String(info.dev),
    volume: volume ? {uuid: volume.uuid.toLowerCase(), relative: path.relative(volume.mount, input) || '.'} : null,
  };
}

export function sameModelFolder(left: ModelFolderIdentity, right: ModelFolderIdentity) {
  return left.inode === right.inode && left.birth === right.birth && left.device === right.device
    && left.volume?.uuid === right.volume?.uuid && left.volume?.relative === right.volume?.relative;
}

export function safeModelName(value: string, fallback = 'Local model'): string {
  // Keep labels literal and bounded. A configuration's source path is never a display name.
  const clean = value.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim();
  return clean && !/[\\/]/.test(clean) ? [...clean].slice(0, 120).join('').trimEnd() : fallback;
}

function repoName(directory: string) {
  const repository = path.basename(path.dirname(path.dirname(directory)));
  return HF_STORE.test(repository) ? repository.split('--').at(-1)! : path.basename(directory);
}

function positiveInt(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max ? value : null;
}

function detailsFor(configuration: Record<string, unknown>, directory: string, sizeBytes: number): ModelDetails {
  const text = configuration.text_config == null ? configuration : object(configuration.text_config);
  const quant = text.quantization ?? configuration.quantization ?? text.quantization_config ?? configuration.quantization_config;
  const quantizationBits = quant && typeof quant === 'object'
    ? positiveInt((quant as Record<string, unknown>).bits ?? (quant as Record<string, unknown>).bits_per_weight, 16) : null;
  const named = configuration.name ?? configuration.model_name ?? configuration._name_or_path;
  const idLabel = typeof named === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(named) ? named.split('/')[1] : named;
  const name = typeof idLabel === 'string' ? safeModelName(idLabel, safeModelName(repoName(directory))) : safeModelName(repoName(directory));
  const architecture = (Array.isArray(configuration.architectures) ? configuration.architectures[0] : undefined) ?? text.model_type ?? configuration.model_type;
  const contextTokens = positiveInt(text.max_position_embeddings ?? text.context_length ?? text.max_seq_len, 16 * 1024 * 1024);
  const parameters = positiveInt(text.num_parameters ?? configuration.num_parameters ?? text.parameter_count ?? configuration.parameter_count, 2_000_000_000_000);
  const layers = positiveInt(text.num_hidden_layers, 512), heads = positiveInt(text.num_key_value_heads ?? text.num_attention_heads, 1024);
  const attention = positiveInt(text.num_attention_heads, 1024), hidden = positiveInt(text.hidden_size, 1_048_576);
  const headSize = positiveInt(text.head_dim, 8192) ?? (hidden && attention ? hidden / attention : null);
  const kvBudget = layers && heads && headSize ? layers * heads * headSize * Math.min(contextTokens ?? 8192, 8192) * 4 : GIB;
  return {
    name, architecture: typeof architecture === 'string' ? safeModelName(architecture, 'Unknown architecture') : null,
    parameters, quantizationBits, contextTokens, sizeBytes,
    memoryBytes: Math.ceil(sizeBytes * 1.15 + Math.max(2 * GIB, kvBudget + GIB)),
  };
}

type InventoryFile = {name: string; file: string; target: string; link: string; source: BigIntStats; selected: BigIntStats};

async function boundedNames(directory: string, max: number) {
  const names: string[] = [];
  const opened = await fs.opendir(directory);
  for await (const item of opened) {
    if (names.length >= max) throw invalidFiles();
    if (!relativeModelPath(item.name) || item.name.includes('/') || Buffer.from(item.name).toString() !== item.name) throw invalidFiles();
    names.push(item.name);
  }
  return names.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

async function collectFile(directory: string, name: string, blobDirectory: string | null): Promise<InventoryFile> {
  const file = path.join(directory, name), source = await fs.lstat(file, {bigint: true});
  const link = source.isSymbolicLink() ? await fs.readlink(file) : '';
  const target = link ? path.resolve(directory, link) : file;
  if (source.isSymbolicLink() && (!blobDirectory || path.isAbsolute(link) || path.dirname(target) !== blobDirectory
    || !BLOB_HASH.test(path.basename(target)) || await fs.realpath(file) !== target)) throw invalidFiles();
  const selected = target === file ? source : await fs.lstat(target, {bigint: true});
  if (!selected.isFile() || selected.size < 0n) throw invalidFiles();
  return {name, file, target, link, source, selected};
}

async function boundedRead(file: InventoryFile, maximum: number, exactBytes?: number) {
  const handle = await fs.open(file.target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({bigint: true});
    const length = exactBytes ?? Number(before.size);
    if (!sameStat(file.selected, before) || !Number.isSafeInteger(length) || length < 0 || length > maximum
      || before.size < BigInt(length) || await fs.realpath(file.target) !== file.target) throw invalidFiles();
    const bytes = Buffer.alloc(length);
    for (let at = 0; at < bytes.length;) {
      const {bytesRead} = await handle.read(bytes, at, bytes.length - at, at);
      if (!bytesRead) throw invalidFiles();
      at += bytesRead;
    }
    if (!sameStat(before, await handle.stat({bigint: true}))) throw invalidFiles();
    return bytes;
  } finally {
    await handle.close();
  }
}

function jsonObject(bytes: Buffer) {
  try { return object(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes))); }
  catch { throw invalidFiles(); }
}

// Newer converted MLX models often omit a parameter count. Read only the
// bounded safetensors headers to account for packed quantized weights.
async function countParameters(weights: InventoryFile[], bits: number | null) {
  const tensors = new Map<string, {elements: number; dtype: string}>();
  let remaining = TOTAL_HEADER_BYTES;
  try {
    for (const shard of weights) {
      const prefix = await boundedRead(shard, 8, 8);
      const length = Number(prefix.readBigUInt64LE());
      if (!positiveInt(length, SHARD_HEADER_BYTES) || length > remaining) return null;
      remaining -= length;
      const header = jsonObject((await boundedRead(shard, SHARD_HEADER_BYTES + 8, length + 8)).subarray(8));
      for (const [name, value] of Object.entries(header)) {
        if (name === '__metadata__') continue;
        const {shape, dtype, data_offsets: offsets} = object(value);
        if (!Array.isArray(shape) || shape.length > 12 || !shape.every(size => positiveInt(size, 2_000_000_000))
          || typeof dtype !== 'string' || !Array.isArray(offsets) || offsets.length !== 2
          || !offsets.every(offset => Number.isSafeInteger(offset) && offset >= 0) || offsets[1] <= offsets[0]
          || offsets[1] > Number(shard.selected.size) - 8 - length || tensors.has(name)) return null;
        const elements = shape.reduce((total, size) => total * size, 1);
        if (!positiveInt(elements, 2_000_000_000_000)) return null;
        tensors.set(name, {dtype, elements});
      }
    }
  } catch { return null; }
  let total = 0;
  for (const [name, tensor] of tensors) {
    const group = name.replace(/\.[^.]+$/, '');
    const quantized = !!bits && tensors.get(group + '.weight')?.dtype === 'U32' && tensors.has(group + '.scales');
    if (quantized && (name.endsWith('.scales') || name.endsWith('.biases'))) continue;
    total += quantized && name.endsWith('.weight') ? tensor.elements * Math.floor(32 / bits!) : tensor.elements;
  }
  return positiveInt(total, 2_000_000_000_000);
}

function statFields(info: BigIntStats, portable = false) {
  return [...(portable ? [] : [info.dev]), info.ino, info.mode, info.nlink, info.size, info.mtimeNs, info.ctimeNs];
}

function updateFingerprint(hash: ReturnType<typeof createHash>, fields: (string | bigint)[]) {
  for (const field of fields) hash.update(String(field)).update('\0');
}

/** The invocation fingerprint follows modelPin.py. Approval additionally observes metadata bytes
 * and has a device-independent counterpart for a separately verified external volume. */
export async function inspectModelArtifact(directory: string, folder: string, countWeights = false): Promise<ModelArtifact> {
  if (!contained(folder, directory)) throw invalidFiles();
  const root = await canonicalModelDirectory(directory);
  if (root.dev !== (await canonicalModelDirectory(folder)).dev) throw invalidFiles();
  const revision = path.basename(directory);
  const repo = path.dirname(path.dirname(directory));
  const isSnapshot = HF_COMMIT.test(revision) && path.basename(path.dirname(directory)) === 'snapshots' && HF_STORE.test(path.basename(repo));
  const candidateBlobs = isSnapshot ? path.join(repo, 'blobs') : null;
  const blobDirectory = candidateBlobs && contained(folder, candidateBlobs) ? candidateBlobs : null;
  const names = await boundedNames(directory, MAX_INVENTORY);
  const files = new Map<string, InventoryFile>();
  for (const name of names) {
    const file = await collectFile(directory, name, blobDirectory);
    if (file.source.dev !== root.dev || file.selected.dev !== root.dev) throw invalidFiles();
    files.set(name, file);
  }
  const config = files.get('config.json');
  const tokenizer = TOKENS.map(token => files.get(token)).find(file => !!file && file.selected.size > 0n);
  const weights = [...files.values()].filter(file => file.name.endsWith('.safetensors'));
  if (!config || !tokenizer || !weights.length || weights.some(file => file.selected.size <= 0n)) throw invalidFiles();
  const bytes = await boundedRead(config, CONFIG_BYTES), configuration = jsonObject(bytes);
  if (configuration.auto_map !== undefined || configuration.model_file != null) throw invalidFiles();
  if (typeof configuration.model_type !== 'string' && !Array.isArray(configuration.architectures)) throw invalidFiles();
  const configBlobs = [bytes];
  const index = files.get('model.safetensors.index.json');
  if (index) {
    const indexBytes = await boundedRead(index, INDEX_BYTES), mapping = object(jsonObject(indexBytes).weight_map);
    const shards = new Set(Object.values(mapping));
    if (!shards.size || shards.size !== weights.length || weights.some(file => !shards.has(file.name))) throw invalidFiles();
    configBlobs.push(indexBytes);
  } else if (weights.length !== 1) {
    throw invalidFiles();
  }
  const size = weights.reduce((total, file) => total + file.selected.size, 0n);
  if (size > BigInt(64 * 1024 * GIB)) throw invalidFiles();
  const details = detailsFor(configuration, directory, Number(size));
  if (countWeights) details.parameters ??= await countParameters(weights, details.quantizationBits);
  const runtime = createHash('sha256'), durable = createHash('sha256');
  updateFingerprint(runtime, ['zeroos-coding-model-v1', ...statFields(root)]);
  updateFingerprint(durable, ['zeroos-approved-model-v1', ...statFields(root, true)]);
  // Finder may touch the enclosing directory while every entry stays unchanged.
  // Keep exact file and link metadata in both pins. Without a positive directory
  // identity, issue only the strict original pin. Active worker pins never change.
  const inventory = root.ino > 0n && root.birthtimeNs > 0n ? createHash('sha256') : undefined;
  if (inventory) updateFingerprint(inventory, ['zeroos-approved-model-v2', root.ino, root.birthtimeNs,
    root.uid, root.gid, root.mode, root.nlink, root.size]);
  for (const file of files.values()) {
    if (!sameStat(file.source, await fs.lstat(file.file, {bigint: true}))
      || !sameStat(file.selected, await fs.lstat(file.target, {bigint: true}))) throw invalidFiles();
    updateFingerprint(runtime, [file.name, file.link, ...statFields(file.source), ...statFields(file.selected)]);
    const fields = [file.name, file.link, ...statFields(file.source, true), ...statFields(file.selected, true)];
    updateFingerprint(durable, fields);
    if (inventory) updateFingerprint(inventory, fields);
  }
  for (const blob of configBlobs) {
    const digest = createHash('sha256').update(blob).digest('hex');
    updateFingerprint(durable, [digest]);
    if (inventory) updateFingerprint(inventory, [digest]);
  }
  if (!sameStat(root, await canonicalModelDirectory(directory))) throw invalidFiles();
  return {details, modelPath: directory,
    inventoryFingerprint: inventory?.digest('hex'), modelSnapshot: isSnapshot ? revision : null,
    modelFingerprint: runtime.digest('hex'), approvalFingerprint: durable.digest('hex')};
}

const localFingerprint = (profile: string, base: string, hashes: readonly string[]) =>
  createHash('sha256').update(['zeroos-local-transformer-v1', profile, base, ...hashes].join('\0')).digest('hex');

/** Identify release-qualified media weights in an owner-selected folder. Browsing
 * reads sizes and small metadata only. Approval streams the exact chosen files once. */
export function inspectMediaArtifact(directory: string, folder: string, full = false) {
  return inspectMediaFiles(directory, folder, full, false);
}

async function inspectMediaFiles(directory: string, folder: string, full: boolean, local: boolean): Promise<ModelArtifact | null> {
  const root = await canonicalModelDirectory(directory);
  if (!contained(folder, directory) || root.dev !== (await canonicalModelDirectory(folder)).dev) throw invalidFiles();
  const repo = path.dirname(path.dirname(directory));
  const snapshot = HF_COMMIT.test(path.basename(directory)) && path.basename(path.dirname(directory)) === 'snapshots'
    && HF_STORE.test(path.basename(repo));
  const blobs = snapshot && contained(folder, path.join(repo, 'blobs')) ? path.join(repo, 'blobs') : null;
  const names = await boundedNames(directory, MAX_INVENTORY);
  const documents = new Set(['.gitattributes','LICENSE','LICENSE.txt','README.md']);
  // The published Klein snapshots can include a Finder file. It never enters the loader view.
  if (names.includes('.DS_Store')) {
    await collectFile(directory, '.DS_Store', blobs);
    documents.add('.DS_Store');
  }
  const children = names.filter(name => !documents.has(name));
  if (local && (!full || snapshot || path.basename(path.dirname(directory)) === 'snapshots')) return null;
  for (const profile of mediaProfiles) {
    if (local && (!supportsLocalTransformer(profile.id) || profile.localHeaders?.length !== 2)) continue;
    const hashes: string[] = [];
    let different = false;
    const expected = new Set(profile.files.map(row => row.file.split('/')[0]));
    if (expected.size !== children.length || children.some(name => !expected.has(name))) continue;
    const runtime = createHash('sha256'), durable = createHash('sha256');
    const parts = new Map<string, BigIntStats>([['',root]]);
    const files: InventoryFile[] = [];
    let weights = 0;
    let matches = true;
    for (const name of expected) {
      const component = profile.files.filter(row => row.file.startsWith(name+'/'));
      if (!component.length) continue;
      const dir = path.join(directory, name);
      const info = await canonicalModelDirectory(dir);
      if (info.dev !== root.dev) throw invalidFiles();
      const names = await boundedNames(dir, MAX_INVENTORY);
      const accepted = new Set(component.map(row => row.file.slice(name.length+1)));
      if (accepted.size !== names.length || names.some(child => !accepted.has(child))) { matches=false; break; }
      parts.set(name,info);
    }
    if (!matches) continue;
    for (const row of profile.files) {
      const name = path.basename(row.file);
      const dir = path.dirname(path.join(directory,row.file));
      const file = await collectFile(dir,name,blobs);
      if (file.selected.size !== BigInt(row.bytes) || file.source.dev !== root.dev || file.selected.dev !== root.dev) {
        matches=false; break;
      }
      if (local && file.link) return null;
      const weight = name.endsWith('.safetensors');
      // Only tensor data can differ. Exact header bytes pin every tensor, offset,
      // dtype and mflux flag. The index and every companion stay catalog-pinned.
      const transformer = local && weight && row.file.startsWith('transformer/');
      if (transformer) {
        const pin = profile.localHeaders?.[hashes.length];
        if (!pin || row.file !== 'transformer/'+hashes.length+'.safetensors') return null;
        const head = await boundedRead(file, SHARD_HEADER_BYTES, 8 + pin.bytes);
        if (head.readBigUInt64LE() !== BigInt(pin.bytes)
          || createHash('sha256').update(head.subarray(8)).digest('hex') !== pin.sha256) return null;
      }
      if (weight) weights += row.bytes;
      // Hash one small identifying config/index while browsing. Other metadata and
      // all weights are checked at explicit approval and in the loader.
      if (full || name==='config.json' || name==='model.safetensors.index.json') {
        const handle = await fs.open(file.target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          if (!sameStat(file.selected,await handle.stat({bigint:true}))) throw invalidFiles();
          const hash = createHash('sha256');
          for await (const chunk of handle.createReadStream({autoClose:false})) hash.update(chunk);
          if (!sameStat(file.selected,await handle.stat({bigint:true}))) throw invalidFiles();
          const digest = hash.digest('hex');
          if (transformer) {
            hashes.push(digest);
            different ||= digest !== row.sha256;
          } else if (digest!==row.sha256) {matches=false;break;}
        } finally {await handle.close();}
      }
      files.push(file);
      updateFingerprint(runtime,[row.file,file.link,...statFields(file.source),...statFields(file.selected)]);
      updateFingerprint(durable,[row.file,file.link,...statFields(file.source,true),...statFields(file.selected,true)]);
    }
    if (!matches) continue;
    for (const [part,info] of parts) {
      if (!sameStat(info,await canonicalModelDirectory(path.join(directory,part)))) throw invalidFiles();
      updateFingerprint(runtime,[part,...statFields(info)]);
      updateFingerprint(durable,[part,...statFields(info,true)]);
    }
    for (const file of files) {
      if (!sameStat(file.source,await fs.lstat(file.file,{bigint:true})) ||
          !sameStat(file.selected,await fs.lstat(file.target,{bigint:true}))) throw invalidFiles();
    }
    const vision = profile.role==='vision';
    const details = unknownDetails(safeModelName(profile.repository.split('/')[1]),vision?'Qwen3VLForConditionalGeneration':'Image generation pipeline',weights);
    details.quantizationBits=profile.previewKlein?.bits ?? 4;
    details.memoryBytes=previewImageMemoryBytes(profile.id, local) ?? Math.ceil(weights*1.15+2*GIB);
    const modelFingerprint = runtime.digest('hex'), approvalFingerprint = durable.digest('hex');
    const localTransformerAvailable = supportsLocalTransformer(profile.id) && profile.localHeaders?.length === 2 && !snapshot
      && path.basename(path.dirname(directory)) !== 'snapshots' && files.every(f => !f.link);
    if (local && (!localTransformerAvailable || hashes.length !== 2 || !different)) return null;
    return {details, modelPath:directory, modelSnapshot:snapshot?path.basename(directory):null,
      ...(localTransformerAvailable ? {localTransformerAvailable:true} : {}),
      modelFingerprint,approvalFingerprint,mediaProfile:profile.id as MediaProfile,
      ...(local ? {localTransformer:Object.freeze(hashes)} : {})};
  }
  return null;
}

/** Never store a metadata-only alias for a local grant. The private worker
 * independently measures the same stat fingerprint and both projected shards. */
export function createLocalTransformerVerifier() {
  const memo = new Map<string, ModelArtifact>();
  const lookup = (offer: ModelArtifact) => {
    const cached = memo.get(offer.modelFingerprint);
    return cached?.modelPath === offer.modelPath ? cached : undefined;
  };
  const prove = async (offer: ModelArtifact, folder: string, fresh = false) => {
    if (!offer.localTransformerAvailable || offer.localTransformer) throw invalidFiles();
    const key = offer.modelFingerprint;
    const cached = lookup(offer);
    if (!fresh && cached) return cached;
    const proof = await inspectMediaFiles(offer.modelPath, folder, true, true);
    if (!proof?.localTransformer || !proof.mediaProfile || proof.mediaProfile !== offer.mediaProfile || key !== proof.modelFingerprint
        || offer.approvalFingerprint !== proof.approvalFingerprint) throw invalidFiles();
    const pinned: ModelArtifact = {...proof,
      details:{...proof.details, name:safeModelName(path.basename(proof.modelPath)), architecture:LOCAL_IMAGE},
      modelFingerprint:localFingerprint(proof.mediaProfile,key,proof.localTransformer),
      approvalFingerprint:localFingerprint(proof.mediaProfile,proof.approvalFingerprint,proof.localTransformer)};
    if (memo.size >= 512 && !memo.has(key)) memo.delete(memo.keys().next().value!);
    memo.set(key,pinned);
    return pinned;
  };
  return {prove, lookup};
}

function unknownDetails(name: string, architecture: string | null, sizeBytes: number): ModelDetails {
  return {name, architecture, sizeBytes, parameters: null, quantizationBits: null, contextTokens: null, memoryBytes: null};
}

// Discovery only. A component layout provides no authority to load or assign the model.
async function describeImagePipeline(directory: string, folder: string): Promise<ModelDetails> {
  const parent = path.dirname(directory);
  const repo = path.dirname(parent);
  const snapshot = HF_COMMIT.test(path.basename(directory)) && path.basename(parent) === 'snapshots'
    && HF_STORE.test(path.basename(repo));
  const blobs = snapshot && contained(folder, path.join(repo, 'blobs')) ? path.join(repo, 'blobs') : null;
  const root = await canonicalModelDirectory(directory);
  const component = async (name: string) => {
    const dir = path.join(directory, name);
    if ((await canonicalModelDirectory(dir)).dev !== root.dev) throw invalidFiles();
    return dir;
  };
  const token = await collectFile(await component('tokenizer'), 'tokenizer.json', blobs);
  if (!token.selected.size || token.selected.dev !== root.dev) throw invalidFiles();
  let bytes = 0;
  for (const name of ['transformer', 'text_encoder', 'vae']) {
    const dir = await component(name);
    const index = await collectFile(dir, 'model.safetensors.index.json', blobs);
    if (index.selected.dev !== root.dev) throw invalidFiles();
    const mapping = object(jsonObject(await boundedRead(index, INDEX_BYTES)).weight_map);
    const shards = new Set(Object.values(mapping));
    if (!shards.size || shards.size > MAX_INVENTORY) throw invalidFiles();
    for (const shard of shards) {
      if (typeof shard !== 'string' || !relativeModelPath(shard) || shard.includes('/') || !shard.endsWith('.safetensors')) throw invalidFiles();
      const file = await collectFile(dir, shard, blobs);
      if (!file.selected.size || file.selected.dev !== root.dev) throw invalidFiles();
      bytes += Number(file.selected.size);
      if (!Number.isSafeInteger(bytes) || bytes > 64 * 1024 * GIB) throw invalidFiles();
    }
  }
  return unknownDetails(safeModelName(snapshot ? repoName(directory) : path.basename(directory)), 'Image generation pipeline', bytes);
}

export async function discoverLocalModels(folder: string): Promise<DiscoveredModel[]> {
  const root = await canonicalModelDirectory(folder);
  const found: DiscoveredModel[] = [];
  const pending = [{directory: folder, depth: 0}];
  let traversed = 0;
  while (pending.length && traversed < MAX_SCANNED && found.length < MAX_MODELS) {
    const {directory, depth} = pending.shift()!;
    let info: BigIntStats;
    try { info = await canonicalModelDirectory(directory); } catch { continue; }
    if (info.dev !== root.dev || !contained(folder, directory)) continue;
    const here = path.relative(folder, directory) || '.';
    const config = path.join(directory, 'config.json');
    const hasConfig = await fs.lstat(config).then(stat => stat.isFile() || stat.isSymbolicLink(), () => false);
    if (hasConfig) {
      try {
        const artifact = await inspectModelArtifact(directory, folder, true);
        const media = artifact.details.architecture === 'Qwen3VLForConditionalGeneration'
          ? await inspectMediaArtifact(directory, folder) : null;
        const selected = media ? {...artifact, details:{...artifact.details,name:media.details.name}, mediaProfile:media.mediaProfile} : artifact;
        found.push({relative: here, details: selected.details, artifact: selected});
        continue;
      } catch { /* A config alone may be an unrelated folder. A recognizable model can still be listed as unsupported. */ }
    }
    let opened;
    try { opened = await fs.opendir(directory); } catch { continue; }
    let sawWeight = false;
    const components = new Set<string>();
    const childDirectories: string[] = [];
    for await (const item of opened) {
      if (++traversed >= MAX_SCANNED || found.length >= MAX_MODELS) break;
      if (item.name.startsWith('.') || SKIPPED.has(item.name) || !relativeModelPath(item.name)) continue;
      const file = path.join(directory, item.name);
      if (item.isDirectory() && depth < MAX_DEPTH) {
        childDirectories.push(file);
        if (['transformer', 'text_encoder', 'vae', 'tokenizer'].includes(item.name)) components.add(item.name);
      }
      if (hasConfig && item.name.endsWith('.safetensors') && (item.isFile() || item.isSymbolicLink())) sawWeight = true;
      if (!item.isFile() || !item.name.toLowerCase().endsWith('.gguf')) continue;
      try {
        const record = await collectFile(directory, item.name, null);
        if ((await boundedRead(record, 4, 4)).toString('ascii') !== 'GGUF') continue;
        found.push({relative: path.relative(folder, file), details: unknownDetails(safeModelName(item.name), 'GGUF', Number(record.selected.size))});
      } catch { /* Unknown or changed GGUF candidates are omitted. */ }
    }
    if (components.size === 4 && found.length < MAX_MODELS) {
      try {
        const artifact = await inspectMediaArtifact(directory, folder);
        const details = artifact?.details ?? await describeImagePipeline(directory, folder);
        found.push({relative: here, details, ...(artifact ? {artifact} : {})});
        // Components belong to this model. Sibling model folders can still be discovered.
        for (const child of childDirectories) if (!components.has(path.basename(child))) pending.push({directory:child,depth:depth+1});
        continue;
      } catch { /* An incomplete pipeline cannot supply a model entry. */ }
    }
    for (const child of childDirectories) pending.push({directory:child,depth:depth+1});
    if (sawWeight && found.length < MAX_MODELS) {
      found.push({relative: here, details: unknownDetails(safeModelName(repoName(directory)), null, 0)});
    }
  }
  if (!sameIdentity(root, await canonicalModelDirectory(folder))) throw unavailableFolder();
  return found;
}

/** Independently compare a release-qualified closure with local bytes. Keep weights on disk. */
export async function measureVariant(directory:string, expected:{repository:string;revision:string;weightBytes:number;layout:string},
  check:()=>void):Promise<{digest:string;checkFiles:()=>void}> {
  const sync = await import('node:fs');
  const root = await canonicalModelDirectory(directory), repo = path.dirname(path.dirname(directory));
  const snapshot = expected.layout === 'hf-snapshot';
  if (snapshot && (path.basename(directory) !== expected.revision || path.basename(path.dirname(directory)) !== 'snapshots'
      || path.basename(repo) !== 'models--'+expected.repository.replace('/','--'))) throw invalidFiles();
  const names = await boundedNames(directory,MAX_INVENTORY);
  const files:InventoryFile[]=[];
  const closure = createHash('sha256');
  const buffer = Buffer.alloc(512*1024);
  let weights=0, metadata=0;
  for (const name of names) {
    check();
    const file = await collectFile(directory,name,snapshot ? path.join(repo,'blobs') : null);
    const size = Number(file.selected.size);
    if (!Number.isSafeInteger(size) || file.selected.dev !== root.dev) throw invalidFiles();
    if (name.endsWith('.safetensors')) weights += size;
    else metadata += size;
    if (weights > expected.weightBytes || metadata > 128*1024*1024) throw invalidFiles();
    const handle = await fs.open(file.target,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const digest = createHash('sha256');
    try {
      if (!sameStat(file.selected,await handle.stat({bigint:true}))) throw invalidFiles();
      let offset=0;
      while (offset<size) {
        check();
        const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,size-offset),offset);
        if (!bytesRead) throw invalidFiles();
        digest.update(buffer.subarray(0,bytesRead)); offset+=bytesRead;
      }
      if (!sameStat(file.selected,await handle.stat({bigint:true}))) throw invalidFiles();
    } finally {await handle.close();}
    closure.update(JSON.stringify([name,size,digest.digest('hex')])+'\n');
    files.push(file);
  }
  function checkFiles() {
    if (sync.realpathSync(directory) !== directory || !sameStat(root,sync.lstatSync(directory,{bigint:true}))
        || files.some(file=>sync.realpathSync(file.file)!==file.target || !sameStat(file.source,sync.lstatSync(file.file,{bigint:true}))
              || !sameStat(file.selected,sync.lstatSync(file.target,{bigint:true})))) throw invalidFiles();
  }
  checkFiles();
  if (weights !== expected.weightBytes) throw invalidFiles();
  return {digest:closure.digest('hex'),checkFiles};
}
