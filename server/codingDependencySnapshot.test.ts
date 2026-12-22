import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { inspectDependencySource, copyApprovedDependencies } from './codingDependencySnapshot.ts';

async function fixture() {
  const root=await fs.mkdtemp('/private/tmp/zeroos-run6-copy-');
  const source=path.join(root,'source');await fs.mkdir(source);await fs.writeFile(path.join(source,'index.js'),'export const answer=42;\n');
  return {root,source,destination:path.join(root,'private'),close:()=>fs.rm(root,{recursive:true,force:true})};
}
test('offline copy preserves deterministic content/mode inventory and uses independent regular files',async()=>{
  const f=await fixture();try {
    await fs.chmod(path.join(f.source,'index.js'),0o640);
    const identity=await inspectDependencySource(f.source,[f.source]);
    const result=await copyApprovedDependencies([{root:f.source,identity}],[{name:'tiny',root:f.source}],f.destination);
    const copied=path.join(f.destination,'tiny/index.js');assert.equal(await fs.readFile(copied,'utf8'),'export const answer=42;\n');
    assert.equal((await fs.stat(copied)).mode&0o777,0o640);assert.equal((await fs.stat(copied)).nlink,1);
    assert.notEqual((await fs.stat(copied)).ino,(await fs.stat(path.join(f.source,'index.js'))).ino);
    await fs.writeFile(copied,'changed');assert.equal(await fs.readFile(path.join(f.source,'index.js'),'utf8'),'export const answer=42;\n');
    assert.equal((await inspectDependencySource(f.source,[f.source])).digest,identity.digest);assert.ok(result.digest);
  }finally{await f.close();}
});
test('internal aliases expand as regular files; external targets require exact approved inclusion',async()=>{
  const f=await fixture();try {
    await fs.symlink('index.js',path.join(f.source,'alias.js'));
    await fs.mkdir(path.join(f.source,'lib'));await fs.writeFile(path.join(f.source,'lib/entry.js'),'directory alias content');await fs.symlink('lib',path.join(f.source,'alias-lib'));
    const external=path.join(f.root,'external');await fs.mkdir(external);await fs.writeFile(path.join(external,'types.d.ts'),'export declare const answer: number;\n');
    await fs.symlink(path.join(external,'types.d.ts'),path.join(f.source,'types.d.ts'));
    await assert.rejects(inspectDependencySource(f.source,[f.source]),/unapproved/i);
    const roots=[f.source,external],approvals=[];
    for(const root of roots)approvals.push({root,identity:await inspectDependencySource(root,roots)});
    await copyApprovedDependencies(approvals,[{name:'tiny',root:f.source}],f.destination);
    for(const file of ['alias.js','types.d.ts'])assert.equal((await fs.lstat(path.join(f.destination,'tiny',file))).isSymbolicLink(),false);
    assert.equal(await fs.readFile(path.join(f.destination,'tiny/types.d.ts'),'utf8'),'export declare const answer: number;\n');
    assert.equal((await fs.lstat(path.join(f.destination,'tiny/alias-lib'))).isSymbolicLink(),false);assert.equal(await fs.readFile(path.join(f.destination,'tiny/alias-lib/entry.js'),'utf8'),'directory alias content');
    await fs.symlink('.',path.join(f.source,'cycle'));await assert.rejects(inspectDependencySource(f.source,roots),/cycle/i);
  }finally{await f.close();}
});
test('expanded aliases count against byte and entry bounds before execution',async()=>{
  const f=await fixture();try {
    await fs.writeFile(path.join(f.source,'index.js'),'1234');await fs.symlink('index.js',path.join(f.source,'alias.js'));
    await assert.rejects(inspectDependencySource(f.source,[f.source],{limits:{bytes:7,entries:100}}),/byte limit/i);
    await assert.rejects(inspectDependencySource(f.source,[f.source],{limits:{bytes:100,entries:2}}),/entry limit/i);
    const identity=await inspectDependencySource(f.source);
    await assert.rejects(copyApprovedDependencies([{root:f.source,identity}],[{name:'one',root:f.source},{name:'two',root:f.source}],f.destination,undefined,{bytes:15,entries:100}),/byte limit/i);
    const n=await inspectDependencySource(f.source,[f.source],{limits:{bytes:8,entries:3}});assert.equal(n.bytes,8);assert.equal(n.entries,3);
    await assert.rejects(inspectDependencySource(f.source,[f.source],{limits:{bytes:1073741825,entries:100000}}),/unsupported.*limit/i);
  }finally{await f.close();}
});
test('changed or missing approved sources and cancelled preparation refuse a copy',async()=>{
  const f=await fixture();try {
    const identity=await inspectDependencySource(f.source,[f.source]);await fs.writeFile(path.join(f.source,'index.js'),'modified');
    await assert.rejects(copyApprovedDependencies([{root:f.source,identity}],[{name:'tiny',root:f.source}],f.destination),/changed/i);
    assert.equal(await fs.stat(f.destination).then(()=>true,()=>false),false);
    await fs.rm(path.join(f.source,'index.js'));await assert.rejects(copyApprovedDependencies([{root:f.source,identity}],[{name:'tiny',root:f.source}],f.destination),/changed/i);
    const controller=new AbortController();controller.abort();await assert.rejects(inspectDependencySource(f.source,[f.source],{signal:controller.signal}),/cancel/i);
  }finally{await f.close();}
});
test('real default byte cap rejects an oversized sparse file before reading/copying it',async()=>{
  const f=await fixture();try {
    const file=await fs.open(path.join(f.source,'oversized'),'w');await file.truncate(1073741825);await file.close();
    await assert.rejects(inspectDependencySource(f.source),/byte limit/i);
    assert.equal(await fs.stat(f.destination).then(()=>true,()=>false),false);
  }finally{await f.close();}
});
test('copy detects source mutation and cancellation during actual I/O',async()=>{
  for(const kind of ['change','cancel']) {
    const f=await fixture();try {
      await fs.writeFile(path.join(f.source,'index.js'),Buffer.alloc(8*1024*1024,65));
      const identity=await inspectDependencySource(f.source),controller=new AbortController();let triggered=false;
      let complete!:()=>void;const changed=new Promise<void>(resolve=>{complete=resolve;});
      const timer=setInterval(()=>{void fs.stat(f.destination).then(()=>{if(triggered)return;triggered=true;
        if(kind==='cancel'){controller.abort();complete();}else void fs.writeFile(path.join(f.source,'index.js'),'source changed during copy').then(complete);},()=>{});},1);
      try {
        await assert.rejects(copyApprovedDependencies([{root:f.source,identity}],[{name:'tiny',root:f.source}],f.destination,controller.signal),kind==='cancel'?/cancel/i:/changed/i);
        await changed;assert.equal(triggered,true);
      }finally{clearInterval(timer);}
    }finally{await f.close();}
  }
});
