// S4 (docs/architecture-gates/2026-12-06-205-start-stop-speed.md): the Supervisor-only start/stop integrity stat cache.
// Gate tests (1)-(13) in order of the gate's Proof list, plus the guards that stay green on the cached path.
// Real Supervisor Start/Stop/Recovery in a disposable HOME; model, RAM, telemetry and semantic runtime stubbed as in
// lifecycleIntegrity.test.ts. Volume facts are injected through the existing fsIdentity test seam (no launcher helper here).
import assert from 'node:assert/strict';
import { lstatSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test, { mock } from 'node:test';

const CHILD = process.env.ZEROOS_S4_CHILD;
const home = CHILD ? process.env.HOME! : await fs.mkdtemp(path.join(os.tmpdir(), 's4-integrity-cache-'));
process.env.HOME = home;
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
const noop = async () => {};
const runtime = () => ({ state: 'ready', loaded: true, reasoningAvailable: true, model: 'synthetic', runtime: 'synthetic' });
stub('modelProvider', { localMlxProvider: { status: runtime, start: async () => runtime(), load: async () => runtime(), stop: async () => ({ state: 'stopped', loaded: false }), cancel: noop } });
stub('ramPolice', { ensureMonitor: async () => ({ totalGb: 32, pressureLevel: 'normal', swap: { usedGb: 0 } }), stopMonitor: noop });
stub('semanticRecall', { openSemanticAdmission: noop, closeSemanticAdmission: noop, shutdownSemanticRuntime: noop, flushSemanticWrites: noop });
stub('storageTelemetry', { storageTelemetry: { start: noop, stop: noop, close: noop } });
const supervisor = await import('./supervisor.js');
const marker = await import('./stateIntegrity.js');
const { writeConfig } = await import('./config.js');
const dataRoot = await import('./dataRoot.js');
const { ordinaryOperations } = await import('./ordinaryOperations.js');

const DAY = 24 * 60 * 60 * 1000;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const stateFile = (name: string) => path.join(home, '.zeroos', name);
const CACHE = () => stateFile('integrity-cache.json');
const FLAG = () => stateFile('integrity-full-check-required');
// RED: the cache module and the hash counter do not exist before S4.
type CacheModule = {
  whenBackgroundPassSettles(): Promise<void>; cancelBackgroundPass(): Promise<void>; fullCheckRequiredInMemory(): boolean;
  boundCacheEntries<T extends { hashedAt: number }>(entries: T[], cap: number, header: number): T[];
  privateCacheFile(stat: { uid: number; mode: number; nlink: number }, uid?: number): boolean;
};
const cacheModule = async (): Promise<CacheModule> => await import('./integrityCache.js') as unknown as CacheModule;

async function useVolume(kind: 'apfs' | 'other' | 'none') {
  const { setVolumeSourceForTesting } = await import('./fsIdentity.js');
  if (kind === 'none') { setVolumeSourceForTesting(null); return; }
  setVolumeSourceForTesting({ facts: target => {
    const st = lstatSync(target);
    return { dev: st.dev, ino: String(st.ino), owner: 501, flags: 0x1000, flagsExt: 0, apfs: kind === 'apfs', systemDataMount: false, uuid: '' };
  } });
}
const hashed: string[] = [];
let onHash: ((relative: string) => void) | undefined;
async function counting() {
  const integrity = await import('./lifecycleIntegrity.js') as Record<string, unknown>;
  if (typeof integrity.setHashObserverForTesting !== 'function') throw new Error('RED: lifecycleIntegrity has no test-only hash counter.');
  (integrity.setHashObserverForTesting as (observer?: (relative: string) => void) => void)(relative => { hashed.push(relative); onHash?.(relative); });
  hashed.length = 0;
}
const take = () => hashed.splice(0).sort();
async function startZ() { supervisor.start(); await supervisor.waitForCurrentTransition(); return supervisor.status(); }
async function stopZ() { supervisor.stop(); await supervisor.waitForCurrentTransition(); return supervisor.status(); }
async function recoverZ() { supervisor.recover(); await supervisor.waitForCurrentTransition(); return supervisor.status(); }
async function writeJson(root: string, relative: string, value: unknown) {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value));
}
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
/** Synthetic Assets and BioVault documents, then older than the racily-clean window. */
async function fixture(name: string, assetCount: number, docCount = 2) {
  const root = path.join(home, name);
  await writeConfig({ dataRoot: root });
  assert.equal((await dataRoot.create(root)).ok, true);
  await fs.mkdir(path.join(root, 'assets/generated'), { recursive: true });
  const assets = [], files: string[] = [], expected = new Map<string, Buffer>();
  for (let i = 0; i < assetCount; i++) {
    const bytes = Buffer.from(`synthetic asset ${name} ${i}`.padEnd(96, '.'));
    const filename = `generated/a${i}.png`;
    await fs.writeFile(path.join(root, 'assets', filename), bytes);
    assets.push({ id: `asset_img_${i}`, createdAt: '2026-09-14T00:00:00Z', prompt: 'synthetic', filename, sha256: sha(bytes), width: null, height: null, source: 'image-generation' });
    files.push(`assets/${filename}`); expected.set(`assets/${filename}`, bytes);
  }
  await writeJson(root, 'assets/index.json', { schemaVersion: 1, assets });
  const documents = [];
  for (let i = 0; i < docCount; i++) {
    const id = randomUUID(), bytes = Buffer.from(`synthetic document ${name} ${i}`.padEnd(80, '-'));
    await fs.mkdir(path.join(root, 'biovault'), { recursive: true });
    await fs.writeFile(path.join(root, 'biovault', id), bytes);
    documents.push({ id, title: 'Synthetic', originalName: 'synthetic.txt', source: 'manual', importedAt: '2026-09-14T00:00:00Z', bytes: bytes.length, hash: sha(bytes) });
    files.push(`biovault/${id}`); expected.set(`biovault/${id}`, bytes);
  }
  await writeJson(root, 'biovault/vault.json', { schemaVersion: 1, body: { heightCm: null, weightKg: null }, measurements: [], documents });
  await sleep(2100);
  return { root, all: files.sort(), expected };
}
type Entry = { store: string; relative: string; sha256: string; bytes?: number; size: string; ino: string; mtimeNs: string; ctimeNs: string; hashedAt: number };
type CacheFile = { formatVersion: number; sessionId: string; startsSinceSweep: number; root: Record<string, unknown>; entries: Entry[] };
const readCache = async (): Promise<CacheFile> => JSON.parse(await fs.readFile(CACHE(), 'utf8'));
const writeCache = (value: unknown) => fs.writeFile(CACHE(), typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 });
const keyOf = async (file: string) => { const st = await fs.lstat(file, { bigint: true }); return { size: String(st.size), ino: String(st.ino), mtimeNs: String(st.mtimeNs), ctimeNs: String(st.ctimeNs) }; };
const exists = (file: string) => fs.lstat(file).then(() => true, () => false);
/** Bytes changed without the key showing it (the accepted mmap limit, gate Probes): same size, the cache key re-forged. */
async function forgeUnseenChange(root: string, relative: string, ageMs = 4 * DAY) {
  const file = path.join(root, relative), old = await fs.readFile(file);
  await fs.writeFile(file, Buffer.alloc(old.length, 0x58));
  const cache = await readCache(), entry = cache.entries.find(e => e.relative === relative);
  assert.ok(entry, `cache entry for ${relative}`);
  Object.assign(entry, await keyOf(file), { hashedAt: Date.now() - ageMs });
  await writeCache(cache);
  return old;
}
async function child(phase: string) {
  const execArgv = process.execArgv.filter(arg => !arg.startsWith('--test'));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, ZEROOS_S4_CHILD: phase };
  delete env.NODE_TEST_CONTEXT;
  return { args: [...execArgv, fileURLToPath(import.meta.url)], env };
}
const childResult = (stdout: string) => {
  const line = stdout.split('\n').find(text => text.startsWith('S4CHILD '));
  assert.ok(line, `child result line missing:\n${stdout.slice(-2000)}`);
  return JSON.parse(line.slice(8)) as { lifecycle: string; hashed: string[]; stop?: string };
};

if (CHILD) {
  // A new Supervisor process over the parent's HOME (gate test (6) and (11)).
  await useVolume('apfs'); await counting();
  if (CHILD === 'off-then-start' || CHILD === 'transition-then-start') {
    if (CHILD === 'off-then-start') {
      const lease = ordinaryOperations.acquire(); assert.ok(lease);
      try { await lease.prepare(); } finally { lease.release(); }
      assert.equal(JSON.parse(await fs.readFile(marker.sessionMarkerPath(), 'utf8')).state, 'running', 'the OFF operation owns a running marker');
    } else {
      const observed = await dataRoot.configuredRoot();
      const changed = await supervisor.changeDataRoot({ action: 'adopt', path: observed.path, expectedConfiguredIdentity: observed.identity });
      assert.equal(changed.ok, true, JSON.stringify(changed));
    }
    const started = await startZ(); const result = { lifecycle: started.lifecycle, hashed: take() };
    const stopped = await stopZ();
    console.log(`S4CHILD ${JSON.stringify({ ...result, stop: stopped.lifecycle })}`);
    process.exit(0);
  }
  if (CHILD === 'start-and-hold') {
    const started = await startZ();
    console.log(`S4CHILD ${JSON.stringify({ lifecycle: started.lifecycle, hashed: take() })}`);
    setInterval(() => undefined, 1000);
    await new Promise(() => undefined);
  }
  throw new Error(`Unknown child phase ${CHILD}`);
}

const big: { root?: string; all?: string[] } = {};
test('(1) 10,000 assets: real Start -> Stop -> Start hashes 0 unchanged files at Stop and at the second Start', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { root, all } = await fixture('big', 10_000, 20);
  Object.assign(big, { root, all });
  assert.equal((await startZ()).lifecycle, 'ready');
  assert.equal(take().length, 10_020, 'the first Start is a full check');
  await cache.whenBackgroundPassSettles();
  assert.equal((await stopZ()).lifecycle, 'off');
  assert.deepEqual(take(), [], 'Stop hashes 0 unchanged files');
  const written = await readCache();
  assert.equal(written.formatVersion, 1);
  assert.equal(written.entries.length, 10_020);
  assert.equal(written.sessionId, JSON.parse(await fs.readFile(marker.sessionMarkerPath(), 'utf8')).sessionId, 'bound to the sealed session');
  assert.equal((await fs.lstat(CACHE())).mode & 0o777, 0o600);
  assert.equal((await fs.lstat(path.dirname(CACHE()))).mode & 0o777, 0o700);
  assert.equal((await startZ()).lifecycle, 'ready');
  assert.deepEqual(take(), [], 'the second Start hashes 0 unchanged files (acceptance: the fast path hits on a normal Stop -> Start)');
  await cache.whenBackgroundPassSettles();
  assert.equal((await stopZ()).lifecycle, 'off');
  assert.deepEqual(take(), []);
});

test('(8) Stop with the full-check flag set fails at once: Shutdown incomplete, 0 files hashed, under 90 s on the big fixture', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  assert.ok(big.root, 'needs the 10,000-asset fixture of test (1)');
  await writeConfig({ dataRoot: big.root });
  assert.equal((await startZ()).lifecycle, 'ready');
  take(); await cache.whenBackgroundPassSettles();
  const running = await fs.readFile(marker.sessionMarkerPath(), 'utf8');
  await fs.writeFile(FLAG(), '', { mode: 0o600 }); // presence alone means set
  const began = Date.now();
  const stopped = await stopZ();
  const elapsed = Date.now() - began;
  assert.equal(stopped.lifecycle, 'recovery');
  assert.match(stopped.message, /^Shutdown incomplete: /);
  assert.deepEqual(take(), [], 'no rehash at Stop');
  assert.ok(elapsed < 90_000, `Stop took ${elapsed} ms`);
  assert.equal(await fs.readFile(marker.sessionMarkerPath(), 'utf8'), running, 'the marker stays running');
  assert.equal((await recoverZ()).lifecycle, 'off');
  assert.equal(take().length, 10_020, 'Recovery runs the full check');
  assert.equal(await exists(FLAG()), false, 'a successful full Recovery check clears the flag');
  assert.equal(cache.fullCheckRequiredInMemory(), false);
});

test('(2) a forged entry with a matching key but different bytes is found by the background pass', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { root, all, expected } = await fixture('forged', 5);
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  const victim = all.find(f => f.startsWith('assets/'))!;
  await forgeUnseenChange(root, victim);
  assert.equal((await startZ()).lifecycle, 'ready', 'Start trusts the forged entry (the accepted limit)');
  assert.deepEqual(take(), []);
  await cache.whenBackgroundPassSettles();
  assert.ok(take().includes(victim), 'the background pass rehashed the old entry');
  assert.equal(await exists(FLAG()), true, 'the mismatch is persisted');
  assert.equal(cache.fullCheckRequiredInMemory(), true);
  assert.equal(await exists(CACHE()), false, 'the cache is deleted');
  assert.match(await fs.readFile(marker.recoveryLogPath(), 'utf8'), /integrity/i);
  const stopped = await stopZ();
  assert.equal(stopped.lifecycle, 'recovery'); assert.match(stopped.message, /^Shutdown incomplete: /); assert.deepEqual(take(), []);
  assert.equal((await recoverZ()).recovery.state, 'failed', 'the full Recovery check finds the changed bytes');
  await fs.writeFile(path.join(root, victim), expected.get(victim)!);
  assert.equal((await recoverZ()).lifecycle, 'off');
  assert.equal(await exists(FLAG()), false);
});

test('(3) corrupt, oversized, wrong-version, wrong-session, wrong-root and wrong-dev caches cause a full rehash and no Recovery', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { root, all } = await fixture('variants', 4);
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  const other = await fs.mkdtemp(path.join(home, 'other-root-')), otherStat = await fs.lstat(other);
  // Each variant is built from the cache that is valid right now (bound to the last sealed session).
  const variants: [string, (valid: CacheFile) => unknown][] = [
    ['control (unchanged)', valid => valid],
    ['corrupt', () => '{"formatVersion":1,'],
    ['oversized', valid => JSON.stringify(valid) + ' '.repeat(64 * 1024 * 1024)],
    ['wrong-version 2', valid => ({ ...valid, formatVersion: 2 })],
    ['wrong-version 0', valid => ({ ...valid, formatVersion: 0 })],
    ['unknown key', valid => ({ ...valid, extra: true })],
    ['wrong-session', valid => ({ ...valid, sessionId: randomUUID() })],
    ['wrong-root', valid => ({ ...valid, root: { ...valid.root, ino: otherStat.ino } })],
    ['wrong-dev (v1)', valid => ({ ...valid, root: { ...valid.root, dev: Number(valid.root.dev) + 1 } })],
  ];
  for (const [label, make] of variants) {
    const valid = await readCache();
    assert.equal(valid.root.path, root); assert.equal(valid.root.volume, undefined, 'v1 binding off the system Data volume');
    await writeCache(make(valid));
    const started = await startZ();
    assert.equal(started.lifecycle, 'ready', `${label}: never Recovery by itself`);
    assert.deepEqual(take(), label.startsWith('control') ? [] : all, label.startsWith('control') ? 'the unchanged cache is used' : `${label}: full rehash`);
    await cache.whenBackgroundPassSettles();
    await stopZ(); take();
  }
  // S4c-1 (review F1): a cache file that is group- or world-accessible or hard-linked is not trusted: full rehash,
  // never Recovery. Another owner cannot be made without root here, so the same predicate is checked with another uid.
  const link = path.join(home, 'integrity-cache-hard-link.json');
  const unsafe: [string, () => Promise<void>][] = [
    ['mode 0644', () => fs.chmod(CACHE(), 0o644)],
    ['mode 0640', () => fs.chmod(CACHE(), 0o640)],
    ['hard link (nlink 2)', () => fs.link(CACHE(), link)],
  ];
  for (const [label, prepare] of unsafe) {
    assert.equal((await readCache()).entries.length, all.length, `${label}: a valid cache exists first`);
    await prepare();
    let started;
    try { started = await startZ(); } finally { await fs.rm(link, { force: true }); }
    assert.equal(started.lifecycle, 'ready', `${label}: never Recovery by itself`);
    assert.deepEqual(take(), all, `${label}: full rehash`);
    await cache.whenBackgroundPassSettles();
    await stopZ(); take();
  }
  const uid = process.getuid!(), own = await fs.lstat(CACHE());
  assert.equal(cache.privateCacheFile(own), true, 'the written cache is private to this account');
  assert.equal((own.mode & 0o777), 0o600);
  assert.equal(cache.privateCacheFile({ uid: uid + 1, mode: 0o100600, nlink: 1 }), false, 'another owner');
  assert.equal(cache.privateCacheFile({ uid: 0, mode: 0o100600, nlink: 1 }, uid === 0 ? 501 : uid), false, 'root-owned');
  assert.equal(cache.privateCacheFile({ uid, mode: 0o100602, nlink: 1 }), false, 'world-writable');
  assert.equal(cache.privateCacheFile({ uid, mode: 0o100600, nlink: 2 }), false, 'hard-linked');
  // Over the cap a writer keeps a bounded subset, evicting the oldest hashedAt first.
  const entries = [1, 5, 3, 4, 2].map(hashedAt => ({ hashedAt, pad: 'x'.repeat(50) }));
  const kept = cache.boundCacheEntries(entries, 3 * (JSON.stringify(entries[0]).length + 1) + 10, 10);
  assert.deepEqual(kept.map(e => e.hashedAt).sort(), [3, 4, 5]);
});

test('(4) Recovery stage 3 hashes every file even with a valid cache', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { all } = await fixture('recovery', 4);
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  assert.equal((await readCache()).entries.length, all.length, 'a valid cache exists');
  await fs.writeFile(marker.sessionMarkerPath(), JSON.stringify({ schemaVersion: 1, state: 'running', sessionId: 'previous-process', updatedAt: '2026-01-01T00:00:00.000Z' }));
  assert.equal((await startZ()).lifecycle, 'recovery');
  assert.deepEqual(take(), []);
  assert.equal((await recoverZ()).lifecycle, 'ready', 'a successful Recovery resumes the requested Start');
  assert.deepEqual(take(), [...all, ...all].sort(), 'Recovery hashes every file (never reads the cache), then the resumed Start is full (trusted base dropped)');
  await cache.whenBackgroundPassSettles(); await stopZ(); take();
});

test('(5) a file changed between the two fstats is not recorded', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { root, all } = await fixture('between', 3);
  const victim = all[0];
  onHash = relative => {
    if (relative !== victim) return;
    lstatSync(path.join(root, victim)); // the change lands after the first fstat, before the second
    process.getBuiltinModule('node:fs').chmodSync(path.join(root, victim), 0o640);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2100); // outside the 2 s racily-clean window
  };
  try { assert.equal((await startZ()).lifecycle, 'ready'); } finally { onHash = undefined; }
  assert.deepEqual(take(), all);
  const recorded = (await readCache()).entries.map(e => e.relative).sort();
  assert.deepEqual(recorded, all.filter(f => f !== victim), 'only stable files are recorded');
  await cache.whenBackgroundPassSettles();
  await stopZ();
  assert.deepEqual(take(), [victim], 'Stop rehashes the unrecorded file only');
});

test('(6) S4-4 fast path: a new Supervisor process, one OFF operation, then Start hashes 0; after a data-root transition it hashes all', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { all } = await fixture('offpath', 6);
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  const first = await child('off-then-start');
  const run = spawnSync(process.execPath, first.args, { env: first.env, encoding: 'utf8', timeout: 180_000 });
  assert.equal(run.status, 0, run.stderr.slice(-3000));
  const offResult = childResult(run.stdout);
  assert.equal(offResult.lifecycle, 'ready'); assert.equal(offResult.stop, 'off');
  assert.deepEqual(offResult.hashed, [], 'new process + OFF operation + Start: 0 unchanged files hashed');
  const second = await child('transition-then-start');
  const run2 = spawnSync(process.execPath, second.args, { env: second.env, encoding: 'utf8', timeout: 180_000 });
  assert.equal(run2.status, 0, run2.stderr.slice(-3000));
  const transitionResult = childResult(run2.stdout);
  assert.equal(transitionResult.lifecycle, 'ready');
  assert.deepEqual(transitionResult.hashed, all, 'a data-root transition drops the trusted base');
});

test('(7) background mismatch during Stop cancel keeps the flag', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { root, all, expected } = await fixture('cancel', 3);
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  const victim = all[0];
  await forgeUnseenChange(root, victim);
  let stopping: Promise<void> | undefined;
  onHash = relative => {
    if (relative !== victim || stopping) return;
    supervisor.stop(); // Stop's prepare cancels the pass while it is inside this file
    stopping = cache.cancelBackgroundPass();
  };
  try {
    assert.equal((await startZ()).lifecycle, 'ready');
    while (!stopping) await sleep(10);
    await stopping; await supervisor.waitForCurrentTransition();
  } finally { onHash = undefined; }
  const status = supervisor.status();
  assert.equal(status.lifecycle, 'recovery'); assert.match(status.message, /^Shutdown incomplete: /);
  assert.deepEqual(take(), [victim], 'only the background pass hashed; Stop hashed nothing');
  assert.equal(await exists(FLAG()), true, 'disk flag kept');
  assert.equal(cache.fullCheckRequiredInMemory(), true, 'memory flag kept');
  await fs.writeFile(path.join(root, victim), expected.get(victim)!);
  assert.equal((await recoverZ()).lifecycle, 'off');
  assert.equal(await exists(FLAG()), false);
});

test('(9) a RENAME_SWAP of an asset path is rehashed', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { root, all, expected } = await fixture('swap', 3);
  const victim = all.find(f => f.startsWith('assets/'))!;
  const same = path.join(root, 'assets/generated/spare-same.bin'), different = path.join(root, 'assets/generated/spare-different.bin');
  await fs.writeFile(same, expected.get(victim)!); await fs.writeFile(different, Buffer.alloc(expected.get(victim)!.length, 0x51));
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  const swap = (a: string, b: string) => {
    const done = spawnSync('/usr/bin/python3', ['-I', '-B', '-c', 'import ctypes,sys\nlibc=ctypes.CDLL(None,use_errno=True)\nsys.exit(0 if libc.renamex_np(sys.argv[1].encode(),sys.argv[2].encode(),2)==0 else ctypes.get_errno())', a, b], { encoding: 'utf8' });
    assert.equal(done.status, 0, `renamex_np(RENAME_SWAP) failed: ${done.status} ${done.stderr}`);
  };
  swap(path.join(root, victim), same);
  assert.equal((await startZ()).lifecycle, 'ready');
  assert.deepEqual(take(), [victim], 'the swapped path has another ino and ctime: rehashed alone');
  await cache.whenBackgroundPassSettles(); await stopZ(); take();
  swap(path.join(root, victim), different);
  assert.equal((await startZ()).lifecycle, 'recovery', 'a swap with other bytes is detected');
  swap(path.join(root, victim), different);
  assert.equal((await recoverZ()).lifecycle, 'ready');
  await cache.whenBackgroundPassSettles(); await stopZ(); take();
});

test('(10) a root whose helper facts say not APFS, or no helper, does not use the cache', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { all } = await fixture('notapfs', 3);
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  const before = await fs.readFile(CACHE(), 'utf8');
  for (const kind of ['other', 'none'] as const) {
    await useVolume(kind);
    assert.equal((await startZ()).lifecycle, 'ready'); assert.deepEqual(take(), all, `${kind}: Start is full`);
    await cache.whenBackgroundPassSettles();
    assert.equal((await stopZ()).lifecycle, 'off'); assert.deepEqual(take(), all, `${kind}: Stop is full`);
    assert.equal(await fs.readFile(CACHE(), 'utf8'), before, `${kind}: the cache is neither read nor written`);
  }
  await useVolume('apfs');
});

test('(11) a kill after the flag write leads to Recovery, a full check and a cleared flag; a set flag forces a full Start', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { root, all, expected } = await fixture('killed', 3);
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  const victim = all[0];
  await forgeUnseenChange(root, victim);
  const spec = await child('start-and-hold');
  const proc = spawn(process.execPath, spec.args, { env: spec.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = ''; proc.stderr.on('data', d => { stderr += d; });
  const exited = new Promise<number | null>(resolve => proc.on('exit', code => resolve(code)));
  const deadline = Date.now() + 120_000;
  while (!(await exists(FLAG()))) { assert.ok(Date.now() < deadline, `flag never written: ${stderr.slice(-2000)}`); await sleep(50); }
  proc.kill('SIGKILL'); await exited;
  assert.equal(JSON.parse(await fs.readFile(marker.sessionMarkerPath(), 'utf8')).state, 'running', 'the killed process left its marker running');
  assert.equal((await startZ()).lifecycle, 'recovery');
  assert.equal((await recoverZ()).recovery.state, 'failed', 'Recovery runs the full check and finds the bytes');
  assert.ok(take().includes(victim));
  await fs.writeFile(path.join(root, victim), expected.get(victim)!);
  assert.equal((await recoverZ()).lifecycle, 'off');
  assert.deepEqual(take(), all);
  assert.equal(await exists(FLAG()), false, 'cleared after a successful full validation');
  // The restored file must age past the two-second window before Start can cache it.
  await sleep(2100);
  // A set flag forces a full Start, which then clears it.
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ();
  assert.deepEqual(take(), [], 'trusted again');
  await fs.writeFile(FLAG(), '', { mode: 0o600 });
  assert.equal((await startZ()).lifecycle, 'ready');
  assert.deepEqual(take(), all, 'the flag forces a full Start');
  assert.equal(await exists(FLAG()), false);
  await cache.whenBackgroundPassSettles(); await stopZ(); take();
});

test('(12) entries older than 7 days and the 10th Start rehash at Start; Stop never rehashes by age', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { all } = await fixture('aging', 4);
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  const aged = (await readCache());
  for (const entry of aged.entries.slice(0, 2)) entry.hashedAt = Date.now() - 8 * DAY;
  await writeCache(aged);
  assert.equal((await startZ()).lifecycle, 'ready');
  assert.deepEqual(take(), aged.entries.slice(0, 2).map(e => e.relative).sort(), 'Start rehashes only the entries older than 7 days');
  await cache.whenBackgroundPassSettles(); take();
  const old = await readCache();
  for (const entry of old.entries) entry.hashedAt = Date.now() - 8 * DAY;
  await writeCache(old);
  assert.equal((await stopZ()).lifecycle, 'off');
  assert.deepEqual(take(), [], 'Stop never rehashes by age');
  // Fresh sweep, then Starts 1..9 use the cache and the 10th ignores it.
  const sweep = await fixture('tenth', 3);
  await startZ(); assert.deepEqual(take(), sweep.all); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  for (let n = 1; n <= 10; n++) {
    assert.equal((await startZ()).lifecycle, 'ready');
    assert.deepEqual(take(), n < 10 ? [] : sweep.all, `Start ${n} after the sweep`);
    await cache.whenBackgroundPassSettles(); await stopZ(); take();
  }
  assert.equal((await readCache()).startsSinceSweep, 0, 'the 10th Start was a full sweep');
});

test('(13) static: only the Supervisor imports the cache module; it reads no environment; the counter has no production caller', async () => {
  const sourceRoot = path.dirname(fileURLToPath(import.meta.url));
  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') await walk(file); }
      else if (/\.(ts|tsx|mts|js|mjs)$/.test(entry.name) && !/\.test\.tsx?$|\.fixture\.ts$/.test(entry.name)) files.push(file);
    }
  };
  await walk(sourceRoot);
  const importers = [], counterUsers = [];
  for (const file of files) {
    const text = await fs.readFile(file, 'utf8');
    if (/integrityCache(\.js|\.ts)?['"]/.test(text) && path.basename(file) !== 'integrityCache.ts') importers.push(path.relative(sourceRoot, file));
    if (/setHashObserverForTesting/.test(text) && path.basename(file) !== 'lifecycleIntegrity.ts') counterUsers.push(path.relative(sourceRoot, file));
  }
  assert.deepEqual(importers, ['supervisor.ts'], 'no route, installer or other module imports the cache');
  assert.deepEqual(counterUsers, [], 'the test-only hash counter has no production caller');
  const own = await fs.readFile(path.join(sourceRoot, 'integrityCache.ts'), 'utf8');
  assert.doesNotMatch(own, /process\s*\.\s*env|getenv|\benv\s*\[/, 'the cache reads no environment variable');
  assert.doesNotMatch(own, /from ['"]\.\/(routes|server|app)\b/, 'the cache never reaches a route');
  for (const file of files.filter(f => f.includes(`${path.sep}routes${path.sep}`))) assert.doesNotMatch(await fs.readFile(file, 'utf8'), /integrity-cache|integrity-full-check-required/);
  const integrity = await fs.readFile(path.join(sourceRoot, 'lifecycleIntegrity.ts'), 'utf8');
  assert.doesNotMatch(integrity, /integrityCache/, 'lifecycleIntegrity receives the cache only as an argument');
});

test('(14) S4c-2: a file changed right before its hash (inside the 2 s racily-clean window) is not recorded', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { root, all } = await fixture('racy', 3, 2);
  // The change lands before the victim's first fstat, so both fstats agree: only the racily-clean rule keeps it out.
  const victim = all.filter(f => f.startsWith('biovault/')).at(-1)!;
  let changed = false;
  onHash = relative => {
    if (changed || !relative.startsWith('assets/')) return;
    changed = true;
    process.getBuiltinModule('node:fs').chmodSync(path.join(root, victim), 0o640);
  };
  try { assert.equal((await startZ()).lifecycle, 'ready'); } finally { onHash = undefined; }
  assert.equal(changed, true);
  assert.deepEqual(take(), all);
  const recorded = (await readCache()).entries.map(e => e.relative).sort();
  assert.deepEqual(recorded, all.filter(f => f !== victim), 'the racily-clean file is not recorded');
  await cache.whenBackgroundPassSettles();
  await stopZ();
  assert.deepEqual(take(), [victim], 'Stop rehashes the racily-clean file only');
});

test('(15) S4c-3: a Stop whose preparation fails early still awaits the background pass before it drops trust', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { root, all } = await fixture('early-fail', 2, 1);
  // A large victim keeps the background pass inside one file while Stop's preparation fails.
  const victim = all.find(f => f.startsWith('assets/'))!, large = Buffer.alloc(128 * 1024 * 1024, 0x41);
  const index = JSON.parse(await fs.readFile(path.join(root, 'assets/index.json'), 'utf8'));
  index.assets.find((a: { filename: string }) => `assets/${a.filename}` === victim).sha256 = sha(large);
  await fs.writeFile(path.join(root, victim), large);
  await writeJson(root, 'assets/index.json', index);
  await sleep(2100);
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  await forgeUnseenChange(root, victim);
  let stopping = false, drain: { mock: { restore(): void } } | undefined;
  onHash = relative => {
    if (relative !== victim || stopping) return;
    stopping = true;
    drain = mock.method(ordinaryOperations, 'drain', async () => { throw new Error('synthetic drain failure'); });
    supervisor.stop();
  };
  try {
    assert.equal((await startZ()).lifecycle, 'ready');
    while (!stopping) await sleep(10);
    await supervisor.waitForCurrentTransition();
    const status = supervisor.status();
    assert.equal(status.lifecycle, 'recovery'); assert.match(status.message, /^Shutdown incomplete: /);
    // RED before S4c-3: Stop failed and dropped trust while the pass was still hashing the victim.
    assert.equal(cache.fullCheckRequiredInMemory(), true, 'the pass settled (memory flag) before the failed Stop finished');
    assert.equal(await exists(FLAG()), true, 'the pass settled (disk flag) before the failed Stop finished');
  } finally { onHash = undefined; drain?.mock.restore(); await cache.whenBackgroundPassSettles(); }
  assert.deepEqual(take(), [victim], 'only the background pass hashed; Stop hashed nothing');
  assert.equal((await recoverZ()).recovery.state, 'failed', 'the full Recovery check finds the changed bytes');
  await fs.writeFile(path.join(root, victim), large);
  assert.equal((await recoverZ()).lifecycle, 'off');
  await cache.whenBackgroundPassSettles();
  assert.equal(await exists(FLAG()), false, 'no pass re-writes the flag after Recovery cleared it');
  assert.equal(cache.fullCheckRequiredInMemory(), false);
  await fs.rm(path.join(root, victim), { force: true });
});

test('(16) S4c-3 static: Recovery and a data-root change cancel and await the background pass before they drop trust', async () => {
  const source = await fs.readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), 'supervisor.ts'), 'utf8');
  const body = (name: string) => {
    const start = source.indexOf(`async function ${name}(`);
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf('\n}\n', start));
  };
  for (const name of ['runRecovery', 'changeDataRoot', 'prepareStop']) {
    const text = body(name), cancel = text.indexOf('integrityCache.cancelBackgroundPass()');
    assert.ok(cancel >= 0, `${name} cancels the background pass`);
    assert.match(text, /await\s+integrityPass\b|await\s+integrityCache\.cancelBackgroundPass\(\)/, `${name} awaits the pass`);
    const drop = text.indexOf('integrityCache.dropIntegrityCacheTrust()');
    if (drop >= 0) assert.ok(cancel < drop, `${name} cancels and awaits before it drops trust`);
  }
});

test('guards on the cached path: touch -r byte change and corrupted documents still go to Recovery / Shutdown incomplete', async () => {
  const cache = await cacheModule(); await counting(); await useVolume('apfs');
  const { root, all, expected } = await fixture('guards', 3, 2);
  await startZ(); await cache.whenBackgroundPassSettles(); await stopZ(); take();
  const asset = all.find(f => f.startsWith('assets/'))!, doc = all.find(f => f.startsWith('biovault/'))!;
  const reference = path.join(home, 'guard-reference');
  await fs.writeFile(reference, ''); spawnSync('/usr/bin/touch', ['-r', path.join(root, asset), reference]);
  await fs.writeFile(path.join(root, asset), Buffer.alloc(expected.get(asset)!.length, 0x41));
  assert.equal(spawnSync('/usr/bin/touch', ['-r', reference, path.join(root, asset)]).status, 0);
  assert.equal((await startZ()).lifecycle, 'recovery', 'a same-size byte change with touch -r is rehashed (ctime) and found');
  await fs.writeFile(path.join(root, asset), expected.get(asset)!);
  assert.equal((await recoverZ()).lifecycle, 'ready');
  await cache.whenBackgroundPassSettles(); await stopZ();
  await startZ(); await cache.whenBackgroundPassSettles(); take();
  await fs.writeFile(path.join(root, doc), 'wrong');
  const stopped = await stopZ();
  assert.equal(stopped.lifecycle, 'recovery'); assert.match(stopped.message, /^Shutdown incomplete: .*referenced bytes/);
  await fs.writeFile(path.join(root, doc), expected.get(doc)!);
  assert.equal((await stopZ()).lifecycle, 'off');
  await fs.writeFile(path.join(root, doc), 'wrong');
  assert.equal((await startZ()).lifecycle, 'recovery', 'a corrupted BioVault document sends Start to Recovery');
  await fs.writeFile(path.join(root, doc), expected.get(doc)!);
  assert.equal((await recoverZ()).lifecycle, 'ready');
  await cache.whenBackgroundPassSettles(); assert.equal((await stopZ()).lifecycle, 'off');
});

test('cleanup', async () => {
  await (await import('./fsIdentity.js')).setVolumeSourceForTesting(undefined);
  await fs.rm(home, { recursive: true, force: true });
});
