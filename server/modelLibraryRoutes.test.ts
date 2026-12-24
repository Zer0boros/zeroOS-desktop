import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { mock, test } from 'node:test';
import { classifyIdentityRoute } from '../shared/contracts/identityRoutes.js';
import { CONTENT_UI_ORIGIN, TRUSTED_UI_ORIGIN, surfaceRouteAllowed } from './requestGuard.js';
import type { IdentityTicket } from './identity.js';
import type { RequiredRootBinding } from './identitySelection.js';
import { modelLibraryAdminAdmission } from './modelLibraryAdmin.js';
import type { RouteContext } from './routes/types.js';
import type { ModelLibraryView } from '../shared/contracts/modelLibrary.js';
import type { RuntimeComponent } from '../shared/contracts/runtimePrerequisites.js';

const root = {path:'/fixture',dev:7,ino:9};
const createdChatId = `created_${'a'.repeat(64)}_${'b'.repeat(64)}`;
const scopeKey = '7'.repeat(64);
let currentScope = scopeKey, replaceScopeBeforeSave = false;
const selectionRevision = 'e'.repeat(64);
const library: ModelLibraryView = {folders:[],models:[],assignments:{chat:null,coding:null,research:null},autoPick:false,selectionRevision};
const calls: unknown[][] = [];
let externalVersion: string | null = null;
let externalReads = 0;
const prerequisiteReads: RuntimeComponent[] = [];
const releaseChecks: RuntimeComponent[] = [];
class ModelLibraryError extends Error {}
class ModelTesterInputError extends Error {}
class CodingDeveloperToolsError extends Error {}
let toolsUnavailable = false;
mock.module('./codingDeveloperTools.js',{namedExports:{CodingDeveloperToolsError,verifiedCodingGit:async()=>{
  if(toolsUnavailable)throw new CodingDeveloperToolsError('Coding needs Apple’s developer tools. Connect to the internet once to install them.');
  return '/fixture/Developer/usr/bin/git';
}}});
mock.module('./config.js',{namedExports:{readConfig:async()=>({dataRoot:root.path})}});
mock.module('./contentPartition.js',{namedExports:{conversationPartitionAccess:()=>({root:root.path})}});
mock.module('./conversations.js',{namedExports:{
  parseConversationAccess:(access:unknown)=>{assert.equal(access,'user');return access;},
  servingConversations:async()=>({conversations:[{id:'current',experience:'zer0'},{id:createdChatId,experience:'zer0'},{id:'ordinary',experience:'zeroos'}]}),
}});
mock.module('./lifecycleStoreIO.js',{namedExports:{rootIdentity:async()=>root}});
mock.module('./modelLibrary.js',{namedExports:{
  ModelLibraryError,
  resolveApprovedModel:async(id: unknown)=>{calls.push(['approved',id]);return {id};},
  getModelLibrary:async()=>{calls.push(['settings']);return library;},
  updateModelLibrary:async(body:unknown,check:()=>void)=>{check();calls.push(['update',body]);return library;},
  getCodingModelChoices:async(...args:unknown[])=>{calls.push(['choices',...args]);return {};},
  setCodingModelOverride:async(access:unknown,id:unknown,model:unknown,check:()=>void,key:unknown,revision:unknown)=>{
    if(replaceScopeBeforeSave) currentScope='8'.repeat(64);
    check();calls.push(['override',access,id,model,key,revision]);return {};
  },
}});
mock.module('./modelTester.js',{namedExports:{ModelTesterInputError}});
mock.module('./modelTesterRuntime.js',{namedExports:{modelTester:()=>({
  start:(ids:unknown)=>{calls.push(['start',ids]);return {id:'test'};},
  stop:(id:unknown)=>{calls.push(['stop',id]);return true;},
})}});
mock.module('./roleModels.js',{namedExports:{reconcileCodingModelPreferences:()=>{},studioModelScope:()=>currentScope}});
mock.module('./omlx/nativeLaunch.js',{namedExports:{async externalOmlxVersion(){externalReads++;return externalVersion;}}});
mock.module('./runtimePrerequisites.js',{namedExports:{async inspectRuntimePrerequisite(component:RuntimeComponent){
  prerequisiteReads.push(component);
  return {component,state:'missing',versions:[],detectedAt:null};
},async checkRuntimeRelease(component:RuntimeComponent){
  releaseChecks.push(component);
  return {installed:{component,state:'missing',versions:[],detectedAt:null},approvedVersions:[],comparison:'unknown'};
}}});

const {handleModelLibrary}=await import('./routes/modelLibrary.js');

async function request(path:string, method:'GET'|'POST'|'PUT', options:{
  origin?:string; principal?:string; admitted?:boolean; localAdmin?:boolean; checkLocalAdmin?:()=>void;
  body?:Record<string,unknown>; onBody?:()=>void;
} = {}) {
  let status = 0;
  let payload:unknown;
  let allow: string | undefined;
  const context = {
    req:{method,headers:{origin:options.origin}},res:{setHeader(name:string,value:string){if(name==='Allow')allow=value;}},url:new URL(path,'http://127.0.0.1:8787'),
    ...(options.admitted?{checkUploadAdmission:()=>{}}:{}),
    ...(options.admitted && options.localAdmin !== false && !path.startsWith('/conversations/models')
      ? {modelLibraryAdminAdmission:{sessionId:'fixture-admin', check:options.checkLocalAdmin??(()=>{})}} : {}),
    ...(options.principal?{contentScope:{principal:options.principal,check:()=>{}}}:{}),
    readJson:async()=>{options.onBody?.();return options.body ?? {};},
    sendJson(_:unknown,code:number,body:unknown) {status=code;payload=body;},
  } as unknown as RouteContext;
  assert.equal(await handleModelLibrary(context),true);
  return {status,payload,...(allow ? {allow} : {})};
}

test('first-run offer is a local Admin read and an unqualified release offers no model', async t => {
  const name = 'ZEROOS_RELEASE_MODEL_VARIANTS_SHA256';
  const original = process.env[name];
  t.after(() => { if (original === undefined) delete process.env[name]; else process.env[name] = original; });
  delete process.env[name];
  const local = {origin: TRUSTED_UI_ORIGIN, admitted: true, localAdmin: true};
  const before = await request('/model-library', 'GET', local);
  const unavailable = await request('/model-library', 'POST', {...local, body: {action: 'offer'}});
  assert.deepEqual(unavailable, {status: 200, payload: {ok: true, data: {state: 'release-list-unavailable'}}});
  process.env[name] = 'f219f86da060c59338f02b52c58965376e3feb63fe0d37fc5df0a71d41b7f597';
  const result = await request('/model-library', 'POST', {...local, body: {action: 'offer'}});
  assert.deepEqual(result, {status: 200, payload: {ok: true, data: {state: 'no-qualified-model'}}});
  assert.deepEqual(await request('/model-library', 'GET', local), before);
  const withoutAdmin = await request('/model-library', 'POST',
    {origin: TRUSTED_UI_ORIGIN, admitted: true, localAdmin: false, body: {action: 'offer'}});
  assert.equal(withoutAdmin.status, 403);
  const unsolicited = await request('/model-library', 'POST',
    {...local, body: {action: 'offer', variants: [{role: 'chat'}]}});
  assert.equal(unsolicited.status, 409);
});


test('a generic ticket and the trusted origin cannot read or change Model Library settings', async()=>{
  const origin=TRUSTED_UI_ORIGIN;
  calls.length=0;
  let bodyReads=0;
  for(const path of ['/model-library','/model-library/tester']) {
    assert.equal((await request(path,'GET',{origin,admitted:true,localAdmin:false})).status,403);
    assert.equal((await request(path,'POST',{origin,admitted:true,localAdmin:false,onBody:()=>{bodyReads++;}})).status,403);
  }
  assert.equal(bodyReads,0);
  assert.deepEqual(calls,[]);
});

test('a local image approval needs the Mac Admin through the settings write', async () => {
  const body = {action: 'approve-local-image', modelId: 'a'.repeat(64), offer: 'b'.repeat(64)};
  const admin = {origin: TRUSTED_UI_ORIGIN, admitted: true, body};
  calls.length = 0;
  let read = false;
  for (const denied of [{localAdmin: false}, {origin: CONTENT_UI_ORIGIN}, {admitted: false}]) {
    const response = await request('/model-library', 'POST', {...admin, ...denied, onBody: () => { read = true; }});
    assert.equal(response.status, 403);
  }
  assert.equal(read, false);
  const expired = await request('/model-library', 'POST', {...admin,
    onBody: () => { read = true; },
    checkLocalAdmin: () => { if (read) throw new Error('Admin expired'); },
  });
  assert.equal(read, true);
  assert.equal(expired.status, 409);
  assert.equal((await request('/model-library/tester', 'POST', admin)).status, 409);
  assert.equal((await request('/conversations/models?experience=zer0', 'POST',
    {origin: CONTENT_UI_ORIGIN, admitted: true, principal: 'studio', body})).status, 409);
  assert.deepEqual(calls, []);
  assert.equal((await request('/model-library', 'POST', admin)).status, 200);
  assert.deepEqual(calls, [['update', body]]);
});

test('lost local Admin admission after the request body cannot reach the settings writer', async()=>{
  let allowed=true;
  calls.length=0;
  const observed=await request('/model-library','POST',{origin:TRUSTED_UI_ORIGIN,admitted:true,
    body:{action:'assign',role:'chat',modelId:'fixture'},onBody:()=>{allowed=false;},
    checkLocalAdmin:()=>{if(!allowed)throw new Error('Admin expired');},
  });
  assert.equal(observed.status,409);
  assert.deepEqual(calls,[]);
});

test('host composition issues the capability only for a live local Admin on the selected login and config', async t=>{
  const folder=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'zeroos-model-admin-fixture-')));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const config=path.join(folder,'config.json');
  const root=path.join(folder,'data');
  await fs.mkdir(root);
  await fs.writeFile(config,JSON.stringify({dataRoot:root}),{mode:0o600});
  let admitted=true;
  let expectedHome=userInfo().homedir;
  const session={id:'fixture-admin',context:'admin',audience:'host-local',hostCeiling:'admin'} as const;
  const ticket={session,valid:()=>admitted} as unknown as IdentityTicket;
  const binding={selection:{configurationDirectory:folder,root,scope:'production'},
    configurationDirectory(home:string) { if(home!==expectedHome)throw new Error('Wrong login'); return folder; },
    assertRoot(observed:string) { assert.equal(observed,root); },
    assertConfigurationFile(file:string) { assert.equal(file,config); },
  } as unknown as RequiredRootBinding;
  assert.equal(modelLibraryAdminAdmission(TRUSTED_UI_ORIGIN,undefined,binding),undefined);
  assert.equal(modelLibraryAdminAdmission(CONTENT_UI_ORIGIN,ticket,binding),undefined);
  assert.equal(modelLibraryAdminAdmission(TRUSTED_UI_ORIGIN,ticket,undefined),undefined);
  for(const changed of [{authority:'ignored',context:'personal'},{audience:'private-personal'},{hostCeiling:'content'}]) {
    const alternative={...ticket,session:{...session,...changed}} as unknown as IdentityTicket;
    assert.equal(modelLibraryAdminAdmission(TRUSTED_UI_ORIGIN,alternative,binding),undefined);
  }
  const capability=modelLibraryAdminAdmission(TRUSTED_UI_ORIGIN,ticket,binding);
  assert.equal(capability?.sessionId,'fixture-admin');
  capability?.check();
  expectedHome=path.join(folder,'another-login');
  assert.throws(()=>capability?.check(),/Wrong login/);
  expectedHome=userInfo().homedir;
  admitted=false;
  assert.throws(()=>capability?.check(),/access ended/);
  admitted=true;
  await fs.appendFile(config,'\n');
  assert.throws(()=>capability?.check(),/settings changed/i);
});

test('only owner Admin on the exact zeroOS Origin may open Settings or start a Tester batch', async()=>{
  for (const path of ['/model-library','/model-library/tester']) {
    assert.equal(classifyIdentityRoute('POST',path),'admin');
    assert.equal(surfaceRouteAllowed(CONTENT_UI_ORIGIN,'POST',path),false);
  }
  assert.equal((await request('/model-library','GET',{admitted:true,origin:CONTENT_UI_ORIGIN})).status,403);
  assert.equal((await request('/model-library','GET',{origin:TRUSTED_UI_ORIGIN})).status,403);
  assert.equal((await request('/model-library','GET',{admitted:true})).status,403);
  assert.deepEqual(calls,[]);
  assert.equal((await request('/model-library/tester','POST',{
    admitted:true,origin:TRUSTED_UI_ORIGIN,body:{action:'start',modelIds:['model']},
  })).status,200);
  assert.deepEqual(calls.splice(0),[['approved','model'],['start',['model']]]);
});

test('Model Tester refuses missing developer tools before reserving a model or starting', async()=>{
  toolsUnavailable=true;
  try {
    assert.deepEqual(await request('/model-library/tester','POST',{
      admitted:true,origin:TRUSTED_UI_ORIGIN,body:{action:'start',modelIds:['model']},
    }),{status:409,payload:{ok:false,error:{message:'Coding needs Apple’s developer tools. Connect to the internet once to install them.'}}});
    assert.deepEqual(calls.splice(0),[['approved','model']]);
  } finally {toolsUnavailable=false;}
});

test('the oMLX status is separately observed only on the exact local Admin GET', async()=>{
  const owner={admitted:true,origin:TRUSTED_UI_ORIGIN};
  const status='/model-library?status=omlx';
  externalVersion='0.8.2';
  try {
    const reads=externalReads;
    assert.equal((await request(status,'GET',{admitted:true,origin:CONTENT_UI_ORIGIN})).status,403);
    assert.equal((await request(status,'GET',{origin:TRUSTED_UI_ORIGIN})).status,403);
    assert.equal((await request(status,'POST',owner)).status,409);
    assert.equal((await request(status+'&status=omlx','GET',owner)).status,409);
    assert.deepEqual(await request('/model-library','GET',owner),{status:200,payload:{ok:true,data:library}});
    const coding=await request('/conversations/models?experience=zer0&access=user','GET',{admitted:true,origin:CONTENT_UI_ORIGIN,principal:'studio'});
    assert.deepEqual(coding,{status:200,payload:{ok:true,data:{}}});
    assert.equal(externalReads,reads);
    assert.deepEqual(await request(status,'GET',owner),{
      status:200,payload:{ok:true,data:{installedVersion:'0.8.2'}},
    });
    externalVersion=null;
    assert.deepEqual(await request(status,'GET',owner),{
      status:200,payload:{ok:true,data:{installedVersion:null}},
    });
    assert.equal(externalReads,reads+2);
  } finally {
    externalVersion=null;
    calls.length=0;
  }
});

test('the Coding choice is scoped to an active Studio Coding conversation and an opaque approved ID', async()=>{
  const route='/conversations/models?experience=zer0';
  const owner={admitted:true,origin:CONTENT_UI_ORIGIN,principal:'studio'};
  const body={access:'user',conversationId:'current',modelId:'model',selectionRevision};
  assert.equal((await request(route,'POST',{...owner,body:{...body,selectionRevision:'stale'}})).status,409);
  assert.equal(classifyIdentityRoute('POST','/conversations/models'),'content');
  assert.equal((await request(route,'POST',{...owner,principal:'personal',body})).status,403);
  assert.equal((await request(route,'POST',{...owner,body:{...body,conversationId:'ordinary'}})).status,409);
  assert.equal((await request(route,'POST',{...owner,body:{...body,modelPath:'/fixture/other'}})).status,409);
  assert.deepEqual(calls,[]);
  assert.equal((await request(route,'POST',{...owner,body})).status,200);
  assert.deepEqual(calls.splice(0),[['override','user','current','model',scopeKey,selectionRevision]]);
});

test('a saved Coding chat can read and bind its model on first send', async () => {
  const owner = {admitted:true, origin:CONTENT_UI_ORIGIN, principal:'studio'};
  const route = '/conversations/models?experience=zer0';
  const read = await request(`${route}&access=user&conversationId=${createdChatId}`, 'GET', owner);
  assert.equal(read.status, 200);
  const body = {access:'user', conversationId:createdChatId, modelId:'model', selectionRevision};
  assert.equal((await request(route, 'POST', {...owner, body})).status, 200);
  assert.deepEqual(calls.splice(0), [
    ['choices', 'user', createdChatId, scopeKey],
    ['override', 'user', createdChatId, 'model', scopeKey, selectionRevision],
  ]);
});

test('Prerequisites accepts exact local Admin reads and never reads an action body',async()=>{
  const owner={admitted:true,origin:TRUSTED_UI_ORIGIN};
  const url='/model-library?prerequisite=mlx';
  assert.equal(classifyIdentityRoute('GET','/model-library'),'admin');
  assert.equal(surfaceRouteAllowed(CONTENT_UI_ORIGIN,'GET','/model-library'),false);
  assert.equal((await request(url,'GET',{admitted:true,origin:CONTENT_UI_ORIGIN})).status,403);
  assert.equal((await request(url,'GET',{origin:TRUSTED_UI_ORIGIN})).status,403);
  for (const method of ['POST','PUT'] as const) {
    const response = await request(url,method,{...owner,onBody:()=>assert.fail('read-only endpoint parsed a body')});
    assert.equal(response.status,405);
    assert.equal(response.allow,'GET');
  }
  assert.equal((await request(url+'&prerequisite=omlx','GET',owner)).status,409);
  assert.equal((await request('/model-library?prerequisite=unknown','GET',owner)).status,409);
  assert.deepEqual(prerequisiteReads,[]);
  assert.deepEqual(await request(url,'GET',owner),{status:200,payload:{ok:true,data:{component:'mlx',state:'missing',versions:[],detectedAt:null}}});
  assert.equal((await request('/model-library?prerequisite=omlx','GET',owner)).status,200);
  assert.deepEqual(prerequisiteReads,['mlx','omlx']);
});

test('runtime release comparison is a separate local Admin read and cannot start an install',async()=>{
  const owner={admitted:true,origin:TRUSTED_UI_ORIGIN};
  const url='/model-library?check-prerequisite=omlx';
  assert.equal((await request(url,'GET',{admitted:true,origin:CONTENT_UI_ORIGIN})).status,403);
  assert.equal((await request(url,'GET',{origin:TRUSTED_UI_ORIGIN})).status,403);
  const refused = await request(url,'POST',{...owner,onBody:()=>assert.fail('comparison endpoint parsed a body')});
  assert.equal(refused.status,405);
  assert.equal(refused.allow,'GET');
  assert.equal((await request(url+'&digest=123','GET',owner)).status,409);
  assert.deepEqual(releaseChecks,[]);
  assert.equal((await request(url,'GET',owner)).status,200);
  assert.deepEqual(releaseChecks,['omlx']);
});

test('a changed workspace at publication cannot set or clear a Coding choice',async t=>{
  t.after(()=>{replaceScopeBeforeSave=false;currentScope=scopeKey;calls.length=0;});
  replaceScopeBeforeSave=true;
  for(const modelId of ['model',null]){
    currentScope=scopeKey;
    const body={access:'user',conversationId:'current',modelId,selectionRevision};
    const result=await request('/conversations/models?experience=zer0','POST',
      {admitted:true,origin:CONTENT_UI_ORIGIN,principal:'studio',body});
    assert.equal(result.status,409);
    assert.deepEqual(calls,[]);
  }
});
