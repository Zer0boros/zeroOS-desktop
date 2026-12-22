import test from 'node:test';
import assert from 'node:assert/strict';
import type {RouteContext} from './routes/types.js';
import {handle as coding} from './routes/coding.js';
import {handle as permissions} from './routes/permissions.js';

export const productPaths=['workspaces','threads','executions','execution','activity','evidence','writes','checks'];
export async function productRequest(path:string,headers:Record<string,string>={},method='GET'){
 const replies:Array<{status:number;body:any}>=[];
 const context={req:{method,headers},res:{setHeader:()=>{}},url:new URL('http://fixture'+path),sessionSecret:'synthetic-owner',sendJson:(_res:unknown,status:number,body:unknown)=>replies.push({status,body}),readJson:async()=>{throw new Error('GET attempted body acquisition');},streamUpload:async()=>{throw new Error('GET attempted upload');}} as unknown as RouteContext;
 const handled=await (path.startsWith('/permissions')?permissions:coding)(context);
 return {handled,...replies[0]};
}
for(const path of [...productPaths.map(p=>'/coding/product/'+p),'/permissions/coding'])test('product route '+path+' authenticates before resolving state',async()=>{
 for(const headers of [{},{'x-zeroos-session':'wrong'}] as Record<string,string>[]){
  const result=await productRequest(path,headers);
  assert.equal(result.handled,true,'exact product GET must be handled');
  assert.equal(result.status,401);
  assert.equal(result.body.code,'AUTHORITY_DENIED');
  assert.equal(result.body.ok,false);
 }
});
test('product routes reject malformed forms without forwarding errors',async()=>{
 for(const path of ['/coding/product/workspaces?unknown=secret','/coding/product/workspaces?limit=1&limit=2','/coding/product/threads?workspaceId=not-an-id','/coding/product/evidence?executionId=not-an-id','/permissions/coding?workspaceId=x','/coding/product/workspaces?cursor='+'x'.repeat(1025)]){
  const r=await productRequest(path,{'x-zeroos-session':'synthetic-owner'});assert.equal(r.status,400);assert.equal(r.body.code,'INVALID_REQUEST');assert.doesNotMatch(JSON.stringify(r.body),/secret|not-an-id/);
 }
});
test('product GET handlers do not acquire mutation verbs or subpaths',async()=>{
 assert.equal((await productRequest('/coding/product/workspaces',{},'PATCH')).handled,false);
 assert.equal((await productRequest('/coding/product/workspaces/private')).handled,false);
});
