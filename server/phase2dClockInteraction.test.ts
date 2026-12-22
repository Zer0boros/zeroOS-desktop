import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {PurgeClock} from './purgeClock.js';
async function fixture(){const root=await fs.mkdtemp(path.join(os.tmpdir(),'clock-ui-'));await fs.mkdir(path.join(root,'projects'));const s={wall:100000,mono:1000,continuous:true};return {root,s,c:new PurgeClock(()=>({...s})),clean:()=>fs.rm(root,{recursive:true,force:true})};}
test('review provides presentation lifetime from the authoritative constant',async()=>{const f=await fixture();try{const r=await f.c.review(f.root);assert.equal(Reflect.get(r,'lifetimeMs'),30000);}finally{await f.clean();}});
for(const age of [29999,30000,30001])test(`synthetic review age ${age} preserves existing confirmation boundary`,async()=>{const f=await fixture();try{const r=await f.c.review(f.root);f.s.wall+=age;f.s.mono+=age;if(age<30000)assert.equal((await f.c.confirm(f.root,r.token)).confirmationRequired,false);else{await assert.rejects(f.c.confirm(f.root,r.token),/stale/);assert.equal(await f.c.authority(f.root),null);}}finally{await f.clean();}});
test('replaced review and new clock fault share stale rejection without proving expiry',async()=>{const f=await fixture();try{const a=await f.c.review(f.root);await f.c.review(f.root);await assert.rejects(f.c.confirm(f.root,a.token),/stale/);assert.equal((await f.c.status(f.root)).fault,null);const b=await f.c.review(f.root);f.s.continuous=false;await assert.rejects(f.c.confirm(f.root,b.token),/stale/);assert.ok((await f.c.status(f.root)).fault);}finally{await f.clean();}});

test('Exactly expired clock review never asks for an effect confirmation',async()=>{
 const f=await fixture();
 try{
  const review=await f.c.review(f.root);
  f.s.wall+=30000;f.s.mono+=30000;
  let asked=false;
  await assert.rejects(f.c.confirm(f.root,review.token,async()=>{asked=true;throw Error('unexpected native effect');}),/stale/);
  assert.equal(asked,false);
  assert.equal(await f.c.authority(f.root),null);
 }finally{await f.clean();}
});
