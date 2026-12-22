/** Connection08 (PROMPT-02): Identity format compatibility. Synthetic stores only; SOURCE-ONLY, INACTIVE.
 * New APIs are imported per test so each behaviour has its own RED at the 729f279 base. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createIdentityRuntime,durableIdentityIO,initializeIdentityStore,parseIdentityStore,IDENTITY_STORE_FILE,type IdentityRuntimeOptions,type IdentityStore} from './identity.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {authenticatorFixture} from './webauthn.fixture.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import {profileAuthority,type PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import {enrolledAuthority} from './enrolledAuthority.js';
import {IDENTITY_FORMAT_VERSION as CURRENT_READER} from './identityFormat.js';

const V=5;
const profile=(origin:string,rpId:string):PrivateConnectionProfile=>({version:1,origin,rpId,bindAddress:'100.64.12.3',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'},storeId:randomUUID()});
const A=profileAuthority(profile('https://alpha.example.test:8443','alpha.example.test'));
const options=(directory:string,extra:Partial<IdentityRuntimeOptions>={}):IdentityRuntimeOptions=>({directory,listenerAudience:'host-local',remotePreview:true,reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})},...extra});
const storeFile=(root:string)=>path.join(root,'identity',IDENTITY_STORE_FILE);
const diskVersion=async(root:string)=>JSON.parse(await fs.readFile(storeFile(root),'utf8')).schemaVersion;
const temps=async(dir:string)=>(await fs.readdir(dir)).filter(n=>n.includes('.tmp-'));
const canonical=(store:unknown)=>`${JSON.stringify(store,null,2)}\n`;
const scratch=async(t:test.TestContext)=>{const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'c08-id-'));t.after(()=>fs.rm(top,{recursive:true,force:true}));return top;};
/** A product-written v3 store with a remote envelope, then edited and rewritten through the product IO (Q18). */
async function syntheticRemote(t:test.TestContext,edit:(s:IdentityStore)=>void){
 const dir=path.join(await scratch(t),'identity');await initializeIdentityStore(dir,{remotePreview:true});
 const s=parseIdentityStore((await durableIdentityIO.read(dir))!);edit(s);await durableIdentityIO.write(dir,canonical(s));return dir;
}
const credential=(handle:string,state:'pending'|'active'='active')=>({id:randomBytes(32).toString('base64url'),publicKey:randomBytes(77).toString('base64url'),userHandle:handle,counter:0,transports:['internal'],backedUp:false,deviceType:'singleDevice',state,revision:1,browserDigest:createHash('sha256').update('b').digest('hex'),readBack:createHash('sha256').update('r').digest('hex'),invitationId:randomBytes(32).toString('base64url'),expiresAt:0,epoch:1,generation:0});

// ---- T1: reader ----------------------------------------------------------------------------------------------
test('C08 T1 reader: V parses and is preserved; V needs remote; a newer version is refused with a distinct reason',async t=>{
 const dir=await syntheticRemote(t,s=>{(s as {schemaVersion:number}).schemaVersion=V;});
 const text=(await durableIdentityIO.read(dir))!;assert.equal(parseIdentityStore(text).schemaVersion,V,'V is accepted and preserved');
 const v=JSON.parse(text);delete v.remote;assert.throws(()=>parseIdentityStore(JSON.stringify(v)),/store/,'V without remote is not a valid shape');
 const newer=JSON.parse(text);newer.schemaVersion=CURRENT_READER+1;assert.throws(()=>parseIdentityStore(JSON.stringify(newer)),/identity-format-newer/);
 const unversioned=JSON.parse(text);delete unversioned.schemaVersion;assert.throws(()=>parseIdentityStore(JSON.stringify(unversioned)));
 for(const bad of [V+0.5,'5',-1])assert.throws(()=>parseIdentityStore(JSON.stringify({...JSON.parse(text),schemaVersion:bad})),e=>!/identity-format-newer/.test(String(e)),String(bad));
});

// ---- T5 family: the write-version rule ---------------------------------------------------------------------
test('C08 T5 a first per-credential enrollment writes V at finish (pending counts); the invitation and claim do not move the version',async t=>{
 const f=await privateListenerFixture(t);const root=f.root;assert.equal(await diskVersion(root),3,'Q7: new stores start at the older version');
 const person=(await f.ensurePerson()).id as never; // rb3-r5 (rulings 16/21): the phone is a registered person
 // Provisioning the registered person is itself a registered-account write (rb3-r5); the claim/invitation rules are measured from there.
 const base=await diskVersion(root);assert.ok(base<V,'provisioning the person does not write V');
 const handle=f.remote().userHandle,fixture=authenticatorFixture(handle,f.authority);
 const invite=await f.identity.prepareRemoteInvitation(f.admin,undefined,person);assert.equal(await diskVersion(root),base,'Q5: an invitation does not move the version');
 let r=await f.request('POST','/enroll/begin',{invitation:invite.secret,browserKey:f.browserKey});assert.equal(r.status,200,r.text);const c=r.value.data;
 assert.equal(await diskVersion(root),base,'claiming an invitation does not move the version');
 fixture.userHandle=c.userHandle;r=await f.request('POST','/enroll/finish',{id:c.id,response:fixture.registration(c.challenge)});assert.equal(r.status,200,r.text);
 const disk=parseIdentityStore(await fs.readFile(storeFile(root),'utf8'));assert.equal((disk.accounts.find(a=>a.id===person) as {remote:{credentials:{state:string}[]}}).remote.credentials[0].state,'pending');
 assert.equal(disk.schemaVersion,V,'a pending per-credential handle requires the new reader');assert.equal(f.identity.snapshot()!.schemaVersion,V);
 await f.identity.approveRemoteCredential(f.admin,r.value.data.id,r.value.data.readBack,undefined,person);assert.equal(await diskVersion(root),V,'never downgrades');
 await f.restart();assert.equal(f.identity.snapshot()!.schemaVersion,V,'restart keeps V');
});

// rb3-r5 (ruling 16): the top-level remote envelope is only the remote-enabled marker; a store whose envelope still holds a
// credential (the removed account's phone) is refused and is not rewritten (ruling 19: no migration).
test('C08 T5b ruling 16: a store whose top-level remote envelope holds a legacy-handle or 04b-era credential is refused (unreadable) and its bytes are not rewritten',async t=>{
 for(const [label,perCredential] of [['legacy-handle',false],['04b-era',true]] as const){
  const dir=await syntheticRemote(t,s=>{s.remote!.credentials.push(credential(perCredential?randomBytes(32).toString('base64url'):s.remote!.userHandle) as never);});
  const before=(await durableIdentityIO.read(dir))!;
  const rt=createIdentityRuntime(options(dir));assert.equal(await rt.open(),'unreadable',label);
  assert.equal((await durableIdentityIO.read(dir))!,before,`${label}: the refused store is not rewritten`);
  assert.equal(JSON.parse(before).schemaVersion,3,`${label}: the version is untouched`);await rt.close({timeoutMs:1000});
 }
});

test('C08 T5c the version never downgrades: a V store written by any mutate stays V',async t=>{
 const dir=await syntheticRemote(t,s=>{(s as {schemaVersion:number}).schemaVersion=V;});
 const rt=createIdentityRuntime(options(dir));assert.equal(await rt.open(),'ready');await rt.issueHostSession({description:'c08'});
 assert.equal(JSON.parse((await durableIdentityIO.read(dir))!).schemaVersion,V);assert.equal(await rt.close({timeoutMs:1000}),'clean');
 assert.equal(JSON.parse((await durableIdentityIO.read(dir))!).schemaVersion,V,'close keeps V');
});

test('C08 T5d unit: the single rule over pending, legacy, registered and invitation-only changes',async()=>{
 const {selectIdentityWriteVersion,IDENTITY_FORMAT_VERSION}=await import('./identityFormat.js');assert.equal(IDENTITY_FORMAT_VERSION,CURRENT_READER);
 const env=(creds:unknown[]=[])=>({version:1 as const,revision:1,blocked:false,userHandle:'H',credentials:creds,invitations:[]}) as never;
 const store=(sv:number,remote?:unknown,management?:unknown,accounts:unknown[]=[{},{}])=>({schemaVersion:sv,...(remote?{remote}:{}),...(management?{management}:{}),accounts}) as never;
 const c=(id:string,h:string)=>({id,userHandle:h});
 assert.equal(selectIdentityWriteVersion(null,store(2)),2);
 assert.equal(selectIdentityWriteVersion(null,store(3,env())),3);
 assert.equal(selectIdentityWriteVersion(store(3,env()),store(3,env([c('a','H')]))),3,'legacy handle');
 assert.equal(selectIdentityWriteVersion(store(3,env()),store(3,env([c('a','X')]))),V,'per-credential handle');
 assert.equal(selectIdentityWriteVersion(store(3,env([c('a','X')])),store(3,env([c('a','X')]))),3,'existing per-credential credential (Q4)');
 assert.equal(selectIdentityWriteVersion(store(3,env()),store(4,env(),{})),4,'management shape');
 assert.equal(selectIdentityWriteVersion(store(4,env(),{}),store(4,env(),{},[{},{},{remote:env([c('b','Y')])}])),V,'registered account enrollment');
 assert.equal(selectIdentityWriteVersion(store(V,env()),store(3,env())),V,'never downgrades');
});


// ---- T15/T19: compare-and-swap on the exact bytes ---------------------------------------------------------
test('C08 T15 an outside change after open refuses the save, keeps the outside bytes, latches sign-in until restart',async t=>{
 const dir=path.join(await scratch(t),'identity');await initializeIdentityStore(dir);
 const rt=createIdentityRuntime(options(dir,{remotePreview:false}));assert.equal(await rt.open(),'ready');
 const outside=parseIdentityStore((await durableIdentityIO.read(dir))!);outside.revision+=7;const raw=JSON.stringify(outside);await fs.writeFile(path.join(dir,IDENTITY_STORE_FILE),raw);
 await assert.rejects(rt.issueHostSession({description:'c08'}));assert.match(String(rt.latched),/identity-store-changed-externally/);
 await assert.rejects(rt.issueHostSession({description:'c08 again'}),/identity-store-changed-externally/,'sign-in stays refused');
 assert.equal(await fs.readFile(path.join(dir,IDENTITY_STORE_FILE),'utf8'),raw,'the outside bytes are untouched');assert.deepEqual(await temps(dir),[]);
 await rt.close({timeoutMs:1000}).catch(()=>undefined);
 const fresh=createIdentityRuntime(options(dir,{remotePreview:false}));assert.equal(await fresh.open(),'ready');assert.ok((await fresh.issueHostSession({description:'after restart'})).token);await fresh.close({timeoutMs:1000});
});

test('C08 T19 an outside write inside the window (after the first compare, before rename) is detected; the temp is removed',async t=>{
 const dir=path.join(await scratch(t),'identity');await initializeIdentityStore(dir);
 const rt=createIdentityRuntime(options(dir,{remotePreview:false}));assert.equal(await rt.open(),'ready');
 const raw='{"outside":true}';const open=fs.open.bind(fs);
 const m=mock.method(fs,'open',async(file:string,...rest:unknown[])=>{if(String(file).includes(`${IDENTITY_STORE_FILE}.tmp-`)&&m.mock.callCount()<50){await fs.writeFile(path.join(dir,IDENTITY_STORE_FILE),raw);}return (open as (...a:unknown[])=>unknown)(file,...rest);});
 try{await assert.rejects(rt.issueHostSession({description:'c08'}));}finally{m.mock.restore();}
 assert.match(String(rt.latched),/identity-store-changed-externally/);assert.equal(await fs.readFile(path.join(dir,IDENTITY_STORE_FILE),'utf8'),raw);assert.deepEqual(await temps(dir),[]);
 await rt.close({timeoutMs:1000}).catch(()=>undefined);
});

// ---- T20: temp cleanup (Q10) --------------------------------------------------------------------------------
test('C08 T20 a failed identity rename leaves no temp and the previous bytes',async t=>{
 const dir=path.join(await scratch(t),'identity');await initializeIdentityStore(dir);const before=await fs.readFile(path.join(dir,IDENTITY_STORE_FILE),'utf8');
 const rt=createIdentityRuntime(options(dir,{remotePreview:false}));assert.equal(await rt.open(),'ready');
 const m=mock.method(fs,'rename',async()=>{throw Object.assign(new Error('synthetic EIO'),{code:'EIO'});});
 try{await assert.rejects(rt.issueHostSession({description:'c08'}));}finally{m.mock.restore();}
 assert.deepEqual(await temps(dir),[],'Q10: our own temp is removed');assert.equal(await fs.readFile(path.join(dir,IDENTITY_STORE_FILE),'utf8'),before);
 await rt.close({timeoutMs:1000}).catch(()=>undefined);
});
test('C08 T20b a failed evidence write during initialize leaves no temp',async t=>{
 const dir=path.join(await scratch(t),'identity');
 const m=mock.method(fs,'rename',async()=>{throw Object.assign(new Error('synthetic EIO'),{code:'EIO'});});
 try{await assert.rejects(initializeIdentityStore(dir));}finally{m.mock.restore();}
 assert.deepEqual(await temps(dir),[]);
});

// ---- T13/T24: distinct machine status (wording is open C08-Q8) ------------------------------------------------
test('C08 T24 older settings over a profile-enrolled store: distinct mismatch status, sign-in refused, bytes unchanged',async t=>{
 const f=await privateListenerFixture(t,{privateAuthority:A});await f.enroll();await f.restart();
 assert.equal((f.identity as unknown as {condition():unknown}).condition(),null,'matching settings: no condition');
 const dir=path.join(f.root,'identity'),before=await fs.readFile(storeFile(f.root),'utf8');
 f.admin.release();await f.identity.close({timeoutMs:1000});
 const older=createIdentityRuntime(options(dir));assert.equal(await older.open(),'ready');
 assert.deepEqual((older as unknown as {condition():unknown}).condition(),{code:'identity-authority-mismatch'});
 await assert.rejects(older.issueHostSession({description:'older settings'}));
 assert.equal(await fs.readFile(storeFile(f.root),'utf8'),before,'bytes unchanged');await older.close({timeoutMs:1000}).catch(()=>undefined);
});
test('C08 T13 a newer-format store is unreadable with a distinct machine reason and is never written',async t=>{
 const dir=await syntheticRemote(t,s=>{(s as {schemaVersion:number}).schemaVersion=V;});
 const v=JSON.parse((await durableIdentityIO.read(dir))!);v.schemaVersion=CURRENT_READER+1;v.futureField={x:1};const raw=JSON.stringify(v);await fs.writeFile(path.join(dir,IDENTITY_STORE_FILE),raw);
 const rt=createIdentityRuntime(options(dir));assert.equal(await rt.open(),'unreadable');
 assert.deepEqual((rt as unknown as {condition():unknown}).condition(),{code:'identity-format-newer',observed:CURRENT_READER+1,supported:CURRENT_READER});
 assert.match(String(rt.unavailableReason()),/cannot be read safely/,'user text unchanged (C08-Q8 open)');
 await assert.rejects(rt.issueHostSession({description:'c08'}));assert.equal(await fs.readFile(path.join(dir,IDENTITY_STORE_FILE),'utf8'),raw);
});

// ---- T25: enrolled authority at V ---------------------------------------------------------------------------
test('C08 T25 enrolled authority recorded at V is accepted by TS and Python readers',async t=>{
 const f=await privateListenerFixture(t,{privateAuthority:A});await f.enroll();
 const disk=JSON.parse(await fs.readFile(storeFile(f.root),'utf8'));assert.equal(disk.schemaVersion,V);assert.deepEqual(disk.enrolledAuthority,{origin:A.origin,rpId:A.rpId});
 assert.deepEqual(enrolledAuthority(disk),{origin:A.origin,rpId:A.rpId});
 const py=execFileSync('/usr/bin/python3',['-B','-c',`import sys,json\nsys.path.insert(0,'scripts')\nimport private_connection as p\nprint(json.dumps(p.enrolled(json.load(open(${JSON.stringify(storeFile(f.root))})))))`],{encoding:'utf8'}).trim();
 assert.deepEqual(JSON.parse(py),[A.origin,A.rpId]);
 await f.restart();assert.deepEqual(f.identity.snapshot()!.enrolledAuthority,{origin:A.origin,rpId:A.rpId});
});

// ---- F-R1 (Z replay r1): a writer killed between temp and rename leaves its own temp ----------------------------
/** The exact name the Identity writer gives its store temp: `store.json.tmp-<randomUUID()>` (lifecycleStoreIO.durableWriteChecked). */
const crashTemp=async(dir:string,bytes:string)=>{const name=`${IDENTITY_STORE_FILE}.tmp-${randomUUID()}`;await fs.writeFile(path.join(dir,name),bytes,{mode:0o600});return name;};
const v5Bytes=async(dir:string)=>{const s=JSON.parse((await durableIdentityIO.read(dir))!);s.schemaVersion=V;return canonical(s);};
test('C08 F-R1a open at head removes only the stale store temp of a killed writer; decoys, links and a newer store are untouched',async t=>{
 const top=await scratch(t),dir=path.join(top,'identity');await initializeIdentityStore(dir,{remotePreview:true});
 const before=await fs.readFile(path.join(dir,IDENTITY_STORE_FILE),'utf8'),stale=await crashTemp(dir,await v5Bytes(dir));
 const outside=path.join(top,'outside.json');await fs.writeFile(outside,'outside');
 const linked=path.join(top,'linked.json');await fs.writeFile(linked,'linked');
 const decoys=[`${IDENTITY_STORE_FILE}.tmp-crash`,`${IDENTITY_STORE_FILE}.tmp-${randomUUID().toUpperCase()}`,`${IDENTITY_STORE_FILE}.tmp-${randomUUID()}.bak`,`restore-promotion.json.tmp-${randomUUID()}`,`x${IDENTITY_STORE_FILE}.tmp-${randomUUID()}`];
 for(const name of decoys)await fs.writeFile(path.join(dir,name),'decoy');
 const symlink=`${IDENTITY_STORE_FILE}.tmp-${randomUUID()}`;await fs.symlink(outside,path.join(dir,symlink));
 const directory=`${IDENTITY_STORE_FILE}.tmp-${randomUUID()}`;await fs.mkdir(path.join(dir,directory));
 const hard=`${IDENTITY_STORE_FILE}.tmp-${randomUUID()}`;await fs.link(linked,path.join(dir,hard));
 const rt=createIdentityRuntime(options(dir));assert.equal(await rt.open(),'ready');
 assert.equal(rt.snapshot()!.schemaVersion,3,'the stale v5 temp is never treated as data');
 const left=await fs.readdir(dir);
 assert.ok(!left.includes(stale),'the killed writer\'s own stale temp is removed at open');
 for(const name of [...decoys,symlink,directory,hard])assert.ok(left.includes(name),`never removed: ${name}`);
 assert.ok((await fs.lstat(path.join(dir,symlink))).isSymbolicLink());assert.equal(await fs.readFile(outside,'utf8'),'outside','symlink target untouched');
 assert.equal(await fs.readFile(linked,'utf8'),'linked');assert.equal((await fs.lstat(linked)).nlink,2,'hard-linked temp is left alone');
 assert.equal(await fs.readFile(path.join(dir,IDENTITY_STORE_FILE),'utf8'),before,'store bytes unchanged');
 await rt.close({timeoutMs:1000});
 // A store this build cannot read is never cleaned (open of a refused store writes nothing).
 const v=JSON.parse(before);v.schemaVersion=CURRENT_READER+1;await fs.writeFile(path.join(dir,IDENTITY_STORE_FILE),JSON.stringify(v));
 const kept=await crashTemp(dir,'{}');
 const newer=createIdentityRuntime(options(dir));assert.equal(await newer.open(),'unreadable');assert.ok((await fs.readdir(dir)).includes(kept),'newer store: temp kept');
});
test('C08 F-R1b the checkpoint/Backup payload never counts the writer\'s stale store temp: the entry count matches a clean store',async t=>{
 const root=await scratch(t),dir=path.join(root,'identity');await initializeIdentityStore(dir,{remotePreview:true});
 const rows=()=>JSON.parse(execFileSync('/usr/bin/python3',['-B','-c','import sys,json;sys.path.insert(0,"scripts");import checkpoint_binding as cb;from pathlib import Path;print(json.dumps(cb.payload(Path(sys.argv[1]))))',root],{encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}})) as [string][];
 const clean=rows();
 const stale=await crashTemp(dir,await v5Bytes(dir));
 const crashed=rows();
 assert.equal(crashed.length,clean.length,'crash root counts the same entries as the clean root');
 assert.ok(!crashed.some(r=>r[0]===`identity/${stale}`));
 const decoy=`${IDENTITY_STORE_FILE}.tmp-crash`;await fs.writeFile(path.join(dir,decoy),'decoy');
 assert.ok(rows().some(r=>r[0]===`identity/${decoy}`),'only the exact writer pattern is excluded');
 await fs.rm(path.join(dir,decoy));
 // N2 (X recheck r1): only a full match is excluded (a suffixed or uppercase name is data) and the exclusion never
 // pre-empts the hard-link refusal.
 for(const name of [`${stale}.bak`,`${IDENTITY_STORE_FILE}.tmp-${randomUUID().toUpperCase()}`]){
  await fs.writeFile(path.join(dir,name),'decoy');
  assert.ok(rows().some(r=>r[0]===`identity/${name}`),`${name} is counted (fullmatch, case-sensitive)`);
  await fs.rm(path.join(dir,name));
 }
 const linked=`${IDENTITY_STORE_FILE}.tmp-${randomUUID()}`,outside=path.join(await scratch(t),'outside-link');
 await fs.writeFile(path.join(dir,linked),'x',{mode:0o600});await fs.link(path.join(dir,linked),outside);
 assert.throws(()=>rows(),/refuses linked files/,'a hard-linked writer-pattern temp is refused, not silently skipped');
 await fs.rm(path.join(dir,linked));await fs.rm(outside);
 assert.equal(rows().length,clean.length,'back to the clean count once the link is gone');
 const elsewhere=path.join(root,'notes');await fs.mkdir(elsewhere);await fs.writeFile(path.join(elsewhere,stale),'x');
 assert.ok(rows().some(r=>r[0]===`notes/${stale}`),'the exclusion applies to the identity directory only');
});

// ---- L1 (X review r01): the registered fixture applies the write-version rule after `prepare` --------------------
test('C08 L1 admittedRegisteredFoundation writes max(read, shape, event) after prepare: a prepare that lowers the version never downgrades',async t=>{
 const {admittedRegisteredFoundation}=await import('./registeredPrincipals.fixture.js');
 let read=0;
 const f=await admittedRegisteredFoundation(t,s=>{read=s.schemaVersion;(s as {schemaVersion:number}).schemaVersion=2;});
 assert.ok(read>=4,'registered store is at least 4 before prepare');
 assert.equal(await diskVersion(f.root),read,'the rule restores the read version after prepare');
});
