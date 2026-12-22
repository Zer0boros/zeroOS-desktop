// Test-only subprocess for actual offline promotion -> sole Identity writer.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {mock} from 'node:test';
import {createIdentityRuntime,initializeIdentityStore,parseRestoreEvidence} from '../server/identity.js';
const [mode,directory,fault]=process.argv.slice(2);
assert.ok(typeof directory==='string'&&path.isAbsolute(directory)&&path.resolve(directory)===directory&&directory.startsWith('/private/tmp/'), 'disposable private tmp required'); // C08 T18: no relative or dot-dot escape
const lifetimes={admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}};
if(mode==='init') { await initializeIdentityStore(directory); console.log(JSON.stringify({initialized:true})); }
else if(mode==='parse') {const store=JSON.parse(await fs.readFile(path.join(directory,'store.json'),'utf8'));try{parseRestoreEvidence(await fs.readFile(path.join(directory,'restore-promotion.json'),'utf8'),store);console.log('true');}catch{console.log('false');}}
else {
 let injected=false;
 const rename=fs.rename.bind(fs);
 if(fault)mock.method(fs,'rename',async(from,to)=>{
  if(String(to)===path.join(directory,'store.json')&&!injected){injected=true;if(fault==='before')throw Error('injected before store replace');await rename(from,to);throw Error('injected after store replace before directory fsync');}
  await rename(from,to);
 });
 const runtime=createIdentityRuntime({directory,lifetimes,listenerAudience:'host-local'});await runtime.open();mock.restoreAll();
 const state=runtime.snapshot();console.log(JSON.stringify({state:runtime.state,epoch:state?.epoch,held:state?.accounts.every(a=>a.hold!==null),injected}));
 assert.ok(runtime.state!=='ready'||state?.accounts.every(a=>a.hold), 'restored store admitted unheld content');
 await runtime.close({timeoutMs:100});
}
