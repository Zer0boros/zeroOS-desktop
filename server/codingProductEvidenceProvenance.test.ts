import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {productFixture} from './codingProductFixture.js';
import {callerFixture} from './codingCallerFixture.js';
import {callerHash} from './callerContracts.js';
import {createProductRead} from './codingProductRead.js';
import {parseProductQuery} from './codingProductForms.js';
import {parseAgentSessionStore} from './agentSessionContracts.js';
const read=createProductRead({profiles:async()=>[]});
async function fixture(count:number,selected=false){
 const f=await productFixture(),own=await f.evidence('unchanged bytes'),prior=[];const sessions=[];
 for(let i=0;i<count;i++){
  const row=await f.evidence('unchanged bytes'),p=callerFixture(f.root);const max={...p.maximum,workspaceId:f.ids.ws,grants:[{source:'caller' as const,grant:f.grant}]};p.execution.threadId=f.ids.thread;p.execution.frozenAuthorityRef={owner:'runtime',id:p.session.id,sha256:callerHash(max)};p.session.origin.threadId=f.ids.thread;p.session.origin.workspaceId=f.ids.ws;p.session.envelope.capabilities[0].maximum=max;
  p.coding.threads[0].turns[0].idempotencyId='prior-'+i;f.c.threads[0].turns.unshift(p.coding.threads[0].turns[0]);f.c.caller.executions.unshift(p.execution);f.c.reservations.push({...p.coding.reservations[0],workspaceId:f.ids.ws});f.c.recoverySlots.push(p.coding.recoverySlots[0]);row.turnId=p.ids.turn;p.execution.evidenceRefs=[{owner:'coding',id:row.id,sha256:callerHash(row)}];prior.push(row);sessions.push(p.session);
 }
 f.execution.evidenceRefs=[{owner:'coding',id:own.id,sha256:callerHash(own)}];await f.generation(selected?prior[0].contentRefs:[]);await f.generation(own.contentRefs,'FINAL');await f.save();
 const runtime=JSON.parse(await fs.readFile(f.root+'/agent-sessions/store.json','utf8'));runtime.sessions.push(...sessions);runtime.revision+=sessions.reduce((n,s)=>n+s.revision,0);parseAgentSessionStore(runtime);await fs.writeFile(f.root+'/agent-sessions/store.json',JSON.stringify(runtime));
 return{...f,own,prior};
}
async function query(f:Awaited<ReturnType<typeof fixture>>,id?:string){return read(f.root,'evidence',parseProductQuery('evidence',new URLSearchParams({executionId:f.ids.execution,...(id?{evidenceId:id}:{})}))) as Promise<any>;}
async function hashes(root:string){return Promise.all(['coding','permissions','agent-sessions'].map(async p=>callerHash(await fs.readFile(root+'/'+p+'/store.json','utf8'))));}
for(const count of [0,1,2])test(`own READ with ${count} identical historical reads: no selected prior, list/detail stay available`,async()=>{const f=await fixture(count),before=await hashes(f.root);const result=await query(f);assert.deepEqual(result.items.map((r:any)=>r.id),[f.own.id]);assert.equal((await query(f,f.own.id)).content.text,'unchanged bytes');for(const row of f.prior)await assert.rejects(query(f,row.id),/NOT_FOUND/);assert.deepEqual(await hashes(f.root),before);console.log(JSON.stringify({case:'own-'+count,before,after:await hashes(f.root)}));});
test('generation1 explicitly selected unique prior is attributed, later own bytes remain own',async()=>{const f=await fixture(1,true);assert.deepEqual(new Set((await query(f)).items.map((r:any)=>r.id)),new Set([f.own.id,f.prior[0].id]));assert.equal((await query(f,f.prior[0].id)).id,f.prior[0].id);});
test('selected prior content shared by two historical rows is omitted locally, own list/detail survive',async()=>{const f=await fixture(2,true),before=await hashes(f.root);assert.deepEqual((await query(f)).items.map((r:any)=>r.id),[f.own.id]);assert.equal((await query(f,f.own.id)).id,f.own.id);for(const row of f.prior)await assert.rejects(query(f,row.id),/NOT_FOUND/);assert.deepEqual(await hashes(f.root),before);});
