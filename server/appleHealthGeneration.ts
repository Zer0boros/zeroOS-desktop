import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {HealthAdmissionRefusal} from './healthAdmission.js';
import {fileIdentity, readBoundedFile} from './healthAdmissionFile.js';

export const HEALTH_POINTER = 'health-current.json';
export const HEALTH_GENERATIONS = 'health-generations';
const identity = /^[A-Za-z0-9_-]{1,96}$/;
const digestPattern = /^[a-f0-9]{64}$/;
type Inventory = {path: string; bytes: number; sha256: string}[];
export type HealthGenerationBinding = {root: string; id?: string; manifestSha256?: string; files?: Inventory};
export type HealthBindingPreflight = {maxManifestBytes: number; check: () => void; beforePayloadDigest: (files: Inventory, generationRoot: string, manifestBytes: number) => Promise<void>};

/** Refuse links in every stored reference component, not just the final file. */
export async function healthFile(root: string, relative: string): Promise<string> {
  const parts = relative.split('/');
  if (!relative || parts.some(part => !part || part === '.' || part === '..' || /[\\\x00-\x1f]/.test(part))) throw new Error('Invalid Apple Health stored reference.');
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink() || (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile())) throw new Error('Apple Health reference must be a regular contained file.');
  }
  return current;
}

export async function healthDigest(file: string, check: () => void = () => undefined) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    check();
    hash.update(chunk);
    bytes += Buffer.byteLength(chunk);
  }
  check();
  return {bytes, sha256: hash.digest('hex')};
}

export async function syncHealthPath(file: string, check: () => void = () => undefined) {
  check();
  const handle = await fs.open(file, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
  check();
}

export async function writeHealthFile(file: string, value: string, check: () => void = () => undefined) {
  check();
  const handle = await fs.open(file, 'wx', 0o600);
  try { await handle.writeFile(value, 'utf8'); await handle.sync(); } finally { await handle.close(); }
  check();
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Apple Health generation metadata.');
  return value as Record<string, unknown>;
}

/** Resolve the one publication pointer once. A broken pointer never selects legacy data. */
export async function bindHealthGeneration(root: string, verifyPayloadDigests = true, preflight?: HealthBindingPreflight): Promise<HealthGenerationBinding> {
  try { await fs.lstat(path.join(root, HEALTH_POINTER)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {root}; throw error; }
  const pointerFile = await healthFile(root, HEALTH_POINTER);
  if ((await fs.stat(pointerFile)).size > 1024) throw new Error('Invalid Apple Health generation pointer size.');
  const pointer = object(JSON.parse((await readBoundedFile(pointerFile, 1024)).bytes.toString('utf8')));
  if (pointer.schemaVersion !== 1 || typeof pointer.id !== 'string' || !identity.test(pointer.id)
      || typeof pointer.manifestSha256 !== 'string' || !digestPattern.test(pointer.manifestSha256)) throw new Error('Invalid Apple Health generation pointer.');
  const manifestFile = await healthFile(root, `${HEALTH_GENERATIONS}/${pointer.id}/manifest.json`);
  const manifestBytes = (await fs.stat(manifestFile)).size;
  if (preflight && manifestBytes > preflight.maxManifestBytes) throw new HealthAdmissionRefusal('source');
  const raw = preflight ? (await readBoundedFile(manifestFile, preflight.maxManifestBytes, undefined, preflight.check)).bytes : await fs.readFile(manifestFile);
  if (createHash('sha256').update(raw).digest('hex') !== pointer.manifestSha256) throw new Error('Apple Health generation manifest digest mismatch.');
  const manifest = object(JSON.parse(raw.toString('utf8')));
  if (manifest.schemaVersion !== 1 || manifest.id !== pointer.id || !Array.isArray(manifest.files)) throw new Error('Apple Health generation identity is invalid.');
  const generationRoot = path.dirname(manifestFile);
  const paths = new Set<string>();
  const files: Inventory = [];
  for (const value of manifest.files) {
    const entry = object(value);
    if (typeof entry.path !== 'string' || paths.has(entry.path) || !Number.isSafeInteger(entry.bytes) || Number(entry.bytes) < 0
      || typeof entry.sha256 !== 'string' || !digestPattern.test(entry.sha256)) throw new Error('Invalid Apple Health generation inventory.');
    paths.add(entry.path);
    files.push({path: entry.path, bytes: entry.bytes as number, sha256: entry.sha256});
  }
  await preflight?.beforePayloadDigest(files, generationRoot, manifestBytes);
  for (const entry of files) {
    preflight?.check();
    const file = await healthFile(generationRoot, entry.path);
    if (preflight) fileIdentity(await fs.lstat(file));
    const actual = verifyPayloadDigests ? await healthDigest(file, preflight?.check) : { bytes: (await fs.stat(file)).size, sha256: entry.sha256 };
    if (actual.bytes !== entry.bytes || actual.sha256 !== entry.sha256) throw new Error('Apple Health generation file digest/size mismatch.');
  }
  return {root: generationRoot, id: pointer.id, manifestSha256: pointer.manifestSha256, files};
}

/** Flush files before their directory entries, deepest first, then the generation parent. */
export async function prepareHealthManifest(root: string, id: string, references: string[], check: () => void = () => undefined) {
  const files: Inventory = [];
  const directories = new Set([root]);
  for (const relative of [...references].sort()) {
    const file = await healthFile(root, relative);
    files.push({path: relative, ...await healthDigest(file, check)});
    await syncHealthPath(file, check);
    let dir = path.dirname(file);
    while (dir !== root) { directories.add(dir); dir = path.dirname(dir); }
  }
  const raw = JSON.stringify({schemaVersion: 1, id, files}, null, 2) + '\n';
  await writeHealthFile(path.join(root, 'manifest.json'), raw, check);
  for (const dir of [...directories].sort((a, b) => b.length - a.length)) await syncHealthPath(dir, check);
  await syncHealthPath(path.dirname(root), check);
  return {schemaVersion: 1, id, manifestSha256: createHash('sha256').update(raw).digest('hex')};
}
