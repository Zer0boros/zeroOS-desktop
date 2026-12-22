import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { persistOptions } from '../src/lib/zeroos/store/persistence';

// W36 (DA11): before React mounts (and on the offline splash), the document must already
// carry the saved theme. index.html applies it from the same persisted store key.
const html = await fs.readFile(new URL('../index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
const themeScript = scripts.find(body => body.includes('dataset.theme'));

// X review L-5: the DOM is a recording Proxy. The script may only read
// document.documentElement.dataset and write dataset.theme = 'light' | 'dark'; any other read
// or write (innerHTML, insertAdjacentHTML, setAttribute, body, className, other dataset keys…)
// is recorded and fails the test even when the script's own try/catch swallows the error.
type Os = 'light' | 'dark' | 'throws' | undefined;
function run(stored: string | null | (() => never), os?: Os) {
  const violations: string[] = [];
  const writes: [string, unknown][] = [];
  const guard = <T extends object>(name: string, target: T, allowed: Record<string, unknown>) => new Proxy(target, {
    get(_t, key) {
      if (typeof key === 'string' && key in allowed) return allowed[key];
      violations.push(`get ${name}.${String(key)}`);
      return undefined;
    },
    set(_t, key) { violations.push(`set ${name}.${String(key)}`); return true; },
    defineProperty(_t, key) { violations.push(`define ${name}.${String(key)}`); return true; },
  });
  const dataset = new Proxy({} as Record<string, unknown>, {
    get(t, key) { return t[key as string]; },
    set(t, key, value) {
      writes.push([String(key), value]);
      if (key !== 'theme' || (value !== 'light' && value !== 'dark')) violations.push(`set dataset.${String(key)}=${JSON.stringify(value)}`);
      t[key as string] = value; return true;
    },
    defineProperty(_t, key) { violations.push(`define dataset.${String(key)}`); return true; },
  });
  const documentElement = guard('documentElement', {}, { dataset });
  const document = guard('document', {}, { documentElement });
  const localStorage = guard('localStorage', {}, { getItem: (key: string) => {
    if (typeof stored === 'function') return stored();
    return key === persistOptions.name ? stored : null;
  } });
  const queries: string[] = [];
  const context: Record<string, unknown> = { localStorage, document, JSON };
  if (os) context.matchMedia = (query: string) => {
    queries.push(query);
    if (os === 'throws') throw new Error('matchMedia blocked');
    return { matches: os === 'light' && query === '(prefers-color-scheme: light)' };
  };
  vm.runInNewContext(themeScript!, context);
  assert.ok(queries.every(q => q === '(prefers-color-scheme: light)'), `only the light-scheme query: ${queries}`);
  assert.deepEqual(violations, [], 'the pre-paint script touched nothing but dataset.theme');
  assert.ok(writes.length <= 1, 'at most one write');
  return writes.length ? writes[0][1] : undefined;
}
const saved = (theme: unknown) => JSON.stringify({ state: { theme }, version: persistOptions.version });

test('index.html applies the saved theme before the app (and its offline splash) renders', () => {
  assert.ok(themeScript, 'an inline pre-paint theme script exists');
  assert.ok(html.indexOf(themeScript!) < html.indexOf('/src/main.tsx'), 'runs before the app module');
  assert.ok(themeScript!.includes(`'${persistOptions.name}'`), 'reads the real persisted store key');
  assert.equal(run(saved('light')), 'light');
  assert.equal(run(saved('dark')), 'dark');
});

test('pre-paint theme script ignores missing, foreign or unreadable storage', () => {
  assert.equal(run(null), undefined);
  assert.equal(run(saved('<img>')), undefined);
  assert.equal(run('{not json'), undefined);
  assert.equal(run(() => { throw new Error('storage blocked'); }), undefined);
});

test('pre-paint theme script never applies a raw or look-alike value (L-5)', () => {
  for (const theme of ['Dark', 'LIGHT', ' light', 'light ', 'dark"><script>alert(1)</script>', "light' onload='x", '"dark"', '', 'system', 0, 1, true, null, ['light'], { toString: 'light' }, { valueOf: 'dark' }]) {
    assert.equal(run(saved(theme)), undefined, `ignored: ${JSON.stringify(theme)}`);
  }
  // Prototype-shaped payloads: JSON.parse makes "__proto__"/"constructor" own keys, never the theme.
  for (const raw of [
    '{"state":{"__proto__":{"theme":"light"}}}',
    '{"__proto__":{"state":{"theme":"light"}}}',
    '{"state":{"constructor":{"prototype":{"theme":"light"}}}}',
    '{"state":{"theme":{"__proto__":"light"}}}',
    '{"state":"light"}', '["light"]', '"light"', 'null', '{}', '{"state":null}',
  ]) assert.equal(run(raw), undefined, `ignored: ${raw}`);
});

test('meta charset stays within the first 1024 bytes and before any inline script (L-6)', () => {
  // HTML spec: the encoding declaration must be within the first 1024 bytes of the document.
  const bytes = Buffer.from(html, 'utf8');
  const at = bytes.indexOf('<meta charset="UTF-8"');
  assert.ok(at >= 0, 'the charset declaration exists');
  assert.ok(at + '<meta charset="UTF-8" />'.length <= 1024, `charset declaration ends at byte ${at + 24}`);
  const head = html.slice(html.indexOf('<head>') + '<head>'.length);
  assert.match(head, /^\s*<meta charset="UTF-8" \/>/, 'it is the first child of <head>, ahead of the inline scripts');
});

test('with nothing valid stored, the pre-paint script follows prefers-color-scheme (W56)', () => {
  assert.equal(run(null, 'light'), 'light');
  assert.equal(run(null, 'dark'), undefined, 'OS dark keeps the dark CSS default');
  assert.equal(run(null, 'throws'), undefined);
  assert.equal(run(null), undefined, 'no matchMedia: dark default');
  assert.equal(run('{not json', 'light'), 'light');
  assert.equal(run(saved('system'), 'light'), 'light');
  assert.equal(run(() => { throw new Error('storage blocked'); }, 'light'), 'light');
});

test('a stored theme wins over prefers-color-scheme (W56)', () => {
  assert.equal(run(saved('dark'), 'light'), 'dark');
  assert.equal(run(saved('light'), 'dark'), 'light');
  assert.equal(run(saved('light'), 'throws'), 'light');
});
