import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test,mock} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const exec=promisify(execFile),worker=process.env.ZEROOS_P2_OLD_READER;
if(worker){
 const url=(name:string)=>pathToFileURL(path.join(worker,'server',name+'.ts')).href;
 mock.module(url('supervisor'),{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})}});
 mock.module(url('modelProvider'),{namedExports:{localMlxProvider:{chat:()=>{throw new Error('No model allowed');}}}});
 const service=await import(url('conversations')) as typeof import('./conversations.js');
 const file=path.join(process.env.ZEROOS_P2_ROOT!,'conversations/user.json'),before=await fs.readFile(file);
 if(process.env.ZEROOS_P2_FORWARD==='1'){
  await assert.rejects(service.loadWorkspace('user'),/schema\/access/);
  await assert.rejects(service.saveWorkspace('user',[],'',1),/schema\/access/);
 }else assert.equal((await service.loadWorkspace('user')).workspace.conversations[0].id,'legacy');
 assert.deepEqual(await fs.readFile(file),before);console.log(JSON.stringify({checkout:worker,forward:process.env.ZEROOS_P2_FORWARD==='1',sha256:createHash('sha256').update(before).digest('hex'),unchanged:true}));
}else{
 test('actual clean Run30 and Run16 processes open matched pre-change snapshots and refuse v5 read/write without mutation',async t=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'zer0-p2-old-reader-'));process.env.HOME=home;
  const config=await import('./config.js');const root=path.join(home,'synthetic-data');await config.writeConfig({dataRoot:root,layoutVersion:1});await fs.mkdir(path.join(root,'conversations'),{recursive:true});
  for(const [checkout,commit,version] of [
   [(process.env.ZEROOS_QUALIFICATION_READERS ? path.join(process.env.ZEROOS_QUALIFICATION_READERS,'run30') : '/private/tmp/zer0-run30-natural-build-projects-20261012'),'b5032d518a6c633442cba6bf7e18e6792f1fd228',4],
   [(process.env.ZEROOS_QUALIFICATION_READERS ? path.join(process.env.ZEROOS_QUALIFICATION_READERS,'run16') : '/private/tmp/zer0-run16-failed-draft-inspection-20261011'),'f1fb2c5f350fda0b24706506bac0d7792ab42d35',3],
  ] as const){
   assert.equal((await exec('/usr/bin/git',['-C',checkout,'rev-parse','HEAD'])).stdout.trim(),commit);
   assert.equal((await exec('/usr/bin/git',['-C',checkout,'status','--porcelain','--untracked-files=no'])).stdout.trim(),'');
   const legacy={schemaVersion:version,access:'user',revision:1,currentId:'legacy',savedAt:1,conversations:[{id:'legacy',title:'Synthetic old snapshot',createdAt:1,updatedAt:1,messages:[]}]};
   const file=path.join(root,'conversations/user.json'),bytes=JSON.stringify(legacy);await fs.writeFile(file,bytes);await fs.writeFile(path.join(home,`pre-${version}.json`),bytes);
   for(const forward of [false,true]){
    if(forward)await fs.writeFile(file,JSON.stringify({...legacy,schemaVersion:5,conversations:[{...legacy.conversations[0],experience:'zer0'}]}));
    const result=await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx',fileURLToPath(import.meta.url)],{cwd:process.cwd(),env:{...process.env,ZEROOS_P2_OLD_READER:checkout,ZEROOS_P2_ROOT:root,ZEROOS_P2_FORWARD:forward?'1':'0'},maxBuffer:1024*1024});t.diagnostic(result.stdout.trim());
   }
  }
  t.diagnostic('Preserved synthetic pre-change snapshots at '+home);
 });
}
