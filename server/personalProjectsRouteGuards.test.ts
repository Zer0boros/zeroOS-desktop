// Synthetic route-boundary unit tests: mock the already checked owner to isolate late route guards.
import test from 'node:test';
import assert from 'node:assert/strict';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {partitionFixture} from './contentPartition.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import type {RouteContext} from './routes/types.js';
let owner:{list:()=>Promise<unknown>;update:()=>Promise<unknown>};
test.mock.module('./personalProjects.js',{namedExports:{createPersonalProjects:()=>owner}});
const {handle}=await import('./routes/projects.js');

for(const phase of ['parse','get-delivery','patch-delivery'] as const)test(`Personal route independently checks ${phase}`,async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);let called=0,status=0,payload:unknown;
 const work=async()=>{called++;if(phase!=='parse')f.ticket.release();return {secret:'must not deliver'};};owner={list:work,update:work};
 const context={sessionSecret:"fixture",streamUpload:async()=>{throw Error("Upload forbidden");},contentScope:scope,req:{method:phase==='get-delivery'?'GET':'PATCH'} as IncomingMessage,res:{} as ServerResponse,url:new URL(phase==='get-delivery'?'/projects':'/projects/p','http://localhost'),readJson:async()=>{if(phase==='parse')f.ticket.release();return {name:'N',expectedRevision:0};},sendJson:(_res:unknown,code:number,value:unknown)=>{status=code;payload=value;}} as RouteContext;
 await handle(context);assert.equal(status,403,`Route ${phase} must refuse`);assert.equal(JSON.stringify(payload).includes('must not deliver'),false);
 assert.equal(called,phase==='parse'?0:1,'No owner effect after parsing revocation');
});
