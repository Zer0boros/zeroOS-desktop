/** Fixed descriptor grammar on disposable local files. No release or selector. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {creationFacts,objectID,PortableCreation,receiptDescriptor} from './portableCreation.js';

test('Portable creator facts and receipt bind private objects through the sanctioned prefix rename',t=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'portable-creation-'));
 t.after(()=>fs.rmSync(root,{recursive:true}));
 const stage=path.join(root,'stage');
 fs.mkdirSync(stage,{mode:0o700});
 const rootId=objectID(fs.lstatSync(stage,{bigint:true}));
 const creation=new PortableCreation(stage,rootId);
 const wrapper=path.join(stage,'wrapper'),source=path.join(wrapper,'ZeroOS'),target=path.join(stage,'Data');
 for (const directory of [wrapper,source]){
  fs.mkdirSync(directory,{mode:0o700});
  creation.add(directory,fs.lstatSync(directory,{bigint:true}));
 }
 const original=path.join(source,'payload'),landed=path.join(target,'payload');
 const file=fs.openSync(original,'wx',0o600);
 try{
  fs.writeFileSync(file,'disposable contents');
  fs.fsyncSync(file);
  creation.add(original,fs.fstatSync(file,{bigint:true}));
 }finally{fs.closeSync(file);}
 creation.renameDirectory(source,target);
 creation.removeWrapper(wrapper);
 const channel=path.join(root,'receipt'),fd=fs.openSync(channel,'wx+',0o600);
 try{
  assert.throws(()=>receiptDescriptor(fd,[]),/receipt changed/);
  fs.unlinkSync(channel);
  assert.throws(()=>receiptDescriptor(fd,[fd]),/receipt changed/);
  assert.equal(receiptDescriptor(fd,[0,1,2]),fd);
  creation.finish(fd);
  assert.throws(()=>receiptDescriptor(fd,[]),/receipt changed/);
  const output=Buffer.alloc(4096),length=fs.readSync(fd,output,0,output.length,0);
  assert.deepEqual(JSON.parse(output.subarray(0,length).toString()),{version:1,root:rootId,entries:{
   Data:creationFacts(fs.lstatSync(target,{bigint:true})),
   'Data/payload':creationFacts(fs.lstatSync(landed,{bigint:true})),
  }});
 }finally{fs.closeSync(fd);}
 fs.appendFileSync(landed,' changed');
 assert.throws(()=>creation.require(landed),/receipt changed/);
});
