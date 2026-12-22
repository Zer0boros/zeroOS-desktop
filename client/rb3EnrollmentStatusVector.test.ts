// RB3 delta5 (X delta4 review B-1): the phone's signed GET /enrollment/status against Helper2's golden vector.
// shared/contracts/enrollmentStatus.vector.json is VENDORED, byte-identical to Helper2 commit e386d1d (branch helper2-rb3-d7,
// "golden vector ... for Builder") and unchanged at the source of record, branch helper2-rb3-d7-r2 HEAD 2bc0497f (read with
// git show, not merged; sha256 e97396d7...). Test data only: the phone bundle never reads it. Any drift fails the pin below.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createHash,webcrypto} from 'node:crypto';
import {enrollmentStatusMessage,ENROLLMENT_STATUS_HEADER,ENROLLMENT_STATUS_PATH} from '../shared/contracts/enrollmentStatus.ts';
import {enrollmentStatus,enrollmentStatusHeader,type StatusInit} from '../personal/ui/approvalWait.ts';

const VECTOR_BLOB='7df07e3ea66d697e496e5d6aea4826c51c609837';
const VECTOR_SHA256='e97396d754881917b9972cf03f0764495f80a5e7b8db59c957edde8ac7922855';
type Vector={version:string;origin:string;path:string;method:string;proof:{credentialId:string;browserKey:string;at:number;nonce:string;signature:string};message:string;messageSha256:string;header:string;serverNowForVector:number};
const load=async()=>{const bytes=await fs.readFile(new URL('../shared/contracts/enrollmentStatus.vector.json',import.meta.url));return {bytes,v:JSON.parse(bytes.toString('utf8')) as Vector};};
const unb64=(s:string)=>Buffer.from(s.replace(/-/g,'+').replace(/_/g,'/'),'base64');
const prover=(v:Vector,seen:string[])=>({browserKey:()=>v.proof.browserKey,nonce:()=>v.proof.nonce,sign:async(m:string)=>{seen.push(m);return v.proof.signature;}});

test('B-1 vector: vendored byte-identical to Helper2 e386d1d (git blob and sha256)',async()=>{
 const {bytes}=await load();
 assert.equal(createHash('sha256').update(bytes).digest('hex'),VECTOR_SHA256);
 assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),VECTOR_BLOB);
});
test('B-1 vector: the shared message builder reproduces the vector message byte for byte; the signature verifies with proof.browserKey',async()=>{
 const {v}=await load();
 assert.equal(v.path,ENROLLMENT_STATUS_PATH);assert.equal(v.method,'GET');
 const {signature,...fields}=v.proof;
 const message=enrollmentStatusMessage(v.origin,fields);
 assert.equal(message,v.message);
 assert.equal(createHash('sha256').update(message).digest('hex'),v.messageSha256);
 const key=await webcrypto.subtle.importKey('raw',unb64(v.proof.browserKey),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 assert.equal(unb64(signature).length,64,'P1363 r||s');
 assert.equal(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,unb64(signature),new TextEncoder().encode(message)),true);
 assert.equal(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,unb64(signature),new TextEncoder().encode(message+'x')),false,'control');
});
test('B-1 vector: the phone signs exactly the vector message and sends exactly the vector header (same key order)',async()=>{
 const {v}=await load();const seen:string[]=[];
 assert.equal(await enrollmentStatusHeader(v.origin,v.proof.credentialId,prover(v,seen),v.proof.at),v.header);
 assert.deepEqual(seen,[v.message]);
});
test('B-1 vector: the real adapter sends GET origin+/enrollment/status, no query or body or cookie, with the vector header; 200 pending reads as pending',async()=>{
 const {v}=await load();const seen:string[]=[];const calls:{url:string;init:StatusInit}[]=[];
 const answer=await enrollmentStatus(v.proof.credentialId,{origin:v.origin,prover:prover(v,seen),now:()=>v.serverNowForVector,
  fetch:async(url,init)=>{calls.push({url,init});return {status:200,headers:{get:()=>null},json:async()=>({ok:true,data:{status:'pending',checkedAt:new Date(v.serverNowForVector).toISOString()}})};}});
 assert.equal(answer.status,'pending');
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,v.origin+v.path);
 assert.equal(calls[0].init.method,'GET');assert.equal(calls[0].init.credentials,'omit');
 assert.deepEqual(Object.keys(calls[0].init.headers),[ENROLLMENT_STATUS_HEADER]);
 assert.equal(calls[0].init.headers[ENROLLMENT_STATUS_HEADER],v.header);
 assert.equal('body' in calls[0].init,false);
 assert.deepEqual(seen,[v.message]);
});
