import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {parseP3Json,parseP3ProofHeader,parseP3AuthBody,p3HttpProfile,P3_AUTH_BODY_LIMIT} from './p3HttpProtocol.js';
const bytes=(s:string)=>Buffer.from(s);
test('P3 JSON refuses duplicate escaped keys, malformed bytes, depth and non-finite values',()=>{
 for(const s of ['{"a":1,"a":2}','{"a":1,"\\u0061":2}','{"x":[{"a":1,"a":2}]}','{"a":1e999}','{"a":1} false','\ufeff{}','['.repeat(33)+'0'+']'.repeat(33)])assert.throws(()=>parseP3Json(bytes(s)));
 assert.throws(()=>parseP3Json(Buffer.from([0xc0,0xaf])));assert.throws(()=>parseP3Json(bytes(' '.repeat(P3_AUTH_BODY_LIMIT)+'{}'),P3_AUTH_BODY_LIMIT));
 assert.deepEqual(parseP3Json(bytes('{"x":[1.25,true,null,{"a":"é"}]}')),{x:[1.25,true,null,{a:'é'}]});
 assert.throws(()=>parseP3Json(bytes('{"at":1.00000000000000001}'),4096,true));assert.throws(()=>parseP3Json(bytes('{"at":1e-999}'),4096,true));
});
test('P3 closed auth and proof decoding accepts the published owner transcript and refuses ambiguity',async()=>{
 const v=JSON.parse(await fs.readFile(new URL('../shared/contracts/deviceKey.vectors.json',import.meta.url),'utf8'));
 assert.deepEqual(parseP3AuthBody('/enroll/begin',parseP3Json(bytes(v.enrollBegin.canonicalBody))),JSON.parse(v.enrollBegin.canonicalBody));
 const header=Buffer.from(JSON.stringify(v.enrollBegin.proof)).toString('base64url');assert.deepEqual(parseP3ProofHeader('bootstrap',header),v.enrollBegin.proof);
 for(const value of [header+'=',header+'\n',Buffer.from(JSON.stringify(v.enrollBegin.proof).replace('"v":1','"v":1,"v":1')).toString('base64url')])assert.throws(()=>parseP3ProofHeader('bootstrap',value));
 const enrollment={credentialId:v.inputs.credentialId,browserKey:v.inputs.proofRaw,at:v.inputs.at,nonce:v.inputs.nonce,signature:v.loginFinish.signature};assert.equal(parseP3ProofHeader('enrollment',Buffer.from(JSON.stringify(enrollment)).toString('base64url')).credentialId,v.inputs.credentialId);assert.throws(()=>parseP3ProofHeader('enrollment',Buffer.from(JSON.stringify({...enrollment,credentialId:Buffer.alloc(24,4).toString('base64url')})).toString('base64url')));
 for(const body of [{kind:'device-key',credentialId:v.inputs.credentialId,extra:1},{kind:'passkey',credentialId:v.inputs.credentialId},{kind:'device-key',credentialId:'a'.repeat(32)}])assert.throws(()=>parseP3AuthBody('/login/begin',body));
});
test('P3 profile is immutable, descriptor matched, and cannot manufacture a trusted pin',()=>{
 const service={serverId:'srvabcdefghijklmnop',origin:'https://zeroos.home.arpa'},input={authority:{service,authorize:()=>null},server:{...service,caPins:{current:'sha256:'+'a'.repeat(64)}}};
 const result=p3HttpProfile(input,service);input.server.caPins.current='bad';assert.equal(result.server.caPins.current,'sha256:'+'a'.repeat(64));assert(Object.isFrozen(result.server.caPins));
 assert.throws(()=>p3HttpProfile(input,service));assert.throws(()=>p3HttpProfile({...input,server:{...service,caPins:{current:'sha256:'+'a'.repeat(64)}}},null));
});

test('published HTTP examples reuse exact qualified crypto bytes and current closed route fields',async()=>{
 const e=JSON.parse(await fs.readFile(new URL('../shared/contracts/p3Http.examples.json',import.meta.url),'utf8')),v=JSON.parse(await fs.readFile(new URL('../shared/contracts/deviceKey.vectors.json',import.meta.url),'utf8'));
 for(const request of e.requests){assert.deepEqual(parseP3AuthBody(request.target,parseP3Json(Buffer.from(request.raw))),request.body);assert.equal(Number(request.headers['Content-Length']),Buffer.byteLength(request.raw));if(request.headers['X-ZeroOS-Bootstrap'])assert.deepEqual(parseP3ProofHeader('bootstrap',request.headers['X-ZeroOS-Bootstrap']),request.target==='/enroll/begin'?v.enrollBegin.proof:v.loginBegin.proof);}
 assert.equal(e.requests[1].body.signature,v.enrollFinish.signature);assert.equal(e.requests[3].body.signature,v.loginFinish.signature);assert.equal(typeof e.success.enrollmentApproved.data.checkedAt,'string');assert.equal(e.success.enrollmentApproved.data.credentialId,v.inputs.credentialId);assert.equal(e.cookie.tokenInJSON,false);
});
