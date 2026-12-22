import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
test('required root binding refuses in-process config drift and has no missing-config fallback',async t=>{
 const file=new URL('./identitySelection.ts',import.meta.url);assert.equal(await fs.stat(file).then(()=>true,()=>false),true,'required root binding must exist');
 const {RequiredRootBinding}=await import('./identitySelection.js');
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'identity-selection-'));t.after(()=>fs.rm(home,{recursive:true,force:true}));
 const binding=new RequiredRootBinding({root:path.join(home,'data'),home,configurationDirectory:path.join(home,'.zeroos'),workspaceParent:home,mode:'production-required',scope:'preview'});
 assert.equal(binding.configurationDirectory(home),path.join(home,'.zeroos'));assert.throws(()=>binding.configurationDirectory(home+'other'));
 assert.doesNotThrow(()=>binding.assertRoot(path.join(home,'data')));assert.throws(()=>binding.assertRoot(path.join(home,'other')));
 assert.throws(()=>binding.assertConfigurationPresent(false));assert.doesNotThrow(()=>binding.assertConfigurationPresent(true));
});
test('same path replacement cannot keep an old Identity binding',async t=>{
 const {RequiredRootBinding}=await import('./identitySelection.js');const home=await fs.mkdtemp(path.join(os.tmpdir(),'identity-root-replacement-'));t.after(()=>fs.rm(home,{recursive:true,force:true}));const root=path.join(home,'data');await fs.mkdir(root);const before=await fs.stat(root);
 const binding=new RequiredRootBinding({mode:'production-required',scope:'preview',home,root,configurationDirectory:path.join(home,'.zeroos'),workspaceParent:home,rootIdentity:[before.dev,before.ino]});
 await fs.rename(root,path.join(home,'old'));await fs.mkdir(root);assert.throws(()=>binding.assertRoot(root),/identity|binding|changed/i);
});
test('required config binding refuses byte drift and same-path replacement',async t=>{
 const {createHash}=await import('node:crypto');const {RequiredRootBinding}=await import('./identitySelection.js');
 const home=await fs.mkdtemp(path.join(fsSync.realpathSync(os.tmpdir()),'required-config-binding-'));t.after(()=>fs.rm(home,{recursive:true,force:true}));
 const file=path.join(home,'config.json'),raw=JSON.stringify({dataRoot:path.join(home,'data'),layoutVersion:1});await fs.writeFile(file,raw);const stat=await fs.stat(file);
 const binding=new RequiredRootBinding({mode:'production-required',scope:'preview',home,root:path.join(home,'data'),workspaceParent:home,configurationDirectory:home,configSha256:createHash('sha256').update(raw).digest('hex'),configIdentity:[stat.dev,stat.ino]});
 assert.doesNotThrow(()=>binding.assertConfigurationFile(file,raw));assert.throws(()=>binding.assertConfigurationFile(file,raw+' '));
 await fs.rename(file,file+'.old');await fs.writeFile(file,raw);assert.throws(()=>binding.assertConfigurationFile(file,raw));
});

test('publication custody keeps exact config checks while ordinary layout remains fenced',async t=>{
 const {createHash}=await import('node:crypto'),{RequiredRootBinding}=await import('./identitySelection.js');
 const home=await fs.mkdtemp(path.join(fsSync.realpathSync(os.tmpdir()),'publication-binding-'));t.after(()=>fs.rm(home,{recursive:true,force:true}));
 const root=path.join(home,'data');await fs.mkdir(root);const file=path.join(home,'config.json'),raw=JSON.stringify({dataRoot:root,layoutVersion:1});await fs.writeFile(file,raw);const stat=await fs.stat(file);
 const binding=new RequiredRootBinding({mode:'production-required',scope:'preview',home,root,workspaceParent:home,configurationDirectory:home,configSha256:createHash('sha256').update(raw).digest('hex'),configIdentity:[stat.dev,stat.ino]});
 await fs.writeFile(path.join(root,'.zeroos-layout-incomplete.json'),'{}');
 assert.doesNotThrow(()=>binding.assertConfigurationCustody(file,raw));assert.throws(()=>binding.assertConfigurationFile(file,raw),/Forward content under legacy selection/);
 assert.throws(()=>binding.assertConfigurationCustody(file,raw+' '),/bytes/);binding.retireConfiguration();assert.throws(()=>binding.assertConfigurationCustody(file,raw),/restart/);
});
