import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { emptyWorkspaceFields, workspaceHash, workspaceRecoveryHeadroom } from './codingWorkspaceForms.js';
const exec = promisify(execFile);
const id = (p: string) => `${p}_${crypto.randomUUID()}`;

test('V3 parser accepts closed custody slots; rejects unknown version, forged references and unknown recovery fields', async () => {
 const { parseCodingStore } = await import('./codingAgent.js');
 const turnId = id('wu'), threadId = id('wt'), workspaceId = id('ws');
 const base = { schemaVersion: 3, projects: [], tasks: [], savedAt: 1, ...emptyWorkspaceFields(), recoverySlots: [], resolutions: [] };
 assert.equal(parseCodingStore(base).schemaVersion, 3);
 const slot = { turnId, producer: { pid: process.pid, sec: 1, usec: 0, pgid: process.pid, incarnation: id('ai') }, observer: { path: '/synthetic/observer', sha256: 'a'.repeat(64) }, helper: { path: '/synthetic/helper', sha256: 'b'.repeat(64) }, allowance: 65536, claims: [], fulfilments: [] };
 const full = { ...base, workspaces: [{ id: workspaceId, root: { path: '/synthetic/workspace', dev: 1, ino: 2 }, registeredAt: 1 }], threads: [{ id: threadId, workspaceId, revision: 1, turns: [{ id: turnId, idempotencyId: 'request', requestText: 'read', requestSha: workspaceHash('read'), sessionId: null, state: 'running' }] }], reservations: [{ workspaceId, turnId, writeIds: [], state: 'active' }], recoverySlots: [slot] };
 assert.equal(parseCodingStore(full).schemaVersion, 3);
 assert.equal(parseCodingStore({...full,schemaVersion:4,threadExpiry:null}).schemaVersion,4);
 for(const recoverySlots of [[{...slot,allowance:65537}],[{...slot,extra:true}],[],[slot,slot]])assert.throws(()=>parseCodingStore({...full,schemaVersion:4,threadExpiry:null,recoverySlots}));
 const stored = parseCodingStore(full);
 const encodedSlotBytes = Buffer.byteLength(JSON.stringify(slot, null, 2).split('\n').map(line => '    ' + line).join('\n')) + 2;
 assert.equal(workspaceRecoveryHeadroom(stored as never), 65536 - encodedSlotBytes);
 const released = structuredClone(full); released.reservations[0].state = 'released'; assert.equal(workspaceRecoveryHeadroom(released as never), 0);
 for (const invalid of [{ ...base, schemaVersion: 4 }, { ...full, recoverySlots: [{ ...slot, allowance: 65537 }] }, { ...full, recoverySlots: [{ ...slot, producer: { ...slot.producer, pgid: 0 } }] }, { ...full, recoverySlots: [{ ...slot, turnId: id('wu') }] }, { ...full, recoverySlots: [{ ...slot, extra: true }] }, { ...full, recoverySlots: [slot, slot] }, { ...full, recoverySlots: [{ ...slot, claims: [{ writeId: id('ww') }] }] }, { ...full, resolutions: [{ action: 'force-success' }] }]) assert.throws(() => parseCodingStore(invalid));
 assert.equal(parseCodingStore({ ...base, schemaVersion: 1, recoverySlots: undefined, resolutions: undefined }).schemaVersion, 1);
});

test('complete native observation distinguishes empty retired group from invalid query; legacy observation remains an array', async () => {
 const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zer0-r16-observer-')));
 const binary = path.join(dir, 'observer');
 await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', new URL('./native/coding-check-helper.c', import.meta.url).pathname, '-o', binary]);
 const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' });
 const pid = child.pid!; let close!: () => void; const closed = new Promise<void>(r => { close = r; }); child.once('close', close);
 try {
  const observed = JSON.parse((await exec(binary, ['observe-complete', String(pid), String(pid)])).stdout);
  assert.equal(observed.complete, true); assert.equal(observed.group, pid); assert.ok(observed.members.some((p: {pid: number}) => p.pid === pid));
  const bound = observed.members.find((p: {pid: number}) => p.pid === pid); assert.ok(bound.sec > 0);
  assert.ok(Array.isArray(JSON.parse((await exec(binary, ['observe', String(pid), String(pid)])).stdout)));
  child.kill('SIGKILL'); await closed;
  const gone = JSON.parse((await exec(binary, ['observe-complete', String(pid)])).stdout);
  assert.equal(gone.complete, true); assert.deepEqual(gone.members, []);
  await assert.rejects(exec(binary, ['observe-complete', '0']));
  console.log(JSON.stringify({ kind: 'R16_OBSERVER', home: dir, pid, bound, retired: gone }));
 } finally { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await closed; } }
});


test('recovery observer rejects legacy empty JSON, incomplete and contradictory coverage; kernel existence is not absence', async () => {
 const { observeWorkspaceIdentities, workspaceKernelAbsent } = await import('./codingWorkspaceRecoveryObservation.js');
 const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zer0-r16-negative-')));
 const file = path.join(dir, 'fake-observer');
 for (const payload of ['[]', JSON.stringify({ complete: false, group: process.pid, members: [], identities: [] }), JSON.stringify({ complete: true, group: process.pid + 1, members: [], identities: [] }), JSON.stringify({ complete: true, group: process.pid, members: [{ pid: process.pid, ppid: 1, group: 2, status: 2, sec: 1, usec: 0 }], identities: [] })]) {
  await fs.writeFile(file, '#!/bin/sh\nprintf \'%s\' \'' + payload + '\'\n', { mode: 0o700 });
  await assert.rejects(observeWorkspaceIdentities({ path: file, sha256: workspaceHash(await fs.readFile(file)) }, process.pid));
 }
 assert.equal(workspaceKernelAbsent(process.pid), false); assert.equal(workspaceKernelAbsent(0), false);
 console.log(JSON.stringify({ kind: 'R16_NEGATIVE_OBSERVER', home: dir, classification: 'synthetic protocol negatives, no native EPERM injection' }));
});
