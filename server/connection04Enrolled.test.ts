/** Connection04 (X review M-1, L-1..L-5): the enrolled origin/RP is recorded in Identity and every selection reader (TS and Python) refuses a rebase. Synthetic only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {LEGACY_PRIVATE_AUTHORITY,LEGACY_PRIVATE_ORIGIN,LEGACY_PRIVATE_RP,canonicalHttpsOrigin,parsePrivateConnection,profileAuthority,type PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import {enrolledAuthority,enrollmentEvidence,parseEnrolledAuthority,readRegularStore,LEGACY_ENROLLED} from './enrolledAuthority.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {createIdentityRuntime,initializeIdentityStore,type IdentityRuntimeOptions} from './identity.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import {composePrivateAccess} from './privateAccess.js';
import {RequiredRootBinding} from './identitySelection.js';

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
const runtimeOptions=(directory:string,extra:Partial<IdentityRuntimeOptions>={}):IdentityRuntimeOptions=>({directory,listenerAudience:'host-local',remotePreview:true,reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})},...extra});

test('enrollment under a stored profile records the enrolled authority; legacy enrollment leaves store bytes unstamped',async t=>{
 const f=await privateListenerFixture(t,{privateAuthority:A});await f.enroll();
 assert.deepEqual(f.identity.snapshot()!.enrolledAuthority,{origin:A.origin,rpId:A.rpId});
 const disk=JSON.parse(await fs.readFile(path.join(f.root,'identity/store.json'),'utf8'));assert.deepEqual(disk.enrolledAuthority,{origin:A.origin,rpId:A.rpId});
 const g=await privateListenerFixture(t);await g.enroll();
 const legacy=await fs.readFile(path.join(g.root,'identity/store.json'),'utf8');assert.equal(legacy.includes('enrolledAuthority'),false);
 assert.deepEqual(enrolledAuthority(g.identity.snapshot()),LEGACY_ENROLLED);
 assert.equal(Object.hasOwn(g.identity.snapshot()!,'enrolledAuthority'),false);
});

test('readers refuse a config edit or old-config restore that would rebase enrolled passkeys (TS and Python agree)',async t=>{
 const f=await privateListenerFixture(t,{privateAuthority:A});await f.enroll();const storeId=f.identity.snapshot()!.storeId;
 const base={dataRoot:f.root,layoutVersion:2};
 assert.deepEqual(await readers(f,{...base,privateConnection:profile(A.origin,A.rpId,storeId)}),{ts:'ok',py:'ok'});
 assert.deepEqual(await readers(f,{...base,privateConnection:profile('https://beta.example.test','beta.example.test',storeId,'192.168.7.9')}),{ts:'refused',py:'refused'});
 assert.deepEqual(await readers(f,{...base,privateConnection:profile('https://alpha.example.test','alpha.example.test',storeId)}),{ts:'refused',py:'refused'},'same host, different port is a different origin');
 assert.deepEqual(await readers(f,base),{ts:'refused',py:'refused'},'old no-profile config restore');
 // Python restore path: restore_promotion binds the old config against the staged root with the same function.
 const py=execFileSync('/usr/bin/python3',['-B','-c',`import sys\nfrom pathlib import Path\nsys.path.insert(0,'scripts')\nfrom private_connection import binding\ntry:\n binding(${JSON.stringify(base)},Path(${JSON.stringify(f.root)}))\nexcept ValueError:\n print('refused')\nelse:\n print('ok')`],{encoding:'utf8'}).trim();
 assert.equal(py,'refused');
});

test('legacy enrollment evidence binds the legacy tuple: revoked-only, pending-only, invitation-only and account-level all count',async t=>{
 const g=await privateListenerFixture(t);await g.enroll();const storeId=g.identity.snapshot()!.storeId,base={dataRoot:g.root,layoutVersion:2};
 assert.deepEqual(await readers(g,base),{ts:'ok',py:'ok'});
 assert.deepEqual(await readers(g,{...base,privateConnection:profile(A.origin,A.rpId,storeId)}),{ts:'refused',py:'refused'});
 const fresh=await privateListenerFixture(t),freshId=fresh.identity.snapshot()!.storeId;
 assert.deepEqual(await readers(fresh,{dataRoot:fresh.root,layoutVersion:2,privateConnection:profile(A.origin,A.rpId,freshId)}),{ts:'ok',py:'ok'},'no evidence: a fresh store may adopt a profile');
 const cases:[string,unknown,boolean][]=[
  ['empty',{schemaVersion:4,remote:{credentials:[],invitations:[]}},false],
  ['revoked-only',{schemaVersion:4,remote:{credentials:[{state:'revoked'}],invitations:[]}},true],
  ['pending-only',{schemaVersion:4,remote:{credentials:[{state:'pending'}],invitations:[]}},true],
  ['invitation-only',{schemaVersion:4,remote:{credentials:[],invitations:[{state:'pending'}]}},true],
  ['account-level',{schemaVersion:4,remote:{credentials:[],invitations:[]},accounts:[{remote:{credentials:[{state:'active'}],invitations:[]}}]},true],
  ['no remote',{schemaVersion:4},false],
 ];
 for(const [name,store,evidence] of cases){
  assert.equal(enrollmentEvidence(store),evidence,name);assert.deepEqual(enrolledAuthority(store),evidence?LEGACY_ENROLLED:null,name);
  assert.equal(pyEval(`r(p.enrolled,${JSON.stringify(store)})`),evidence?JSON.stringify([LEGACY_PRIVATE_ORIGIN,LEGACY_PRIVATE_RP]):'null',name);
 }
 const good={origin:A.origin,rpId:A.rpId};
 assert.deepEqual(enrolledAuthority({schemaVersion:4,enrolledAuthority:good}),good);
 assert.equal(pyEval(`r(p.enrolled,${JSON.stringify({schemaVersion:4,enrolledAuthority:good})})`),JSON.stringify([A.origin,A.rpId]));
 for(const bad of [{schemaVersion:2,enrolledAuthority:good},{schemaVersion:4,enrolledAuthority:{...good,extra:1}},{schemaVersion:4,enrolledAuthority:{origin:A.origin}},{schemaVersion:4,enrolledAuthority:{origin:'https://alpha.example.test:443',rpId:'alpha.example.test'}},{schemaVersion:4,enrolledAuthority:{origin:A.origin,rpId:'example.test'}},{schemaVersion:4,enrolledAuthority:null},{schemaVersion:4,enrolledAuthority:{origin:'https://a.1',rpId:'a.1'}}]){
  assert.throws(()=>enrolledAuthority(bad),JSON.stringify(bad));assert.equal(pyEval(`r(p.enrolled,${JSON.stringify(bad)})`),'refused',JSON.stringify(bad));
 }
 assert.throws(()=>parseEnrolledAuthority([A.origin,A.rpId]));
});

test('Identity refuses every write under a tuple that differs from the enrolled one; composition refuses before transport',async t=>{
 // rb3-r5 (rulings 16/21): invitations go to a registered person, which needs a bound root with a content layout.
 const boundRoot=async(prefix:string)=>{
  const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),prefix));t.after(()=>fs.rm(top,{recursive:true,force:true}));
  const root=path.join(top,'root'),config=path.join(top,'config'),dir=path.join(root,'identity');await fs.mkdir(path.join(root,'personal'),{recursive:true});await fs.mkdir(config);
  await fs.writeFile(path.join(config,'config.json'),JSON.stringify({dataRoot:root,layoutVersion:2}));
  await fs.writeFile(path.join(root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:2,createdAt:new Date().toISOString()}));await fs.writeFile(path.join(root,'.zeroos-root'),'');
  const store=await initializeIdentityStore(dir,{remotePreview:true});
  await fs.writeFile(path.join(root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]}));
  return {dir,binding:new RequiredRootBinding({mode:'production-required',scope:'preview',root,home:top,configurationDirectory:config,workspaceParent:top})};
 };
 const {dir,binding}=await boundRoot('enrolled-');
 let person:never|undefined;
 const run=async(privateAuthority:typeof A,action:(i:ReturnType<typeof createIdentityRuntime>,admin:NonNullable<ReturnType<ReturnType<typeof createIdentityRuntime>['admit']>>)=>Promise<unknown>)=>{
  const identity=createIdentityRuntime(runtimeOptions(dir,{privateAuthority}));assert.equal(await identity.open(),'ready');
  const host=await identity.issueHostSession({description:'enrolled fixture'}),admin=identity.admit(host.token,'admin')!;
  try{return await action(identity,admin);}finally{admin.release();assert.equal(await identity.close({timeoutMs:1000}),'clean');}
 };
 await run(A,async(i,admin)=>{person=(await i.provisionRegisteredAccount(admin,binding,{displayName:'Synthetic Phone',expectedRevision:i.snapshot()!.revision})).id as never;await i.prepareRemoteInvitation(admin,undefined,person);assert.deepEqual(i.snapshot()!.enrolledAuthority,{origin:A.origin,rpId:A.rpId});});
 // Let the store load once under the enrolled tuple A, so the mismatch opens below see a migrated store and only the tuple refusal is tested.
 await run(A,async()=>{});
 const before=await fs.readFile(path.join(dir,'store.json'));
 for(const other of [B,LEGACY_PRIVATE_AUTHORITY]){
  // Fail closed: under a different tuple even the auth-run record (first write of host sign-in) is refused, so nothing is admitted.
  const identity=createIdentityRuntime(runtimeOptions(dir,{privateAuthority:other}));assert.equal(await identity.open(),'ready');
  await assert.rejects(identity.issueHostSession({description:'mismatch'}),/nothing was admitted/);assert.ok(['clean','left-open'].includes(await identity.close({timeoutMs:1000})));
 }
 assert.deepEqual(await fs.readFile(path.join(dir,'store.json')),before,'refused writes leave the store bytes untouched');
 await run(A,async(i,admin)=>{await i.prepareRemoteInvitation(admin,undefined,person);});
 // The recorded authority is sticky inside Identity too: no write may drop or change it.
 {const identity=createIdentityRuntime(runtimeOptions(dir,{privateAuthority:A}));assert.equal(await identity.open(),'ready');const mutate=(identity as unknown as {mutate(b:(c:Record<string,unknown>)=>Record<string,unknown>):Promise<unknown>}).mutate.bind(identity);
  const bytes=await fs.readFile(path.join(dir,'store.json'));
  await assert.rejects(mutate(c=>{const n=structuredClone(c);delete n.enrolledAuthority;n.revision=(n.revision as number)+1;return n;}),/cannot be removed/);
  assert.deepEqual(await fs.readFile(path.join(dir,'store.json')),bytes);assert.ok(['clean','left-open'].includes(await identity.close({timeoutMs:1000})));}
 // Legacy-inferred enrollment (no record) is bound to the legacy tuple: a stored-profile Identity refuses every write over it.
 const {dir:legacyDir,binding:legacyBinding}=await boundRoot('enrolled-legacy-');
 {const identity=createIdentityRuntime(runtimeOptions(legacyDir));assert.equal(await identity.open(),'ready');const host=await identity.issueHostSession({description:'legacy'}),admin=identity.admit(host.token,'admin')!;const p=await identity.provisionRegisteredAccount(admin,legacyBinding,{displayName:'Synthetic Phone',expectedRevision:identity.snapshot()!.revision});await identity.prepareRemoteInvitation(admin,undefined,p.id as never);admin.release();assert.equal(await identity.close({timeoutMs:1000}),'clean');}
 const legacyBytes=await fs.readFile(path.join(legacyDir,'store.json'));assert.equal(legacyBytes.includes('enrolledAuthority'),false);
 {const identity=createIdentityRuntime(runtimeOptions(legacyDir,{privateAuthority:A}));assert.equal(await identity.open(),'ready');await assert.rejects(identity.issueHostSession({description:'rebase'}),/nothing was admitted/);assert.ok(['clean','left-open'].includes(await identity.close({timeoutMs:1000})));}
 assert.deepEqual(await fs.readFile(path.join(legacyDir,'store.json')),legacyBytes);
 // Composition: transport and identity agree on B, but the store was enrolled for A.
 const f=await privateListenerFixture(t,{privateAuthority:A});await f.enroll();
 const g=await privateListenerFixture(t,{privateAuthority:B});await g.enroll();
 const selection=(authority:typeof A)=>({assets:{},transport:{authority,binary:'/nonexistent/caddy',caDirectory:'/nonexistent-ca',socket:'/nonexistent-ca/s.sock'}}) as never;
 const message=(fn:()=>unknown)=>{try{fn();return 'ok';}catch(e){return (e as Error).message;}};
 const fakeB=Object.assign(Object.create(Object.getPrototypeOf(f.identity)),f.identity,{privateAuthority:B,snapshot:()=>f.identity.snapshot()});
 assert.match(message(()=>composePrivateAccess(fakeB,f.binding,selection(B))),/Enrolled Personal authority differs/);
 assert.doesNotMatch(message(()=>composePrivateAccess(g.identity,g.binding,selection(B))),/Enrolled/);
});

test('L-4: readers refuse a symlinked or hard-linked Identity store (TS and Python)',async t=>{
 const f=await privateListenerFixture(t,{privateAuthority:A});await f.enroll();const storeId=f.identity.snapshot()!.storeId;
 const store=path.join(f.root,'identity/store.json'),value={dataRoot:f.root,layoutVersion:2,privateConnection:profile(A.origin,A.rpId,storeId)};
 assert.deepEqual(await readers(f,value),{ts:'ok',py:'ok'});
 await fs.link(store,store+'.second');assert.deepEqual(await readers(f,value),{ts:'refused',py:'refused'});assert.throws(()=>readRegularStore(store),/Unsafe/);
 await fs.rm(store+'.second');await fs.rename(store,store+'.real');await fs.symlink(store+'.real',store);assert.throws(()=>readRegularStore(store),(e:NodeJS.ErrnoException)=>e.code==='ELOOP','O_NOFOLLOW refuses the link itself');
 assert.deepEqual(await readers(f,value),{ts:'refused',py:'refused'});
 await fs.rm(store);await fs.rename(store+'.real',store);assert.deepEqual(await readers(f,value),{ts:'ok',py:'ok'});
 assert.equal(readRegularStore(path.join(f.root,'identity/missing.json')),null);
});

test('L-1/L-2/L-3 parity and the h01 step-05 test profile is accepted by TS and Python',()=>{
 const ok=(v:object)=>{let ts='ok';try{parsePrivateConnection({...v},true);}catch{ts='refused';}return {ts,py:pyEval(`'ok' if r(p.profile,${JSON.stringify(v)})!='refused' else 'refused'`)};};
 const h01=profile('https://h01.zeroos.test:18443','h01.zeroos.test',randomUUID(),'127.0.0.1');
 assert.deepEqual(ok(h01),{ts:'ok',py:'ok'});
 const a=profileAuthority(h01);assert.deepEqual({host:a.host,port:a.port,origin:a.origin,rpId:a.rpId,mode:a.mode},{host:'h01.zeroos.test:18443',port:18443,origin:'https://h01.zeroos.test:18443',rpId:'h01.zeroos.test',mode:'stored-profile'});
 for(const [o,r] of [['https://a.1','a.1'],['https://host.0x1f','host.0x1f'],['https://h.123:8443','h.123'],['https://x.0x','x.0x']]){
  assert.equal(canonicalHttpsOrigin(o),null,o);assert.deepEqual(ok(profile(o,r)),{ts:'refused',py:'refused'},o);
 }
 assert.ok(canonicalHttpsOrigin('https://a1.test'));assert.deepEqual(ok(profile('https://a.b1','a.b1')),{ts:'ok',py:'ok'});
 for(const bind of ['10.0.0.0','10.0.0.255','192.168.1.255','100.64.0.0','172.16.0.0'])assert.deepEqual(ok(profile(A.origin,A.rpId,randomUUID(),bind)),{ts:'refused',py:'refused'},bind);
 for(const bind of ['10.0.0.1','10.0.0.254','172.31.255.254'])assert.deepEqual(ok(profile(A.origin,A.rpId,randomUUID(),bind)),{ts:'ok',py:'ok'},bind);
 const pem=(certificate:string,privateKey:string)=>({...profile(A.origin,A.rpId),certificate:{provider:'external-pem',certificate,privateKey}});
 for(const [c,k] of [['Leaf.pem','leaf.pem'],['KEY.pem','key.pem'],['leaf.pem','leaf.pem']])assert.deepEqual(ok(pem(c,k)),{ts:'refused',py:'refused'},c+k);
 assert.deepEqual(ok(pem('Leaf.pem','Key.pem')),{ts:'ok',py:'ok'});
});
