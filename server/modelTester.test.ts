import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ModelProvider } from './modelProvider.js';
import type { BuildProgress, BuildRun, BuildStep } from './codingBuild.js';
import { createModelTester, type ModelTesterModel, type ModelTesterOptions } from './modelTester.js';

async function store(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'model-tester-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return path.join(root, 'scores.json');
}

const model = (id: string, release: ModelTesterModel['release'] = () => {}): ModelTesterModel => ({
  modelId: id, modelName: id, modelFingerprint: 'a-' + id, provider: {} as ModelProvider, release,
});
type Outcome = Awaited<ReturnType<NonNullable<ModelTesterOptions['execute']>>>;
function outcome(pass = true, timeMs = 100, progress?: BuildProgress): Outcome {
  return {
    timeMs, progress,
    result: { final: true, solved: pass, steps: 7, stopReason: 'final', budgetExceeded: null, error: '/raw/path',
      hidden: { passed: pass ? 1 : 0, failed: pass ? 0 : 1, total: 1, complete: true, fraction: pass ? 1 : 0, firstFailure: '/raw/path' } },
  };
}

function nodeTest({ editAfter = false, retry = false, failed = false } = {}): BuildProgress {
  const run: BuildRun = {
    id: 'id-run', argv: ['--test', 'task.test.mjs'], state: 'settled', at: 1, bundle: 'bundle',
    producer: { pid: 1, pgid: 1, sec: 1, usec: 1, incarnation: 'incarnation' },
    result: {
      durationMs: 1, stdout: 'tests passed', stderr: '', receiptSha: 'a'.repeat(64), exitSignal: null,
      status: failed ? 'failed' : 'passed', settlement: 'confirmed_foreground', exitCode: failed ? 1 : 0,
      tests: {
        status: failed ? 'failed' : 'passed', reason: 'complete',
        counts: { tests: 2, passed: failed ? 1 : 2, failed: failed ? 1 : 0, cancelled: 0, skipped: 0, todo: 0 },
        version: 1, commandKey: 'cmd_fixture', countsFrom: 'summary', firstFailure: null, moreFailures: [],
        omittedFailures: 0, malformedLines: 0, reportBytes: 0, reporterSha256: 'a'.repeat(64),
      },
    },
  };
  const steps = [{ action: 'RUN', outcome: 'confirmed' }];
  if (editAfter) steps.push({ action: 'WRITE', outcome: 'confirmed' });
  const runs = [run];
  if (retry) runs.push({ ...run, id: 'did-not-start', result: undefined, state: 'claimed' });
  return { steps: steps as BuildStep[], runs } as BuildProgress;
}

test('one explicit batch serially tests models and saves only public observations, including verified Node counts', async t => {
  const filename = await store(t);
  const events: string[] = [];
  const options: ModelTesterOptions = {
    storePath: () => filename,
    reserve: () => {
      events.push('reserve');
      return () => { events.push('release reservation'); };
    },
    openModel: async id => {
      events.push('load ' + id);
      return model(id, () => { events.push('release ' + id); });
    },
    execute: async (fixture, selected) => {
      events.push(selected.modelId + '/' + fixture.id);
      return outcome(true, 100, fixture.id === 'todo' ? nodeTest({ failed: selected.modelId === 'two' }) : undefined);
    },
  };
  const tester = createModelTester(options);
  assert.equal((await tester.view()).run, null);
  assert.throws(() => tester.start(['one', 'one']), /approved models/);
  tester.start(['one', 'two']);
  assert.throws(() => tester.start(['one']), /already running/);
  await tester.drain();
  assert.deepEqual(events, ['reserve', 'load one', 'one/hello', 'one/todo', 'one/repair', 'one/refactor', 'release one',
    'load two', 'two/hello', 'two/todo', 'two/repair', 'two/refactor', 'release two', 'release reservation']);
  const persisted = await createModelTester(options).view();
  assert.equal(persisted.scores.length, 8);
  const todo = persisted.scores.filter(row => row.fixtureId === 'todo');
  assert.deepEqual(todo.map(row => [row.modelId, row.passed, row.tests?.status, row.tests?.passed, row.tests?.failed]),
    [['two', false, 'failed', 1, 1], ['one', true, 'passed', 2, 0]]);
  assert.match(todo[0]!.error ?? '', /tests failed/);
  assert.doesNotMatch(JSON.stringify(persisted), /fingerprint|raw\/path|receiptSha|tests passed/);
});

test('an unfinished benchmark reports the verified repeated-test stop without guessing from earlier failures', async t => {
  const filename = await store(t);
  const tester = createModelTester({
    storePath: () => filename,
    openModel: async id => model(id),
    execute: async fixture => {
      const progress = nodeTest({ failed: true });
      if (fixture.id === 'hello') progress.runs![0]!.result!.status = 'timed_out';
      const sample = outcome(false, 100, fixture.id === 'repair' ? undefined : progress);
      const stopReason = fixture.id === 'refactor' ? 'execution_failed' : 'tests_stalled';
      return { ...sample, result: { ...sample.result, final: false, stopReason } };
    },
  });
  tester.start(['local']);
  await tester.drain();
  const { scores } = await tester.view();
  assert.equal(scores.find(row => row.fixtureId === 'hello')?.error, 'The project tests did not run to completion.');
  assert.equal(scores.find(row => row.fixtureId === 'todo')?.error, 'The project tests failed.');
  assert.equal(scores.find(row => row.fixtureId === 'repair')?.error, 'The model did not finish the task.');
  assert.equal(scores.find(row => row.fixtureId === 'refactor')?.error, 'The model did not finish the task.');
  assert.ok(scores.every(row => !row.finished && !row.passed));
});

test('the To-do score requires at least one confirmed passing project test case', async t => {
  const filename = await store(t);
  const tester = createModelTester({
    storePath: () => filename, openModel: async id => model(id),
    execute: async (_, value) => {
      const progress = nodeTest();
      const result = progress.runs![0]!.result!;
      const counts = result.tests!.counts;
      counts.passed = value.modelId === 'mixed' ? 1 : 0;
      counts.skipped = value.modelId === 'empty' || value.modelId === 'cut' || value.modelId === 'unsafe' ? 0 : 1;
      counts.tests = counts.passed + counts.skipped;
      // Zero counts from a cut-off or unsafe report are not a completed report with no passing case.
      if (value.modelId === 'cut') Object.assign(result, { status: 'failed', exitCode: 1,
        tests: { ...result.tests!, status: 'did-not-complete', reason: 'no_end_line' } });
      if (value.modelId === 'unsafe') result.tests = { ...result.tests!, status: 'did-not-complete', reason: 'report_unsafe' };
      return outcome(true, 100, progress);
    },
  });
  tester.start(['empty', 'skipped', 'mixed', 'cut', 'unsafe']);
  await tester.drain();
  const rows = (await tester.view()).scores.filter(row => row.fixtureId === 'todo');
  assert.deepEqual(rows.map(row => [row.modelId, row.passed, row.tests?.passed, row.tests?.total, row.tests?.status, row.error]), [
    ['unsafe', false, 0, 0, 'did-not-complete', 'The project tests did not run to completion.'],
    ['cut', false, 0, 0, 'did-not-complete', 'The project tests did not run to completion.'],
    ['mixed', true, 1, 2, 'passed', null],
    ['skipped', false, 0, 1, 'did-not-complete', 'No passing project test case was confirmed.'],
    ['empty', false, 0, 0, 'did-not-complete', 'No passing project test case was confirmed.'],
  ]);
});

test('a passing report before an edit or unconfirmed retry cannot certify the to-do tests', async t => {
  const tester = createModelTester({
    storePath: () => filename,
    openModel: async id => model(id),
    execute: async (_, value) => outcome(true, 100, nodeTest(value.modelId === 'edit' ? { editAfter: true } : { retry: true })),
  });
  const filename = await store(t);
  tester.start(['edit', 'retry']);
  await tester.drain();
  const todo = (await tester.view()).scores.filter(row => row.fixtureId === 'todo');
  assert.equal(todo.length, 2);
  for (const score of todo) {
    assert.equal(score.tests, null);
    assert.equal(score.passed, false);
    assert.match(score.error ?? '', /did not run/);
  }
});

test('Stop cancels a running task and holds the shared reservation until the model release settles', async t => {
  const filename = await store(t);
  const events: string[] = [];
  let sawAbort!: () => void;
  const cancelled = new Promise<void>(resolve => { sawAbort = resolve; });
  let finishRelease!: () => void;
  const released = new Promise<void>(resolve => { finishRelease = resolve; });
  let fixtureEntered!: () => void;
  const entered = new Promise<void>(resolve => { fixtureEntered = resolve; });
  const tester = createModelTester({
    storePath: () => filename,
    reserve: () => () => { events.push('reservation released'); },
    openModel: async id => {
      events.push(id);
      return model(id, () => released);
    },
    execute: async (_, _model, signal) => {
      await new Promise<void>((_, reject) => {
        signal.addEventListener('abort', () => { sawAbort(); reject(signal.reason); }, { once: true });
        fixtureEntered();
      });
      return outcome();
    },
  });
  const {id} = tester.start(['one', 'two']);
  await entered;
  assert.equal(tester.stop('wrong'), false);
  assert.equal(tester.stop(id), true);
  await cancelled;
  assert.equal((await tester.view()).run?.state, 'stopping');
  assert.throws(() => tester.start(['two']), /already running/);
  finishRelease();
  await tester.cancelAndDrain();
  assert.deepEqual(events, ['one', 'reservation released']);
  const view = await tester.view();
  assert.equal(view.run, null);
  assert.equal(view.error, null);
  assert.deepEqual(view.scores, []);
});

test('auto choice requires exactly comparable evidence, a unique better pass count, no regression and time margin', async t => {
  const filename = await store(t);
  const variants = {
    assigned: { wins: ['hello', 'repair'], time: 100 },
    winner: { wins: ['hello', 'repair', 'refactor'], time: 125 },
    tied: { wins: ['hello', 'repair', 'refactor'], time: 90 },
    slower: { wins: ['hello', 'repair', 'refactor', 'todo'], time: 126 },
    regression: { wins: ['hello', 'refactor', 'todo'], time: 95 },
  };
  const tester = createModelTester({
    storePath: () => filename,
    openModel: async id => model(id),
    execute: async (fixture, selected) => {
      const variant = variants[selected.modelId as keyof typeof variants];
      return outcome(variant.wins.includes(fixture.id), variant.time, nodeTest());
    },
  });
  tester.start(Object.keys(variants));
  await tester.drain();
  const active = (ids: string[]) => ids.map(id => ({ id, fingerprint: 'a-' + id }));
  assert.deepEqual(await tester.pick('assigned', active(['assigned', 'winner', 'slower', 'regression'])), {
    id: 'winner', reason: 'Passed 3 of 4 Coding tasks versus 2 for the assigned model, within the test time margin.',
  });
  assert.equal(await tester.pick('assigned', active(['assigned', 'winner', 'tied'])), null);
  assert.equal(await tester.pick('assigned', [{ id: 'winner', fingerprint: 'changed' }, ...active(['assigned'])]), null);
  assert.equal(await tester.pick('assigned', active(['winner'])), null);
});

test('refuses a substituted or oversized score file instead of publishing it or running models', async t => {
  const filename = await store(t);
  let loads = 0;
  const tester = createModelTester({
    storePath: () => filename,
    openModel: async id => { loads++; return model(id); },
    execute: async () => outcome(),
  });
  await fs.writeFile(filename + '.target', '{}', { mode: 0o600 });
  await fs.symlink(filename + '.target', filename);
  assert.match((await tester.view()).error ?? '', /saved scores/);
  await fs.unlink(filename);
  await fs.writeFile(filename, '0'.repeat(262_145), { mode: 0o600 });
  assert.match((await tester.view()).error ?? '', /saved scores/);
  assert.deepEqual((await tester.view()).scores, []);
  tester.start(['one']);
  await tester.drain();
  assert.equal(loads, 0);
  assert.deepEqual((await tester.view()).scores, []);
});

test('the to-do oracle exercises the requested interactions and rejects a non-working delete button', async t => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { MODEL_TEST_FIXTURES } = await import('./modelTesterFixtures.js');
  const exec = promisify(execFile);
  const run = (file: string) => exec(process.execPath, ['--test', '--test-reporter=tap', file], { env: { PATH: '/usr/bin:/bin' } });
  const directory = path.dirname(await store(t));
  const checks = path.join(directory, 'checks');
  await fs.mkdir(checks);
  const todo = MODEL_TEST_FIXTURES.find(fixture => fixture.id === 'todo')!;
  const checkFile = path.join(checks, 'todo.test.mjs');
  await fs.writeFile(checkFile, todo.hidden['todo.test.mjs']!);
  const html = `<!doctype html><html><body>
    <form><input id="text"><button type="submit">Add</button></form><ul></ul>
    <script>
      document.querySelector('form').addEventListener('submit', e => {
        e.preventDefault();
        const text = document.getElementById('text');
        const item = document.createElement('li');
        const tick = document.createElement('input');
        tick.type = 'checkbox';
        const remove = document.createElement('button');
        remove.textContent = 'Delete';
        remove.addEventListener('click', () => item.remove());
        item.append(tick, text.value, remove);
        document.querySelector('ul').append(item);
        text.value = '';
      });
    </script></body></html>`;
  const index = path.join(directory, 'index.html');
  await fs.writeFile(index, html);
  assert.match((await run(checkFile)).stdout, /# pass 2/);
  await fs.writeFile(index, html.replace("() => item.remove()", "() => {}"));
  await assert.rejects(run(checkFile), (error: { stdout?: string }) =>
    error.stdout?.includes('Deleting the item did not remove it from the list.') === true);

  const listBeforeEntry = html.replace('<form><input', '<form><ul></ul><input')
    .replace('</button></form><ul></ul>', '</button></form>')
    .replace("remove.textContent = 'Delete';", "remove.type = 'button'; remove.textContent = 'Delete';");
  await fs.writeFile(index, listBeforeEntry);
  assert.match((await run(checkFile)).stdout, /# pass 2/);
  const separateForms = html.replace('<form><input',
    '<form><button type="submit">Delete archived entry</button></form><form id="entry"><input')
    .replace("document.querySelector('form').addEventListener", "document.getElementById('entry').addEventListener");
  await fs.writeFile(index, separateForms);
  assert.match((await run(checkFile)).stdout, /# pass 2/);
  await fs.writeFile(index, listBeforeEntry.replace('<button type="submit">Add', '<button>Save'));
  assert.match((await run(checkFile)).stdout, /# pass 2/);

  const keyboardPage = html.replace('<button type="submit">Add</button>', '')
    .replace("document.querySelector('form').addEventListener('submit', e => {",
      "document.getElementById('text').addEventListener('keydown', e => { if (e.key !== 'Enter') return;");
  await fs.writeFile(index, keyboardPage);
  assert.match((await run(checkFile)).stdout, /# pass 2/);

  const losesTick = html.replace("const item = document.createElement('li');",
    "for (const previous of document.querySelectorAll('input[type=checkbox]')) previous.checked = false; const item = document.createElement('li');");
  await fs.writeFile(index, losesTick);
  await assert.rejects(run(checkFile), (error: { stdout?: string }) =>
    error.stdout?.includes('Adding another item lost the first item’s completed state.') === true);
  await fs.writeFile(index, html.replace("() => item.remove()", "() => document.querySelector('ul').replaceChildren()"));
  await assert.rejects(run(checkFile), (error: { stdout?: string }) =>
    error.stdout?.includes('Deleting the first item also removed the other item.') === true);

  for (const accessor of ['e.target.task', 'e.target.elements.task', "e.target.elements.namedItem('task')", 'e.target.elements.text']) {
    const formPage = html.replace('id="text"', 'id="text" name="task"')
      .replace("document.getElementById('text')", accessor);
    await fs.writeFile(index, formPage);
    assert.match((await run(checkFile)).stdout, /# pass 2/);
  }

  // A common accessible alternative to a checkbox toggles a label and styles the item row.
  const labelPage = html.replace("document.createElement('input')", "document.createElement('label')")
    .replace("tick.type = 'checkbox';", "tick.textContent = text.value; tick.onclick = () => item.classList.toggle('completed');")
    .replace('item.append(tick, text.value, remove)', 'item.append(tick, remove)');
  await fs.writeFile(index, labelPage);
  assert.match((await run(checkFile)).stdout, /# pass 2/);
  await fs.writeFile(index, labelPage.replace("item.classList.toggle('completed')", "undefined"));
  await assert.rejects(run(checkFile));
  await fs.writeFile(index, labelPage.replace("toggle('completed')", "toggle('hovered')"));
  await assert.rejects(run(checkFile), (error: { stdout?: string }) =>
    error.stdout?.includes('Ticking the item did not change its state.') === true);

  const rerendered = `<!doctype html><html><body><input id="text"><button id="add">Add</button><ul></ul>
    <script>
      const list = document.querySelector('ul');
      const text = document.getElementById('text');
      const tasks = [];
      function render() {
        list.replaceChildren();
        for (const task of tasks) {
          const row = document.createElement('li');
          row.className = task.completed ? 'completed' : '';
          const actions = document.createElement('div');
          const tick = document.createElement('button');
          tick.textContent = 'Tick';
          tick.onclick = () => { task.completed = !task.completed; render(); };
          const remove = document.createElement('button');
          remove.textContent = 'Delete';
          remove.onclick = () => { tasks.splice(tasks.indexOf(task), 1); render(); };
          actions.append(tick, remove);
          row.append(task.text, actions);
          list.append(row);
        }
      }
      document.getElementById('add').onclick = () => { tasks.push({text: text.value, completed: false}); render(); };
    </script></body></html>`;
  const withUnrelatedToggle = rerendered
    .replace('<body>', '<body><button id="help">Toggle help</button>')
    .replace("const list = document.querySelector('ul');",
      "document.getElementById('help').onclick = event => { event.target.textContent = 'Help open'; }; " +
      "const list = document.querySelector('ul');");
  await fs.writeFile(index, withUnrelatedToggle);
  assert.match((await run(checkFile)).stdout, /# pass 2/);
  const iconAdd = rerendered.replace('id="add">Add', 'id="addTask">↵')
    .replace("getElementById('add')", "getElementById('addTask')");
  await fs.writeFile(index, iconAdd);
  assert.match((await run(checkFile)).stdout, /# pass 2/);
  await fs.writeFile(index, withUnrelatedToggle.replace('task.completed = !task.completed; render();', 'render();'));
  await assert.rejects(run(checkFile), (error: { stdout?: string }) =>
    error.stdout?.includes('Ticking the item did not change its state.') === true);
});

test('the module fixtures preserve real exports and behavior inside the scoring sandbox', async t => {
  const { scoreHidden } = await import('./codingBenchmark/score.js');
  const { COMPLETE_ISOLATION, networkIsolation } = await import('./codingBenchmark/sandbox.js');
  const { MODEL_TEST_FIXTURES } = await import('./modelTesterFixtures.js');
  const repair = MODEL_TEST_FIXTURES.find(f => f.id === 'repair')!;
  const refactor = MODEL_TEST_FIXTURES.find(f => f.id === 'refactor')!;
  const root = path.dirname(await store(t));
  const project = path.join(root, 'project');
  await fs.mkdir(path.join(project, 'src'), {recursive:true});

  // An explicit developer option must not turn off either boundary for these fixtures.
  const refused = await scoreHidden(repair, project, { base: root, allowUnisolatedNetwork: true,
    isolation: { kind: 'none', prefix: () => { throw new Error('Refused before a scorer ran'); } } });
  assert.equal(refused.complete, false);
  assert.match(refused.firstFailure ?? '', /complete isolation/);
  const isolation = await networkIsolation();
  if (!COMPLETE_ISOLATION.has(isolation.kind)) return t.skip('Complete native scoring isolation unavailable');
  const elevated = await scoreHidden({...repair,scoring:{standaloneModule:true,childProcess:true}}, project, { base: root, isolation });
  assert.equal(elevated.complete, false);
  assert.match(elevated.firstFailure ?? '', /without child-process/);

  const globals = "if ([typeof process, typeof require, typeof Buffer, typeof fetch].some(kind => kind !== 'undefined')) throw Error('unexpected host globals');\n";
  const slug = "s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')";
  const clamp = 'Math.min(100, Math.max(0, n))';
  const discount = 'Math.round(cents * (100 - clampPercent(p)) / 100)';
  const tax = 'Math.round(cents * (100 + clampPercent(p)) / 100)';
  const helper = 'const clampPercent = n => ' + clamp + ';';
  const declared = 'function clampPercent(n){ return '+clamp+'; }';
  const operations = 'export function afterDiscount(cents,p){return '+discount+';}export function withTax(cents,p){return '+tax+';}';
  const listed = 'function d(cents,p){return '+discount+';} const t=(cents,p)=>'+tax+'; export {t as withTax, d as afterDiscount};';
  const cases = [
    [repair,'declared','export function slugify(s){return '+slug+';}',3],
    [repair,'listed alias','function normalize(s){return '+slug+';} export {normalize as slugify};',3],
    [repair,'exported const','export const slugify = s => '+slug+';',3],
    [repair,'wrong behavior',"export const slugify = s => s;",0],
    [repair,'missing named export','export default s => '+slug+';',0],
    [repair,'extra named export','export const slugify=s=>'+slug+';export const extra=1;',2],
    [repair,'static import',"import 'node:path';export const slugify=s=>"+slug+';',0],
    [repair,'dynamic import',"const unused=()=>import('node:path');export const slugify=s=>"+slug+';',0],
    [repair,'bounded evaluation', 'for (;;) {}',0],
    [refactor,'one-line declarations',declared+operations,3],
    [refactor,'alias and arrow',helper+listed,3],
    [refactor,'helper binding aliases a function','function limit(n){return '+clamp+';} const clampPercent=limit;'+listed,3],
    [refactor,'exported constants',helper+'export const afterDiscount=(cents,p)=>'+discount+';export const withTax=(cents,p)=>'+tax+';',3],
    [refactor,'extra public helper','export '+declared+operations,1],
    [refactor,'declared helper exported under an alias',declared+operations+'export { clampPercent as normalizePercent };',1],
    [refactor,'another binding exports the same helper',helper+listed+'const normalizePercent=clampPercent;export {normalizePercent};',1],
    [refactor,'an earlier exported function is the helper','function limit(n){return '+clamp+';} const clampPercent=limit;'+listed+'export {limit as normalizePercent};',1],
    [refactor,'unrelated extra callable preserves private-helper credit','function limit(n){return '+clamp+';} const clampPercent=limit;'+listed+'export const other=n=>n;',2],
    [refactor,'unrelated extra export preserves private-helper credit',helper+listed+'export const release=1;',2],
    [refactor,'one function duplicates the formula',helper+listed.replace('100 + clampPercent(p)','100 + Math.min(100,Math.max(0,p))'),2],
    [refactor,'two local helpers','export function afterDiscount(cents,p){'+helper+'return '+discount+';}export function withTax(cents,p){'+helper+'return '+tax+';}',2],
  ] as const;
  for (const [fixture, label, body, passed] of cases) {
    await t.test(fixture.id + ' ' + label, async () => {
      const filename = Object.keys(fixture.start)[0]!;
      const bytes = globals + body;
      await fs.writeFile(path.join(project, filename), bytes);
      const result = await scoreHidden(fixture, project, { base: root, isolation, timeoutMs: 8000 });
      assert.equal(result.complete, true, result.firstFailure ?? 'Incomplete');
      assert.equal(result.total, 3);
      assert.equal(result.passed, passed, result.firstFailure ?? label);
      assert.equal(result.failed, 3 - passed);
      assert.equal(result.sandbox, 'node-permission+' + isolation.kind);
      assert.equal(await fs.readFile(path.join(project, filename), 'utf8'), bytes);
    });
  }
});

test('unknown command or provider custody stops the batch and prevents new work', async t => {
  const filename = await store(t);
  for (const reason of ['error:BUILD_RUN_UNSETTLED', 'provider_unconfirmed']) {
    const opened: string[] = [];
    let reservationReleased = false;
    const tester = createModelTester({
      storePath: () => filename,
      reserve: () => () => { reservationReleased = true; },
      openModel: async id => { opened.push(id); return model(id); },
      execute: async () => {
        const sample = outcome();
        return { ...sample, result: { ...sample.result, final: false, solved: false, stopReason: reason } };
      },
    });
    tester.start(['one', 'two']);
    await tester.drain();
    assert.deepEqual(opened, ['one']);
    assert.equal(reservationReleased, false);
    assert.equal((await tester.view()).scores.length, 0);
    assert.match((await tester.view()).error ?? '', /confirm that its work stopped/);
    assert.throws(() => tester.start(['two']), /confirm that its work stopped/);
    if (reason === 'error:BUILD_RUN_UNSETTLED') {
      await assert.rejects(tester.recoverAfterRuntimeStop(), /confirm that its work stopped/);
      assert.equal(reservationReleased, false);
    } else {
      await tester.recoverAfterRuntimeStop();
      assert.equal(reservationReleased, true);
      assert.equal(tester.needsRecovery(), false);
    }
  }
});

test('an unconfirmed To-do run keeps the saved Hello score through recovery without advancing or replaying work', async t => {
  const filename = await store(t);
  const calls: string[] = [];
  let released = 0;
  const options: ModelTesterOptions = {
    storePath: () => filename,
    reserve: () => () => { released++; },
    openModel: async id => model(id),
    execute: async fixture => {
      calls.push(fixture.id);
      if (fixture.id === 'hello') return outcome();
      assert.equal(fixture.id, 'todo');
      const sample = outcome();
      return {...sample, result: {...sample.result, final: false, solved: false, stopReason: 'provider_unconfirmed'}};
    },
  };
  const tester = createModelTester(options);
  tester.start(['one']);
  await tester.drain();
  const paused = await tester.view();
  assert.equal(paused.run, null);
  assert.match(paused.error ?? '', /could not confirm that its work stopped/);
  assert.deepEqual(paused.scores.map(row => [row.fixtureId, row.passed]), [['hello', true]]);
  assert.equal(released, 0);
  assert.throws(() => tester.start(['one']), /paused for safety/);
  await tester.recoverAfterRuntimeStop();
  assert.equal(released, 1);
  assert.equal((await tester.view()).error, null);
  assert.deepEqual((await createModelTester(options).view()).scores, paused.scores);
  assert.deepEqual(calls, ['hello', 'todo']);
});

test('a To-do command with a missing process identity keeps Recovery held and the previous score intact', async t => {
  const filename = await store(t);
  const released: string[] = [];
  const tester = createModelTester({
    storePath: () => filename,
    reserve: () => () => { released.push('reservation'); },
    openModel: async id => model(id),
    execute: async fixture => {
      if (fixture.id === 'hello') return outcome();
      assert.equal(fixture.id, 'todo');
      const progress = nodeTest({retry: true});
      const sample = outcome(false, 100, progress);
      return {...sample, result: {...sample.result, final: false, stopReason: 'error:BUILD_RUN_UNSETTLED'}};
    },
  });
  tester.start(['one']);
  await tester.drain();
  assert.deepEqual((await tester.view()).scores.map(row => row.fixtureId), ['hello']);
  // The synthetic retry was only claimed. No actual bootstrap process was created.
  await assert.rejects(tester.recoverAfterRuntimeStop(), /BUILD_RUN_BOOTSTRAP_IDENTITY_UNAVAILABLE/);
  assert.ok(tester.needsRecovery());
  assert.deepEqual(released, []);
});
