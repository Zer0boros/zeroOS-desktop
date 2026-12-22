/** 69167 continuity (box, synthetic): a store SHAPED like the incident store, built only through code paths and code
 * fixtures (no real data): schemaVersion 7, Mac admin + 6 pending-confirmation + 2 retired (deleted), mobileInvitations
 * rows including person-created (one left as the incident's person-created/cleanup none) and a persisted recovery hold.
 * A golden copy is kept byte-for-byte while the fixed runtime runs against (and changes) the working COPY.
 * Proves: the store opens, existing holds release through the Owner's review-hold path, a fixed invite completes, a genuine
 * post-commit loss refuses cleanly (revoked), no latch, no new holds. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {custodyFixture} from './p3Custody.fixture.js';
import {loadP3Artifacts} from './p3Artifacts.js';
import {readP3Custody} from './p3Custody.js';
import {loadPersonalSelection} from './personalPreview.js';
import {createIdentityRuntime,durableIdentityIO,parseIdentityStore,type IdentityRuntimeOptions} from './identity.js';
import {deletionIntent,DELETE_COMPLETE} from './accountDeletion.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import type {InvitationProvider} from './p3InvitationProvider.js';

test('continuity: incident-shaped synthetic store copy (recovery holds, person-created/cleanup none) opens; holds release via review-hold; fixed invite completes or refuses cleanly; no new latch or holds',async t=>{
 const f=await custodyFixture(t,'configured');
 const artifacts=(await loadP3Artifacts(f.binding,f.release))!,custody=readP3Custody(f.binding,f.storeId,artifacts)!;
 const tls=custody.input!.tls,service=custody.input!.service;
 let revokes=0,keys=0,ready=true,lossAfterCommit=false;
 const provider:InvitationProvider={
  binding:{storeId:f.storeId,...service,tailnetId:'synthetic-tailnet',caPin:custody.view.state==='configured'?custody.view.caPin:'',configurationSha256:createHash('sha256').update(f.configBytes).digest('hex'),custodySha256:'b'.repeat(64),providerSha256:'c'.repeat(64)},
  check(){custody.checkFiles();artifacts.assertFilesCurrentSync();},
  async issue(check){check();keys++;return {state:'issued',key:'tskey-auth-SYNTHETIC_ONLY',keyId:`synthetic-key-${keys}`,keyUntil:Date.now()+86400000};},
  async revoke(){revokes++;return true;}
 };
 const dir=path.join(f.root,'identity'),store=path.join(dir,'store.json'),golden=path.join(f.root,'identity-golden');
 const options:IdentityRuntimeOptions={directory:dir,listenerAudience:'host-local',remotePreview:true,privateAuthority:loadPersonalSelection(f.binding,f.release)!.authority,
  hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})},
  lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},reviewTtlMs:60000,
  invitationProvider:()=>provider,phoneLinkReady:()=>ready&&tls.valid(),deviceKeyAuthority:{service,authorize:()=>null},
  // 69169 purge: this characterizes the incident store as it was before the purge existed, so the purge stays off here.
  hiddenAccountPurge:false};
 const rename=fs.rename.bind(fs);
 let failStoreRename=false;
 t.mock.method(fs,'rename',async(...a:Parameters<typeof fs.rename>)=>{if(failStoreRename&&String(a[1])===store)throw Object.assign(new Error('EIO: synthetic'),{code:'EIO'});await rename(...a);
  if(lossAfterCommit&&String(a[1])===store&&parseIdentityStore(await fs.readFile(store,'utf8')).mobileInvitations?.at(-1)?.stage==='person-created'){lossAfterCommit=false;ready=false;}});
 const invite=async(runtime:ReturnType<typeof createIdentityRuntime>,ticket:any,name:string)=>{const id=randomBytes(16);id.writeUIntBE(Date.now(),0,6);
  return runtime.hostCreateMobileInvitation(ticket,f.binding,Buffer.from(JSON.stringify({version:1,requestId:id.toString('base64url'),displayName:name,expectedRevision:runtime.snapshot()!.revision,grantRevision:1})));};
 // --- build the incident-shaped store through code paths ---
 let runtime=createIdentityRuntime(options);await runtime.open();
 let host=await runtime.issueHostSession({description:'synthetic native host'}),ticket=runtime.admit(host.token,'admin')!;
 const provisioned:string[]=[];
 for(let i=0;i<6;i++)provisioned.push((await runtime.provisionRegisteredAccount(ticket,f.binding,{displayName:`Synthetic pending ${i+1}`,expectedRevision:runtime.snapshot()!.revision})).id);
 for(let i=0;i<2;i++){lossAfterCommit=true;const r=await invite(runtime,ticket,`Synthetic phone invite ${i+1}`);assert.equal(r.state,'person-created');ready=true;}
 ticket.release();assert.equal(await runtime.close({timeoutMs:2000}),'clean');
 let shaped=parseIdentityStore((await durableIdentityIO.read(dir))!);
 for(const id of provisioned.slice(0,2)){shaped=deletionIntent(shaped,id);const row=shaped.accounts.find(a=>a.id===id)!;row.reason=DELETE_COMPLETE;row.revision++;shaped.revision++;}
 // incident leftover: one code-produced person-created row left with cleanup 'none' (key id recorded), as on the live store.
 const leftover=shaped.mobileInvitations!.at(-1)!;leftover.cleanup='none';leftover.reason='none';shaped.revision++;
 await durableIdentityIO.write(dir,JSON.stringify(shaped),(await durableIdentityIO.read(dir))!);
 // persisted recovery hold through the incident's own production path: a writer latch (synthetic EIO on the store rename)
 // leaves sign-in open; the next open applies and persists recovery holds (identity.ts open path).
 runtime=createIdentityRuntime(options);assert.equal(await runtime.open(),'ready');runtime.admit((await runtime.issueHostSession({description:'synthetic native host'})).token,'admin')!.release();failStoreRename=true;
 await runtime.applyRestoreHold('Synthetic latch trigger').catch(()=>{});failStoreRename=false;assert.ok(runtime.latched,'synthetic latch');
 const holdClose=await runtime.close({timeoutMs:2000});
 runtime=createIdentityRuntime(options);const recoveryOpen=await runtime.open();const recoveryClose=await runtime.close({timeoutMs:2000});
 const shape=parseIdentityStore((await durableIdentityIO.read(dir))!);
 const census={schemaVersion:shape.schemaVersion,admin:shape.accounts.filter(a=>a.template==='Mac admin').length,
  pending:shape.accounts.filter(a=>a.lifecycle==='pending-confirmation').length,retired:shape.accounts.filter(a=>a.lifecycle==='retired').length,
  mobileInvitations:(shape.mobileInvitations??[]).map(r=>`${r.stage}/${r.cleanup}`),recovery:!!shape.recovery,holds:shape.accounts.filter(a=>a.hold).length,heldIds:shape.accounts.filter(a=>a.hold).map(a=>a.id)};
 console.log('synthetic store census:',JSON.stringify({...census,heldIds:census.heldIds.length,holdClose,recoveryOpen,recoveryClose}));
 assert.deepEqual([census.schemaVersion,census.admin,census.pending,census.retired,census.recovery],[7,1,6,2,true]);assert.ok(census.holds>0,'persisted recovery holds');
 assert.ok(census.mobileInvitations.includes('person-created/none'),'incident person-created/cleanup none row');assert.ok(census.mobileInvitations.includes('person-created/revoked'));
 // --- golden copy kept; continuity runs against the working copy ---
 await fs.cp(dir,golden,{recursive:true});const goldenBytes=await fs.readFile(path.join(golden,'store.json'));
 const reachedPending=census.pending;
 runtime=createIdentityRuntime(options);assert.equal(await runtime.open(),'ready','incident-shaped store opens');
 host=await runtime.issueHostSession({description:'synthetic native host'});ticket=runtime.admit(host.token,'admin')!;
 assert.ok(runtime.snapshot()!.recovery,'pre-existing recovery is carried, not invented or silently dropped');
 for(const id of census.heldIds){const target=runtime.snapshot()!.accounts.find(a=>a.id===id)!;if(!target.hold)continue;const op={kind:'review-hold' as const,targetId:id,expectedRevision:target.revision};
  const review=runtime.review(ticket,op);assert.equal(review.status,'ready',id);assert.equal((await runtime.commit(ticket,op,(review as {effect:{operationId:string}}).effect.operationId)).status,'confirmed');}
 assert.equal(runtime.snapshot()!.recovery,null,'Owner review-hold path released the persisted holds');
 const before={revokes,keys};
 const ok=await invite(runtime,ticket,'Synthetic continuity invite');
 assert.equal(ok.state,'prepared');assert.ok(ok.delivery,'fixed invite completes (delivered)');
 lossAfterCommit=true;const refused=await invite(runtime,ticket,'Synthetic continuity loss');ready=true;
 assert.equal(refused.state,'person-created');assert.equal(refused.reason,'delivery-unavailable');assert.ok(!refused.delivery,'no delivery');
 assert.equal(revokes-before.revokes,1,'refusal revoked exactly its minted key');assert.equal(keys-before.keys,2);
 assert.ok(!runtime.latched,'no writer latch');ticket.release();
 const close=await runtime.close({timeoutMs:2000});assert.equal(close,'clean');
 const reopened=createIdentityRuntime(options);assert.equal(await reopened.open(),'ready');const after=reopened.snapshot()!;
 assert.equal(after.recovery??null,null,'no recovery');assert.equal(after.accounts.filter(a=>a.hold).length,0,'no holds');
 await reopened.close({timeoutMs:2000});t.mock.restoreAll();
 assert.ok(goldenBytes.equals(await fs.readFile(path.join(golden,'store.json'))),'golden copy byte-identical');
 assert.ok(!goldenBytes.equals(await fs.readFile(store)),'working copy changed (holds released, invites recorded)');
 assert.equal(parseIdentityStore(goldenBytes.toString('utf8')).recovery?.reason,'zeroOS stopped without closing sign-in safely. Affected accounts unknown; review required on this computer.','golden still carries the persisted recovery');
 console.log('continuity result:',JSON.stringify({opened:true,releasedHolds:census.heldIds.length,completed:ok.state,refused:`${refused.state}/${refused.reason}`,revokes:revokes-before.revokes,latched:false,close,recovery:false,holds:0,pendingBefore:reachedPending,pendingAfter:after.accounts.filter(a=>a.lifecycle==='pending-confirmation').length}));
});
