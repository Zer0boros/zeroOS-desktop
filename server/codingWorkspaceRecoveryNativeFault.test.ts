import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec=promisify(execFile);
test('production observe-complete C refuses native query/coverage failures before any complete output',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'r17-native-fault-')),source=new URL('./native/coding-check-helper.c',import.meta.url).pathname,shim=new URL('./codingWorkspaceRecoveryNativeFault.fixture.c',import.meta.url).pathname;
 const object=path.join(dir,'observer.o');
 await exec('/usr/bin/clang',['-Wall','-Wextra','-Werror','-O2','-Dproc_listpids=fixture_listpids','-Dproc_pidinfo=fixture_pidinfo','-c',source,'-o',object]);
 for(const fault of [1,2,3,4,5]) {
  const binary=path.join(dir,'fault-'+fault);await exec('/usr/bin/clang',['-Wall','-Wextra','-Werror','-O2','-DFIXTURE_FAULT='+fault,shim,object,'-o',binary]);
  await assert.rejects(exec(binary,['observe-complete',String(process.pid),String(process.pid)]),(e:unknown)=>{const error=e as {code:number;stdout:string};assert.equal(error.code,71);assert.equal(error.stdout,'');return true;});
 }
 console.log(JSON.stringify({kind:'R17_NATIVE_FAULTS',dir,faults:['list EPERM','truncated enumeration','misaligned enumeration','pidinfo EPERM','pidinfo omitted/no errno'],proof:'actual production C with link-time return-value shim; positive queries use real Mac libproc'}));
});
