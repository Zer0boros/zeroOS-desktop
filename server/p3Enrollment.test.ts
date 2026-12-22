import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import {Readable} from 'node:stream';import type {IncomingMessage} from 'node:http';
import {encodeP3Enrollment,parseP3EnrollmentReservation,readP3EnrollmentBody} from './p3Enrollment.js';import {custodyFixture} from './p3Custody.fixture.js';import {loadP3Artifacts} from './p3Artifacts.js';import {readP3Custody,planP3Custody} from './p3Custody.js';
const reserved={schema:1 as const,storeId:'store café / β\n',serverId:'srvabcdefghijklmnop',generation:'12345678-1234-4123-8123-123456789abc',expectedTailnetId:'tailnet-fixture',hostname:'zeroos-srvabcdefghijklmnop'};
const input={...reserved,directory:'/private/tmp/p3/node',reservationBase64url:Buffer.from(JSON.stringify(reserved)).toString('base64url'),authKey:'tskey-auth-SYNTHETIC_ONLY_NOT_A_CREDENTIAL'};
test('private enrollment frame carries exact reservation bytes and enforces actual encoded8KiB',()=>{
 const b=encodeP3Enrollment(input);assert.equal(b.subarray(0,8).toString(),'ZP3ENR1\n');assert.equal(b.readUInt32BE(8),b.length-12);const decoded=JSON.parse(b.subarray(12).toString());assert.deepEqual(parseP3EnrollmentReservation(Buffer.from(decoded.reservationBase64url,'base64url')),reserved);
 for(const patch of [{authKey:''},{authKey:'tskey-client-not-allowed'},{authKey:'tskey-auth-'+'a'.repeat(512)},{directory:'/private/tmp/../other'},{directory:'/'+'"'.repeat(4095)},{expectedTailnetId:'other'},{reservationBase64url:input.reservationBase64url+'='},{extra:true}])assert.throws(()=>encodeP3Enrollment({...input,...patch}));
 assert.throws(()=>parseP3EnrollmentReservation(Buffer.from(JSON.stringify(reserved).replace('{','{"schema":1,'))));
});
test('host body preserves duplicate evidence, rejects invalid UTF8 and bounds bytes before parsing',async()=>{
 const read=(b:Buffer|string)=>readP3EnrollmentBody(Readable.from([b]) as IncomingMessage);
 assert.deepEqual(await read('{"expectedRevision":1}'),{expectedRevision:1});for(const raw of ['{"authKey":"a","authKey":"b"}',Buffer.from([255]),' '.repeat(8193),'{"expectedRevision":1.5}'])await assert.rejects(read(raw));
});
test('reservation is attempted/unconfirmed; ordinary configure and replay cannot complete it',async t=>{
 const f=await custodyFixture(t,'prepared'),a=(await loadP3Artifacts(f.binding,f.release))!,before=await fs.readFile(path.join(f.paths.slot,'bundle.json'));
 const body={schema:1,storeId:f.storeId,serverId:f.intent.serverId,generation:f.intent.generation,expectedTailnetId:'tailnet-fixture',hostname:'zeroos-'+f.intent.serverId};await fs.writeFile(path.join(f.paths.slot,'node-enrollment.json'),JSON.stringify(body),{mode:0o600});
 const selected=readP3Custody(f.binding,f.storeId,a)!;assert.equal(selected.view.state,'prepared');assert.equal('enrollment' in selected.view&&selected.view.enrollment,'attempted');assert.equal(selected.input,undefined);
 assert.throws(()=>planP3Custody(f.binding,f.storeId,a,'configure',f.node));assert.throws(()=>planP3Custody(f.binding,f.storeId,a,'enroll',{expectedTailnetId:'tailnet-fixture',authKey:input.authKey}));assert.deepEqual(await fs.readFile(path.join(f.paths.slot,'bundle.json')),before);
 await fs.rename(path.join(f.paths.slot,'node-enrollment.json'),path.join(f.paths.slot,'reserved-retained'));await fs.writeFile(path.join(f.paths.slot,'node-enrollment.json'),JSON.stringify(body),{mode:0o600});assert.throws(()=>selected.check());
});
