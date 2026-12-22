/** Audit R2-3: the incident doc's read-only torn-marker diagnosis prints booleans only, even when personal/ or a record
 *  is unreadable or malformed (no traceback, so no data-root path). Runs the exact script from the doc with python3
 *  against synthetic temp roots. Routine-safe: disposable temp roots, a local python3 child, no network. */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const doc=fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)),'..','docs/incidents/ongoing/ZEROOS-NORMAL-TELEMETRY-ADMISSION-01.md'),'utf8');
const start=doc.indexOf(`python3 - "$DATA_ROOT" <<'PY'\n`),script=doc.slice(doc.indexOf('\n',start)+1,doc.indexOf('\nPY\n',start)+1);
const PARTITION='0b7c5e8a-1d2f-4a6b-9c3d-2e4f6a8b0c1d',PERSON='person_'+'a'.repeat(32);
function root(t:test.TestContext){
  const r=fs.mkdtempSync(path.join(os.tmpdir(),'zeroos-diag-synthetic-'));
  t.after(()=>{
    for(const directory of [r,path.join(r,'personal')]){
      try { fs.chmodSync(directory,0o700); }
      catch { continue; }
    }
    fs.rmSync(r,{recursive:true,force:true});
  });
  fs.mkdirSync(path.join(r,'identity'));fs.mkdirSync(path.join(r,'personal',PARTITION),{recursive:true});
  fs.writeFileSync(path.join(r,'identity','store.json'),JSON.stringify({storeId:'s1',accounts:[{id:PERSON,partitionId:PARTITION}]}));
  fs.writeFileSync(path.join(r,'content-layout.json'),JSON.stringify({storeId:'s1',partitions:[{principal:PERSON,partitionId:PARTITION}]}));
  fs.writeFileSync(path.join(r,'.zeroos-layout-incomplete.json'),'{"torn');
  return r;
}
function run(r:string){
  const out=spawnSync('python3',['-',r],{input:script,encoding:'utf8'});
  assert.equal(out.status,0,'exit 0');assert.equal(out.stderr,'','nothing on stderr (no traceback)');
  assert.ok(!out.stdout.includes(r)&&!out.stdout.includes(PARTITION)&&!out.stdout.includes(PERSON),'no path or id printed');
  const lines=out.stdout.trim().split('\n');
  for(const l of lines)assert.match(l,/^[^:]+: (True|False)$/,l);
  return Object.fromEntries(lines.map(l=>{const i=l.lastIndexOf(': ');return [l.slice(0,i),l.slice(i+2)];}));
}
test('R2-3: the diagnosis on a consistent root with a torn marker reports every check True',t=>{
  assert.ok(script.includes('import json')&&script.length>200,'script extracted from the doc');
  const v=run(root(t));
  assert.deepEqual(v,{'store readable':'True','descriptor readable':'True','personal/ readable':'True','accounts == descriptor (principal, partitionId)':'True',
    'personal/ folder names == descriptor partitionIds':'True','storeId agrees':'True','marker present':'True','marker torn (present and does not parse)':'True'});
});
test('R2-3: an unreadable personal/ prints False, not a traceback with the data-root path',t=>{
  if(process.getuid?.()===0){t.skip('root ignores directory permissions');return;}
  const r=root(t);fs.chmodSync(path.join(r,'personal'),0);
  const v=run(r);
  assert.equal(v['personal/ readable'],'False');assert.equal(v['personal/ folder names == descriptor partitionIds'],'False');
  assert.equal(v['store readable'],'True');
});
test('R2-3: unreadable or malformed records print False only',t=>{
  const r=root(t);
  fs.writeFileSync(path.join(r,'content-layout.json'),JSON.stringify({partitions:'not-a-list'}));
  fs.writeFileSync(path.join(r,'identity','store.json'),JSON.stringify({accounts:[7,null]}));
  let v=run(r);
  assert.equal(v['accounts == descriptor (principal, partitionId)'],'False');assert.equal(v['personal/ folder names == descriptor partitionIds'],'False');
  fs.rmSync(path.join(r,'identity','store.json'));fs.mkdirSync(path.join(r,'identity','store.json'));
  v=run(r);assert.equal(v['store readable'],'False');assert.equal(v['storeId agrees'],'False');
  fs.rmSync(path.join(r,'.zeroos-layout-incomplete.json'));
  v=run(r);assert.equal(v['marker present'],'False');assert.equal(v['marker torn (present and does not parse)'],'False');
});
