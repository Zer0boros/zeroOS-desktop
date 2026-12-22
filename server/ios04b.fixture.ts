// W62-r02: loads the synthetic 04b fixtures (canonical copy: compat/z-04b-r02/fixtures) and checks their shape at import,
// so a missing or malformed fixture fails the file loudly instead of hiding behind a todo test.
// Decisions: PROJECT-LEDGER.md "Step 04b decisions" D04b-1..7. Harness helpers below drive only public behaviour
// (HTTP routes through privateListenerFixture, IdentityRuntime methods, the webauthn verifier and store load via open()).
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import assert from 'node:assert/strict';
import type test from 'node:test';
import {privateListenerFixture} from './privateListener.fixture.js';
import {authenticatorFixture} from './webauthn.fixture.js';
import {createIdentityRuntime,durableIdentityIO,IDENTITY_RESTORE_FILE,type IdentityIO,type IdentityRuntimeOptions} from './identity.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import type {ContentPrincipal} from '../shared/contracts/registeredPrincipals.js';

export const PENDING_W61='pending W61';
const load=(name:string):Record<string,unknown>=>{const value:unknown=JSON.parse(readFileSync(new URL(`./fixtures/ios04b/${name}`,import.meta.url),'utf8'));assert.ok(value&&typeof value==='object'&&!Array.isArray(value),name);const v=value as Record<string,unknown>;assert.equal((v._meta as {synthetic?:unknown}|undefined)?.synthetic,true,`${name} must be marked synthetic`);assert.equal((v._meta as {task?:unknown}).task,'W62-r02',`${name} must be the r02 generation`);return v;};
export type OriginCase={id:string;origin:string;expect04b:'accept'|'refuse';why:string};
export type ClientDataVariant={id:string;type:'webauthn.create'|'webauthn.get';expect04b:'accept'|'refuse';clientDataJSON:string;decoded:Record<string,unknown>};
export type CredentialExpectation={label:string;id:string;state:'pending'|'active'|'revoked';remoteMetadata:string;listManagedAccounts:string;approvable:boolean;live04b:boolean;approvable04b:boolean;status04b:string;statusLabel04bPinned:boolean};
export type CredentialRecord={id:string;publicKey:string;userHandle:string;state:string;epoch:number;generation:number;invitationId:string;readBack:string;expiresAt:number}&Record<string,unknown>;
export type InvitationRecord={id:string;epoch:number;generation:number;accountRevision:number;state:string}&Record<string,unknown>;
export type Envelope={version:number;revision:number;blocked:boolean;userHandle:string;credentials:CredentialRecord[];invitations:InvitationRecord[]};
export type Profile={id:string;mode:string;rpId:string;webOrigin:string;acceptedSet04b:string[];refuseExamples:string[]};
export const origins=load('origins.json') as Record<string,unknown>&{legacyAuthority:{rpId:string;webOrigin:string;nativeOrigin:string;acceptedSet04b:string[]};cases:OriginCase[];nonStringCases:{id:string}[];storedProfileAuthorities:Profile[];httpOriginHeader:{postWithNativeOriginHeader:{origin:string}}};
export const clientData=load('clientdata.json') as Record<string,unknown>&{rpId:string;challenge:string;otherChallenge:string;variants:ClientDataVariant[]};
export const credentials=load('credentials-derived-status.json') as Record<string,unknown>&{clock:number;store:{epoch:number;authRunGeneration:number};account:{revision:number};
 envelopes:{legacy:Envelope;pc7a:Envelope;mixed:Envelope;legacyHandleOnOneRow:Envelope};negativeEnvelopes:{duplicateHandleWithinAccount:{envelope:Envelope}};
 loginResolution04b:{cases:{id:string;handle?:string;expect:number}[]};expectations:CredentialExpectation[];expectedExcludeCredentialIds04b:string[]};
export const enrollBegin=load('enroll-begin.json') as Record<string,unknown>&{responseKeysToday:string[];responseKeys04bWithLive:string[];responseKeys04bEmpty:string[];excludeCredentialsEntry:{keys:string[];type:string};values:{rpId:string;origin:string};refusal:{status:number;body:unknown}};
export const loginBegin=load('login-begin.json') as Record<string,unknown>&{responseKeys04b:string[];responseKeys04bAlsoAllowed:string[];refusal:{status:number;body:unknown}};
export const aasa=load('aasa.json') as Record<string,unknown>&{path:string;expectedBody:{webcredentials:{apps:string[]}};expectedBodyKeys:string[];negatives:{id:string;expect:string}[]};
assert.deepEqual(origins.legacyAuthority.acceptedSet04b,[origins.legacyAuthority.webOrigin,origins.legacyAuthority.nativeOrigin]);
assert.equal(origins.legacyAuthority.nativeOrigin,`https://${origins.legacyAuthority.rpId}`);
assert.ok(origins.cases.filter(c=>c.expect04b==='accept').every(c=>origins.legacyAuthority.acceptedSet04b.includes(c.origin)),'only set members are accepted');
for(const v of clientData.variants)assert.deepEqual(JSON.parse(Buffer.from(v.clientDataJSON,'base64url').toString('utf8')),v.decoded,v.id);
assert.deepEqual(credentials.expectedExcludeCredentialIds04b,credentials.expectations.filter(e=>e.live04b).map(e=>e.id));
assert.ok(credentials.expectations.every(e=>e.approvable04b===(e.live04b&&e.state==='pending')),'D04b-5: a pending row is approvable iff live');
assert.ok(credentials.expectations.every(e=>e.state!=='revoked'||!e.live04b),'D04b-5: revoked is never live');
{const all=credentials.envelopes.pc7a.credentials.map(c=>c.userHandle);assert.equal(new Set(all).size,all.length,'pc7a handles are unique');assert.ok(!all.includes(credentials.envelopes.pc7a.userHandle),'pc7a handles differ from the envelope handle');for(const h of all)assert.equal(Buffer.from(h,'base64url').length,32);}
assert.deepEqual(aasa.expectedBodyKeys,['webcredentials'],'D04b-7: webcredentials only');
assert.ok(aasa.expectedBody.webcredentials.apps.every(a=>a==='<TEAM_ID_PLACEHOLDER>.<BUNDLE_ID_PLACEHOLDER>'),'AASA app IDs stay placeholders');
/** Fixture lookup by id or label; throws at import when a test names a case that does not exist. */
export function pick<T extends {id?:string;label?:string}>(list:readonly T[],id:string):T{const found=list.find(x=>x.id===id||x.label===id);assert.ok(found,`fixture case ${id} missing`);return found;}
export const GENERIC=enrollBegin.refusal.body;
export const LEGACY={origin:origins.legacyAuthority.webOrigin,rpId:origins.legacyAuthority.rpId};
export const keysOf=(v:unknown)=>Object.keys(v as object).sort();
export const label=(id:string)=>pick(credentials.expectations,id).label;

// ---------- harness ----------
type StoreRow={id:string;revision:number;lifecycle?:string;remote?:Envelope};
export type StoreJson={epoch:number;authRun:{generation:number};remote?:Envelope;accounts:StoreRow[]}&Record<string,unknown>;
/** Maps fixture-relative epoch/generation/accountRevision onto a live store. The +1 accounts for the auth-run generation
 *  the next host session opens (ensureAuthRunOpen), so rows marked "current" stay current after open. nextRun=false maps onto a
 *  snapshot taken after that bump (openStore). */
export function rebase(envelope:Envelope,store:StoreJson,accountRevision:number,nextRun=true):Envelope{
 const de=store.epoch-credentials.store.epoch,dg=store.authRun.generation+(nextRun?1:0)-credentials.store.authRunGeneration,dr=accountRevision-credentials.account.revision,e=structuredClone(envelope);
 for(const c of e.credentials){c.epoch+=de;c.generation+=dg;}for(const i of e.invitations){i.epoch+=de;i.generation+=dg;i.accountRevision+=dr;}return e;
}
/** 04b seeds the default registered person (accounts[1], provisioned first). */
export const defaultRow=(s:StoreJson)=>s.accounts[1];
export const seedPerson=(envelope:Envelope)=>(s:StoreJson):StoreJson=>({...s,accounts:s.accounts.map((a,i)=>i===1?{...a,lifecycle:'active',remote:rebase(envelope,s,a.revision)}:a)});
export function newBrowserKey(){const jwk=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'jwk'});return Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]).toString('base64url');}
/** privateListenerFixture with a fixed clock (credentials.clock) and an optional one-shot store seed applied at the next open. */
export async function listener04b(t:test.TestContext,seed?:(s:StoreJson)=>StoreJson,extra:Partial<IdentityRuntimeOptions>={}){
 let at=credentials.clock,pending:typeof seed=undefined;
 const io:IdentityIO={read:async d=>{const bytes=await durableIdentityIO.read(d);if(!pending||bytes===null)return bytes;const next=JSON.stringify(pending(JSON.parse(bytes) as StoreJson));pending=undefined;await durableIdentityIO.write(d,next);return next;},write:durableIdentityIO.write};
 const f=await privateListenerFixture(t,{now:()=>at,io,...extra});let admin=f.admin;
 // A default registered person is the 04b subject, and a seed is applied by one reopen.
 const person=(await f.identity.provisionRegisteredAccount(admin,f.binding,{displayName:'Synthetic 04b',expectedRevision:f.identity.snapshot()!.revision})).id as ContentPrincipal;
 const api={
  get identity(){return f.identity;},get admin(){return admin;},binding:f.binding,root:f.root,request:f.request,identityDir:path.join(f.root,'identity'),
  advance:(ms:number)=>{at+=ms;},now:()=>at,
  /** Close, optionally seed, reopen and issue a fresh local admin (restart never revives the old one). */
  async reopen(next?:(s:StoreJson)=>StoreJson){pending=next;if(admin!==f.admin)admin.release(); // rb3-r5: a seeded fixture reopens twice
  await f.restart();const host=await f.identity.issueHostSession({description:'04b fixture'});admin=f.identity.admit(host.token,'admin')!;t.after(()=>admin.release());},
  person,
  envelope(account:ContentPrincipal=person):Envelope{const s=f.identity.snapshot()! as unknown as StoreJson;return s.accounts.find(a=>a.id===account)!.remote!;}, // ruling 16: registered rows only
  async provision(name:string){const a=await f.identity.provisionRegisteredAccount(admin,f.binding,{displayName:name,expectedRevision:f.identity.snapshot()!.revision});return a.id as ContentPrincipal;},
  async beginEnroll(account:ContentPrincipal=person,browserKey=newBrowserKey()){const invite=await f.identity.prepareRemoteInvitation(admin,undefined,account);const r=await f.request('POST','/enroll/begin',{invitation:invite.secret,browserKey});return {...r,browserKey,invite};},
  /** begin -> finish with an authenticator bound to the handle the begin returned (PC7(a)); finish origin overridable. */
  async enroll(account?:ContentPrincipal,origin?:string){
   const b=await api.beginEnroll(account);assert.equal(b.status,200,b.text);const auth=authenticatorFixture(b.value.data.userHandle);
   const r=await f.request('POST','/enroll/finish',{id:b.value.data.id,response:auth.registration(b.value.data.challenge,origin?{origin}:{})});assert.equal(r.status,200,r.text);
   return {begin:b.value.data as Record<string,unknown>&{userHandle:string},auth,pending:r.value.data as {id:string;readBack:string;expiresAt:number},finish:r};
  },
  async approve(p:{id:string;readBack:string},account:ContentPrincipal=person){await f.identity.approveRemoteCredential(admin,p.id,p.readBack,undefined,account);},
  async enrolled(account?:ContentPrincipal,origin?:string){const e=await api.enroll(account,origin);await api.approve(e.pending,account);return e;},
  /** /login/begin (discoverable unless credentialId) -> /login/finish with a fresh browser key per attempt. */
  async login(auth:ReturnType<typeof authenticatorFixture>,opts:{credentialId?:string;origin?:string;userHandle?:string|null;counter?:number}={}){
   const browserKey=newBrowserKey(),b=await f.request('POST','/login/begin',{browserKey,...(opts.credentialId?{credentialId:opts.credentialId}:{})});assert.equal(b.status,200,b.text);
   const a=auth.authentication(b.value.data.challenge,opts.origin?{origin:opts.origin}:{},5,opts.counter??1);
   if(opts.userHandle===null)delete (a.response as {userHandle?:string}).userHandle;else if(opts.userHandle!==undefined)a.response.userHandle=opts.userHandle;
   const r=await f.request('POST','/login/finish',{id:b.value.data.id,response:a});return {begin:b,finish:r};
  },
 };
 if(seed)await api.reopen(seed);
 return api;
}
/** Writes a store JSON (plus the restore evidence open() requires, copied from a live listener's identity directory) into a fresh
 *  directory and opens a bare runtime: the public "store load" outcome plus proof the store file was not rewritten. */
export async function openStore(t:test.TestContext,store:StoreJson,evidenceFrom:string){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'w62-04b-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 await fs.copyFile(path.join(evidenceFrom,IDENTITY_RESTORE_FILE),path.join(dir,IDENTITY_RESTORE_FILE));
 const bytes=JSON.stringify(store);await durableIdentityIO.write(dir,bytes);
 const rt=createIdentityRuntime({directory:dir,listenerAudience:'host-local',remotePreview:true,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})},now:()=>credentials.clock});
 const status=await rt.open(),loaded=rt.snapshot();await rt.close({timeoutMs:1000});
 return {status,loaded,unchanged:await durableIdentityIO.read(dir)===bytes};
}
