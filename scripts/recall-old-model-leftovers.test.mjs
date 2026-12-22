import {readPublicGuardFiles} from './repository-privacy.mjs';
// 205 S6 R7 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md sections 13 and 16). Walks the source tree without
// git (skipping dependencies, the Git folder and build or cache outputs) and counts, per file, the lines that match the
// section 16 leftover patterns. Every hit must be on the allow-list below with its exact count and reason; any other file
// or count fails. Pattern E (the old approval flag) is a subset of A and is covered by it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATE = 'docs/architecture-gates/2026-12-07-205-recall-e5.md';
const SKIP = new Set(['node_modules', '.git', 'relative-home', '__pycache__', 'receipts', 'dist', 'build', '.build', 'DerivedData', '.vite']);
// The old model's identity and library, and the libraries the Recall worker must not import (one line: the gate's one allowed pattern line).
const OLD = { A: /minilm|l6-v2|1110a243|53aa5117/i, B: /sentence[-_ ]transformers|SentenceTransformer/i, forbidden: ['torch', 'transformers', 'huggingface_hub', 'sentence_transformers'] };
const PATTERNS = {
  A: OLD.A,
  B: OLD.B,
  C: /(?:import|from) torch/,
  F: /maxSeqLength\s*:\s*256|max_length\s*=\s*256/,
  G: /0\.67(?![0-9])/,
};
const G_SCOPE = ['server/', 'scripts/', 'shared/', 'client/', 'src/'];

// file -> pattern -> [count, reason]
const ALLOWED = {
  'CHANGELOG.md': { A: [2, 'history line (2 October 2026) and the S6 entry'], B: [1, 'history line (2 October 2026) names the old library-qualified model id; present before S6, missed by the gate table'] },
  'docs/U28-FRESH-SETUP.md': { A: [1, 'one dated S6 note naming the old model'] },
  'docs/incidents/ongoing/CHAT-FIRST-REPLY-LATENCY-01.md': { A: [1, 'history (measured with the old model)'] },
  [GATE]: { A: [20, 'the gate itself'], B: [8, 'the gate itself'], C: [5, 'the gate itself'], F: [3, 'the gate itself'] },
  'scripts/recall-old-model-leftovers.test.mjs': { A: [1, 'this guard: the one pattern line'], B: [1, 'this guard: the same pattern line'] },
  'server/fixtures/recall-e5/pre-s6-model.json': { A: [1, 'the one-line old-metadata fixture used by R2 and R3 (the gate placed it in the R3 test file)'], B: [1, 'same line: the old model id includes its library name'] },
  'server/fixtures/recall-e5/make_gold.py': { B: [5, 'gold maker, runs only with the official stack, never shipped'], C: [1, 'gold maker imports torch, never shipped'] },
  'server/fixtures/recall-e5/RECORD.md': { B: [1, 'gold provenance record'] },
  'server/fixtures/recall-e5/recall-e5-gold.json': { B: [1, 'gold provenance field'] },
  'server/fixtures/recall-e5/wheels-SHA256.txt': { B: [1, 'gold maker wheel list'] },
  'server/fixtures/recall-e5/wheels-SIZE.txt': { B: [1, 'gold maker wheel list'] },
  'server/mlxSandboxSmoke.test.ts': { B: [2, 'environment-variable filter and the one-line import-blocker list (R6)'] },
  'server/semanticRecallFloor.test.ts': { G: [1, 'R8 names the old floor only to assert it is gone (section 9, lead 26 option E)'] },
};

async function* walk(directory) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

async function leftovers() {
  const found = {};
  for await (const full of walk(ROOT)) {
    const bytes = await fs.readFile(full);
    if (bytes.includes(0)) continue; // binary, as git grep -I
    const relative = path.relative(ROOT, full).split(path.sep).join('/');
    const lines = bytes.toString('utf8').split('\n');
    for (const [name, pattern] of Object.entries(PATTERNS)) {
      if (name === 'G' && !G_SCOPE.some((prefix) => relative.startsWith(prefix))) continue;
      const count = lines.filter((line) => pattern.test(line)).length;
      if (count) (found[relative] ??= {})[name] = count;
    }
  }
  return found;
}

test('no old Recall model reference outside the allow-list', async () => {
  const found = await leftovers();
  const expected = Object.fromEntries(Object.entries(ALLOWED).map(([file, patterns]) =>
    [file, Object.fromEntries(Object.entries(patterns).map(([name, [count]]) => [name, count]))]));
  const packaged = await readPublicGuardFiles(ROOT);
  if (packaged) {
    assert.ok(!packaged.some(([name]) => /^docs\/U28-FRESH-SETUP/i.test(name)));
    delete expected['docs/U28-FRESH-SETUP.md'];
  }
  assert.deepEqual(found, expected);
});

test('Recall worker and encoder import none of the libraries forbidden by gate K2', async () => {
  for (const file of ['server/semanticRecallWorker.py', 'server/semanticRecallEncoder.py']) {
    const source = await fs.readFile(path.join(ROOT, file), 'utf8');
    for (const library of OLD.forbidden) {
      assert.doesNotMatch(source, new RegExp(`^\\s*(?:import|from)\\s+${library}\\b`, 'm'), `${file} imports ${library}`);
    }
    // Section 16 D: no mention at all of the old stack's libraries or classes.
    assert.doesNotMatch(source, /torch|transformers|huggingface|AutoModel|AutoTokenizer/, file);
  }
});

test('C9 baseline names the e5 model and this gate', async () => {
  const pinned = JSON.parse(await fs.readFile(path.join(ROOT, 'scripts/installer-store-versions-205.test.json'), 'utf8'));
  const entries = pinned.inventory.files;
  const byFile = (file) => entries.filter((entry) => entry.file === file && entry.literals);
  const [execution] = byFile('server/semanticExecution.ts');
  assert.deepEqual(execution, { file: 'server/semanticExecution.ts', literals: { 'schemaVersion!==1': 1, 'schemaVersion:1': 4, 'tag:zeroos-mlx-bert-v1': 1 }, since: GATE });
  assert.deepEqual(byFile('server/semanticRecallEncoder.py'), [{ file: 'server/semanticRecallEncoder.py', literals: { 'tag:zeroos-mlx-bert-v1': 1 }, since: GATE }]);
  const index = pinned.constants.find((entry) => entry.name === 'SEMANTIC_INDEX_VERSION');
  assert.deepEqual(index, { file: 'server/semanticRecall.ts', name: 'SEMANTIC_INDEX_VERSION', value: 2, since: '205-A baseline' });
  const model = JSON.parse(await fs.readFile(path.join(ROOT, 'server/semanticModelReference.json'), 'utf8'));
  assert.equal(model.modelId, 'intfloat/multilingual-e5-small');
  assert.equal(model.revision, '614241f622f53c4eeff9890bdc4f31cfecc418b3');
});
