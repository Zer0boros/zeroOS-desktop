/** Synthetic child-launch failure only; other Coding/process owners stay real. */
import assert from 'node:assert/strict';
import * as childProcess from 'node:child_process';
import { promisify } from 'node:util';
import { mock } from 'node:test';
const original = childProcess.execFile;
const exec = promisify(original);
const replacement = Object.assign((...args: Parameters<typeof original>) => original(...args), {
  [promisify.custom]: (file: string, args: string[], options: object) => exec(
    args[0] === '--check' ? '/private/tmp/zer0-run15-nonexistent-syntax-node' : file, args, options),
});
mock.module('node:child_process', { namedExports: { ...childProcess, execFile: replacement } });
const { coding, fixture, responses, calls, fs, path, git } = await import('./codingBuild.fixture.js');
const f = await fixture();
responses.push({ action: 'CREATE', path: 'src/answer.js', text: 'const answer = 42;\n' },
  { action: 'FINAL', summary: 'Ready.' }, { action: 'FINAL', summary: 'Unreachable repair.' });
const task = await coding.createCodingBuildTask({ projectId: f.project.id, prompt: 'Synthetic unavailable syntax executable' });
assert.equal(task.status, 'failed');
assert.equal(calls.length, 2, 'A launch failure is terminal, not a model-repair opportunity.');
assert.equal(task.build!.finalSummary, undefined); assert.equal(task.binding, undefined);
assert.ok(task.evidence.some(e => !e.ok && e.label.startsWith('Node syntax unavailable')));
assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/answer.js'), 'utf8'), 'const answer = 42;\n');
assert.equal(await git(f.repo, 'status', '--porcelain'), '');
console.log('Unavailable syntax executable: retained failed candidate; no correction generation.');
