import assert from 'node:assert/strict';import test from 'node:test';import {ProjectClient} from '../src/zer0/api/projectClient';
test('Project edit uses PATCH with revision; organization commands and uncertain responses are never replayed',async()=>{
 const calls:{url:string;init:RequestInit}[]=[];const client=new ProjectClient(async(url,init)=>{calls.push({url:String(url),init:init!});throw new TypeError('Lost response');});
 const edit=(client as any).update;assert.equal(typeof edit,'function');await assert.rejects(edit.call(client,'p','Name','Note',3));assert.equal(calls.length,1);assert.equal(calls[0].init.method,'PATCH');assert.equal(JSON.parse(String(calls[0].init.body)).expectedRevision,3);
});
test('archive member submission sends exact access, membership and fresh revision',async()=>{
 let body:any;const client=new ProjectClient(async(url,init)=>{body=JSON.parse(String(init?.body));return new Response(JSON.stringify({ok:true,data:{workspace:{revision:3}}}));});
 const transition=(client as any).transition;assert.equal(typeof transition,'function');await transition.call(client,{access:'advanced',id:'c',projectId:'p'},'archived',2);assert.deepEqual(body,{access:'advanced',conversationId:'c',expectedProjectId:'p',expectedRevision:2});
});
