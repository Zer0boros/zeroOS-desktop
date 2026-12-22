/** 69169 lane-3 follow-up: after a successful Restart (READY from the fresh generation) the phone-link health record and
 *  the N1 view describe the fresh link. The cumulative drop/refusal counters, joins and the last stop stay as history.
 *  Synthetic child/helper scripts, synthetic PEM, temp directories. No SDK or network. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createP3LinkHealth} from './p3LinkHealth.js';
import {createP3PhoneLink} from './p3PhoneLink.js';
import {createP3UnixIngress, p3Service} from './p3UnixIngress.js';
import {p3NetworkStatus, type P3NetworkSource} from './p3NetworkStatus.js';
import {p3TlsFixture} from './p3Tls.fixture.js';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const SERVER = 'srvabcdefghijklmnop';

test('FU2 health record: a fresh READY clears the previous link\'s turned-away state and health; counters stay', () => {
  let t = Date.parse('2026-11-12T10:00:00.000Z'); const h = createP3LinkHealth(() => t);
  h.ready(); t += 1000; h.health({control: 'unreachable', derp: 'unknown', net: 'down'});
  h.dropped('tag-mismatch'); h.refused('sni'); h.reached(); h.dropped('not-authorized');
  t += 1000; h.exited('clean-stop'); t += 1000; h.ready();
  const v = h.view();
  assert.equal(v.health, null); assert.equal(v.healthAt, null);
  assert.equal(v.readyAt, '2026-11-12T10:00:03.000Z');
  assert.equal(v.lastTurnedAway, null, 'the last drop reason belongs to the previous link');
  assert.equal(v.turnedAwaySinceLastJoin, 0);
  assert.equal(v.drops['tag-mismatch'], 1); assert.equal(v.drops['not-authorized'], 1); assert.equal(v.refusals.sni, 1, 'cumulative counters are history');
  assert.equal(v.joined, 1); assert.equal(v.reached15m, 1); assert.equal(v.lastStop?.stage, 'clean-stop', 'the last stop is history');
  h.dropped('tag-mismatch'); assert.equal(h.view().lastTurnedAway?.reason, 'tag-mismatch', 'a drop on the fresh link shows again');
  assert.equal(h.view().turnedAwaySinceLastJoin, 1);
});

test('FU2 real ingress: after Restart, N1 shows the fresh link (ready, no old turned-away line, no old health), counters kept', async t => {
  const fx = await p3TlsFixture(t), control = path.join(fx.dir, 'c'), bin = path.join(fx.dir, 'b'), pidFile = path.join(fx.dir, 'child.pid'), genFile = path.join(fx.dir, 'gen');
  await fsp.mkdir(control, {mode: 0o700}); await fsp.mkdir(bin, {mode: 0o700});
  const frames = ['ZP3HEALTH1 control=unreachable derp=unknown net=down\n', 'ZP3DROP1 tag-mismatch\n'];
  // Generation 1 reports a bad link and a turned-away phone after READY; generation 2 reports nothing yet.
  const child = `#!${process.execPath}\nconst fs=require('node:fs');const sock=process.argv[process.argv.length-1];let g=0;try{g=Number(fs.readFileSync(${JSON.stringify(genFile)},'utf8'))||0;}catch{}fs.writeFileSync(${JSON.stringify(genFile)},String(g+1));fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));fs.writeSync(4,'ZP3BOOT1\\n');const iv=setInterval(()=>{if(fs.existsSync(sock)){clearInterval(iv);setTimeout(()=>{fs.writeSync(4,'ZP3READY1\\n');if(g===0)setTimeout(()=>{for(const f of ${JSON.stringify(frames)})fs.writeSync(4,f);},100);},50);}},20);setInterval(()=>{},1000);process.on('SIGTERM',()=>process.exit(0));\n`;
  const helper = `#!${process.execPath}\nconst fs=require('node:fs');process.stdout.write(JSON.stringify({uid:process.getuid(),pid:Number(fs.readFileSync(${JSON.stringify(pidFile)},'utf8')),pidversion:1})+'\\n');\n`;
  const pin = async (name: string, script: string) => {const file = path.join(bin, name); await fsp.writeFile(file, script, {mode: 0o700}); return {path: file, sha256: createHash('sha256').update(script).digest('hex')};};
  const helperPin = await pin('helper', helper), childPin = await pin('child', child), linkHealth = createP3LinkHealth();
  const link = createP3PhoneLink({controlDirectory: control, create: () => createP3UnixIngress({service: p3Service({serverId: SERVER, origin: 'https://zeroos.home.arpa'}), controlDirectory: control,
    helper: helperPin, child: {executable: childPin, args: []}, linkHealth,
    tls: {certificate: fx.certificate, privateKey: fx.privateKey, valid: () => true, onInvalidated: () => () => {}}, personalHandler: (_q, s) => {s.destroy();}})});
  t.after(async () => {await link.stop().catch(() => {});});
  t.mock.method(console, 'log', () => {});
  const source: P3NetworkSource = {resource: () => link, custody: () => ({state: 'configured', serverId: SERVER, expiresAt: '2027-01-02T03:04:05.000Z'}) as never,
    provider: () => ({state: 'configured', fingerprint: 'ab'.repeat(32)}) as never, invitesReady: () => true, removalCleanup: () => false, control: () => link.control, runState: () => 'running'};
  await link.start();
  for (let i = 0; i < 150 && !(link.readiness() === 'ready' && linkHealth.view().lastTurnedAway); i++) await sleep(20);
  const before = p3NetworkStatus(source);
  assert.equal(before.phoneConnection.state, 'ready'); assert.equal(before.health?.control, 'unreachable');
  assert.equal(before.phoneLink.lastTurnedAway?.reason, 'tag-mismatch'); assert.equal(before.phoneLink.turnedAwaySinceLastJoin, 1);
  assert.equal(await link.control.act('restart'), 'done');
  for (let i = 0; i < 150 && link.readiness() !== 'ready'; i++) await sleep(20);
  await sleep(250); // generation 1 would have sent its frames by now; generation 2 sends none
  const after = p3NetworkStatus(source);
  assert.equal(after.phoneConnection.state, 'ready'); assert.equal(after.phoneConnection.stopReason, null);
  assert.equal(after.health, null, 'no health from the old link');
  assert.equal(after.phoneLink.lastTurnedAway, null, 'no turned-away line from the old link');
  assert.equal(after.phoneLink.turnedAwaySinceLastJoin, 0);
  assert.notEqual(after.phoneLink.readyAt, before.phoneLink.readyAt, 'readyAt is the fresh READY');
  assert.equal(after.turnedAway.drops['tag-mismatch'], 1, 'the drop counter is kept as history');
  assert.ok(after.phoneLink.lastStop, 'the retirement stays visible as the last stop');
  assert.equal(after.phoneAccess?.lastChange?.action, 'restart'); assert.equal(after.phoneAccess?.lastChange?.result, 'done');
  assert.equal(after.invitesCanBeMade, true);
  assert.ok(after.log.some(e => e.line === '[private] phone link restart by=admin'));
  assert.equal(Number(fs.readFileSync(genFile, 'utf8')), 2);
});
