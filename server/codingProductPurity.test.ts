import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import * as childProcess from 'node:child_process';
let effects=0;const forbidden=()=>{effects++;throw new Error('Product read attempted an effect');};
// Trap actual effect boundaries before production modules capture their imports.
mock.module('node:child_process',{namedExports:{...childProcess,spawn:forbidden,execFile:forbidden,execFileSync:forbidden,spawnSync:forbidden}});
mock.module(new URL('./modelProvider.js',import.meta.url).href,{namedExports:{localMlxProvider:{id:'local-mlx',status:forbidden,generateCaller:forbidden,countCallerTokens:forbidden},createModelProvider:forbidden,verifyCallerWire:forbidden,ModelProviderError:class extends Error{}}});
const observation=await import('./codingWorkspaceRecoveryObservation.js');
mock.module(new URL('./codingWorkspaceRecoveryObservation.js',import.meta.url).href,{namedExports:{...observation,observeWorkspaceIdentities:forbidden,initializeWorkspaceRecoveryObserver:forbidden,workspaceRecoveryProducer:forbidden,workspaceRecoverySlot:forbidden}});
const {productFixture}=await import('./codingProductFixture.js');
const {createProductRead}=await import('./codingProductRead.js');
const {createProductReadRoute}=await import('./routes/codingProduct.js');
import type {RouteContext} from './routes/types.js';
test('all nine real GET projections leave bytes and inventory unchanged with effect APIs trapped',async()=>{
 const f=await productFixture(true),storePaths=['coding/store.json','permissions/store.json','agent-sessions/store.json'],before=await Promise.all(storePaths.map(p=>fs.readFile(f.root+'/'+p))),names=await fs.readdir(f.root,{recursive:true});
 const traps=['writeFile','mkdir','rename','rm','unlink','appendFile','copyFile','cp','chmod'] as const;for(const name of traps)mock.method(fs,name,forbidden);
 const route=createProductReadRoute(createProductRead(),async()=>f.root);
 const urls=['/coding/product/workspaces','/coding/product/threads?workspaceId='+f.ids.ws,'/coding/product/executions?threadId='+f.ids.thread,...['execution','activity','evidence','writes','checks'].map(p=>'/coding/product/'+p+'?executionId='+f.ids.execution),'/permissions/coding?workspaceId='+f.ids.ws];
 try{for(const path of urls){let reply:any;const headers:Record<string,string>={};const ctx={req:{method:'GET',headers:{'x-zeroos-session':'owner'}},res:{setHeader:(k:string,v:string)=>headers[k]=v},url:new URL('http://fixture'+path),sessionSecret:'owner',sendJson:(_r:unknown,status:number,body:unknown)=>reply={status,body},readJson:forbidden,streamUpload:forbidden} as unknown as RouteContext;assert.equal(await route(ctx),true);assert.equal(reply.status,200,path+': '+JSON.stringify(reply.body));assert.equal(headers['Cache-Control'],'no-store');}}
 finally{for(const name of traps)(fs[name] as unknown as {mock:{restore:()=>void}}).mock.restore();}
 assert.equal(effects,0);assert.deepEqual(await Promise.all(storePaths.map(p=>fs.readFile(f.root+'/'+p))),before);assert.deepEqual(await fs.readdir(f.root,{recursive:true}),names);
});
