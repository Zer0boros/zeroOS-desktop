import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BUILD_PLAN_LIMITS, BUILD_RESPONSE_SCHEMA, buildTurnResponseSchema, decodeBuildAction,
  newBuildProgressBare, newBuildProgressWithPlan, parseBuildProgress, runBuildLoop, type BuildProgress,
} from './codingBuild.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';

const items3 = [
  { text: 'Read existing sources' },
  { text: 'Apply the change' },
  { text: 'Confirm with FINAL' },
];
const itemsWithCheck = [
  { text: 'Read existing sources' },
  { text: 'Apply the change', check: 'syntax' },
  { text: 'Confirm with FINAL', check: 'html' },
];
const PLAN = { action: 'PLAN' as const, items: items3 };
const PLAN_CHECKED = { action: 'PLAN' as const, items: itemsWithCheck };
const FINAL = { action: 'FINAL' as const, summary: 'done' };

type Step = Record<string, unknown>;
async function loop(actions: Step[], extra: {
  progress?: BuildProgress;
  checkFinal?: (s: AbortSignal, c: () => Promise<void>) => Promise<{ failures: { label: string; detail: string }[]; repairable: boolean }>;
  refuseSearch?: boolean;
  oversize?: boolean;
  prepare?: (root:string) => Promise<void>;
  captureSchemas?: string[];
  captureMessages?: AIRuntimeMessage[][];
  fixture?: 'empty' | 'nonempty' | 'scaffold' | 'multiline';
  freshScaffold?: boolean;
  managedEntry?: 'absent'|'present';
} = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build-b6-')));
  if (extra.fixture !== 'empty') {
    await fs.mkdir(path.join(root, 'app'));
    if (extra.fixture === 'scaffold') await fs.writeFile(path.join(root, 'app/README.md'), '# App\n\nCreated by ZER0 Build.\n');
    else await fs.writeFile(path.join(root, 'app/a.js'), extra.fixture === 'multiline' ? '// sample\nconst x = 1;\n' : 'const x = 1;\n');
    if (extra.fixture === 'nonempty') await fs.mkdir(path.join(root, 'app/empty'));
  }
  if (extra.oversize) {
    await fs.mkdir(path.join(root,'app/lib'));
    await fs.writeFile(path.join(root,'app/lib/large.js'),Buffer.alloc(2*1024*1024,65));
  }
  if(extra.managedEntry==='present')await fs.writeFile(path.join(root,'index.html'),'<p>Existing page</p>\n');
  await extra.prepare?.(root);
  const saved: BuildProgress[] = [];
  const schemas: unknown[] = [];
  const provider = {
    id: 'local-mlx', status: () => ({ loaded: true, state: 'ready', model: 'fixture', runtime: 'fixture' }),
    countCallerTokens: async (messages: AIRuntimeMessage[]) => ({ promptTokens: Buffer.byteLength(JSON.stringify(messages)), contextWindowTokens: 131072 }),
    generateCaller: async (messages: AIRuntimeMessage[], _s: unknown, _signal: AbortSignal,
      hooks: { responseSchema?: unknown; inspectWire: (w: string) => void; beforeDispatch: () => Promise<void> }) => {
      schemas.push(hooks.responseSchema);
      extra.captureMessages?.push(structuredClone(messages));
      if (extra.captureSchemas) extra.captureSchemas.push(createHash('sha256').update(JSON.stringify(hooks.responseSchema)).digest('hex'));
      hooks.inspectWire(JSON.stringify({ messages })); await hooks.beforeDispatch();
      const action = actions.shift()!;
      return { text: JSON.stringify({ kind: 'zeroos.build-action', version: 1, ...action }),
        provider: 'local-mlx', model: 'fixture', runtime: 'fixture', mode: 'coding', callerResponseFormat: 'json-object' };
    },
  } as unknown as ModelProvider;
  let error: unknown;
  try {
    await runBuildLoop({
      progress: extra.progress ?? newBuildProgressBare(),worktree:root,
      roots:extra.managedEntry?['app','index.html']:extra.fixture?[]:['app'],prompt:'task',
      ...(extra.managedEntry?{managedRootEntry:'index.html' as const}:extra.fixture?{scope:{version:1 as const,kind:'repository-tree' as const}}:{}),
      freshScaffold: extra.freshScaffold,
      allowed:rel=>rel==='app'||rel.startsWith('app/')||(extra.managedEntry?rel==='index.html':!!extra.fixture&&rel==='.'),
      checkpoint: async () => {}, signal: new AbortController().signal,
      persist: async p => { saved.push(p); }, provider, unconfirmed: () => {}, modelSeen: async () => {},
      ...(extra.refuseSearch ? { searchProject: async () => { throw new Error('Search directory identity changed.'); } } : {}),
      ...(extra.checkFinal ? { checkFinal: extra.checkFinal } : {}),
    }, extra.fixture ? { budget: { steps: actions.length, wallMs: 10_000 } } : undefined);
  } catch (e) { error = e; }
  return { root, saved, schemas, error, last: saved.at(-1)!, cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}

test('B6 PLAN decode: 3–7 items ≤80 chars, optional check; rejects bounds', () => {
  const ok = { kind: 'zeroos.build-action', version: 1, action: 'PLAN', items: items3 };
  assert.deepEqual(decodeBuildAction(JSON.stringify(ok)), ok);
  const withCheck = { kind: 'zeroos.build-action', version: 2, action: 'PLAN', items: itemsWithCheck, note: 'Planning.' };
  assert.deepEqual(decodeBuildAction(JSON.stringify(withCheck)), withCheck);
  const seven = Array.from({ length: 7 }, (_, i) => ({ text: `step ${i + 1}` }));
  const decodedSeven = decodeBuildAction(JSON.stringify({ kind: 'zeroos.build-action', version: 1, action: 'PLAN', items: seven }));
  assert.equal(decodedSeven.action, 'PLAN');
  if (decodedSeven.action === 'PLAN') assert.equal(decodedSeven.items.length, 7);
  assert.throws(() => decodeBuildAction(JSON.stringify({ kind: 'zeroos.build-action', version: 1, action: 'PLAN', items: items3.slice(0, 2) })), /BUILD_PLAN/);
  assert.throws(() => decodeBuildAction(JSON.stringify({ kind: 'zeroos.build-action', version: 1, action: 'PLAN',
    items: [...items3, ...items3, ...items3] })), /BUILD_PLAN/);
  assert.throws(() => decodeBuildAction(JSON.stringify({ kind: 'zeroos.build-action', version: 1, action: 'PLAN',
    items: [{ text: 'x'.repeat(81) }, { text: 'b' }, { text: 'c' }] })), /BUILD_PLAN/);
  assert.throws(() => decodeBuildAction(JSON.stringify({ kind: 'zeroos.build-action', version: 1, action: 'PLAN',
    items: [{ text: 'a', check: 'y'.repeat(81) }, { text: 'b' }, { text: 'c' }] })), /BUILD_PLAN/);
});

test('B6 optional itemNumber decode on later actions', () => {
  const read = decodeBuildAction(JSON.stringify({ kind: 'zeroos.build-action', version: 1, action: 'READ', path: 'app/a.js', itemNumber: 2 }));
  assert.equal(read.action, 'READ');
  assert.equal('itemNumber' in read ? read.itemNumber : undefined, 2);
  assert.throws(() => decodeBuildAction(JSON.stringify({ kind: 'zeroos.build-action', version: 1, action: 'READ', path: 'app/a.js', itemNumber: 0 })), /BUILD_PLAN_ITEM/);
  assert.throws(() => decodeBuildAction(JSON.stringify({ kind: 'zeroos.build-action', version: 1, action: 'READ', path: 'app/a.js', itemNumber: 8 })), /BUILD_PLAN_ITEM/);
  assert.throws(() => decodeBuildAction(JSON.stringify({ kind: 'zeroos.build-action', version: 1, action: 'PLAN', items: items3, itemNumber: 1 })));
});

test('B6 grammar schema narrowing: no plan → LIST/READ/PLAN only; with plan → full; revision cap drops PLAN', () => {
  const actionOf = (b: (typeof BUILD_RESPONSE_SCHEMA.anyOf)[number]) =>
    Object.hasOwn(b.properties, 'actions') ? undefined : b.properties.action?.const as string | undefined;
  const none = buildTurnResponseSchema(undefined);
  assert.deepEqual([...new Set(none.anyOf.map(actionOf).filter(Boolean))].sort(),
    ['DRAFT_DIFF', 'DRAFT_STATUS', 'LIST', 'PLAN', 'READ', 'SEARCH']);
  // 6 actions × 2 versions + 2 B9 batch envelopes (B14 read-only + PLAN)
  assert.equal(none.anyOf.length, 14);
  const open = buildTurnResponseSchema({ items: items3, revisions: 0 });
  assert.equal(open, BUILD_RESPONSE_SCHEMA);
  assert.equal(open.anyOf.length, 24);
  const capped = buildTurnResponseSchema({ items: items3, revisions: BUILD_PLAN_LIMITS.maxRevisions });
  assert.ok(capped.anyOf.every(b => actionOf(b) !== 'PLAN'));
  // 10 actions × 2 versions + 2 B9 batches (PLAN dropped; B14 kept)
  assert.equal(capped.anyOf.length, 22);
});

test('B6 loop: PLAN after READ, change without plan refused, revision cap', async () => {
  const schemas: string[] = [];
  const f = await loop([
    { action: 'CREATE', path: 'app/b.js', text: '1\n' },
    { action: 'READ', path: 'app/a.js' },
    PLAN,
    { action: 'CREATE', path: 'app/b.js', text: '1\n' },
    { action: 'PLAN', items: items3.map((it, i) => ({ ...it, text: `${it.text} v2` })) },
    { action: 'PLAN', items: items3.map((it, i) => ({ ...it, text: `${it.text} v3` })) },
    { action: 'PLAN', items: items3.map((it, i) => ({ ...it, text: `${it.text} v4` })) },
    FINAL,
  ], { captureSchemas: schemas });
  try {
    assert.equal(f.error, undefined);
    const steps = f.last.steps.map(s => [s.action, s.outcome, s.summary.split('(')[0].trim()]);
    assert.deepEqual(steps[0], ['CREATE', 'refused', 'BUILD_PLAN_REQUIRED: Confirm a PLAN after the first READ before CREATE/WRITE/EDIT/RUN.']);
    assert.equal(steps[1][0], 'READ'); assert.equal(steps[1][1], 'confirmed');
    assert.equal(steps[2][0], 'PLAN'); assert.equal(steps[2][1], 'confirmed');
    assert.equal(steps[3][0], 'CREATE'); assert.equal(steps[3][1], 'confirmed');
    assert.equal(steps[4][0], 'PLAN'); assert.match(steps[4][2], /^PLAN revised/);
    assert.equal(steps[5][0], 'PLAN'); assert.match(steps[5][2], /^PLAN revised/);
    assert.equal(steps[6][0], 'PLAN'); assert.equal(steps[6][1], 'refused');
    assert.match(f.last.steps[6].summary, /BUILD_PLAN_REVISION_LIMIT/);
    assert.equal(f.last.plan?.revisions, 2);
    // First turn schema is the pre-plan gate (LIST/READ/SEARCH/DRAFT_*/PLAN + batches).
    const pre = buildTurnResponseSchema(undefined);
    assert.equal(schemas[0], createHash('sha256').update(JSON.stringify(pre)).digest('hex'));
  } finally { await f.cleanup(); }
});

test('B6 PLAN before any READ is refused', async () => {
  const f = await loop([PLAN, { action: 'READ', path: 'app/a.js' }, PLAN, FINAL]);
  try {
    assert.equal(f.error, undefined);
    assert.equal(f.last.steps[0].outcome, 'refused');
    assert.match(f.last.steps[0].summary, /BUILD_PLAN_READ_REQUIRED/);
    assert.equal(f.last.steps[2].outcome, 'confirmed');
    assert.equal(f.last.plan?.revisions, 0);
  } finally { await f.cleanup(); }
});

test('managed root entry preserves first PLAN only for a verified empty scaffold',async()=>{
 const empty=await loop([PLAN,FINAL],{fixture:'scaffold',freshScaffold:true,managedEntry:'absent'});
 try{
  assert.equal(empty.error,undefined);
  assert.equal(empty.last.steps[0].outcome,'confirmed');
 }finally{await empty.cleanup();}
 const occupied=await loop([PLAN,{action:'READ',path:'index.html'},PLAN,FINAL],
  {fixture:'scaffold',freshScaffold:true,managedEntry:'present'});
 try{
  assert.equal(occupied.error,undefined);
  assert.equal(occupied.last.steps[0].outcome,'refused');
  assert.equal(occupied.last.steps[2].outcome,'confirmed');
 }finally{await occupied.cleanup();}
});

test('B6 FINAL without named done-check records finished without a check', async () => {
  const f = await loop([
    { action: 'READ', path: 'app/a.js' }, PLAN, FINAL,
  ], { checkFinal: async () => ({ failures: [], repairable: true }) });
  try {
    assert.equal(f.error, undefined);
    assert.equal(f.last.finishedWithoutCheck, true);
    assert.equal(f.last.finalSummary, 'done');
    assert.equal(f.last.steps.at(-1)!.summary, 'FINAL confirmed (finished without a check).');
    const parsed = parseBuildProgress(f.last);
    assert.equal(parsed.finishedWithoutCheck, true);
    assert.equal(parsed.plan?.items.length, 3);
  } finally { await f.cleanup(); }
});

test('B6 FINAL with named done-checks confirms without the without-check latch', async () => {
  const f = await loop([
    { action: 'READ', path: 'app/a.js' }, PLAN_CHECKED, FINAL,
  ], { checkFinal: async () => ({ failures: [], repairable: true }) });
  try {
    assert.equal(f.error, undefined);
    assert.equal(f.last.finishedWithoutCheck, false);
    assert.equal(f.last.steps.at(-1)!.summary, 'FINAL confirmed.');
    assert.deepEqual(f.last.plan?.items.map(i => i.check), [undefined, 'syntax', 'html']);
  } finally { await f.cleanup(); }
});

test('B6 FINAL without checkFinal still sets finishedWithoutCheck from the plan', async () => {
  const f = await loop([{ action: 'READ', path: 'app/a.js' }, PLAN, FINAL]);
  try {
    assert.equal(f.error, undefined);
    assert.equal(f.last.finishedWithoutCheck, true);
    assert.equal(f.last.steps.at(-1)!.summary, 'FINAL confirmed (finished without a check).');
  } finally { await f.cleanup(); }
});

test('B6 newBuildProgressWithPlan lets scripted post-plan actions run', async () => {
  const f = await loop([
    { action: 'CREATE', path: 'app/b.js', text: 'ok\n' }, FINAL,
  ], { progress: newBuildProgressWithPlan({ items: [
    { text: 'Read the current sources' }, { text: 'Apply the requested change' }, { text: 'Confirm with FINAL' },
  ], revisions: 0 }) });
  try {
    assert.equal(f.error, undefined);
    assert.deepEqual(f.last.steps.map(s => s.action), ['CREATE', 'FINAL']);
    assert.equal(f.last.finishedWithoutCheck, true);
  } finally { await f.cleanup(); }
});


test('B6 MED-1: itemNumber on CREATE/EDIT/RUN journals and parseBuildProgress round-trips it', async () => {
  const f = await loop([
    { action: 'CREATE', path: 'app/b.js', text: 'const a = 1;\n', itemNumber: 2 },
    { action: 'READ', path: 'app/b.js' },
    { action: 'EDIT', path: 'app/b.js', search: 'a = 1', replace: 'a = 2', itemNumber: 2 },
    FINAL,
  ], { progress: newBuildProgressWithPlan() });
  try {
    assert.equal(f.error, undefined);
    const parsed = parseBuildProgress(f.last);
    assert.equal(parsed.steps[0].action, 'CREATE');
    assert.equal(parsed.steps[0].itemNumber, 2);
    assert.equal(parsed.steps[2].action, 'EDIT');
    assert.equal(parsed.steps[2].itemNumber, 2);
    // CREATE/EDIT/RUN-shaped steps with itemNumber: 2 survive parseBuildProgress.
    for (const step of [
      { n: 1, action: 'CREATE' as const, path: 'app/b.js', outcome: 'confirmed' as const, summary: 'CREATE confirmed.', itemNumber: 2 },
      { n: 1, action: 'EDIT' as const, path: 'app/b.js', outcome: 'confirmed' as const, summary: 'EDIT confirmed.', itemNumber: 2 },
      { n: 1, action: 'RUN' as const, outcome: 'confirmed' as const, summary: 'RUN passed (exit 0).', itemNumber: 2 },
    ]) {
      const round = parseBuildProgress({ ...newBuildProgressBare(), plan: { items: items3, revisions: 0 }, steps: [step] });
      assert.equal(round.steps[0].itemNumber, 2, step.action);
    }
    assert.throws(() => parseBuildProgress({
      ...newBuildProgressBare(),
      steps: [{ n: 1, action: 'CREATE', path: 'app/b.js', outcome: 'confirmed', summary: 'CREATE confirmed.', itemNumber: 8 }],
    }), /BUILD_PLAN_ITEM/);
  } finally { await f.cleanup(); }
});

test('B6 schema stays within the worker schema byte limit', () => {
  assert.ok(Buffer.byteLength(JSON.stringify(BUILD_RESPONSE_SCHEMA)) <= 16384);
});


const LIST_ROOT = { action: 'LIST', path: '.' };
const NEW_ENTRY = { action: 'CREATE', path: 'app/index.html', text: '<!doctype html><title>Todos</title>\n' };

for (const fixture of ['empty','scaffold'] as const) {
  test(`N1 fresh ${fixture} project starts with PLAN then creates the entrypoint`, async () => {
    const messages: AIRuntimeMessage[][] = [];
    const f = await loop([PLAN, NEW_ENTRY, FINAL], { fixture, freshScaffold: true, captureMessages: messages });
    try {
      assert.equal(f.last.steps[0]?.action, 'PLAN');
      assert.equal(f.last.steps[0]?.outcome, 'confirmed');
      assert.equal(f.last.steps[1]?.outcome, 'confirmed');
      assert.equal(f.last.steps[2]?.outcome, 'confirmed', f.last.steps[2]?.summary);
      assert.match(messages[0]![0]!.content, /Start with PLAN, then CREATE/);
      assert.ok(!JSON.stringify(f.schemas[0]).includes('"CREATE"'), 'the schema keeps writes closed before PLAN');
      assert.ok(JSON.stringify(f.schemas[1]).includes('"CREATE"'), 'confirmed PLAN opens the same write gate');
      assert.equal(await fs.readFile(path.join(f.root, 'app/index.html'), 'utf8'), NEW_ENTRY.text);
    } finally { await f.cleanup(); }
  });
}

test('N1 nonempty and filtered projects still require their own confirmed file read', async () => {
  const cases = [
    { fixture: 'empty' as const, freshScaffold: false, list: LIST_ROOT, prepare:async(root:string)=>{await fs.writeFile(path.join(root,'hidden.txt'),'private');} },
    { fixture: 'nonempty' as const, freshScaffold: true, list: LIST_ROOT },
    { fixture: 'nonempty' as const, freshScaffold: true, list: { action: 'LIST', path: 'app/empty' } },
  ];
  for (const c of cases) {
    const f = await loop([c.list, PLAN, NEW_ENTRY], c);
    try {
      assert.equal(f.last.steps[0]?.outcome, 'confirmed');
      assert.equal(f.last.steps[1]?.outcome, 'refused');
      assert.match(f.last.steps[1]!.summary, /BUILD_PLAN_READ_REQUIRED/);
      assert.equal(f.last.steps[2]?.outcome, 'refused');
      await assert.rejects(fs.stat(path.join(f.root, 'app/index.html')), { code: 'ENOENT' });
    } finally { await f.cleanup(); }
  }
});

test('N1 empty-root confirmation is limited to the first PLAN', async () => {
  const f = await loop([LIST_ROOT, PLAN, NEW_ENTRY, PLAN, { action: 'READ', path: 'app/index.html' }, PLAN, FINAL], {
    fixture: 'empty', freshScaffold: true,
  });
  try {
    assert.equal(f.last.steps[3]?.outcome, 'refused');
    assert.match(f.last.steps[3]!.summary, /BUILD_PLAN_READ_REQUIRED/);
    assert.equal(f.last.steps[5]?.outcome, 'confirmed');
    assert.equal(f.last.plan?.revisions, 1);
  } finally { await f.cleanup(); }
});

// fix-b69188 (11) follow-up to f16c3aa (Phase-C-update.patch server/codingBuild.ts @@-850/@@-863/@@-950): the R5
// initial-clamp acceptance check and the fresh-app requirement/module guidance. Model-facing only.
test('f16c3aa R5: an explicit clamp + initial-state task carries the initialization acceptanceCheck; others do not', async () => {
  const { initializationHint, buildSystemPrompt } = await import('./codingBuild.js');
  // int-b69190: ec55186's import guard keeps server/codingHarness/ private to the harness, so the R5 prompt is copied
  // verbatim here (server/codingHarness/fixtures/repairs.ts R5.prompt) instead of imported.
  const R5 = { prompt: 'The counter page in app/ is broken: the + button does nothing and the count can go above the maximum. Fix it. '
    + 'app/counter.mjs exports createCounter({ min, max, start }) with increment(), decrement() and value(); the value always stays '
    + 'within [min, max] (start is clamped too). app/app.mjs wires the buttons in app/index.html to the counter and shows the value '
    + 'in the element with id "count".' };
  assert.match(initializationHint(R5.prompt) ?? '', /clamp at initialization itself/);
  assert.equal(initializationHint('Fix the counter buttons.'), undefined);
  assert.equal(initializationHint('Clamp the value after each update.'), undefined, 'clamp alone is not enough');
  const messages: AIRuntimeMessage[][] = [];
  const f = await loop([{ action: 'READ', path: 'app/a.js' }, FINAL], { captureMessages: messages });
  try { assert.equal(JSON.parse(messages[0]![1]!.content).acceptanceCheck, undefined); } finally { await f.cleanup(); }
  const fresh = buildSystemPrompt({ freshScaffold: true }), followUp = buildSystemPrompt({});
  assert.match(fresh, /Use the exact task as a checklist/); assert.match(fresh, /exact named exports/);
  assert.doesNotMatch(followUp, /Use the exact task as a checklist|exact named exports/);
});

test('repeated unchanged inspections prompt the first plan, then restore normal tools',async()=>{
  const read={action:'READ',path:'app/a.js'}, list={action:'LIST',path:'app'};
  const r=await loop([read,read,list,read,read,PLAN,read,FINAL]);
  try {
    assert.ifError(r.error);
    const schemas=r.schemas as Array<typeof BUILD_RESPONSE_SCHEMA>;
    const names=(index:number)=>new Set(schemas[index].anyOf.map(b=>b.properties.action?.const??'batch'));
    assert.ok(names(2).has('READ'),'a reread is allowed');
    assert.ok(names(4).has('READ'),'new evidence resets the repetition count');
    assert.deepEqual(names(5),new Set(['PLAN']));
    assert.ok(names(6).has('READ'),'reading can continue after the initial plan');
    assert.ok(names(6).has('EDIT'));
  } finally {await r.cleanup();}
});

test('repeating a directory listing never forces a plan before a file has been read',async()=>{
  const list={action:'LIST',path:'app'};
  const r=await loop([list,list,list,{action:'READ',path:'app/a.js'},PLAN,FINAL]);
  try {
    assert.ifError(r.error);
    assert.deepEqual(r.schemas[3],buildTurnResponseSchema(undefined));
  } finally {await r.cleanup();}
});

test('a repeated refused search between identical reads cannot postpone the initial plan', async () => {
  const read = {action:'READ', path:'app/a.js'};
  const search = {action:'SEARCH', query:'x', directory:'app/a.js'};
  const r = await loop([read, search, read, search, PLAN, read, FINAL], {refuseSearch:true});
  try {
    assert.ifError(r.error);
    assert.deepEqual(r.last.steps.slice(0,4).map(s=>s.outcome), ['confirmed','refused','confirmed','refused']);
    assert.deepEqual(r.schemas[2], buildTurnResponseSchema(undefined), 'a first refusal permits a correction');
    assert.deepEqual(r.schemas[4], buildTurnResponseSchema(undefined, true), 'break the repeated read and refusal cycle');
    assert.deepEqual(r.schemas[5], buildTurnResponseSchema(r.last.plan), 'normal tools return after the plan');
  } finally { await r.cleanup(); }
});

test('a refused search cannot replace a read and a different query is new evidence', async () => {
  const search = {action:'SEARCH', query:'x', directory:'app/a.js'};
  const read = {action:'READ', path:'app/a.js'};
  const r = await loop([search, search, search, read, read, {...search, query:'y'}, PLAN, FINAL], {refuseSearch:true});
  try {
    assert.ifError(r.error);
    assert.deepEqual(r.schemas[3], buildTurnResponseSchema(undefined), 'a real read is required');
    assert.deepEqual(r.schemas[6], buildTurnResponseSchema(undefined), 'changed search resets the repetition count');
  } finally { await r.cleanup(); }
});

test('repeated partial inspection of a short file requests one full read before planning', async()=>{
  const read={action:'READ', path:'app/a.js'};
  const line={...read,startLine:1,endLine:1};
  const f=await loop([line,line,line,read,PLAN,FINAL],{fixture:'multiline'});
  try {
    assert.ifError(f.error);
    const schema=f.schemas[3] as typeof BUILD_RESPONSE_SCHEMA;
    assert.ok(schema.anyOf.length>0);
    for(const branch of schema.anyOf){
      assert.equal((branch.properties.action as {const:string}).const,'READ');
      assert.equal(Object.hasOwn(branch.properties,'startLine'),false);
      assert.equal(Object.hasOwn(branch.properties,'endLine'),false);
    }
    assert.deepEqual(f.schemas[4],buildTurnResponseSchema(undefined,true));
  } finally {await f.cleanup();}
});

test('LIST after premature PLAN shows how to read a listed file without counting the hint as a read', async()=>{
  const list = {action:'LIST', path:'app'};
  const read = {action:'READ', path:'app/a.js'};
  const messages:AIRuntimeMessage[][]=[];
  const f=await loop([PLAN,list,PLAN,list,read,PLAN,FINAL], {captureMessages:messages});
  try {
    assert.ifError(f.error);
    const feedback=messages.slice(1).map(m=>JSON.parse(m.at(-1)!.content));
    assert.deepEqual(f.last.steps.map(s=>s.outcome),['refused','confirmed','refused','confirmed','confirmed','confirmed','confirmed']);
    for(const i of [1,2,3]) {
      assert.match(feedback[i].next,/READ/);
      assert.deepEqual(feedback[i].example,{kind:'zeroos.build-action',version:2,...read});
      assert.deepEqual(f.schemas[i+1],buildTurnResponseSchema(undefined));
    }
    assert.deepEqual(feedback[1].result,[{path:'app/a.js',kind:'file'}]);
    assert.equal(feedback[2].result.code,'BUILD_PLAN_READ_REQUIRED');
    for(const i of [0,4,5]) assert.equal(feedback[i].example,undefined);
  } finally {await f.cleanup();}
});

test('a batch with a confirmed read needs no second read hint', async()=>{
  const captureMessages:AIRuntimeMessage[][]=[];
  const f=await loop([{version:2,actions:[{action:'LIST',path:'app'},{action:'READ',path:'app/a.js'}]},PLAN,FINAL],{captureMessages});
  try {
    assert.ifError(f.error);
    const feedback=JSON.parse(captureMessages[1].at(-1)!.content);
    assert.ok(feedback.batch);
    assert.equal(feedback.next,undefined);
    assert.equal(feedback.example,undefined);
  } finally {await f.cleanup();}
});

test('a refused full READ must not be recommended again after another LIST or PLAN',async()=>{
  const list={action:'LIST',path:'app/lib'};
  const captureMessages:AIRuntimeMessage[][]=[];
  const f=await loop([list,{action:'READ',path:'app/lib/large.js'},PLAN,list,{action:'READ',path:'app/a.js'},PLAN,FINAL],{oversize:true,captureMessages});
  try {
    assert.ifError(f.error);
    const observed=captureMessages.slice(1).map(m=>JSON.parse(m.at(-1)!.content));
    assert.equal(observed[0].example.path,'app/lib/large.js');
    assert.equal(observed[1].result.code,'BUILD_FILE_LIMIT');
    assert.equal(observed[2].result.code,'BUILD_PLAN_READ_REQUIRED');
    assert.equal(observed[3].action,'LIST');
    for(const item of observed.slice(1)) assert.equal(item.example,undefined);
  } finally {await f.cleanup();}
});

test('a sole scoped directory guides LIST then READ without satisfying PLAN or spending actions',async()=>{
  const list={action:'LIST',path:'app'},read={action:'READ',path:'app/a.js'};
  const captureMessages:AIRuntimeMessage[][]=[];
  const f=await loop([LIST_ROOT,PLAN,{version:2,actions:[list]},PLAN,read,PLAN,FINAL],{
    fixture:'multiline',captureMessages,prepare:async root=>{await fs.mkdir(path.join(root,'filtered-dir'));},
  });
  try {
    assert.ifError(f.error);
    const feedback=captureMessages.slice(1).map(m=>JSON.parse(m.at(-1)!.content));
    assert.deepEqual(f.last.steps.map(s=>[s.action,s.outcome]),[
      ['LIST','confirmed'],['PLAN','refused'],['LIST','confirmed'],['PLAN','refused'],
      ['READ','confirmed'],['PLAN','confirmed'],['FINAL','confirmed'],
    ]);
    for(const i of [0,1,2,3]){
      assert.deepEqual(feedback[i].example,{kind:'zeroos.build-action',version:2,...(i<2?list:read)});
      assert.doesNotMatch(feedback[i].next,/app|a\.js/i);
      assert.deepEqual(f.schemas[i+1],buildTurnResponseSchema(undefined));
    }
    assert.doesNotMatch(JSON.stringify(feedback),/filtered-dir/);
    assert.match(feedback[0].next,/LIST.*READ/);
    assert.equal(feedback[1].result.code,'BUILD_PLAN_READ_REQUIRED');
    assert.equal(feedback[3].result.code,'BUILD_PLAN_READ_REQUIRED');
    for(const i of [4,5]) assert.equal(feedback[i].example,undefined);
  } finally {await f.cleanup();}
});

test('a refused directory LIST is never suggested again after PLAN or a repeated parent listing',async()=>{
  const captureMessages:AIRuntimeMessage[][]=[];
  const f=await loop([{version:2,actions:[LIST_ROOT]},{action:'LIST',path:'app'},PLAN,LIST_ROOT,
    {action:'READ',path:'app/a.js'},PLAN,FINAL],{
    fixture:'multiline',captureMessages,prepare:async root=>{
      for(let i=0;i<200;i++) await fs.writeFile(path.join(root,'app','file'+i),'');
    },
  });
  try {
    assert.ifError(f.error);
    const feedback=captureMessages.slice(1).map(m=>JSON.parse(m.at(-1)!.content));
    assert.deepEqual(feedback[0].example,{kind:'zeroos.build-action',version:2,action:'LIST',path:'app'});
    assert.equal(feedback[1].result.code,'BUILD_LIST_LIMIT');
    for(const item of feedback.slice(1)) assert.equal(item.example,undefined);
  } finally {await f.cleanup();}
});

test('directory hints stay scoped to one plain allowed entry',async()=>{
  for(const name of ['odd.name','odd name','odd','other']){
    const captureMessages:AIRuntimeMessage[][]=[];
    const list={action:'LIST',path:'app/lib'};
    const f=await loop([list,PLAN,{action:'READ',path:'app/a.js'},PLAN,FINAL],{
      fixture:name==='odd'?undefined:'multiline',captureMessages,prepare:async root=>{
        const dir=path.join(root,'app/lib');
        await fs.mkdir(path.join(dir,name),{recursive:true});
        if(name==='other')await fs.mkdir(path.join(dir,'second'));
      },
    });
    try {
      assert.ifError(f.error);
      for(const m of captureMessages.slice(1)) assert.equal(JSON.parse(m.at(-1)!.content).example,undefined,name);
    } finally {await f.cleanup();}
  }
});

for(const kind of ['directory','file'] as const){
  test('a sole '+kind+' at depth 16 only gets a hint when a READ can fit',async()=>{
    const parent='app'+'/d'.repeat(14),child=parent+(kind==='file'?'/page.txt':'/dir');
    const captureMessages:AIRuntimeMessage[][]=[];
    const read={action:'READ',path:kind==='file'?child:'app/a.js'};
    const f=await loop([{action:'LIST',path:parent},PLAN,read,PLAN,FINAL],{
      fixture:'multiline',captureMessages,prepare:async root=>{
        await fs.mkdir(path.join(root,parent),{recursive:true});
        if(kind==='file')await fs.writeFile(path.join(root,child),'page');
        else await fs.mkdir(path.join(root,child));
      },
    });
    try {
      assert.ifError(f.error);
      const feedback=captureMessages.slice(1).map(m=>JSON.parse(m.at(-1)!.content));
      assert.deepEqual(feedback[0].result,[{path:child,kind}]);
      assert.equal(feedback[1].result.code,'BUILD_PLAN_READ_REQUIRED');
      for(const i of [0,1]) assert.deepEqual(feedback[i].example,
        kind==='file'?{kind:'zeroos.build-action',version:2,...read}:undefined);
      assert.equal(feedback[2].outcome,'confirmed');
      assert.equal(feedback[3].outcome,'confirmed');
    } finally {await f.cleanup();}
  });
}

test('a repeated parent LIST cannot recommend an already inspected empty directory',async()=>{
  const parent={action:'LIST',path:'app/lib'},child={action:'LIST',path:'app/lib/empty'};
  const captureMessages:AIRuntimeMessage[][]=[];
  const f=await loop([parent,child,parent,PLAN,{action:'READ',path:'app/a.js'},PLAN,FINAL],{
    fixture:'multiline',captureMessages,prepare:async root=>{await fs.mkdir(path.join(root,child.path),{recursive:true});},
  });
  try {
    assert.ifError(f.error);
    const feedback=captureMessages.slice(1).map(m=>JSON.parse(m.at(-1)!.content));
    assert.deepEqual(feedback[0].example,{kind:'zeroos.build-action',version:2,...child});
    assert.deepEqual(feedback[1].result,[]);
    assert.deepEqual(feedback[2].result,feedback[0].result);
    assert.equal(feedback[3].result.code,'BUILD_PLAN_READ_REQUIRED');
    for(const item of feedback.slice(1)) assert.equal(item.example,undefined);
  } finally {await f.cleanup();}
});

test('219 selected empty repository accepts first PLAN after confirmed root LIST and creates file',async()=>{
 const f=await loop([LIST_ROOT,PLAN,NEW_ENTRY,FINAL],{fixture:'empty',freshScaffold:false});
 try{
  assert.deepEqual(f.last.steps.map(step=>step.outcome),['confirmed','confirmed','confirmed','confirmed']);
  assert.equal(await fs.readFile(path.join(f.root,'app/index.html'),'utf8'),NEW_ENTRY.text);
 }finally{await f.cleanup();}
});

test('missing new page after a confirmed listing suggests the real source without counting a read', async () => {
  const messages: AIRuntimeMessage[][] = [];
  const missing = {action:'READ',path:'app/index.html'};
  const read = {action:'READ',path:'app/a.js'};
  const f = await loop([PLAN,missing,{action:'LIST',path:'app'},missing,PLAN,read,PLAN,FINAL],{captureMessages:messages});
  try {
    assert.ifError(f.error);
    const feedback = messages.slice(1).map(messages => JSON.parse(messages.at(-1)!.content));
    assert.equal(feedback[1].example, undefined);
    assert.equal(feedback[3].result.code, 'BUILD_PATH_MISSING');
    assert.deepEqual(feedback[3].example, {kind:'zeroos.build-action',version:2,...read});
    assert.equal(feedback[4].result.code, 'BUILD_PLAN_READ_REQUIRED');
    assert.equal(f.last.steps[5].outcome,'confirmed');
    assert.equal(f.last.steps[6].outcome,'confirmed');
  } finally { await f.cleanup(); }
});

test('an unchanged LIST and premature PLAN cycle stops on its third refusal without another turn', async () => {
  const f = await loop([LIST_ROOT, PLAN, LIST_ROOT, PLAN, LIST_ROOT, PLAN, LIST_ROOT, PLAN], { fixture:'nonempty' });
  try {
    assert.match(String(f.error), /BUILD_NEEDS_YOU: Same refused action repeated/);
    assert.equal(f.schemas.length, 6);
    assert.equal(f.last.stopReason, 'cancelled');
    assert.equal(f.last.plan, undefined);
    assert.deepEqual(f.last.steps.map(s => [s.action, s.outcome]),
      Array.from({ length:3 }, () => [['LIST','confirmed'], ['PLAN','refused']]).flat());
    for (const step of f.last.steps.filter(s => s.action === 'PLAN')) assert.match(step.summary, /^BUILD_PLAN_READ_REQUIRED/);
  } finally { await f.cleanup(); }
});

test('reading after two premature plans still permits the first plan, including a read in a batch', async () => {
  const list = { action:'LIST', path:'app' };
  const read = { action:'READ', path:'app/a.js' };
  for (const recovery of [read, {version:2, actions:[list, read]}]) {
    const f = await loop([list, PLAN, list, PLAN, recovery, PLAN, FINAL]);
    try {
      assert.ifError(f.error);
      assert.equal(f.last.stopReason, 'final');
      assert.deepEqual(f.last.steps.slice(-3).map(s => [s.action,s.outcome]),
        [['READ','confirmed'], ['PLAN','confirmed'], ['FINAL','confirmed']]);
    } finally { await f.cleanup(); }
  }
});

test('new directory evidence resets a premature planning cycle', async () => {
  const list = {action:'LIST', path:'app'};
  const f = await loop([LIST_ROOT, PLAN, LIST_ROOT, PLAN, list, PLAN, list, PLAN,
    {action:'READ',path:'app/a.js'}, PLAN, FINAL], {fixture:'nonempty'});
  try {
    assert.ifError(f.error);
    assert.equal(f.last.steps.filter(s => s.summary.startsWith('BUILD_PLAN_READ_REQUIRED')).length, 4);
    assert.equal(f.last.stopReason, 'final');
  } finally { await f.cleanup(); }
});

test('repeated identical missing reads before planning stop early without creating the file', async () => {
  const missing = { action:'READ',path:'app/index.html' };
  const f = await loop([{action:'LIST',path:'app'},missing,missing,missing,missing,missing,missing,missing,PLAN,FINAL]);
  try {
    assert.match(String(f.error), /BUILD_READ_REPEATED_MISSING/);
    assert.equal(f.last.steps.filter(s => s.action==='READ').length, 3);
    assert.ok(!f.last.plan);
    await assert.rejects(fs.stat(path.join(f.root,'app/index.html')),{code:'ENOENT'});
  } finally { await f.cleanup(); }
});

test('a different missing path breaks the streak and the usual read still permits planning', async () => {
  const a={action:'READ', path:'app/index.html'};
  const b={action:'READ', path:'app/new.html'};
  const f=await loop([a,a,b,a,a,{action:'READ',path:'app/a.js'},PLAN,FINAL]);
  try {
    assert.ifError(f.error);
    assert.equal(f.last.steps[5].outcome,'confirmed');
    assert.equal(f.last.steps[6].outcome,'confirmed');
  } finally {await f.cleanup();}
});

test('batch misses use the same refusal limit as single missing reads', async () => {
  const a={action:'READ', path:'app/index.html'};
  const f=await loop([a,{version:2,actions:[a,a]},PLAN,FINAL]);
  try {
    assert.match(String(f.error),/BUILD_READ_REPEATED_MISSING/);
    assert.equal(f.last.steps.length,3);
    assert.ok(f.last.steps.every(s=>s.outcome==='refused'));
  } finally {await f.cleanup();}
});

test('finish a read-only batch before evaluating an identical missing-read streak', async () => {
  const miss={action:'READ',path:'app/index.html'};
  const found={action:'READ',path:'app/a.js'};
  const f=await loop([{version:2,actions:[miss,miss,miss,found]},PLAN,FINAL]);
  try {
    assert.ifError(f.error);
    assert.equal(f.last.steps[3].outcome,'confirmed');
    assert.equal(f.last.steps[4].outcome,'confirmed');
  } finally {await f.cleanup();}
});

test('an empty scaffold redirects a missing page read to PLAN then CREATE',async()=>{
  const messages:AIRuntimeMessage[][]=[];
  const f=await loop([{action:'READ',path:'app/index.html'},PLAN,NEW_ENTRY,FINAL],
    {fixture:'empty', freshScaffold:true, captureMessages:messages});
  try {
    assert.ifError(f.error);
    const feedback=JSON.parse(messages[1].at(-1)!.content);
    assert.match(feedback.next,/PLAN.*CREATE/);
    assert.equal(feedback.example,undefined);
    assert.ok(f.last.steps.slice(1).every(s=>s.outcome==='confirmed'));
  } finally {await f.cleanup();}
});
