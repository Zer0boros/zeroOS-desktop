import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('preview recovery confines disposable paths before reads and Apply',()=>{
 const source=fileURLToPath(new URL('./preview-recovery-scope.test.py',import.meta.url));
 const result=spawnSync('/usr/bin/python3',['-B',source],{encoding:'utf8',timeout:15000});
 assert.equal(result.status,0,result.stdout+result.stderr);
 assert.match(result.stderr,/Ran 9 tests/);
});
