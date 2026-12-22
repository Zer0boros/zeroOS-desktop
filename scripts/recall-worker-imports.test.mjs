// 205 S6 R7b (gate docs/architecture-gates/2026-12-07-205-recall-e5.md section 10 K2, section 13): every import of the
// Recall worker and encoder is the pinned Python's standard library, the sibling encoder, or a distribution listed in
// server/mlx-offline-component.json, through an explicit table. An unknown import name fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const FILES = ['server/semanticRecallWorker.py', 'server/semanticRecallEncoder.py'];
// Standard library modules of the pinned Python 3.12 that Recall may use. Adding one is a reviewed change.
const STANDARD_LIBRARY = new Set(['json', 'math', 'os', 'sys', 'time']);
// The worker's own sibling module.
const LOCAL = new Set(['semanticRecallEncoder']);
// Import name (top-level package) -> distribution name in server/mlx-offline-component.json.
const DISTRIBUTIONS = new Map([['mlx', 'mlx'], ['tokenizers', 'tokenizers']]);

const read = (file) => fs.readFile(new URL('../' + file, import.meta.url), 'utf8');

// Every import statement, at any indentation (imports inside functions count), with every name of `import a, b as c`.
export function importedModules(source) {
  const names = [];
  for (const line of source.split('\n')) {
    const code = line.replace(/#.*$/, '');
    const from = /^\s*from\s+([\w.]+)\s+import\b/.exec(code);
    if (from) { names.push(from[1]); continue; }
    const plain = /^\s*import\s+(.+)$/.exec(code);
    if (plain) for (const part of plain[1].split(',')) names.push(part.trim().split(/\s+as\s+/)[0].trim());
  }
  return names;
}

function verdict(name, listed) {
  if (name.startsWith('.')) return `relative import ${name}`;
  const top = name.split('.')[0];
  if (STANDARD_LIBRARY.has(top) || LOCAL.has(name)) return null;
  const distribution = DISTRIBUTIONS.get(top);
  if (!distribution) return `unknown import ${name}`;
  if (!listed.has(distribution)) return `import ${name} maps to ${distribution}, which is not in server/mlx-offline-component.json`;
  return null;
}

test('every import of the Recall worker and encoder is standard library or a distribution in server/mlx-offline-component.json', async () => {
  const component = JSON.parse(await read('server/mlx-offline-component.json'));
  const listed = new Set(component.wheels.map((wheel) => wheel.distribution));
  for (const distribution of DISTRIBUTIONS.values()) assert.ok(listed.has(distribution), distribution);
  for (const file of FILES) {
    const source = await read(file);
    const names = importedModules(source);
    assert.ok(names.length > 0, file);
    assert.deepEqual(names.map((name) => verdict(name, listed)).filter(Boolean), [], file);
    // No dynamic import that the statement parser could miss.
    assert.doesNotMatch(source, /__import__|importlib|(?<![.\w])(?:exec|eval)\(/, file);
  }
});

test('the parser sees imports inside functions and refuses an unknown or unlisted name (mutation check)', async () => {
  const component = JSON.parse(await read('server/mlx-offline-component.json'));
  const listed = new Set(component.wheels.map((wheel) => wheel.distribution));
  const worker = await read('server/semanticRecallWorker.py');
  // Neutral names; the real torch-import mutation is run on a copy and kept as RED evidence (gate C8).
  for (const injected of ['import pickle', '    import requests', 'from numpy import ndarray', 'import json, scipy', 'import mlx.nn as nn, numpy']) {
    const names = importedModules(worker + '\n' + injected + '\n');
    assert.notDeepEqual(names.map((name) => verdict(name, listed)).filter(Boolean), [], injected);
  }
});
