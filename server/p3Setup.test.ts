/** Actual issued Identity host authority. No setup command or service starts in this routine file. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {custodyFixture} from './p3Custody.fixture.js';
import {createIdentityRuntime} from './identity.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import {createIdentityRouteHandler,isMacAdminIdentityRoute} from './routes/identity.js';
import {classifyIdentityRoute} from './identityAdmission.js';
import {withStoppedHostConfiguration} from './supervisor.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {readJson} from './identity.fixture.js';
import {P3_SETUP_ENDPOINT} from '../shared/contracts/p3Setup.js';
async function fixture(t:test.TestContext,confirmation:()=>Promise<{valid():boolean}|null>=async()=>null){
 const cleanup:(()=>unknown)[]=[],context=Object.create(t) as test.TestContext;context.after=(fn)=>{cleanup.push(fn as ()=>unknown);};
 const f=await custodyFixture(context),identity=createIdentityRuntime({reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},directory:path.join(f.root,'identity'),listenerAudience:'host-local',remotePreview:true,hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:confirmation}});assert.equal(await identity.open(),'ready');const host=await identity.issueHostSession({description:'synthetic P3 setup'}),admin=identity.admit(host.token,'admin')!;
 t.after(async()=>{admin.release();await identity.close({timeoutMs:1000});ordinaryOperations.open('off');for(const done of cleanup)await done();});return {...f,identity,host,admin};
}
async function call(f:Awaited<ReturnType<typeof fixture>>,method='GET',body:unknown={},options:{origin?:string;token?:string;query?:string}={}){
 const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers:{origin:options.origin??'http://127.0.0.1:8080',cookie:'zeroos_identity='+(options.token??f.host.token)}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:Record<string,any>={};
 await createIdentityRouteHandler(f.identity,f.binding,withStoppedHostConfiguration)({req,res,url:new URL(P3_SETUP_ENDPOINT+(options.query??''),'http://127.0.0.1:8080'),readJson,sendJson:(_res,s,b)=>{status=s;value=b as Record<string,any>;}});return {status,value};
}
test('host setup is a closed admin route; issued view exposes no material digests or secrets',async t=>{
 const f=await fixture(t),result=await call(f);assert.equal(isMacAdminIdentityRoute(P3_SETUP_ENDPOINT),true);assert.equal(classifyIdentityRoute('GET',P3_SETUP_ENDPOINT),'admin');assert.equal(classifyIdentityRoute('POST',P3_SETUP_ENDPOINT),'admin');assert.equal(result.status,200);assert.equal(result.value.data.custody.state,'absent');assert.equal(JSON.stringify(result.value).includes('privateKey'),false);
 await assert.rejects(f.identity.p3SetupView({...f.admin},f.binding));assert.equal((await call(f,'GET',{}, {query:'?extra=1'})).status,403);assert.equal((await call(f,'GET',{}, {origin:'http://127.0.0.1:8090'})).status,401);assert.equal((await call(f,'GET',{}, {origin:'https://other.test'})).status,403);assert.equal((await call(f,'GET',{}, {token:'forged'})).status,401);
});
test('busy, stale, unexpected and native-denied host proposals have no custody or canonical effects',async t=>{
 const f=await fixture(t),before=await fs.readFile(path.join(f.root,'identity/store.json')),v=(await call(f)).value.data,proposal={operation:'prepare',expectedRevision:v.revision,configurationSha256:v.configurationSha256,recordSha256:null};
 ordinaryOperations.open('running');{const r=await call(f,'POST',proposal);assert.equal(r.status,403);assert.deepEqual(r.value,{ok:false,error:{message:"Phone access setup didn't finish. The setup couldn't be confirmed, so nothing joined the phone network. Turn zeroOS off and try again. If it keeps happening, restart zeroOS."}});}ordinaryOperations.open('off');
 for(const patch of [{expectedRevision:v.revision+1},{configurationSha256:'0'.repeat(64)},{recordSha256:'0'.repeat(64)},{directory:'/untrusted'},{}])assert.equal((await call(f,'POST',{...proposal,...patch})).status,403);
 await assert.rejects(fs.stat(f.paths.root));assert.deepEqual(await fs.readFile(path.join(f.root,'identity/store.json')),before);assert.equal(await fs.readFile(path.join(f.binding.selection.configurationDirectory,'config.json'),'utf8'),f.configBytes);
});

test('native proof expiry and concurrent configuration drift refuse before setup side effects',async t=>{
 for(const mode of ['expired','config'] as const){let resolve!:(v:{valid():boolean})=>void,entered!:()=>void;const ready=new Promise<void>(r=>{entered=r;}),answer=new Promise<{valid():boolean}>(r=>{resolve=r;});const f=await fixture(t,async()=>{entered();return answer;}),v=(await call(f)).value.data;ordinaryOperations.open('off');const pending=call(f,'POST',{operation:'prepare',expectedRevision:v.revision,configurationSha256:v.configurationSha256,recordSha256:null});await ready;
 if(mode==='config')await fs.appendFile(path.join(f.binding.selection.configurationDirectory,'config.json'),' ');resolve({valid:()=>mode!=='expired'});assert.equal((await pending).status,403);await assert.rejects(fs.stat(f.paths.root));
 }
});
