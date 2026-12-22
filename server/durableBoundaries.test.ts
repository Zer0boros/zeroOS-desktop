/** SSE #4/#6/#7: session marker and configuration writes reach their directory; durableWrite never leaves a temporary.
 *  Routine-safe only under the isolated runner's temporary HOME (the marker and configuration are written under it). */
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
const fs=fsp;
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
// Files in one isolated run share its HOME and run concurrently; this file writes ~/.zeroos (session marker and/or
// configuration), so it takes a private HOME first, before any module resolves the configuration directory.
assert.notEqual(path.resolve(os.homedir()),path.resolve(os.userInfo().homedir),'run with a temporary HOME');
const privateHome=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-private-home-')));process.env.HOME=privateHome;
test.after(()=>fs.rm(privateHome,{recursive:true,force:true}));
const {markSessionRunning}=await import('./stateIntegrity.js');
const {writeConfig,configFilePath}=await import('./config.js');
const {durableWrite}=await import('./lifecycleStoreIO.js');

function spySyncs(t:test.TestContext,fail?:(file:string)=>boolean){
  const real=fsp.open.bind(fsp),synced:string[]=[];
  t.mock.method(fsp,'open',async(file:string,...rest:unknown[])=>{
    const h=await (real as (...a:unknown[])=>Promise<fsp.FileHandle>)(file,...rest),sync=h.sync.bind(h),write=h.writeFile.bind(h);
    h.sync=async()=>{synced.push(path.resolve(String(file)));return sync();};
    if(fail?.(String(file)))h.writeFile=async()=>{throw Object.assign(Error('Synthetic ENOSPC'),{code:'ENOSPC'});};
    else h.writeFile=write;
    return h;
  });
  return synced;
}

test('the running session marker is followed by a directory fsync (SSE #4)',async t=>{
  const synced=spySyncs(t);
  await markSessionRunning('Synthetic durability check.');
  const marker=synced.findIndex(f=>f.includes('last-session.json.tmp-')),dir=synced.findIndex(f=>f===path.resolve(path.join(os.homedir(),'.zeroos')));
  assert.ok(marker>=0,'temp file synced');assert.ok(dir>marker,'then its directory');
});
test('writeConfig syncs the staged file and the configuration directory (SSE #6)',async t=>{
  const dataRoot=await fsp.mkdtemp(path.join(os.homedir(),'data-'));
  const synced=spySyncs(t);
  await writeConfig({dataRoot,layoutVersion:1});
  const dir=path.dirname(configFilePath());
  const file=synced.findIndex(f=>f.startsWith(configFilePath()+'.tmp-')),d=synced.lastIndexOf(path.resolve(dir));
  assert.ok(file>=0,'staged configuration synced');assert.ok(d>file,'then its directory');
});
test('a failed durableWrite removes its temporary and leaves the target untouched (SSE #7)',async t=>{
  const root=await fsp.mkdtemp(path.join(os.tmpdir(),'zeroos-durable-'));t.after(()=>fsp.rm(root,{recursive:true,force:true}));
  await fsp.writeFile(path.join(root,'store.json'),'before\n');
  spySyncs(t,f=>f.includes('store.json.tmp-'));
  await assert.rejects(durableWrite(root,'store.json','after\n'),/Synthetic ENOSPC/);
  assert.deepEqual(await fsp.readdir(root),['store.json']);
  assert.equal(await fsp.readFile(path.join(root,'store.json'),'utf8'),'before\n');
});
