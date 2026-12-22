import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCOPED_FILES = [
  'server/conversations.ts',
  'server/documentExtraction.ts',
  'server/knowledgePdfPages.ts',
  'server/importedSkills.ts',
  'server/routes/importedSkills.ts',
  'server/personalImageEngine.ts',
  'server/personalImagine.ts',
  'server/privateListener.ts',
] as const;

const FORBIDDEN_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: '"this Mac"', pattern: /\bthis Mac\b/ },
  { label: '"the Mac"', pattern: /\bthe Mac\b/i },
  { label: '"macOS" in user-facing string', pattern: /['"`][^'"`\n]*\bmacOS\b[^'"`\n]*['"`]/ },
  { label: '"on-device" in user-facing string', pattern: /['"`][^'"`\n]*\bon-device\b[^'"`\n]*['"`]/i },
  { label: '"device" in user-facing prose', pattern: /['"`](?:[^'"`\n]*\s[^'"`\n]*\bdevice\b|\bdevice\b[^'"`\n]*\s)[^'"`\n]*['"`]/i },
  { label: '"iPhone" in user-facing string', pattern: /['"`][^'"`\n]*\biPhone\b[^'"`\n]*['"`]/ },
];

test('217 user-visible server strings contain no Mac, macOS, device, or iPhone wording in the 8 swept files', async () => {
  const hits: string[] = [];
  for (const rel of SCOPED_FILES) {
    const content = await fs.readFile(path.join(root, rel), 'utf8');
    const lines = content.split('\n');
    lines.forEach((line, idx) => {
      if (/^\s*\/\//.test(line)) return;
      for (const { label, pattern } of FORBIDDEN_PATTERNS) {
        if (pattern.test(line)) {
          hits.push(`${rel}:${idx + 1} matched ${label}: ${line.trim()}`);
        }
      }
    });
  }
  assert.deepEqual(hits, [], `Unexpected Mac/macOS/device/iPhone user-visible strings:\n${hits.join('\n')}`);
});
