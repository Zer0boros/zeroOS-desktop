/** 69169 B1 (box only): sidecar drop reasons over fd 4 -> rate-bounded line -> rotating file in the p3 control directory.
 *  Synthetic child/helper scripts, synthetic PEM, temp directories. No SDK, tailnet or network. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Duplex} from 'node:stream';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {P3_DROP_REASONS, P3_DROP_FRAME_PREFIX, P3_DROP_LINE_PATTERN, P3_DROP_BUDGET, P3_DROP_LOG_FILE, P3_DROP_LOG_LIMITS, createP3DropFrameParser,
  createP3DropLog, createP3RotatingLog, p3DropLine, p3DropSuppressedLine, isP3DropReason} from './p3DropLog.js';
import {p3StartupChannel, P3_READY_FRAME, createP3UnixIngress, p3Service} from './p3UnixIngress.js';
import {p3TlsFixture} from './p3Tls.fixture.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const frame = (r: string) => Buffer.from(P3_DROP_FRAME_PREFIX + r + '\n');
/** Peer-shaped data that must never reach a frame, a line or the file. */
const SECRETS = ['100.64.0.7', '100.64.0.7:41000', 'fd7a:115c:a1e0::7', 'nodekey:' + 'a'.repeat(64), 'nSyntheticStable', 'phone.example.invalid',
  'owner@example.invalid', 'tag:zeroos-phone-srvabcdefghijklmnop', 'tskey-auth-synthetic', 'PEER-MISSING', 'peer missing', 'peer-missing ', 'toString', '__proto__', ''];

test('B1 reason list is closed and identical to the Go sidecar list (native/p3-sidecar/drop.go)', () => {
  const go = fs.readFileSync(path.join(here, '../native/p3-sidecar/drop.go'), 'utf8');
  const consts = Object.fromEntries([...go.matchAll(/^\s*(Reason\w+)\s+Reason = "([a-z-]+)"/gm)].map(m => [m[1], m[2]]));
  const list = /var Reasons = \[\]Reason\{([^}]*)\}/.exec(go)![1].split(',').map(s => s.trim()).filter(Boolean).map(n => consts[n]);
  assert.deepEqual([...P3_DROP_REASONS], list);
  assert(Object.isFrozen(P3_DROP_REASONS) && P3_DROP_REASONS.length === 15);
  for (const r of P3_DROP_REASONS) assert.match(p3DropLine(r)!, P3_DROP_LINE_PATTERN);
  for (const s of [...SECRETS, null, undefined, 42, {}, ['timeout']]) {assert.equal(isP3DropReason(s), false, String(s)); assert.equal(p3DropLine(s), null);}
});

test('B1 frame parser: exact frames only, split or joined; anything else fails and stays failed', () => {
  const p = createP3DropFrameParser();
  assert.deepEqual(p.push(Buffer.concat([frame('peer-missing'), frame('not-authorized')])), {state: 'open', reasons: ['peer-missing', 'not-authorized'], health: []});
  for (const part of ['ZP3D', 'ROP1 ti', 'meout', '\n']) assert.equal(p.push(Buffer.from(part)).state, 'open');
  for (const bad of [...SECRETS.filter(s => s !== '').map(s => P3_DROP_FRAME_PREFIX + s + '\n'), 'ZP3DROP2 timeout\n', 'zp3drop1 timeout\n',
    'ZP3READY1\n', 'X', P3_DROP_FRAME_PREFIX + 'a'.repeat(25) + '\n', P3_DROP_FRAME_PREFIX + '\n']) {
    const q = createP3DropFrameParser();
    assert.deepEqual(q.push(Buffer.from(bad)), {state: 'failed', reasons: [], health: []}, JSON.stringify(bad));
    assert.equal(q.push(frame('timeout')).state, 'failed', 'terminal');
  }
});

function fakeChild() {
  let configSent = false, readies = 0, losses = 0; const dropped: string[] = [];
  const channel = new Duplex({read() {}, write(_c, _e, cb) {cb();}});
  const booted = p3StartupChannel(channel, {abort: new AbortController().signal, configSent: () => configSent, booted() {},
    ready() {readies++;}, lost() {losses++;}, dropped(r) {dropped.push(r);}});
  booted.catch(() => {});
  return {booted, send: (b: Buffer | string) => channel.push(Buffer.from(b)), config() {configSent = true;}, counts: () => ({readies, losses, dropped: [...dropped]})};
}
const tick = () => new Promise(r => setTimeout(r, 20));
test('B1 fd-4 channel: drop frames after READY reach the hook; before READY, or malformed, they are loss', async () => {
  const c = fakeChild(); c.send('ZP3BOOT1\n'); await c.booted; c.config();
  c.send(Buffer.concat([P3_READY_FRAME, frame('peer-missing')])); await tick();
  c.send(frame('not-authorized')); c.send('ZP3DROP1 time'); await tick(); c.send('out\n'); await tick();
  assert.deepEqual(c.counts(), {readies: 1, losses: 0, dropped: ['peer-missing', 'not-authorized', 'timeout']});
  const early = fakeChild(); early.send('ZP3BOOT1\n'); await early.booted; early.config(); early.send(frame('timeout')); await tick();
  assert.deepEqual(early.counts(), {readies: 0, losses: 1, dropped: []}, 'a drop frame before READY is loss');
  for (const bad of ['ZP3DROP1 100.64.0.7\n', 'ZP3DROP1 nodekey:' + 'a'.repeat(64) + '\n', 'ZP3READY1\n', 'garbage']) {
    const x = fakeChild(); x.send('ZP3BOOT1\n'); await x.booted; x.config(); x.send(P3_READY_FRAME); await tick(); x.send(bad); await tick();
    assert.deepEqual(x.counts(), {readies: 1, losses: 1, dropped: []}, bad);
  }
  const joined = fakeChild(); joined.send('ZP3BOOT1\n'); await joined.booted; joined.config();
  joined.send(Buffer.concat([P3_READY_FRAME, Buffer.from('ZP3DROP1 100.64.0.7\n')])); await tick();
  assert.deepEqual(joined.counts(), {readies: 0, losses: 1, dropped: []}, 'a chunk is validated whole before any hook');
});

test('B1 rate cap: 20 lines per 60 s window, then one suppressed summary; never peer data', t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1_000_000});
  const lines: string[] = [], log = createP3DropLog({sink: l => lines.push(l)});
  for (let i = 0; i < 25; i++) log.dropped('peer-missing');
  for (let i = 0; i < 5; i++) log.dropped('not-authorized');
  for (const s of SECRETS) assert.equal(log.dropped(s), false);
  assert.equal(lines.length, P3_DROP_BUDGET.lines);
  t.mock.timers.tick(P3_DROP_BUDGET.windowMs - 1); assert.equal(lines.length, 20);
  t.mock.timers.tick(1);
  assert.equal(lines.at(-1), '[private] p3-dropped suppressed=10 window=60s not-authorized=5 peer-missing=5');
  for (let i = 0; i < 10_000; i++) log.dropped('timeout');
  t.mock.timers.tick(P3_DROP_BUDGET.windowMs);
  assert.equal(lines.length, 21 + 20 + 1); assert.equal(lines.at(-1), '[private] p3-dropped suppressed=9980 window=60s timeout=9980');
  assert(lines.every(l => P3_DROP_LINE_PATTERN.test(l)));
  assert.match(p3DropSuppressedLine({timeout: -1, lease: 1.5, dial: NaN} as never, 60000), P3_DROP_LINE_PATTERN);
  assert.throws(() => createP3DropLog({sink: () => {}, lines: 21})); assert.throws(() => createP3DropLog({sink: () => {}, windowMs: 10}));
  assert.doesNotThrow(() => createP3DropLog({sink: () => {throw Error('sink down');}}).dropped('dial'));
});

async function tempDir(t: test.TestContext) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'p3-drops-')); await fsp.chmod(dir, 0o700);
  t.after(() => fsp.rm(dir, {recursive: true, force: true})); return dir;
}
test('B1 rotating file: size cap, 3 generations, 0600, append-only, allowlisted lines only', async t => {
  const dir = await tempDir(t);
  assert.equal(P3_DROP_LOG_FILE, 'p3-drops.log'); assert.deepEqual({...P3_DROP_LOG_LIMITS}, {maxBytes: 65536, generations: 3});
  const log = createP3RotatingLog({directory: dir, maxBytes: 256, now: () => new Date('2026-11-12T13:13:00.000Z')});
  for (const s of SECRETS) {assert.equal(log.write(s), false); assert.equal(log.write(`[private] p3-dropped stage=sidecar reason=${s}`), s === 'peer-missing' ? true : false);}
  assert.equal(log.write('[private] p3-dropped stage=sidecar reason=timeout\n[private] forged'), false);
  for (let i = 0; i < 40; i++) assert.equal(log.write(p3DropLine(P3_DROP_REASONS[i % 15])!), true);
  const names = (await fsp.readdir(dir)).sort();
  assert.deepEqual(names, ['p3-drops.log', 'p3-drops.log.1', 'p3-drops.log.2', 'p3-drops.log.3'], 'rotated, capped at 3 generations');
  let total = '';
  for (const name of names) {
    const file = path.join(dir, name), s = await fsp.lstat(file), text = await fsp.readFile(file, 'utf8');
    assert.equal(s.mode & 0o777, 0o600); assert(s.size <= 256, name); total += text;
    for (const line of text.split('\n').filter(Boolean)) assert.match(line, /^2026-11-12T13:13:00\.000Z \[private\] p3-dropped stage=sidecar reason=[a-z-]+$/);
  }
  for (const s of SECRETS.filter(x => x.length > 3 && x !== 'peer-missing' && x !== 'peer-missing ')) assert(!total.includes(s), s);
  const last = (await fsp.readFile(path.join(dir, 'p3-drops.log'), 'utf8')).trim().split('\n').at(-1);
  assert.equal(last, `2026-11-12T13:13:00.000Z ${p3DropLine(P3_DROP_REASONS[39 % 15])}`, 'newest line in the current file');
  assert.throws(() => createP3RotatingLog({directory: 'relative'})); assert.throws(() => createP3RotatingLog({directory: dir, name: '../x'}));
  assert.throws(() => createP3RotatingLog({directory: dir, generations: 0}));
});
test('B1 rotating file never follows a symlink or writes a linked file', async t => {
  const dir = await tempDir(t), outside = path.join(dir, 'outside.txt'); await fsp.writeFile(outside, 'untouched', {mode: 0o600});
  await fsp.symlink(outside, path.join(dir, 'p3-drops.log'));
  const log = createP3RotatingLog({directory: dir});
  assert.equal(log.write(p3DropLine('timeout')!), false); assert.equal(await fsp.readFile(outside, 'utf8'), 'untouched');
  const dir2 = await tempDir(t); await fsp.writeFile(path.join(dir2, 'p3-drops.log'), '', {mode: 0o600}); await fsp.link(path.join(dir2, 'p3-drops.log'), path.join(dir2, 'other'));
  assert.equal(createP3RotatingLog({directory: dir2}).write(p3DropLine('timeout')!), false);
  assert.equal(await fsp.readFile(path.join(dir2, 'other'), 'utf8'), '');
});

test('Security L4: a planted FIFO never blocks; group/other bits on the file or the directory refuse the write', {timeout: 5000}, async t => {
  const dir = await tempDir(t), fifo = path.join(dir, 'p3-drops.log');
  const {execFileSync} = await import('node:child_process'); execFileSync('mkfifo', ['-m', '600', fifo]);
  const begin = Date.now(); assert.equal(createP3RotatingLog({directory: dir}).write(p3DropLine('timeout')!), false); assert(Date.now() - begin < 1000, 'FIFO open blocked');
  const dir2 = await tempDir(t), file2 = path.join(dir2, 'p3-drops.log'); await fsp.writeFile(file2, '', {mode: 0o600}); await fsp.chmod(file2, 0o640);
  assert.equal(createP3RotatingLog({directory: dir2}).write(p3DropLine('timeout')!), false); assert.equal(await fsp.readFile(file2, 'utf8'), '');
  await fsp.chmod(file2, 0o600); assert.equal(createP3RotatingLog({directory: dir2}).write(p3DropLine('timeout')!), true);
  const dir3 = await tempDir(t); await fsp.chmod(dir3, 0o750);
  assert.equal(createP3RotatingLog({directory: dir3}).write(p3DropLine('timeout')!), false); assert.deepEqual(await fsp.readdir(dir3), [], 'nothing created in a shared directory');
  await fsp.chmod(dir3, 0o700); assert.equal(createP3RotatingLog({directory: dir3}).write(p3DropLine('timeout')!), true);
});

/** The REAL ingress with a synthetic child that writes READY and then drop frames on fd 4. */
async function ingressWithChild(t: test.TestContext, after: string[]) {
  const fx = await p3TlsFixture(t), control = path.join(fx.dir, 'c'), bin = path.join(fx.dir, 'b'), pidFile = path.join(fx.dir, 'child.pid');
  await fsp.mkdir(control, {mode: 0o700}); await fsp.mkdir(bin, {mode: 0o700});
  const child = `#!${process.execPath}\nconst fs=require('node:fs');const sock=process.argv[process.argv.length-1];fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));fs.writeSync(4,'ZP3BOOT1\\n');const iv=setInterval(()=>{if(fs.existsSync(sock)){clearInterval(iv);setTimeout(()=>{fs.writeSync(4,'ZP3READY1\\n');setTimeout(()=>{for(const f of ${JSON.stringify(after)})fs.writeSync(4,f);},150);},100);}},20);setInterval(()=>{},1000);process.on('SIGTERM',()=>process.exit(0));\n`;
  const helper = `#!${process.execPath}\nconst fs=require('node:fs');process.stdout.write(JSON.stringify({uid:process.getuid(),pid:Number(fs.readFileSync(${JSON.stringify(pidFile)},'utf8')),pidversion:1})+'\\n');\n`;
  const pin = async (name: string, script: string) => {const file = path.join(bin, name); await fsp.writeFile(file, script, {mode: 0o700}); return {path: file, sha256: createHash('sha256').update(script).digest('hex')};};
  const ingress = createP3UnixIngress({service: p3Service({serverId: 'srvabcdefghijklmnop', origin: 'https://zeroos.home.arpa'}), controlDirectory: control,
    helper: await pin('helper', helper), child: {executable: await pin('child', child), args: []},
    tls: {certificate: fx.certificate, privateKey: fx.privateKey, valid: () => true, onInvalidated: () => () => {}}, personalHandler: (_q, s) => {s.destroy();}});
  t.after(async () => {await ingress.stop().catch(() => {});});
  const lines: string[] = []; t.mock.method(console, 'log', (...a: unknown[]) => {lines.push(a.map(String).join(' '));});
  await ingress.start();
  for (let i = 0; i < 100 && ingress.readiness() !== 'ready'; i++) await sleep(30);
  assert.equal(ingress.readiness(), 'ready');
  return {ingress, control, lines};
}
test('B1 real ingress: child drop frames land in <control>/p3-drops.log and the link stays ready', async t => {
  const {ingress, control, lines} = await ingressWithChild(t, ['ZP3DROP1 peer-missing\n', 'ZP3DROP1 not-authorized\nZP3DROP1 time', 'out\n']);
  const file = path.join(control, P3_DROP_LOG_FILE);
  for (let i = 0; i < 100 && !(fs.existsSync(file) && fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length >= 3); i++) await sleep(20);
  const text = fs.readFileSync(file, 'utf8');
  assert.deepEqual(text.trim().split('\n').map(l => l.replace(/^\S+ /, '')),
    ['[private] p3-dropped stage=sidecar reason=peer-missing', '[private] p3-dropped stage=sidecar reason=not-authorized', '[private] p3-dropped stage=sidecar reason=timeout']);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(ingress.readiness(), 'ready', 'drop frames are observation only');
  assert.equal(lines.filter(l => l.includes('p3-dropped')).length, 3);
  await ingress.stop();
});
test('B1 real ingress: a frame carrying peer data fails the link and is never written', async t => {
  const {ingress, control} = await ingressWithChild(t, ['ZP3DROP1 100.64.0.7\n']);
  for (let i = 0; i < 100 && ingress.readiness() !== 'failed'; i++) await sleep(20);
  assert.equal(ingress.readiness(), 'failed');
  assert.equal(fs.existsSync(path.join(control, P3_DROP_LOG_FILE)), false);
});
