import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
/** Standard-library fake modules only; the Python harness blocks real ML imports. */
test('Personal worker uses request-local prompt cache and safe final text without model imports',async()=>{
 const result=await promisify(execFile)('python3',['-B','server/mlxPersonalCache_test.py'],{cwd:process.cwd(),env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR},timeout:10000});
 assert.match(result.stderr,/Ran 2 tests/);assert.match(result.stderr,/OK/);
});
