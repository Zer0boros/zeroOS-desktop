import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {mock,test} from 'node:test';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createBioVaultService} from './biovault.js';
import {createAppleHealthService} from './appleHealth.js';
const root=await fs.mkdtemp('/private/tmp/r15-route-');
const vault=createBioVaultService(async()=>root),health=createAppleHealthService(async()=>root);
mock.module(new URL('./biovault.ts',import.meta.url).href,{namedExports:{bioVault:vault}});
mock.module(new URL('./appleHealth.ts',import.meta.url).href,{namedExports:{appleHealth:health}});
mock.module(new URL('./supervisor.ts',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true}});
mock.module(new URL('./modelProvider.ts',import.meta.url).href,{namedExports:{localMlxProvider:{}}});
const {handle}=await import('./routes/biovault.js');
test('production upload route retains Health observations and cannot promote an older import over a newer manual entry',async()=>{
 await vault.saveWeight({weightKg:80,date:'2026-09-10',measurementId:'manual'});
 let response:unknown;
 const xml='<HealthData><Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Synthetic" unit="kg" value="79" startDate="2026-09-11 10:00:00 +0000" endDate="2026-09-11 10:00:00 +0000"/></HealthData>';
 async function upload() {
  await handle({req:{method:'POST',headers:{}} as IncomingMessage,res:{} as ServerResponse,url:new URL('http://synthetic/biovault/apple-health?filename=synthetic.xml'),sessionSecret:'synthetic',readJson:async()=>({}),sendJson:(_r,code,data)=>{assert.equal(code,200);response=data;},streamUpload:async(_r,file)=>{await fs.writeFile(file,xml);return xml.length;}});
 }
 await upload();assert.equal((response as {body:{weightKg:number}}).body.weightKg,79);
 const first=await vault.status();assert.equal(first.weightObservations?.length,2);
 await vault.saveWeight({weightKg:78,date:'2026-09-12',measurementId:'later'});
 await upload();const second=await vault.status();assert.equal(second.body.weightKg,78);assert.equal(second.weightObservations?.length,3);
 assert.equal(second.weightObservations?.find(o=>o.source==='apple_health')?.instant,'2026-09-11 10:00:00 +0000');
});
test.after(async()=>{await vault.flush();await health.flush();await fs.rm(root,{recursive:true,force:true});});
