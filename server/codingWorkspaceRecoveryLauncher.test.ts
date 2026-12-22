import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { workspaceHash } from './codingWorkspaceForms.js';
const exec=promisify(execFile);
test('actual launcher fixed observer build/binding and dead-owned-API fast path leave cleanup dirty',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'r17-launcher-')),scripts=new URL('../scripts/',import.meta.url).pathname;
 const script=`import sys,json,time,subprocess,pathlib,fcntl\nsys.path.insert(0,sys.argv[1])\nimport launcher\nruntime=pathlib.Path(sys.argv[2]); binary,sha=launcher.fixed_recovery_observer(runtime)\nwith (runtime/'launcher.lock').open('a') as lock:\n fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)\n child=subprocess.Popen([sys.executable,'-c','pass'],start_new_session=True);child.wait()\n start=time.monotonic();clean=launcher.graceful_stop(child);elapsed=time.monotonic()-start\n assert clean is False and elapsed<1\n print(json.dumps(dict(kind='R17_LAUNCHER',path=binary,sha256=sha,elapsed=elapsed,clean=clean,waited=child.returncode)))\n`;
 const result=await exec('/usr/bin/python3',['-c',script,scripts,dir],{env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}}),record=JSON.parse(result.stdout);
 assert.equal(record.sha256,workspaceHash(await fs.readFile(record.path)));assert.equal(record.clean,false);assert.equal(record.waited,0);
 const observed=JSON.parse((await exec(record.path,['observe-complete',String(process.pid),String(process.pid)])).stdout);assert.equal(observed.complete,true);assert.ok(observed.identities.some((p:{pid:number})=>p.pid===process.pid));const loader=process.execArgv[process.execArgv.indexOf('--import')+1];
 const normal=await exec(process.execPath,['--experimental-test-module-mocks','--import',loader,new URL('./codingWorkspaceRecoveryLifecycle.worker.ts',import.meta.url).pathname,'normal'],{env:{...process.env,ZEROOS_RECOVERY_OBSERVER_PATH:record.path,ZEROOS_RECOVERY_OBSERVER_SHA256:record.sha256},timeout:45000});assert.match(normal.stdout,/R16_V3_LIFECYCLE/);console.log(result.stdout);console.log(normal.stdout);
});
