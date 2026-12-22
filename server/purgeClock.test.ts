import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PurgeClock } from './purgeClock.js';

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'phase2d-clock-'));
  await fs.mkdir(path.join(root, 'projects'));
  const sample = { wall: 100_000, mono: 1_000, continuous: true };
  const clock = new PurgeClock(() => ({ ...sample }));
  const arm = async () => { const review = await clock.review(root); await clock.confirm(root, review.token); };
  return {root,sample,clock,arm,clean:()=>fs.rm(root,{recursive:true,force:true})};
}

test('confirmation arms only this runtime/root; deadlines are not inputs modified by clock', async () => {
  const f=await fixture();try {
    assert.equal((await f.clock.status(f.root)).eligibilityTime,null);
    await f.arm(); f.sample.wall+=200; f.sample.mono+=100;
    assert.equal((await f.clock.authority(f.root))?.eligibleAt,100_100);
    f.clock.beginSession();f.sample.wall+=1_000_000;
    assert.equal(await f.clock.authority(f.root),null);
    await f.arm(); assert.equal((await f.clock.authority(f.root))?.eligibleAt,f.sample.wall);
  }finally{await f.clean();}
});
for(const kind of ['backward','forward','invalid','continuity','cumulative'] as const) test(`${kind} faults latch across restart and require fresh confirmation`,async()=>{
  const f=await fixture();try {
    await f.arm();
    if(kind==='backward')f.sample.wall--;
    if(kind==='forward')f.sample.wall+=5001;
    if(kind==='invalid')f.sample.wall=NaN;
    if(kind==='continuity')f.sample.continuous=false;
    if(kind==='cumulative')for(let i=0;i<6;i++){f.sample.mono+=100;f.sample.wall+=1100;await f.clock.status(f.root);}
    assert.equal(await f.clock.authority(f.root),null);
    assert.ok((await f.clock.status(f.root)).fault);
    const restarted=new PurgeClock(()=>({...f.sample}));
    assert.ok((await restarted.status(f.root)).fault);
    f.sample.wall=200_000;f.sample.mono=10_000;f.sample.continuous=true;
    assert.equal(await restarted.authority(f.root),null);
    const review=await restarted.review(f.root);await restarted.confirm(f.root,review.token);
    assert.equal((await restarted.status(f.root)).fault,null);
    assert.equal((await restarted.authority(f.root))?.eligibleAt,200_000);
  }finally{await f.clean();}
});
test('stale, replayed and cross-root confirmation tokens cannot authorize purge',async()=>{
  const f=await fixture(),g=await fixture();try {
    const r=await f.clock.review(f.root);f.sample.mono+=30_001;f.sample.wall+=30_001;
    await assert.rejects(f.clock.confirm(f.root,r.token),/stale/);
    const next=await f.clock.review(f.root);await assert.rejects(f.clock.confirm(g.root,next.token),/stale/);
    await f.arm();const r2=await f.clock.review(f.root);await f.clock.confirm(f.root,r2.token);
    await assert.rejects(f.clock.confirm(f.root,r2.token),/stale/);
    assert.equal(await f.clock.authority(g.root),null);
  }finally{await f.clean();await g.clean();}
});

test('R5 healthy observation control preserves pending confirmation', async () => {
  const f=await fixture();try {
    await f.arm();const r=await f.clock.review(f.root);
    f.sample.wall+=1000;f.sample.mono+=1000;await f.clock.status(f.root);
    assert.equal((await f.clock.confirm(f.root,r.token)).confirmationRequired,false);
  }finally{await f.clean();}
});
test('R5 recovery review survives repeated healthy maintenance observations of an old fault', async () => {
  const f=await fixture();try {
    await f.arm();f.sample.wall+=5001;assert.ok((await f.clock.status(f.root)).fault);
    const r=await f.clock.review(f.root);
    for(let i=0;i<3;i++){
      f.sample.wall+=1000;f.sample.mono+=1000;
      assert.equal((await f.clock.status(f.root)).confirmationRequired,true);
      assert.equal(await f.clock.authority(f.root),null);
    }
    assert.equal((await f.clock.confirm(f.root,r.token)).confirmationRequired,false);
    assert.equal((await f.clock.authority(f.root))?.confirmation,r.token);
  }finally{await f.clean();}
});
for(const entry of ['review','confirm'] as const)for(const kind of ['continuity','invalid','backward','divergent'] as const)
  test(`R5 ${entry} ${kind} sample revokes old authority until explicit recovery`,async()=>{
    const f=await fixture();try {
      await f.arm();const r=await f.clock.review(f.root);
      if(kind==='continuity'){f.sample.wall+=6000;f.sample.mono+=6000;f.sample.continuous=false;}
      if(kind==='invalid')f.sample.wall=NaN;
      if(kind==='backward')f.sample.wall--;
      if(kind==='divergent')f.sample.wall+=6000;
      await assert.rejects(entry==='review'?f.clock.review(f.root):f.clock.confirm(f.root,r.token));
      f.sample.wall=110_000;f.sample.mono=11_000;f.sample.continuous=true;
      assert.equal(await f.clock.authority(f.root),null,'Unsafe samples must not preserve the old confirmation');
      assert.ok(JSON.parse(await fs.readFile(path.join(f.root,'projects/purge-clock.json'),'utf8')).fault);
      await assert.rejects(f.clock.confirm(f.root,r.token));
      const recovery=await f.clock.review(f.root);await f.clock.status(f.root);
      await f.clock.confirm(f.root,recovery.token);
      assert.equal((await f.clock.authority(f.root))?.confirmation,recovery.token);
    }finally{await f.clean();}
  });
for(const entry of ['status','review','confirm'] as const)test(`R5 ${entry} fault persistence failure remains disarmed after healthy retry`,async(t)=>{
  const f=await fixture();try {
    await f.arm();const r=await f.clock.review(f.root);
    const rename=fs.rename.bind(fs);let fail=true;
    t.mock.method(fs,'rename',async(from:Parameters<typeof fs.rename>[0],to:Parameters<typeof fs.rename>[1])=>{
      if(fail&&to===path.join(f.root,'projects/purge-clock.json'))throw new Error('Synthetic fault-record EIO');
      return rename(from,to);
    });
    f.sample.wall+=6000;f.sample.mono+=6000;f.sample.continuous=false;
    await assert.rejects(entry==='confirm'?f.clock.confirm(f.root,r.token):f.clock[entry](f.root));
    f.sample.continuous=true;
    // A retry with I/O still unavailable may fail, but must never return authority.
    let authority=null;try{authority=await f.clock.authority(f.root);}catch(error){assert.match(String(error),/Synthetic fault-record EIO/);}
    assert.equal(authority,null,'Failed persistence must revoke in-memory authority');
    fail=false;
    assert.equal(await f.clock.authority(f.root),null);
    await assert.rejects(f.clock.confirm(f.root,r.token));
    const recovery=await f.clock.review(f.root);await f.clock.status(f.root);await f.clock.confirm(f.root,recovery.token);
    assert.equal((await f.clock.authority(f.root))?.confirmation,recovery.token);
  }finally{await f.clean();}
});
test('R5 a new anomaly invalidates a recovery review, while wrong and expired tokens do not fault healthy time',async()=>{
  const f=await fixture();try{
    await f.arm();const before=await fs.readFile(path.join(f.root,'projects/purge-clock.json'),'utf8');
    await assert.rejects(f.clock.confirm(f.root,'wrong'),/stale/);
    const expired=await f.clock.review(f.root);f.sample.wall+=30_001;f.sample.mono+=30_001;
    await assert.rejects(f.clock.confirm(f.root,expired.token),/stale/);
    assert.equal(await fs.readFile(path.join(f.root,'projects/purge-clock.json'),'utf8'),before);
    assert.ok(await f.clock.authority(f.root));
    f.sample.continuous=false;await f.clock.status(f.root);f.sample.continuous=true;
    const recovery=await f.clock.review(f.root);f.sample.wall+=5001;await f.clock.status(f.root);
    await assert.rejects(f.clock.confirm(f.root,recovery.token),/stale/);
    assert.equal(await f.clock.authority(f.root),null);
    await f.arm();assert.ok(await f.clock.authority(f.root));
  }finally{await f.clean();}
});

test('native clock denial does not arm; review replacement during native wait is stale',async()=>{
 const f=await fixture();try {
  const r=await f.clock.review(f.root);let calls=0;
  await assert.rejects((f.clock.confirm as any)(f.root,r.token,async()=>{calls++;throw Error('denied');}));
  assert.equal(calls,1);assert.equal(await f.clock.authority(f.root),null);
  const r2=await f.clock.review(f.root);
  await assert.rejects((f.clock.confirm as any)(f.root,r2.token,async()=>{await f.clock.review(f.root);return {consume:()=>{throw Error('must be stale before consumption');}};}),/stale/);
 }finally{await f.clean();}
});
