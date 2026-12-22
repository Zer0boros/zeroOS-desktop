import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';
test('required profile refuses live-process root effects and directs to retired controller path',async()=>{
 const source=await fs.readFile(new URL('./supervisor.ts',import.meta.url),'utf8');
 assert.match(source,/requiredIdentityBinding\(\)/,'required root transition must be fenced before old-process owners');
 const body=source.slice(source.indexOf('export async function changeDataRoot('));
 assert.ok(body.indexOf('requiredIdentityBinding()')<body.indexOf('ordinaryOperations.closeForRootTransition()'));
});
import os from 'node:os';import path from 'node:path';
import * as dataRoot from './dataRoot.js';
import {runRetiredRootChange} from './offlineRootTransition.js';
test('retired root owner publishes once, preserves source, refuses denial and partial Identity',async t=>{
 const home=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'retired-root-owner-')));t.after(()=>fs.rm(home,{recursive:true,force:true}));
 const source=path.join(home,'source'),target=path.join(home,'target');
 assert.equal((await dataRoot.create(source)).ok,true);assert.equal((await dataRoot.create(target)).ok,true);
 await fs.writeFile(path.join(source,'conversations','retained.json'),'unchanged');
 let config={dataRoot:source,layoutVersion:1},writes=0,prepared=0,consumed=0;
 const authority:dataRoot.RootAuthority={home,repository:path.join(home,'repository'),readConfig:async()=>config,writeConfig:async patch=>{writes++;config={...config,...patch};return config;}};
 const change={action:'select' as const,path:target,expectedConfiguredIdentity:(await dataRoot.configuredRoot(authority)).identity};
 const options={authority,prepareMutation:async()=>{prepared++;}};
 await assert.rejects(runRetiredRootChange(change,()=>{throw Error('denied');},options),/denied/);
 assert.equal(writes,0);assert.equal(prepared,0);
 const result=await runRetiredRootChange(change,()=>{consumed++;},options);
 assert.equal(result.ok,true);assert.equal(config.dataRoot,target);assert.equal(writes,1);assert.equal(consumed,1);assert.equal(prepared,1);
 assert.equal(await fs.readFile(path.join(source,'conversations','retained.json'),'utf8'),'unchanged');
 await fs.mkdir(path.join(source,'identity'));await fs.writeFile(path.join(source,'identity','partial'),'preserve');
 await assert.rejects(runRetiredRootChange({action:'select',path:source,expectedConfiguredIdentity:(await dataRoot.configuredRoot(authority)).identity},()=>{consumed++;},options));
 assert.equal(writes,1);assert.equal(consumed,1);assert.equal(await fs.readFile(path.join(source,'identity','partial'),'utf8'),'preserve');
});

test('actual Python root request and Node owner agree on ASCII and Unicode configured identities',async t=>{
 const {execFileSync}=await import('node:child_process');const {fileURLToPath}=await import('node:url');
 const home=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'root-unicode-')));t.after(()=>fs.rm(home,{recursive:true,force:true}));
 const scripts=fileURLToPath(new URL('../scripts',import.meta.url));
 const probe=`import sys,json
sys.path.insert(0,sys.argv[1])
import identity_setup as setup
root=sys.argv[2]
request={'version':1,'action':'change-data-root','change':{'action':'select','path':root},'readerInventorySha256':'synthetic','checkpoint':'synthetic'}
class ReachedReader(Exception):pass
class Channel:
 def receive(self,deadline):return request
setup.selection.select=lambda release:{'scope':'production','mode':'production-required','root':root}
def reader(*args):raise ReachedReader()
setup.rp.verify_reader_release=reader
try:setup.run(Channel(),release=sys.argv[1])
except ReachedReader:print(request['change']['expectedConfiguredIdentity'])
`;
 for(const name of ['plain','Données','東京-🗂','De\u0301compose']){
  const root=path.join(home,name);await fs.mkdir(root);
  const authority:dataRoot.RootAuthority={home,repository:path.join(home,'repository'),readConfig:async()=>({dataRoot:root,layoutVersion:1}),writeConfig:async()=>{throw Error('read-only probe');}};
  const node=(await dataRoot.configuredRoot(authority)).identity;
  const python=execFileSync('/usr/bin/python3',['-B','-c',probe,scripts,root],{encoding:'utf8'}).trim();
  assert.equal(python,node,`configured identity must match across languages: ${name}`);
 }
});
