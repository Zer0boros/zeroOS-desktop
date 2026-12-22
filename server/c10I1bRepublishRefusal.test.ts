// C10-I1b (PLAN 13f017e5): republish (configurePrivateConnection, POST /identity/private-connection) under each c08
// refusal condition is refused, and config.json bytes and the Identity store bytes stay unchanged.
// c08 conditions: a writer latch after an outside change (C08 T15 path), a newer-format store (identity-format-newer,
// C08 T13 path) and an enrolled-authority mismatch (identity-authority-mismatch, C08 T24 path). TEST ONLY.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createIdentityRouteHandler} from './routes/identity.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {withStoppedHostConfiguration} from './supervisor.js';
import {readJson,syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import {createIdentityRuntime,IDENTITY_STORE_FILE,type IdentityRuntimeOptions} from './identity.js';
import {IDENTITY_FORMAT_VERSION} from './identityFormat.js';
import {profileAuthority,type PrivateConnectionView} from '../shared/contracts/privateConnection.js';

type Fixture=Awaited<ReturnType<typeof privateListenerFixture>>;
type Runtime=Fixture['identity'];
const endpoint='/identity/private-connection';
const ALPHA={version:1,origin:'https://alpha.test:8443',rpId:'alpha.test',bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}} as const;
const LEGACY={...ALPHA,origin:'https://zeroos.home.arpa:8443',rpId:'zeroos.home.arpa'};
const sha=(b:string|Buffer)=>createHash('sha256').update(b).digest('hex');
const options=(directory:string):IdentityRuntimeOptions=>({directory,listenerAudience:'host-local',remotePreview:true,reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})}});
async function call(runtime:Runtime,f:Fixture,method:'GET'|'POST',body:unknown={}){
 const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers:{origin:'http://127.0.0.1:3000',cookie:`zeroos_identity=${f.host.token}`}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:Record<string,unknown>={};
 await createIdentityRouteHandler(runtime,f.binding,withStoppedHostConfiguration)({req,res,url:new URL(endpoint,'http://127.0.0.1:3000'),readJson,sendJson:(_r,s,b)=>{status=s;value=b as Record<string,unknown>;}});return {status,value};
}
const proposal=(v:PrivateConnectionView,p:object)=>({profile:p,expectedRevision:v.revision,configurationSha256:v.configurationSha256});
/** sha256 of config.json and of the Identity store, plus the store bytes. */
async function evidence(f:Fixture){
 const config=await fs.readFile(path.join(f.binding.selection.configurationDirectory,'config.json')),store=await fs.readFile(path.join(f.root,'identity',IDENTITY_STORE_FILE));
 return {config:sha(config),store:sha(store),privateConnection:JSON.parse(config.toString('utf8')).privateConnection??null};
}
/** The route answers refusals either as an HTTP error or as a 200 'unavailable' view; never 'restart-required' (published). */
const notPublished=(r:{status:number;value:Record<string,unknown>},label:string)=>assert.ok(r.status!==200||(r.value.data as {status?:string}|undefined)?.status!=='restart-required',`${label}: ${JSON.stringify(r.value)}`);
const refused=async(attempt:Promise<unknown>,pattern:RegExp,label:string)=>{let outcome:'published'|Error='published';try{await attempt;}catch(e){outcome=e as Error;}assert.notEqual(outcome,'published',`${label}: republish must be refused`);assert.match(String((outcome as Error).message),pattern,label);};

test('C10-I1b latch: after an outside change latches the writer, republish is refused with the latch and config.json/store bytes are unchanged',async t=>{
 const f=await privateListenerFixture(t),v=(await call(f.identity,f,'GET')).value.data as unknown as PrivateConnectionView;assert.equal(v.profile,null);
 // rb3-r5 (rulings 16/21): invitations need a registered person; provision it before the outside change.
 const person=await f.ensurePerson();
 const file=path.join(f.root,'identity',IDENTITY_STORE_FILE),outside=JSON.parse(await fs.readFile(file,'utf8'));outside.revision+=7;await fs.writeFile(file,JSON.stringify(outside));
 await assert.rejects(f.identity.prepareRemoteInvitation(f.admin,undefined,person.id as never),Error,'the next identity write detects the outside change');assert.match(String(f.identity.latched),/identity-store-changed-externally/,'c08 latch is set');
 const before=await evidence(f);ordinaryOperations.open('off');
 for(const p of [ALPHA,LEGACY]){
  await refused(f.identity.configurePrivateConnection(f.admin,f.binding,proposal(v,p)),/identity-store-changed-externally/,`direct ${p.rpId}`);
  const r=await call(f.identity,f,'POST',proposal(v,p));notPublished(r,`route ${p.rpId}: ${JSON.stringify(r.value)}`);
 }
 assert.deepEqual(await evidence(f),before,'config.json and Identity store bytes unchanged');assert.equal(before.privateConnection,null,'no profile was published');
});

test('C10-I1b newer format: a store written by a newer reader is unreadable, republish is refused and config.json/store bytes are unchanged',async t=>{
 const f=await privateListenerFixture(t),v=(await call(f.identity,f,'GET')).value.data as unknown as PrivateConnectionView;
 f.admin.release();await f.identity.close({timeoutMs:1000});
 const dir=path.join(f.root,'identity'),file=path.join(dir,IDENTITY_STORE_FILE),newer=JSON.parse(await fs.readFile(file,'utf8'));newer.schemaVersion=IDENTITY_FORMAT_VERSION+1;newer.futureField={c10:true};await fs.writeFile(file,JSON.stringify(newer));
 const rt=createIdentityRuntime(options(dir));t.after(()=>rt.close({timeoutMs:1000}).then(()=>undefined,()=>undefined));
 assert.equal(await rt.open(),'unreadable');
 assert.deepEqual((rt as unknown as {condition():unknown}).condition(),{code:'identity-format-newer',observed:IDENTITY_FORMAT_VERSION+1,supported:IDENTITY_FORMAT_VERSION});
 const before=await evidence(f);ordinaryOperations.open('off');
 await assert.rejects(rt.issueHostSession({description:'c10-i1b newer'}),Error,'no host authority can be issued over a newer-format store');
 await refused(rt.configurePrivateConnection(f.admin,f.binding,proposal(v,ALPHA)),/cannot be read safely/,'direct republish names the unreadable store');
 const r=await call(rt,f,'POST',proposal(v,ALPHA));notPublished(r,'route');
 assert.deepEqual(await evidence(f),before,'config.json and Identity store bytes unchanged');assert.equal(before.privateConnection,null);
});

test('C10-I1b authority mismatch: settings that differ from the enrolled authority refuse host authority and republish; config.json/store bytes are unchanged',async t=>{
 const A=profileAuthority({...ALPHA,storeId:'00000000-0000-4000-8000-000000000000'});
 const f=await privateListenerFixture(t,{privateAuthority:A});await f.enroll();
 // The fixture's config.json has no profile (legacy) while the store is enrolled for A, so the view itself refuses here;
 // the proposal carries the exact current config sha and store revision so only the c08 condition can refuse it.
 assert.throws(()=>f.identity.privateConnectionSetup(f.admin,f.binding),/Enrolled Personal authority differs/);
 const v={revision:f.identity.snapshot()!.revision,configurationSha256:sha(await fs.readFile(path.join(f.binding.selection.configurationDirectory,'config.json')))} as PrivateConnectionView;
 f.admin.release();await f.identity.close({timeoutMs:1000});
 const dir=path.join(f.root,'identity'),rt=createIdentityRuntime(options(dir));t.after(()=>rt.close({timeoutMs:1000}).then(()=>undefined,()=>undefined));
 assert.equal(await rt.open(),'ready');assert.deepEqual((rt as unknown as {condition():unknown}).condition(),{code:'identity-authority-mismatch'});
 const before=await evidence(f);ordinaryOperations.open('off');
 await assert.rejects(rt.issueHostSession({description:'c10-i1b mismatch'}),Error,'host authority refused under the mismatch (sign-in is a refused write)');
 for(const p of [ALPHA,LEGACY]){
  await refused(rt.configurePrivateConnection(f.admin,f.binding,proposal(v,p)),/./,`direct ${p.rpId}`);
  const r=await call(rt,f,'POST',proposal(v,p));notPublished(r,`route ${p.rpId}: ${JSON.stringify(r.value)}`);
 }
 assert.deepEqual(await evidence(f),before,'config.json and Identity store bytes unchanged');
});
