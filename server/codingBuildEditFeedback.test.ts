import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BUILD_EDIT_FEEDBACK, BUILD_READ_MAX_LINE, decodeBuildAction, editMatchRefusal, newBuildProgressWithPlan, runBuildLoop, type BuildProgress } from './codingBuild.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';

// B5 (check after every edit) and B19 (useful EDIT failures, re-read rule, READ line range, fallback note).
type Step = Record<string, unknown> | ((root: string) => Promise<Record<string, unknown>>);
type Checks = { failures: { label: string; detail: string }[] };
async function loop(actions: Step[], extra: { setup?: (root: string) => Promise<void>; checkEdit?: (s: AbortSignal, c: () => Promise<void>, paths: string[]) => Promise<Checks>;
  checkFinal?: (s: AbortSignal, c: () => Promise<void>) => Promise<Checks & { repairable: boolean }>; signal?: AbortSignal;
  onStepBoundary?: Parameters<typeof runBuildLoop>[0]['onStepBoundary']; prompt?: string; freshScaffold?: boolean; readDraftDiff?: () => Promise<unknown> } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build-b5b19-')));
  await fs.mkdir(path.join(root, 'app')); await extra.setup?.(root);
  const saved: BuildProgress[] = []; const calls: AIRuntimeMessage[][] = [];
  const provider = { id: 'local-mlx', status: () => ({ loaded: true, state: 'ready', model: 'fixture', runtime: 'fixture' }),
    countCallerTokens: async (messages: AIRuntimeMessage[]) => ({ promptTokens: Buffer.byteLength(JSON.stringify(messages)), contextWindowTokens: 131072 }),
    generateCaller: async (messages: AIRuntimeMessage[], _s: unknown, _signal: AbortSignal, hooks: { inspectWire: (w: string) => void; beforeDispatch: () => Promise<void> }) => {
      calls.push(structuredClone(messages)); hooks.inspectWire(JSON.stringify({ messages })); await hooks.beforeDispatch();
      const next = actions.shift()!; const action = typeof next === 'function' ? await next(root) : next;
      return { text: JSON.stringify({ kind: 'zeroos.build-action', version: 1, ...action }), provider: 'local-mlx', model: 'fixture', runtime: 'fixture', mode: 'coding', callerResponseFormat: 'json-object' };
    } } as unknown as ModelProvider;
  let error: unknown;
  try {
    await runBuildLoop({ progress: newBuildProgressWithPlan(), worktree: root, roots: ['app'], prompt: extra.prompt ?? 'task', allowed: rel => rel === 'app' || rel.startsWith('app/'),
      checkpoint: async () => {}, signal: extra.signal ?? new AbortController().signal, persist: async p => { saved.push(p); }, provider, unconfirmed: () => {}, modelSeen: async () => {},
      freshScaffold: extra.freshScaffold, readDraftDiff: extra.readDraftDiff, onStepBoundary: extra.onStepBoundary,
      ...(extra.checkEdit ? { checkEdit: extra.checkEdit } : {}), ...(extra.checkFinal ? { checkFinal: extra.checkFinal } : {}) });
  } catch (e) { error = e; }
  const last = calls.at(-1) ?? [];
  const results = last.slice(2).filter(m => m.role === 'user').map(m => JSON.parse(m.content as string));
  const steps = saved.at(-1)!.steps;
  return { root, saved, calls, results, steps, error, read: (rel: string) => fs.readFile(path.join(root, rel), 'utf8'), cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}
const existing = (rel: string, text: string) => async (root: string) => { await fs.writeFile(path.join(root, rel), text); };
const FINAL = { action: 'FINAL', summary: 'done' };

test('a targeted HTML edit preserves the same words in the tab title', async () => {
  const file = 'app/index.html';
  const before = '<title>Hello World</title>\n<h1>Hello World</h1>\n';
  const after = '<title>Hello World</title>\n<h1>Bonjour</h1>\n';
  const f = await loop([
    { action: 'READ', path: file },
    { action: 'EDIT', path: file, search: 'Hello World', replace: 'Bonjour' },
    { action: 'EDIT', path: file, search: '<h1>Hello World</h1>', replace: '<h1>Bonjour</h1>' },
    FINAL,
  ], { setup: existing(file, before) });
  try {
    assert.equal(f.error, undefined);
    assert.deepEqual(f.steps.map(step => step.outcome), ['confirmed', 'refused', 'confirmed', 'confirmed']);
    assert.equal(await f.read(file), after);
    assert.deepEqual(f.results[1].result.uniqueSpans, ['<title>Hello World</title>', '<h1>Hello World</h1>']);
    assert.deepEqual(f.results[1].result.editOptions[1], {search:'<h1>Hello World</h1>',replace:'<h1>Bonjour</h1>'});
    assert.doesNotMatch(JSON.stringify(f.steps[1]), /Hello World|<h1>/);
  } finally { await f.cleanup(); }
});

test('follow-up edits distinguish a requested target from matching text elsewhere', async () => {
  const readDraftDiff = async () => ({ diff: '', truncated: false });
  for (const options of [{ readDraftDiff }, { freshScaffold: true, readDraftDiff }, {}]) {
    const f = await loop([FINAL], options);
    try {
      assert.equal(f.error, undefined);
      const system = f.calls[0][0].content;
      const compareChanges = !!options.readDraftDiff && !options.freshScaffold;
      assert.equal(system.includes('matching text elsewhere'), compareChanges);
      assert.equal(system.includes('DRAFT_DIFF to check your changes this turn'), compareChanges);
    } finally { await f.cleanup(); }
  }
});

// ---- B19 ----
test('B19 re-read rule: EDIT on an existing file not READ in this run is a normal refused step; READ then EDIT works', async () => {
  const f = await loop([{ action: 'EDIT', path: 'app/a.js', search: 'one', replace: 'two' }, { action: 'READ', path: 'app/a.js' },
    { action: 'EDIT', path: 'app/a.js', search: 'one', replace: 'two' }, FINAL], { setup: existing('app/a.js', 'const one = 1;\n') });
  try {
    assert.equal(f.error, undefined);
    assert.deepEqual(f.steps.map(s => [s.action, s.outcome]), [['EDIT', 'refused'], ['READ', 'confirmed'], ['EDIT', 'confirmed'], ['FINAL', 'confirmed']]);
    assert.match(f.steps[0].summary, /^BUILD_EDIT_REREAD_REQUIRED: READ app\/a\.js first/);
    assert.equal(f.results[0].result.code, 'BUILD_EDIT_REREAD_REQUIRED');
    assert.equal(await f.read('app/a.js'), 'const two = 1;\n');
  } finally { await f.cleanup(); }
});

test('B19 re-read rule: the model\'s own confirmed writes count as seen; an outside change needs a fresh READ', async () => {
  const f = await loop([{ action: 'CREATE', path: 'app/b.js', text: 'let x = 1;\n' }, { action: 'EDIT', path: 'app/b.js', search: 'x = 1', replace: 'x = 2' },
    { action: 'EDIT', path: 'app/b.js', search: 'x = 2', replace: 'x = 3' },
    async root => { await new Promise(r => setTimeout(r, 15)); await fs.writeFile(path.join(root, 'app/b.js'), 'let x = 3; // changed outside\n'); return { action: 'EDIT', path: 'app/b.js', search: 'x = 3', replace: 'x = 4' }; },
    { action: 'READ', path: 'app/b.js', startLine: 1, endLine: 1 }, { action: 'EDIT', path: 'app/b.js', search: 'x = 3', replace: 'x = 4' }, FINAL]);
  try {
    assert.equal(f.error, undefined);
    assert.deepEqual(f.steps.map(s => [s.action, s.outcome]), [['CREATE', 'confirmed'], ['EDIT', 'confirmed'], ['EDIT', 'confirmed'], ['EDIT', 'refused'], ['READ', 'confirmed'], ['EDIT', 'confirmed'], ['FINAL', 'confirmed']]);
    assert.equal(f.results[3].result.code, 'BUILD_EDIT_REREAD_REQUIRED');
    assert.equal(await f.read('app/b.js'), 'let x = 4; // changed outside\n');
  } finally { await f.cleanup(); }
});

test('B19 READ line range: 1-based inclusive lines with their position; out of range is refused', async () => {
  const text = 'l1\nl2\nl3\nl4\n';
  const f = await loop([{ action: 'READ', path: 'app/c.txt', startLine: 2, endLine: 3 }, { action: 'READ', path: 'app/c.txt', startLine: 4 },
    { action: 'READ', path: 'app/c.txt', endLine: 99 }, { action: 'READ', path: 'app/c.txt', startLine: 9 }, { action: 'READ', path: 'app/c.txt' }, FINAL],
  { setup: existing('app/c.txt', text) });
  try {
    assert.equal(f.error, undefined);
    assert.deepEqual(f.results[0].result, { startLine: 2, endLine: 3, totalLines: 4, text: 'l2\nl3\n' });
    assert.deepEqual(f.results[1].result, { startLine: 4, endLine: 4, totalLines: 4, text: 'l4\n' });
    assert.deepEqual(f.results[2].result, { startLine: 1, endLine: 4, totalLines: 4, text });
    assert.deepEqual([f.steps[3].outcome, f.results[3].result.code], ['refused', 'BUILD_READ_RANGE']);
    assert.equal(f.results[4].result, text, 'a plain READ is unchanged');
  } finally { await f.cleanup(); }
  const read = (extra: Record<string, unknown>) => JSON.stringify({ kind: 'zeroos.build-action', version: 1, action: 'READ', path: 'app/c.txt', ...extra });
  assert.deepEqual(decodeBuildAction(read({ startLine: 1, endLine: BUILD_READ_MAX_LINE })), JSON.parse(read({ startLine: 1, endLine: BUILD_READ_MAX_LINE })));
  for (const bad of [{ startLine: 0 }, { endLine: BUILD_READ_MAX_LINE + 1 }, { startLine: 1.5 }, { startLine: '2' }, { startLine: 3, endLine: 2 }, { lines: [1, 2] }])
    assert.throws(() => decodeBuildAction(read(bad)), JSON.stringify(bad));
  assert.throws(() => decodeBuildAction(JSON.stringify({ kind: 'zeroos.build-action', version: 1, action: 'LIST', path: 'app', startLine: 1 })), 'LIST takes no range');
});

test('B19 EDIT not found: nearest lines with numbers go to the model; the persisted summary has numbers only', async () => {
  const text = 'const a = 1;\nfunction total(items) {\n  return items.reduce((s, i) => s + i.price, 0);\n}\nconst token = "s3cr3t-value";\n';
  const f = await loop([{ action: 'READ', path: 'app/d.js' }, { action: 'EDIT', path: 'app/d.js', search: '  return items.reduce((sum, i) => sum + i.price, 0);', replace: 'x' }, FINAL],
    { setup: existing('app/d.js', text) });
  try {
    assert.equal(f.error, undefined);
    const r = f.results[1].result;
    assert.equal(r.code, 'BUILD_EDIT_MATCH_NOT_UNIQUE');
    assert.equal(r.found, false);
    assert.deepEqual(r.nearest[0], { line: 3, text: '  return items.reduce((s, i) => s + i.price, 0);' });
    assert.ok(r.nearest.length <= 3);
    assert.equal(r.totalLines, 5);
    assert.match(f.steps[1].summary, /^BUILD_EDIT_MATCH_NOT_UNIQUE: search text not found; nearest lines 3\b/);
    for (const s of f.saved) for (const step of s.steps) assert.ok(!step.summary.includes('reduce') && !step.summary.includes('s3cr3t'), 'no file text persisted');
    assert.equal(await f.read('app/d.js'), text);
  } finally { await f.cleanup(); }
});

test('B19 EDIT ambiguous: how many places and which lines', () => {
  const r = editMatchRefusal('x = 1;\ny = 2;\nx = 1;\nx = 1;\n', 'x = 1;');
  assert.equal(r.message, 'BUILD_EDIT_MATCH_NOT_UNIQUE');
  assert.deepEqual(r.feedback, { matches: 3, lines: [1, 3, 4] });
  assert.match(r.detail!, /matches 3 places \(lines 1, 3, 4\)/);
  const many = editMatchRefusal('a\n'.repeat(50), 'a');
  assert.deepEqual(many.feedback, { matches: 50, lines: [1, 2, 3, 4, 5] });
  assert.match(many.detail!, /lines 1, 2, 3, 4, 5, …/);
  // Absent and nothing similar: no invented lines. Long lines are clipped.
  assert.deepEqual(editMatchRefusal('alpha\nbeta\n', 'zzzzqqqq').feedback, { found: false, nearest: [], totalLines: 2 });
  const long = editMatchRefusal('x'.repeat(1000) + 'y\n', 'x'.repeat(999) + 'z');
  assert.ok([...(long.feedback!.nearest as { text: string }[])[0].text].length <= 160);
});

test('B19 whitespace-tolerant fallback says so in the result and the step summary; an exact match does not', async () => {
  const f = await loop([{ action: 'WRITE', path: 'app/e.js', text: 'let x = 1;  \nlet y = 2;\n' },
    { action: 'EDIT', path: 'app/e.js', search: 'let x = 1;  \nlet y', replace: 'let x = 10;\nlet y' },
    { action: 'EDIT', path: 'app/e.js', search: 'let y = 2;', replace: 'let y = 20;' }, FINAL]);
  try {
    assert.equal(f.error, undefined);
    assert.equal(f.results[1].result.matchedIgnoringTrailingWhitespace, true);
    assert.equal(f.steps[1].summary, 'EDIT confirmed (matched ignoring trailing whitespace).');
    assert.equal(Object.hasOwn(f.results[2].result, 'matchedIgnoringTrailingWhitespace'), false);
    assert.equal(f.steps[2].summary, 'EDIT confirmed.');
    assert.equal(await f.read('app/e.js'), 'let x = 10;\nlet y = 20;\n');
  } finally { await f.cleanup(); }
});

// ---- B5 ----
test('B5: the cheap checks run after every confirmed CREATE/WRITE/EDIT, as feedback only', async () => {
  const seen: string[][] = [];
  let rootSeen = '';
  const checkEdit = async (_s: AbortSignal, c: () => Promise<void>, paths: string[]) => { await c(); seen.push(paths);
    return { failures: (await fs.readFile(path.join(rootSeen, paths[0]), 'utf8')).includes('const = ;') ? [{ label: 'Node syntax · app/bad.js', detail: 'SyntaxError: Unexpected token at /tmp/x/app/bad.js:1' }] : [] }; };
  const f = await loop([async root => { rootSeen = root; return { action: 'CREATE', path: 'app/ok.js', text: 'ok;\n' }; }, { action: 'CREATE', path: 'app/bad.js', text: 'const = ;\n' },
    { action: 'READ', path: 'app/ok.js' }, { action: 'LIST', path: 'app' }, { action: 'EDIT', path: 'app/bad.js', search: 'nope', replace: 'x' },
    { action: 'WRITE', path: 'app/bad.js', text: 'const ok = 1;\n' }, FINAL], { checkEdit });
  try {
    assert.equal(f.error, undefined);
    assert.deepEqual(seen, [['app/ok.js'], ['app/bad.js'], ['app/bad.js']], 'not after READ, LIST or a refused EDIT');
    assert.deepEqual(f.results[0].result.checks, { passed: true });
    assert.equal(f.results[0].result.bytes, 4, 'the step result is kept');
    assert.deepEqual(f.results[1].result.checks.code, 'BUILD_EDIT_CHECKS_FAILED');
    assert.equal(f.results[1].result.checks.failures[0].label, 'Node syntax · app/bad.js');
    assert.equal(f.results[1].result.checks.failures[0].detail, 'SyntaxError: Unexpected token at bad.js:1');
    assert.equal(typeof f.results[2].result, 'string', 'READ result unchanged');
    assert.equal(Object.hasOwn(f.results[4].result, 'checks'), false, 'refused EDIT has no checks');
    assert.deepEqual(f.results[5].result.checks, { passed: true });
    assert.deepEqual(f.steps.map(s => s.outcome), ['confirmed', 'confirmed', 'confirmed', 'confirmed', 'refused', 'confirmed', 'confirmed'], 'a failed check never refuses the step');
  } finally { await f.cleanup(); }
});

test('B5: failures are bounded and project-relative; without checkEdit the result is unchanged', async () => {
  const checkEdit = async (_s: AbortSignal, _c: () => Promise<void>, _p: string[]) => ({ failures: Array.from({ length: 20 }, (_, i) => ({ label: 'L'.repeat(300) + i, detail: 'at ROOT/app/x.js ' + 'd'.repeat(1000) })) });
  let rootSeen = '';
  const f = await loop([async root => { rootSeen = root; return { action: 'CREATE', path: 'app/x.js', text: 'x;\n' }; }, FINAL],
    { checkEdit: async (s, c, p) => ({ failures: (await checkEdit(s, c, p)).failures.map(e => ({ ...e, detail: e.detail.replace('ROOT', rootSeen) })) }) });
  try {
    const checks = f.results[0].result.checks;
    assert.equal(checks.failures.length, 12);
    for (const e of checks.failures) { assert.ok([...e.label].length <= 200 && [...e.detail].length <= 800); assert.ok(!e.detail.includes(rootSeen)); assert.match(e.detail, /^at app\/x\.js /); }
  } finally { await f.cleanup(); }
  const g = await loop([{ action: 'CREATE', path: 'app/x.js', text: 'x;\n' }, FINAL]);
  try { assert.deepEqual(g.results[0].result, { bytes: 3 }); } finally { await g.cleanup(); }
});

test('B5: after a refused FINAL the existing full re-check takes over (one hook, no second checker)', async () => {
  const edits: string[][] = []; let finals = 0;
  const checkEdit = async (_s: AbortSignal, _c: () => Promise<void>, paths: string[]) => { edits.push(paths); return { failures: [] }; };
  const checkFinal = async () => { finals++; return finals === 1 ? { failures: [{ label: 'Node syntax · app/y.js', detail: 'SyntaxError' }], repairable: true } : { failures: [], repairable: true }; };
  const f = await loop([{ action: 'CREATE', path: 'app/y.js', text: 'y;\n' }, FINAL, { action: 'WRITE', path: 'app/y.js', text: 'y = 1;\n' }, FINAL], { checkEdit, checkFinal });
  try {
    assert.equal(f.error, undefined);
    assert.deepEqual(edits, [['app/y.js']], 'checkEdit only before the refused FINAL');
    assert.deepEqual(f.results[0].result.checks, { passed: true });
    assert.equal(Object.hasOwn(f.results[2].result, 'checks'), false);
    assert.deepEqual(f.results[2].result.finalChecks, { passed: true, next: 'All final checks pass now. Send FINAL.' });
    assert.equal(finals, 3, 'refused FINAL, re-check after WRITE, confirmed FINAL');
  } finally { await f.cleanup(); }
});

// ---- CR REVIEW-B5-B19-AF019618 ----
test('CR MED-1: a checkEdit that throws is BUILD_EDIT_CHECKS_UNAVAILABLE feedback; the step stays confirmed and saved', async () => {
  let n = 0;
  const checkEdit = async () => { if (n++ === 0) throw new Error('/secret/host/path exploded'); return { failures: [] }; };
  const f = await loop([{ action: 'CREATE', path: 'app/a.js', text: 'a;\n' }, { action: 'CREATE', path: 'app/b.js', text: 'b;\n' }, FINAL], { checkEdit });
  try {
    assert.equal(f.error, undefined);
    assert.deepEqual(f.steps.map(s => [s.action, s.outcome]), [['CREATE', 'confirmed'], ['CREATE', 'confirmed'], ['FINAL', 'confirmed']]);
    assert.equal(f.results[0].result.checks.code, 'BUILD_EDIT_CHECKS_UNAVAILABLE');
    assert.ok(!JSON.stringify(f.results[0]).includes('exploded') && !JSON.stringify(f.saved).includes('exploded'), 'no raw error text');
    assert.deepEqual(f.results[1].result.checks, { passed: true });
    assert.equal(await f.read('app/a.js'), 'a;\n');
  } finally { await f.cleanup(); }
});

test('CR MED-1: an abort during checkEdit still stops the run', async () => {
  const ac = new AbortController();
  const checkEdit = async (s: AbortSignal) => { ac.abort(); await new Promise(r => setTimeout(r, 0)); s.throwIfAborted(); throw new Error('aborted?'); };
  const f = await loop([{ action: 'CREATE', path: 'app/a.js', text: 'a;\n' }, FINAL, FINAL], { checkEdit, signal: ac.signal });
  try {
    assert.ok(f.error, 'the run stopped');
    assert.ok(!f.steps.some(s => s.action === 'FINAL'), 'no further step ran');
    assert.equal(f.saved.at(-1)!.stopReason, 'cancelled');
  } finally { await f.cleanup(); }
});

test('CR MED-2: nearest-line scoring is bounded: a 64 KiB file and a 64 KiB absent search finish fast', () => {
  const file = Array.from({ length: 21000 }, (_, i) => 'v' + (i % 97) + '=' + i).join('\n').slice(0, 64 * 1024);
  const searches = ['q'.repeat(64 * 1024), Array.from({ length: 8000 }, (_, i) => 'w' + i + 'zz').join('\n').slice(0, 64 * 1024),
    ('v1=1 x').repeat(11000).slice(0, 64 * 1024)];
  for (const search of searches) {
    const started = performance.now();
    const refusal = editMatchRefusal(file, search);
    const ms = performance.now() - started;
    assert.ok(ms < 1000, `${ms.toFixed(0)} ms`);
    const fb = (refusal as unknown as { feedback: { nearest: { text: string }[] } }).feedback;
    assert.ok(fb.nearest.length <= BUILD_EDIT_FEEDBACK.nearest && fb.nearest.every(l => [...l.text].length <= BUILD_EDIT_FEEDBACK.lineChars));
  }
  // Still useful: a near-miss line is found, and lines past compareLines are not scored.
  const near = (editMatchRefusal('alpha\nconst total = price * count;\nomega\n', 'const total = price * qty;') as unknown as { feedback: { nearest: { line: number }[] } }).feedback;
  assert.deepEqual(near.nearest.map(l => l.line), [2]);
  const far = Array.from({ length: BUILD_EDIT_FEEDBACK.compareLines + 10 }, (_, i) => 'x' + i).concat(['const total = price * count;']).join('\n');
  assert.deepEqual((editMatchRefusal(far, 'const total = price * qty;') as unknown as { feedback: { nearest: unknown[] } }).feedback.nearest, []);
});

test('a no-op EDIT confirms without a write, then an actual text edit can finish after checking the diff', async () => {
  const file = 'app/example.txt';
  const diff = {diff:'-old\n+new\n', truncated:false};
  let checks = 0;
  const sentinel = new Date('2001-01-01T00:00:00.000Z');
  const f = await loop([
    {action:'READ',path:file}, {action:'EDIT',path:file,search:'old',replace:'old'},
    async root => {
      assert.equal((await fs.stat(path.join(root,file))).mtimeMs, sentinel.getTime());
      return {action:'EDIT',path:file,search:'old',replace:'new'};
    }, {action:'DRAFT_DIFF'}, FINAL
  ], {setup:async root => {
    await existing(file,'old\n')(root);
    await fs.utimes(path.join(root,file),sentinel,sentinel);
  },checkEdit:async()=>{ checks++; return {failures:[]}; },readDraftDiff:async()=>diff});
  try {
    assert.equal(f.error, undefined);
    assert.equal(f.steps[1].outcome, 'confirmed');
    assert.equal(f.results[1].result.unchanged, true);
    assert.deepEqual(f.results[1].result.checks, {passed:true});
    assert.equal(checks,2);
    assert.equal(await f.read(file),'new\n');
    assert.match(f.results.at(-2).next,/DRAFT_DIFF/);
    assert.deepEqual(f.results.at(-1).result,diff);
    assert.doesNotMatch(f.results.at(-1).next,/report tests not run/i);
    assert.match(f.results.at(-1).next,/FINAL/);
    assert.match(f.results.at(-1).next,/RUN/);
  } finally { await f.cleanup(); }
});

test('no finish hint for a missing, incomplete or code diff', async () => {
  for (const [file, diff] of [
    ['app/a.txt',{diff:'',truncated:false}],
    ['app/a.txt',{diff:'unavailable',truncated:true}],
    ['app/a.js',{diff:'+1',truncated:false}],
  ] as const) {
    const f=await loop([{action:'WRITE',path:file,text:'1'}, {action:'DRAFT_DIFF'}, FINAL],
      {setup:existing(file,'0'),readDraftDiff:async()=>diff});
    try {
      assert.equal(f.error,undefined);
      assert.equal(f.steps[0].outcome, 'confirmed');
      assert.equal(f.results.at(-1).next,undefined);
    } finally {await f.cleanup();}
  }
});

test('a partial READ cannot justify truncating an existing page with WRITE, even after a targeted EDIT', async () => {
  const file='app/index.html';
  const page='<!doctype html>\n<title>Garden</title>\n<h1>Garden</h1>\n';
  const partial={action:'READ',path:file,startLine:1,endLine:1};
  const write={action:'WRITE',path:file,text:'<!doctype html>\n'};
  const f=await loop([partial,write,
    {action:'EDIT',path:file,search:'<h1>Garden</h1>',replace:'<h1>Shade</h1>'},write,FINAL],
    {setup:existing(file,page)});
  try {
    assert.ifError(f.error);
    assert.deepEqual(f.steps.map(s=>s.outcome),['confirmed','refused','confirmed','refused','confirmed']);
    assert.match(f.steps[1].summary,/BUILD_WRITE_FULL_READ_REQUIRED/);
    assert.equal(await f.read(file),page.replace('<h1>Garden','<h1>Shade'));
  } finally { await f.cleanup(); }
});

test('a failed read range grants no EDIT and a complete read restores a deliberate replacement',async()=>{
  const file='app/page.txt';
  const f=await loop([
    {action:'READ',path:file,startLine:10}, {action:'EDIT',path:file,search:'one',replace:'wrong'},
    {action:'READ',path:file,endLine:1}, {action:'READ',path:file},
    {action:'WRITE',path:file,text:'replacement\n'},FINAL
  ],{setup:existing(file,'one\ntwo\n')});
  try {
    assert.ifError(f.error);
    assert.deepEqual(f.steps.map(s=>s.outcome),['refused','refused','confirmed','confirmed','confirmed','confirmed']);
    assert.equal(await f.read(file),'replacement\n');
  } finally {await f.cleanup();}
});

test('alternate case on a case-insensitive volume cannot turn a partial page into a complete replacement', async t=>{
  const file='app/index.html', alias='app/INDEX.html';
  const probe=await fs.mkdtemp(path.join(os.tmpdir(),'page-alias-'));
  try {
    await fs.writeFile(path.join(probe,'index.html'),'page');
    if(!await fs.stat(path.join(probe,'INDEX.html')).catch(()=>null)) return t.skip('Requires a case-insensitive volume');
  } finally {await fs.rm(probe,{recursive:true,force:true});}
  const f=await loop([
    {action:'READ',path:file,endLine:1},
    {action:'WRITE',path:alias,text:'truncated'},
    {action:'READ',path:alias},
    {action:'WRITE',path:file,text:'intended replacement'},FINAL
  ],{setup:existing(file,'first\nsecond\n')});
  try {
    assert.ifError(f.error);
    assert.deepEqual(f.steps.map(s=>s.outcome),['confirmed','refused','confirmed','confirmed','confirmed']);
    assert.equal(await f.read(file),'intended replacement');
  } finally {await f.cleanup();}
});

test('ambiguous HTML guidance never guesses duplicate spans, reconstructs attributes, or sends unrelated text', () => {
  assert.equal(editMatchRefusal('<p>item</p><p>item</p>', 'item', true).feedback?.uniqueSpans, undefined);
  const source = '<p class="private">item</p><button>item</button><h2>item</h2>';
  assert.deepEqual(editMatchRefusal(source, 'item', true).feedback?.uniqueSpans, ['<button>item</button>', '<h2>item</h2>']);
  assert.equal(editMatchRefusal(source, 'item').feedback?.uniqueSpans, undefined);
});

test('a complete heading diff guides the model to FINAL without approving or hiding any check', async () => {
  const file = 'app/index.html';
  const before = '<title>Maple</title><h1>Maple</h1>';
  const after = '<title>Maple</title><h1>South</h1>';
  for (const [prompt, truncated, freshScaffold, expected] of [
    ['Change the page heading', false, false, true],
    ['Change the page heading', true, false, false],
    ['Change the page heading', false, true, false],
    ['Change the footer', false, false, false],
  ] as const) {
    const diff = { diff: '-' + before + '\n+' + after, truncated };
    const f = await loop([
      { action: 'READ', path: file }, { action: 'WRITE', path: file, text: after },
      { action: 'DRAFT_DIFF' }, FINAL,
    ], { prompt, freshScaffold, setup: existing(file, before), readDraftDiff: async () => diff });
    try {
      assert.ifError(f.error);
      const feedback = f.results.find(entry => entry.action === 'DRAFT_DIFF');
      assert.deepEqual(feedback.result, diff);
      assert.equal(Boolean(feedback.next?.includes('FINAL')), expected, JSON.stringify(f.steps));
      assert.equal(f.steps.at(-1)?.action, 'FINAL');
    } finally { await f.cleanup(); }
  }
});

test('a stale heading edit stays refused but identifies an already present replacement', async () => {
  const file = 'app/index.html';
  const after = '<title>Maple</title><h1>South</h1>';
  for (const [current, expected] of [
    [after, true], [after + after, false], ['<h1>East</h1>', false],
    ['<h1>North</h1><h1>South</h1>', false], ['<!-- <h1>South</h1> -->', false],
    ['<template><h1>South</h1></template>', false], ['<script>const s = "<h1>South</h1>"</script>', false],
  ] as const) {
    const f = await loop([
      { action: 'READ', path: file },
      { action: 'EDIT', path: file, search: '<h1>Maple</h1>', replace: '<h1>South</h1>' },
      FINAL,
    ], { setup: existing(file, current) });
    try {
      assert.ifError(f.error);
      assert.equal(f.steps[1].outcome, 'refused');
      const refusal = f.results[1].result;
      assert.equal(refusal.code, 'BUILD_EDIT_MATCH_NOT_UNIQUE');
      assert.equal(Boolean(refusal.replacementPresent), expected);
      assert.equal(await f.read(file), current);
      assert.doesNotMatch(f.steps[1].summary, /South|Maple|<h1>/);
    } finally { await f.cleanup(); }
  }
});

test('only a repeated identical complete heading diff offers an example, never a synthetic FINAL', async () => {
  const file = 'app/index.html';
  const diff = {action:'DRAFT_DIFF'};
  for (const changed of [true, false]) {
    let reads = 0;
    const f = await loop([
      { action: 'READ', path: file }, { action:'EDIT', path:file, search:'Maple', replace:'South' },
      diff, diff, { action:'READ', path:file }, diff, FINAL,
    ], {prompt:'Change only the heading to South', setup:existing(file, '<h1>Maple</h1>'),
      readDraftDiff: async () => ({ diff: changed && ++reads > 1 ? 'different' : '-Maple\n+South', truncated:false })});
    try {
      assert.ifError(f.error);
      const views = f.results.filter(r => r.action === 'DRAFT_DIFF');
      assert.equal(views.length, 3);
      assert.equal(views[0].example, undefined);
      assert.equal(views[1].example?.action, changed ? undefined : 'FINAL');
      assert.equal(views[1].result.diff, changed ? 'different' : '-Maple\n+South');
      assert.equal(views[2].example, undefined);
      assert.deepEqual(f.steps.map(step => step.action), ['READ','EDIT','DRAFT_DIFF','DRAFT_DIFF','READ','DRAFT_DIFF','FINAL']);
      assert.equal(f.calls.length, f.steps.length);
    } finally { await f.cleanup(); }
  }
});

test('unavailable or failing edit checks never suggest finishing after an HTML diff', async () => {
  for (const unavailable of [false,true]) {
    const file='app/page.html';
    const f=await loop([{action:'WRITE',path:file,text:'<h1>June</h1>'},
      {action:'DRAFT_DIFF'},{action:'DRAFT_DIFF'},FINAL],{
      prompt:'Update only the heading to June',
      checkEdit:async()=>{if (unavailable) throw new Error('check unavailable');
        return {failures:[{label:'HTML check',detail:'failed'}]};},
      readDraftDiff:async()=>({diff:'complete',truncated:false})});
    try {
      assert.ifError(f.error);
      for (const result of f.results) {
        assert.equal(result.example,undefined);
        assert.doesNotMatch(result.next ?? '',/FINAL/);
      }
      assert.equal(f.steps.length,4);
    } finally { await f.cleanup(); }
  }
});

test('repeated HTML WRITE preserves file identity when unchanged and keeps edit feedback', async () => {
  const file='app/plain.html';
  const write={action:'WRITE',path:file,text:'<h1>News</h1>\n'};
  const sentinel = new Date('2001-01-01T00:00:00.000Z');
  let checks=0;
  const f=await loop([{action:'READ',path:file},write,
    async root=>{
      assert.equal((await fs.stat(path.join(root,file))).mtimeMs,sentinel.getTime());
      return {...write,text:'<h1>Next</h1>\n'};
    },FINAL],{setup:async root=>{
      await existing(file,write.text)(root);
      await fs.utimes(path.join(root,file),sentinel,sentinel);
    },checkEdit:async()=>{checks++;return {failures:[]};}});
  try {
    assert.ifError(f.error);
    assert.equal(f.results[1].result.unchanged,true);
    assert.deepEqual(f.results[1].result.checks,{passed:true});
    assert.equal(checks,2);
    assert.equal(await f.read(file),'<h1>Next</h1>\n');
  } finally { await f.cleanup(); }
});

test('stale or contradictory heading guidance never authorizes a finish or discloses a prior review',async()=>{
  const file='app/index.html';
  const write={action:'WRITE',path:file,text:'<title>Early</title><h1>Late</h1>'};
  const diff={action:'DRAFT_DIFF'};
  for (const [kind,review,truncated,failures] of [
    ['matched','sensitive stale review',false,[]],
    ['matched','complete',true,[]],
    ['matched','complete',false,[{label:'HTML check',detail:'failed'}]],
    ['restore-title','complete',false,[]],
    ['restore-title','complete',false,[{label:'HTML check',detail:'failed'}]],
    ['not-an-advice-kind','complete',false,[]],
  ] as const) {
    const f=await loop([write,diff,diff,FINAL],{
      prompt:'Change only the heading to Late',
      checkEdit:async()=>({failures:[...failures],heading:{kind,review}}),
      readDraftDiff:async()=>({diff:'complete',truncated})});
    try {
      assert.ifError(f.error);
      for (const view of f.results.filter(r=>r.action==='DRAFT_DIFF')) {
        assert.equal(view.example,undefined);
        assert.equal(view.next,undefined);
      }
      assert.doesNotMatch(JSON.stringify([f.calls,f.saved]),/sensitive stale review|not-an-advice-kind/);
      assert.equal(f.steps.length,4);
    } finally {await f.cleanup();}
  }
});

test('a stale EDIT after a failed check retains its refusal and does not suggest completion',async()=>{
  const file='app/index.html';
  const f=await loop([{action:'WRITE',path:file,text:'<title>New</title><h1>New</h1>'},
    {action:'EDIT',path:file,search:'<h1>Old</h1>',replace:'<h1>New</h1>'},FINAL],{
      prompt:'Change only the heading to New',
      checkEdit:async()=>({failures:[{label:'Page heading scope',detail:'failed'}]})});
  try {
    assert.ifError(f.error);
    assert.equal(f.results[1].outcome,'refused');
    assert.equal(f.results[1].result.replacementPresent,true);
    assert.doesNotMatch(f.results[1].result.next,/FINAL/);
  } finally {await f.cleanup();}
});

test('only a scoped existing heading edit receives full-span and final newline guidance', async () => {
  const readDraftDiff = async () => ({ diff: '', truncated: false });
  const prompt = 'Change only the page heading to Morning. Keep everything else the same.';
  for (const options of [{prompt,readDraftDiff},{prompt,readDraftDiff,freshScaffold:true},
    {prompt},{prompt:'Change a footer',readDraftDiff},{prompt:'Change only the heading to X and update the title',readDraftDiff}]) {
    const f=await loop([FINAL],options);
    try {
      assert.ifError(f.error);
      const system=f.calls[0][0].content;
      assert.equal(system.includes('final newline'),!!options.readDraftDiff && !options.freshScaffold && options.prompt===prompt);
    } finally {await f.cleanup();}
  }
});

const cyclePath = 'app/script.js';
const cycleText = 'one one\n';
const editCycle = [
  {action:'READ',path:cyclePath},
  {action:'EDIT',path:cyclePath,search:'one',replace:'two'},
  {action:'READ',path:cyclePath},
  {action:'EDIT',path:cyclePath,search:'one one',replace:'one one'},
];

test('repeated ambiguous and unchanged edits stop after three identical cycles with the draft intact', async () => {
  const f = await loop([...editCycle,...editCycle,...editCycle,FINAL], {setup:existing(cyclePath,cycleText)});
  try {
    assert.deepEqual(f.steps.slice(0,4).map(step=>step.outcome),['confirmed','refused','confirmed','confirmed']);
    assert.equal(f.results[1].result.code,'BUILD_EDIT_MATCH_NOT_UNIQUE');
    assert.equal(f.results[3].result.unchanged,true);
    assert.match(String(f.error),/BUILD_NEEDS_YOU: Same refused action repeated/);
    assert.equal(f.calls.length,12);
    assert.equal(f.steps.length,12);
    assert.equal(f.saved.at(-1)?.stopReason,'cancelled');
    assert.equal(await f.read(cyclePath),cycleText);
  } finally {await f.cleanup();}
});

for(const change of ['steer','replacement','edit','read'] as const)
 test('an ambiguous cycle resets on a different '+change, async()=>{
  let turn=0;
  const next:Record<string,unknown>[]=editCycle.map(step=>({...step}));
  if(change==='replacement')next[1].replace='three';
  if(change==='read')next[0]={...next[0],startLine:1,endLine:1};
  const extra=change==='edit'?[{action:'EDIT',path:cyclePath,search:'one one',replace:'one one!'}]:[];
  const f=await loop([...editCycle,...editCycle,...extra,...next,FINAL], {
    setup:existing(cyclePath,cycleText),
    onStepBoundary:async()=>change==='steer'&&++turn===9
      ? {action:'deliver',userText:'Try once more.',engineLine:'New instruction.'}
      : {action:'continue'},
  });
  try {
    assert.equal(f.error,undefined);
    assert.equal(f.steps.at(-1)?.action,'FINAL');
    assert.equal(await f.read(cyclePath),change==='edit'?'one one!\n':cycleText);
  } finally {await f.cleanup();}
 });

test('an absent search is distinct from a repeated ambiguous edit',async()=>{
  const absent=editCycle.map((step,index)=>index===1?{...step,search:'absent'}:step);
  const f=await loop([...absent,...absent,...absent,FINAL],{setup:existing(cyclePath,cycleText)});
  try {
    assert.equal(f.results[1].result.found,false);
    assert.equal(f.error,undefined);
    assert.equal(f.steps.at(-1)?.action,'FINAL');
  } finally {await f.cleanup();}
});

const batchCycle = editCycle.map(step => step.action === 'READ' ? { actions: [step] } : step);
for (const mode of ['batch', 'mixed', 'changed range'] as const) {
  test('221 unchanged edit cycle with batched reads · '+mode, async () => {
    const middle = mode === 'mixed' ? editCycle : batchCycle;
    const last: Step[] = [...batchCycle];
    if (mode === 'changed range') {
      last[0] = {actions:[{...editCycle[0], startLine:1, endLine:1}]};
    }
    const f = await loop([...batchCycle, ...middle, ...last, FINAL], {setup: existing(cyclePath,cycleText)});
    try {
      assert.deepEqual(f.steps.slice(0,4).map(step=>step.outcome),['confirmed','refused','confirmed','confirmed']);
      if (mode === 'changed range') {
        assert.equal(f.error, undefined);
        assert.equal(f.steps.at(-1)?.action,'FINAL');
      } else {
        assert.match(String(f.error), /BUILD_NEEDS_YOU: Same refused action repeated/);
        assert.equal(f.calls.length,12);
        assert.equal(f.steps.length,12);
        assert.equal(f.saved.at(-1)?.stopReason,'cancelled');
      }
      assert.equal(await f.read(cyclePath),cycleText);
    } finally { await f.cleanup(); }
  });
}
