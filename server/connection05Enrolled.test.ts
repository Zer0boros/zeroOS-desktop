/** Connection05: D04-1 (bind-only change keeps enrollment), X L-3 (profile Host + legacy Origin refused), c03 L-4 (8 MiB store bound). Synthetic only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {LEGACY_PRIVATE_AUTHORITY,LEGACY_PRIVATE_ORIGIN,profileAuthority,sameAuthority,type PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import {readRegularStore,sameEnrolled,assertEnrolledAuthority} from './enrolledAuthority.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {privateRequestGuard} from './privateRequestGuard.js';

const profile=(origin:string,rpId:string,storeId:string=randomUUID(),bindAddress='100.64.12.3'):PrivateConnectionProfile=>({version:1,origin,rpId,bindAddress,serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'},storeId});
const A=profileAuthority(profile('https://alpha.example.test:8443','alpha.example.test'));
const B=profileAuthority(profile('https://beta.example.test','beta.example.test','00000000-0000-4000-8000-000000000000','192.168.7.9'));
/** Python twin: returns 'ok' or 'refused' from scripts/private_connection.py over the exact on-disk bytes. */
const pyBinding=(file:string)=>execFileSync('/usr/bin/python3',['-B','-c',`import sys,json\nfrom pathlib import Path\nsys.path.insert(0,'scripts')\nfrom private_connection import configuration,binding\nv=configuration(json.load(open(${JSON.stringify(file)})))\ntry:\n binding(v,Path(v['dataRoot']))\nexcept (ValueError,OSError,KeyError):\n print('refused')\nelse:\n print('ok')`],{encoding:'utf8'}).trim();
const pyEval=(expr:string)=>execFileSync('/usr/bin/python3',['-B','-c',`import sys,json\nsys.path.insert(0,'scripts')\nimport private_connection as p\nnull=None\ndef r(f,*a):\n try:\n  return json.dumps(f(*a),separators=(',',':'))\n except ValueError:\n  return 'refused'\nprint(${expr})`],{encoding:'utf8'}).trim();
const readers=async(f:{binding:{selection:{configurationDirectory:string};assertConfigurationFile(file:string,raw:string):void}},value:unknown)=>{
 const file=path.join(f.binding.selection.configurationDirectory,'config.json'),raw=JSON.stringify(value);await fs.writeFile(file,raw);
 let ts='ok';try{f.binding.assertConfigurationFile(file,raw);}catch{ts='refused';}
 return {ts,py:pyBinding(file)};
};

test('D04-1: a bind-address-only change keeps the enrolled authority (TS and Python); hostname/port/RP changes still refuse',async t=>{
 const f=await privateListenerFixture(t,{privateAuthority:A});await f.enroll();const storeId=f.identity.snapshot()!.storeId,base={dataRoot:f.root,layoutVersion:2};
 assert.deepEqual(await readers(f,{...base,privateConnection:profile(A.origin,A.rpId,storeId)}),{ts:'ok',py:'ok'});
 for(const bind of ['100.64.99.7','192.168.7.9'])assert.deepEqual(await readers(f,{...base,privateConnection:profile(A.origin,A.rpId,storeId,bind)}),{ts:'ok',py:'ok'},'bind '+bind);
 assert.equal(sameAuthority(A,profileAuthority(profile(A.origin,A.rpId,storeId,'192.168.7.9'))),true,'bind is not part of the authority tuple');
 assert.deepEqual(await readers(f,{...base,privateConnection:profile('https://alpha.example.test','alpha.example.test',storeId,'192.168.7.9')}),{ts:'refused',py:'refused'},'port change with a bind change');
 assert.deepEqual(await readers(f,{...base,privateConnection:profile('https://beta.example.test:8443','beta.example.test',storeId)}),{ts:'refused',py:'refused'},'hostname/RP change');
 const store=f.identity.snapshot();assert.equal(sameEnrolled({origin:A.origin,rpId:A.rpId},{origin:A.origin,rpId:'beta.example.test'}),false);
 assert.doesNotThrow(()=>assertEnrolledAuthority(store,{origin:A.origin,rpId:A.rpId}));assert.throws(()=>assertEnrolledAuthority(store,{origin:B.origin,rpId:B.rpId}),/Enrolled Personal authority differs/);
 const after=JSON.parse(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'));assert.deepEqual(after.enrolledAuthority,{origin:A.origin,rpId:A.rpId},'no silent move of passkeys or sessions');
});

test('X L-3: the profile Host with the legacy Origin (and the reverse) is refused under a stored profile',()=>{
 for(const method of ['GET','POST']){
  const extra=method==='POST'?['Content-Type','application/json','X-Zeroos-Personal','1','Content-Length','2']:[];
  const url=method==='POST'?'/logout':'/context';
  assert.throws(()=>privateRequestGuard({method,url,rawHeaders:['Host',A.host,'Origin',LEGACY_PRIVATE_ORIGIN,...extra]},false,A),method+' profile Host + legacy Origin');
  assert.throws(()=>privateRequestGuard({method,url,rawHeaders:['Host',LEGACY_PRIVATE_AUTHORITY.host,'Origin',A.origin,...extra]},false,A),method+' legacy Host + profile Origin');
 }
 assert.equal(privateRequestGuard({method:'GET',url:'/context',rawHeaders:['Host',A.host,'Origin',A.origin]},false,A).kind,'protected','control');
});

test('c03 L-4: Identity store reads are bounded at exactly 8 MiB (TS and Python)',async t=>{
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'c05-store-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const limit=8*1024*1024,file=path.join(dir,'store.json');
 const sized=(n:number)=>{const s='{"pad":"'+'x'.repeat(n-10)+'"}';assert.equal(Buffer.byteLength(s),n);return s;};
 const py=()=>execFileSync('/usr/bin/python3',['-B','-c',`import sys,json\nsys.path.insert(0,'scripts')\nfrom content_layout import regular\ntry:\n json.loads(regular(${JSON.stringify(file)},8388608))\nexcept (ValueError,OSError):\n print('refused')\nelse:\n print('ok')`],{encoding:'utf8'}).trim();
 await fs.writeFile(file,sized(limit));assert.equal((readRegularStore(file) as {pad:string}).pad.length,limit-10);assert.equal(py(),'ok');
 await fs.writeFile(file,sized(limit+1));assert.throws(()=>readRegularStore(file),/Unsafe Identity store file/);assert.equal(py(),'refused');
});
