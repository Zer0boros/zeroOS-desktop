import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LegacyInventory, LegacyInventoryResults } from '../src/components/zeroos/biovault/LegacyInventory';
import { loadLegacyInventory } from '../src/lib/zeroos/bioVaultApi';
import type { BioVaultLegacyInventory } from '../shared/contracts/bioVaultLegacy';
test('review is explicit and labelled, with no deletion action',()=>{
 const html=renderToStaticMarkup(createElement(LegacyInventory));assert.match(html,/Review legacy files/);assert.doesNotMatch(html,/>Delete<|force.delete/i);
});
test('results separate canonical, pending, manual and unsafe, without rendering extra contents',()=>{
 const result:BioVaultLegacyInventory={canonical:'available',items:['active','pending','manual','unsafe'].map((category,i)=>({name:`item-${i}`,bytes:12,category:category as 'active',reason:'Preserved.',deletionAvailable:false,...{content:'SECRET CONTENT',path:'/private/owner'}}))};
 const html=renderToStaticMarkup(createElement(LegacyInventoryResults,{result}));
 for(const label of ['Active / canonical','Phase-1 pending / recovery','Ambiguous / manual review','Unsafe / nonregular'])assert.ok(html.includes(label));
 assert.doesNotMatch(html,/SECRET CONTENT|private\/owner|>Delete</);assert.match(html,/Deletion unavailable/);
});
test('missing canonical authority does not describe the vault as empty or clean',()=>{
 const html=renderToStaticMarkup(createElement(LegacyInventoryResults,{result:{canonical:'unavailable',items:[]}}));assert.match(html,/Canonical document metadata is unavailable/);
});
test('inventory client performs exactly a read with credentials and no mutation body',async t=>{
 const result={canonical:'absent',items:[]};let calls=0;
 t.mock.method(globalThis,'fetch',async(url:unknown,init:RequestInit)=>{calls++;assert.equal(url,'http://127.0.0.1:8787/biovault/legacy-inventory');assert.equal(init.method,'GET');assert.equal(init.body,undefined);assert.equal(init.credentials,'include');assert.equal(init.cache,'no-store');return new Response(JSON.stringify(result));});
 assert.deepEqual(await loadLegacyInventory(),result);assert.equal(calls,1);
});
test('inventory failure rejects rather than reporting an empty successful inventory',async t=>{
 t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({error:'Unavailable'}),{status:409}));await assert.rejects(loadLegacyInventory(),/Unavailable/);
});
