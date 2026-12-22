import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {mock, test, type TestContext} from 'node:test';
import {writeFixture} from './firstRunModel.fixture.js';

const root = {path:'/fixture/studio',dev:71,ino:322};
const next = {...root,dev:74};
const uuid = '11111111-2222-4333-8444-555555555555';
const other = 'AAAAAAAA-2222-4333-8444-555555555555';
const draftChat = 'created_'+'a'.repeat(64)+'_'+'b'.repeat(64);
const check = () => {};
let volume: string | undefined = uuid;
let mode: 'internal' | 'external' | 'development' = 'internal';

// Only the production binding and the result of the separately tested native helper are synthetic.
mock.module('./identitySelection.js',{namedExports:{
  requiredIdentityBinding:()=>mode==='development'?null:{
    selection:{scope:'production',externalRoot:mode==='external'?{}:undefined}, assertRoot:check,
  },
}});
const identity=await import('./fsIdentity.js');
mock.module('./fsIdentity.js',{namedExports:{...identity,
  stableIdentity:({path,dev,ino}: typeof root)=>({path,dev,ino,...(volume?{volume:{kind:'root-data',uuid:volume}}:{})}),
}});
const {studioModelScope}=await import('./roleModels.js');
const {createModelLibrary}=await import('./modelLibrary.js');
const old=(record:typeof root)=>createHash('sha256').update(JSON.stringify(['studio',record.path,record.dev,record.ino])).digest('hex');

async function fixture(t: TestContext) {
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'scope-model-')));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const settings=path.join(dir,'preferences'), models=path.join(dir,'models');
  await writeFixture(path.join(models,'one'),'First');
  await writeFixture(path.join(models,'two'),'Second');
  const open=()=>createModelLibrary({configurationDirectory:()=>settings,builtInSources:async()=>[{directory:models}],
    restrictedRoots:async()=>({}),volumeForPath:async()=>null,systemDataUuid:()=>null,totalMemory:()=>24*1024**3});
  const lib=open();
  const [one,two]=(await lib.getModelLibrary()).models;
  for(const model of [one,two])await lib.updateModelLibrary({action:'approve',modelId:model.id},check);
  await lib.updateModelLibrary({action:'assign',role:'coding',modelId:one.id},check);
  return {lib,one,two,open,bytes:()=>fs.readFile(path.join(settings,'model-library.json'))};
}

test('verified internal scope survives renumbering while binding the path, folder and volume',t=>{
  t.after(()=>{volume=uuid;});
  const key=studioModelScope(root);
  assert.equal(studioModelScope(next),key);
  assert.notEqual(key,old(root));
  assert.notEqual(studioModelScope({...root,ino:123}),key);
  assert.notEqual(studioModelScope({...root,path:'/fixture/another'}),key);
  volume=other;
  assert.notEqual(studioModelScope(root),key);
});

test('lost internal proof refuses even with a caller volume. External and development retain exact scope',t=>{
  t.after(()=>{mode='internal';volume=uuid;});
  volume=undefined;
  assert.throws(()=>studioModelScope({...root,volume:{kind:'root-data',uuid}}));
  for(const m of ['external','development'] as const){
    mode=m;
    assert.equal(studioModelScope(root),old(root));
    assert.notEqual(studioModelScope(next),old(root));
  }
});

test('new Coding draft binds on first send and survives only the same verified workspace',async t=>{
  const {lib,one,two,open,bytes}=await fixture(t);
  const key=studioModelScope(root);
  const draft=await lib.getCodingModelChoices('user',undefined,key);
  await lib.setCodingModelOverride('user',draftChat,two.id,check,key,draft.selectionRevision);
  const before=await bytes(),cold=open(),fresh=studioModelScope(next);
  assert.equal((await cold.getCodingModelChoices('user',draftChat,fresh)).override,two.id);
  const chosen=await cold.resolveModelSelection('coding','user',draftChat,fresh);
  assert.equal(chosen.source,'chat-override');assert.equal(chosen.model.id,two.id);
  assert.equal((await cold.getCodingModelChoices('advanced',draftChat,fresh)).override,null);
  assert.equal((await cold.getCodingModelChoices('user','other',fresh)).override,null);
  assert.equal((await cold.resolveModelSelection('coding','user',draftChat,studioModelScope({...root,ino:999}))).model.id,one.id);
  assert.deepEqual(await bytes(),before);
});

test('draft revisions cannot set or clear across a change of workspace or access',async t=>{
  const {lib,two,bytes}=await fixture(t);
  const key=studioModelScope(root),changed=studioModelScope({...root,ino:123});
  const {selectionRevision}=await lib.getCodingModelChoices('user',undefined,key);
  const before=await bytes();
  for(const model of [two.id,null]){
    await assert.rejects(lib.setCodingModelOverride('user',draftChat,model,check,changed,selectionRevision),/settings changed/i);
    await assert.rejects(lib.setCodingModelOverride('advanced',draftChat,model,check,key,selectionRevision),/settings changed/i);
  }
  assert.deepEqual(await bytes(),before);
});

test('old device choices are inert. Reset stays reset even when that device number returns',async t=>{
  const {lib,one,two,open,bytes}=await fixture(t);
  await lib.setCodingModelOverride('user',draftChat,two.id,check,old(root));
  const prior=await bytes(), settings=async()=> JSON.parse((await bytes()).toString()) as {overrides:unknown[]};
  const a=studioModelScope(root),b=studioModelScope(next);
  assert.equal((await lib.getCodingModelChoices('user',draftChat,a)).override,null);
  await lib.setCodingModelOverride('user',draftChat,two.id,check,b);
  const saved=await lib.getCodingModelChoices('user',draftChat,b);
  await lib.setCodingModelOverride('user',draftChat,null,check,b,saved.selectionRevision);
  const cold=open();
  assert.equal((await cold.getCodingModelChoices('user',draftChat,a)).override,null);
  assert.equal((await cold.resolveModelSelection('coding','user',draftChat,a)).model.id,one.id);
  assert.deepEqual((await settings()).overrides,(JSON.parse(prior.toString()) as {overrides:unknown[]}).overrides);
});

test('lost volume proof keeps an independent default only if no per-chat selection exists',async t=>{
 const {lib,one,two,bytes}=await fixture(t);
 const verified=studioModelScope(root);
 t.after(()=>{volume=uuid;});
 volume=undefined;
 await lib.updateModelLibrary({action:'auto-pick',enabled:true},check);
 const missing=studioModelScope(root);
 const before=await bytes();
 assert.equal(missing,null);
 const menu=await lib.getCodingModelChoices('user',draftChat,missing);
 assert.equal(menu.preferenceStatus,'default-only');
 assert.equal(menu.autoPick,false);
 assert.equal((await lib.resolveModelSelection('coding','user',draftChat,missing)).autoPick,false);
 assert.equal(menu.assignment,one.id);
 assert.equal(menu.override,null);
 assert.equal((await lib.resolveModelSelection('coding','user',draftChat,missing)).model.id,one.id);
 await assert.rejects(lib.setCodingModelOverride('user',draftChat,two.id,check,missing,menu.selectionRevision),/verify/i);
 assert.deepEqual(await bytes(),before);
 volume=uuid;
 await lib.setCodingModelOverride('user',draftChat,two.id,check,verified);
 const chosen=await bytes();
 volume=undefined;
 const blocked=await lib.getCodingModelChoices('user',draftChat,missing);
 assert.equal(blocked.preferenceStatus,'unverified');
 assert.equal(blocked.assignment,null);
 assert.equal(blocked.override,null);
 assert.equal(blocked.autoPick,false);
 await assert.rejects(lib.resolveModelSelection('coding','user',draftChat,missing),/verify/i);
 await assert.rejects(lib.setCodingModelOverride('user',draftChat,null,check,missing,blocked.selectionRevision),/verify/i);
 assert.deepEqual(await bytes(),chosen);
 volume=uuid;
 assert.equal((await lib.resolveModelSelection('coding','user',draftChat,studioModelScope(next))).model.id,two.id);
});
