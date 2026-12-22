import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
const home=await fs.mkdtemp('/private/tmp/config-creation-');process.env.HOME=home;
const directory=path.join(home,'.zeroos'),file=path.join(directory,'config.json');let wrongOwner='',failRename=false,wrongAfterMkdir=false;
mock.module('node:fs/promises',{defaultExport:{...fs,mkdir:async(...args:Parameters<typeof fs.mkdir>)=>{const result=await fs.mkdir(...args);if(wrongAfterMkdir)wrongOwner=directory;return result;},lstat:async(...args:Parameters<typeof fs.lstat>)=>{const stat=await fs.lstat(...args);return String(args[0])===wrongOwner?new Proxy(stat,{get:(s,key)=>key==='uid'?process.getuid!()+1:Reflect.get(s,key)}):stat;},rename:async(...args:Parameters<typeof fs.rename>)=>{if(failRename)throw Object.assign(Error('fixture rename failure'),{code:'EIO'});return fs.rename(...args);}}});
const {writeConfig,ConfigurationError}=await import('./config.js');
const value={dataRoot:path.join(home,'data'),layoutVersion:1};
test.after(()=>fs.rm(home,{recursive:true,force:true}));
const fresh=()=>fs.rm(directory,{recursive:true,force:true});
for(const mask of [0o022,0o002])test(`W72 secure config creation under umask ${mask.toString(8)}`,async()=>{
 await fresh();const previous=process.umask(mask);
 try{await writeConfig(value);assert.equal((await fs.stat(directory)).mode&0o777,0o700,'new directory mode');assert.equal((await fs.stat(file)).mode&0o777,0o600,'new file mode');
 execFileSync('/usr/bin/python3',['-B','-c',`import sys,os;from pathlib import Path;sys.path.insert(0,'scripts');from qualification import real;real(Path(${JSON.stringify(directory)}),os.getuid(),'directory');real(Path(${JSON.stringify(file)}),os.getuid(),'file')`]);assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),value);
 }finally{process.umask(previous);}
});
test('existing unsafe config custody refuses without repair or foreign writes',async()=>{
 for(const target of [directory,file]){await fresh();await fs.mkdir(directory,{mode:0o700});await fs.writeFile(file,JSON.stringify(value),{mode:0o600});wrongOwner=target;try{await assert.rejects(writeConfig(value));}finally{wrongOwner='';}assert.equal(await fs.readFile(file,'utf8'),JSON.stringify(value));}
 for(const target of [directory,file]){await fresh();await fs.mkdir(directory,{mode:0o700});await fs.writeFile(file,JSON.stringify(value),{mode:0o600});await fs.chmod(target,0o777);await assert.rejects(writeConfig(value));assert.equal((await fs.stat(target)).mode&0o777,0o777);assert.equal(await fs.readFile(file,'utf8'),JSON.stringify(value));}
 await fresh();const foreign=path.join(home,'foreign');await fs.mkdir(foreign,{mode:0o700});await fs.writeFile(path.join(foreign,'config.json'),JSON.stringify(value),{mode:0o600});await fs.symlink(foreign,directory);await assert.rejects(writeConfig(value));assert.equal(await fs.readFile(path.join(foreign,'config.json'),'utf8'),JSON.stringify(value));await fs.unlink(directory);
 await fs.mkdir(directory,{mode:0o700});await fs.symlink(path.join(foreign,'config.json'),file);await assert.rejects(writeConfig(value));assert.equal((await fs.lstat(file)).isSymbolicLink(),true);
});
test('existing valid permissions remain; rename failure preserves bytes and cleans temporary file',async()=>{
 await fresh();await fs.mkdir(directory,{mode:0o755});await fs.writeFile(file,JSON.stringify(value),{mode:0o644});
 // These are the existing fixture permissions to preserve, independent of umask.
 await fs.chmod(directory,0o755);await fs.chmod(file,0o644);
 const bytes=await fs.readFile(file);failRename=true;
 try{await assert.rejects(writeConfig(value));}finally{failRename=false;}
 assert.deepEqual(await fs.readFile(file),bytes);assert.deepEqual(await fs.readdir(directory),['config.json']);assert.equal((await fs.stat(directory)).mode&0o777,0o755);assert.equal((await fs.stat(file)).mode&0o777,0o644);
 await writeConfig(value);assert.equal((await fs.stat(directory)).mode&0o777,0o755);assert.equal((await fs.stat(file)).mode&0o777,0o600);
});

test('post-mkdir custody refusal preserves permission classification',async()=>{
 await fresh();wrongAfterMkdir=true;
 try{await assert.rejects(writeConfig(value),error=>error instanceof ConfigurationError&&error.kind==='permission');}
 finally{wrongAfterMkdir=false;wrongOwner='';}
 assert.equal((await fs.stat(directory)).mode&0o777,0o700);assert.deepEqual(await fs.readdir(directory),[]);
});
