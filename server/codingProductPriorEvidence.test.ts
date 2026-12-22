import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {productFixture,productId} from './codingProductFixture.js';
import {callerFixture} from './codingCallerFixture.js';
import {callerHash} from './callerContracts.js';
import {createProductRead} from './codingProductRead.js';
import {parseProductQuery} from './codingProductForms.js';
import {parseAgentSessionStore} from './agentSessionContracts.js';
async function priorFixture(){
 const f=await productFixture(),ev=await f.evidence('prior retained page'),g=await f.generation(ev.contentRefs,'FINAL');await f.save();
 const previous=callerFixture(f.root),max={...previous.maximum,workspaceId:f.ids.ws,grants:[{source:'caller' as const,grant:f.grant}]};previous.execution.threadId=f.ids.thread;previous.execution.frozenAuthorityRef={owner:'runtime',id:previous.session.id,sha256:callerHash(max)};previous.session.origin.threadId=f.ids.thread;previous.session.origin.workspaceId=f.ids.ws;previous.session.envelope.capabilities[0].maximum=max;
 const priorTurn=previous.coding.threads[0].turns[0];priorTurn.idempotencyId="prior-turn";f.c.threads[0].turns.unshift(priorTurn);f.c.caller.executions.unshift(previous.execution);f.c.reservations.push({...previous.coding.reservations[0],workspaceId:f.ids.ws});f.c.recoverySlots.push(previous.coding.recoverySlots[0]);ev.turnId=previous.ids.turn;f.execution.evidenceRefs=[];previous.execution.evidenceRefs.push({owner:'coding',id:ev.id,sha256:callerHash(ev)});
 await f.save();const rt=JSON.parse(await fs.readFile(f.root+'/agent-sessions/store.json','utf8'));rt.sessions.push(previous.session);rt.revision++;parseAgentSessionStore(rt);await fs.writeFile(f.root+'/agent-sessions/store.json',JSON.stringify(rt));return {...f,ev,g};
}
const read=createProductRead({profiles:async()=>[]});const query=(f:any)=>parseProductQuery('evidence',new URLSearchParams({executionId:f.ids.execution,evidenceId:f.ev.id}));
test('prior evidence is displayed only through its exact validated Runtime recipe references',async()=>{const f=await priorFixture();const p:any=await read(f.root,'evidence',query(f));assert.equal(p.id,f.ev.id);assert.equal(p.content.text,'prior retained page');assert.doesNotMatch(JSON.stringify(p),/recipe|orderedRefs|token|scopeRef/);});
test('unreferenced prior evidence and tampered recipe cannot authorize a detail lookup',async()=>{const f=await priorFixture(),ref=f.session.generations[0].recipeRef;await fs.writeFile(f.root+'/coding/tasks/workspace-artifacts/'+ref.sha256,'tampered');await assert.rejects(read(f.root,'evidence',query(f)),/SOURCE_UNAVAILABLE/);});
test('identical retained content from two prior source rows is an ambiguous linkage',async()=>{const f=await priorFixture(),other=structuredClone(f.ev);other.id=productId('ev');other.source.relative='src/other.ts';f.c.caller.evidence.push(other);const e=f.c.caller.executions.find((e:any)=>e.turnId===other.turnId);e.evidenceRefs.push({owner:'coding',id:other.id,sha256:callerHash(other)});const rt=await fs.readFile(f.root+'/agent-sessions/store.json');await f.save();await fs.writeFile(f.root+'/agent-sessions/store.json',rt);await assert.rejects(read(f.root,'evidence',query(f)),/NOT_FOUND/);const list:any=await read(f.root,'evidence',parseProductQuery('evidence',new URLSearchParams({executionId:f.ids.execution})));assert.deepEqual(list.items,[]);});
