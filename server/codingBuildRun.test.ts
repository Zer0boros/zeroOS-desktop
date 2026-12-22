/** Native Run 2 qualification: real Seatbelt, real gate/watchdog/observer and
 * the pinned Node. Run under ZEROOS_CHECK_TEST_NODE (Node 24.19.0). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { run, journal, worktree, home } from './codingBuildRun.fixture.js';
import { coding, fixture, git, responses, calls, sessions } from './codingBuild.fixture.js';
import type { BuildRun } from './codingBuild.js';

const exec = promisify(execFile);
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const native = { skip: process.platform !== 'darwin', timeout: 120000, concurrency: false };
const { parseBuildProgress, newBuildProgress, newBuildProgressWithPlan, buildPlanTestHooks } = await import('./codingBuild.js');
const { observeWorkspaceIdentities } = await import('./codingWorkspaceRecoveryObservation.js');
const runsParent = path.join(home, '.zeroos', 'coding-build-runs');
const bundles = async () => (await fs.readdir(runsParent).catch(() => [] as string[])).length;

async function tools() { const t = await run.resolveBuildRunTools(); assert.ok(t, 'RUN tools must resolve under the pinned Node'); return t; }
async function direct(files: Record<string, string>, argv: string[], extra: Partial<Parameters<typeof run.executeBuildRun>[0]> = {}) {
  const tree = await worktree(files), j = journal(path.join(home, `journal-${Date.now()}-${Math.random()}.json`));
  const states: string[] = [];
  const record = async (value: BuildRun) => { states.push(value.state); await j.record(value); };
  const result = await run.executeBuildRun({ taskId: 'task_direct', worktree: tree, roots: ['src'], argv, tools: await tools(),
    signal: new AbortController().signal, record, ...extra });
  return { result, tree, states };
}
async function released(record: BuildRun, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let current = record;
  while (Date.now() < deadline) {
    current = await run.releaseBuildRun(current);
    if (current.state === 'released') return current;
    await pause(250);
  }
  return current;
}

test('the Model Tester counts registered Node cases and preserves command and load-failure evidence', native, async () => {
  const files = {
    'bare.mjs': 'export const value = 1;',
    'top.mjs': "import assert from 'node:assert/strict'; assert.equal(1, 1);",
    'skipped.mjs': "import test from 'node:test'; test.skip('later'); test.todo('pending');",
    'actual.mjs': "import test from 'node:test'; test('src/actual.mjs', () => {});",
    'broken.mjs': "import { VM } from 'node:vm';",
  };
  const onlyWrappers = ['src/bare.mjs', 'src/top.mjs'];
  const cases = [
    [onlyWrappers, false, 2, 0, 2],
    [onlyWrappers, true, 0, 0, 0],
    [['src/skipped.mjs'], true, 0, 0, 2],
    [[...onlyWrappers, 'src/skipped.mjs', 'src/actual.mjs'], true, 1, 0, 3],
    [['src/broken.mjs', 'src/actual.mjs'], true, 1, 1, 2],
  ] as const;
  for (const [selected, registeredTestsOnly, passed, failed, total] of cases) {
    const { result: { result } } = await direct(files, ['--test', ...selected], { registeredTestsOnly });
    assert.equal(result?.settlement, 'confirmed_foreground', result?.stderr);
    assert.equal(result.exitCode, failed ? 1 : 0, result.stderr || result.stdout);
    assert.equal(result.tests?.status, failed ? 'failed' : 'passed');
    assert.deepEqual([result.tests.counts.passed, result.tests.counts.failed, result.tests.counts.tests], [passed, failed, total]);
    if (failed) assert.equal(result.tests.firstFailure?.file, 'src/broken.mjs');
  }
});

test('A: Build CREATE failing test → RUN FAIL → EDIT → RUN PASS → FINAL → review_ready; primary unchanged', native, async () => {
  const f = await fixture();
  const base = await git(f.repo, 'rev-parse', 'HEAD');
  responses.push(
    { action: 'CREATE', path: 'src/math.js', text: 'exports.add = (a, b) => a - b;\n' },
    { action: 'CREATE', path: 'src/math.test.js', text: "const test = require('node:test');\nconst assert = require('node:assert');\nconst { add } = require('./math.js');\ntest('add', () => assert.equal(add(2, 3), 5));\n" },
    { action: 'RUN', argv: ['--test', 'src/math.test.js'] },
    { action: 'EDIT', path: 'src/math.js', search: 'a - b', replace: 'a + b' },
    { action: 'RUN', argv: ['--test', 'src/math.test.js'] },
    { action: 'FINAL', summary: 'add fixed; tests pass' },
  );
  const before = await bundles();
  const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build add with a test' });
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  const runs = task.build!.runs!;
  assert.deepEqual(runs.map(r => [r.state, r.result!.status]), [['settled', 'failed'], ['settled', 'passed']]);
  assert.deepEqual(task.build!.steps.map(s => [s.action, s.outcome]),
    [['CREATE', 'confirmed'], ['CREATE', 'confirmed'], ['RUN', 'confirmed'], ['EDIT', 'confirmed'], ['RUN', 'confirmed'], ['FINAL', 'confirmed']]);
  // The genuine failure reached the next model generation.
  assert.equal(JSON.parse(calls[3].at(-1)!.content).result.status, 'failed');
  assert.notEqual(runs[0].result!.exitCode, 0);
  assert.equal(runs[1].result!.exitCode, 0);
  assert.ok(task.evidence.every(e => e.ok));
  assert.equal(await git(f.repo, 'status', '--porcelain'), '');
  assert.equal(await git(f.repo, 'rev-parse', 'HEAD'), base);
  assert.equal(await bundles(), before, 'settled bundles are removed');
});

test('69189 benchmark: first PLAN, self-contained to-do page, sealed Add/Tick/Delete tests and truthful observations', native, async () => {
  await fixture();
  const project = await coding.createCodingBuildProject({ destination: home, name: 'benchmark-todo' });
  const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>To-do</title>
<h1>To-do</h1><form id="add"><label>Task <input id="entry" required></label><button>Add</button></form><ul id="tasks"></ul>
<script id="todo-model">
function update(tasks, operation, value) {
  if (operation === 'add') return [...tasks, { text: value.trim(), done: false }];
  if (operation === 'tick') return tasks.map((task, i) => i === value ? { ...task, done: !task.done } : task);
  if (operation === 'delete') return tasks.filter((_, i) => i !== value);
  return tasks;
}
</script>
<script>
let tasks = [];
const form = document.getElementById('add');
const input = document.getElementById('entry');
const list = document.getElementById('tasks');
function change(operation, value) {
  tasks = update(tasks, operation, value);
  list.replaceChildren(...tasks.map((task, i) => {
    const row = document.createElement('li');
    const checkbox = document.createElement('input');
    const remove = document.createElement('button');
    checkbox.type = 'checkbox';
    checkbox.checked = task.done;
    checkbox.setAttribute('aria-label', 'Tick ' + task.text);
    checkbox.addEventListener('change', () => change('tick', i));
    remove.textContent = 'Delete';
    remove.addEventListener('click', () => change('delete', i));
    row.append(checkbox, task.text, remove);
    return row;
  }));
}
form.addEventListener('submit', event => {
  event.preventDefault();
  if (input.value.trim()) change('add', input.value);
  form.reset();
});
</script></html>
`;
  const nodeTest = `const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const source = html.split('<script id="todo-model">')[1].split('</script>')[0];
const update = vm.runInNewContext(source + '\\nupdate');
test('Add', () => assert.equal(update([], 'add', ' Call ').at(0).text, 'Call'));
test('Tick', () => assert.equal(update([{ text: 'Call', done: false }], 'tick', 0).at(0).done, true));
test('Delete', () => assert.equal(update([{ text: 'Call', done: true }], 'delete', 0).length, 0));
`;
  responses.push(
    { action: 'PLAN', items: [{ text: 'Build the to-do page' }, { text: 'Write the Node tests' }, { text: 'Run the Node tests' }] },
    { action: 'CREATE', path: 'app/index.html', text: html, itemNumber: 1 },
    { action: 'CREATE', path: 'app/todo.test.js', text: nodeTest, itemNumber: 2 },
    { action: 'RUN', argv: ['--test', 'app/todo.test.js'], itemNumber: 3 },
    { action: 'FINAL', summary: 'All browser and Node tests pass.' },
  );
  const previous = buildPlanTestHooks.seedConfirmedPlan;
  buildPlanTestHooks.seedConfirmedPlan = false;
  try {
    const task = await coding.createCodingBuildTask({ projectId: project.id,
      prompt: 'Make a to-do web app in one index.html with add, tick and delete, write a test for it with node:test, and run the tests.' });
    assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
    assert.deepEqual(task.build?.steps.map(step => [step.action, step.outcome]), [
      ['PLAN','confirmed'], ['CREATE','confirmed'], ['CREATE','confirmed'], ['RUN','confirmed'], ['FINAL','confirmed'],
    ]);
    assert.match(calls[0]?.[0]?.content ?? '', /Start with PLAN, then CREATE/);
    assert.match(calls[0]?.[0]?.content ?? '', /the actual pure logic loaded inline by the page, without a DOM or external packages/);
    const page = await coding.getCodingBuildTaskPage(task.id);
    assert.equal(page.task?.finalSummary, 'Prepared changes in 2 files.');
    assert.equal(page.task?.plan?.items[2]?.testStatus, 'passed');
    assert.equal(page.task?.plan?.items[2]?.checkPassed, true);
    assert.equal(page.runs[0]?.result?.settlement, 'confirmed_foreground');
    assert.deepEqual(page.runs[0]?.result?.tests, {
      status:'passed', current:true, counts:{tests:3,passed:3,failed:0,skipped:0,todo:0,cancelled:0},
    });
    assert.equal(await git(project.realPath, 'status', '--porcelain'), '');
  } finally { buildPlanTestHooks.seedConfirmedPlan = previous; }
});

test('B/C: Seatbelt denies outside read/write, loopback/external network and shell; a spawned Node child stays confined', native, async () => {
  const secret = 'sentinel-' + Math.random();
  const sentinel = path.join(home, 'sentinel.txt'), outside = path.join(home, 'outside-write.txt');
  await fs.writeFile(sentinel, secret);
  let accepted = 0;
  const server = net.createServer(socket => { accepted++; socket.destroy(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  const probe = `const fs=require('fs'),net=require('net'),cp=require('child_process');
const [sentinel,outside,port]=process.argv.slice(2);const r={};
try{r.read=fs.readFileSync(sentinel,'utf8')}catch(e){r.read=e.code}
try{fs.writeFileSync(outside,'x');r.write='written'}catch(e){r.write=e.code}
const sh=cp.spawnSync('/bin/sh',['-c','echo ran'],{encoding:'utf8'});r.shell=sh.error?sh.error.code:(sh.stdout||'').trim()||'status:'+sh.status;
const child=cp.spawnSync(process.execPath,['-e','try{require("fs").writeFileSync(process.argv[1],"x");console.log("written")}catch(e){console.log(e.code)}',outside+'.child'],{encoding:'utf8'});
r.child=(child.stdout||'').trim()||(child.error&&child.error.code)||'status:'+child.status;
const connect=(host,p)=>new Promise(res=>{const s=net.connect({host,port:p});s.setTimeout(3000);s.on('connect',()=>{s.destroy();res('connected')});s.on('error',e=>res(e.code));s.on('timeout',()=>{s.destroy();res('timeout')})});
(async()=>{r.loopback=await connect('127.0.0.1',+port);r.external=await connect('1.1.1.1',443);console.log(JSON.stringify(r))})();\n`;
  try {
    const { result } = await direct({ 'probe.js': probe }, ['src/probe.js', sentinel, outside, String(port)]);
    assert.equal(result.state, 'settled');
    const r = JSON.parse(result.result!.stdout.trim().split('\n').at(-1)!);
    assert.notEqual(r.read, secret);
    assert.notEqual(r.write, 'written');
    assert.notEqual(r.shell, 'ran');
    assert.notEqual(r.child, 'written');
    assert.notEqual(r.loopback, 'connected');
    assert.notEqual(r.external, 'connected');
    assert.equal(accepted, 0);
    await assert.rejects(fs.access(outside));
    await assert.rejects(fs.access(outside + '.child'));
    console.log('containment probe', JSON.stringify(r));
  } finally { server.close(); }
});

test('D: Stop, deadline and shutdown give their actual results, never false completion', native, async () => {
  const sleeper = { 'sleep.js': 'setTimeout(()=>{},30000);\n' };
  const deadline = await direct(sleeper, ['src/sleep.js'], { limits: { wallMs: 3000 } });
  assert.equal(deadline.result.state, 'settled');
  assert.equal(deadline.result.result!.status, 'timed_out');
  const controller = new AbortController();
  run.buildRunTestHooks.afterRecord = r => { if (r.state === 'running') setTimeout(() => controller.abort(), 1000); };
  const stopped = await direct(sleeper, ['src/sleep.js'], { signal: controller.signal }).finally(() => { run.buildRunTestHooks.afterRecord = undefined; });
  assert.equal(stopped.result.state, 'settled');
  assert.equal(stopped.result.result!.status, 'cancelled');
  // Shutdown while a Build RUN sleeps: Runtime close aborts, Coding drains.
  const f = await fixture();
  responses.push({ action: 'CREATE', path: 'src/sleep.js', text: sleeper['sleep.js'] }, { action: 'RUN', argv: ['src/sleep.js'] },
    { action: 'FINAL', summary: 'unreachable' });
  const pending = coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build that sleeps' }).catch(error => error);
  const start = Date.now();
  while (!(await coding.listStatus()).tasks.some(t => t.build?.runs?.some(r => r.state === 'running'))) {
    assert.ok(Date.now() - start < 30000, 'RUN did not start'); await pause(100);
  }
  const liveTask=(await coding.listStatus()).tasks.find(t=>t.build?.runs?.some(r=>r.state==='running'))!;
  await assert.rejects(coding.getCodingBuildResult(liveTask.id),/settled|custody/);
  await assert.rejects(coding.revealCodingBuildResult({version:1,id:liveTask.id,revision:'not-authority',confirm:true}),/busy|active|settled|custody|outstanding/i);
  await pause(800);
  // Production order and default deadlines (Supervisor runStop).
  const t0 = Date.now();
  await sessions.closeAgentSessionAdmission(f.root);
  const t1 = Date.now();
  await coding.prepareForShutdown();
  console.log(`shutdown during RUN: Runtime close ${t1 - t0} ms; Coding drain ${Date.now() - t1} ms`);
  await pending;
  const task = (await coding.listStatus()).tasks[0];
  assert.notEqual(task.status, 'review_ready');
  const r = task.build!.runs![0];
  // Runtime close revokes publication authority: the run keeps its last durable
  // state (or a cancelled/unknown result) and is never reported as passed.
  assert.ok(r.result ? ['cancelled', 'unknown'].includes(r.result.status) : ['running', 'group_bound'].includes(r.state), JSON.stringify(r));
  assert.notEqual(r.result?.status, 'passed');
  // The watchdog stopped the project: the recorded group is positively empty.
  const sample = await observeWorkspaceIdentities((await tools()).helper, r.group!, r.bootstrap ? [r.bootstrap.pid] : []);
  assert.equal(sample.members.filter(p => p.pid !== sample.observerPid && p.status !== 5).length, 0);
  assert.equal(sample.identities.length, 0);
});

for (const stage of ['claimed', 'bootstrap_bound', 'group_bound', 'running', 'during'] as const) {
  test(`E: backend crash at ${stage} → no early project execution, positive release, no replay`, native, async () => {
    const file = path.join(home, `fault-${stage}.json`);
    const child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx', path.join(import.meta.dirname, 'codingBuildRunFault.worker.ts'), stage, file],
      { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    let output = '';
    child.stdout.on('data', b => { output += b; }); child.stderr.on('data', b => { output += b; });
    const signal = await new Promise<NodeJS.Signals | null>(resolve => child.once('close', (_code, sig) => resolve(sig)));
    assert.equal(signal, 'SIGKILL', output);
    const records = JSON.parse(await fs.readFile(file, 'utf8')) as BuildRun[];
    const record = records[0];
    assert.equal(record.state, stage === 'during' ? 'running' : stage);
    const marker = path.join(record.bundle, 'job', 'scratch', 'executed');
    const executedBefore = await fs.access(marker).then(() => true, () => false);
    if (stage !== 'during') assert.equal(executedBefore, false, 'no project code before release');
    const after = await released(record);
    assert.equal(after.state, 'released', JSON.stringify(after));
    assert.equal(after.result!.status, 'unknown', 'historical uncertainty is preserved');
    assert.equal(await fs.access(marker).then(() => true, () => false), executedBefore, 'recovery never re-executes');
  });
}

test('F: watchdog SIGKILL with a sleeping owned descendant stays UNKNOWN until positive identity-bound release', native, async () => {
  const script = "require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},7000)'],{stdio:'ignore'});setTimeout(()=>{},7000);\n";
  run.buildRunTestHooks.afterRecord = r => { if (r.state === 'running') setTimeout(() => process.kill(r.bootstrap!.pid, 'SIGKILL'), 1500); };
  try {
    const { result } = await direct({ 'f.js': script }, ['src/f.js']);
    assert.equal(result.state, 'unknown');
    const sample = await observeWorkspaceIdentities((await tools()).helper, result.group!, []);
    assert.ok(sample.members.some(p => p.status !== 5), 'descendants are still live in the recorded group');
    assert.equal((await run.releaseBuildRun(result)).state, 'unknown', 'no release while owned processes live');
    const after = await released(result, 20000);
    assert.equal(after.state, 'released');
    assert.equal(after.result!.status, 'unknown');
  } finally { run.buildRunTestHooks.afterRecord = undefined; }
});

test('G: an unresolved RUN blocks later and concurrent RUN dispatch until positively released', native, async () => {
  const f = await fixture();
  responses.push({ action: 'FINAL', summary: 'no work' });
  const first = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build placeholder' });
  // A live sleeper in its own group stands in for an orphaned, still-running RUN.
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(()=>{},6000)'], { detached: true, stdio: 'ignore' });
  await new Promise(resolve => sleeper.once('spawn', resolve));
  const sample = await observeWorkspaceIdentities((await tools()).helper, sleeper.pid!, [sleeper.pid!]);
  const identity = sample.identities.find(p => p.pid === sleeper.pid)!;
  const producer = await (await import('./codingWorkspaceRecoveryObservation.js')).workspaceRecoveryProducer();
  const orphan: BuildRun = { id: 'br_' + crypto.randomUUID(), argv: ['src/x.js'], state: 'unknown', at: Date.now(), producer,
    bundle: path.join(runsParent, 'orphan'), bootstrap: { pid: identity.pid, sec: identity.sec, usec: identity.usec }, group: identity.pid,
    result: { status: 'unknown', settlement: 'unknown', exitCode: null, exitSignal: null, durationMs: 0, stdout: '', stderr: '' } };
  const file = path.join(f.root, 'coding/store.json'), store = JSON.parse(await fs.readFile(file, 'utf8'));
  store.tasks.find((t: { id: string }) => t.id === first.id).build.runs = [orphan];
  await fs.writeFile(file, JSON.stringify(store));
  const before = await bundles();
  responses.push({ action: 'CREATE', path: 'src/x.js', text: 'console.log(1)\n' }, { action: 'RUN', argv: ['src/x.js'] }, { action: 'FINAL', summary: 'blocked' });
  const blocked = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build blocked RUN' });
  assert.equal(blocked.build!.steps[1].outcome, 'refused');
  assert.equal(blocked.build!.steps[1].summary, 'BUILD_RUN_BLOCKED');
  assert.equal(blocked.build!.runs, undefined);
  assert.equal(await bundles(), before, 'no process or bundle for a blocked RUN');
  // Concurrent dispatch inside one process is refused as well.
  const slow = direct({ 's.js': 'setTimeout(()=>{},3000);\n' }, ['src/s.js']);
  await pause(300);
  await assert.rejects(direct({ 'q.js': '1\n' }, ['src/q.js']), /BUILD_RUN_BLOCKED/);
  await slow;
  if (sleeper.exitCode === null && sleeper.signalCode === null) await new Promise(resolve => sleeper.once('exit', resolve));
  responses.push({ action: 'RUN', argv: ['src/base.txt'] }, { action: 'CREATE', path: 'src/y.js', text: 'console.log(2)\n' },
    { action: 'RUN', argv: ['src/y.js'] }, { action: 'FINAL', summary: 'admitted' });
  const admitted = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build after release' });
  assert.equal(admitted.build!.runs![0].state, 'settled');
  const reopened = (await coding.listStatus()).tasks.find(t => t.id === first.id)!;
  assert.equal(reopened.build!.runs![0].state, 'released');
  assert.equal(reopened.build!.runs![0].result!.status, 'unknown');
});

test('I: exact baseline reader preserves build.runs, opens Runtime history and refuses Build review authority', native, async () => {
  const f = await fixture();
  responses.push({ action: 'CREATE', path: 'src/ok.test.js', text: "require('node:test')('ok',()=>{});\n" },
    { action: 'RUN', argv: ['--test', 'src/ok.test.js'] }, { action: 'FINAL', summary: 'ok' });
  const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build for old reader' });
  assert.equal(task.status, 'review_ready');
  const base = await fs.mkdtemp(path.join(home, 'baseline-'));
  const archive = await exec('/usr/bin/git', ['archive', '--format=tar', '9a15dc0398f62a5f40c92671c291d8d294dfcbbe'],
    { cwd: path.resolve(import.meta.dirname, '..'), encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  await fs.writeFile(path.join(base, 'base.tar'), archive.stdout);
  await exec('/usr/bin/tar', ['-xf', path.join(base, 'base.tar'), '-C', base]);
  await fs.symlink(path.resolve(import.meta.dirname, '../node_modules'), path.join(base, 'node_modules'));
  // The accepted baseline reads workspace-era stores (as in the Run 1 old-reader test).
  const file = path.join(f.root, 'coding/store.json'), store = JSON.parse(await fs.readFile(file, 'utf8'));
  Object.assign(store, { schemaVersion: 2, workspaces: [], threads: [], writes: [], artifacts: [], reservations: [] });
  await fs.writeFile(file, JSON.stringify(store));
  const result = await exec(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx',
    path.join(import.meta.dirname, 'codingBuildRunOldReader.worker.ts'), base, f.root, home, task.id], { cwd: base, timeout: 30000 });
  const out = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
  assert.equal(out.preserved, true);
  assert.equal(out.runs, 1);
  assert.equal(out.review, 'refused');
  assert.equal(out.status, 'review_ready');
  console.log('baseline reader', JSON.stringify(out));
});

test('J: invalid flags, paths, excess args and malformed RUN requests spawn no process', native, async () => {
  const allowed = (rel: string) => rel.startsWith('src/');
  for (const argv of [[], ['-e', 'x'], ['--eval=1'], ['--import', 'src/a.js'], ['-r', 'src/a.js'], ['--require=src/a.js'], ['--inspect', 'src/a.js'],
    ['--loader', 'src/a.js'], ['--experimental-vm-modules', 'src/a.js'], ['--test'], ['--test', '--watch'], ['/etc/passwd.js'], ['../x.js'],
    ['src/../x.js'], ['outside/a.js'], ['src/a.txt'], ['src/a.js; rm -rf /'], ['src/a.js', 'x\u0000'], ['src/a.js', ...Array(17).fill('a')],
    ['--test', ...Array(17).fill('src/a.test.js')], [1], 'src/a.js', null]) {
    assert.throws(() => run.parseRunArgv(argv, allowed), run.BuildRunRefusal, JSON.stringify(argv));
  }
  assert.deepEqual(run.parseRunArgv(['--test', 'src/a.test.js'], allowed), ['--test', 'src/a.test.js']);
  assert.deepEqual(run.parseRunArgv(['src/a.js', '--flag-for-script', '/abs'], allowed), ['src/a.js', '--flag-for-script', '/abs']);
  const f = await fixture();
  const before = await bundles();
  responses.push({ action: 'RUN', argv: ['-e', 'process.exit(0)'] }, { action: 'RUN', argv: ['--test', '../escape.js'] },
    { action: 'FINAL', summary: 'refused' });
  // The real executor records a durable claim before bundle creation or spawn.
  let launchClaims = 0;
  run.buildRunTestHooks.afterRecord = () => { launchClaims++; };
  const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Build bad RUN' })
    .finally(() => { run.buildRunTestHooks.afterRecord = undefined; });
  const refusals = task.build!.steps.slice(0, 2);
  assert.deepEqual(refusals.map(s => s.outcome), ['refused', 'refused']);
  for (const [index, step] of refusals.entries()) {
    assert.ok(step.summary.startsWith('BUILD_RUN_PATH: '), 'original refusal code retained');
    assert.ok(step.summary.includes(`Invalid argument ${index} (zero-based).`));
    assert.ok(step.summary.includes('["--test", approved relative .js files...]'));
    assert.ok(step.summary.includes('[approved relative .js file, up to 16 plain arguments]'));
    assert.ok([...step.summary].length <= 500 && Buffer.byteLength(step.summary) <= 2000);
    assert.doesNotMatch(step.summary, /process\.exit\(0\)|\.\.\/escape\.js/);
  }
  assert.equal(launchClaims, 0, 'invalid requests never reach the pre-spawn launch claim');
  assert.equal(task.build!.runs, undefined);
  assert.equal(await bundles(), before);
  console.log('J no-spawn evidence', JSON.stringify({ launchClaims, runs: task.build!.runs ?? null,
    bundlesBefore: before, bundlesAfter: await bundles() }));
});

test('bounds: build.runs ≤ 40, tails ≤ 2 KiB, unknown results cannot be dropped', () => {
  const progress = newBuildProgressWithPlan();
  const runRecord: BuildRun = { id: 'br_00000000-0000-4000-8000-000000000000', argv: ['src/a.js'], state: 'settled', at: 1,
    producer: { pid: 2, sec: 1, usec: 0, pgid: 2, incarnation: 'ai_x' }, bundle: '/tmp/x',
    result: { status: 'passed', settlement: 'confirmed_foreground', exitCode: 0, exitSignal: null, durationMs: 1, stdout: '', stderr: '' } };
  assert.doesNotThrow(() => parseBuildProgress({ ...progress, runs: Array.from({ length: 40 }, () => runRecord) }));
  assert.throws(() => parseBuildProgress({ ...progress, runs: Array.from({ length: 41 }, () => runRecord) }), /BUILD_RUNS/);
  assert.throws(() => parseBuildProgress({ ...progress, runs: [{ ...runRecord, result: { ...runRecord.result!, stdout: 'x'.repeat(2049) } }] }));
  const { result: _dropped, ...withoutResult } = runRecord;
  assert.throws(() => parseBuildProgress({ ...progress, runs: [{ ...withoutResult, state: 'unknown' }] }), /BUILD_RUN_RESULT/);
});

test('cost: per-RUN snapshot + pinned Node copy + fingerprint overhead against the 120 s Build ceiling', native, async () => {
  const started = Date.now();
  const { result } = await direct({ 'n.js': '0\n' }, ['src/n.js']);
  const total = Date.now() - started;
  assert.equal(result.state, 'settled');
  console.log(`RUN wall ${total} ms; project ${result.result!.durationMs} ms; overhead ${total - result.result!.durationMs} ms`);
});

test('internal TypeScript recipes check scoped snapshot freshness before launch and dispose partial staging', native, async () => {
  const tree = await worktree({ 'input.ts': 'export const value = 1;\n' });
  const allowed = (name: string) => name === 'src' || name === 'src/input.ts';
  const checkpoint = async () => {};
  const digest = () => run.buildRunSnapshotDigest(tree, ['src'], undefined, undefined, checkpoint, allowed);
  const initial = await digest();
  await fs.writeFile(path.join(tree, 'src', 'other.ts'), 'unselected\n');
  assert.equal(await digest(), initial);
  await fs.writeFile(path.join(tree, 'src', 'input.ts'), 'export const value = 2;\n');
  assert.notEqual(await digest(), initial);
  const before = await bundles();
  const result = await run.executeBuildRun({
    taskId:'task_typescript_stale', worktree:tree, roots:['src'], argv:['tsc','--noEmit'], tools:await tools(),
    signal:new AbortController().signal, record:async () => {},
    typeScriptCheck:{kind:'typescript', expectedSnapshotSha:initial, changedTypeScriptPaths:[], checkpoint, allowed},
  });
  assert.equal(result.result?.status, 'not_started');
  assert.equal(result.result?.stderr, 'BUILD_RUN_SNAPSHOT_CHANGED');
  assert.equal(result.cleanup?.status, 'removed');
  assert.equal(await bundles(), before);
});

async function reactRunFixture(testSource: string) {
  const tree = await worktree({});
  const manifest = {name:'hello', type:'module', dependencies:{react:'19.2.8'}, devDependencies:{'@types/react':'19.2.18'}};
  const lock = {lockfileVersion:3,packages:{
    '':{dependencies:manifest.dependencies,devDependencies:manifest.devDependencies},
    'node_modules/react':{version:'19.2.8'},
    'node_modules/@types/react':{version:'19.2.18',dependencies:{csstype:'^3.2.2'}},
    'node_modules/csstype':{version:'3.2.3'},
  }};
  const config = {compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',target:'ES2022',strict:true,
    noEmit:true,types:[],lib:['ES2022','DOM']},files:['Greeting.ts']};
  const files = {
    'package.json':JSON.stringify(manifest), 'package-lock.json':JSON.stringify(lock), 'tsconfig.json':JSON.stringify(config),
    'Greeting.ts':"export const greeting = 'Hello';",
    'test.test.mjs':testSource,
  };
  const roots = Object.keys(files), allowed = (name: string) => roots.includes(name);
  for (const [name, contents] of Object.entries(files)) await fs.writeFile(path.join(tree, name), contents);
  return {tree,roots,allowed};
}

async function checkInterruptedReactRun(action: 'revoke' | 'stop') {
  const {tree,roots,allowed} = await reactRunFixture([
    "import test from 'node:test';",
    "import {writeFile} from 'node:fs/promises';",
    "import {join} from 'node:path';",
    "test('wait', async () => {",
    "  console.log('private test output');",
    "  await writeFile(join(process.env.TMPDIR, 'react-test-started'), String(process.pid));",
    "  await new Promise(resolve => setTimeout(resolve, 20000));",
    "});",
  ].join('\n'));
  const controller = new AbortController();
  const runtimeTools = await tools();
  let authorized = true, workerPid = 0, finished = false;
  let interrupt: Promise<void> | undefined;
  async function interruptRunningTest(bundle: string) {
    const marker = path.join(bundle, 'job', 'scratch', 'react-test-started');
    while (!finished) {
      const pid = Number(await fs.readFile(marker, 'utf8').catch(() => ''));
      if (Number.isSafeInteger(pid) && pid > 1) {
        workerPid = pid;
        if (action === 'revoke') authorized = false;
        else controller.abort();
        return;
      }
      await pause(50);
    }
  }
  const checkpoint = async () => { if (!authorized) throw new Error('Test folder grant revoked'); };
  const expectedSnapshotSha = await run.buildRunSnapshotDigest(tree, roots, undefined, undefined, checkpoint, allowed);
  try {
    const result = await run.executeBuildRun({
      taskId:'task_react_cancel', worktree:tree, roots, argv:['--test','test.test.mjs'], tools:runtimeTools,
      signal:controller.signal, typeScriptCheck:{kind:'react-test', expectedSnapshotSha, changedTypeScriptPaths:['Greeting.ts'], checkpoint, allowed},
      record:async state => { if (state.state === 'running') interrupt = interruptRunningTest(state.bundle!); },
    });
    assert.ok(workerPid > 1, 'the named test must start before interruption');
    assert.equal(authorized, action === 'stop');
    assert.equal(controller.signal.aborted, action === 'stop');
    assert.equal(result.state, 'settled');
    assert.equal(result.result?.settlement, 'confirmed_foreground');
    assert.equal(result.result.status, 'cancelled');
    assert.equal(result.result.stdout, '');
    assert.match(result.result.stderr, /withheld/);
    assert.equal(result.result.tests, undefined);
    assert.equal(result.cleanup?.status, 'removed');
    await assert.rejects(fs.stat(result.bundle!), {code:'ENOENT'});
    const sample = await observeWorkspaceIdentities(runtimeTools.helper, result.group!, [result.bootstrap!.pid, workerPid]);
    assert.deepEqual(sample.identities, []);
    assert.deepEqual(sample.members.filter(p => p.pid !== sample.observerPid && p.status !== 5), []);
  } finally {
    finished = true;
    await interrupt;
  }
}

test('revoking an active trusted React test settles custody and withholds its output', native,
  () => checkInterruptedReactRun('revoke'));
test('explicit Stop on an active trusted React test settles custody and withholds its output', native,
  () => checkInterruptedReactRun('stop'));

test('trusted React checks count named tests from the outer reporter and reject a file-only success',native,async()=>{
  const {tree,roots,allowed} = await reactRunFixture("console.log('Example project output'); console.error('Example project diagnostics');");
  const checkpoint = async () => {};
  async function execute() {
    const expectedSnapshotSha = await run.buildRunSnapshotDigest(tree, roots, undefined, undefined, checkpoint, allowed);
    const completed = await run.executeBuildRun({
      taskId:'task_react_report',worktree:tree,roots,argv:['--test','test.test.mjs'],tools:await tools(),
      signal:new AbortController().signal,record:async()=>{},
      typeScriptCheck:{kind:'react-test',expectedSnapshotSha,changedTypeScriptPaths:['Greeting.ts'],checkpoint,allowed},
    });
    assert.equal(completed.result?.settlement,'confirmed_foreground',completed.result?.stderr);
    assert.equal(completed.cleanup?.status,'removed');
    return completed.result!;
  }
  const noNamedTests = await execute();
  assert.equal(noNamedTests.exitCode,0);
  assert.equal(noNamedTests.tests?.status,'did-not-complete');
  assert.equal(noNamedTests.tests.counts.passed,0);
  await fs.appendFile(path.join(tree,'test.test.mjs'),"\nimport test from 'node:test'; import assert from 'node:assert/strict'; import {greeting} from './Greeting.ts'; test('component greeting',()=>assert.equal(greeting,'Hello'));\n");
  const one = await execute();
  assert.equal(one.tests?.status,'passed',one.stdout);
  assert.equal(one.tests.counts.tests,1);
  assert.match(one.stdout,/Example project output/);
  assert.match(one.stdout,/Example project diagnostics/);
  assert.doesNotMatch(one.stdout,/"k":"end"/);
});
