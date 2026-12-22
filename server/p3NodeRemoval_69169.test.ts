/** 69169 N2: removing a phone may also delete its tailnet node, behind a flag that is OFF by default. Fakes only; no network. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInvitationProvider,type ProviderRequest,type InvitationProvider} from './p3InvitationProvider.js';
import {createP3NodeRemoval,p3NodeRemovalEnabled,p3NodeRemovalLine,P3_NODE_REMOVAL_FLAG,P3_NODE_REMOVAL_LIMITS} from './p3NodeRemoval.js';
import {p3PrivateFixture,p3Peer,p3Client} from './p3Private.fixture.js';

const here=path.dirname(fileURLToPath(import.meta.url));
const binding={storeId:'store',serverId:'srvabcdefghijklmnop',origin:'https://zeroos.home.arpa',tailnetId:'tailnet-fixture',caPin:'sha256:'+'a'.repeat(64),configurationSha256:'c'.repeat(64),custodySha256:'d'.repeat(64),providerSha256:'e'.repeat(64)};
const secret={clientId:'synthetic-client',clientSecret:'tskey-client-SYNTHETIC_ONLY_NOT_A_CREDENTIAL',tag:'tag:zeroos-phone-srvabcdefghijklmnop'};
function fakeProvider(status:number|'throw',check=()=>{}){
 const requests:ProviderRequest[]=[];
 const provider=createInvitationProvider(binding,secret,check,async r=>{requests.push({...r,body:Buffer.from(r.body)});
  if(r.path==='/api/v2/oauth/token')return {status:200,body:Buffer.from(JSON.stringify({access_token:'synthetic-access',token_type:'Bearer',expires_in:3600}))};
  if(status==='throw')throw Error('down');return {status,body:Buffer.from('{}')};});
 return {provider,requests};
}

test('N2 flag: off unless exactly ZEROOS_P3_REMOVE_TAILNET_NODE=1; documented in the delivery',()=>{
 assert.equal(P3_NODE_REMOVAL_FLAG,'ZEROOS_P3_REMOVE_TAILNET_NODE');
 for(const v of [undefined,'','0','true','yes','on',' 1','1 '])assert.equal(p3NodeRemovalEnabled({[P3_NODE_REMOVAL_FLAG]:v} as NodeJS.ProcessEnv),false,String(v));
 assert.equal(p3NodeRemovalEnabled({} as NodeJS.ProcessEnv),false);assert.equal(p3NodeRemovalEnabled({[P3_NODE_REMOVAL_FLAG]:'1'} as NodeJS.ProcessEnv),true);
 const app=fs.readFileSync(path.join(here,'applicationIdentity.ts'),'utf8');
 assert.match(app,/const removedPhoneNode=p3&&p3NodeRemovalEnabled\(\)\?createP3NodeRemoval\(/,'only constructed behind the flag');
});

test('N2 provider: one DELETE by stored stable ID with a devices:core token; closed results; no retry',async()=>{
 const ok=fakeProvider(200);assert.equal(await ok.provider.removeDevice!('nStable123'),'removed');
 assert.deepEqual(ok.requests.map(r=>[r.method,r.path]),[['POST','/api/v2/oauth/token'],['DELETE','/api/v2/device/nStable123']]);
 const form=new URLSearchParams(ok.requests[0].body.toString());assert.equal(form.get('scope'),'devices:core');assert.equal(form.get('tags'),null);
 assert.equal(ok.requests[1].headers.authorization,'Bearer synthetic-access');
 for(const [status,want] of [[404,'not-found'],[403,'refused'],[401,'refused'],[500,'failed'],['throw','failed']] as const){const f=fakeProvider(status);assert.equal(await f.provider.removeDevice!('nStable123'),want);assert.equal(f.requests.filter(r=>r.method==='DELETE').length,status==='throw'?1:1,'one attempt only');}
 const bad=fakeProvider(200);for(const id of ['','../x','a/b','n'.repeat(129),'100.64.0.7:41000'])assert.equal(await bad.provider.removeDevice!(id),'failed');assert.equal(bad.requests.length,0);
 const stale=fakeProvider(200,()=>{throw Error('replaced');});assert.equal(await stale.provider.removeDevice!('nStable123'),'failed');assert.equal(stale.requests.length,0,'a replaced key is never used');
});

test('N2 orchestrator: one attempt per node, in-flight cap, unavailable without provider; log names no node',async()=>{
 const lines:string[]=[];let calls=0;const gates:(()=>void)[]=[];
 const provider={check(){},removeDevice:(id:string)=>{calls++;return new Promise(r=>gates.push(()=>r(id==='n-fail'?'failed':'removed')));}} as unknown as InvitationProvider;
 const remove=createP3NodeRemoval({provider:()=>provider,log:l=>lines.push(l)});
 const a=remove('n-one'),b=remove('n-fail');assert.equal(await remove('n-three'),'busy');assert.equal(calls,P3_NODE_REMOVAL_LIMITS.inFlight);
 gates.forEach(g=>g());assert.equal(await a,'removed');assert.equal(await b,'failed');
 assert.equal(await remove('n-fail'),'repeat','no retry after a failure');assert.equal(calls,2);
 assert.equal(await createP3NodeRemoval({provider:()=>null,log:l=>lines.push(l)})('n-x'),'unavailable');
 assert.equal(await createP3NodeRemoval({provider:()=>({check(){throw Error('x');},removeDevice:async()=>'removed'}) as unknown as InvitationProvider,log:l=>lines.push(l)})('n-y'),'unavailable');
 assert.deepEqual(lines,['busy','removed','failed','repeat','unavailable','unavailable'].map(r=>p3NodeRemovalLine(r as never)));
 for(const l of lines)assert.match(l,/^\[identity\] phone-node-remove result=[a-z-]+$/);
});

async function removal(t:test.TestContext,hook?:(stableId:string)=>void){
 const f=await p3PrivateFixture(t,undefined,hook?{removedPhoneNode:hook}:{}),e=await f.enroll();await f.approve(e.done);
 const row=f.identity.hostUsersView(f.admin,f.binding).people.find(a=>a.id===f.accounts[0].id)!;
 const result=await f.identity.hostManage(f.admin,{action:'revoke-device',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,credentialId:e.done.credentialId},f.binding);
 const key=(f.identity.snapshot()!.accounts.find(a=>a.id===f.accounts[0].id) as {remote:{credentials:{id:string;state:string}[]}}).remote.credentials.find(c=>c.id===e.done.credentialId)!;
 return {f,result,key};
}
test('N2 flag off: phone removal is exactly unchanged (no hook, same result, credential revoked)',async t=>{
 const {result,key}=await removal(t);assert.deepEqual(result,{status:'confirmed'});assert.equal(key.state,'revoked');
});
test('N2 flag on: the removed phone\'s stored stable ID is handed over after the local removal; a failing hook cannot undo it',async t=>{
 const seen:string[]=[];
 const {result,key}=await removal(t,id=>{seen.push(id);throw Error('control API down');});
 assert.deepEqual(result,{status:'confirmed'});assert.equal(key.state,'revoked');
 assert.deepEqual(seen,[p3Peer.stableId],'once, with the stored stable ID, after the commit');
});
test('N2 flag on: the hook sees the removal already committed',async t=>{
 let committed:string|undefined;const ref:{f?:Awaited<ReturnType<typeof p3PrivateFixture>>}={};
 const f=await p3PrivateFixture(t,undefined,{removedPhoneNode:id=>{const a=ref.f!.identity.snapshot()!.accounts.find(x=>x.id===ref.f!.accounts[0].id) as unknown as {remote:{credentials:{stableId?:string;state:string}[]}};committed=a.remote.credentials.find(c=>c.stableId===id)?.state;}});ref.f=f;
 const e=await f.enroll();await f.approve(e.done);const row=f.identity.hostUsersView(f.admin,f.binding).people.find(a=>a.id===f.accounts[0].id)!;
 await f.identity.hostManage(f.admin,{action:'revoke-device',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,credentialId:e.done.credentialId},f.binding);
 assert.equal(committed,'revoked');
});
test('N2 MED-1: a node another active sign-in still uses is never handed over; only the last revoke hands it over, once',async t=>{
 const seen:string[]=[];
 const f=await p3PrivateFixture(t,undefined,{removedPhoneNode:id=>{seen.push(id);}});
 const second=p3Client(input=>f.invoke(input,f.connection.handle));
 const one=await f.enroll(f.client,f.accounts[0].id);await f.approve(one.done,f.accounts[0].id);
 const two=await f.enroll(second,f.accounts[1].id);await f.approve(two.done,f.accounts[1].id);
 const stableIds=()=>f.identity.snapshot()!.accounts.flatMap(a=>((a as {remote?:{credentials?:{stableId?:string;state:string}[]}}).remote?.credentials??[]).filter(c=>c.state==='active'&&c.stableId===p3Peer.stableId));
 assert.equal(stableIds().length,2,'two active sign-ins on one phone node');
 const revoke=async(account:string,credentialId:string)=>{const row=f.identity.hostUsersView(f.admin,f.binding).people.find(a=>a.id===account)!;return f.identity.hostManage(f.admin,{action:'revoke-device',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,credentialId},f.binding);};
 assert.deepEqual(await revoke(f.accounts[0].id,one.done.credentialId),{status:'confirmed'});
 assert.deepEqual(seen,[],'first revoke: the other active sign-in still uses the node, so no hook call');
 assert.equal(stableIds().length,1);
 assert.deepEqual(await revoke(f.accounts[1].id,two.done.credentialId),{status:'confirmed'});
 assert.deepEqual(seen,[p3Peer.stableId],'second revoke: the last user of the node, exactly one hook call');
});
