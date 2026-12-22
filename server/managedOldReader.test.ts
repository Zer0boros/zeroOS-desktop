import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test,mock} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const exec=promisify(execFile),checkout=process.env.ZEROOS_P3_OLD_READER;
if(checkout){
 const url=(name:string)=>pathToFileURL(path.join(checkout,'server',name+'.ts')).href;
 mock.module(url('supervisor'),{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})}});
 const permissions=await import(url('permissions')),coding=await import(url('codingAgent'));
 const root=process.env.ZEROOS_P3_ROOT!,repo=process.env.ZEROOS_P3_REPO!,files=['permissions/store.json','coding/store.json'];const before=await Promise.all(files.map(f=>fs.readFile(path.join(root,f))));
 if(process.env.ZEROOS_P3_FORWARD==='1'){
  await assert.rejects(permissions.status(),/schema|version/i);await assert.rejects(permissions.grantProject({projectId:'new',path:repo,allowedRoots:['app']}),/schema|version/i);
  await assert.rejects(coding.listStatus(),/CALLER_INVALID_KEYS|provenance/);await assert.rejects(coding.registerProject({path:repo,allowedRoots:['app']}),/CALLER_INVALID_KEYS|provenance/);
 }else{await permissions.status();await coding.listStatus();}
 for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(path.join(root,files[i])),before[i]);
 console.log(JSON.stringify({checkout,forward:process.env.ZEROOS_P3_FORWARD==='1',hashes:before.map(b=>createHash('sha256').update(b).digest('hex')),unchanged:true}));
}else test('actual Run30 and Run16 pre-change snapshots read, PE4/buildCreated2 forward reads and mutations refuse',async t=>{
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'run33-old-reader-')),root=path.join(home,'data');await fs.mkdir(path.join(home,'.zeroos'),{recursive:true});await fs.writeFile(path.join(home,'.zeroos/config.json'),JSON.stringify({dataRoot:root,layoutVersion:1}));for(const dir of ['permissions','coding'])await fs.mkdir(path.join(root,dir),{recursive:true});
 const repo=path.join(home,'valid-repository');await fs.mkdir(path.join(repo,'app'),{recursive:true});await fs.writeFile(path.join(repo,'app/readme.txt'),'valid');for(const args of [['init','-b','main'],['add','.'],['-c','user.name=fixture','-c','user.email=fixture@invalid','commit','-m','fixture']])await exec('/usr/bin/git',['-C',repo,...args]);
 const legacyPe={schemaVersion:1,principal:'local-owner',grants:[],savedAt:1},legacyCode={schemaVersion:1,projects:[],tasks:[],savedAt:1};
 const identity={path:root+'/primary',device:1,inode:2,commonPath:root+'/primary/.git',commonDevice:1,commonInode:3};
 const forwardPe={...legacyPe,schemaVersion:4,variant:1,revision:1,managedAreas:[]},forwardCode={...legacyCode,projects:[{id:'managed',name:'managed',path:root+'/primary',realPath:root+'/primary',allowedRoots:['app'],registeredAt:1,baseBranch:'main',buildCreated:{version:2,initialCommit:'a'.repeat(40),repository:identity,managed:{areaId:'area_'+'b'.repeat(64),areaRevision:1,allocationKey:'c'.repeat(64)}}}]};
 await fs.writeFile(path.join(home,'pre-permissions.json'),JSON.stringify(legacyPe));await fs.writeFile(path.join(home,'pre-coding.json'),JSON.stringify(legacyCode));
 for(const [dir,commit] of [[(process.env.ZEROOS_QUALIFICATION_READERS ? path.join(process.env.ZEROOS_QUALIFICATION_READERS,'run30') : '/private/tmp/zer0-run30-natural-build-projects-20261012'),'b5032d518a6c633442cba6bf7e18e6792f1fd228'],[(process.env.ZEROOS_QUALIFICATION_READERS ? path.join(process.env.ZEROOS_QUALIFICATION_READERS,'run16') : '/private/tmp/zer0-run16-failed-draft-inspection-20261011'),'f1fb2c5f350fda0b24706506bac0d7792ab42d35']]){
  assert.equal((await exec('/usr/bin/git',['-C',dir,'rev-parse','HEAD'])).stdout.trim(),commit);assert.equal((await exec('/usr/bin/git',['-C',dir,'status','--porcelain','--untracked-files=no'])).stdout.trim(),'');
  for(const forward of [false,true]){await fs.writeFile(path.join(root,'permissions/store.json'),JSON.stringify(forward?forwardPe:legacyPe));await fs.writeFile(path.join(root,'coding/store.json'),JSON.stringify(forward?forwardCode:legacyCode));const result=await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx',fileURLToPath(import.meta.url)],{cwd:process.cwd(),env:{...process.env,HOME:home,ZEROOS_P3_OLD_READER:dir,ZEROOS_P3_ROOT:root,ZEROOS_P3_REPO:repo,ZEROOS_P3_FORWARD:forward?'1':'0'}});t.diagnostic(result.stdout.trim());}
 }t.diagnostic('Preserved matched synthetic snapshots: '+home);
});
