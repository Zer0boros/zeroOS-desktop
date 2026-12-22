import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import type {RouteContext} from './routes/types.js';
import {handle as coding} from './routes/coding.js';
import {handle as permissions} from './routes/permissions.js';
export const actionPaths=['/coding/product/workspace-selection','/coding/product/workspaces','/coding/product/threads','/permissions/coding/grants','/permissions/coding/revoke-grant','/coding/product/stop','/coding/product/access-decision','/coding/product/recovery/check','/coding/product/recovery/confirm'];
export async function actionRequest(path:string,body:unknown,session:string|null='synthetic-owner',raw=false){const replies:any[]=[];const req=Readable.from([raw?String(body):JSON.stringify(body)]) as any;req.method='POST';req.headers={'content-type':'application/json',...(session?{'x-zeroos-session':session}:{})};const context={req,res:{setHeader:()=>{}},url:new URL('http://fixture'+path),sessionSecret:'synthetic-owner',sendJson:(_res:unknown,status:number,body:unknown)=>replies.push({status,body})} as unknown as RouteContext;const handled=await(path.startsWith('/permissions')?permissions:coding)(context);return{handled,...replies[0]};}
for(const path of actionPaths)test('action authenticates before owner '+path,async()=>{for(const session of [null,'foreign']){const r=await actionRequest(path,{},session);assert.equal(r.handled,true);assert.equal(r.status,401);assert.equal(r.body.code,'AUTHORITY_DENIED');}});
for(const path of actionPaths)test('closed action form '+path,async()=>{for(const body of [{}, {unexpected:'private'},'{}']){const r=await actionRequest(path,body);assert.equal(r.handled,true);assert.equal(r.status,400);assert.equal(r.body.code,'INVALID_REQUEST');assert.doesNotMatch(JSON.stringify(r.body),/private/);}const r=await actionRequest(path,'{"confirm":true,"confirm":false}',undefined,true);assert.equal(r.status,400);});
