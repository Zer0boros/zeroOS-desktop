/** 69169 N5: replace ONLY the invite client key. Actual host route/Identity and disposable custody; fake keys only;
 *  no network, native command or SDK start. */
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {Readable} from 'node:stream';import {EventEmitter} from 'node:events';import type {IncomingMessage,ServerResponse} from 'node:http';
import {custodyFixture} from './p3Custody.fixture.js';import {createIdentityRuntime} from './identity.js';import {syntheticHostEntryAuthority,syntheticNativeConfirmation,readJson} from './identity.fixture.js';
import {createIdentityRouteHandler,P3_PROVIDER_REPLACE_REFUSED} from './routes/identity.js';import {withStoppedHostConfiguration} from './supervisor.js';import {ordinaryOperations} from './ordinaryOperations.js';
import {p3InvitationCustodyPaths,readP3InvitationCustody} from './p3InvitationCustody.js';import {RequiredRootBinding} from './identitySelection.js';import {loadP3Artifacts} from './p3Artifacts.js';import {readP3Custody} from './p3Custody.js';

const first='tskey-client-SYNTHETIC_ONLY_FIRST',second='tskey-client-SYNTHETIC_ONLY_SECOND';
async function fixture(t:test.TestContext){
 const cleanup:(()=>unknown)[]=[],context=Object.create(t) as test.TestContext;context.after=fn=>{cleanup.push(fn as ()=>unknown);};const f=await custodyFixture(context,'configured');
 let confirmations=0;const effects:unknown[]=[];
 const open=async()=>{const identity=createIdentityRuntime({reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},directory:path.join(f.root,'identity'),listenerAudience:'host-local',remotePreview:true,hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async input=>{confirmations++;effects.push(input.effect);return {valid:()=>true};}}});
  assert.equal(await identity.open(),'ready');const host=await identity.issueHostSession({description:'synthetic provider replace'}),admin=identity.admit(host.token,'admin')!;return {identity,host,admin};};
 let run=await open();
 t.after(async()=>{run.admin.release();await run.identity.close({timeoutMs:1000});ordinaryOperations.open('off');for(const done of cleanup)await done();});
 // A restart: the published binding is retired, so a fresh binding over the same selection and a fresh Identity.
 const restart=async()=>{run.admin.release();await run.identity.close({timeoutMs:1000});state.binding=new RequiredRootBinding(f.binding.selection);run=await open();};
 const state={binding:f.binding};
 const call=async(body?:unknown)=>{const raw=body===undefined?undefined:JSON.stringify(body);const req=Object.assign(Readable.from(raw===undefined?[]:[raw]),{method:raw===undefined?'GET':'POST',headers:{origin:'http://127.0.0.1:8080',cookie:'zeroos_identity='+run.host.token}}) as IncomingMessage;const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:any;
  await createIdentityRouteHandler(run.identity,state.binding,withStoppedHostConfiguration)({req,res,url:new URL('http://127.0.0.1:8080/identity/p3-setup'),readJson,sendJson:(_r,s,b)=>{status=s;value=b;}});return {status,value};};
 const proposal=async(operation:'provider'|'replace-provider',clientSecret:string,patch:Record<string,unknown>={})=>{const v=(await call()).value.data;return {operation,expectedRevision:v.revision,configurationSha256:v.configurationSha256,recordSha256:v.custody.recordSha256,providerFingerprint:v.provider.state==='configured'?v.provider.fingerprint:null,clientId:'synthetic-client',clientSecret,networkRequirementsConfirmed:true,...patch};};
 const provider=async()=>{const release=(state.binding.selection.personalAccess??state.binding.selection.personalPreview)!.release,artifacts=(await loadP3Artifacts(state.binding,release))!;return readP3InvitationCustody(state.binding,f.storeId,readP3Custody(state.binding,f.storeId,artifacts)!,artifacts);};
 return {...f,state,call,proposal,restart,provider,effects,confirmations:()=>confirmations};
}
const credentialsFile=(f:Awaited<ReturnType<typeof fixture>>)=>p3InvitationCustodyPaths(f.state.binding,f.storeId).file;

test('N5: replace swaps only the invite client key atomically; the old key stops being used; other custody untouched',async t=>{
 const f=await fixture(t);ordinaryOperations.open('off');
 assert.equal((await f.call(await f.proposal('provider',first))).status,200);await f.restart();
 const old=await f.provider();assert.equal(old.view.state,'configured');assert.doesNotThrow(()=>old.provider!.check());
 const keep=[path.join(f.root,'identity/store.json'),path.join(f.paths.slot,'bundle.json'),path.join(f.paths.slot,'leaf.pem'),path.join(f.paths.slot,'leaf-key.pem'),path.join(f.paths.slot,'ca.pem'),path.join(f.binding.selection.configurationDirectory,'config.json')].map(file=>({file,bytes:fs.readFileSync(file)}));
 const body=await f.proposal('replace-provider',second),result=await f.call(body);
 assert.equal(result.status,200,JSON.stringify(result.value));assert.equal(result.value.data.status,'restart-required');assert.equal(result.value.data.provider.state,'configured');
 assert.notEqual(result.value.data.provider.fingerprint,body.providerFingerprint);
 const raw=fs.readFileSync(credentialsFile(f),'utf8');assert(raw.includes(second));assert(!raw.includes(first));
 assert.deepEqual(fs.readdirSync(path.dirname(credentialsFile(f))),['credentials.json'],'no temp file left');
 for(const k of keep)assert.deepEqual(fs.readFileSync(k.file),k.bytes,k.file);
 assert.throws(()=>old.provider!.check(),'the provider holding the old key refuses before any request');
 assert(!JSON.stringify(result).includes(second)&&!JSON.stringify(f.effects).includes(second));
 assert.match(String((f.effects.at(-1) as {detail?:string}|undefined)?.detail??JSON.stringify(f.effects.at(-1))),/Replace the saved invite client key/);
 await f.restart();const now=await f.provider();assert.equal(now.view.state,'configured');assert.equal((now.view as {fingerprint:string}).fingerprint,result.value.data.provider.fingerprint);
});

test('N5: replace refuses with one plain line when nothing is saved, the key is stale, the same, or malformed',async t=>{
 const f=await fixture(t);ordinaryOperations.open('off');
 const none=await f.call(await f.proposal('replace-provider',second,{providerFingerprint:'0'.repeat(64)}));
 assert.equal(none.status,403);assert.deepEqual(none.value,{ok:false,error:{message:P3_PROVIDER_REPLACE_REFUSED}});assert(!fs.existsSync(credentialsFile(f)));
 const nul=await f.call(await f.proposal('replace-provider',second));assert.equal(nul.status,403,'null fingerprint (nothing saved) refused');
 assert.equal((await f.call(await f.proposal('provider',first))).status,200);await f.restart();const before=fs.readFileSync(credentialsFile(f));
 for(const patch of [{providerFingerprint:'0'.repeat(64)},{clientSecret:first},{clientSecret:'not-a-client-key'},{clientId:'bad id'},{networkRequirementsConfirmed:false},{extra:1}]){
  const r=await f.call(await f.proposal('replace-provider',second,patch));assert.equal(r.status,403,JSON.stringify(patch));assert.deepEqual(r.value,{ok:false,error:{message:P3_PROVIDER_REPLACE_REFUSED}});
  assert.deepEqual(fs.readFileSync(credentialsFile(f)),before,'nothing changed');
 }
 assert.equal(P3_PROVIDER_REPLACE_REFUSED,"The invite key change couldn't be confirmed. Reopen zeroOS and check Network before trying again.");assert.doesNotMatch(P3_PROVIDER_REPLACE_REFUSED,/mac|device|iphone|passkey/i);
});
