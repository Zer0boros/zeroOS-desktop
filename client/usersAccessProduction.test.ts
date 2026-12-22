import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith('@/') ? join(root, 'src', spec.slice(2)) : spec.startsWith('.') ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function productionGraph() {
  const seen = new Set<string>();
  const queue = [join(root, 'src/main.tsx'), join(root, 'src/zer0/main.tsx')];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file) || !/\.(ts|tsx)$/.test(file)) continue;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|import\s*['"]([^'"]+)['"]/g)) {
      const next = resolveImport(file, match[1] ?? match[2] ?? match[3]);
      if (next) queue.push(next);
    }
  }
  return [...seen].map((file) => relative(root, file));
}

test('production entry graph includes the Users & Access views but never the preview harness or fixtures', () => {
  const graph = productionGraph();
  assert.ok(graph.includes('src/components/zeroos/users-access/UsersAccessBoard.tsx'), 'RB3 board');
  assert.ok(graph.includes('src/lib/zeroos/usersAccessApi.ts'));
  assert.ok(graph.includes('src/components/zeroos/users-access/PersonalAccessView.tsx'), 'desktop own sessions stay');
  for (const retired of ['PersonalSignInView', 'HealthSyncSettings']) {
    assert.equal(graph.some((file) => file.includes(retired)), false, `${retired} is not in the production graph`);
  }
  assert.deepEqual(graph.filter((file) => !file.startsWith('src/') && !file.startsWith('shared/')), ['client/personalClient.ts'], 'only the existing signed Personal transport may cross the source-folder boundary');
  for (const file of graph) {
    const source = readFileSync(join(root, file), 'utf8');
    assert.doesNotMatch(source, /createSyntheticAdapter|users-access-preview|\(synthetic\)/, file);
  }
});

test('production build inputs are only the two app pages', () => {
  const config = readFileSync(join(root, 'vite.config.ts'), 'utf8');
  assert.match(config, /zeroOS: fileURLToPath\(new URL\("\.\/index\.html"/);
  assert.match(config, /zer0: fileURLToPath\(new URL\("\.\/zer0\.html"/);
  assert.doesNotMatch(config, /users-access-preview/);
});

test('no production query parameter or browser storage can select another adapter', () => {
  const files = [
    'src/lib/zeroos/usersAccess.ts', 'src/lib/zeroos/usersAccessApi.ts',
    ...readdirSync(join(root, 'src/components/zeroos/users-access')).map((name) => `src/components/zeroos/users-access/${name}`),
  ];
  for (const file of files) {
    const source = readFileSync(join(root, file), 'utf8');
    assert.doesNotMatch(source, /localStorage|sessionStorage|location\.|URLSearchParams|indexedDB|document\.cookie|zeroos_identity/, file);
    assert.doesNotMatch(source, /XMLHttpRequest|EventSource|WebSocket/, file);
    if (file === 'src/lib/zeroos/usersAccessApi.ts') {
      // The adapter may call only the closed Identity endpoints on the local API origin.
      assert.deepEqual(source.match(/127\.0\.0\.1:\d+/g), ['127.0.0.1:8787']);
      assert.doesNotMatch(source, /["'`]\/[a-z]/i, 'no endpoint literal outside shared/contracts/identity.ts');
      assert.match(source, /IDENTITY_ENDPOINTS/);
    } else {
      assert.doesNotMatch(source, /fetch\(|127\.0\.0\.1/, `${file} must not guess endpoints`);
    }
  }
  const contract = readFileSync(join(root, 'shared/contracts/identity.ts'), 'utf8');
  assert.deepEqual([...contract.matchAll(/'(\/identity\/[a-z]+)'/g)].map((m) => m[1]),
    ['/identity/context', '/identity/directory', '/identity/sessions', '/identity/activity', '/identity/review', '/identity/commit']);
  const graph = productionGraph();
  assert.equal(graph.some((file) => /identity\.fixture|identity-preview|^server\//.test(file)), false, 'no server code, fixture or test entry in the client graph');
  const providers = productionGraph().filter((file) => !file.endsWith('users-access/shared.tsx'))
    .filter((file) => readFileSync(join(root, file), 'utf8').includes('UsersAccessAdapterProvider'));
  assert.deepEqual(providers, [], 'only the excluded preview entry supplies a non-production adapter');
});
