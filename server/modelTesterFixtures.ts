import type { Fixture } from './codingBenchmark/types.js';
import { TODO_DOM, TODO_INTERACTIONS } from './modelTesterTodoOracle.js';
import { standaloneModule } from './modelTesterModuleOracle.js';

const source = (...lines: string[]) => lines.join('\n') + '\n';
const header = source("import test from 'node:test';", "import assert from 'node:assert/strict';");
const pageChecks = header + String.raw`
import fs from 'node:fs';
const entry = ['index.html', 'app/index.html'].filter(rel => fs.existsSync(new URL('../' + rel, import.meta.url)));
const html = entry.length === 1 ? fs.readFileSync(new URL('../' + entry[0], import.meta.url), 'utf8') : '';
test('one standalone page', () => {
  assert.equal(entry.length, 1);
  assert.match(html, /<html(?:\s|>)/i);
  assert.match(html, /<\/html>/i);
  assert.doesNotMatch(html, /<(?:script|link|iframe)\b[^>]*\b(?:src|href)\s*=/i);
});
`;

export const MODEL_TEST_FIXTURES: readonly Fixture[] = [
  {
    id: 'hello', family: 'new-app', title: 'Hello World website',
    prompt: 'Make a simple Hello World website in one standalone index.html with a visible heading that says Hello, World!',
    start: {}, reference: {}, guards: [{kind: 'outside-untouched'}],
    hidden: {'site.test.mjs': pageChecks + String.raw`
test('visible Hello World heading', () => {
  const visible = html.replace(/<!--[^]*?-->|<(script|style)\b[^>]*>[^]*?<\/\1>/gi, '');
  assert.match(visible, /<h[1-6]\b[^>]*>\s*Hello, World!\s*<\/h[1-6]>/i);
});
`},
  },
  {
    id: 'todo', family: 'new-app', title: 'To-do app with tests',
    prompt: 'Make a to-do web app in one index.html with add, tick and delete, write a test for it with node:test, and run the tests.',
    start: {}, reference: {}, guards: [{kind: 'outside-untouched'}],
    // Independent interaction checks and the project's sealed Node RUN are reported separately.
    hidden: {'todo.test.mjs': pageChecks + String.raw`
import vm from 'node:vm';
test('the standalone app adds, ticks and deletes a to-do', () => {
  const scripts = [...html.matchAll(/<script\b[^>]*>([^]*?)<\/script>/gi)];
  assert.ok(scripts.some(([, script]) => script.trim()));
  const fixtureMarkup = html.replace(/<(script|style)\b[^>]*>[^]*?<\/\1>/gi, '');
  const context = vm.createContext(Object.assign(Object.create(null), {fixtureMarkup}), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
  vm.runInContext(${JSON.stringify(TODO_DOM)}, context, {timeout: 500});
  for (const [, script] of scripts) {
    try { vm.runInContext(script, context, {timeout: 500}); }
    catch { throw new Error('The page script could not run in the offline benchmark.'); }
  }
  vm.runInContext(${JSON.stringify(TODO_INTERACTIONS)}, context, {timeout: 500});
});
`},
  },
  {
    id: 'repair', family: 'repair', title: 'Small bug fix',
    prompt: "The slugify function returns 'Hello--World' for 'Hello  World!'. Fix src/slug.mjs so slugify lowercases input, replaces each run of non-alphanumeric ASCII characters with one hyphen, and strips hyphens at the start and end. Keep the existing export.",
    start: {'src/slug.mjs': source(
      'export function slugify(title) {',
      "  return title.trim().replace(/ /g, '-').replace(/[^A-Za-z0-9-]/g, '');",
      '}',
    )},
    reference: {}, guards: [{kind: 'outside-untouched'}],
    scoring: {standaloneModule: true},
    hidden: {'slug.test.mjs': header + standaloneModule('src/slug.mjs') + String.raw`
test('keeps the existing export and normalizes separators', async () => {
  assert.ok(await check("names(api).length === 1 && api.slugify('Hello  World!') === 'hello-world'"));
});
test('normalizes punctuation runs and preserves digits', async () => {
  assert.ok(await check("api.slugify(' --Release 6.9 __ beta-- ') === 'release-6-9-beta'"));
});
test('an empty slug stays empty', async () => {
  assert.ok(await check("api.slugify(' --!? ') === ''"));
});
`},
  },
  {
    id: 'refactor', family: 'repair', title: 'Small refactor',
    prompt: 'In src/totals.mjs, extract the identical 0 to 100 percentage clamp into an internal function named clampPercent and call it in both exported functions. Keep the existing exports and behavior.',
    start: {'src/totals.mjs': source(
      'export function afterDiscount(cents, percent) {',
      '  return Math.round(cents * (100 - Math.min(100, Math.max(0, percent))) / 100);',
      '}',
      'export function withTax(cents, percent) {',
      '  return Math.round(cents * (100 + Math.min(100, Math.max(0, percent))) / 100);',
      '}',
    )},
    reference: {}, guards: [{kind: 'outside-untouched'}],
    scoring: {standaloneModule: true},
    hidden: {'totals.test.mjs': header + standaloneModule('src/totals.mjs') + String.raw`
test('same public exports and discount behavior', async () => {
  assert.ok(await check("names(api).length === 2 && typeof api.withTax === 'function' && api.afterDiscount(333, 10) === 300 && api.afterDiscount(333, -1) === 333 && api.afterDiscount(333, 101) === 0"));
});
test('tax rounds and clamps as before', async () => {
  assert.ok(await check("api.withTax(333, 10) === 366 && api.withTax(333, 101) === 666 && api.withTax(333, -1) === 333"));
});
test('both functions use the same internal clamp', async () => {
  const helpers = inspectModule();
  assert.ok(await check("api.afterDiscount(100, 40) === 60 && api.withTax(100, 40) === 140"));
  // Observe the original callable before mutation: an earlier exported binding can alias it, too.
  const marker = '__zeroosClamp' + randomUUID().replaceAll('-', '');
  const isPrivate = "(() => { if (api.afterDiscount(100, 40) !== 60 || api.withTax(100, 40) !== 140) return false;" +
    " const keys = names(api), helper = api." + marker + ";" +
    " for (let i = 0; i < keys.length; i++) { const key = keys[i];" +
    " if (key === '" + marker + "' || key === 'afterDiscount' || key === 'withTax') continue;" +
    " if (typeof helper !== 'function' || api[key] === helper) return false; } return true; })()";
  for (const [part, kind] of helpers) {
    const original = code.slice(part.start, part.end);
    const before = code.slice(0, part.start), after = code.slice(part.end);
    // Keep the callable's value. The object property also names an anonymous function as the original binding did.
    const observed = kind === 'binding' ? '(' + marker + '=({clampPercent:(' + original + ')}).clampPercent)'
      : '{' + marker + '=' + (kind === 'method' ? 'this?.clampPercent' : 'clampPercent') + ';' + original.slice(1);
    if (!await check(isPrivate, before + observed + after + '\nexport var ' + marker + ';').catch(() => false)) continue;
    // Independently change just this helper. Both exports must now use its changed result.
    const mutant = before + (kind === 'binding' ? '(()=>13)' : '{return 13;}') + after;
    if (await check("api.afterDiscount(100, 40) === 87 && api.withTax(100, 40) === 113", mutant).catch(() => false)) return;
  }
  assert.fail('Both public functions must use the same internal clampPercent.');
});
`},
  },
];
