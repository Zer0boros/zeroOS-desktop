import assert from 'node:assert/strict';
import os from 'node:os';
import { test } from 'node:test';
import { coding, fixture, fs, path, responses, calls, configuredBuildLease } from './codingBuild.fixture.js';
const { buildEditCheckTestHooks, checkCommonJsOrModuleSyntax, whitelistedSyntaxChecks } = await import('./codingAgent.js');

// B5 (Coding side): the Build's after-every-edit check is the syntax/HTML subset of runWhitelistedChecks.
const build = (projectId: string) => coding.createCodingBuildTask({ projectId, prompt: 'Build a synthetic candidate and check it.' });
const resultOf = (turn: number) => JSON.parse(calls[turn].at(-1)!.content).result;

test('a scoped Build checks permission before probing the root TypeScript config', async t => {
  const {repo, project} = await fixture();
  const config = path.join(repo, 'tsconfig.json');
  await fs.writeFile(config, '{}');
  const probe = t.mock.method(fs, 'lstat');
  const task = {worktreePath:repo, evidence:[]};
  await coding.runWhitelistedChecks(task, project, {entries:[], fingerprint:'fixture', review:''}, true,
    async () => {}, undefined, async () => { throw new Error('unapproved config observed'); });
  assert.equal(probe.mock.calls.some(call => call.arguments[0] === config), false);
});

test('a configured Coding lease completes a legacy Build without changing its canonical task shape', async t => {
  const { root, project } = await fixture();
  Object.assign(configuredBuildLease, { enabled: true, opened: 0, released: 0 });
  t.after(() => { configuredBuildLease.enabled = false; });
  responses.push({ action: 'CREATE', path: 'src/role.txt', text: 'role output\n' },
    { action: 'FINAL', summary: 'Ready.' });

  const task = await build(project.id);
  assert.equal(configuredBuildLease.opened, 1, 'the real role selector opened the assigned Coding lease');
  assert.equal(configuredBuildLease.released, 1, 'the assigned lease was released');
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.equal(task.build?.version, 1);
  assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/role.txt'), 'utf8'), 'role output\n');
  const storeFile = path.join(root, 'coding/store.json');
  const bytes = await fs.readFile(storeFile);
  const identity = await fs.stat(storeFile);
  const durable = JSON.parse(bytes.toString()).tasks.find((row: { id: string }) => row.id === task.id);
  assert.equal(durable.status, 'review_ready');
  assert.equal(Object.hasOwn(durable, 'inference'), false);
  assert.deepEqual((await coding.readCodingCaptureStore(root)).tasks.find(row => row.id === task.id), durable);
  assert.deepEqual(await fs.readFile(storeFile), bytes);
  const rereadIdentity = await fs.stat(storeFile);
  assert.deepEqual([rereadIdentity.dev, rereadIdentity.ino], [identity.dev, identity.ino]);
});

test('B5 wired: a syntax error is reported right after the CREATE, fixed by the next step, then FINAL passes', async () => {
  const f = await fixture();
  responses.push({ action: 'CREATE', path: 'src/bad.js', text: 'const bad = ;\n' }, { action: 'WRITE', path: 'src/bad.js', text: 'const bad = 1;\n' }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  const first = resultOf(1).checks;
  assert.equal(first.code, 'BUILD_EDIT_CHECKS_FAILED');
  assert.deepEqual(first.failures.map((e: { label: string }) => e.label), ['Node syntax · src/bad.js']);
  for (const e of first.failures) assert.ok(!e.detail.includes(task.worktreePath!) && !e.detail.includes(f.repo), 'no local paths');
  assert.deepEqual(resultOf(2).checks, { passed: true });
  assert.deepEqual(task.build!.steps.map(s => [s.action, s.outcome]), [['CREATE', 'confirmed'], ['WRITE', 'confirmed'], ['FINAL', 'confirmed']]);
  // The quick check never wrote task evidence; the FINAL checks did, once.
  assert.equal(task.evidence.filter(e => e.label === 'Candidate whitespace').length, 1);
  assert.ok(task.evidence.some(e => e.label === 'Secret scan'));
});

test('B5 wired: HTML inline script failures come from the same HTML static checks', async () => {
  const f = await fixture();
  responses.push({ action: 'CREATE', path: 'src/index.html', text: '<!doctype html>\n<script>let = ;</script>\n' },
    { action: 'WRITE', path: 'src/index.html', text: '<!doctype html>\n<script>let ok = 1;</script>\n' }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  const first = resultOf(1).checks;
  assert.equal(first.code, 'BUILD_EDIT_CHECKS_FAILED');
  assert.ok(first.failures.some((e: { label: string }) => e.label.startsWith('HTML script syntax · src/index.html')), JSON.stringify(first));
  assert.deepEqual(resultOf(2).checks, { passed: true });
  assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/index.html'), 'utf8'), '<!doctype html>\n<script>let ok = 1;</script>\n');
});

// CR REVIEW-B5-B19-AF019618 MED-1: the edit check is feedback only, also through the real Coding path.
test('CR MED-1: READ, no-op EDIT, WRITE, FINAL ends review_ready with every step confirmed', async () => {
  const f = await fixture();
  responses.push({ action: 'READ', path: 'src/base.txt' }, { action: 'EDIT', path: 'src/base.txt', search: 'base', replace: 'base' },
    { action: 'WRITE', path: 'src/ok.js', text: 'const ok = 1;\n' }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.deepEqual(task.build!.steps.map(s => [s.action, s.outcome]), [['READ', 'confirmed'], ['EDIT', 'confirmed'], ['WRITE', 'confirmed'], ['FINAL', 'confirmed']]);
  assert.deepEqual(resultOf(2).checks, { passed: true }, 'an empty candidate has nothing to check');
  assert.deepEqual(resultOf(3).checks, { passed: true });
});

test('CR MED-1: a revert to base (empty candidate mid-run) keeps the Build going', async () => {
  const f = await fixture();
  responses.push({ action: 'READ', path: 'src/base.txt' }, { action: 'EDIT', path: 'src/base.txt', search: 'base', replace: 'changed' },
    { action: 'WRITE', path: 'src/base.txt', text: 'base\n' }, { action: 'WRITE', path: 'src/ok.js', text: 'const ok = 1;\n' }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.deepEqual(task.build!.steps.map(s => s.outcome), ['confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed']);
  assert.deepEqual(resultOf(3).checks, { passed: true });
  assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/base.txt'), 'utf8'), 'base\n');
});

for (const stage of ['capture', 'inspect', 'confirm'] as const) test(`CR MED-1: a fault in checkEdit ${stage} is BUILD_EDIT_CHECKS_UNAVAILABLE; the step is confirmed and the Build ends review_ready`, async () => {
  const f = await fixture();
  responses.push({ action: 'CREATE', path: 'src/a.js', text: 'const a = 1;\n' }, { action: 'FINAL', summary: 'Ready.' });
  let faults = 0;
  buildEditCheckTestHooks.fault = s => { if (s === stage) { faults++; throw new Error(`injected ${stage} fault at /private/host/path`); } };
  try {
    const task = await build(f.project.id);
    assert.equal(faults, 1);
    assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
    assert.deepEqual(task.build!.steps.map(s => [s.action, s.outcome]), [['CREATE', 'confirmed'], ['FINAL', 'confirmed']]);
    assert.equal(resultOf(1).checks.code, 'BUILD_EDIT_CHECKS_UNAVAILABLE');
    assert.ok(!JSON.stringify(calls).includes('injected'), 'no raw error text reaches the model');
  } finally { delete buildEditCheckTestHooks.fault; }
});

// The captured Model Tester defect, reduced: an ES-module test with a stray `}` in a folder without a package type.
// On pinned Node 24.19.0 `node --check` exits 0 for it, while `node --test` fails at line 12.
const STRAY_BRACE_MODULE = "import assert from 'node:assert/strict';\nimport test from 'node:test';\n\nconst TodoLogic = (() => {\n"
  + '  let todos = [];\n  function addTodo(text) {\n    todos.push(text);\n  }\n    return true;\n  }\n\n'
  + '  function tickTodo(id) {\n    return id;\n  }\n  return { addTodo, tickTodo };\n})();\n\n'
  + "test('adds', () => assert.equal(TodoLogic.addTodo('a'), undefined));\n";
const ESM = "import assert from 'node:assert/strict';\nexport const x = 1;\nassert.equal(x, 1);\n";
const CJS = "const p = require('node:path');\nmodule.exports = p.sep;\n";
const SLOPPY_CJS = 'with (Math) { max(1, 2); }\nmodule.exports = 1;\n';

async function syntaxEvidence(files: Record<string, string>, signal?: AbortSignal) {
  const worktree = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-node-syntax-'));
  try {
    for (const [rel, text] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(worktree, rel)), { recursive: true });
      await fs.writeFile(path.join(worktree, rel), text);
    }
    const entries = Object.entries(files).map(([rel, text]) => ({ path: rel, before: null, after: { mode: '100644', text } }));
    return await whitelistedSyntaxChecks({ version: 1, allowedRoots: [] } as never, { entries, fingerprint: 'fixture', review: '' } as never,
      worktree, async () => {}, signal);
  } finally { await fs.rm(worktree, { recursive: true, force: true }); }
}
const scripts = (files: Record<string, string>) => Object.keys(files).filter(rel => /\.[cm]?js$/.test(rel));

test('an untyped .js ES module with a syntax error fails the Node syntax check', async () => {
  const [evidence, ...rest] = await syntaxEvidence({ 'app/test-todo.test.js': STRAY_BRACE_MODULE });
  assert.equal(rest.length, 0);
  assert.equal(evidence.label, 'Node syntax · app/test-todo.test.js');
  assert.equal(evidence.ok, false);
  assert.match(evidence.detail, /app\/test-todo\.test\.js:12\b/);
  assert.match(evidence.detail, /SyntaxError: Unexpected token 'function'/);
});

test('valid untyped CommonJS and ES modules, .mjs/.cjs and package types keep passing', async () => {
  const files = {
    'a/cjs.js': CJS, 'a/esm.js': ESM, 'a/sloppy.js': SLOPPY_CJS, 'a/await.js': 'const v = await Promise.resolve(1);\nexport default v;\n',
    'a/meta.js': 'export const here = import.meta.url;\n', 'a/bin.js': '#!/usr/bin/env node\nimport assert from "node:assert";\nassert.ok(1);\n',
    'a/x.mjs': ESM, 'a/x.cjs': CJS,
    'm/package.json': '{"type":"module"}\n', 'm/lib/esm.js': ESM,
    'c/package.json': '{"type":"commonjs"}\n', 'c/sloppy.js': SLOPPY_CJS,
  };
  const evidence = await syntaxEvidence(files);
  assert.deepEqual(evidence.map(e => [e.label, e.ok]), scripts(files).map(rel => [`Node syntax · ${rel}`, true]), JSON.stringify(evidence));
});

test('module syntax in the wrong explicit module type, and malformed CommonJS, still fail', async () => {
  const files = {
    'w/esm.cjs': ESM, 'w/sloppy.mjs': SLOPPY_CJS,
    'c/package.json': '{"type":"commonjs"}\n', 'c/esm.js': ESM,
    'm/package.json': '{"type":"module"}\n', 'm/sloppy.js': SLOPPY_CJS,
    'u/bad.js': 'const bad = ;\n',
  };
  const evidence = await syntaxEvidence(files);
  assert.deepEqual(evidence.map(e => [e.label, e.ok]), scripts(files).map(rel => [`Node syntax · ${rel}`, false]), JSON.stringify(evidence));
  for (const e of evidence) assert.match(e.detail, /SyntaxError/);
});

test('the CommonJS-or-module check compiles only the captured bytes and reports the ES module line', async () => {
  for (const text of [CJS, ESM, SLOPPY_CJS]) await checkCommonJsOrModuleSyntax(text, 'a.js');
  await assert.rejects(checkCommonJsOrModuleSyntax(STRAY_BRACE_MODULE, 'app/t.js'), (error: Error) =>
    /app\/t\.js:12\b/.test(error.message) && /SyntaxError: Unexpected token 'function'/.test(error.message)
      && !error.message.includes('[stdin]') && !/^\s+at /m.test(error.message));
  // Compile-only: neither a CommonJS nor an ES module top-level effect runs.
  const marker = path.join(os.tmpdir(), `zeroos-syntax-never-ran-${process.pid}`);
  await checkCommonJsOrModuleSyntax(`require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\n`, 'x.js');
  await checkCommonJsOrModuleSyntax(`import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, 'ran');\n`, 'y.js');
  await assert.rejects(fs.access(marker), { code: 'ENOENT' });
});

test('a cancelled Node syntax check rejects instead of reporting a result', async () => {
  await assert.rejects(syntaxEvidence({ 'a/esm.js': ESM }, AbortSignal.abort()), { name: 'AbortError' });
  await assert.rejects(checkCommonJsOrModuleSyntax(ESM, 'a.js', AbortSignal.abort()), { name: 'AbortError' });
});
