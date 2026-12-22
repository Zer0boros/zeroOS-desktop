/** Run 2.1: real task creation cannot evict unresolved RUN custody. */
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { run, home } from './codingBuildRun.fixture.js';
import { coding, fixture, responses } from './codingBuild.fixture.js';
import type { BuildRun } from './codingBuild.js';

const native = { skip: process.platform !== 'darwin', timeout: 120000, concurrency: false };
const { observeWorkspaceIdentities, workspaceRecoveryProducer } = await import('./codingWorkspaceRecoveryObservation.js');
const runsParent = path.join(home, '.zeroos', 'coding-build-runs');
const bundles = async () => (await fs.readdir(runsParent).catch(() => [] as string[])).length;
after(async () => { try { await coding.prepareForShutdown(); } finally { await fs.rm(home, { recursive: true, force: true }); } });

async function seedHistory(unresolved: number[] = []) {
  const f = await fixture();
  responses.push({ action: 'FINAL', summary: 'history fixture' });
  const template = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build history fixture' });
  const file = path.join(f.root, 'coding/store.json');
  const store = JSON.parse(await fs.readFile(file, 'utf8'));
  const producer = await workspaceRecoveryProducer();
  store.tasks = Array.from({ length: 80 }, (_, n) => {
    const task = structuredClone(template);
    Object.assign(task, { id: `task_history_${n}`, status: 'failed', createdAt: 1000 - n, updatedAt: 1000 - n });
    if (unresolved.includes(n)) task.build!.runs = [{ id: 'br_' + randomUUID(), argv: ['src/x.js'], state: 'unknown',
      at: 1000 - n, producer, bundle: path.join(runsParent, `history-${n}`),
      result: { status: 'unknown', settlement: 'unknown', exitCode: null, exitSignal: null, durationMs: 0, stdout: '', stderr: '' } }];
    return task;
  });
  coding.parseCodingStore(store); // Use the actual strict reader to validate seeded records.
  await fs.writeFile(file, JSON.stringify(store));
  return { ...f, file, store };
}

test('retention: oldest unresolved live RUN keeps custody and blocks launch until positive release', native, async () => {
  const f = await seedHistory([79]);
  const tools = await run.resolveBuildRunTools();
  assert.ok(tools, 'existing native tools must resolve');
  // An owned native sleeper in its own group, with a pipe for controlled natural exit.
  const sleeper = spawn(process.execPath, ['-e', "process.stdin.resume();process.stdin.on('end',()=>process.exit(0));"],
    { detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
  const closed = once(sleeper, 'close');
  try {
    await once(sleeper, 'spawn');
    const sample = await observeWorkspaceIdentities(tools.helper, sleeper.pid!, [sleeper.pid!]);
    const identity = sample.identities.find(p => p.pid === sleeper.pid);
    assert.ok(identity, 'positive PID/start-time observation required');
    assert.ok(sample.members.some(p => p.pid === sleeper.pid && p.status !== 5));
    for (const n of [79]) Object.assign(f.store.tasks[n].build.runs[0], {
      bootstrap: { pid: identity.pid, sec: identity.sec, usec: identity.usec }, group: identity.pid,
    });
    await fs.writeFile(f.file, JSON.stringify(f.store));
    const retained = f.store.tasks.slice(79).map((t: { build: { runs: BuildRun[] } }) => t.build.runs[0]);
    for (const record of retained) assert.equal((await run.releaseBuildRun(record)).state, 'unknown');
    responses.push({ action: 'FINAL', summary: 'one further task' });
    const next = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build one further task' });
    let tasks = (await coding.listStatus()).tasks;
    assert.equal(tasks.length, 80);
    assert.deepEqual(tasks.map(t => t.id), [next.id, ...f.store.tasks.filter((t: { id: string }) => t.id !== 'task_history_78').map((t: { id: string }) => t.id)]);
    for (const [i, n] of [79].entries()) assert.deepEqual(tasks.find(t => t.id === `task_history_${n}`)!.build!.runs![0], retained[i]);
    const before = await bundles();
    responses.push({ action: 'CREATE', path: 'src/x.js', text: 'console.log(1)\n' },
      { action: 'RUN', argv: ['src/x.js'] }, { action: 'FINAL', summary: 'blocked' });
    const blocked = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build blocked by retained custody' });
    assert.equal(blocked.build!.steps[1].outcome, 'refused');
    assert.equal(blocked.build!.steps[1].summary, 'BUILD_RUN_BLOCKED');
    assert.equal(blocked.build!.runs, undefined);
    assert.equal(await bundles(), before, 'blocked RUN creates no launch bundle');
    for (const record of retained) assert.equal((await run.releaseBuildRun(record)).state, 'unknown');
    sleeper.stdin.end();
    const [code, signal] = await closed;
    assert.equal(code, 0); assert.equal(signal, null);
    for (const record of retained) {
      const released = await run.releaseBuildRun(record);
      assert.equal(released.state, 'released', 'UNKNOWN is never accepted as release');
      assert.equal(released.result!.status, 'unknown', 'release does not upgrade historical outcome');
    }
    responses.push({ action: 'CREATE', path: 'src/y.js', text: 'console.log(2)\n' },
      { action: 'RUN', argv: ['src/y.js'] }, { action: 'FINAL', summary: 'after positive release' });
    const admitted = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build after sleeper exit' });
    assert.equal(admitted.build!.runs![0].state, 'settled');
    assert.equal(admitted.build!.runs![0].result!.status, 'passed', JSON.stringify(admitted.build!.runs![0]));
    tasks = (await coding.listStatus()).tasks;
    assert.equal(tasks.length, 80);
    for (const n of [79]) {
      const record = tasks.find(t => t.id === `task_history_${n}`)!.build!.runs![0];
      assert.equal(record.state, 'released'); assert.equal(record.result!.status, 'unknown');
    }
  } finally {
    if (sleeper.exitCode === null && sleeper.signalCode === null) sleeper.stdin.end();
    await closed; // Account for the owned process before fixture cleanup, including RED.
  }
});

test('retention: ordinary history still removes only the oldest task at 80', native, async () => {
  const f = await seedHistory();
  responses.push({ action: 'FINAL', summary: 'ordinary history' });
  const next = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build ordinary history trim' });
  const tasks = (await coding.listStatus()).tasks;
  assert.equal(tasks.length, 80);
  assert.deepEqual(tasks.map(t => t.id), [next.id, ...f.store.tasks.slice(0, 79).map((t: { id: string }) => t.id)]);
});

test('retention: multiple unresolved tasks stay while the oldest resolved custody is eligible', native, async () => {
  const f = await seedHistory([77, 78, 79]);
  Object.assign(f.store.tasks[79].build.runs[0], { state: 'released', releasedAt: 2000 });
  coding.parseCodingStore(f.store);
  await fs.writeFile(f.file, JSON.stringify(f.store));
  responses.push({ action: 'FINAL', summary: 'mixed retention' });
  const next = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build with multiple unresolved history tasks' });
  const tasks = (await coding.listStatus()).tasks;
  assert.equal(tasks.length, 80);
  assert.deepEqual(tasks.map(t => t.id), [next.id, ...f.store.tasks.slice(0, 79).map((t: { id: string }) => t.id)]);
  for (const n of [77, 78]) assert.deepEqual(tasks.find(t => t.id === `task_history_${n}`)!.build!.runs, f.store.tasks[n].build.runs);
});

test('retention: all 80 unresolved tasks refuse creation without history loss or a finalization latch', native, async () => {
  const f = await seedHistory(Array.from({ length: 80 }, (_, n) => n));
  const before = await fs.readFile(f.file, 'utf8');
  for (const create of [coding.createCodingBuildTask, coding.createTask, coding.createTask]) {
    await assert.rejects(create({ projectId: f.project.id, prompt: 'No eligible history slot' }), /Coding task history is full of unresolved RUN custody; no task was created\./);
    assert.equal(await fs.readFile(f.file, 'utf8'), before);
    assert.equal((await coding.listStatus()).tasks.length, 80);
  }
  // Refusal did not poison the existing controlled writer or finalizer binding.
  const fresh = await fixture();
  responses.push({ action: 'FINAL', summary: 'new synthetic root' });
  const next = await coding.createCodingBuildTask({ projectId: fresh.project.id, prompt: 'Build after capacity refusal' });
  assert.ok(next.id);
  assert.equal((await coding.listStatus()).tasks.length, 1);
});
