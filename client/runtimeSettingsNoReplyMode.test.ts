// 69191 R2 guard: parallel replies are always Automatic. No Settings control, help line or launch-override
// indicator may come back, and the settings contract cannot carry a reply mode.
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync, readdirSync, statSync} from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : /\.(tsx?|html)$/.test(name) ? [full] : [];
  });
}

test('no UI source offers a parallel replies mode', () => {
  // A UI label may be JSX text or a quoted title. Runtime telemetry also describes overlapping replies in ordinary prose.
  const banned = [/runtime-parallel-replies/, /[>'"`]\s*parallel replies\b/i, /replyModeLabels/, /parallelRepliesOverride/,
    /is set at launch/, /puts extra replies in the queue/, /parallelReplies\s*:/];
  for (const file of [...files(path.join(root, 'src')), ...files(path.join(root, 'personal'))]) {
    const text = readFileSync(file, 'utf8');
    for (const pattern of banned) assert.doesNotMatch(text, pattern, `${path.relative(root, file)} ${pattern}`);
  }
});

test('the runtime settings contract has no reply mode in its patch or view', () => {
  const contract = readFileSync(path.join(root, 'shared/contracts/runtimePreferences.ts'), 'utf8');
  const patch = contract.slice(contract.indexOf('export type RuntimePreferencesPatch'), contract.indexOf('export type RuntimePreferencesView'));
  const view = contract.slice(contract.indexOf('export type RuntimePreferencesView'), contract.indexOf('// Each row'));
  assert.ok(patch.length > 0 && view.length > 0);
  assert.doesNotMatch(patch + view, /parallelReplies|ParallelRepliesMode/);
});
