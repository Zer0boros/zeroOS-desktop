import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('qualification OS-account/root gate fixtures (no credentials or services)',()=>{
 const result=spawnSync('/usr/bin/python3',['-B',fileURLToPath(new URL('./qualification_test.py',import.meta.url))],{encoding:'utf8'});
 assert.equal(result.status,0,result.stdout+result.stderr);
});
