import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createIsolatedRun} from './validate-safe.mjs';

test('native launcher failed-start result retains cleanup and finalization proof', async () => {
  const root=fileURLToPath(new URL('../',import.meta.url));
  const run=await createIsolatedRun(root);
  try {
    // Python fixture injects child/process, endpoint, selection-lock and command
    // boundaries. Its actual files are exclusively its disposable temporary root.
    const result=spawnSync(process.env.ZEROOS_TEST_PYTHON ?? '/usr/bin/python3',
      ['-B','native/zeroos/tests/launcher_result_test.py'],
      {cwd:root,env:run.env,encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
    assert.equal(result.error,undefined);
    assert.equal(result.status,0,result.stdout+result.stderr);
  } finally {await run.cleanup();}
});
