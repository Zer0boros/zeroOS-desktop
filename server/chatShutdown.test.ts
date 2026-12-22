import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
const exec = promisify(execFile);
for (const mode of ['idle', 'confirmed', 'research', 'blocked', 'consequential', 'wrong-session', 'historical-coding', 'image', 'null-active', 'unknown-request', 'completed']) {
  test(`real Supervisor confirmed Chat shutdown: ${mode}`, { timeout: 30000 }, async () => {
    const tmp = await fs.mkdtemp('/private/tmp/chat-shutdown-test-');
    try {
      const { stdout } = await exec(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx', 'server/chatShutdown.worker.ts', mode],
        { cwd: process.cwd(), env: { PATH: '/usr/bin:/bin', HOME: tmp, TMPDIR: tmp }, timeout: 25000 });
      assert.match(stdout, /"clean":true/);
      assert.ok(JSON.parse(stdout.trim().split('\n').at(-1)!).root.startsWith(path.join(tmp, 'zer0-r12-lifecycle-')));
    } finally { await fs.rm(tmp, { recursive: true, force: true }); }
  });
}
