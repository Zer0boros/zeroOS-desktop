import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
assert.match(os.homedir(),/^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/);
const root=path.dirname(os.homedir());
for(const name of ['XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME'])assert.ok(process.env[name]?.startsWith(root+'/'));
assert.equal(fs.realpathSync(process.env.TMPDIR),path.join(root,'tmp'));
test('P3 package exact-copy and verifier provenance with synthetic artifacts',()=>{
 const r=spawnSync('/usr/bin/python3',['-B','scripts/p3-artifacts.test.py','-v'],{encoding:'utf8',timeout:30000,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
 assert.equal(r.status,0,String(r.error??'')+r.stdout+r.stderr);assert.match(r.stderr,/\nRan 12 tests in [^\n]+\n\nOK\n$/);
});
