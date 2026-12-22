import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createBackupService} from './backup.js';
import {OrdinaryOperations} from './ordinaryOperations.js';

async function fixture(){
 const base=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'config-checkpoint-')));
 const home=path.join(base,'home'),root=path.join(base,'data'),config=path.join(home,'.zeroos/config.json');
 await fs.mkdir(path.dirname(config),{recursive:true,mode:0o700});
 await fs.mkdir(path.join(home,'Desktop'),{recursive:true});await fs.mkdir(root,{mode:0o700});
 const bytes=JSON.stringify({dataRoot:root,layoutVersion:1})+'\n';await fs.writeFile(config,bytes,{mode:0o600});
 await fs.mkdir(path.join(root,'runtime/mlx/bin'),{recursive:true});await fs.symlink('/usr/bin/false',path.join(root,'runtime/mlx/bin/python'));
 return {base,home,root,config,bytes};
}

test('configuration-only Backup freezes exact selector before packaging and excludes venv links',async()=>{
 const p=await fixture(),operations=new OrdinaryOperations();operations.open('running');let packaged=false;
 const service=createBackupService({homeDir:p.home,repoRoot:process.cwd(),stateFile:path.join(p.base,'status.json'),audit:{append:async()=>{}},operationCoordinator:operations,resolveConfig:async()=>({dataRoot:p.root,layoutVersion:1}),flushPersistentWrites:async()=>{},runner:async(_cmd,args,options)=>{
  assert.ok(args.includes('--include-configuration'));
  assert.equal(await fs.readFile(options.env.ZEROOS_BACKUP_CONFIG_SNAPSHOT!,'utf8'),p.bytes);
  await assert.rejects(fs.stat(path.join(options.env.ZEROOS_DATA_ROOT!,'runtime')),{code:'ENOENT'});
  // Packaging uses frozen bytes even if an external actor changes the selector after the gate is released.
  await fs.writeFile(p.config,'changed after capture');
  assert.equal(await fs.readFile(options.env.ZEROOS_BACKUP_CONFIG_SNAPSHOT!,'utf8'),p.bytes);
  packaged=true;return {exitCode:1,stdout:'',stderr:'fixture stops after packaging boundary'};
 }});
 try{await service.start({includeConfiguration:true} as never);await service.waitForCurrentRun();assert.equal(packaged,true,service.peek().error??'packager not reached');}
 finally{await fs.rm(p.base,{recursive:true,force:true});}
});

test('unsafe or stale selected configuration never reaches packaging',async()=>{
 for(const kind of ['missing','symlink','hardlink','oversize','changed'] as const){
  const p=await fixture(),operations=new OrdinaryOperations();operations.open('running');let packaged=false;
  if(kind==='missing')await fs.unlink(p.config);
  if(kind==='symlink'){await fs.rename(p.config,p.config+'.target');await fs.symlink(p.config+'.target',p.config);}
  if(kind==='hardlink')await fs.link(p.config,p.config+'.link');
  if(kind==='oversize')await fs.writeFile(p.config,' '.repeat(8193));
  const service=createBackupService({homeDir:p.home,repoRoot:process.cwd(),stateFile:path.join(p.base,'status.json'),audit:{append:async()=>{}},operationCoordinator:operations,resolveConfig:async()=>({dataRoot:p.root,layoutVersion:1}),flushPersistentWrites:async()=>{},...(kind==='changed'?{capture:async(source:string)=>{await fs.writeFile(p.config,p.bytes+' ');const staging=await fs.mkdtemp(path.join(p.base,'stage-'));await fs.mkdir(path.join(staging,'ZeroOS'));return {sourceRoot:source,stagingRoot:staging,dataRoot:path.join(staging,'ZeroOS'),capturedAt:new Date().toISOString(),cleanup:async()=>fs.rm(staging,{recursive:true,force:true})};}}:{}),runner:async()=>{packaged=true;return {exitCode:1,stdout:'',stderr:'must not run'};}});
  try{await service.start({includeConfiguration:true} as never);await service.waitForCurrentRun();assert.equal(service.peek().state,'failed',kind);assert.equal(packaged,false,kind);assert.match(service.peek().error??'',/configuration|selector/i,kind);}
  finally{await fs.rm(p.base,{recursive:true,force:true});}
 }
});

test('v2 route configuration is captured byte-for-byte by the existing Backup owner',async()=>{
 const p=await fixture();
 try{
  const {captureBackupConfiguration}=await import('./backupConfiguration.js');
  const {parseSelectedConfiguration}=await import('../shared/contracts/privateConnection.js');
  const value={dataRoot:p.root,layoutVersion:1,privateConnection:{version:2,origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},storeId:'00000000-0000-4000-8000-000000000000',routeBinding:{version:1,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'}}};
  const bytes=JSON.stringify(value)+'\n';await fs.writeFile(p.config,bytes);
  const capture=await captureBackupConfiguration(p.config,p.root,1,p.home);await capture.assertCurrent();assert.equal(capture.bytes.toString(),bytes);assert.deepEqual(parseSelectedConfiguration(JSON.parse(capture.bytes.toString())),value);
 }finally{await fs.rm(p.base,{recursive:true,force:true});}
});
