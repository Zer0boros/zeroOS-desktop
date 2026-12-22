import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createProductRead} from './codingProductRead.js';
import {parseProductQuery} from './codingProductForms.js';
import {parseCodingStore} from './codingAgent.js';
const read=createProductRead({profiles:async()=>[]});
async function restore(source:string){const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'nf-restored-')));for(const p of ['coding','permissions','agent-sessions'])await fs.cp(path.join(source,p),path.join(root,p),{recursive:true});return {root,code:parseCodingStore(JSON.parse(await fs.readFile(root+'/coding/store.json','utf8')))};}
test('relocated CHECK recovery history projects inertly with original Runtime source bytes',async()=>{
 const f=await restore(process.env.ZEROOS_DJOB_RECOVERY_HISTORY!);const before=await fs.readFile(f.root+'/agent-sessions/store.json');for(const e of f.code.caller!.executions){for(const route of ['execution','activity','writes','checks'] as const){const result:any=await read(f.root,route,parseProductQuery(route,new URLSearchParams({executionId:e.id})));if(route==='execution'){assert.equal(result.phase,e.phase);assert.equal(result.outcome,e.outcome);assert.equal(result.live,false);}if(route==='checks')for(const row of result.items){assert.equal(row.freshness,'unverified');assert.equal(row.runnable,false);}}}assert.deepEqual(await fs.readFile(f.root+'/agent-sessions/store.json'),before);
});
test('restored F3 isolation preserves inert integrity and overlapping admission block',async()=>{
 // Existing accepted Run48 fixture contains the actual source-bound Owner disposition.
 const source=process.env.ZEROOS_NF_ISOLATED_HISTORY;assert.ok(source,'Run48 F3 isolated canonical fixture required');const f=await restore(source),before=await fs.readFile(f.root+'/coding/store.json');const e=f.code.caller!.executions[0];const detail:any=await read(f.root,'execution',parseProductQuery('execution',new URLSearchParams({executionId:e.id})));assert.equal(detail.historyInert,true);assert.equal(detail.workspaceIsolated,true);assert.equal(detail.scopeBlocked,true);assert.equal(detail.phase,e.phase);assert.equal(detail.outcome,e.outcome);assert.notEqual(detail.outcome,'completed');assert.deepEqual(await fs.readFile(f.root+'/coding/store.json'),before);
});
