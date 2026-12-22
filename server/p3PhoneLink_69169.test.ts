/** 69169 C1 (box only): Phone access On/Off and a clean phone-link restart as fresh generations.
 *  Fake generations for ordering, plus the REAL ingress with a synthetic child (temp dirs, synthetic PEM). No SDK or network. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createP3PhoneLink, readP3PhoneAccess, writeP3PhoneAccess, P3_PHONE_ACCESS_FILE, type P3PhoneLinkGeneration} from './p3PhoneLink.js';
import {createP3UnixIngress, p3Service} from './p3UnixIngress.js';
import {createP3LinkHealth, P3_LINK_LOG_FILE, p3LinkLogLine} from './p3LinkHealth.js';
import {p3TlsFixture} from './p3Tls.fixture.js';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const tempDir = (t: test.TestContext) => {const d = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-c1-')); fs.chmodSync(d, 0o700); t.after(() => fs.rmSync(d, {recursive: true, force: true})); return d;};

type Fake = P3PhoneLinkGeneration & {id: number; state: string; fail(): void; stopGate?: Promise<void>};
function fakes(events: string[], opts: {stopThrows?: (id: number) => boolean; startThrows?: (id: number) => boolean; stillRunning?: (id: number) => boolean} = {}) {
  let next = 0; const made: Fake[] = [];
  const create = () => {
    const id = ++next; let state = 'idle', failure: (() => void) | undefined;
    const g: Fake = {id, get state() {return state;}, selected: true,
      authority: Object.freeze({service: {serverId: 'srvaaaaaaaaaaaaaaaa', origin: 'https://zeroos.home.arpa'}, authorize: (h: unknown) => h === 'socket-' + id && state === 'ready' ? {gen: id} : null}),
      running: () => state === 'ready' || (state === 'stopped' && !!opts.stillRunning?.(id)), ready: () => state === 'ready',
      readiness: () => state === 'idle' ? 'configured' : state === 'ready' ? 'ready' : state === 'starting' ? 'starting' : 'failed',
      accepting: () => state === 'ready', linkHealth: () => ({gen: id}), recentLog: () => [], note: e => events.push('note:' + e),
      onFailure: f => {failure = f;}, fail: () => {state = 'failed'; failure?.();},
      async start() {events.push('start:' + id); state = 'starting'; await sleep(1); if (opts.startThrows?.(id)) {state = 'failed'; throw Error('start');} state = 'ready';},
      async stop() {events.push('stop:' + id); await g.stopGate; if (opts.stopThrows?.(id)) throw Error('stop'); state = 'stopped';},
    } as Fake;
    events.push('create:' + id); made.push(g); return g;
  };
  return {create, made};
}

test('C1 restart: the old generation is retired and confirmed stopped BEFORE a fresh one is built and started', async t => {
  const dir = tempDir(t), events: string[] = [], f = fakes(events);
  const link = createP3PhoneLink({create: f.create, controlDirectory: dir}); let failures = 0; link.onFailure(() => failures++);
  await link.start(); assert.equal(link.readiness(), 'ready'); assert.deepEqual(link.authority.authorize('socket-1'), {gen: 1});
  assert.equal(await link.control.act('restart'), 'done');
  assert.deepEqual(events, ['create:1', 'start:1', 'note:restart', 'stop:1', 'create:2', 'start:2']);
  assert.equal(link.readiness(), 'ready'); assert.equal(link.authority.authorize('socket-1'), null, 'a handle of the old generation is never valid');
  assert.deepEqual(link.authority.authorize('socket-2'), {gen: 2}); assert.equal(failures, 0, 'a deliberate retirement is not a failure');
  assert.equal(link.control.lastChange()?.action, 'restart'); assert.equal(link.control.lastChange()?.result, 'done');
  assert.equal(fs.existsSync(path.join(dir, P3_PHONE_ACCESS_FILE)), false, 'restart keeps the saved choice untouched');
  f.made[1].fail(); assert.equal(failures, 1, 'a real failure of the current generation is still reported');
  await link.stop(); assert.equal(f.made[1].state, 'stopped'); assert.equal(await link.control.act('restart'), 'unavailable');
});

test('C1 Phone access Off/On: saved at once and used at the next start; restart while off is refused; on builds a fresh generation', async t => {
  const dir = tempDir(t), events: string[] = [], f = fakes(events);
  const link = createP3PhoneLink({create: f.create, controlDirectory: dir}); await link.start();
  assert.equal(await link.control.act('phone-access-off'), 'done'); assert.equal(link.control.access(), 'off');
  assert.equal(link.readiness(), 'configured'); assert.equal(link.running(), false); assert.equal(link.ready(), false);
  assert.equal(readP3PhoneAccess(dir), 'off'); assert.equal(fs.statSync(path.join(dir, P3_PHONE_ACCESS_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), [P3_PHONE_ACCESS_FILE], 'no temp file left');
  assert.equal(await link.control.act('restart'), 'off');
  assert.equal(await link.control.act('phone-access-on'), 'done'); assert.equal(link.readiness(), 'ready'); assert.equal(readP3PhoneAccess(dir), 'on');
  assert.equal(await link.control.act('phone-access-on'), 'done', 'on while running is a no-op'); assert.equal(f.made.length, 2);
  await link.control.act('phone-access-off'); await link.stop();
  // next process start with the saved "off": nothing is launched
  const e2: string[] = [], f2 = fakes(e2), next = createP3PhoneLink({create: f2.create, controlDirectory: dir});
  await next.start(); assert.deepEqual(e2, ['create:1']); assert.equal(next.readiness(), 'configured'); assert.equal(next.control.available(), true);
  assert.equal(await next.control.act('phone-access-on'), 'done'); assert.deepEqual(e2, ['create:1', 'note:access-on', 'create:2', 'start:2'], 'the never-started generation holds nothing and is not stopped'); await next.stop();
});

test('C1 saved choice: missing, malformed, linked or shared files read as "on" (the existing auto-start policy)', t => {
  const dir = tempDir(t), file = path.join(dir, P3_PHONE_ACCESS_FILE);
  assert.equal(readP3PhoneAccess(dir), 'on'); assert.equal(readP3PhoneAccess('/nonexistent-p3-dir'), 'on');
  fs.writeFileSync(file, 'off', {mode: 0o600}); assert.equal(readP3PhoneAccess(dir), 'on');
  writeP3PhoneAccess(dir, 'off'); assert.equal(readP3PhoneAccess(dir), 'off');
  fs.chmodSync(file, 0o644); assert.equal(readP3PhoneAccess(dir), 'on', 'group/other bits refused'); fs.chmodSync(file, 0o600);
  fs.chmodSync(dir, 0o755); assert.equal(readP3PhoneAccess(dir), 'on'); assert.throws(() => writeP3PhoneAccess(dir, 'off')); fs.chmodSync(dir, 0o700);
  const elsewhere = path.join(dir, 'elsewhere'); fs.renameSync(file, elsewhere); fs.symlinkSync(elsewhere, file); assert.equal(readP3PhoneAccess(dir), 'on', 'symlink refused');
});

test('C1 one action at a time; retirement that cannot be confirmed starts nothing new and stays not working', async t => {
  const dir = tempDir(t), events: string[] = [];
  let release!: () => void; const gate = new Promise<void>(r => {release = r;});
  const f = fakes(events, {stopThrows: id => id === 2});
  const link = createP3PhoneLink({create: f.create, controlDirectory: dir}); await link.start();
  f.made[0].stopGate = gate;
  const first = link.control.act('restart'); assert.equal(link.control.change(), 'restarting'); assert.equal(link.readiness(), 'starting'); assert.equal(link.running(), true);
  assert.equal(await link.control.act('phone-access-off'), 'busy'); assert.equal(await link.control.act('restart'), 'busy');
  release(); assert.equal(await first, 'done'); assert.equal(link.control.change(), 'idle');
  assert.equal(await link.control.act('restart'), 'unavailable', 'generation 2 could not be retired');
  assert.equal(f.made.length, 2, 'nothing new was launched'); assert.equal(link.readiness(), 'failed'); assert.equal(link.running(), true, 'conservative: not proven stopped');
  assert.equal(link.control.available(), false); assert.equal(await link.control.act('phone-access-on'), 'unavailable');
  const g3 = fakes([], {stillRunning: () => true}), stuck = createP3PhoneLink({create: g3.create, controlDirectory: tempDir(t)}); await stuck.start();
  assert.equal(await stuck.control.act('restart'), 'unavailable', 'a child still running after stop is never replaced'); assert.equal(g3.made.length, 1);
});

test('C1 a fresh generation that fails to start is "not working" and can be tried again; terminal stop waits for the action', async t => {
  const dir = tempDir(t), events: string[] = [], f = fakes(events, {startThrows: id => id === 2});
  const link = createP3PhoneLink({create: f.create, controlDirectory: dir}); await link.start();
  assert.equal(await link.control.act('restart'), 'not-working'); assert.equal(link.readiness(), 'failed'); assert.equal(link.control.lastChange()?.result, 'not-working');
  assert.equal(await link.control.act('restart'), 'done'); assert.equal(link.readiness(), 'ready');
  let release!: () => void; f.made[2].stopGate = new Promise<void>(r => {release = r;});
  const acting = link.control.act('phone-access-off'), stopping = link.stop(); let stopped = false; void stopping.then(() => {stopped = true;});
  await sleep(5); assert.equal(stopped, false); release(); await acting; await stopping; assert.equal(stopped, true);
  assert.equal(await link.control.act('phone-access-on'), 'unavailable', 'after the terminal stop nothing restarts');
  const early = createP3PhoneLink({create: fakes([]).create, controlDirectory: dir}); assert.equal(await early.control.act('restart'), 'unavailable', 'never before the first start');
});

/** The REAL ingress, two and three generations, with a synthetic child that answers BOOT/READY each time. */
test('C1 real ingress: restart respawns the child, redoes startupIdentity, leaves no orphan socket or reservation, logs one line', async t => {
  const fx = await p3TlsFixture(t), control = path.join(fx.dir, 'c'), bin = path.join(fx.dir, 'b'), pidFile = path.join(fx.dir, 'child.pid');
  await fsp.mkdir(control, {mode: 0o700}); await fsp.mkdir(bin, {mode: 0o700});
  const child = `#!${process.execPath}\nconst fs=require('node:fs');const sock=process.argv[process.argv.length-1];fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));fs.writeSync(4,'ZP3BOOT1\\n');const iv=setInterval(()=>{if(fs.existsSync(sock)){clearInterval(iv);setTimeout(()=>fs.writeSync(4,'ZP3READY1\\n'),50);}},20);setInterval(()=>{},1000);process.on('SIGTERM',()=>process.exit(0));\n`;
  const helper = `#!${process.execPath}\nconst fs=require('node:fs');process.stdout.write(JSON.stringify({uid:process.getuid(),pid:Number(fs.readFileSync(${JSON.stringify(pidFile)},'utf8')),pidversion:1})+'\\n');\n`;
  const pin = async (name: string, script: string) => {const file = path.join(bin, name); await fsp.writeFile(file, script, {mode: 0o700}); return {path: file, sha256: createHash('sha256').update(script).digest('hex')};};
  const helperPin = await pin('helper', helper), childPin = await pin('child', child), linkHealth = createP3LinkHealth();
  const created: ReturnType<typeof createP3UnixIngress>[] = [];
  const link = createP3PhoneLink({controlDirectory: control, create: () => {const g = createP3UnixIngress({service: p3Service({serverId: 'srvabcdefghijklmnop', origin: 'https://zeroos.home.arpa'}), controlDirectory: control,
    helper: helperPin, child: {executable: childPin, args: []}, linkHealth,
    tls: {certificate: fx.certificate, privateKey: fx.privateKey, valid: () => true, onInvalidated: () => () => {}}, personalHandler: (_q, s) => {s.destroy();}}); created.push(g); return g;}});
  t.after(async () => {await link.stop().catch(() => {});});
  t.mock.method(console, 'log', () => {});
  const waitReady = async () => {for (let i = 0; i < 150 && link.readiness() !== 'ready'; i++) await sleep(20); assert.equal(link.readiness(), 'ready');};
  const sockets = () => fs.readdirSync(control).filter(n => n.endsWith('.sock')).sort();
  await link.start(); await waitReady();
  const pid1 = Number(fs.readFileSync(pidFile, 'utf8')), sock1 = sockets(); assert.equal(sock1.length, 1);
  assert.equal(await link.control.act('restart'), 'done'); await waitReady();
  const pid2 = Number(fs.readFileSync(pidFile, 'utf8')), sock2 = sockets();
  assert.notEqual(pid2, pid1, 'a new child'); assert.throws(() => process.kill(pid1, 0), 'the old child is gone');
  assert.equal(sock2.length, 1); assert.notDeepEqual(sock2, sock1, 'the old socket was removed, a new one listens');
  assert.equal(created.length, 2); assert.equal(created[0].running(), false); assert.equal(created[0].readiness(), 'failed', 'the retired generation is never reused');
  assert.equal(linkHealth.view().joined >= 0 && linkHealth.view().readyAt !== null, true, 'health record carries across generations');
  assert.equal(await link.control.act('phone-access-off'), 'done');
  assert.deepEqual(sockets(), [], 'off leaves no socket'); assert.equal(fs.existsSync(path.join(control, 'p3-owner.json')), false, 'nor a reservation');
  assert.throws(() => process.kill(pid2, 0)); assert.equal(link.readiness(), 'configured');
  assert.equal(await link.control.act('phone-access-on'), 'done'); await waitReady(); assert.equal(sockets().length, 1);
  await link.stop(); assert.deepEqual(sockets(), []); assert.equal(fs.existsSync(path.join(control, 'p3-owner.json')), false);
  const log = fs.readFileSync(path.join(control, P3_LINK_LOG_FILE), 'utf8').split('\n').filter(Boolean).map(l => l.slice(25));
  for (const line of ['[private] phone link restart by=admin', '[private] phone link access-off by=admin', '[private] phone link access-on by=admin']) {
    assert(log.includes(line), line); assert(p3LinkLogLine(line));
  }
  assert.equal(log.filter(l => l === '[private] phone link ready').length, 3, 'READY again from each fresh startupIdentity');
  assert.deepEqual(fs.readdirSync(control).sort(), [P3_LINK_LOG_FILE, P3_PHONE_ACCESS_FILE].sort());
});
