/** Actual persisted composer, inert resources only. No network, child, Caddy or model start. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import sync from 'node:fs';
import path from 'node:path';
import {custodyFixture} from './p3Custody.fixture.js';
import {composeApplicationIdentity} from './applicationIdentity.js';
import {IdentityRuntime} from './identity.js';
import {P3ProductInventoryUnavailable} from './p3Artifacts.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import type {HostEntry} from './hostEntry.js';
import {deviceRegistry} from './deviceDetails.js';
import {loadP3Artifacts} from './p3Artifacts.js';
import {readP3Custody} from './p3Custody.js';
import {planP3InvitationCustody,p3InvitationCustodyPaths} from './p3InvitationCustody.js';
import {RequiredRootBinding} from './identitySelection.js';
import type {InvitationProvider} from './p3InvitationProvider.js';
const host={...syntheticHostEntryAuthority,...syntheticNativeConfirmation} as unknown as HostEntry;
async function fixture(t:test.TestContext,state:'absent'|'prepared'|'configured'){
 const cleanup:(()=>unknown)[]=[],context=Object.create(t) as test.TestContext;context.after=(fn)=>{cleanup.push(fn as ()=>unknown);};const f=await custodyFixture(context,state);
 const owned:{composition?:Awaited<ReturnType<typeof composeApplicationIdentity>>}={};t.after(async()=>{try{await owned.composition?.privateAccess.stop();await owned.composition?.identity.close({timeoutMs:1000});}finally{deviceRegistry.cancelPending();for(const done of cleanup)await done();}});return {...f,owned};
}
test('actual persisted selection opens one Identity and preserves distinct legacy authority',async t=>{
 for(const state of ['absent','prepared','configured'] as const){const f=await fixture(t,state);let opens=0;const open=IdentityRuntime.prototype.open,watch=t.mock.method(IdentityRuntime.prototype,'open',function(this:IdentityRuntime){opens++;return open.call(this);});
 const c=await composeApplicationIdentity(f.binding,null,host,f.release);f.owned.composition=c;watch.mock.restore();assert.equal(opens,1);await c.identity.issueHostSession({description:'synthetic clean close'});assert.equal(c.identity.snapshot()?.storeId,f.storeId);assert.equal(c.identity.privateAuthority.origin,'https://zeroos.home.arpa:8443');
 assert.equal(c.p3Status?.state,state==='absent'?undefined:state);assert.equal(!!c.p3Access,state==='configured');assert.equal(c.privateAccess.running(),false);if(state==='absent')assert.deepEqual(Object.keys(c).sort(),['identity','preview','privateAccess']);else if(state==='prepared')assert.equal(c.identity.deviceServiceDescriptor,null);else assert.deepEqual(c.identity.deviceServiceDescriptor,{serverId:f.intent.serverId,origin:'https://zeroos.home.arpa'});
 }
});
test('actual composition captures private invitation credentials without starting a provider or disturbing legacy access',async t=>{
 for(const damaged of [false,true]){const f=await fixture(t,'configured'),artifacts=(await loadP3Artifacts(f.binding,f.release))!,persisted=readP3Custody(f.binding,f.storeId,artifacts)!;
  planP3InvitationCustody(f.binding,f.storeId,persisted,artifacts,{clientId:'synthetic-client',clientSecret:'tskey-client-SYNTHETIC_ONLY',networkRequirementsConfirmed:true},null).publish(()=>{});
  const binding=new RequiredRootBinding(f.binding.selection);if(damaged)await fs.chmod(p3InvitationCustodyPaths(binding,f.storeId).file,0o644);
  const c=await composeApplicationIdentity(binding,null,host,f.release);f.owned.composition=c;assert.equal(c.identity.state,'ready');assert.equal(c.privateAccess.running(),false);assert.equal(c.identity.privateAuthority.origin,'https://zeroos.home.arpa:8443');assert.equal(c.p3Status?.state,'configured');
  // Inspect only the real constructor's captured dependency. No product inspection hook or transport is introduced.
  const provider=(c.identity as unknown as {options:{invitationProvider():InvitationProvider|null}}).options.invitationProvider();
  assert.equal(!!provider,!damaged);if(provider){provider.check();assert.equal(provider.binding.storeId,f.storeId);assert.equal(provider.binding.serverId,f.intent.serverId);assert.equal(provider.binding.tailnetId,f.node.tailnetId);}
  await c.identity.issueHostSession({description:'synthetic clean close'});
 }
});
test('partial or lost immutable P3 material is unavailable with ready legacy Identity; global inventory is not optional',async t=>{
 for(const state of ['prepared','configured'] as const){const f=await fixture(t,state);await fs.unlink(path.join(f.paths.slot,'leaf-key.pem'));const c=await composeApplicationIdentity(f.binding,null,host,f.release);f.owned.composition=c;assert.equal(c.p3Status?.state,'unavailable');assert.equal(c.p3Access,undefined);assert.equal(c.identity.state,'ready');assert.equal(c.identity.privateAuthority.origin,'https://zeroos.home.arpa:8443');await c.identity.issueHostSession({description:'synthetic clean close'});}
 const f=await fixture(t,'prepared');await fs.writeFile(path.join(f.release,'product-source-inventory.json'),'{}');await assert.rejects(composeApplicationIdentity(f.binding,null,host,f.release),P3ProductInventoryUnavailable);
});
test('explicit fixture P3 cannot replace persisted prepared selection',async t=>{
 const f=await fixture(t,'prepared');await assert.rejects(composeApplicationIdentity(f.binding,null,host,f.release,{p3:{} as never}),/cannot override/);
});
test('late storeId mismatch retires the captured authority without a second Identity open',async t=>{
 const f=await fixture(t,'configured'),open=IdentityRuntime.prototype.open;let opened=0;
 t.mock.method(IdentityRuntime.prototype,'open',async function(this:IdentityRuntime){opened++;const result=await open.call(this),snapshot=this.snapshot.bind(this);this.snapshot=()=>{const value=snapshot();return value?{...value,storeId:'late-other-store'}:null;};return result;});
 const c=await composeApplicationIdentity(f.binding,null,host,f.release);f.owned.composition=c;assert.equal(opened,1);assert.equal(c.p3Status?.state,'unavailable');assert.equal(c.p3Access,undefined);assert.deepEqual(c.identity.deviceServiceDescriptor,{serverId:f.intent.serverId,origin:'https://zeroos.home.arpa'});assert.equal(c.privateAccess.running(),false);await c.identity.issueHostSession({description:'synthetic clean close'});
});

test('missing fixed P3 artifact is optional unavailable, but missing overall inventory remains canonical failure',async t=>{
 const f=await fixture(t,'configured');await fs.unlink(path.join(f.release,'.zeroos-runtime/p3-peer-query'));const c=await composeApplicationIdentity(f.binding,null,host,f.release);f.owned.composition=c;assert.equal(c.p3Status?.state,'unavailable');assert.equal(c.identity.state,'ready');await c.identity.issueHostSession({description:'synthetic clean close'});
 const g=await fixture(t,'prepared');await fs.unlink(path.join(g.release,'product-source-inventory.json'));await assert.rejects(composeApplicationIdentity(g.binding,null,host,g.release),P3ProductInventoryUnavailable);
});

test('persisted immutable loss at the awaited constructor boundary stays optional unavailable',async t=>{
 const f=await fixture(t,'configured'),file=path.join(f.paths.slot,'leaf-key.pem'),stat=sync.lstatSync;let scheduled=false,removed=false;
 const watch=t.mock.method(sync,'lstatSync',((...args:Parameters<typeof sync.lstatSync>)=>{const value=stat(...args);if(String(args[0])===file&&!scheduled){scheduled=true;queueMicrotask(()=>{sync.unlinkSync(file);removed=true;});}return value;}) as typeof sync.lstatSync);
 const c=await composeApplicationIdentity(f.binding,null,host,f.release);f.owned.composition=c;watch.mock.restore();assert(removed);assert.equal(c.p3Status?.state,'unavailable');assert.equal(c.p3Access,undefined);assert.equal(c.identity.state,'ready');await c.identity.issueHostSession({description:'synthetic clean close'});
});

test('legitimate open-time auth-run hold changes revision without choosing a different custody slot',async t=>{
 const f=await fixture(t,'configured'),file=path.join(f.root,'identity/store.json'),raw=JSON.parse(await fs.readFile(file,'utf8'));raw.authRun={generation:1,state:'open',openedAt:new Date().toISOString(),closedAt:null};await fs.writeFile(file,JSON.stringify(raw));
 const c=await composeApplicationIdentity(f.binding,null,host,f.release);f.owned.composition=c;assert.equal(c.identity.state,'ready');assert.equal(c.p3Status?.state,'configured');assert(c.p3Access);assert.equal(c.identity.snapshot()?.storeId,f.storeId);assert(c.identity.snapshot()!.revision>raw.revision);assert.equal(c.identity.snapshot()!.accounts[0].hold?.kind,'recovery');
});
