/** 69169 B4 (box only): sidecar health frames, the persistent p3-link.log and the in-memory link health record.
 *  Synthetic child/helper scripts, synthetic PEM, temp directories. No SDK, tailnet or network. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Duplex} from 'node:stream';
import {P3_HEALTH_FRAME_PREFIX, P3_HEALTH_TOKENS, P3_DROP_REASONS, createP3DropFrameParser, parseP3Health, createP3RotatingLog, p3DropLine} from './p3DropLog.js';
import {P3_LINK_LOG_FILE, P3_LINK_LINE_PATTERN, createP3LinkHealth, p3HealthLine, p3LinkLogLine, p3TurnedAwayClass} from './p3LinkHealth.js';
import {P3_EXIT_STAGES, p3ExitLine, p3StartupChannel, P3_READY_FRAME, createP3UnixIngress, p3Service} from './p3UnixIngress.js';
import {P3_REFUSAL_STAGES, p3RefusalLine, p3SuppressedLine} from './p3RefusalLog.js';
import {p3TlsFixture} from './p3Tls.fixture.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const SECRETS = ['100.64.0.7', 'fd7a:115c:a1e0::7', 'nodekey:' + 'a'.repeat(64), 'phone.example.invalid', 'owner@example.invalid',
  'tag:zeroos-phone-srvabcdefghijklmnop', 'tskey-auth-synthetic', 'tskey-client-synthetic'];

test('B4 health frame grammar matches the Go writer (service/drops.go) and is closed', () => {
  const go = fs.readFileSync(path.join(here, '../native/p3-tsnet-adapter/service/drops.go'), 'utf8');
  assert.match(go, /const HealthFramePrefix = "ZP3HEALTH1 "/);
  assert.match(go, /"control=" \+ h\.Control \+ " derp=" \+ h\.DERP \+ " net=" \+ h\.Net \+ "\\n"/);
  const health = fs.readFileSync(path.join(here, '../native/p3-tsnet-adapter/health.go'), 'utf8');
  for (const [name, value] of [['HealthOK', 'ok'], ['HealthUnreachable', 'unreachable'], ['HealthDegraded', 'degraded'], ['HealthUnknown', 'unknown'], ['HealthUp', 'up'], ['HealthDown', 'down']])
    assert.match(health, new RegExp(`${name}\\s+= "${value}"`));
  assert.deepEqual({...P3_HEALTH_TOKENS}, {control: ['ok', 'unreachable'], derp: ['ok', 'degraded', 'unknown'], net: ['up', 'down']});
  assert.deepEqual(parseP3Health('control=ok derp=unknown net=up'), {control: 'ok', derp: 'unknown', net: 'up'});
  for (const bad of ['control=ok derp=ok', 'control=OK derp=ok net=up', 'control=ok derp=ok net=up ', 'net=up derp=ok control=ok', 'control=ok derp=ok net=100.64.0.7', '', null, 42])
    assert.equal(parseP3Health(bad), null, String(bad));
});

test('B4 frame parser: health frames and drop frames, split or joined; anything else fails', () => {
  const p = createP3DropFrameParser();
  assert.deepEqual(p.push(Buffer.from('ZP3HEALTH1 control=ok derp=unknown net=up\nZP3DROP1 timeout\n')),
    {state: 'open', reasons: ['timeout'], health: [{control: 'ok', derp: 'unknown', net: 'up'}]});
  for (const part of ['ZP3HEA', 'LTH1 control=unre', 'achable derp=degraded net=down']) assert.deepEqual(p.push(Buffer.from(part)), {state: 'open', reasons: [], health: []});
  assert.deepEqual(p.push(Buffer.from('\n')).health, [{control: 'unreachable', derp: 'degraded', net: 'down'}]);
  for (const bad of [...SECRETS.map(s => P3_HEALTH_FRAME_PREFIX + s + '\n'), 'ZP3HEALTH1 control=ok derp=ok net=up extra=1\n', 'ZP3HEALTH2 control=ok derp=ok net=up\n',
    P3_HEALTH_FRAME_PREFIX + 'control=ok derp=ok net=up' + ' '.repeat(40) + '\n', 'ZP3HEALTH1 control=ok\tderp=ok net=up\n', 'ZP3HEALTH1 control=ok derp=ok net=up\r\n']) {
    const q = createP3DropFrameParser();
    assert.deepEqual(q.push(Buffer.from(bad)), {state: 'failed', reasons: [], health: []}, JSON.stringify(bad));
  }
});

test('B4 fd-4 channel: health frames after READY reach the hook; before READY they are loss', async () => {
  const make = () => {
    let configSent = false, readies = 0, losses = 0; const health: unknown[] = [];
    const channel = new Duplex({read() {}, write(_c, _e, cb) {cb();}});
    const booted = p3StartupChannel(channel, {abort: new AbortController().signal, configSent: () => configSent, booted() {}, ready() {readies++;}, lost() {losses++;}, health(h) {health.push(h);}});
    booted.catch(() => {});
    return {booted, send: (b: Buffer | string) => channel.push(Buffer.from(b)), config() {configSent = true;}, counts: () => ({readies, losses, health: [...health]})};
  };
  const c = make(); c.send('ZP3BOOT1\n'); await c.booted; c.config();
  c.send(Buffer.concat([P3_READY_FRAME, Buffer.from('ZP3HEALTH1 control=ok derp=unknown net=up\n')])); await sleep(20);
  assert.deepEqual(c.counts(), {readies: 1, losses: 0, health: [{control: 'ok', derp: 'unknown', net: 'up'}]});
  const early = make(); early.send('ZP3BOOT1\n'); await early.booted; early.config(); early.send('ZP3HEALTH1 control=ok derp=ok net=up\n'); await sleep(20);
  assert.deepEqual(early.counts(), {readies: 0, losses: 1, health: []});
});

test('B4 link log pattern: exactly the existing line shapes plus the health line; never peer data', () => {
  const rec = createP3LinkHealth(); for (const stage of Object.values(P3_EXIT_STAGES)) {rec.exited(stage); assert.equal(rec.view().lastStop!.stage, stage, 'stage list parity');}
  for (const code of [...Object.keys(P3_EXIT_STAGES).map(Number), 99, null]) assert.match(p3ExitLine(code, null), P3_LINK_LINE_PATTERN);
  assert.match(p3ExitLine(null, 'SIGKILL'), P3_LINK_LINE_PATTERN);
  for (const stage of P3_REFUSAL_STAGES) assert.match(p3RefusalLine(stage)!, P3_LINK_LINE_PATTERN);
  assert.match(p3SuppressedLine({admission: 3, 'tls-protocol': 0, sni: 1, alpn: 0, resource: 2}, 60000), P3_LINK_LINE_PATTERN);
  assert.match('[private] phone link ready', P3_LINK_LINE_PATTERN);
  for (const c of P3_HEALTH_TOKENS.control) for (const d of P3_HEALTH_TOKENS.derp) for (const n of P3_HEALTH_TOKENS.net) assert.match(p3HealthLine({control: c, derp: d, net: n}), P3_LINK_LINE_PATTERN);
  for (const r of P3_DROP_REASONS) assert.equal(p3LinkLogLine(p3DropLine(r)), true);
  for (const s of SECRETS) for (const line of [`[private] phone link ready ${s}`, `[private] phone link exited code=1 stage=${s}`, `[private] p3-refused stage=${s} code=ZP-101`, `[private] phone link health control=ok derp=ok net=${s}`, s])
    assert.equal(p3LinkLogLine(line), false, line);
});

test('B4 link log file: same rotation conventions; only allowlisted lines', async t => {
  const dir = await fsp.mkdtemp(path.join((await import('node:os')).tmpdir(), 'p3-link-')); await fsp.chmod(dir, 0o700);
  t.after(() => fsp.rm(dir, {recursive: true, force: true}));
  const log = createP3RotatingLog({directory: dir, name: P3_LINK_LOG_FILE, pattern: P3_LINK_LINE_PATTERN, maxBytes: 256, now: () => new Date('2026-11-12T13:13:00.000Z')});
  for (const s of SECRETS) assert.equal(log.write(`[private] phone link exited code=1 stage=${s}`), false);
  for (let i = 0; i < 30; i++) assert.equal(log.write(i % 2 ? '[private] phone link ready' : p3ExitLine(15, null)), true);
  const names = (await fsp.readdir(dir)).sort();
  assert.deepEqual(names, ['p3-link.log', 'p3-link.log.1', 'p3-link.log.2', 'p3-link.log.3']);
  for (const name of names) {const st = await fsp.lstat(path.join(dir, name)); assert.equal(st.mode & 0o777, 0o600); assert(st.size <= 256);}
  assert.throws(() => createP3RotatingLog({directory: dir, pattern: /x/}), 'unanchored pattern refused');
  assert.throws(() => createP3RotatingLog({directory: dir, pattern: /^x$/i}), 'flagged pattern refused');
});

test('B4 link health record: counts, last turned-away class, last good join, last stop; closed fields only', () => {
  let t = Date.parse('2026-11-12T13:00:00.000Z'); const h = createP3LinkHealth(() => t);
  assert.deepEqual(h.view().lastTurnedAway, null); assert.equal(h.view().health, null);
  h.ready(); h.health({control: 'ok', derp: 'unknown', net: 'up'});
  h.dropped('peer-missing'); t += 1000; h.dropped('tag-mismatch'); h.refused('sni');
  h.dropped('100.64.0.7' as never); h.refused('nodekey' as never);
  let v = h.view();
  assert.equal(v.drops['peer-missing'], 1); assert.equal(v.drops['tag-mismatch'], 1); assert.equal(v.refusals.sni, 1);
  assert.deepEqual(v.lastTurnedAway, {at: '2026-11-12T13:00:01.000Z', reason: 'sni', class: 'connection'});
  assert.equal(v.turnedAwaySinceLastJoin, 3); assert.equal(v.joined, 0); assert.equal(v.readyAt, '2026-11-12T13:00:00.000Z');
  t += 1000; h.reached(); v = h.view(); assert.equal(v.turnedAwaySinceLastJoin, 0); assert.equal(v.joined, 1); assert.equal(v.reached15m, 1); assert.equal(v.lastJoinAt, '2026-11-12T13:00:02.000Z');
  t += 16 * 60_000; assert.equal(h.view().reached15m, 0, '15-minute window'); assert.equal(h.view().joined, 1);
  h.exited('needs-login'); v = h.view(); assert.deepEqual(v.lastStop, {stage: 'needs-login', at: new Date(t).toISOString()}); assert.equal(v.health, null); assert.equal(v.readyAt, null);
  h.exited('100.64.0.7'); assert.equal(h.view().lastStop!.stage, 'unknown');
  assert.equal(p3TurnedAwayClass('not-authorized'), 'not-approved'); assert.equal(p3TurnedAwayClass('peer-missing'), 'not-approved');
  assert.equal(p3TurnedAwayClass('tag-mismatch'), 'wrong-group'); assert.equal(p3TurnedAwayClass('dial'), 'other'); assert.equal(p3TurnedAwayClass('admission'), 'connection');
  const text = JSON.stringify(h.view()); for (const s of SECRETS) assert(!text.includes(s));
});

/** The REAL ingress with a synthetic child: READY, then health and drop frames on fd 4, then exit. */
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
const fileLines = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => l.replace(/^\S+ /, '')) : [];
test('B4 real ingress: ready, health and exit lines persist in <control>/p3-link.log; health is readable', async t => {
  const {ingress, control, lines} = await ingressWithChild(t, ['ZP3HEALTH1 control=ok derp=unknown net=up\n', 'ZP3DROP1 tag-mismatch\n', 'ZP3HEALTH1 control=ok derp=degraded net=up\n']);
  const file = path.join(control, P3_LINK_LOG_FILE);
  for (let i = 0; i < 100 && fileLines(file).length < 3; i++) await sleep(20);
  assert.deepEqual(fileLines(file), ['[private] phone link ready', '[private] phone link health control=ok derp=unknown net=up', '[private] phone link health control=ok derp=degraded net=up']);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const v = ingress.linkHealth();
  assert.deepEqual(v.health, {control: 'ok', derp: 'degraded', net: 'up'}); assert.equal(v.drops['tag-mismatch'], 1);
  assert.equal(v.lastTurnedAway?.class, 'wrong-group'); assert.equal(ingress.readiness(), 'ready', 'health frames are observation only');
  assert(lines.includes('[private] phone link health control=ok derp=degraded net=up'));
  await ingress.stop();
  for (let i = 0; i < 100 && !fileLines(file).some(l => l.startsWith('[private] phone link exited')); i++) await sleep(20);
  assert.match(fileLines(file).at(-1)!, /^\[private\] phone link exited code=\d+ stage=[a-z-]+$/);
  assert.equal(ingress.linkHealth().lastStop !== null, true);
  const text = fs.readFileSync(file, 'utf8'); for (const s of SECRETS) assert(!text.includes(s));
});
test('B4 real ingress: a health frame carrying peer data fails the link and is never written', async t => {
  const {ingress, control} = await ingressWithChild(t, ['ZP3HEALTH1 control=ok derp=ok net=100.64.0.7\n']);
  for (let i = 0; i < 100 && ingress.readiness() !== 'failed'; i++) await sleep(20);
  assert.equal(ingress.readiness(), 'failed');
  const file = path.join(control, P3_LINK_LOG_FILE);
  assert(!fileLines(file).some(l => l.includes('health')));
  // Settle the exit line before the fixture directory is removed (the fixture's cleanup runs before this file's hooks).
  await ingress.stop().catch(() => {});
  for (let i = 0; i < 100 && !fileLines(file).some(l => l.startsWith('[private] phone link exited')); i++) await sleep(20);
  assert(!fileLines(file).some(l => l.includes('health') || l.includes('100.64.')));
});
