// W61 contract layer (RED until A lands shared/contracts/associatedDomains.ts and the profile slot). See w61Aasa.fixture.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {parsePrivateConnection} from '../shared/contracts/privateConnection.js';
import {parseSelectedConfiguration} from '../shared/contracts/privateConnection.js';
import {DUMMY,DUMMY_SHA,AASA,NEGATIVES,cases,contract,dummyApps,dummyBytes,evaluate,negative,parseSlot,profileInput,sha,slotAccepted,storedProfile,STORE} from './w61Aasa.fixture.js';

test('W61 fixture sanity: copied fixtures are the c09 bytes and the evaluator agrees with them (green control)',()=>{
 assert.equal(sha(dummyBytes),DUMMY_SHA);assert.equal(dummyBytes.length,61);assert.equal(evaluate(dummyBytes),'ok');
 assert.deepEqual(cases.configuredAppIds,[DUMMY]);assert.equal(cases.path,AASA);assert.equal(cases.positive.response.bodySha256,DUMMY_SHA);
 assert.deepEqual(Object.keys(NEGATIVES).sort(),readdirSync(new URL('./fixtures/w61/negative/',import.meta.url)).sort(),'13 negative bodies, all mapped');
 for(const [name,layer] of Object.entries(NEGATIVES))assert.equal(evaluate(negative(name)),layer,name);
});

test('W61 D3/D1 contract: AASA_PATH, limits and aasaBody(dummy) equal aasa-dummy.json byte for byte',async()=>{
 const m=await contract();
 assert.equal(m.AASA_PATH,AASA);assert.equal(m.AASA_MAX_APPS,8);assert.equal(m.AASA_MAX_BYTES,131072);
 const apps=m.parseAssociatedApps({webcredentials:[DUMMY]});
 assert.deepEqual(apps,dummyApps());assert.ok(Object.isFrozen(apps)&&Object.isFrozen(apps.webcredentials),'frozen copy');
 const body=m.aasaBody(apps);
 assert.equal(sha(Buffer.from(body,'utf8')),DUMMY_SHA);assert.equal(evaluate(Buffer.from(body,'utf8')),'ok');
 assert.deepEqual(Object.keys(JSON.parse(body)),['webcredentials'],'no applinks, no appclips');
});

test('W61 D3 contract: aasaBody re-validates and never renders an empty, partial or foreign body',async()=>{
 const m=await contract();
 for(const bad of [{webcredentials:[]},{webcredentials:[DUMMY,DUMMY]},{webcredentials:['DUMMYTEAM0.*']},{webcredentials:[DUMMY],applinks:{}}] as unknown[])
  assert.throws(()=>m.aasaBody(bad as never),JSON.stringify(bad));
});

test('W61 T16 contract: every configMustRefuse case is refused by parseAssociatedApps (fail closed)',async()=>{
 const m=await contract();
 assert.doesNotThrow(()=>m.parseAssociatedApps({webcredentials:[DUMMY]}),'control: the dummy is accepted');
 const nine=Array.from({length:9},(_,i)=>`${DUMMY}${i+1}`);
 assert.doesNotThrow(()=>m.parseAssociatedApps({webcredentials:nine.slice(0,8)}),'control: 8 derived ids are accepted');
 const long=`${DUMMY}.${'x'.repeat(160)}`;
 const values:Record<string,unknown>={
  'C-EMPTY':{webcredentials:[]},'C-SHORT-TEAMID':{webcredentials:['TEAMID.bundle']},'C-WILDCARD':{webcredentials:['DUMMYTEAM0.*']},
  'C-DUPLICATE':{webcredentials:[DUMMY,DUMMY]},'C-NON-STRING':{webcredentials:[42]},'C-TOO-MANY':{webcredentials:nine},
  'C-APPLINKS':{webcredentials:[DUMMY],applinks:[DUMMY]},'C-UNKNOWN-KEY':{webcredentials:[DUMMY],comment:'x'},
  'C-NOT-ARRAY':{webcredentials:DUMMY},'C-TOO-LONG':{webcredentials:[long]}};
 const ids=cases.configMustRefuse.map(c=>c.id).filter(id=>id!=='C-PROPOSAL-CARRIES-SLOT');
 assert.deepEqual(ids.sort(),Object.keys(values).sort(),'every fixture case has a value');
 for(const id of ids)assert.throws(()=>m.parseAssociatedApps(values[id]),id);
 for(const v of [undefined,null,[],'x',{},{webcredentials:[DUMMY],apps:[DUMMY]}])assert.throws(()=>m.parseAssociatedApps(v),String(JSON.stringify(v)));
});

/** The config value that would be needed to serve a given body: apps lifted out of webcredentials, every other key kept. */
function bodyAsConfig(bytes:Buffer):unknown{
 let v:unknown;try{v=JSON.parse(bytes.toString('utf8'));}catch{return bytes.toString('utf8');}
 if(!v||typeof v!=='object'||Array.isArray(v))return v;
 const {webcredentials,...rest}=v as Record<string,unknown>;
 if(!webcredentials||typeof webcredentials!=='object')return rest;
 const {apps,...inner}=webcredentials as Record<string,unknown>;
 return {webcredentials:apps,...rest,...inner};
}

test('W61 negatives contract: parseAssociatedApps refuses the 10 shape-invalid bodies; the 3 set mismatches never equal the dummy body',async()=>{
 const m=await contract();
 const body=m.aasaBody(m.parseAssociatedApps({webcredentials:[DUMMY]}));
 assert.deepEqual(m.parseAssociatedApps(bodyAsConfig(dummyBytes)),dummyApps(),'control: the dummy body maps to an accepted config');
 for(const [name,layer] of Object.entries(NEGATIVES)){
  const bytes=negative(name);
  assert.notEqual(bytes.toString('utf8'),body,`${name} differs from the served dummy body`);
  if(layer==='set-mismatch')continue;
  const wc=bodyAsConfig(bytes);
  assert.throws(()=>m.parseAssociatedApps(wc),`${name} (${layer}) refused as config`);
 }
});

test('W61 OQ-5 slot: the stored host profile carries a typed associatedApps slot',async()=>{
 const p=await slotAccepted();
 assert.equal(p.storeId,STORE);
 const sel=parseSelectedConfiguration({dataRoot:'/srv/zeroos',layoutVersion:2,privateConnection:storedProfile({webcredentials:[DUMMY]})});
 assert.deepEqual((sel.privateConnection as {associatedApps?:unknown}).associatedApps,{webcredentials:[DUMMY]},'selected configuration passes the slot through');
});

test('W61 OQ-5 slot: invalid slot values refuse the whole stored profile (fail closed)',async()=>{
 await slotAccepted();
 for(const bad of [{webcredentials:[]},{webcredentials:['TEAMID.bundle']},{webcredentials:[DUMMY,DUMMY]},{webcredentials:[DUMMY],applinks:[DUMMY]},{webcredentials:DUMMY},null,[DUMMY]])
  assert.throws(()=>parseSlot(bad),JSON.stringify(bad));
});

test('W61 OQ-5 slot: a host-UI proposal (stored=false) can never carry the slot (C-PROPOSAL-CARRIES-SLOT)',async()=>{
 await slotAccepted();
 assert.doesNotThrow(()=>parsePrivateConnection(profileInput('https://zeroos.home.arpa:8443','zeroos.home.arpa'),false),'control');
 assert.throws(()=>parsePrivateConnection({...profileInput('https://zeroos.home.arpa:8443','zeroos.home.arpa'),associatedApps:{webcredentials:[DUMMY]}},false));
});

test('W61 T20 pin: DUMMYTEAM0 appears in no non-test source file (green before and after)',()=>{
 const hits:string[]=[];
 const walk=(dir:URL,rel:string)=>{for(const n of readdirSync(dir)){if(n==='node_modules'||n==='fixtures'||n.startsWith('.'))continue;const u=new URL(n,dir);const r=rel+n;
  if(statSync(u).isDirectory())walk(new URL(n+'/',dir),r+'/');else if(/\.(ts|tsx|js|mjs|json)$/.test(n)&&!/\.test\.ts$|\.fixture\.ts$/.test(n)&&readFileSync(u,'utf8').includes('DUMMYTEAM0'))hits.push(r);}};
 for(const d of ['server','shared','client','src'])try{walk(new URL(`../${d}/`,import.meta.url),`${d}/`);}catch(e){if((e as {code?:string}).code!=='ENOENT')throw e;}
 assert.deepEqual(hits,[]);
});
