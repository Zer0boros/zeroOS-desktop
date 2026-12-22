// b07 (2): unsigned non-401/403 stage refusals use the neutral F2 tone: "the admin", no Owner, no product name, no success claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import {PersonalClient,PersonalRequestError} from './personalClient.js';
import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection.js';
const F2_NEUTRAL=/owner|stud[i]o|success|signed in|enrolled|complete/i;
const EXPECTED={
 '/login/begin':"Sign-in is not available for this device. Ask the admin to check this device's access.",
 '/login/finish':"Passkey sign-in was not accepted. Try Use passkey again; if it is still refused, ask the admin to check this device's access.",
 '/enroll/finish':"Enrollment was not confirmed. Ask the admin to check this device's access before trying again.",
 '/enroll/begin':'Request refused. Refresh status or sign in again before retrying.',
} as const;
for(const status of [400,409,429,500,503])test(`b07: unsigned ${status} stage refusal copy is neutral and exact`,async()=>{
 let calls=0;const client=new PersonalClient(async()=>{calls++;return Response.json({ok:false,error:{message:'secret-internal-detail'}},{status});},LEGACY_PRIVATE_ORIGIN);
 for(const [target,expected] of Object.entries(EXPECTED)){
  const before=calls;
  await assert.rejects(client.call(target as keyof typeof EXPECTED,{}),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='operation'&&e.message===expected,`${status} ${target}`);
  assert.equal(calls-before,1,'no automatic retry');
 }
});
test('b07: stage copy never names Owner, the product, or claims success',()=>{
 for(const m of Object.values(EXPECTED))assert.doesNotMatch(m,F2_NEUTRAL,m);
});
// b08 (Helper2 b07 review I2): the stage copy depends only on the target: a 2xx with ok:false gets it too, and a
// non-JSON body (any status) gets the malformed text, never the stage copy. One request each.
test('b08: unsigned 2xx with ok:false gets the same stage copy',async()=>{
 let calls=0;const client=new PersonalClient(async()=>{calls++;return Response.json({ok:false,error:{message:'secret-internal-detail'}},{status:200});},LEGACY_PRIVATE_ORIGIN);
 for(const [target,expected] of Object.entries(EXPECTED)){
  const before=calls;
  await assert.rejects(client.call(target as keyof typeof EXPECTED,{}),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='operation'&&e.message===expected,`200 ok:false ${target}`);
  assert.equal(calls-before,1,'no automatic retry');
 }
});
for(const status of [200,429,500])test(`b08: unsigned non-JSON ${status} response gets the malformed text, not the stage copy`,async()=>{
 let calls=0;const client=new PersonalClient(async()=>{calls++;return new Response('<html>synthetic-private-detail</html>',{status,headers:{'Content-Type':'text/html'}});},LEGACY_PRIVATE_ORIGIN);
 for(const target of Object.keys(EXPECTED)){
  const before=calls;
  await assert.rejects(client.call(target as keyof typeof EXPECTED,{}),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='malformed'&&e.message==='The response could not be confirmed. Retry connection.',`${status} non-JSON ${target}`);
  assert.equal(calls-before,1,'no automatic retry');
 }
});
