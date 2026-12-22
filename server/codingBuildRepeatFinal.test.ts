import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, fixture, fs, path, responses, calls } from './codingBuild.fixture.js';

// Owner's run shape: one static page that fails a repairable final check, a
// refused FINAL, then edits that never change the failed check (no FINAL retry).
// Trailing whitespace is now stripped on write and advisory, so the still-
// blocking failure here is an inline script syntax error.
const page = '<!doctype html>\n<html>\n<head><title>Hello RGB</title></head>\n<body>\n<h1 style="color: rgb(255,0,0)">Hello, World!</h1>\n<script>const color = ;</script>\n</body>\n</html>\n';
const write = { action: 'WRITE', path: 'src/index.html', text: page };
const final = { action: 'FINAL', summary: 'Hello world RGB page is ready.' };
const edit = (from: string, to: string) => ({ action: 'EDIT', path: 'src/index.html', search: from, replace: to });
const loop = Array.from({ length: 20 }, (_, i) => i % 2 ? edit('rgb(0,255,0)', 'rgb(255,0,0)') : edit('rgb(255,0,0)', 'rgb(0,255,0)'));
const build = (projectId: string) => coding.createCodingBuildTask({ projectId, prompt: 'Build a nice looking hello world with RGB page' });

test('repeated identical final check failures after edits stop the run as failed with the real reason', async () => {
  const f = await fixture();
  responses.push(write, final, ...loop);
  const task = await build(f.project.id);
  assert.equal(task.status, 'failed');
  assert.equal(calls.length, 4, 'WRITE, refused FINAL, then two unchanged edits; no further generation');
  assert.deepEqual(task.build!.steps.map(s => [s.action, s.outcome]),
    [['WRITE', 'confirmed'], ['FINAL', 'refused'], ['EDIT', 'confirmed'], ['EDIT', 'confirmed']]);
  assert.equal(task.build!.stopReason, 'execution_failed');
  assert.equal(task.error!.why, 'BUILD_FINAL_CHECKS_FAILED');
  assert.match(task.error!.what, /^Stopped after 3 identical final check results: HTML script syntax · src\/index\.html: Classic script at HTML line 6: /);
  assert.doesNotMatch(task.error!.what, /\n/);
  assert.equal(task.build!.finalSummary, undefined); assert.equal(task.binding, undefined);
  assert.ok(task.evidence.some(e => !e.ok && e.label === 'HTML script syntax · src/index.html'));
  // The model saw the current real failure after each edit, marked unchanged.
  const feedback = JSON.parse(calls[3].at(-1)!.content);
  assert.equal(feedback.action, 'EDIT'); assert.equal(feedback.result.finalChecks.code, 'BUILD_FINAL_CHECKS_FAILED');
  assert.equal(feedback.result.finalChecks.unchanged, true);
  assert.match(feedback.result.finalChecks.failures[0].detail, /HTML line 6/);
  assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/index.html'), 'utf8'), page);
  await assert.rejects(coding.reviewTask(task.id, 'approve', '', undefined));
});

test('an edit that fixes the failed check is told to send FINAL and the run reaches review', async () => {
  const f = await fixture();
  responses.push(write, final, edit('const color = ;', 'const color = 1;'), final);
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.equal(calls.length, 4);
  const feedback = JSON.parse(calls[3].at(-1)!.content);
  assert.equal(feedback.result.finalChecks.passed, true);
  assert.ok(task.evidence.every(e => e.ok));
});

test('edits that change the failure are progress and keep the existing correction path', async () => {
  const f = await fixture();
  // The first edit turns it into a different syntax error: different result, no repeat stop.
  responses.push(write, final, edit('const color = ;', 'const color = );'), edit('const color = );', 'const color = 1;'), final);
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.equal(calls.length, 5);
});
