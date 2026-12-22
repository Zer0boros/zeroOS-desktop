import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {applyCodingCandidate,candidateBetweenSeedFiles,type ApplyWrites} from './codingCandidate.js';
import {beforeApplyPaths,captureAppliedPaths,verifyAppliedPaths} from './codingUndoPaths.js';

test('Interrupted two-file Undo resumes without replacing or opening the private parent',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'resume-private-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dir=path.join(root,'private');
 await fs.mkdir(dir,{mode:0o700});
 const original=await fs.stat(dir);
 const seed=['a','b'].map(name=>({path:'private/'+name,mode:'100644' as const,text:name}));
 for(const item of seed)await fs.writeFile(path.join(root,item.path),item.text,{mode:0o600});
 const candidate=candidateBetweenSeedFiles(seed,[]);
 const depths=await beforeApplyPaths(root,candidate);
 const writes:ApplyWrites={completed:new Set(),identities:new Map(),protectedDepths:new Map(),fileModes:depths.fileModes,appliedFileModes:new Map()};
 await applyCodingCandidate(root,candidate,false,undefined,undefined,undefined,undefined,writes);
 const proof=await captureAppliedPaths(root,candidate,depths,writes);
 assert.equal((await fs.stat(dir)).ino,original.ino);
 for(const item of seed){
  const verified=await verifyAppliedPaths(root,candidate,JSON.parse(JSON.stringify(proof)),[item.path]);
  await applyCodingCandidate(root,candidateBetweenSeedFiles([],[item]),false,undefined,undefined,verified.fileModes,verified);
  assert.equal((await fs.stat(path.join(root,item.path))).mode&0o777,0o600);
  assert.equal(await fs.readFile(path.join(root,item.path),'utf8'),item.text);
 }
 assert.equal((await fs.stat(dir)).ino,original.ino);
 assert.equal((await fs.stat(dir)).mode&0o777,0o700);
});

for(const occupied of [false,true])test('Tracked Apply refuses to replace an existing private directory before mutation occupied='+occupied, async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'protected-dir-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dir=path.join(root,'private');
 await fs.mkdir(dir,{mode:0o700});
 const original=await fs.stat(dir);
 const seed=occupied?[{path:'private/a',mode:'100644' as const,text:'a'}]:[];
 if(occupied)await fs.writeFile(path.join(dir,'a'),'a');
 const candidate=candidateBetweenSeedFiles(seed,[{path:'private',mode:'100644',text:'replace'}]);
 const depths=await beforeApplyPaths(root,candidate);
 const writes:ApplyWrites={completed:new Set(),identities:new Map(),protectedDepths:new Map(),fileModes:depths.fileModes,appliedFileModes:new Map()};
 await assert.rejects(applyCodingCandidate(root,candidate,false,undefined,undefined,undefined,undefined,writes),/existing folder/);
 assert.equal((await fs.stat(dir)).ino,original.ino);
 if(occupied)assert.equal(await fs.readFile(path.join(dir,'a'),'utf8'),'a');
});

for(const target of ['new/file','new/sub/file'])test('A parent created by the owner after preflight is never treated as a folder created by Apply '+target,async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'late-parent-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const candidate=candidateBetweenSeedFiles([],[{path:target,mode:'100644',text:'sample'}]);
 const depths=await beforeApplyPaths(root,candidate);
 const writes:ApplyWrites={completed:new Set(),identities:new Map(),protectedDepths:new Map([[target,depths[0]-1]]),fileModes:depths.fileModes,appliedFileModes:new Map()};
 const dir=path.join(root,'new');
 await fs.mkdir(dir,{mode:0o700});
 const original=await fs.stat(dir);
 await assert.rejects(applyCodingCandidate(root,candidate,false,undefined,undefined,undefined,undefined,writes),/folder appeared/);
 assert.deepEqual(await fs.readdir(dir),[]);
 assert.equal((await fs.stat(dir)).ino,original.ino);
});
