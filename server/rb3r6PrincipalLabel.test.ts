// rb3-r6 v3 (Auditor pre-check t9-r6pre N1): GET /permissions/status keeps the raw principal for code that compares it and
// adds principalLabel, the only principal text a screen may show. No other status string carries the internal id.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {mock,test} from 'node:test';
const root=await fs.mkdtemp(path.join(os.tmpdir(),'rb3r6-principal-label-'));
mock.module(new URL('./config.ts',import.meta.url).href,{namedExports:{readConfig:async()=>({dataRoot:root})}});
const pe=await import('./permissions.js');
const strings=(v:unknown,at:string[]=[],out:Array<[string,string]>=[]):Array<[string,string]>=>{
 if(typeof v==='string')out.push([at.join('.'),v]);else if(v&&typeof v==='object')for(const [k,x] of Object.entries(v))strings(x,[...at,k],out);return out;};
test('permissions status: raw principal unchanged, principalLabel is "Mac admin", no other string names the internal id',async()=>{
 try{
  for(const s of [await pe.status(),await pe.statusAtRoot(root)]){
   assert.equal(s.principal,'local-owner','the internal id stays byte for byte for comparisons');
   assert.equal(s.principalLabel,'Admin');assert.equal(pe.PRINCIPAL_LABEL,'Mac admin');
   assert.deepEqual(strings(s).filter(([k,v])=>k!=='principal'&&v.includes('local-owner')),[],'display-capable status strings');
   assert.doesNotMatch(s.principalLabel,/owner/i);
  }
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
