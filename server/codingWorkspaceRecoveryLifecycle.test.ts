import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
const exec = promisify(execFile);
test('V3 actual Supervisor normal Start/read/edit/complete/Stop/seal/capture, no READY mock', async () => {
 const importer = process.execArgv.indexOf('--import');
 const result = await exec(process.execPath, ['--experimental-test-module-mocks', '--import', process.execArgv[importer + 1], new URL('./codingWorkspaceRecoveryLifecycle.worker.ts', import.meta.url).pathname, 'normal'], { timeout: 45000 });
 assert.match(result.stdout, /R16_V3_LIFECYCLE/); console.log(result.stdout);
});

/** Allocation custody proof only: intentionally no recovery Check/Confirm claim. */
test('V3 real allocation crash and fresh process retain UNKNOWN/bytes/dirty marker and refuse seal/capture', async () => {
 const importer = process.execArgv.indexOf('--import'), loader = process.execArgv[importer + 1];
 const file = new URL('./codingWorkspaceRecoveryLifecycle.worker.ts', import.meta.url).pathname;
 const child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', loader, file, 'allocation'], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
 let stderr = ''; child.stderr.on('data', b => { stderr += String(b); });
 const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
 try {
  const raw = await new Promise<string>((resolve, reject) => {
   const timer = setTimeout(() => reject(new Error('Allocation frontier unavailable: ' + stderr)), 15000);
   child.once('exit', code => { clearTimeout(timer); reject(new Error('Child exited before frontier: ' + code + ' ' + stderr)); });
   createInterface({ input: child.stdout }).on('line', line => { if (line.startsWith('{')) { clearTimeout(timer); resolve(line); } });
  });
  const evidence = JSON.parse(raw); assert.equal(evidence.kind, 'R16_ALLOCATION'); assert.equal(evidence.slot.producer.pid, child.pid); assert.equal(evidence.slot.producer.pgid, child.pid);
  const before = JSON.parse(await fs.readFile(evidence.root + '/coding/store.json', 'utf8'));
  assert.equal(before.artifacts[0].allocation.state, 'reserved'); assert.equal(evidence.marker.state, 'running');
  const live = JSON.parse((await exec(evidence.slot.observer.path, ['observe-complete', String(child.pid), String(child.pid)])).stdout);
  const identity = live.identities.find((p: {pid: number}) => p.pid === child.pid);
  assert.equal(identity.sec, evidence.slot.producer.sec); assert.equal(identity.usec, evidence.slot.producer.usec);
  assert.ok(live.members.some((p:{pid:number})=>p.pid===child.pid));assert.ok(live.members.every((p:{group:number})=>p.group===child.pid));console.log(JSON.stringify({kind:'RUN34_ALLOCATION_OWNED_GROUP',producer:evidence.slot.producer,observation:live,scope:'actual producer plus observed loader children; no singleton assumption'}));child.kill('SIGKILL'); await closed;
  const reopened = await exec(process.execPath, ['--experimental-test-module-mocks', '--import', loader, file, 'reopen'], { timeout: 45000, env: { ...process.env, ZEROOS_R16_SYNTHETIC_ROOT: evidence.root, ZEROOS_R16_SYNTHETIC_HOME: evidence.home } });
  assert.match(reopened.stdout, /R16_REOPEN_BLOCKED/);
  console.log(raw); console.log(reopened.stdout);
 } finally {
  if (child.exitCode === null && child.signalCode === null) {
   // This exact directly-owned ChildProcess is never replaced by a name/port query.
   child.kill('SIGKILL'); await closed;
  }
 }
});
