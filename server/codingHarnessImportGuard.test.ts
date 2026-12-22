/**
 * The private developer catalogue, fixtures and CLI stay under server/codingHarness/ and outside
 * release and source packaging. The product's fixed Model Tester uses only the separately shared runner.
 * Reads files only; runs nothing.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = process.cwd();
const HARNESS = path.join(ROOT, 'server', 'codingHarness');
const SCANNED = ['server', 'shared', 'src', 'client', 'personal', 'scripts'];
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"`]([^'"`]+)['"`]/g;

async function* sources(dir: string): AsyncGenerator<string> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.') || full === HARNESS) continue;
      yield* sources(full);
    } else if (/\.(?:[cm]?[jt]sx?)$/.test(entry.name)) yield full;
  }
}

test('nothing outside server/codingHarness imports it', async (t) => {
  if (!(await fs.stat(HARNESS).catch(() => null))) { t.skip('harness folder absent (source package)'); return; }
  const offenders: string[] = [];
  let scanned = 0;
  for (const top of SCANNED) {
    for await (const file of sources(path.join(ROOT, top))) {
      scanned++;
      const text = await fs.readFile(file, 'utf8');
      for (const match of text.matchAll(SPECIFIER)) {
        const spec = match[1];
        const resolved = spec.startsWith('.') ? path.resolve(path.dirname(file), spec) : spec;
        if (/(?:^|[\\/])codingHarness(?:[\\/]|$)/i.test(resolved)) offenders.push(`${path.relative(ROOT, file)} -> ${spec}`);
      }
    }
  }
  assert.ok(scanned > 500, `scanned ${scanned} source files`);
  assert.deepEqual(offenders, []);
});

test('the release copy rule still leaves server/codingHarness/ out', async () => {
  const release = await fs.readFile(path.join(ROOT, 'scripts', 'desktop_release.py'), 'utf8');
  assert.match(release, /^NOT_SHIPPED_PREFIXES=\([^)]*'server\/codingHarness\/'[^)]*\)$/m);
});
