/** Audit F3: Stop overlapping a marker-holding publication drains it instead of failing. Routine-safe: requires the
 *  isolated runner's temporary HOME (configuration is written under it), disposable data roots, no sockets or providers. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
// Files in one isolated run share its HOME and run concurrently; this file writes ~/.zeroos (session marker and/or
// configuration), so it takes a private HOME first, before any module resolves the configuration directory.
assert.notEqual(path.resolve(os.homedir()),path.resolve(os.userInfo().homedir),'run with a temporary HOME');
const privateHome=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-private-home-')));process.env.HOME=privateHome;
test.after(()=>fs.rm(privateHome,{recursive:true,force:true}));
const {writeConfig,configFilePath}=await import('./config.js');
const {ordinaryOperations}=await import('./ordinaryOperations.js');
const {stopDataRoot}=await import('./supervisor.js');

async function root(t:test.TestContext){
  const tmp=await fs.realpath(os.tmpdir());
  assert.notEqual(path.resolve(os.homedir()),path.resolve(os.userInfo().homedir),'run with a temporary HOME: configuration is written under it');
  assert.ok(configFilePath().startsWith(path.resolve(os.homedir())+path.sep));
  const dataRoot=await fs.mkdtemp(path.join(tmp,'zeroos-stop-root-'));t.after(()=>fs.rm(dataRoot,{recursive:true,force:true}));
  await writeConfig({dataRoot,layoutVersion:1});
  return {dataRoot,marker:path.join(dataRoot,'.zeroos-layout-incomplete.json')};
}
function restoreOff(t:test.TestContext){t.after(()=>{ordinaryOperations.close();ordinaryOperations.open('off');});}

test('Stop waits for the publication that holds the layout marker, then reads the verified root',async t=>{
  const {dataRoot,marker}=await root(t);restoreOff(t);
  ordinaryOperations.open('running');
  const lease=ordinaryOperations.acquire()!;assert.ok(lease);
  await fs.writeFile(marker,'{}');
  let settled=false;const stopping=stopDataRoot().finally(()=>{settled=true;});
  await new Promise(r=>setTimeout(r,50));
  assert.equal(settled,false,'Stop waits on the in-flight publication instead of failing');
  await fs.unlink(marker);lease.release();
  assert.equal(await stopping,dataRoot);
});
test('a fence that outlives the drain still fails Stop visibly',async t=>{
  const {marker}=await root(t);restoreOff(t);
  await fs.writeFile(marker,'{}');
  await assert.rejects(stopDataRoot(),/Content layout is unavailable or inconsistent/);
});
