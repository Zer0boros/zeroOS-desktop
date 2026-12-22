/** Synthetic process boundary; exact parent descriptor correlation and precision only. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {custodyFixture} from './p3Custody.fixture.js';
import {loadP3Artifacts} from './p3Artifacts.js';
import type {P3EnrollmentRequest} from './p3Enrollment.js';
const enrollmentUrl=new URL('./p3Enrollment.ts',import.meta.url).href,setupUrl=new URL('./p3Setup.ts',import.meta.url).href;
const originalEnrollment=await import(enrollmentUrl),originalSetup=await import(setupUrl);
let fixtureEnroll:(request:P3EnrollmentRequest)=>unknown,fixtureCheckState:()=>void;
mock.module(enrollmentUrl,{namedExports:{...originalEnrollment,runP3Enrollment:async(_pin:unknown,request:P3EnrollmentRequest)=>fixtureEnroll(request)}});
mock.module(setupUrl,{namedExports:{...originalSetup,runP3Setup:async()=>fixtureCheckState()}});
const custodyUrl=new URL('./p3Custody.ts?enrollment-receipt-test',import.meta.url).href,{planP3Custody}=await import(custodyUrl);
const large=9007199254740992n;
for(const mode of ['matching','initial-mismatch','later-mismatch'] as const)test('enrollment receipt retains exact descriptor inode '+mode,async t=>{
 const f=await custodyFixture(t,'prepared',undefined,false,true),artifacts=(await loadP3Artifacts(f.binding,f.release))!,marker=path.join(f.paths.slot,'node-enrollment.json'),originalLstat=fs.lstatSync,originalFstat=fs.fstatSync;
 let actualInode:bigint|undefined,observed=mode==='initial-mismatch'?large+1n:large,checks=0;
 assert.equal(Number(large),Number(large+1n));
 const project=(s:fs.BigIntStats)=>Object.assign(Object.create(Object.getPrototypeOf(s)),s,{ino:observed}) as fs.BigIntStats;
 t.mock.method(fs,'lstatSync',((name:fs.PathLike,options?:{bigint?:boolean})=>{const s=originalLstat(name,options as {bigint:true});return options?.bigint&&String(name)===marker?project(s):s;}) as typeof fs.lstatSync);
 t.mock.method(fs,'fstatSync',((fd:number,options?:{bigint?:boolean})=>{const s=originalFstat(fd,options as {bigint:true});return options?.bigint&&actualInode!==undefined&&s.ino===actualInode?project(s):s;}) as typeof fs.fstatSync);
 // This fixture substitutes only process settlement/state validation; the real custody publisher
 // still reads the real marker bytes and compares the injected 64-bit descriptor facts.
 const {createHash}=await import('node:crypto');fixtureEnroll=request=>{
  const bytes=Buffer.from(request.reservationBase64url,'base64url');fs.writeFileSync(marker,bytes,{mode:0o600,flag:'wx'});const s=originalLstat(marker,{bigint:true});actualInode=s.ino;
  return {node:{...f.node,hostname:request.hostname},reservation:{device:String(s.dev),inode:String(large),sha256:createHash('sha256').update(bytes).digest('hex')}};
 };
 fixtureCheckState=()=>{checks++;if(mode==='later-mismatch')observed=large+1n;};
 const plan=planP3Custody(f.binding,f.storeId,artifacts,'enroll',{expectedTailnetId:'tailnet-fixture',authKey:'tskey-auth-SYNTHETIC_PRECISION'}),operation=plan.publish(()=>{});
 if(mode==='matching'){assert.equal((await operation).state,'configured');assert.equal(checks,1);}
 else{await assert.rejects(operation);assert.equal(JSON.parse(fs.readFileSync(path.join(f.paths.slot,'bundle.json'),'utf8')).state,'prepared');assert.equal(checks,mode==='initial-mismatch'?0:1);}
});
