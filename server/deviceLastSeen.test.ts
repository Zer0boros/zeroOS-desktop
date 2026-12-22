import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DeviceRegistry, devicesView, LastSeenUnreadable} from './deviceDetails.js';
import type {IdentityStore} from './identity.js';

const T = 1_800_000_000_000;
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit Version/18.0 Safari/605.1';
async function tmpFile() { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'h2-rb3-lastseen-')); return {d, f: path.join(d, 'devices', 'last-seen.json')}; }
const store = {accounts: [{id: 'studio', template: 'Mac admin'}, {id: 'owner-personal', template: 'Mac admin'},
  {id: 'user-a', template: 'User', remote: {credentials: [{id: 'c1', state: 'active'}], invitations: []}}], remote: {credentials: [], invitations: []}} as unknown as IdentityStore;

test('A decision 3 (20:55): last-seen survives a restart; the session (online) does not', async () => {
  const {d, f} = await tmpFile();
  try {
    const r1 = new DeviceRegistry(4096, {file: async () => f, store: () => store});
    await r1.ready();
    r1.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T - 5000, signedIn: true});
    await r1.flush();
    assert.equal(((await fs.stat(f)).mode & 0o777), 0o600);
    const r2 = new DeviceRegistry(4096, {file: async () => f, store: () => store}); // a fresh process
    await r2.ready();
    const o = r2.get('user-a', 'c1')!;
    assert.equal(o.lastSeenAt, T - 5000); assert.equal(o.name, 'iPhone'); assert.equal(o.client, 'Safari'); assert.equal('tailnetAddress' in o, false, 'A decision 3: addresses are not kept across a restart');
    assert.equal(o.signedInAt, null, 'sessions do not survive a restart');
    const v = devicesView(store, r2, T);
    assert.equal(v.people[0].lastSeenAt, T - 5000); assert.equal(v.people[0].devices[0].online, false);
  } finally { await fs.rm(d, {recursive: true, force: true}); }
});

test('last-seen file: observations are written without an explicit flush, and load keeps the newer time', async () => {
  const {d, f} = await tmpFile();
  try {
    const r1 = new DeviceRegistry(4096, {file: async () => f, delayMs: 5, store: () => store});
    await r1.ready();
    r1.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T - 9000});
    await new Promise(r => setTimeout(r, 200)); await r1.flush();
    const saved = JSON.parse(await fs.readFile(f, 'utf8'));
    assert.equal(saved.devices[0].lastSeenAt, T - 9000);
    const r2 = new DeviceRegistry(4096, {file: async () => f, store: () => store});
    r2.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T - 1000}); // seen before the file finished loading
    await r2.ready();
    assert.equal(r2.get('user-a', 'c1')!.lastSeenAt, T - 1000);
  } finally { await fs.rm(d, {recursive: true, force: true}); }
});

test('last-seen file: hostile or damaged entries are dropped, never trusted', async () => {
  const {d, f} = await tmpFile();
  try {
    await fs.mkdir(path.dirname(f), {recursive: true});
    await fs.writeFile(f, JSON.stringify({version: 1, devices: [
      {account: 'user-a', credentialId: 'c1', name: 'iPhone', kind: 'phone', client: 'Safari', tailnetAddress: '8.8.8.8', lastSeenAt: T},
      {account: 'owner-personal', credentialId: 'own1', name: 'iPhone', kind: 'phone', client: 'Safari', tailnetAddress: null, lastSeenAt: T},
      {account: 'user-a', credentialId: 'c2', name: '<script>', kind: 'phone', client: 'Safari', tailnetAddress: null, lastSeenAt: T},
      {account: 'user-a', credentialId: 'c3', name: 'iPhone', kind: 'robot', client: 'Safari', tailnetAddress: null, lastSeenAt: T},
      {account: 'user-a', credentialId: 'c4', name: 'iPhone', kind: 'phone', client: 'Safari', tailnetAddress: null, lastSeenAt: 'yesterday'}]}));
    const r = new DeviceRegistry(4096, {file: async () => f, store: () => store}); await r.ready();
    assert.equal('tailnetAddress' in r.get('user-a', 'c1')!, false, 'an address in the file is not kept');
    for (const c of ['c2', 'c3', 'c4']) assert.equal(r.get('user-a', c), undefined, c);
    await r.flush(); assert.deepEqual(await saved(f), ['user-a/c1'], 'a file entry for the retired id (a Mac admin row in store, no remote envelope) is pruned on write'); assert.equal(r.get('owner-personal', 'own1'), undefined);
    await fs.writeFile(f, '{not json');
    const r3 = new DeviceRegistry(4096, {file: async () => f, store: () => store}); await r3.ready(); assert.equal(r3.size(), 0);
  } finally { await fs.rm(d, {recursive: true, force: true}); }
});

// ---- Review N-3 (X, delta 1) and A decision 3 (22:06) ----
const cred = (id: string, state: string) => ({id, state});
const store3 = {accounts: [{id: 'studio', template: 'Mac admin'}, {id: 'owner-personal', template: 'Mac admin'},
  {id: 'user-a', template: 'User', remote: {credentials: [cred('c1', 'active'), cred('c2', 'revoked'), cred('cp', 'pending')], invitations: []}}],
  remote: {credentials: [cred('own1', 'active'), cred('own2', 'revoked')], invitations: []}} as unknown as IdentityStore;
const saved = async (f: string) => (JSON.parse(await fs.readFile(f, 'utf8')) as {devices: {account: string; credentialId: string}[]}).devices.map(x => `${x.account}/${x.credentialId}`).sort();
const exists = (p: string) => fs.stat(p).then(() => true, () => false);

test('review N-3a: revoked passkeys and deleted people are pruned when the file is written', async () => {
  const {d, f} = await tmpFile();
  try {
    const r = new DeviceRegistry(4096, {file: async () => f, store: () => store3}); await r.ready();
    for (const [account, credentialId] of [['user-a', 'c1'], ['user-a', 'c2'], ['user-a', 'cp'], ['user-gone', 'g1'], ['owner-personal', 'own1'], ['owner-personal', 'own2'], ['studio', 'c1'], ['studio', 'own1']])
      r.observe({account, credentialId, userAgent: UA, at: T});
    await r.flush();
    assert.deepEqual(await saved(f), ['user-a/c1', 'user-a/cp']); assert.equal(r.get('owner-personal', 'own1'), undefined);
    assert.equal(r.get('user-a', 'c2'), undefined, 'pruned from memory too'); assert.equal(r.get('user-gone', 'g1'), undefined);
  } finally { await fs.rm(d, {recursive: true, force: true}); }
});

test('review N-3a: without a live identity store nothing is written (fail closed)', async () => {
  const {d, f} = await tmpFile();
  try {
    const r = new DeviceRegistry(4096, {file: async () => f}); await r.ready();
    r.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T}); await r.flush();
    assert.equal(await exists(f), false);
    r.attachStore(() => null); await r.flush(); assert.equal(await exists(f), false);
    r.attachStore(() => store3); await r.flush(); assert.deepEqual(await saved(f), ['user-a/c1']);
  } finally { await fs.rm(d, {recursive: true, force: true}); }
});

test('review N-3b: cancelPending drops a scheduled write and one already queued; forget also clears memory for a moved data root', async () => {
  const {d, f} = await tmpFile();
  try {
    const r = new DeviceRegistry(4096, {file: async () => f, delayMs: 20, store: () => store3}); await r.ready();
    r.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T});
    r.cancelPending(); await new Promise(x => setTimeout(x, 80)); await r.flush().catch(() => undefined);
    // the explicit flush after cancel is a new write and may run; what must not happen is the scheduled one landing later.
    await fs.rm(path.dirname(f), {recursive: true, force: true});
    // a write queued behind a slow one is dropped by cancelPending
    let release!: () => void; const gate = new Promise<void>(x => { release = x; });
    let slow = true;
    const r2 = new DeviceRegistry(4096, {file: async () => { if (slow) await gate; return f; }, store: () => store3});
    slow = false; await r2.ready(); slow = true;
    r2.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T});
    const pending = r2.flush(); r2.cancelPending(); release(); await pending;
    assert.equal(await exists(f), false, 'a cancelled write does not land');
    assert.equal(await exists(path.dirname(f)), false, 'not even the folder is recreated in the old root');
    // cancelled while the write is already running (blocked resolving the file path, i.e. the data root)
    let entered!: () => void; const inFlight = new Promise<void>(x => { entered = x; });
    let release2!: () => void; const gate2 = new Promise<void>(x => { release2 = x; }); let block = false;
    const r4 = new DeviceRegistry(4096, {file: async () => { if (block) { entered(); await gate2; } return f; }, store: () => store3}); await r4.ready(); block = true;
    r4.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T});
    const running = r4.flush(); await inFlight; r4.cancelPending(); release2(); await running;
    assert.equal(await exists(path.dirname(f)), false, 'a write cancelled mid-flight does not land or recreate the folder');
    // forget: memory is cleared and the next load reads the new root
    const g = path.join(d, 'new-root', 'devices', 'last-seen.json'); let target = f;
    const r3 = new DeviceRegistry(4096, {file: async () => target, store: () => store3}); await r3.ready();
    r3.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T});
    target = g; r3.forget(); assert.equal(r3.size(), 0);
    r3.observe({account: 'user-a', credentialId: 'cp', userAgent: UA, at: T + 1}); await r3.flush();
    assert.deepEqual(await saved(g), ['user-a/cp']); assert.equal(await exists(f), false);
  } finally { await fs.rm(d, {recursive: true, force: true}); }
});

test('review N-3b: a scheduled write that was cancelled never fires', async () => {
  const {d, f} = await tmpFile();
  try {
    const r = new DeviceRegistry(4096, {file: async () => f, delayMs: 20, store: () => store3}); await r.ready();
    r.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T}); r.cancelPending();
    await new Promise(x => setTimeout(x, 100));
    assert.equal(await exists(f), false);
  } finally { await fs.rm(d, {recursive: true, force: true}); }
});

test('review N-3c: a failed write removes its temporary file; leftovers of ours are swept on load, nothing else', async (t) => {
  const {d, f} = await tmpFile();
  try {
    const dir = path.dirname(f); await fs.mkdir(dir, {recursive: true});
    for (const n of ['last-seen.json.0123456789ab.tmp', 'last-seen.json.short.tmp', 'notes.tmp', 'last-seen.json.0123456789ab.tmp.keep']) await fs.writeFile(path.join(dir, n), 'x');
    const r = new DeviceRegistry(4096, {file: async () => f, store: () => store3}); await r.ready();
    assert.deepEqual((await fs.readdir(dir)).sort(), ['last-seen.json.0123456789ab.tmp.keep', 'last-seen.json.short.tmp', 'notes.tmp']);
    const m = t.mock.method(fs, 'rename', async () => { throw Object.assign(new Error('disk full'), {code: 'ENOSPC'}); });
    r.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T});
    await assert.rejects(r.flush(), /disk full/); m.mock.restore();
    assert.deepEqual((await fs.readdir(dir)).sort(), ['last-seen.json.0123456789ab.tmp.keep', 'last-seen.json.short.tmp', 'notes.tmp'], 'no tmp left behind');
  } finally { await fs.rm(d, {recursive: true, force: true}); }
});

test('review N-3d: missing or damaged file starts empty; any other read error keeps the file and stops writing', async (t) => {
  const {d, f} = await tmpFile();
  try {
    const r0 = new DeviceRegistry(4096, {file: async () => f, store: () => store3}); await r0.ready();
    r0.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T}); await r0.flush();
    assert.deepEqual(await saved(f), ['user-a/c1'], 'ENOENT: starts empty and writes');
    await fs.writeFile(f, '{damaged');
    const r1 = new DeviceRegistry(4096, {file: async () => f, store: () => store3}); await r1.ready(); assert.equal(r1.size(), 0);
    r1.observe({account: 'user-a', credentialId: 'cp', userAgent: UA, at: T}); await r1.flush();
    assert.deepEqual(await saved(f), ['user-a/cp'], 'parse error: starts empty and replaces the damaged file');
    // a directory in the way (EISDIR)
    const g = path.join(d, 'other', 'last-seen.json'); await fs.mkdir(g, {recursive: true});
    const r2 = new DeviceRegistry(4096, {file: async () => g, store: () => store3}); await r2.ready();
    r2.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T});
    await assert.rejects(r2.flush(), LastSeenUnreadable); assert.ok((await fs.stat(g)).isDirectory());
    assert.equal(r2.get('user-a', 'c1')!.lastSeenAt, T, 'in-memory views keep working');
    // an I/O or permission error on an existing file: the file is kept byte for byte
    const before = await fs.readFile(f, 'utf8');
    const m = t.mock.method(fs, 'readFile', async () => { throw Object.assign(new Error('io'), {code: 'EIO'}); });
    const r3 = new DeviceRegistry(4096, {file: async () => f, store: () => store3}); await r3.ready(); m.mock.restore();
    r3.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T + 5}); await assert.rejects(r3.flush(), LastSeenUnreadable);
    assert.equal(await fs.readFile(f, 'utf8'), before);
    r3.forget(); await r3.ready(); r3.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T + 6}); await r3.flush();
    assert.deepEqual(await saved(f), ['user-a/c1', 'user-a/cp'], 'forget() re-reads, and writing resumes once the file reads again');
  } finally { await fs.rm(d, {recursive: true, force: true}); }
});

test('A decision 3 (22:06): the file keeps last-seen only; addresses are never written, and older files lose them on load', async () => {
  const {d, f} = await tmpFile();
  try {
    const r = new DeviceRegistry(4096, {file: async () => f, store: () => store3}); await r.ready();
    r.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T});
    await r.flush();
    const text = await fs.readFile(f, 'utf8');
    assert.doesNotMatch(text, /tailnetAddress|100\.100\.7\.8|address/i);
    for (const x of (JSON.parse(text) as {devices: object[]}).devices) assert.deepEqual(Object.keys(x).sort(), ['account', 'client', 'credentialId', 'kind', 'lastSeenAt', 'name']);
    // migration: an older file with addresses
    await fs.writeFile(f, JSON.stringify({version: 1, devices: [{account: 'user-a', credentialId: 'c1', name: 'iPhone', kind: 'phone', client: 'Safari', tailnetAddress: '100.100.1.2', lastSeenAt: T}]}));
    const r2 = new DeviceRegistry(4096, {file: async () => f, store: () => store3}); await r2.ready();
    assert.equal('tailnetAddress' in r2.get('user-a', 'c1')!, false, 'an address in an older file is dropped on load');
    r2.observe({account: 'user-a', credentialId: 'cp', userAgent: UA, at: T}); await r2.flush();
    assert.doesNotMatch(await fs.readFile(f, 'utf8'), /tailnetAddress|100\.100\.1\.2/);
  } finally { await fs.rm(d, {recursive: true, force: true}); }
});

// ---- Review D2-2 and D2-4 (X, delta 2) ----
test('review D2-2: forget() while the temporary file is being written: the write does not land and nothing is left', async () => {
  const {d, f} = await tmpFile(); const dir = path.dirname(f);
  try {
    let calls = 0;
    // X's race: the 2nd file() call is flush's own; forget() runs on the next turn, i.e. while mkdir/writeFile are in flight.
    const r = new DeviceRegistry(4096, {file: async () => { if (++calls === 2) setImmediate(() => { void r.forget(); }); return f; }, delayMs: 10_000, store: () => store3});
    r.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T});
    await r.flush().catch(() => {});
    assert.equal(calls, 2);
    assert.deepEqual(await fs.readdir(dir).catch(() => []), [], 'no last-seen.json and no temporary file');
  } finally { await fs.rm(d, {recursive: true, force: true}); }
});

test('review D2-4: forget() returns a promise that settles only after the write already in flight has settled', async () => {
  const {d, f} = await tmpFile();
  try {
    let release!: () => void; const gate = new Promise<void>(x => { release = x; });
    let entered!: () => void; const inFlight = new Promise<void>(x => { entered = x; }); let block = false;
    const r = new DeviceRegistry(4096, {file: async () => { if (block) { entered(); await gate; } return f; }, store: () => store3});
    await r.ready(); block = true;
    r.observe({account: 'user-a', credentialId: 'c1', userAgent: UA, at: T});
    const writing = r.flush();
    await inFlight;
    const done = r.forget();
    assert.ok(done instanceof Promise, 'forget() returns a promise');
    let released = false;
    setTimeout(() => { released = true; release(); }, 30);
    await done;
    assert.equal(released, true, 'awaiting forget() waited for the in-flight write (it was still blocked until release)');
    await writing;
    assert.equal(await exists(path.dirname(f)), false, 'and that write did not land');
  } finally { await fs.rm(d, {recursive: true, force: true}); }
});
