import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {createIdentityRuntime, initializeIdentityStore, durableIdentityIO} from './identity.js';
import {syntheticHostEntryAuthority} from './identity.fixture.js';
import {createBackupService} from './backup.js';
import {captureDataRoot} from './backupCapture.js';
import {OrdinaryOperations} from './ordinaryOperations.js';

const barrier = () => {let release!: () => void; const promise = new Promise<void>(r => {release = r;}); return {promise, release};};
async function bounded<T>(work: Promise<T>): Promise<T> {
 let timer: ReturnType<typeof setTimeout> | undefined;
 try {return await Promise.race([work, new Promise<never>((_r, reject) => {timer = setTimeout(() => reject(Error('bounded settlement failed')), 2000);})]);}
 finally {clearTimeout(timer);}
}
async function compose(t: TestContext, phase: 'bulk' | 'frozen' | 'after' | 'flush', deadline = 1000, failedWrite = false, callbackMode?: 'omit' | 'repeat') {
 const top = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'identity-phases-')));
 const root = path.join(top, 'data'), home = path.join(top, 'home'), repo = path.join(top, 'repo');
 await fs.mkdir(path.join(home, 'Desktop'), {recursive: true}); await fs.mkdir(path.join(repo, 'scripts'), {recursive: true});
 for (const file of ['backup-zeroos-data.sh','verify-zeroos-data-backup.sh','restore-zeroos-data.sh']) await fs.writeFile(path.join(repo, 'scripts', file), 'synthetic');
 const directory = path.join(root, 'identity'); await initializeIdentityStore(directory); await fs.writeFile(path.join(root, 'ordinary.txt'), 'generation-one');
 const runtime = createIdentityRuntime({directory, listenerAudience: 'host-local', hostEntryAuthority: syntheticHostEntryAuthority,
  lifetimes: {admin: {idleMs: 60000, absoluteMs: 600000}, personal: {idleMs: 60000, absoluteMs: 600000}},
  ...(failedWrite ? {io: {read: durableIdentityIO.read, write: async () => {throw Error('injected durability failure');}}} : {}),
 }); await runtime.open();
 const entered = barrier(), pending = barrier(); const operations = new OrdinaryOperations(); operations.open('running');
 let packages = 0, cleanups = 0, leases = 0, held = false; let copied: Promise<unknown> = Promise.resolve();
 const entries: string[] = [];
 const service = createBackupService({homeDir: home, repoRoot: repo, stateFile: path.join(home, 'status.json'), identity: runtime,
  identityCaptureTimeoutMs: deadline, operationCoordinator: operations, acquireRootLease: () => {leases++; return () => {leases--;};},
  resolveConfig: async () => ({dataRoot: root, layoutVersion: 1}), flushPersistentWrites: async () => {if (phase === 'flush') {entered.release(); await pending.promise;}}, audit: {append: async () => undefined},
  capture: (source, options) => {
   const work = captureDataRoot(source, {...options, temporaryRoot: top,
    ...(callbackMode === 'omit' ? {captureIdentity: undefined} : callbackMode === 'repeat' ? {captureIdentity: async (copy: () => Promise<void>) => {await options.captureIdentity!(copy); await options.captureIdentity!(copy);}} : {}),
    beforeEntry: async relative => {
    entries.push(relative);
    if (!held && (phase === 'bulk' || phase === 'frozen') && relative === (phase === 'bulk' ? 'ordinary.txt' : 'identity/store.json')) {
     held = true; entered.release(); await pending.promise;
    }
   }, remove: async stage => {cleanups++; await fs.rm(stage, {recursive: true, force: true});}}).then(async stage => {
    if (phase === 'after') {entered.release(); await pending.promise;}
    return stage;
   });
   copied = work.catch(() => undefined); return work;
  },
  // Cancellation tests stop at the package boundary. Real successful archives
  // are tested by restoreQualification's actual script chain.
  runner: async () => {packages++; return {exitCode: 1, stdout: '', stderr: 'packaging boundary only'};},
 });
 t.after(async () => {pending.release(); await service.waitForCurrentRun(); await copied; await fs.rm(top, {recursive: true, force: true});});
 assert.equal((await service.start()).accepted, true); await bounded(entered.promise);
 return {root, runtime, service, operations, pending, entries, counts: () => ({packages, cleanups, leases}), copied: () => copied};
}

for (const phase of ['bulk', 'frozen', 'after'] as const) for (const event of ['Stop', 'endHostAdmin', 'forgetHostSessions', 'suspendHost', 'close', 'cancel'] as const) {
 test(`${phase}: ${event} settles without packaging or racing cleanup against late IO`, async t => {
  const f = await compose(t, phase);
  assert.equal(f.operations.acquire(), null);
  if (phase === 'bulk') assert.equal(f.entries.some(p => p.startsWith('identity')), false);
  if (event === 'Stop') f.operations.close();
  else if (event === 'close') await f.runtime.close({timeoutMs: 100});
  else if (event === 'cancel') f.runtime.cancelBackupCapture();
  else await f.runtime[event]();
  await bounded(f.service.waitForCurrentRun());
  assert.equal(f.service.peek().state, 'failed'); assert.deepEqual(f.counts(), {packages: 0, cleanups: 0, leases: 0});
  assert.equal((await f.service.start()).accepted, false);
  assert.equal((await f.service.startRestore('zeroOS-data-backup-synthetic', true)).accepted, false);
  if (event === 'Stop') await assert.rejects(f.service.verify('zeroOS-data-backup-synthetic'), /admission is closed/);
  else assert.equal((await f.service.verify('zeroOS-data-backup-synthetic')).accepted, false);
  f.pending.release(); await f.copied(); await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(f.counts().cleanups, 1); assert.equal(f.counts().packages, 0);
  assert.equal(f.service.peek().state, 'failed');
  if (event === 'Stop') assert.equal(f.operations.acquire(), null);
  if (event === 'close') assert.equal(f.runtime.state, 'closed');
 });
}

test('bulk mutation is admitted but invalidates Backup before the write can create a mixed checkpoint', async t => {
 const f = await compose(t, 'bulk'); const before = f.runtime.snapshot()!;
 await f.runtime.issueHostSession({description: 'bulk mutation'});
 assert.ok(f.runtime.snapshot()!.revision > before.revision);
 await bounded(f.service.waitForCurrentRun()); assert.equal(f.service.peek().state, 'failed'); assert.equal(f.counts().packages, 0);
 assert.equal(await fs.readFile(path.join(f.root, 'ordinary.txt'), 'utf8'), 'generation-one');
 f.pending.release(); await f.copied(); assert.equal(f.counts().cleanups, 1);
});

test('bulk failed Identity write invalidates capture and retains the writer latch', async t => {
 const f = await compose(t, 'bulk', 1000, true);
 await assert.rejects(f.runtime.issueHostSession({description: 'failing mutation'}));
 assert.ok(f.runtime.latched); await bounded(f.service.waitForCurrentRun());
 assert.equal(f.service.peek().state, 'failed'); assert.equal(f.counts().packages, 0);
});

test('bulk restore hold invalidates capture before changing account/content authority', async t => {
 const f = await compose(t, 'bulk'); const epoch = f.runtime.snapshot()!.epoch;
 await f.runtime.applyRestoreHold('synthetic restore');
 assert.equal(f.runtime.snapshot()!.epoch, epoch + 1);
 assert.ok(f.runtime.snapshot()!.accounts.every(a => a.hold?.kind === 'restore'));
 await bounded(f.service.waitForCurrentRun()); assert.equal(f.service.peek().state, 'failed'); assert.equal(f.counts().packages, 0);
});

test('final frozen window refuses conflicting writes and copies the exact common generation', async t => {
 const f = await compose(t, 'frozen'); const before = await fs.readFile(path.join(f.root, 'identity/store.json'));
 await assert.rejects(f.runtime.issueHostSession({description: 'frozen mutation'}), /capture|Sign-in/);
 await assert.rejects(f.runtime.applyRestoreHold('must refuse'), /capture/);
 assert.deepEqual(await fs.readFile(path.join(f.root, 'identity/store.json')), before);
 f.pending.release(); await f.service.waitForCurrentRun(); await f.copied();
 assert.equal(f.counts().packages, 1); assert.match(f.service.peek().error!, /packaging boundary only/);
 assert.equal(f.entries.indexOf('ordinary.txt') < f.entries.indexOf('identity/store.json'), true);
});

test('final Identity timeout releases service ownership but bounds unfinished actual copy and cleanup', async t => {
 const f = await compose(t, 'frozen', 100);
 await bounded(f.service.waitForCurrentRun()); assert.equal(f.service.peek().state, 'failed');
 assert.match(f.service.peek().error!, /Identity capture deadline or authority ended/);
 assert.deepEqual(f.counts(), {packages: 0, cleanups: 0, leases: 0});
 assert.equal((await f.service.start()).accepted, false);
 f.pending.release(); await f.copied(); await new Promise(resolve => setTimeout(resolve, 5));
 assert.equal(f.counts().cleanups, 1);
 const beginCapture = f.runtime.beginBackupCapture.bind(f.runtime);
 t.mock.method(f.runtime, 'beginBackupCapture', (root: string) => beginCapture(root, 1000));
 assert.equal((await f.service.start()).accepted, true); await f.service.waitForCurrentRun();
 assert.equal(f.counts().packages, 1, 'a fresh capture can run only after late work settles');
 assert.match(f.service.peek().error!, /packaging boundary only/);
});

for (const event of ['Stop', 'endHostAdmin', 'close'] as const) test(`task cancellation during ordinary flush: ${event} keeps the original lease until settlement`, async t => {
 const f = await compose(t, 'flush');
 if (event === 'Stop') f.operations.close();
 else if (event === 'close') await f.runtime.close({timeoutMs: 100});
 else f.runtime.endHostAdmin();
 assert.equal(f.counts().leases, 1); assert.equal(f.entries.length, 0);
 f.pending.release(); await bounded(f.service.waitForCurrentRun());
 assert.equal(f.service.peek().state, 'failed'); assert.deepEqual(f.counts(), {packages: 0, cleanups: 0, leases: 0});
});

for (const mode of ['omit', 'repeat'] as const) test(`an enabled capture adapter cannot ${mode} the Identity phase and package`, async t => {
 const f = await compose(t, 'bulk', 1000, false, mode); f.pending.release();
 await f.service.waitForCurrentRun(); await f.copied();
 assert.equal(f.service.peek().state, 'failed'); assert.equal(f.counts().packages, 0);
 assert.match(f.service.peek().error!, /Identity capture phase/); assert.equal(f.counts().cleanups, 1);
});

test('durable Identity mismatch introduced during bulk is refused by final validation', async t => {
 const f = await compose(t, 'bulk'); const value = f.runtime.snapshot()!; value.revision++;
 await durableIdentityIO.write(path.join(f.root, 'identity'), JSON.stringify(value));
 f.pending.release(); await f.service.waitForCurrentRun(); await f.copied();
 assert.equal(f.service.peek().state, 'failed'); assert.equal(f.counts().packages, 0); assert.equal(f.counts().cleanups, 1);
});

test('final fence validation timeout settles even when source read and stage cleanup finish late', async t => {
 const f = await compose(t, 'bulk', 100);
 const readPending = barrier(), cleanupPending = barrier(), cleanupEntered = barrier();
 const originalRead = fs.readFile, originalRemove = fs.rm;
 let held = false;
 t.mock.method(fs, 'readFile', async (...args: unknown[]) => {
  if (!held && String(args[0]) === path.join(f.root, 'identity/store.json')) {held = true; await readPending.promise;}
  return Reflect.apply(originalRead, fs, args);
 });
 t.mock.method(fs, 'rm', async (...args: unknown[]) => {
  if (String(args[0]).includes('/zeroos-backup-capture-')) {cleanupEntered.release(); await cleanupPending.promise;}
  return Reflect.apply(originalRemove, fs, args);
 });
 try {
  f.pending.release(); await bounded(cleanupEntered.promise);
  await bounded(f.service.waitForCurrentRun());
  assert.equal(f.service.peek().state, 'failed'); assert.equal(f.counts().packages, 0);
  assert.equal((await f.service.start()).accepted, false, 'pending cleanup still bounds the next capture');
 } finally {readPending.release(); cleanupPending.release(); await f.copied();}
});
