import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync, constants, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, readdirSync,
  readlinkSync, realpathSync, rmSync} from 'node:fs';
import type {Stats} from 'node:fs';
import {lstat, open, readdir, readlink, realpath} from 'node:fs/promises';
import {tmpdir, totalmem} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {OMLX_VERSION, type OmlxChild, type OmlxLaunch, type OmlxLaunchRequest, type OmlxSourceRefusal} from './launcher.js';
import {confirmedCommand} from '../confirmedCommand.js';
import {MAX_OMLX_MEMORY_GIB} from './memoryLimit.js';
import release from './release.json' with {type: 'json'};

const GIB = 1024 ** 3;
const MODEL = 'zeroos-coding';
const HOST = '127.0.0.1';
const SOURCE = path.dirname(fileURLToPath(import.meta.url));
const RELEASE_ROOT = path.resolve(SOURCE, '../..');
const RELEASE_PYTHON = path.join(RELEASE_ROOT, 'runtime/python/bin/zeroos-python');
const HELPER_FILES = ['launch-bound.py', 'managedService.py', 'managedService.sb', 'managedGrammar.py', 'modelPin.py'] as const;
const MAX_WEIGHT_FILES = 256;
const MAX_MODEL_ENTRIES = 2048;
const READY_BYTES = 512;
const SIGNATURE_TIMEOUT_MS = 100_000;
const invalidRelease = () => new Error('Packaged Coding inference is unavailable.');

type Fingerprint = {sha256: string; entries: number; bytes: number};
type BudgetInputs = Readonly<{slots: number; memoryGiB: number}>;
type ModelInput = Readonly<{modelPath: string; modelSnapshot?: string; approvedDirectory?: true}>;
export type OmlxPackageRefusal = 'release-unavailable' | 'app-missing' | 'app-unavailable' | 'model-unavailable';
type PrepareInput = ModelInput & BudgetInputs & Readonly<{
  modelFingerprint: string; signal?: AbortSignal; check?: () => void;
  onUnavailable?: (reason: OmlxPackageRefusal) => void;
}>;
type ModelFile = Readonly<{name: string; canonical: string; stat: Stats}>;

function sameStat(start: Stats, current: Stats): boolean {
  return start.dev === current.dev && start.ino === current.ino && start.mode === current.mode
    && start.size === current.size && start.mtimeMs === current.mtimeMs && start.ctimeMs === current.ctimeMs;
}

function inside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

async function hashRegular(file: string, expected: Stats, signal?: AbortSignal): Promise<string> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameStat(expected, await handle.stat())) throw invalidRelease();
    const hash = createHash('sha256');
    const stream = handle.createReadStream({autoClose: false, signal});
    for await (const chunk of stream) hash.update(chunk);
    if (!sameStat(expected, await handle.stat())) throw invalidRelease();
    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}

const pythonMembers = ['bin/python3.12', 'Python', 'Resources/Python.app/Contents/MacOS/Python'] as const;
const launchPythonPins = process.env.ZEROOS_RELEASE_OMLX_PYTHON_PINS;

export async function verifyBootstrapMembers(version: string, pins: string | undefined, signal?: AbortSignal): Promise<void> {
  const values = pins?.split(',');
  if (values?.length !== pythonMembers.length || values.some(value => !/^[a-f0-9]{64}$/.test(value))) throw invalidRelease();
  for (const [i, name] of pythonMembers.entries()) {
    const file = path.join(version, name);
    const stat = ownedPath(file);
    if (!(stat.mode & 0o111) || !stat.size || stat.size > 64 * 1024 * 1024
      || await hashRegular(file, stat, signal) !== values[i] || !sameStat(stat, ownedPath(file))) throw invalidRelease();
  }
}

/** Earlier source qualification's resource-only projection. Never selects an external app. */
export async function fingerprintOmlxResources(resources: string, signal?: AbortSignal): Promise<Fingerprint> {
  if (await realpath(resources) !== resources) throw invalidRelease();
  const root = await lstat(resources);
  if (!root.isDirectory() || root.mode & 0o7022) throw invalidRelease();
  const names = await readdir(resources);
  if (names.length !== release.resourceRoots.length || release.resourceRoots.some(name => !names.includes(name))) {
    throw invalidRelease();
  }
  let entries = 0;
  let bytes = 0;
  const hash = createHash('sha256');
  const fields = (...values: string[]) => {
    for (const value of values) hash.update(value).update('\0');
  };

  async function visit(relative: string): Promise<void> {
    signal?.throwIfAborted();
    if (++entries > release.resourceEntries) throw invalidRelease();
    const absolute = path.join(resources, relative);
    const stat = await lstat(absolute);
    if (stat.isSymbolicLink()) {
      const target = await readlink(absolute);
      if (path.isAbsolute(target) || !inside(resources, path.resolve(path.dirname(absolute), target))
        || !inside(resources, await realpath(absolute))) throw invalidRelease();
      fields('link', relative, target);
    } else {
      if (stat.mode & 0o7022) throw invalidRelease();
      const mode = (stat.mode & 0o755).toString(8);
      if (stat.isDirectory()) {
        fields('directory', relative, mode);
        const children = (await readdir(absolute)).sort((a,b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
        for (const name of children) await visit(path.join(relative, name));
      } else if (stat.isFile()) {
        bytes += stat.size;
        if (bytes > release.resourceBytes) throw invalidRelease();
        fields('file', relative, mode, String(stat.size), await hashRegular(absolute, stat, signal));
      } else {
        throw invalidRelease();
      }
    }
    if (!sameStat(stat, await lstat(absolute))) throw invalidRelease();
  }

  for (const component of release.resourceRoots) await visit(component);
  if (!sameStat(root, await lstat(resources))) throw invalidRelease();
  return {sha256: hash.digest('hex'), entries, bytes};
}

export function externalOmlxAppPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const configured = env.ZEROOS_OMLX_APP_PATH ?? release.defaultApp;
  if (!path.isAbsolute(configured) || path.normalize(configured) !== configured || !configured.endsWith('.app')
    || Buffer.byteLength(configured) > 4096 || /[\u0000-\u001f\u007f]/.test(configured)
    || inside(RELEASE_ROOT, configured)) return undefined;
  return configured;
}

type ExternalApp = {resources: string; interpreter: string; seal: string; version: string};

function verifyRegularExecutable(location: string): Stats {
  if (realpathSync(location) !== location) throw invalidRelease();
  const stat = lstatSync(location);
  if (!stat.isFile() || (stat.mode & 0o7000) || !(stat.mode & 0o111)) throw invalidRelease();
  return stat;
}

function inspectExternalApp(app: string): ExternalApp {
  ownedPath(app, true);
  const contents = path.join(app, 'Contents');
  ownedPath(contents, true);
  const resources = path.join(contents, 'Resources');
  ownedPath(resources, true);
  const interpreter = path.join(resources, release.interpreter);
  verifyRegularExecutable(interpreter);
  const info = path.join(contents, 'Info.plist');
  const seal = path.join(contents, '_CodeSignature', 'CodeResources');
  if (ownedPath(seal).size !== release.codeResourcesBytes) throw invalidRelease();
  const stat = ownedPath(info);
  if (stat.size > 65536 || stat.size < 1) throw invalidRelease();
  const fd = openSync(info, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!sameStat(stat, fstatSync(fd))) throw invalidRelease();
    const bytes = readFileSync(fd);
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (hash !== release.infoSha256 || !sameStat(stat, ownedPath(info))) throw invalidRelease();
  } finally { closeSync(fd); }
  // The original, checksum-pinned plist contains the bundle identity and exact version.
  return {resources, interpreter, seal, version:release.version};
}

async function codesign(args: string[], signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const {stdout, stderr} = await confirmedCommand('/usr/bin/codesign', args, {
    signal, timeout:SIGNATURE_TIMEOUT_MS, killSignal:'SIGKILL', maxBuffer:64*1024,
    env:{LANG:'C', PATH:'/usr/bin:/bin'},
  });
  return stdout + stderr;
}

async function verifyExternalApp(app: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const selected = inspectExternalApp(app);
  const root = ownedPath(app, true);
  const resources = ownedPath(selected.resources, true);
  const interpreter = verifyRegularExecutable(selected.interpreter);
  const seal = ownedPath(selected.seal);
  if (await hashRegular(selected.seal, seal, signal) !== release.codeResourcesSha256) throw invalidRelease();
  const requirement = `identifier "${release.bundleIdentifier}" and anchor apple generic`
    + ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
  await codesign(['--verify', '--deep', '--strict', '--all-architectures', `-R=${requirement}`, app], signal);
  const display = await codesign(['--display', '--verbose=4', '--arch', release.arch, app], signal);
  signal?.throwIfAborted();
  if (display.split(/\r?\n/).filter(line => line.startsWith('CDHash=')).join('') !== `CDHash=${release.codeDirectoryHash}`
    || !sameStat(root, ownedPath(app, true)) || !sameStat(resources, ownedPath(selected.resources, true))
    || !sameStat(seal, ownedPath(selected.seal))
    || !sameStat(interpreter, verifyRegularExecutable(selected.interpreter))) throw invalidRelease();
  inspectExternalApp(app);
  return {...selected, sourceAvailable(refuse?: (reason: OmlxSourceRefusal) => void) {
    const checks: Array<readonly [OmlxSourceRefusal, () => boolean]> = [
      ['app-selection-changed', () => externalOmlxAppPath() === app],
      ['app-root-changed', () => sameStat(root, ownedPath(app, true))],
      ['app-resources-changed', () => sameStat(resources, ownedPath(selected.resources, true))],
      ['app-seal-changed', () => sameStat(seal, ownedPath(selected.seal))],
      ['app-interpreter-changed', () => sameStat(interpreter, verifyRegularExecutable(selected.interpreter))],
    ];
    for (const [reason, check] of checks) {
      try { if (check()) continue; } catch { /* Removed or otherwise unavailable. */ }
      refuse?.(reason);
      return false;
    }
    return true;
  }};
}

let pendingStatus: {path: string; version: Promise<string | null>} | undefined;

/** Owner Settings observation only. A process launch performs its own fresh verification. */
export async function externalOmlxVersion(): Promise<string | null> {
  const selected = externalOmlxAppPath();
  if (process.platform !== release.platform || process.arch !== release.arch || !selected) return null;
  if (pendingStatus?.path === selected) return pendingStatus.version;
  const version = verifyExternalApp(selected, AbortSignal.timeout(SIGNATURE_TIMEOUT_MS + 5_000)).then(app => app.version, () => null);
  const request = {path:selected, version};
  pendingStatus = request;
  try { return await version; }
  finally { if (pendingStatus === request) pendingStatus = undefined; }
}

/** Use the direct worker's pinned revision and account for every eligible weight shard. */
export function inspectOmlxModel(input: ModelInput, maximumGiB = Math.min(MAX_OMLX_MEMORY_GIB, Math.floor(totalmem() / GIB))) {
  if (!Number.isSafeInteger(maximumGiB) || maximumGiB <= 0 || maximumGiB > MAX_OMLX_MEMORY_GIB) throw invalidRelease();
  const snapshot = input.modelSnapshot;
  if (!snapshot || !/^[0-9a-f]{40}$/.test(snapshot) || !path.isAbsolute(input.modelPath)
    || (!input.approvedDirectory && path.basename(input.modelPath) !== snapshot) || realpathSync(input.modelPath) !== input.modelPath) {
    throw invalidRelease();
  }
  const model = input.modelPath;
  const inventory = lstatSync(model);
  if (!inventory.isDirectory()) throw invalidRelease();
  const hubBlobs = path.basename(path.dirname(model)) === 'snapshots'
    ? path.resolve(model, '../../blobs') : undefined;
  const names = readdirSync(model).sort();
  if (names.length > MAX_MODEL_ENTRIES) throw invalidRelease();
  let bytes = 0;
  let weights = 0;
  const files: ModelFile[] = [];
  for (const name of names) {
    const location = path.join(model, name);
    const source = lstatSync(location);
    let canonical = location;
    if (source.isSymbolicLink()) {
      const target = readlinkSync(location);
      canonical = path.resolve(model, target);
      if (path.isAbsolute(target) || !hubBlobs || path.dirname(canonical) !== hubBlobs
        || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(path.basename(canonical))
        || realpathSync(location) !== canonical) throw invalidRelease();
    }
    const stat = canonical === location ? source : lstatSync(canonical);
    if (!stat.isFile()) throw invalidRelease();
    files.push({name, canonical, stat});
    if (name.startsWith('model') && name.endsWith('.safetensors')) {
      if (!/^[a-zA-Z0-9_.-]+\.safetensors$/.test(name) || stat.size <= 0 || ++weights > MAX_WEIGHT_FILES) {
        throw invalidRelease();
      }
      bytes += stat.size;
      if (bytes > maximumGiB * GIB) throw invalidRelease();
    }
  }
  if (!weights || !names.includes('config.json') || !sameStat(inventory, lstatSync(model))) throw invalidRelease();
  return {model, weightsGiB: bytes / GIB, files};
}

function checkModel(input: ModelInput & BudgetInputs, previous: ReturnType<typeof inspectOmlxModel>): void {
  const observed = inspectOmlxModel(input, input.memoryGiB);
  if (observed.weightsGiB !== previous.weightsGiB || observed.files.length !== previous.files.length
    || observed.files.some((file, index) => {
      const prior = previous.files[index];
      return file.name !== prior.name || file.canonical !== prior.canonical || !sameStat(file.stat, prior.stat);
    })) throw invalidRelease();
}

function ownedPath(location: string, directory = false): Stats {
  if (realpathSync(location) !== location) throw invalidRelease();
  const stat = lstatSync(location);
  if (stat.mode & 0o7022 || (directory ? !stat.isDirectory() : !stat.isFile())) throw invalidRelease();
  return stat;
}

/** The package's signed product inventory includes these exact bootstrap, grammar and profile bytes. */
export function verifyOmlxHelpers(directory: string): string[] {
  ownedPath(directory, true);
  return HELPER_FILES.map(name => {
    const file = path.join(directory, name);
    const before = ownedPath(file);
    if (before.size < 1 || before.size > 64 * 1024) throw invalidRelease();
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!sameStat(fstatSync(fd), before)) throw invalidRelease();
      const digest = createHash('sha256').update(readFileSync(fd)).digest('hex');
      if (digest !== release.helperSha256[name] || !sameStat(before, ownedPath(file))) throw invalidRelease();
    } finally {
      closeSync(fd);
    }
    return file;
  });
}

/** Only a host-configured, fully pinned external app can supply an interpreter. */
export async function preparePackagedOmlxLaunch(input: PrepareInput): Promise<{
  launch: OmlxLaunch; modelId: string; weightsGiB: number;
} | undefined> {
  const check = () => {
    input.signal?.throwIfAborted();
    input.check?.();
  };
  check();
  let unavailable: OmlxPackageRefusal = 'release-unavailable';
  const refuse = (reason: OmlxPackageRefusal = unavailable) => { input.onUnavailable?.(reason); return undefined; };
  if (process.platform !== release.platform || process.arch !== release.arch || release.version !== OMLX_VERSION
    || !/^[a-f0-9]{64}$/.test(input.modelFingerprint)
    || !Number.isInteger(input.slots) || input.slots < 1 || input.slots > 3
    || !Number.isInteger(input.memoryGiB) || input.memoryGiB < 1 || input.memoryGiB > Math.min(MAX_OMLX_MEMORY_GIB, Math.floor(totalmem() / GIB))) return refuse();
  try {
    const packagedNode = path.join(RELEASE_ROOT, 'runtime/node/bin/node');
    if (realpathSync(process.execPath) !== packagedNode) return refuse();
    ownedPath(RELEASE_ROOT, true);
    ownedPath(packagedNode);
    ownedPath(path.join(RELEASE_ROOT, 'backend-release.json'));
    const bootstrap = ownedPath(RELEASE_PYTHON);
    if (!(bootstrap.mode & 0o111) || bootstrap.size > 1024 * 1024) return refuse();
    verifyOmlxHelpers(SOURCE);
    unavailable = 'app-unavailable';
    const app = externalOmlxAppPath();
    if (!app) return refuse();
    try { lstatSync(app); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return refuse('app-missing');
      throw error;
    }
    inspectExternalApp(app);
    unavailable = 'model-unavailable';
    const model = inspectOmlxModel(input, input.memoryGiB);
    check();
    return {
      modelId: MODEL,
      weightsGiB: model.weightsGiB,
      launch(request) {
        return verifiedLaunch(async signal => {
          const selected = await verifyExternalApp(app, signal);
          check();
          signal.throwIfAborted();
          const scripts = verifyOmlxHelpers(SOURCE);
          if (!sameStat(bootstrap, ownedPath(RELEASE_PYTHON))
            || await hashRegular(RELEASE_PYTHON, bootstrap, signal) !== release.bootstrapPythonSha256) throw invalidRelease();
          signal.throwIfAborted();
          check();
          checkModel(input, model);
          await verifyBootstrapMembers(path.join(RELEASE_ROOT, 'runtime/python/Python.framework/Versions/3.12'), launchPythonPins, signal);
          check();
          const blobs = [...new Set(model.files.filter(file => !inside(model.model, file.canonical)).map(file => file.canonical))];
          if (Buffer.byteLength(blobs.join('\0')) > 128 * 1024 || !selected.sourceAvailable()) throw invalidRelease();
          return {...launchOwned(RELEASE_PYTHON, selected.resources, scripts[0], scripts[1], scripts[2], model.model, blobs, input, request),
            sourceAvailable:selected.sourceAvailable};
        }, input.signal);
      },
    };
  } catch {
    check();
    return refuse();
  }
}

/** Keep verification inside the exact launch attempt and retire it before a fallback may proceed. */
export function verifiedLaunch(launch: (signal: AbortSignal) => Promise<OmlxChild>, parent?: AbortSignal): OmlxChild {
  const control = new AbortController();
  const abort = () => control.abort();
  if (parent?.aborted) abort();
  else parent?.addEventListener('abort', abort, {once:true});
  let child: OmlxChild | undefined;
  const pending = Promise.resolve().then(() => {
    control.signal.throwIfAborted();
    return launch(control.signal);
  }).then(next => {
    child = next;
    if (control.signal.aborted) {
      try { next.endInput(); } catch { /* The acquired child still owns retirement. */ }
    }
    return next;
  }).finally(() => parent?.removeEventListener('abort', abort));
  return {
    ready:pending.then(next=>next.ready),
    exited:pending.then(next=>next.exited, ()=>{}),
    endInput() { abort(); child?.endInput(); },
    signal(value) { abort(); child?.signal(value); },
    sourceAvailable(refuse) { return child?.sourceAvailable?.(refuse) ?? false; },
  };
}

export function parseOmlxReadiness(frame: Buffer): {host: string; port: number; version: string} {
  const value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(frame));
  if (!value || Object.keys(value).length !== 3 || value.host !== HOST || value.version !== OMLX_VERSION
    || !Number.isSafeInteger(value.port) || value.port < 1024 || value.port > 65535) throw invalidRelease();
  return {host: HOST, port: value.port, version: OMLX_VERSION};
}

// int-b69190 (BA O-N1): state folders a crash left behind are swept at the next supervisor start.
const STATE_PREFIX = 'zeroos-omlx-';
const STATE_NAME = /^zeroos-omlx-[A-Za-z0-9]{6}$/; // exactly what mkdtempSync(prefix) creates
const liveStates = new Set<string>();

/** Remove leftover worker state folders in the launch temp dir. Only exact mkdtemp names, real directories (lstat,
 *  never a symlink), owned by this uid with mode 0700, older than minAgeMs, and not used by a live worker. Best effort;
 *  never throws. rmSync unlinks links inside the folder without following them. */
export function sweepStaleOmlxState(options: {dir?: string; minAgeMs?: number; now?: number; live?: ReadonlySet<string>} = {}) {
  const result = {removed: 0, kept: 0};
  let dir: string;
  let names: string[];
  try { dir = realpathSync(options.dir ?? tmpdir()); names = readdirSync(dir); } catch { return result; }
  const now = options.now ?? Date.now(), minAge = options.minAgeMs ?? 60_000;
  const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
  for (const name of names) {
    if (!name.startsWith(STATE_PREFIX) || !STATE_NAME.test(name)) continue;
    const full = path.join(dir, name);
    try {
      const st = lstatSync(full);
      if (!st.isDirectory() || st.uid !== uid || (st.mode & 0o777) !== 0o700
        || liveStates.has(full) || options.live?.has(full) || now - st.mtimeMs < minAge) { result.kept++; continue; }
      const again = lstatSync(full);
      if (again.dev !== st.dev || again.ino !== st.ino || !again.isDirectory()) { result.kept++; continue; }
      rmSync(full, {recursive: true, force: true});
      result.removed++;
    } catch { result.kept++; }
  }
  return result;
}

function launchOwned(trustedPython: string, resources: string, bootstrap: string, service: string,
  profile: string, modelPath: string, blobs: string[], input: BudgetInputs & {modelFingerprint: string; approvedDirectory?: true}, request: OmlxLaunchRequest): OmlxChild {
  if (request.host !== HOST || request.port !== 0 || !/^[a-f0-9]{64}$/.test(request.apiKey)) throw invalidRelease();
  const state = mkdtempSync(path.join(realpathSync(tmpdir()), 'zeroos-omlx-'));
  liveStates.add(state);
  const owner = lstatSync(state);
  function cleanup() {
    liveStates.delete(state);
    try {
      const current = lstatSync(state);
      if (owner.dev === current.dev && owner.ino === current.ino && current.isDirectory()) {
        rmSync(state, {recursive: true, force: true});
      }
    } catch { /* isolated cleanup cannot change the owned process exit receipt */ }
  }

  let child: ReturnType<typeof spawn>;
  try {
    if ((owner.mode & 0o777) !== 0o700) throw invalidRelease();
    // The release-owned binder applies Seatbelt before any external code is mapped.
    child = spawn(trustedPython, ['-I', '-S', '-B', bootstrap, state, resources, service, profile, modelPath, ...blobs], {
      cwd: state, detached: false, stdio: ['pipe', 'pipe', 'ignore'],
      env: {HOME: state, TMPDIR: state, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8',
        HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1'},
    });
  } catch {
    cleanup();
    throw invalidRelease();
  }
  const {stdin, stdout} = child;
  const exited = new Promise<void>(resolve => {
    // Exit covers the very same process launched above. The kernel profile
    // denies process creation before any upstream imports or inference.
    child.once('close', () => { cleanup(); resolve(); });
  });
  let failed: (reason: Error) => void;
  const ready = new Promise<ReturnType<typeof parseOmlxReadiness>>((resolve, reject) => {
    failed = reject;
    let prefix: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    const data = (chunk: Buffer) => {
      const lineEnd = chunk.indexOf(10);
      const part = lineEnd < 0 ? chunk : chunk.subarray(0, lineEnd);
      if (part.length + prefix.length > READY_BYTES || lineEnd >= 0) {
        stdout?.removeListener('data', data);
        stdout?.resume();
        try {
          if (part.length + prefix.length > READY_BYTES) throw invalidRelease();
          resolve(parseOmlxReadiness(Buffer.concat([prefix, part])));
        } catch { reject(invalidRelease()); }
      } else {
        prefix = Buffer.concat([prefix, part]);
      }
    };
    stdout?.on('data', data);
    stdout?.once('error', () => reject(invalidRelease()));
    void exited.then(() => reject(invalidRelease()));
  });
  child.on('error', () => failed(invalidRelease()));
  stdin?.on('error', () => failed(invalidRelease()));
  try {
    stdin?.write(JSON.stringify({apiKey: request.apiKey, modelPath, modelFingerprint: input.modelFingerprint,
      ...(input.approvedDirectory ? {approvedDirectory:true} : {}),
      slots: input.slots, memoryGiB: input.memoryGiB}) + '\n');
  } catch {
    failed!(invalidRelease());
  }
  return {
    ready, exited,
    endInput() { stdin?.end(); },
    signal(signal) { child.kill(signal); },
  };
}
