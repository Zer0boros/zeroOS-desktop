import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

// RB3 phone (the lead's call, AppArchitect, 21:57 CET): the Recovery and Logs views show the log folder the server reports
// (the bound <home>/<identity.workspace>/.zeroos on schema-3) or "not set up yet"; never the fixed "~/.zeroos" fallback.
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const BOUND='/synthetic-home/zeroos-qualification/.zeroos';

test('label: a reported absolute path is shown; anything else is "not set up yet", never ~/.zeroos',async()=>{
 const {logLocationLabel,LOG_LOCATION_NOT_SET_UP}=await import('../src/lib/zeroos/logLocation.ts');
 assert.equal(LOG_LOCATION_NOT_SET_UP,'not set up yet');
 assert.equal(logLocationLabel(`${BOUND}/recovery.log`),`${BOUND}/recovery.log`);
 for(const v of [undefined,null,'','  ','~/.zeroos/recovery.log','~/.zeroos','.zeroos/recovery.log','/',' /x',{},42])
  assert.equal(logLocationLabel(v),'not set up yet',`unknown location ${JSON.stringify(v)} is neutral`);
});

test('Logs view source: remembers the bound folder from a Supervisor status read; an unreported or ~ path never replaces it',async()=>{
 const {knownLogLocation,rememberLogLocations}=await import('../src/lib/zeroos/logLocation.ts');
 assert.equal(knownLogLocation('recoveryLogPath'),'not set up yet','before any status read: neutral');
 assert.equal(knownLogLocation('lifecycleAuditPath'),'not set up yet');
 const prior=globalThis.fetch;
 globalThis.fetch=(async(input:unknown)=>{
  assert.equal(new URL(String(input)).pathname,'/lifecycle/status');
  return Response.json({lifecycle:'ready',recoveryLogPath:`${BOUND}/recovery.log`,lifecycleAuditPath:`${BOUND}/lifecycle-audit.log`});
 }) as typeof fetch;
 try{
  const {getSupervisorStatus}=await import('../src/lib/zeroos/lifecycleApi.ts');
  const s=await getSupervisorStatus();
  assert.equal(s.recoveryLogPath,`${BOUND}/recovery.log`,'the status itself is returned unchanged');
 }finally{globalThis.fetch=prior;}
 assert.equal(knownLogLocation('recoveryLogPath'),`${BOUND}/recovery.log`);
 assert.equal(knownLogLocation('lifecycleAuditPath'),`${BOUND}/lifecycle-audit.log`);
 rememberLogLocations({recoveryLogPath:'~/.zeroos/recovery.log',lifecycleAuditPath:''});
 rememberLogLocations(null);
 assert.equal(knownLogLocation('recoveryLogPath'),`${BOUND}/recovery.log`,'a ~ guess never replaces the bound folder');
 assert.equal(knownLogLocation('lifecycleAuditPath'),`${BOUND}/lifecycle-audit.log`);
});

async function sources(dir:string):Promise<string[]>{
 const out:string[]=[];
 for(const e of await fs.readdir(dir,{withFileTypes:true})){
  if(e.name==='node_modules'||e.name.startsWith('.'))continue;
  const p=path.join(dir,e.name);
  if(e.isDirectory())out.push(...await sources(p));else if(/\.(ts|tsx|js|jsx|html)$/.test(e.name))out.push(p);
 }
 return out;
}

test('R20 guard: no product UI source shows the removed "~/.zeroos" display fallback; both views use the reported location',async()=>{
 const roots=['src','personal','index.html','zer0.html'].map(r=>path.join(repo,r));
 const hits:string[]=[];
 for(const root of roots){
  const exists=await fs.stat(root).then(()=>true,()=>false);if(!exists)continue;
  const files=(await fs.stat(root)).isDirectory()?await sources(root):[root];
  for(const f of files)if((await fs.readFile(f,'utf8')).includes('~/.zeroos'))hits.push(path.relative(repo,f));
 }
 assert.deepEqual(hits,[],'the fixed ~/.zeroos label is gone from UI sources');
 const recovery=await fs.readFile(path.join(repo,'src/components/zeroos/system/Recovery.tsx'),'utf8');
 const logs=await fs.readFile(path.join(repo,'src/components/zeroos/system/Logs.tsx'),'utf8');
 assert.match(recovery,/\{status \? logLocationLabel\(status\.recoveryLogPath\) : "Recovery log status unavailable"\}/,'reported status owns the path; an unavailable status must not invent a location');
 assert.match(logs,/knownLogLocation\("lifecycleAuditPath"\)/);
 assert.match(logs,/knownLogLocation\("recoveryLogPath"\)/);
 const helper=await fs.readFile(path.join(repo,'src/lib/zeroos/logLocation.ts'),'utf8');
 assert.doesNotMatch(helper,/Studio/,'plain wording, no "Studio" in product text');
});
