/** 205 S8-a (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §5.8, §11): the iPhone setup view names the real
 * state instead of "unavailable" when iPhone access is simply not set up, when the data is an older schema-2 store (D3), or
 * when this copy of zeroOS has no Personal package. Synthetic roots only; no setup command or service starts here. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {custodyFixture} from './p3Custody.fixture.js';
import {accessFixture,rebindAccess} from './personalAccess.fixture.js';
import {createIdentityRuntime,initializeIdentityStore} from './identity.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation,readJson} from './identity.fixture.js';
import {createIdentityRouteHandler} from './routes/identity.js';
import {withStoppedHostConfiguration} from './supervisor.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {RequiredRootBinding} from './identitySelection.js';
import {P3_SETUP_ENDPOINT} from '../shared/contracts/p3Setup.js';
import {PRIVATE_CONNECTION_ENDPOINT} from '../shared/contracts/privateConnection.js';

type Variant={profile:boolean;schema2?:boolean;noPackage?:boolean};
/** profile:false = the D1 fresh installed shape (production personal-access release, layout 2, store born with the remote
 *  section, no stored profile). profile:true = the existing preview custody fixture (a stored profile). */
async function fixture(t:test.TestContext,variant:Variant){
 const cleanup:(()=>unknown)[]=[],context=Object.create(t) as test.TestContext;context.after=(fn)=>{cleanup.push(fn as ()=>unknown);};
 let root:string,binding:RequiredRootBinding,configFile:string,slot:string;
 if(variant.profile){const f=await custodyFixture(context);root=f.root;binding=f.binding;slot=f.paths.root;configFile=path.join(binding.selection.configurationDirectory,'config.json');}
 else{
  const f=await accessFixture(context);root=f.root;const store=await initializeIdentityStore(path.join(root,'identity'),{remotePreview:true});
  await fs.mkdir(path.join(root,'personal'),{mode:0o700});
  await fs.writeFile(path.join(root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]}));
  const meta=path.join(root,'.zeroos-root.json');await fs.writeFile(meta,JSON.stringify({...JSON.parse(await fs.readFile(meta,'utf8')),layoutVersion:2}));
  configFile=path.join(f.configurationDirectory,'config.json');await fs.writeFile(configFile,JSON.stringify({dataRoot:root,layoutVersion:2}),{mode:0o600});
  binding=await rebindAccess({...f,access:variant.noPackage?undefined:f.binding.selection.personalAccess});
  slot=path.join(f.workspace,'.zeroos-p3');
 }
 if(variant.schema2){
  const file=path.join(root,'identity/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));delete store.remote;store.schemaVersion=2;await fs.writeFile(file,JSON.stringify(store,null,2)+'\n',{mode:0o600});
 }
 let observations=0;
 const identity=createIdentityRuntime({reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},directory:path.join(root,'identity'),listenerAudience:'host-local',remotePreview:true,hostEntryAuthority:syntheticHostEntryAuthority,
  nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})},observePrivateRoute:async()=>{observations++;return {BackendState:'Running',Self:{ID:'node_alpha',TailscaleIPs:['100.64.10.1']},CurrentTailnet:{MagicDNSSuffix:'alpha.ts.net'}};}});
 assert.equal(await identity.open(),'ready');const host=await identity.issueHostSession({description:'synthetic S8 setup view'}),admin=identity.admit(host.token,'admin')!;
 t.after(async()=>{admin.release();await identity.close({timeoutMs:1000});ordinaryOperations.open('off');for(const done of cleanup)await done();});
 return {root,binding,configFile,slot,identity,host,observations:()=>observations};
}
async function call(f:Awaited<ReturnType<typeof fixture>>,endpoint:string,method='GET',body:unknown={}){
 const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers:{origin:'http://127.0.0.1:8080',cookie:'zeroos_identity='+f.host.token}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:Record<string,any>={};
 await createIdentityRouteHandler(f.identity,f.binding,withStoppedHostConfiguration)({req,res,url:new URL(endpoint,'http://127.0.0.1:8080'),readJson,sendJson:(_res,s,b)=>{status=s;value=b as Record<string,any>;}});return {status,value};
}

test('fresh store with remote section and no profile reports not-set-up, not unavailable',async t=>{
 const f=await fixture(t,{profile:false}),result=await call(f,P3_SETUP_ENDPOINT);
 assert.equal(result.status,200,JSON.stringify(result.value));
 assert.deepEqual(result.value.data.custody,{state:'not-set-up'});
});
test('schema-2 store reports old-data and connect refuses (205 has no Connect yet: Prepare and Home network Set up refuse, nothing is written)',async t=>{
 const f=await fixture(t,{profile:false,schema2:true}),result=await call(f,P3_SETUP_ENDPOINT);
 assert.equal(result.status,200,JSON.stringify(result.value));
 assert.deepEqual(result.value.data.custody,{state:'old-data'});
 const before=await fs.readFile(f.configFile,'utf8'),store=await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'),v=result.value.data;
 ordinaryOperations.open('off');
 assert.equal((await call(f,P3_SETUP_ENDPOINT,'POST',{operation:'prepare',expectedRevision:v.revision,configurationSha256:v.configurationSha256,recordSha256:null})).status,403);
 assert.equal((await call(f,PRIVATE_CONNECTION_ENDPOINT,'POST',{routeAction:'select-current',expectedRevision:v.revision,configurationSha256:v.configurationSha256})).status,403);
 await assert.rejects(fs.stat(f.slot));assert.equal(await fs.readFile(f.configFile,'utf8'),before);assert.equal(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'),store);
});
test('schema-2 store with a stored profile still reports old-data and Prepare refuses',async t=>{
 const f=await fixture(t,{profile:true,schema2:true}),result=await call(f,P3_SETUP_ENDPOINT);
 assert.equal(result.status,200,JSON.stringify(result.value));assert.deepEqual(result.value.data.custody,{state:'old-data'});
 const v=result.value.data;ordinaryOperations.open('off');
 assert.equal((await call(f,P3_SETUP_ENDPOINT,'POST',{operation:'prepare',expectedRevision:v.revision,configurationSha256:v.configurationSha256,recordSha256:null})).status,403);
 await assert.rejects(fs.stat(f.slot));
});
test('no Personal package reports no-package',async t=>{
 const f=await fixture(t,{profile:false,noPackage:true}),result=await call(f,P3_SETUP_ENDPOINT);
 assert.equal(result.status,200,JSON.stringify(result.value));
 assert.deepEqual(result.value.data.custody,{state:'no-package'});
});
test('a stored profile keeps the existing states (absent before Prepare)',async t=>{
 const f=await fixture(t,{profile:true}),result=await call(f,P3_SETUP_ENDPOINT);
 assert.equal(result.status,200,JSON.stringify(result.value));assert.equal(result.value.data.custody.state,'absent');
});
