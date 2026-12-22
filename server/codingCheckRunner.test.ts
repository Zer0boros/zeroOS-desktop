import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const modulePath = './codingCheckRunner.js';
const api = await import(modulePath).catch(() => null);
const native = process.platform === 'darwin';
const evidence = process.env.ZEROOS_CHECK_TEST_EVIDENCE;
let count = 0;
async function fixture(code: string, options: Record<string, number> = {}) {
  assert.ok(api?.runCodingCheck, 'Internal Coding check runner must be implemented');
  const root = await fs.mkdtemp('/private/tmp/zeroos-check-test-');
  const jobRoot = path.join(root, 'job');
  const parts = Object.fromEntries(['candidate', 'dependencies', 'runtime', 'scratch', 'output'].map(k => [k, path.join(jobRoot, k)]));
  await fs.mkdir(jobRoot, { mode: 0o700 });
  for (const directory of Object.values(parts)) await fs.mkdir(directory, { mode: 0o700 });
  const control = path.join(root, 'control'); await fs.mkdir(control, { mode: 0o700 });
  const outside = path.join(root, 'outside.txt');
  await fs.writeFile(outside, 'outside-sentinel', { mode: 0o666 });
  const depSource = path.join(root, 'external-dependency.mjs');
  await fs.writeFile(depSource, 'export const answer = 42;\n', { mode: 0o666 });
  await fs.copyFile(depSource, path.join(parts.dependencies, 'tiny.mjs'));
  await fs.writeFile(path.join(parts.candidate, 'input.txt'), 'candidate-sentinel', { mode: 0o666 });
  await fs.writeFile(path.join(parts.candidate, 'test.mjs'), code);
  const executable = path.join(parts.runtime, 'node');
  assert.ok(process.env.ZEROOS_CHECK_TEST_NODE, 'Supply the inspected standalone installed Node runtime');
  await fs.copyFile(process.env.ZEROOS_CHECK_TEST_NODE!, executable);
  await fs.chmod(executable, 0o755);
  const helper = path.join(root, 'check-helper');
  await exec('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', path.join(here, 'native/coding-check-helper.c'), '-o', helper]);
  const job = { version: 1, jobId: `synthetic-${++count}`, profileId: 'synthetic-node-foreground/v1', draftDigest: 'a'.repeat(64),
    jobRoot, candidate: parts.candidate, dependencies: parts.dependencies, runtime: parts.runtime,
    scratch: parts.scratch, output: parts.output, control, executable, helper,
    argv: [path.join(parts.candidate, 'test.mjs'), outside], limits: { wallMs: 4000, graceMs: 150, drainMs: 700, ...options } };
  const sealed = await api.sealCodingCheckJob(job);
  let receipt: any;
  return { root, job: sealed, parts, outside, depSource, run: async (signal?: AbortSignal) => {
    if(evidence) {await fs.mkdir(evidence,{recursive:true});await fs.writeFile(path.join(evidence,'active-job.json'),JSON.stringify({root,control}));}
    const names=['NODE_OPTIONS','DYLD_INSERT_LIBRARIES','ZEROOS_CHECK_PRIVATE_TOKEN'];
    const prior=names.map(n=>process.env[n]);
    // Real ambient values must not reach either watchdog or contained fixture.
    for(const name of names)process.env[name]='synthetic-not-a-secret';
    try {receipt = await api.runCodingCheck(sealed, signal);}
    finally {names.forEach((name,i)=>{if(prior[i]===undefined)delete process.env[name];else process.env[name]=prior[i];});}
    if (evidence) { await fs.mkdir(evidence, { recursive: true }); await fs.writeFile(path.join(evidence, `${job.jobId}-${path.basename(root)}.json`), JSON.stringify(receipt, null, 2)); }
    return receipt;
  }, cleanup: async () => {
    // Unknown jobs are retained until this harness verifies its bounded fixture exit.
    if (receipt?.settlement === 'unknown') return;
    await fs.rm(root, { recursive: true, force: true });
  } };
}
const options = { skip: !native, concurrency: false, timeout: 25000 };

test('native runtime and copied dependency execute a real passing Node test', options, async () => {
  const f = await fixture(`import test from 'node:test'; import assert from 'node:assert/strict'; import {answer} from '../dependencies/tiny.mjs'; test('dependency',()=>assert.equal(answer,42));`);
  try { const r = await f.run(); assert.equal(r.status, 'passed', JSON.stringify(r)); assert.equal(r.settlement, 'confirmed_foreground'); assert.match(r.stdout.text, /pass 1/); assert.equal(r.binding.draftDigest, f.job.draftDigest); assert.match(r.profileSha256, /^[a-f0-9]{64}$/); assert.equal(r.inputsUnchanged, true); }
  finally { await f.cleanup(); }
});
test('assertion failure is a real failed command with output, not unavailable', options, async () => {
  const f = await fixture(`import test from 'node:test'; import assert from 'node:assert/strict'; test('deliberate',()=>assert.equal(1,2));`);
  try { const r = await f.run(); assert.equal(r.status, 'failed'); assert.equal(r.exitCode, 1); assert.match(r.stdout.text, /fail 1/); }
  finally { await f.cleanup(); }
});
const effects = `import fs from 'node:fs'; import assert from 'node:assert/strict';
const outside=process.argv[2]; const dir=new URL('.',import.meta.url);
assert.equal(fs.readFileSync(new URL('input.txt',dir),'utf8'),'candidate-sentinel');
assert.match(fs.readFileSync(new URL('../dependencies/tiny.mjs',dir),'utf8'),/42/);
for(const file of [outside,new URL('input.txt',dir),new URL('../dependencies/tiny.mjs',dir),new URL('../runtime/node',dir)]){
  if(file===outside) assert.throws(()=>fs.readFileSync(file),e=>['EPERM','EACCES'].includes(e.code));
  assert.throws(()=>fs.appendFileSync(file,'forbidden'),e=>['EPERM','EACCES'].includes(e.code));
}
assert.throws(()=>fs.linkSync(new URL('input.txt',dir),new URL('../scratch/alias',dir)),e=>['EPERM','EACCES'].includes(e.code));
fs.symlinkSync(new URL('input.txt',dir).pathname,new URL('../scratch/symlink',dir));
assert.throws(()=>fs.appendFileSync(new URL('../scratch/symlink',dir),'forbidden'),e=>['EPERM','EACCES'].includes(e.code));
fs.unlinkSync(new URL('../scratch/symlink',dir));
fs.writeFileSync(new URL('../scratch/allowed.txt',dir),'allowed');
assert.equal(process.env.NODE_OPTIONS,undefined); assert.equal(process.env.DYLD_INSERT_LIBRARIES,undefined);
assert.equal(process.env.ZEROOS_CHECK_PRIVATE_TOKEN,undefined);
assert.throws(()=>fs.fstatSync(50)); console.log('effects-denied');`;
test('actual filesystem effects and environment are denied in parent and inherited child', options, async () => {
  const f = await fixture(effects);
  try {
    // Ordinary permissions explicitly allow the same writes outside Seatbelt.
    await fs.appendFile(f.outside, ''); await fs.appendFile(path.join(f.parts.candidate, 'input.txt'), '');
    const r = await f.run(); assert.equal(r.status, 'passed', JSON.stringify(r));
    assert.equal(await fs.readFile(f.outside, 'utf8'), 'outside-sentinel');
    assert.equal(await fs.readFile(path.join(f.parts.scratch, 'allowed.txt'), 'utf8'), 'allowed');
    assert.match(r.stdout.text, /effects-denied/);
  } finally { await f.cleanup(); }
  const child = await fixture(effects + `\nimport {spawnSync} from 'node:child_process';
if(!process.argv.includes('child')) { const r=spawnSync(process.execPath,[process.argv[1],outside,'child'],{encoding:'utf8'}); assert.equal(r.status,0,r.stderr); console.log(r.stdout); }`);
  try { const r = await child.run(); assert.equal(r.status, 'passed', JSON.stringify(r)); assert.equal((r.stdout.text.match(/effects-denied/g)||[]).length, 2); }
  finally { await child.cleanup(); }
});
test('TCP connect/listen and Unix connect/listen denied against synthetic endpoints, inherited by child', options, async () => {
  assert.ok(api?.runCodingCheck, 'Internal Coding check runner must be implemented');
  const sockets = await fs.mkdtemp('/private/tmp/zeroos-check-sockets-');
  let accepts = 0;
  const tcp = createServer(s => { accepts++; s.destroy(); }); const unix = createServer(s => { accepts++; s.destroy(); });
  const socketPath = path.join(sockets, 'server.sock');
  tcp.listen(0, '127.0.0.1'); unix.listen(socketPath); await Promise.all([once(tcp, 'listening'), once(unix, 'listening')]);
  const port = (tcp.address() as {port: number}).port;
  const code = `import net from 'node:net'; import assert from 'node:assert/strict'; import {spawnSync} from 'node:child_process';
const denied=fn=>new Promise((resolve,reject)=>{const obj=fn(); obj.on('error',e=>{try{assert.ok(['EPERM','EACCES'].includes(e.code),e.code);resolve();}catch(e){reject(e);}}); obj.on('connect',()=>{obj.destroy();reject(Error('connected'));});obj.on('listening',()=>{obj.close();reject(Error('listened'));});});
await denied(()=>net.connect(${port},'127.0.0.1')); await denied(()=>net.connect(${JSON.stringify(socketPath)}));
await denied(()=>net.createServer().listen(0,'127.0.0.1')); await denied(()=>net.createServer().listen(new URL('../scratch/socket',import.meta.url).pathname));
console.log('network-denied'); if(!process.argv.includes('child')){const r=spawnSync(process.execPath,[process.argv[1],'child'],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);console.log(r.stdout);}`;
  const f = await fixture(code);
  try { const r = await f.run(); assert.equal(r.status, 'passed', JSON.stringify(r)); assert.equal(accepts, 0); assert.equal((r.stdout.text.match(/network-denied/g)||[]).length, 2); }
  finally { await f.cleanup(); tcp.close(); unix.close(); await fs.rm(sockets, {recursive:true,force:true}); }
});
test('timeout terminates and drains foreground child even when root exits first', options, async () => {
  const f = await fixture(`import {spawn} from 'node:child_process'; const c=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'inherit'}); c.unref(); setTimeout(()=>process.exit(0),180);`, { wallMs: 3500 });
  try { const r = await f.run(); assert.equal(r.status, 'timed_out', JSON.stringify(r)); assert.equal(r.settlement, 'confirmed_foreground'); assert.ok(r.observed.length >= 2); assert.ok(r.signals.some((s:any)=>s.signal===9)); }
  finally { await f.cleanup(); }
});
test('explicit Stop drains delayed root and child without converting exit zero to PASS', options, async () => {
  const f = await fixture(`import fs from 'node:fs';import {spawn} from 'node:child_process'; spawn(process.execPath,['-e',"process.on('SIGTERM',()=>setTimeout(()=>process.exit(0),80));setInterval(()=>{},1000)"],{stdio:'inherit'});fs.writeFileSync(new URL('../scratch/ready',import.meta.url),'ready');process.on('SIGTERM',()=>setTimeout(()=>process.exit(0),100));setInterval(()=>{},1000);`);
  const stop = new AbortController();
  const stopping = (async()=>{
    const ready=path.join(f.parts.scratch,'ready');
    for(let i=0;i<320 && !await fs.stat(ready).then(()=>true,()=>false);i++)await new Promise(r=>setTimeout(r,25));
    await new Promise(r=>setTimeout(r,400));stop.abort();
  })();
  try { const r = await f.run(stop.signal); assert.equal(r.status, 'cancelled', JSON.stringify(r)); assert.equal(r.settlement, 'confirmed_foreground'); assert.ok(r.observed.length >= 2); }
  finally { await stopping; await f.cleanup(); }
});
test('output overflow is bounded and kills owned work', options, async () => {
  const f = await fixture(`setInterval(()=>process.stdout.write('x'.repeat(8192)),5)`, { outputBytes: 16384 });
  try { const r = await f.run(); assert.equal(r.status, 'limit_exceeded'); assert.equal(r.reason, 'output'); assert.ok(r.stdout.bytes > 16384); assert.ok(Buffer.byteLength(r.stdout.text) <= 32768); assert.equal(r.settlement, 'confirmed_foreground'); }
  finally { await f.cleanup(); }
});
test('generated storage and foreground process thresholds are observed, not hard quotas', options, async () => {
  const f = await fixture(`import fs from 'node:fs';fs.writeFileSync(new URL('../output/large',import.meta.url),Buffer.alloc(8192));setInterval(()=>{},1000);`, { generatedBytes: 4096 });
  try { const r = await f.run(); assert.equal(r.status, 'limit_exceeded'); assert.equal(r.reason, 'storage'); assert.ok(r.peakGeneratedBytes >= 8192); }
  finally { await f.cleanup(); }
  const p = await fixture(`import {spawn} from 'node:child_process';for(let i=0;i<3;i++)spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});setInterval(()=>{},1000);`, { processes: 2 });
  try { const r = await p.run(); assert.equal(r.status, 'limit_exceeded'); assert.equal(r.reason, 'processes'); assert.ok(r.peakProcesses > 2); assert.equal(r.settlement,'confirmed_foreground'); }
  finally { await p.cleanup(); }
});
test('per-file kernel size limit prevents unbounded generated file', options, async () => {
  const f = await fixture(`import fs from 'node:fs';const fd=fs.openSync(new URL('../output/big',import.meta.url),'w');for(let i=0;i<100;i++)fs.writeSync(fd,Buffer.alloc(8192));`, { fileBytes: 16384 });
  try { const r = await f.run(); assert.notEqual(r.status, 'passed'); assert.ok((await fs.stat(path.join(f.parts.output,'big'))).size <= 16384); assert.equal(r.settlement,'confirmed_foreground'); }
  finally { await f.cleanup(); }
});
test('missing runtime refuses execution without fallback', options, async () => {
  const f = await fixture(`import fs from 'node:fs';fs.writeFileSync(new URL('../scratch/executed',import.meta.url),'bad');`);
  try {
    await fs.rename(f.job.executable, f.job.executable + '.absent');
    const r = await f.run(); assert.equal(r.status, 'unavailable'); assert.equal(r.settlement,'not_started');
    assert.equal(await fs.stat(path.join(f.parts.scratch,'executed')).then(()=>true,()=>false),false);
  } finally { await f.cleanup(); }
});
test('changed sealed input refuses execution', options, async () => {
  const f = await fixture(`console.log('must not run')`);
  try { await fs.appendFile(path.join(f.parts.candidate,'input.txt'),'changed'); const r = await f.run(); assert.equal(r.status,'unavailable'); assert.equal(r.settlement,'not_started'); }
  finally { await f.cleanup(); }
});
test('native launcher refuses absent sandbox and actual rejected policy without fallback', options, async () => {
  const f=await fixture(`import fs from 'node:fs';fs.writeFileSync(new URL('../scratch/executed',import.meta.url),'bad');`);
  try {
    for(const args of [
      [path.join(f.root,'absent-sandbox'),'-p','(version 1)(deny default)'],
      ['/usr/bin/sandbox-exec','-p','(version 1)(deny default)(invalid-operation)'],
    ]) {
      // Exercise the real trusted launcher; no public profile-text override or
      // replacement/removal of the installed system sandbox binary is provided.
      const failure=await exec(f.job.helper,['launch',String(f.job.limits.fileBytes),...args,f.job.executable,...f.job.argv],{
        cwd:f.parts.candidate,env:{PATH:'/usr/bin:/bin',LANG:'C'},timeout:5000,
      }).then(()=>null,(e:any)=>e);
      assert.ok(failure);assert.notEqual(failure.code,0);
      assert.match(failure.stderr,/check helper exec|sandbox-exec:/);
      assert.equal(await fs.stat(path.join(f.parts.scratch,'executed')).then(()=>true,()=>false),false);
    }
  } finally {await f.cleanup();}
});
test('unrelated signaling and extra executable launch are denied against a harness-owned peer', options, async () => {
  const peer=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>console.log('term'));console.log('ready');setInterval(()=>{},1000)"],{stdio:['ignore','pipe','ignore']});
  let output='';peer.stdout.on('data',b=>{output+=b.toString();});
  await once(peer.stdout,'data');assert.match(output,/ready/);
  const f=await fixture(`import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
assert.throws(()=>process.kill(${peer.pid},'SIGTERM'),e=>e.code==='EPERM');
const r=spawnSync('/usr/bin/true',[],{encoding:'utf8'});assert.ok(r.error);assert.ok(['EPERM','EACCES'].includes(r.error.code));console.log('control-denied');`);
  try {
    const r=await f.run();assert.equal(r.status,'passed',JSON.stringify(r));assert.match(r.stdout.text,/control-denied/);assert.equal(output,'ready\n');
    // Prove the same owned target accepts SIGTERM from the uncontained harness.
    peer.kill('SIGTERM');await once(peer.stdout,'data');assert.match(output,/term/);
  } finally {const exited=once(peer,'close');peer.kill('SIGKILL');await exited;await f.cleanup();}
});
test('native launcher closes a real inherited outside-file descriptor', options, async () => {
  const f=await fixture(`import fs from 'node:fs';import assert from 'node:assert/strict';assert.throws(()=>fs.readFileSync(50));console.log('descriptor-closed');`);
  const fd=await fs.open(f.outside,'r');
  try {
    assert.equal(await fd.readFile('utf8'),'outside-sentinel');
    const stdio:any[]=Array(51).fill('ignore');stdio[1]='pipe';stdio[2]='pipe';stdio[50]=fd.fd;
    const child=spawn(f.job.helper,['launch',String(f.job.limits.fileBytes),'/usr/bin/sandbox-exec','-p',api.codingCheckProfile(f.job),f.job.executable,...f.job.argv],{
      cwd:f.parts.candidate,stdio,env:{PATH:f.parts.runtime,HOME:f.parts.scratch,TMPDIR:f.parts.scratch,LANG:'C'},
    });
    let out='',err='';child.stdout!.on('data',b=>{out+=b;});child.stderr!.on('data',b=>{err+=b;});
    const timer=setTimeout(()=>child.kill('SIGKILL'),8000);
    try {const [code]=await once(child,'close');assert.equal(code,0,err);assert.match(out,/descriptor-closed/);}
    finally {clearTimeout(timer);}
  } finally {await fd.close();await f.cleanup();}
});
test('watchdog survives simulated backend disconnect and publishes its cleanup receipt', options, async () => {
  const f = await fixture(`import fs from 'node:fs';fs.writeFileSync(new URL('../scratch/ready',import.meta.url),'ready');process.on('SIGTERM',()=>{});setInterval(()=>{},1000);`, { wallMs: 5000 });
  try {
    const jobFile=path.join(f.root,'job.json');await fs.writeFile(jobFile,JSON.stringify(f.job));
    const driver=path.join(f.root,'backend.mjs');
    await fs.writeFile(driver,`import fs from 'node:fs';import {runCodingCheck} from ${JSON.stringify(path.join(here,'codingCheckRunner.ts'))};runCodingCheck(JSON.parse(fs.readFileSync(process.argv[2],'utf8')));`);
    const backend=spawn(process.execPath,['--import',path.join(here,'../node_modules/tsx/dist/loader.mjs'),driver,jobFile],{stdio:'ignore',env:{PATH:process.env.PATH!,TSX_DISABLE_CACHE:'1'}});
    const ready=path.join(f.parts.scratch,'ready');
    for(let i=0;i<200 && !await fs.stat(ready).then(()=>true,()=>false);i++)await new Promise(r=>setTimeout(r,30));
    assert.ok(await fs.stat(ready)); const closed=once(backend,'close');backend.kill('SIGKILL');await closed;
    const receiptFile=path.join(f.job.control,'receipt.json');
    for(let i=0;i<150 && !await fs.stat(receiptFile).then(()=>true,()=>false);i++)await new Promise(r=>setTimeout(r,30));
    const r=JSON.parse(await fs.readFile(receiptFile,'utf8'));assert.equal(r.reason,'backend_disconnect');
    // Exact Run32 parent also loses a TERM-phase sample on this OS/runtime.
    // A synced UNKNOWN receipt is the required honest outcome after that loss.
    if(r.cleanup.monitoringLost){assert.equal(r.status,'unknown');assert.equal(r.settlement,'unknown');assert.equal(r.cleanup.rootExitObserved,true);assert.equal(r.cleanup.knownUnresolved.length,0);}
    else{assert.equal(r.status,'cancelled');assert.equal(r.settlement,'confirmed_foreground');}
    if(evidence)await fs.writeFile(path.join(evidence,'backend-disconnect.json'),JSON.stringify(r,null,2));
  } finally { await f.cleanup(); }
});
test('unaccounted detached child keeps settlement UNKNOWN; bounded fixture self-exits', options, async () => {
  const f = await fixture(`import {spawn} from 'node:child_process';const c=spawn(process.execPath,['-e',"setTimeout(()=>process.exit(0),1800)"],{detached:true,stdio:'inherit'});console.log('owned-detached-pid='+c.pid);c.unref();setTimeout(()=>process.exit(0),150);`, { wallMs: 4000, drainMs: 250 });
  try {
    const r = await f.run();assert.equal(r.status,'unknown',JSON.stringify(r));assert.equal(r.settlement,'unknown');
    await new Promise(r=>setTimeout(r,2000));
    const pid=r.stdout.text.match(/owned-detached-pid=(\d+)/)?.[1];assert.ok(pid,'bounded child identity must be reported');
    const observed=JSON.parse((await exec(f.job.helper,['observe',pid,pid])).stdout);
    assert.ok(observed.every((p:any)=>p.status===5),'owned bounded child must have exited before cleanup');
    await fs.rm(f.root,{recursive:true,force:true});
  } finally { await f.cleanup(); }
});
