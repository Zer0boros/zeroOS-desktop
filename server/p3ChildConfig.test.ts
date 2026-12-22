import test from 'node:test';
import assert from 'node:assert/strict';
import {captureP3ChildConfig,encodeP3ChildConfig,p3SeparateDirectory} from './p3ChildConfig.js';
const value={serviceId:'srvabcdefghijklmnop',tailnetId:'tailnet-fixture',selfStableId:'server-fixture',selfKey:'nodekey:'+'a'.repeat(64),directory:'/private/tmp/p3-fixture-state',hostname:'p3-fixture',controlUrl:'https://controlplane.tailscale.com'};
test('P3 private startup frame has exact bounded field order and immutable one-read capture',()=>{
 const reads=new Map<string,number>(),source=Object.fromEntries(Object.entries(value).map(([name,v])=>[name,v]));
 for(const [name,v]of Object.entries(value))Object.defineProperty(source,name,{get(){reads.set(name,(reads.get(name)??0)+1);return v;}});
 const captured=captureP3ChildConfig(source as typeof value,value.serviceId),frame=encodeP3ChildConfig(captured);
 assert(Object.isFrozen(captured));assert.deepEqual(captured,value);for(const count of reads.values())assert.equal(count,1);
 assert.equal(frame.subarray(0,8).toString(),'ZP3CFG1\n');assert.equal(frame.readUInt32BE(8),frame.length-12);
 let offset=12;const fields=[];while(offset<frame.length){const length=frame.readUInt16BE(offset);offset+=2;fields.push(frame.subarray(offset,offset+length).toString());offset+=length;}
 assert.deepEqual(fields,Object.values(value));assert.equal(offset,frame.length);
 assert.equal(frame.toString('hex'),Buffer.concat([Buffer.from('ZP3CFG1\n'),Buffer.from([0,0,0,207]),...Object.values(value).flatMap(v=>{const b=Buffer.from(v),n=Buffer.alloc(2);n.writeUInt16BE(b.length);return[n,b];})]).toString('hex'));
});
test('P3 capture rejects coerced object fields rather than returning mutable objects',()=>{
 for(const patch of [{selfKey:{toString:()=>value.selfKey}},{hostname:{toString:()=>value.hostname}},{hostname:123}])assert.throws(()=>captureP3ChildConfig({...value,...patch} as unknown as typeof value,value.serviceId));
});
test('P3 config refuses alternate identities, fields, invalid text and overlapping custody',()=>{
 for(const patch of [{serviceId:'srvwrong'},{tailnetId:''},{selfStableId:'a\nsecret'},{selfKey:'nodekey:'+'A'.repeat(64)},{directory:'relative'},{directory:'/private/tmp/../tmp/a'},{hostname:'UPPER'},{controlUrl:'https://other.invalid'},{directory:'/'+ 'a'.repeat(4096)}])assert.throws(()=>captureP3ChildConfig({...value,...patch},value.serviceId),/P3 child configuration unavailable/);
 assert.throws(()=>captureP3ChildConfig({...value,authKey:'not-allowed'} as unknown as typeof value,value.serviceId));
 for(const d of ['/private/tmp/root','/private/tmp/root/child','/private/tmp'])assert.throws(()=>p3SeparateDirectory(d,'/private/tmp/root'));
 p3SeparateDirectory('/private/tmp/state','/private/tmp/root');
});
