/** 69167 regression (box, synthetic): host phone invite through the real registered publisher, real selected P3 custody
 * and artifact checks; synthetic provider and native proof only. No live credentials, listeners, SDK, network or models.
 * Astra's invitation-chain witness INVERTED: a TLS validity poll during publication no longer latches anything, and a
 * genuine phone-link loss after the identity commit settles as committed + delivery refused + exact key revoked,
 * with no writer latch, clean close and no recovery holds after reopen (CR add 2). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {custodyFixture} from './p3Custody.fixture.js';
import {loadP3Artifacts} from './p3Artifacts.js';
import {readP3Custody} from './p3Custody.js';
import {loadPersonalSelection} from './personalPreview.js';
import {createIdentityRuntime,parseIdentityStore,type IdentityRuntimeOptions} from './identity.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import type {InvitationProvider} from './p3InvitationProvider.js';

type Schedule='identity-write-io-failure'|'none'|'tls-poll-at-descriptor'|'loss-at-descriptor'|'loss-after-identity-commit'|'loss-before-marker-unlink';
async function run(t:test.TestContext,schedule:Schedule){
 const f=await custodyFixture(t,'configured');
 const artifacts=(await loadP3Artifacts(f.binding,f.release))!;
 const custody=readP3Custody(f.binding,f.storeId,artifacts)!;
 const tls=custody.input!.tls,service=custody.input!.service;
 let revokes=0,issues=0,ready=true,fired=false;
 const provider:InvitationProvider={
  binding:{storeId:f.storeId,...service,tailnetId:'synthetic-tailnet',caPin:custody.view.state==='configured'?custody.view.caPin:'',configurationSha256:createHash('sha256').update(f.configBytes).digest('hex'),custodySha256:'b'.repeat(64),providerSha256:'c'.repeat(64)},
  check(){custody.checkFiles();artifacts.assertFilesCurrentSync();},
  async issue(check){check();issues++;return {state:'issued',key:'tskey-auth-SYNTHETIC_ONLY',keyId:'synthetic-unpublished-key',keyUntil:Date.now()+86400000};},
  async revoke(id){assert.equal(id,'synthetic-unpublished-key');revokes++;return true;}
 };
 const options:IdentityRuntimeOptions={directory:path.join(f.root,'identity'),listenerAudience:'host-local',remotePreview:true,privateAuthority:loadPersonalSelection(f.binding,f.release)!.authority,
  hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})},
  lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},
  invitationProvider:()=>provider,phoneLinkReady:()=>ready&&tls.valid(),deviceKeyAuthority:{service,authorize:()=>null}};
 const runtime=createIdentityRuntime(options);await runtime.open();
 const host=await runtime.issueHostSession({description:'synthetic native host'}),ticket=runtime.admit(host.token,'admin')!;
 await runtime.provisionRegisteredAccount(ticket,f.binding,{displayName:'Synthetic prior cancelled attempt',expectedRevision:runtime.snapshot()!.revision});
 const logs:string[]=[];const error=console.error;t.mock.method(console,'error',(...a:unknown[])=>{logs.push(a.map(String).join(' '));});
 const rename=fs.rename.bind(fs),unlink=fs.unlink.bind(fs),layout=path.join(f.root,'content-layout.json'),store=path.join(f.root,'identity','store.json'),marker=path.join(f.root,'.zeroos-layout-incomplete.json');
 const arm=()=>{fired=true;if(schedule==='tls-poll-at-descriptor')tls.valid();else ready=false;};
 let provisioned=false;
 t.mock.method(fs,'rename',async(...a:Parameters<typeof fs.rename>)=>{const to=String(a[1]);
  if(to===store&&provisioned&&!fired&&schedule==='identity-write-io-failure'&&String(a[0]).includes('store.json')){const staged=parseIdentityStore(await fs.readFile(String(a[0]),'utf8'));if(staged.mobileInvitations?.at(-1)?.stage==='person-created'){fired=true;throw Object.assign(new Error(`EIO: synthetic io error, rename '${String(a[0])}' -> '${to}' tskey-auth-SYNTHETIC_ONLY`),{code:'EIO'});}}
  await rename(...a);
  if(to===layout&&provisioned&&!fired&&(schedule==='tls-poll-at-descriptor'||schedule==='loss-at-descriptor'))arm();
  if(to===store&&provisioned&&!fired&&schedule==='loss-after-identity-commit'&&(parseIdentityStore(await fs.readFile(store,'utf8')).mobileInvitations?.at(-1)?.stage==='person-created'))arm();});
 t.mock.method(fs,'unlink',async(...a:Parameters<typeof fs.unlink>)=>{if(String(a[0])===marker&&provisioned&&!fired&&schedule==='loss-before-marker-unlink')arm();return unlink(...a);});
 provisioned=true;
 const request=randomBytes(16);request.writeUIntBE(Date.now(),0,6);
 let errorCode='none',data:{state?:string;reason?:string;delivery?:unknown}={};
 try{data=await runtime.hostCreateMobileInvitation(ticket,f.binding,Buffer.from(JSON.stringify({version:1,requestId:request.toString('base64url'),displayName:'Synthetic invite',expectedRevision:runtime.snapshot()!.revision,grantRevision:1})));}
 catch(e){errorCode=String((e as {code?:string}).code??(e as Error).message);}
 ticket.release();
 const disk=parseIdentityStore(await fs.readFile(store,'utf8'));
 const close=await runtime.close({timeoutMs:100});
 const reopened=createIdentityRuntime(options);await reopened.open();
 const after=reopened.snapshot();
 t.mock.restoreAll();void error;
 const row=disk.mobileInvitations?.at(-1);
 const result={schedule,fired,issues,revokes,errorCode,state:data.state,reason:data.reason,delivered:Boolean(data.delivery),writerLatched:!!runtime.latched,diskStage:row?.stage,cleanup:row?.cleanup,diskReason:row?.reason,
  pendingPeople:disk.accounts.filter(a=>a.lifecycle==='pending-confirmation').length,close,reopen:after?'opened':'fail-closed',recoveryAfterReopen:!!after?.recovery,heldAccounts:after?after.accounts.filter(a=>a.hold).length:-1,logs};
 console.log(JSON.stringify({probe:'invitation-recovery-chain-69167',...result,logs:logs.length}));
 return {result,f};
}
for(const schedule of ['none','tls-poll-at-descriptor'] as const)test(`healthy invite completes; TLS poll during publication is harmless: ${schedule}`,async t=>{
 const {result:r}=await run(t,schedule);
 assert.equal(r.fired,schedule!=='none');assert.equal(r.issues,1);assert.equal(r.revokes,0);assert.equal(r.errorCode,'none');
 assert.equal(r.state,'prepared');assert.equal(r.delivered,true);assert.equal(r.writerLatched,false);assert.equal(r.diskStage,'prepared');
 assert.equal(r.close,'clean');assert.equal(r.recoveryAfterReopen,false);assert.equal(r.heldAccounts,0);
});
for(const schedule of ['loss-at-descriptor','loss-after-identity-commit','loss-before-marker-unlink'] as const)test(`genuine phone-link loss during/after publication settles committed, delivery refused, key revoked, no latch: ${schedule}`,async t=>{
 const {result:r,f}=await run(t,schedule);
 assert.equal(r.fired,true);assert.equal(r.issues,1);assert.equal(r.revokes,1,'the exact minted key is revoked');
 assert.equal(r.errorCode,'none','a truthful settled result, not MOBILE_UNKNOWN');assert.equal(r.state,'person-created');assert.equal(r.reason,'delivery-unavailable');assert.equal(r.delivered,false);
 assert.equal(r.writerLatched,false,'no writer latch');assert.equal(r.diskStage,'person-created');assert.equal(r.cleanup,'revoked');assert.equal(r.diskReason,'delivery-unavailable');
 assert.equal(r.close,'clean');assert.equal(r.recoveryAfterReopen,false,'no recovery');assert.equal(r.heldAccounts,0,'no global holds');
 const line=r.logs.find(l=>l.includes('[identity] phone-invite-failed'));assert.ok(line,'failure reason logged');
 assert.match(line!,/code=MOBILE_P3_NOT_READY/);assert.ok(!line!.includes('tskey')&&!line!.includes(f.root)&&!line!.includes(f.home),'no secret or private path in the log line');
 assert.ok(!r.logs.some(l=>l.includes('writer-latched')));
});
test('genuine identity-write uncertainty still latches (fence retained) and the latch reason is logged without secrets or paths',async t=>{
 const {result:r,f}=await run(t,'identity-write-io-failure');
 assert.equal(r.fired,true);assert.equal(r.errorCode,'MOBILE_UNKNOWN');assert.equal(r.writerLatched,true);assert.equal(r.revokes,0,'uncertain publication keeps its evidence; no guessing');assert.equal(r.close,'left-open');
 const line=r.logs.find(l=>l.includes('[identity] writer-latched'));assert.ok(line,'latch reason logged');
 assert.match(line!,/class=Error code=EIO reason="<withheld>"$/);
 assert.ok(!line!.includes('tskey')&&!line!.includes(f.root)&&!line!.includes(f.home));
 console.log('logged:',line);
});
