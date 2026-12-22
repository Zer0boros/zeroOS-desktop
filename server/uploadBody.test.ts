import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import type {IncomingMessage} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {streamUpload} from './uploadBody.js';

test('Run61 stream body preserves bytes and refuses oversized, truncated, aborted and revoked uploads',async t=>{
 const root=await mkdtemp(join(tmpdir(),'run61-upload-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const file=join(root,'temporary');
 const request=(chunks:Buffer[],complete=true)=>Object.assign(Readable.from(chunks),{complete}) as unknown as IncomingMessage;
 const chunks=[Buffer.alloc(65536,21),Buffer.alloc(65536,32)];
 assert.equal(await streamUpload(request(chunks),file),131072);assert.deepEqual(await readFile(file),Buffer.concat(chunks));
 await assert.rejects(streamUpload(request(chunks),file,100000),/exceeds/);
 await assert.rejects(streamUpload(request(chunks,false),file),/truncated/);
 await assert.rejects(streamUpload(request([]),file),/empty/);
 const broken=Object.assign(Readable.from((async function*(){yield chunks[0];throw Error('aborted');})()),{complete:false}) as unknown as IncomingMessage;
 await assert.rejects(streamUpload(broken,file),/aborted/);
 let checks=0;await assert.rejects(streamUpload(request(chunks),file,400*1024*1024,()=>{if(++checks===3)throw Error('revoked');}),/revoked/);
 assert.equal((await readFile(file)).length,65536,'refused bytes never enter temporary file');
});

test('Run61 BioVault propagation rechecks immediately before atomic publication',async t=>{
 const {createBioVaultService}=await import('./biovault.js');
 const root=await mkdtemp(join(tmpdir(),'run61-vault-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const service=createBioVaultService(async()=>root);await service.saveBody({heightCm:170});
 const file=join(root,'biovault','vault.json'),before=await readFile(file);
 for(const action of ['height','weight']){
  let checks=0;const check=()=>{if(++checks===2)throw Error('expired');};
  await assert.rejects(action==='height'?service.saveBody({heightCm:180},{checkAdmission:check}):service.recordAppleWeights([{id:'synthetic',kg:80,date:'2026-10-21',precision:'date',source:'apple_health'}],check),/expired/);
  assert.deepEqual(await readFile(file),before);
 }
});
