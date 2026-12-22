import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fullFixture} from './contentLayout.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import {createPersonalImagine,personalPng,parsePersonalImagineStore} from './personalImagine.js';

const pixels=Buffer.alloc(512*512*3,74);
test('a granted person can generate, reopen and retry without another dispatch; other people cannot read it',async t=>{
 const a=await fullFixture(t),b=await fullFixture(t);
 const scope=await resolveContentPartition(a.ticket,a.binding),other=await resolveContentPartition(b.ticket,b.binding);
 let count=0;
 const engine={ready:()=>true,generate:async()=>{count++;return pixels;}};
 const images=createPersonalImagine(scope,()=>{},engine),others=createPersonalImagine(other,()=>{},engine);
 const request={requestId:randomUUID(),prompt:'Synthetic orange circle'};
 assert.deepEqual((await images.list()).images,[]);
 const made=await images.generate(request,new AbortController().signal);
 const {id}=made;
 assert.equal((await images.read(id)).contentBase64,personalPng(pixels).toString('base64'));
 assert.equal((await images.generate(request,new AbortController().signal)).id,id);
 await assert.rejects(images.generate({...request,prompt:'Different image'},new AbortController().signal));
 assert.equal(count,1);
 assert.deepEqual((await others.list()).images,[]);await assert.rejects(others.read(id));
 const cold=createPersonalImagine(scope,()=>{},{...engine,ready:()=>false});
 assert.equal((await cold.list()).canGenerate,false);assert.equal((await cold.list()).images[0].id,id);
 await assert.rejects(cold.generate({...request,requestId:randomUUID()},new AbortController().signal));
 assert.equal(await fs.stat(path.join(a.root,'assets','generated')).then(()=>true,()=>false),false);
});
test('revocation while the worker runs leaves neither a result nor a new canonical record',async t=>{
 const f=await fullFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
 let current=true,release!:()=>void,arrived!:()=>void;
 const running=new Promise<void>(ok=>{arrived=ok;}),gate=new Promise<void>(ok=>{release=ok;});
 const engine={ready:()=>true,generate:async()=>{arrived();await gate;return pixels;}};
 const images=createPersonalImagine(scope,()=>{if(!current)throw Error('revoked');},engine);
 const pending=images.generate({requestId:randomUUID(),prompt:'Synthetic sky'},new AbortController().signal);
 await running;current=false;release();await assert.rejects(pending,/revoked/);current=true;
 assert.deepEqual((await images.list()).images,[]);
});
test('the gallery refuses PNG records outside the bounded canonical format',()=>{
 const png=personalPng(pixels),id=randomUUID(),record={id,requestId:randomUUID(),prompt:'Blue',createdAt:1,contentBase64:png.toString('base64')};
 const store={schemaVersion:1,revision:1,images:[record]};assert.equal(parsePersonalImagineStore(store).images[0].id,id);
 for(const bad of [Buffer.from('not-png'),Buffer.concat([png,Buffer.from('extra')]),Buffer.from(png)]){
  if(bad.length===png.length)bad[45]^=1;
  assert.throws(()=>parsePersonalImagineStore({...store,images:[{...record,contentBase64:bad.toString('base64')}]}));
 }
 assert.throws(()=>parsePersonalImagineStore({...store,images:[record,record],revision:2}));
});
