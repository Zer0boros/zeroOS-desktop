import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { execFile as realExecFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
const children: ChildProcess[]=[];
// Replace only the fixed executable with a controlled local process; keep Node's
// actual AbortSignal/execFile/close behavior and the Coding helper under test.
const redirected=Object.assign(()=>{throw new Error('Expected promisified invocation');},{
 [promisify.custom]:(file:string,args:string[],options:object)=>{
  assert.equal(file,'/usr/bin/git');
  assert.ok(['--show-toplevel','HEAD'].includes(args.at(-1)!));
  assert.deepEqual(args.slice(-2),['rev-parse',args.at(-1)]);
  const pending=promisify(realExecFile)(process.execPath,['-e',"process.on('SIGTERM',()=>setTimeout(()=>process.exit(0),120));process.stdout.write('ready');setInterval(()=>{},1000)"],options);
  children.push(pending.child);return pending;
 }
});
mock.module('node:child_process',{namedExports:{execFile:redirected,spawn:()=>assert.fail('Unexpected bundle subprocess')}});
// Discovery now awaits tool verification before execFile. Resolve it without probing the host.
mock.module('./codingDeveloperTools.js',{namedExports:{verifiedCodingGit:async()=>'/usr/bin/git'}});
const {codingGitTopLevel,codingGit}=await import('./codingGit.js');
test('1D Coding discovery cancellation waits for exact child close and leaves another invocation alive',async()=>{
 const owned=new AbortController(),other=new AbortController();
 const first=codingGitTopLevel('/private/tmp',owned.signal);let settled=false;
 const rejected=assert.rejects(first).then(()=>{settled=true;});
 const second=codingGitTopLevel('/private/tmp',other.signal);const secondRejected=assert.rejects(second);
 try {
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(children.length, 2);
  await Promise.all(children.map(c=>once(c.stdout!,'data')));
  const firstClosed=new Promise<void>(r=>children[0].once('close',()=>r()));owned.abort();
  await new Promise<void>(r=>setImmediate(r));assert.equal(settled,false);
  process.kill(children[1].pid!,0);assert.equal(children[1].killed,false);
  await firstClosed;await rejected;assert.equal(settled,true);
 } finally {other.abort();await secondRejected;}
});

test('ordinary fixed Coding Git cancellation waits for its exact child close while another helper remains alive', async () => {
 const firstIndex = children.length, owned = new AbortController(), other = new AbortController();
 const first = codingGit('/private/tmp', ['rev-parse', 'HEAD'], 5_000, 4096, owned.signal);
 let settled = false;
 const firstRejected = assert.rejects(first, { name: 'AbortError' }).then(() => { settled = true; });
 const second = codingGitTopLevel('/private/tmp', other.signal), secondRejected = assert.rejects(second);
 await new Promise<void>(resolve => setImmediate(resolve));
 const firstChild = children[firstIndex], otherChild = children[firstIndex + 1];
 try {
  await Promise.all([once(firstChild.stdout!, 'data'), once(otherChild.stdout!, 'data')]);
  const firstClosed = new Promise<void>(resolve => firstChild.once('close', () => resolve()));
  owned.abort();
  assert.equal(firstChild.killed, true);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  process.kill(otherChild.pid!, 0); assert.equal(otherChild.killed, false);
  await firstClosed; await firstRejected; assert.equal(settled, true);
  process.kill(otherChild.pid!, 0); assert.equal(otherChild.killed, false);
 } finally {
  owned.abort(); other.abort();
  if (!firstChild.killed) firstChild.kill('SIGTERM');
  await Promise.all([firstRejected, secondRejected]);
 }
});
