import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, config, fixture, sessions, fs, path, home } from './codingRuntime.fixture.js';
test('migrated audit resolves captured path after root loss and admits no audit mkdir or append', async t => {
  const f = await fixture(), replacement = await fs.mkdtemp(path.join(home, 'audit-replacement-'));
  const audit = path.join(f.root, 'coding/audit.log'); await fs.unlink(audit);
  let hit = false, fenced = false, mkdirAfter = 0, appendAfter = 0;
  const rename = fs.rename.bind(fs), mkdir = fs.mkdir.bind(fs), append = fs.appendFile.bind(fs);
  t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
    const result = await rename(...args);
    if (!hit && String(args[1]) === path.join(f.root, 'coding/store.json')) {
      const task = JSON.parse(await fs.readFile(args[1], 'utf8')).tasks[0];
      if (task?.status === 'queued') { hit = true; await config.writeConfig({ dataRoot: replacement }); fenced = true; }
    }
    return result;
  });
  t.mock.method(fs, 'mkdir', async (...args: Parameters<typeof fs.mkdir>) => { if (fenced && String(args[0]) === path.dirname(audit)) mkdirAfter++; return mkdir(...args); });
  t.mock.method(fs, 'appendFile', async (...args: Parameters<typeof fs.appendFile>) => { if (fenced && String(args[0]) === audit) appendAfter++; return append(...args); });
  await assert.rejects(coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Fence before migrated task-created audit' }), /root changed/);
  assert.equal(hit, true); assert.equal(mkdirAfter, 0); assert.equal(appendAfter, 0);
  await assert.rejects(fs.stat(audit), /ENOENT/); assert.deepEqual(await fs.readdir(replacement), []); assert.equal(await sessions.validateAgentSessions(f.root), null);
});
