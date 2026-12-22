import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseUndoSidecar, undoSidecarBytes} from './codingUndoSidecar.js';
import {CANDIDATE_LIMITS} from './codingCandidate.js';

test('Undo records support the full candidate count without enlarging unrelated fields',()=>{
  const pin='001600:'+'A'.repeat(43);
  const pins=Array<string>(CANDIDATE_LIMITS.files).fill(pin);
  const record={version:1 as const,taskId:'bound',candidateDigest:'a'.repeat(64),appliedPaths:{version:2,pins}};
  const read=(value:typeof record)=>parseUndoSidecar(undoSidecarBytes(value),'bound');
  assert.deepEqual(read(record),record);
  const oversized={...record,undo:'X'.repeat(65536)};
  assert.throws(()=>read(oversized));
  pins.push(pin);
  assert.throws(()=>read(record));
});

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {applyCodingCandidate,candidateBetweenSeedFiles} from './codingCandidate.js';
import {beforeApplyPaths,captureAppliedPaths,verifyAppliedPaths} from './codingUndoPaths.js';

for(const target of ['file','parent']) test('Refuse an identical replacement of the '+target+' between verification and the helper',async t=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'pins47-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const root=path.join(temp,'root'), dir=path.join(root,'src'), file=path.join(dir,'output.txt');
  await fs.mkdir(dir,{recursive:true});
  const result=[{path:'src/output.txt',text:'abc',mode:'100644' as const}];
  const candidate=candidateBetweenSeedFiles([],result);
  const depths=await beforeApplyPaths(root,candidate);
  await fs.writeFile(file,'abc');
  const proof=await captureAppliedPaths(root,candidate,depths);
  const verified=await verifyAppliedPaths(root,candidate,proof,[result[0].path]);
  if(target==='file'){
    await fs.rename(file,path.join(temp,'old'));
    await fs.writeFile(file,'abc');
  }else{
    await fs.rename(dir,path.join(temp,'old'));
    await fs.mkdir(dir);
    await fs.rename(path.join(temp,'old/output.txt'),file);
  }
  await assert.rejects(applyCodingCandidate(root,candidateBetweenSeedFiles(result,[]),false,undefined,undefined,undefined,verified));
  assert.equal(await fs.readFile(file,'utf8'),'abc');
});

for(const [original,applied] of [['node','node/child'],['node/child','node'],['node/child','other/child']]){
  test('Undo path transition '+original+' to '+applied,async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'transition47-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const seed=(name:string)=>[{path:name,text:name,mode:'100644' as const}];
    const candidate=candidateBetweenSeedFiles(seed(original),seed(applied));
    const inverse=candidateBetweenSeedFiles(seed(applied),seed(original));
    await fs.mkdir(path.dirname(path.join(root,original)),{recursive:true});
    await fs.writeFile(path.join(root,original),original);
    const depths=await beforeApplyPaths(root,candidate);
    await applyCodingCandidate(root,candidate,false);
    const proof=await captureAppliedPaths(root,candidate,depths);
    const verified=await verifyAppliedPaths(root,candidate,proof,[original,applied]);
    await applyCodingCandidate(root,inverse,false,undefined,undefined,undefined,verified);
    assert.equal(await fs.readFile(path.join(root,original),'utf8'),original);
    assert.deepEqual(await fs.readdir(root),[original.split('/')[0]]);
  });
}

for(const [original,applied,mode] of [['old','',0o600],['old','new',0o640],['old','new',0o751]] as const){
  test('Undo restores exact mode '+mode.toString(8)+' after '+(applied?'edit':'deletion'),async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'mode47-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const file=path.join(root,'private.txt');
    await fs.writeFile(file,original);
    await fs.chmod(file,mode);
    const before=[{path:'private.txt',text:original,mode:(mode&0o111?'100755':'100644') as '100755'|'100644'}];
    const after=applied?[{path:'private.txt',text:applied,mode:'100644' as const}]:[];
    const candidate=candidateBetweenSeedFiles(before,after), depths=await beforeApplyPaths(root,candidate);
    await applyCodingCandidate(root,candidate,false);
    const proof=await captureAppliedPaths(root,candidate,depths);
    const verify=()=>verifyAppliedPaths(root,candidate,proof,['private.txt']);
    const verified=await verify();
    if(applied){
      const current=(await fs.stat(file)).mode&0o777;
      await fs.chmod(file,current^0o004);
      await assert.rejects(verify(),/folder changed/);
      await fs.chmod(file,current);
      assert.equal(verified.appliedFileModes.get('private.txt'),current);
    }
    const inverse=candidateBetweenSeedFiles(after,before);
    await applyCodingCandidate(root,inverse,false,undefined,undefined,verified.fileModes,verified);
    assert.equal((await fs.stat(file)).mode&0o777,mode);
    assert.equal(await fs.readFile(file,'utf8'),original);
    assert.equal(verified.fileModes.get('private.txt'),mode);
  });
}

test('Undo refuses a legacy proof even when no paths remain',async()=>{
  const candidate=candidateBetweenSeedFiles([],[{path:'x',text:'x',mode:'100644'}]);
  await assert.rejects(verifyAppliedPaths('.',candidate,{version:1,pins:['1:'+'A'.repeat(43)]},[]),/folder changed/);
});
