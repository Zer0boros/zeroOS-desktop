/** REVIEW2 L4 server half. Routine-safe: a synthetic random value (never printed), local child processes only. */
import assert from 'node:assert/strict';
import {spawnSync,execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {Worker} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {takeLauncherSession,LAUNCHER_SESSION_ENV} from './launcherSession.js';

const probe=`process.stdout.write(String(${JSON.stringify(LAUNCHER_SESSION_ENV)} in process.env))`;
test('the secret is read once and no spawned child, execFile helper or worker inherits it',async t=>{
  const synthetic=randomBytes(24).toString('base64url'),before=process.env[LAUNCHER_SESSION_ENV];
  t.after(()=>{if(before===undefined)delete process.env[LAUNCHER_SESSION_ENV];else process.env[LAUNCHER_SESSION_ENV]=before;});
  process.env[LAUNCHER_SESSION_ENV]=synthetic;
  const child=()=>spawnSync(process.execPath,['-e',probe],{env:{...process.env},encoding:'utf8'}).stdout;
  assert.equal(child(),'true','control: before the take, a child inherits it');
  assert.equal(takeLauncherSession()===synthetic,true,'the server reads the value');
  assert.equal(LAUNCHER_SESSION_ENV in process.env,false);
  assert.equal(child(),'false','spawn with {...process.env} (recall worker, Backup scripts, Tailscale CLI)');
  assert.equal(spawnSync(process.execPath,['-e',probe],{encoding:'utf8'}).stdout,'false','spawn with the default env');
  assert.equal(execFileSync(process.execPath,['-e',probe],{encoding:'utf8'}),'false','execFile with no env');
  const seen=await new Promise<string>((resolve,reject)=>{const w=new Worker(`require('node:worker_threads').parentPort.postMessage(String(${JSON.stringify(LAUNCHER_SESSION_ENV)} in process.env))`,{eval:true});w.once('message',resolve);w.once('error',reject);});
  assert.equal(seen,'false','worker thread');
  assert.equal(takeLauncherSession(),undefined,'a second read gets nothing');
});
test('server/index.ts takes the secret through takeLauncherSession and nothing else under server/ (recursively) reads it',()=>{
  const dir=path.dirname(fileURLToPath(import.meta.url));
  const index=fs.readFileSync(path.join(dir,'index.ts'),'utf8');
  assert.match(index,/const SESSION_SECRET = takeLauncherSession\(\) \?\?/);
  // Audit R2-2: every source file under server/, recursively (routes/ and other subfolders), excluding tests and fixtures.
  const sources=(fs.readdirSync(dir,{recursive:true}) as string[]).map(n=>n.split(path.sep).join('/'))
    .filter(n=>/\.(?:[cm]?[jt]sx?)$/.test(n)&&!/\.(?:test|fixture)\.|(?:^|\/)(?:fixtures?|__fixtures__|testSupport)(?:\/|$)|testSupport\./.test(n)&&!n.split('/').includes('node_modules'));
  assert.ok(sources.some(n=>n.includes('/')),'subfolders are scanned');
  assert.ok(sources.includes('index.ts')&&!sources.some(n=>n.includes('.test.')));
  const readers=sources.filter(n=>n!=='launcherSession.ts'&&fs.readFileSync(path.join(dir,n),'utf8').includes(LAUNCHER_SESSION_ENV));
  assert.deepEqual(readers,[]);
});
