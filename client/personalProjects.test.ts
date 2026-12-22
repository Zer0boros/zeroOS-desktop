import test from 'node:test';
import assert from 'node:assert/strict';
import {createContentBrowserScope} from '../src/lib/zeroos/contentBrowserScope.js';
import {createPersonalProjectsClient} from '../src/lib/zeroos/personalProjectsApi.js';
const identity={principal:'person_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' as const,storeId:'store',partitionId:'partition',epoch:1,accountRevision:1,sessionId:'session'};
test('Personal Project selection returns only its scoped conversations without Studio hydration',async()=>{
 const calls:string[]=[];const scope=createContentBrowserScope(identity,()=>true);
 const client=createPersonalProjectsClient(scope,async(input)=>{calls.push(String(input));return Response.json({ok:true,data:String(input).endsWith('/projects')?{projects:[{id:'p'}],revision:1}:{workspace:{access:'user',currentId:'other',conversations:[{id:'selected',projectId:'p'},{id:'other',projectId:'q'}]}}});});
 const result=await client.select('p');assert.equal(result.workspace.currentId,'');assert.deepEqual(result.workspace.conversations.map(c=>c.id),['selected']);assert.equal(calls.length,2);
 await assert.rejects(client.select('absent'));assert.equal(calls.length,3);
});
test('Project client refuses forged scopes and late selection after context ends',async()=>{
 assert.throws(()=>createPersonalProjectsClient({key:'forged',check:()=>{}}));let current=true,calls=0;
 const scope=createContentBrowserScope(identity,()=>current);
 const client=createPersonalProjectsClient(scope,async()=>{calls++;if(calls===1)return Response.json({ok:true,data:{projects:[{id:'p'}]}});current=false;return Response.json({ok:true,data:{workspace:{conversations:[]}}});});
 await assert.rejects(client.select('p'));assert.equal(calls,2);
});
