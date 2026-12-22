/** SSE #3: a Coding store write must not re-read configuration inside its latching write. Routine-safe: synthetic
 *  temporary HOME and data roots (codingBuild.fixture), a local Git repo, no sockets, providers or live data. */
import assert from 'node:assert/strict';
import test from 'node:test';
import fsSync from 'node:fs';
const {coding,fixture,fs,path,git,home}=await import('./codingBuild.fixture.js');
let latchedOnPurpose=false;
test.after(async()=>{await coding.prepareForShutdown().catch(e=>{if(!latchedOnPurpose)throw e;});await fs.rm(home,{recursive:true,force:true});});

test('a layout fence during a Coding store write refuses without latching Coding finalization',async t=>{
  await fixture();
  const real=fsSync.lstatSync.bind(fsSync);let armed=false,seen=0,threshold=0;
  t.mock.method(fsSync,'lstatSync',((p:fsSync.PathLike,o?:fsSync.StatSyncOptions)=>{
    if(armed&&String(p).endsWith('.zeroos-layout-incomplete.json')&&++seen>=threshold)return real(home);
    return real(p,o as never);
  }) as typeof fsSync.lstatSync);
  let reached=false;
  // Fence the layout from the k-th configuration read of one store write onward, for every k the write performs.
  for(threshold=1;threshold<40&&!reached;threshold++){
    const repo=await fs.mkdtemp(path.join(home,'fence-repo-'));await fs.mkdir(path.join(repo,'src'));await fs.writeFile(path.join(repo,'src/a.txt'),'a\n');
    await git(repo,'init','-b','main');await git(repo,'add','.');await git(repo,'commit','-m','fixture');
    seen=0;armed=true;
    try{await coding.registerProject({path:repo,allowedRoots:['src']});reached=seen<threshold;}
    catch(error){assert.match(String((error as Error).message),/layout|configuration|unavailable|inconsistent/i,String(error));}
    finally{armed=false;}
    assert.equal(coding.workspaceRecoveryOwnerFailed(),false,`fence at configuration read ${threshold} latched Coding finalization`);
  }
  assert.ok(reached,'a store write completed unfenced');
  assert.equal(coding.workspaceRecoveryOwnerFailed(),false);
});

test('control: a genuine Coding store rename failure still latches finalization',async t=>{
  const fsp=(await import('node:fs/promises')).default,real=fsp.rename.bind(fsp);
  const repo=await fs.mkdtemp(path.join(home,'eio-repo-'));await fs.mkdir(path.join(repo,'src'));await fs.writeFile(path.join(repo,'src/a.txt'),'a\n');
  await git(repo,'init','-b','main');await git(repo,'add','.');await git(repo,'commit','-m','fixture');
  t.mock.method(fsp,'rename',async(a:string,b:string)=>{if(String(b).endsWith(path.join('coding','store.json')))throw Object.assign(Error('Synthetic EIO'),{code:'EIO'});return real(a,b);});
  latchedOnPurpose=true;
  await assert.rejects(coding.registerProject({path:repo,allowedRoots:['src']}),/Synthetic EIO/);
  assert.equal(coding.workspaceRecoveryOwnerFailed(),true,'genuine write failure stays fail-closed');
});
