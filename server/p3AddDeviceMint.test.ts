/** 205 S8-c: Add iPhone mints its own phone key through the saved invite client (gate 2026-12-07-205-add-iphone-mint.md).
 * Safe: disposable roots, a synthetic in-memory provider (no network), synthetic keys and people only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {phoneIssuerFixture,callPhoneIssuer} from './p3PhoneInvitation.fixture.js';
import {openP3Invitation} from './p3InvitationCrypto.js';
import {decodeP3InvitationEnvelope} from '../shared/contracts/p3Invitation.js';
import {parseIdentityStore,serializeIdentityStore,type IdentityStore,type RegisteredAccount} from './identity.js';
import {selectIdentityWriteVersion,IDENTITY_FORMAT_VERSION} from './identityFormat.js';
import {deletionIntent} from './accountDeletion.js';
import {purgeIntent,purgeReason,type PurgeLiveness} from './accountPurge.js';
import type {InvitationProvider,InvitationKeyResult,InvitationProviderBinding} from './p3InvitationProvider.js';
import {parseDeviceKeyMints,deviceMintSettled,assertDeviceMintObligations,forgetDeviceMints,deviceMintReceipt,DEVICE_KEY_MINT_LIMITS,type DeviceKeyMintRecord} from './identityDeviceKeyMints.js';
import {parseP3PhoneInvitationRequest} from './p3PhoneInvitation.js';

const FINGERPRINT='c'.repeat(64);
type Fixture=Awaited<ReturnType<typeof phoneIssuerFixture>>;
type Controls={issue?:(check:()=>void,signal?:AbortSignal)=>Promise<InvitationKeyResult>;revoke?:(id:string)=>Promise<boolean>};
/** One fixture with a synthetic saved invite client whose binding matches the configured custody, like readP3InvitationCustody. */
async function mintFixture(t:test.TestContext,withProvider=true){
 let provider:InvitationProvider|null=null,minted=0;
 const requests:{kind:'issue'|'revoke';keyId?:string}[]=[],controls:Controls={};
 const f=await phoneIssuerFixture(t,{invitationProvider:()=>provider});
 const view=await f.identity.p3SetupView(f.admin,f.binding);if(view.custody.state!=='configured')throw Error('fixture custody');
 const providerBinding:InvitationProviderBinding={storeId:f.identity.snapshot()!.storeId,serverId:view.custody.serverId,origin:view.custody.origin,tailnetId:'synthetic-tailnet',caPin:view.custody.caPin,configurationSha256:view.configurationSha256,custodySha256:view.custody.recordSha256,providerSha256:FINGERPRINT};
 const fresh=():InvitationKeyResult=>{minted++;return {state:'issued',keyId:'synthetic-key-'+minted,keyUntil:f.now()+86400000,key:'tskey-auth-SYNTHETIC_MINT_'+minted};};
 if(withProvider)provider={binding:providerBinding,check(){},async issue(check,signal){requests.push({kind:'issue'});check();return controls.issue?controls.issue(check,signal):fresh();},async revoke(id){requests.push({kind:'revoke',keyId:id});return controls.revoke?controls.revoke(id):true;}};
 const mintBody=async()=>{const {authKey:_a,keyUntil:_k,...rest}=await f.body();return {...rest,providerFingerprint:FINGERPRINT};};
 const rows=()=>f.identity.snapshot()!.deviceKeyMints??[];
 const claims=()=>(f.identity.snapshot()!.accounts.find(a=>a.id===f.account) as RegisteredAccount).remote.invitations.filter(i=>'policy' in i&&i.policy==='p3-add-device-v1');
 const stored=async()=>fs.readFile(path.join(f.root,'identity/store.json'),'utf8');
 return {...f,providerBinding,requests,controls,fresh,mintBody,rows,claims,stored,disableProvider:()=>{provider=null;}};
}
const keyShape=(v:unknown):string=>v===null?'null':Array.isArray(v)?'array':typeof v==='object'?'{'+Object.keys(v as object).sort().map(k=>k+':'+keyShape((v as Record<string,unknown>)[k])).join(',')+'}':typeof v;

test('two Add iPhone for one person mint two keys, two rows and two add-device invitations; the store moves to schemaVersion 11',async t=>{
 const f=await mintFixture(t);
 const first=await callPhoneIssuer(f,JSON.stringify(await f.mintBody()));assert.equal(first.value.data.status,'prepared',JSON.stringify(first.value));
 const second=await callPhoneIssuer(f,JSON.stringify(await f.mintBody()));assert.equal(second.value.data.status,'prepared',JSON.stringify(second.value));
 const a=openP3Invitation(first.value.data.invitation.text,first.value.data.invitation.passphrase),b=openP3Invitation(second.value.data.invitation.text,second.value.data.invitation.passphrase);
 assert.notEqual(a.authKey,b.authKey);assert.equal(a.authKey,'tskey-auth-SYNTHETIC_MINT_1');assert.equal(b.authKey,'tskey-auth-SYNTHETIC_MINT_2');
 assert.equal(f.rows().length,2);assert.deepEqual(f.rows().map(r=>[r.stage,r.targetId,r.keyId,r.cleanup]),[['prepared',f.account,'synthetic-key-1','none'],['prepared',f.account,'synthetic-key-2','none']]);
 assert.deepEqual(f.rows().map(r=>r.invitationId),[first.value.data.invitation.id,second.value.data.invitation.id]);
 assert.equal(f.claims().length,2);assert.equal(a.keyUntil,f.rows()[0].keyUntil);assert.equal(first.value.data.invitation.keyUntil,f.rows()[0].keyUntil);assert.equal(a.claimUntil,f.rows()[0].expiresAt);
 assert.equal(f.identity.snapshot()!.schemaVersion,11);assert.equal(IDENTITY_FORMAT_VERSION,13);
 const durable=await f.stored();for(const secret of [a.authKey,b.authKey,a.claim,first.value.data.invitation.passphrase])assert.equal(durable.includes(secret),false,'no key, claim or passphrase on disk');
 assert.deepEqual(parseIdentityStore(durable).deviceKeyMints,f.rows(),'store.json parses with the strict parser');
 assert.deepEqual(f.requests.map(r=>r.kind),['issue','issue']);
});

test('the invitation content and the P3PhoneInvitationResult shape are byte-identical to the manual key path',async t=>{
 const m=await mintFixture(t,false);const manual=await callPhoneIssuer(m,JSON.stringify(await m.body()));assert.equal(manual.value.data.status,'prepared');
 const f=await mintFixture(t);const minted=await callPhoneIssuer(f,JSON.stringify(await f.mintBody()));assert.equal(minted.value.data.status,'prepared');
 assert.equal(keyShape(minted.value),keyShape(manual.value),'same result envelope, keys and types');
 assert.deepEqual(Object.keys(minted.value.data),Object.keys(manual.value.data));assert.deepEqual(Object.keys(minted.value.data.invitation),Object.keys(manual.value.data.invitation));
 const envelopeA=decodeP3InvitationEnvelope(minted.value.data.invitation.text),envelopeB=decodeP3InvitationEnvelope(manual.value.data.invitation.text);
 assert.deepEqual(Object.keys(envelopeA),Object.keys(envelopeB),'same ZOI1 envelope fields');for(const k of Object.keys(envelopeB) as (keyof typeof envelopeB)[])assert.equal(Object.prototype.toString.call(envelopeA[k]),Object.prototype.toString.call(envelopeB[k]));
 assert.equal(envelopeA.header.length,envelopeB.header.length);assert.equal(envelopeA.tag.length,envelopeB.tag.length);
 const contentA=openP3Invitation(minted.value.data.invitation.text,minted.value.data.invitation.passphrase),contentB=openP3Invitation(manual.value.data.invitation.text,manual.value.data.invitation.passphrase);
 assert.deepEqual(Object.keys(contentA),Object.keys(contentB),'same content keys in the same order');assert.equal(keyShape(contentA),keyShape(contentB));
 assert.equal(contentA.kind,'add-device');assert.equal(contentA.v,contentB.v);assert.equal(contentA.serverId,contentB.serverId);assert.equal(contentA.origin,contentB.origin);
});

test('without a saved invite client the manual key path is unchanged and a mint request is refused without writes',async t=>{
 const f=await mintFixture(t,false),before=await f.stored();
 const refused=await callPhoneIssuer(f,JSON.stringify(await f.mintBody()));assert.equal(refused.value.data.status,'not-created');assert.equal(await f.stored(),before);
 const manual=await callPhoneIssuer(f,JSON.stringify(await f.body()));assert.equal(manual.value.data.status,'prepared');
 const store=f.identity.snapshot()!;assert.equal(store.deviceKeyMints,undefined);assert.equal(store.schemaVersion,6,'the manual path never moves the version');assert.equal(Object.hasOwn(JSON.parse(await f.stored()),'deviceKeyMints'),false);
 assert.deepEqual(f.requests,[]);
 // The 7-key manual shape is still the exact accepted shape.
 const body=await f.body();assert.deepEqual(Object.keys(parseP3PhoneInvitationRequest(body)).sort(),Object.keys(body).sort());
});

test('a stale or wrong providerFingerprint, or a manual key inside a mint request, is refused before any provider request',async t=>{
 const f=await mintFixture(t),before=await f.stored();
 for(const patch of [{providerFingerprint:'d'.repeat(64)},{providerFingerprint:'C'.repeat(64)},{providerFingerprint:null},{authKey:'tskey-auth-x'},{keyUntil:f.now()+60000}])
  assert.equal((await callPhoneIssuer(f,JSON.stringify({...await f.mintBody(),...patch}))).value.data.status,'not-created');
 assert.deepEqual(f.requests,[]);assert.equal(await f.stored(),before);
});

test('revoke-on-failure: native denial at the invitation write revokes the exact key; the row ends not-created and revoked',async t=>{
 const f=await mintFixture(t);f.control.denied=true;
 const result=await callPhoneIssuer(f,JSON.stringify(await f.mintBody()));assert.equal(result.value.data.status,'not-created');
 assert.deepEqual(f.requests,[{kind:'issue'},{kind:'revoke',keyId:'synthetic-key-1'}]);assert.equal(f.claims().length,0);
 assert.deepEqual(f.rows().map(r=>[r.stage,r.cleanup,r.keyId,r.invitationId]),[['not-created','revoked','synthetic-key-1',null]]);assert.notEqual(f.rows()[0].reason,'none');
 assert.equal(f.identity.latched,null);
});

test('revoke-on-failure: a permission change after minting (custody changed) and an abort both revoke the exact key',async t=>{
 const f=await mintFixture(t);
 f.controls.issue=async()=>{await fs.rename(path.join(f.paths.slot,'bundle.json'),path.join(f.paths.slot,'bundle-retained.json'));return f.fresh();};
 assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.mintBody()))).value.data.status,'not-created');
 assert.deepEqual(f.requests.map(r=>r.kind),['issue','revoke']);assert.equal(f.requests[1].keyId,'synthetic-key-1');assert.equal(f.claims().length,0);
 assert.deepEqual(f.rows().map(r=>[r.stage,r.cleanup,r.reason]),[['not-created','revoked','permission-changed']]);
 const g=await mintFixture(t),controller=new AbortController();
 g.controls.issue=async()=>{const key=g.fresh();controller.abort();return key;};
 const deliver=await g.identity.prepareSealedDeviceInvitation(g.admin,g.binding,await g.mintBody(),controller.signal);assert.equal(deliver().status,'not-created');
 assert.deepEqual(g.requests.map(r=>[r.kind,r.keyId]),[['issue',undefined],['revoke','synthetic-key-1']]);assert.equal(g.claims().length,0);assert.equal(g.rows()[0].cleanup,'revoked');
});

test('revoke-on-failure: when the revoke itself fails the row stays unknown, deletion is refused, and a later cleanup revoke settles it',async t=>{
 const f=await mintFixture(t);f.control.denied=true;f.controls.revoke=async()=>false;
 assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.mintBody()))).value.data.status,'not-created');
 assert.deepEqual(f.rows().map(r=>[r.stage,r.cleanup,r.reason]),[['unknown','unknown','provider-uncertain']]);
 const person=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===f.account)!;
 const remove={action:'delete-user',targetId:f.account,accountRevision:person.accountRevision,remoteRevision:person.remoteRevision};
 await assert.rejects(f.identity.hostManage(f.admin,remove,f.binding),/network-key cleanup pending/);
 f.controls.revoke=async()=>true;const candidates=f.identity.deviceKeyMintCleanupCandidates();assert.equal(candidates.length,1);assert.equal(await candidates[0].revoke(),true);
 assert.deepEqual(f.requests.at(-1),{kind:'revoke',keyId:'synthetic-key-1'});assert.equal(f.identity.deviceKeyMintCleanupCandidates().length,0);
 // Settled in memory: deletion now passes the obligation and stops only at the (denied) native confirmation.
 await assert.rejects(f.identity.hostManage(f.admin,remove,f.binding),e=>!/network-key cleanup pending/.test(String((e as Error).message)));
});

test('a provider that issues nothing ends not-created/provider-unavailable with no revoke; an uncertain issue with an id is revoked',async t=>{
 const f=await mintFixture(t);f.controls.issue=async()=>({state:'not-issued'});
 assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.mintBody()))).value.data.status,'not-created');
 assert.deepEqual(f.rows().map(r=>[r.stage,r.reason,r.keyId,r.cleanup]),[['not-created','provider-unavailable',null,'none']]);assert.deepEqual(f.requests.map(r=>r.kind),['issue']);
 const g=await mintFixture(t);g.controls.issue=async()=>({state:'unknown',keyId:'synthetic-uncertain',keyUntil:g.now()+86400000});
 assert.equal((await callPhoneIssuer(g,JSON.stringify(await g.mintBody()))).value.data.status,'not-created');
 assert.deepEqual(g.requests.map(r=>[r.kind,r.keyId]),[['issue',undefined],['revoke','synthetic-uncertain']]);assert.deepEqual(g.rows().map(r=>[r.stage,r.cleanup]),[['not-created','revoked']]);
});

test('after the invitation is used or expires, the cleanup candidate deletes the exact key once (a 404 counts) and admission prunes the settled row',async t=>{
 const f=await mintFixture(t);assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.mintBody()))).value.data.status,'prepared');
 assert.equal(f.identity.deviceKeyMintCleanupCandidates().length,0,'a live invitation keeps its key');
 const person=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===f.account)!;
 await assert.rejects(f.identity.hostManage(f.admin,{action:'delete-user',targetId:f.account,accountRevision:person.accountRevision,remoteRevision:person.remoteRevision},f.binding),/network-key cleanup pending/,'an unsettled key for this person refuses deletion');
 f.advance(300001);const [candidate,...rest]=f.identity.deviceKeyMintCleanupCandidates();assert.equal(rest.length,0);assert.equal(await candidate.revoke(),true);
 assert.deepEqual(f.requests.map(r=>[r.kind,r.keyId]),[['issue',undefined],['revoke','synthetic-key-1']]);assert.equal(f.identity.deviceKeyMintCleanupCandidates().length,0);
 assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.mintBody()))).value.data.status,'prepared');
 assert.deepEqual(f.rows().map(r=>r.keyId),['synthetic-key-2'],'the settled row was pruned at the next admission');
});

test('a restart with an unowned key-issued row makes it a cleanup candidate; a keyless issuing row is settled and never blocks deletion',async t=>{
 const f=await mintFixture(t);assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.mintBody()))).value.data.status,'prepared');
 const store=f.identity.snapshot()!,row=store.deviceKeyMints![0];
 const crashed=(stage:DeviceKeyMintRecord['stage'],keyed:boolean):IdentityStore=>({...structuredClone(store),deviceKeyMints:[{...row,stage,reason:'none',invitationId:null,expiresAt:null,cleanup:'none',...(keyed?{}:{keyId:null,keyUntil:null})}]});
 for(const [stage,keyed] of [['reserved',false],['issuing',false],['key-issued',true]] as const){
  const next=crashed(stage,keyed),parsed=parseIdentityStore(serializeIdentityStore(next));assert.equal(parsed.deviceKeyMints![0].stage,stage);
  assert.equal(deviceMintSettled(parsed.deviceKeyMints![0],false,()=>false),!keyed);
  if(keyed)assert.throws(()=>assertDeviceMintObligations(parsed,f.account,()=>false,()=>false),/network-key cleanup pending/);else assert.doesNotThrow(()=>assertDeviceMintObligations(parsed,f.account,()=>false,()=>false));
 }
 assert.equal(deviceMintSettled(row,true,()=>false),false,'a row owned by a live operation is never settled');
 assert.equal(deviceMintSettled(row,false,()=>true),true,'an in-memory revoke settles cleanup:none and cleanup:unknown');
 assert.equal(deviceMintSettled({...row,stage:'unknown',reason:'provider-uncertain',invitationId:null,expiresAt:null,cleanup:'unknown'},false,()=>true),true);
});

test('account deletion and purge remove the person\'s mint rows; an unsettled row keeps the purge row; the result parses strictly',async t=>{
 const f=await mintFixture(t);assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.mintBody()))).value.data.status,'prepared');
 const store=f.identity.snapshot()!;assert.equal(store.deviceKeyMints!.length,1);
 const deleted=deletionIntent(store,f.account);assert.equal(deleted.deviceKeyMints,undefined,'the section goes when empty');
 const reparsed=parseIdentityStore(serializeIdentityStore({...deleted,schemaVersion:selectIdentityWriteVersion(store,deleted)}));assert.equal(reparsed.schemaVersion,11,'never downgrades');assert.equal(reparsed.deviceKeyMints,undefined);
 const retired=structuredClone(reparsed);const row=retired.accounts.find(a=>a.id===f.account) as RegisteredAccount;row.reason='mac-admin-delete-v1:complete';
 const unsettledStore={...retired,deviceKeyMints:[{...store.deviceKeyMints![0],stage:'unknown' as const,reason:'provider-uncertain' as const,invitationId:null,expiresAt:null,cleanup:'unknown' as const}]};
 const live=(over:Partial<PurgeLiveness>={}):PurgeLiveness=>({now:f.now(),busy:()=>false,revokedInMemory:()=>false,owned:()=>false,...over});
 assert.equal(purgeReason(unsettledStore,row,live()),null,'an unsettled mint key keeps the person');
 assert.equal(purgeReason(unsettledStore,row,live({deviceMintSettled:()=>true})),'deleted');
 assert.equal(purgeReason(retired,row,live()),'deleted','no mint rows: the existing rule only');
 const purged=purgeIntent(unsettledStore,{accounts:[row],receipts:[]});assert.equal(purged.deviceKeyMints,undefined);assert.equal(purged.accounts.some(a=>a.id===f.account),false);
 parseIdentityStore(serializeIdentityStore({...purged,schemaVersion:selectIdentityWriteVersion(unsettledStore,purged)}));
 const kept=forgetDeviceMints(structuredClone(store),new Set(['person_'+'0'.repeat(32)]));assert.equal(kept.deviceKeyMints!.length,1,'another person\'s rows stay');
});

test('strict parser: deviceKeyMints only at v11 on a registered store, closed fields, bounds and a receipt namespace shared with mobileInvitations',async t=>{
 const f=await mintFixture(t);assert.equal((await callPhoneIssuer(f,JSON.stringify(await f.mintBody()))).value.data.status,'prepared');
 const store=f.identity.snapshot()!,row=store.deviceKeyMints![0],text=(s:unknown)=>JSON.stringify(s,null,2)+'\n',raw=JSON.parse(text(store));
 assert.doesNotThrow(()=>parseIdentityStore(text(raw)));
 assert.throws(()=>parseIdentityStore(text({...raw,schemaVersion:10})),'deviceKeyMints at v10 is refused');
 const {management:_m,...unregistered}=raw;assert.throws(()=>parseIdentityStore(text(unregistered)),'v11 without management is refused');
 assert.throws(()=>parseIdentityStore(text({...raw,deviceKeyMints:[{...row,extra:1}]})),'unknown field');
 assert.throws(()=>parseIdentityStore(text({...raw,deviceKeyMints:[{...row,targetId:'studio'}]})),'never studio');
 assert.throws(()=>parseIdentityStore(text({...raw,deviceKeyMints:[{...row,targetId:'person_'+'0'.repeat(32)}]})),'target must exist');
 assert.throws(()=>parseIdentityStore(text({...raw,deviceKeyMints:[]})),'an empty section is never written');
 const many=Array.from({length:DEVICE_KEY_MINT_LIMITS.perTarget+1},()=>({...row,operationId:randomUUID(),stage:'not-created',reason:'provider-unavailable',keyId:null,keyUntil:null,invitationId:null,expiresAt:null,cleanup:'none'}));
 assert.throws(()=>parseIdentityStore(text({...raw,deviceKeyMints:many})),'over the per-person bound');
 assert.equal(parseIdentityStore(text({...raw,deviceKeyMints:many.slice(1)})).deviceKeyMints!.length,DEVICE_KEY_MINT_LIMITS.perTarget);
 const open=Array.from({length:DEVICE_KEY_MINT_LIMITS.unsettled+1},()=>({...row,operationId:randomUUID(),stage:'issuing',reason:'none',keyId:null,keyUntil:null,invitationId:null,expiresAt:null,cleanup:'none'}));
 assert.throws(()=>parseDeviceKeyMints(open,store.storeId,store.accounts.map(a=>a.id),new Set()),'over the open-row bound');
 assert.throws(()=>parseDeviceKeyMints([row],store.storeId,store.accounts.map(a=>a.id),new Set([row.operationId])),'operationId shared with mobileInvitations');
 assert.throws(()=>parseDeviceKeyMints([row,row],store.storeId,store.accounts.map(a=>a.id),new Set()),'duplicate operationId');
 for(const bad of [{stage:'prepared',invitationId:null},{stage:'key-issued',keyId:null,keyUntil:null},{stage:'not-created',reason:'none'},{stage:'prepared',expiresAt:row.keyUntil!+1},{binding:{...row.binding,storeId:'other'}},{cleanup:'gone'},{version:2}])
  assert.throws(()=>parseDeviceKeyMints([{...row,...bad}],store.storeId,store.accounts.map(a=>a.id),new Set()),JSON.stringify(bad));
 assert.deepEqual(Object.keys(deviceMintReceipt(row)).sort(),['binding','cleanup','keyId','operationId']);
 const empty={...structuredClone(store)};delete empty.deviceKeyMints;
 assert.equal(selectIdentityWriteVersion({...empty,schemaVersion:6},store),11,'the first mint write selects 11');assert.equal(selectIdentityWriteVersion({...empty,schemaVersion:6},{...empty,schemaVersion:6}),6);
});
