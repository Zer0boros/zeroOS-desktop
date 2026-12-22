import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
let calls=0,fail=false;
mock.module(new URL('./biovault.ts',import.meta.url).href,{namedExports:{bioVault:{legacyInventory:async()=>{calls++;if(fail)throw new Error('/PRIVATE/owner CONTENT');return {canonical:'absent',items:[]};}}}});
mock.module(new URL('./appleHealth.ts',import.meta.url).href,{namedExports:{appleHealth:{}}});
mock.module(new URL('./modelProvider.ts',import.meta.url).href,{namedExports:{localMlxProvider:{}}});
mock.module(new URL('./supervisor.ts',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true}});
const {handle}=await import('./routes/biovault.js');
async function request(method:string,pathname:string){let code=0,body:unknown;await handle({req:{method,headers:{'content-type':'application/json'}} as IncomingMessage,res:{} as ServerResponse,url:new URL(pathname,'http://localhost'),sessionSecret:'synthetic',sendJson:(_r,c,b)=>{code=c;body=b;},readJson:async()=>({}),streamUpload:async()=>0});return {code,body};}
test('inventory route exposes only explicit GET observation',async()=>{const before=calls;assert.deepEqual(await request('GET','/biovault/legacy-inventory'),{code:200,body:{canonical:'absent',items:[]}});assert.equal(calls,before+1);});
test('inventory route failure has no filesystem path or contents',async()=>{fail=true;const result=await request('GET','/biovault/legacy-inventory');fail=false;assert.equal(result.code,409);assert.doesNotMatch(JSON.stringify(result),/PRIVATE|CONTENT/);});
test('no legacy deletion or POST inventory action is registered',async()=>{const before=calls;assert.equal((await request('POST','/biovault/legacy-inventory')).code,404);assert.equal((await request('DELETE','/biovault/legacy-cleanup')).code,404);assert.equal(calls,before);});
