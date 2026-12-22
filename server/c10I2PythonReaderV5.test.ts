// C10-I2 (PLAN 13f017e5 line 153): the Python Identity/connection readers accept a product-written schemaVersion 5
// store together with the published profile, and refuse a newer-format store. TEST ONLY.
// Second test (after the C09 picks): the same v5 store with the stored associatedApps slot (C09 W61) is accepted, and a
// malformed slot is refused by the Python twin (profile() and configuration()) exactly where the TypeScript stored-profile
// parser refuses it. binding() is a store-binding check only (storeId + enrolled authority) and does not re-validate the profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {privateListenerFixture} from './privateListener.fixture.js';
import {IDENTITY_STORE_FILE} from './identity.js';
import {IDENTITY_FORMAT_VERSION} from './identityFormat.js';
import {profileAuthority,parsePrivateConnection} from '../shared/contracts/privateConnection.js';

const BASE={version:1,origin:'https://alpha.example.test:8443',rpId:'alpha.example.test',bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}} as const;
type Outcome={ok:true;value:unknown}|{ok:false;error:string};
/** Runs each named reader call in python3 and reports accept/refuse per call (never throws). */
function python(root:string,calls:Record<string,string>):Record<string,Outcome>{
 const script=`import sys,json,pathlib
sys.path.insert(0,'scripts')
import private_connection as p
root=pathlib.Path(sys.argv[1]);store=json.loads((root/'identity'/'store.json').read_text());out={}
for name,expr in json.loads(sys.argv[2]).items():
    try:out[name]={'ok':True,'value':eval(expr,{'p':p,'root':root,'store':store,'json':json})}
    except Exception as e:out[name]={'ok':False,'error':str(e)}
print(json.dumps(out))`;
 return JSON.parse(execFileSync('/usr/bin/python3',['-B','-c',script,root,JSON.stringify(calls)],{encoding:'utf8'}).trim());
}

test('C10-I2 Python readers accept a product-written v5 store with its published profile and refuse a newer store',async t=>{
 const A=profileAuthority({...BASE,storeId:'00000000-0000-4000-8000-000000000000'});
 const f=await privateListenerFixture(t,{privateAuthority:A});await f.enroll();
 const file=path.join(f.root,'identity',IDENTITY_STORE_FILE),raw=await fs.readFile(file,'utf8'),disk=JSON.parse(raw);
 assert.equal(disk.schemaVersion,5,'the product wrote a v5 store (per-credential-handle enrollment)');assert.equal(IDENTITY_FORMAT_VERSION,13);
 const config={dataRoot:f.root,layoutVersion:2,privateConnection:{...BASE,storeId:disk.storeId}};
 const lit=(v:unknown)=>`json.loads(${JSON.stringify(JSON.stringify(v))})`;
 const calls={profile:`p.profile(${lit(config.privateConnection)}) is None or True`,
  configuration:`p.configuration(${lit(config)}) is None or True`,
  enrolled:'list(p.enrolled(store))',
  binding:`p.binding(${lit(config)},root) is None`};
 const v5=python(f.root,calls);
 for(const [name,o] of Object.entries(v5))assert.equal(o.ok,true,`v5 ${name}: ${JSON.stringify(o)}`);
 assert.deepEqual((v5.enrolled as {value:unknown}).value,[A.origin,A.rpId]);
 // A newer reader's format (V+1) of the same store: refused by enrolled() and so by binding().
 await fs.writeFile(file,JSON.stringify({...disk,schemaVersion:IDENTITY_FORMAT_VERSION+1}));
 const newer=python(f.root,{enrolled:calls.enrolled,binding:calls.binding});
 assert.deepEqual(newer.enrolled,{ok:false,error:'Invalid enrolled authority'},'newer format refused by enrolled()');
 assert.deepEqual(newer.binding,{ok:false,error:'Invalid enrolled authority'},'newer format refused by binding()');
 await fs.writeFile(file,raw);assert.equal(await fs.readFile(file,'utf8'),raw,'store restored');
});

test('C10-I2 Python readers accept a v5 store with the stored associatedApps slot and refuse a malformed slot like the TS parser',async t=>{
 const A=profileAuthority({...BASE,storeId:'00000000-0000-4000-8000-000000000000'});
 const f=await privateListenerFixture(t,{privateAuthority:A});await f.enroll();
 const file=path.join(f.root,'identity',IDENTITY_STORE_FILE),raw=await fs.readFile(file,'utf8'),disk=JSON.parse(raw);
 assert.equal(disk.schemaVersion,5,'the product wrote a v5 store');
 const lit=(v:unknown)=>`json.loads(${JSON.stringify(JSON.stringify(v))})`;
 const apps={webcredentials:['DUMMYTEAM0.local.zeroos.phone']};
 const withApps={...BASE,storeId:disk.storeId,associatedApps:apps},config={dataRoot:f.root,layoutVersion:2,privateConnection:withApps};
 const parsed=parsePrivateConnection(withApps,true);
 assert.deepEqual('associatedApps' in parsed?parsed.associatedApps:undefined,apps,'TS stored parser accepts the slot');
 const ok=python(f.root,{profile:`p.profile(${lit(withApps)})['associatedApps']`,configuration:`p.configuration(${lit(config)}) is None or True`,
  enrolled:'list(p.enrolled(store))',binding:`p.binding(${lit(config)},root) is None`});
 for(const [name,o] of Object.entries(ok))assert.equal(o.ok,true,`v5+associatedApps ${name}: ${JSON.stringify(o)}`);
 assert.deepEqual((ok.profile as {value:unknown}).value,apps,'profile() returns the slot unchanged');
 assert.deepEqual((ok.enrolled as {value:unknown}).value,[A.origin,A.rpId]);
 const malformed:unknown[]=[null,[],{},{webcredentials:[]},{webcredentials:'DUMMYTEAM0.local.zeroos.phone'},{webcredentials:['dummyteam0.local.zeroos.phone']},
  {webcredentials:['DUMMYTEAM0']},{webcredentials:['DUMMYTEAM0.local.zeroos.phone','DUMMYTEAM0.local.zeroos.phone']},{webcredentials:Array.from({length:9},(_,i)=>`DUMMYTEAM0.local.zeroos.phone${i}`)},
  {webcredentials:['DUMMYTEAM0.local.zeroos.phone'],applinks:{}},{webcredentials:[`DUMMYTEAM0.${'a'.repeat(150)}.phone`]}];
 for(const bad of malformed){
  const label=JSON.stringify(bad).slice(0,80),profile={...BASE,storeId:disk.storeId,associatedApps:bad},cfg={dataRoot:f.root,layoutVersion:2,privateConnection:profile};
  assert.throws(()=>parsePrivateConnection(profile,true),Error,`TS refuses ${label}`);
  const r=python(f.root,{profile:`p.profile(${lit(profile)}) is None or True`,configuration:`p.configuration(${lit(cfg)}) is None or True`});
  for(const [name,o] of Object.entries(r))assert.deepEqual(o,{ok:false,error:'Associated apps are invalid'},`Python ${name} refuses ${label}`);
 }
 assert.equal(await fs.readFile(file,'utf8'),raw,'store bytes unchanged by the readers');
});
