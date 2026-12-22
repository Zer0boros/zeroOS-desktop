/** rb3-r4 (Owner ruling 6, Auditor FA-o): per-person "Can invite" (canInvite) on the roles record, set only by the Mac
 *  admin through /identity/users-access set-invite; invite from any phone or desktop browser needs an active Super with
 *  canInvite; /context capabilities.invite; no Owner-phone re-invite. Actual Identity, HostEntry and handler; only the
 *  authenticator, the native confirmation and the lifecycle owner are synthetic (same harness as rb3SuperRoles.test.ts). */
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import {PassThrough} from 'node:stream';import {randomBytes,createHash,createHmac} from 'node:crypto';
const power:{lifecycle:string;restarts:number;stops:number}={lifecycle:'ready',restarts:0,stops:0};
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:power.lifecycle}),restart:async()=>{power.restarts++;return {lifecycle:'ready'};},stop:()=>{power.stops++;return {lifecycle:'stopping'};}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const {personRoles,parseIdentityStore}=await import('./identity.js');type IdentityStore=import('./identity.js').IdentityStore;
const {HostEntry,requiresFreshAuthentication,isInviteGrantEffect}=await import('./hostEntry.js');
type Fixture=Awaited<ReturnType<typeof registeredAdmissionFixture>>;
const tick=()=>new Promise(r=>setImmediate(r));
/** Test stand-in for Helper2's handles: HMAC over (viewing session id, account, credential id) under a per-process key.
 *  The "RE-CHECKS" test below swaps in a lying resolver so identity.ts's own re-checks are exercised. Replaced by the real
 *  `resolvePhoneDeviceHandle` in production (createPrivateHandler wires it; the INTEGRATION WIRING test uses the real one). */
const handleKey=randomBytes(32);
const mintHandle=(sessionId:string,account:string,credentialId:string)=>'dh_'+createHmac('sha256',handleKey).update(JSON.stringify(['test-device-handle',sessionId,account,credentialId])).digest('base64url').slice(0,32);
/** Mirrors Helper2 delta2 `resolvePhoneDeviceHandle` (routes/helper2Rb3.ts, X N-2): scope {caller, superLive} read live at
 *  resolve time; a Super reaches registered people's devices, anyone else only their own. */
const testResolvePhoneDevice=(rt:{snapshot():IdentityStore|null},ticket:{session:{id:string;account:string}},value:unknown)=>{
 const store=rt.snapshot();if(!store||typeof value!=='string'||!/^dh_[A-Za-z0-9_-]{32}$/.test(value))return null;
 const caller=ticket.session.account,superLive=personRoles(store,caller as never)?.super===true;
 for(const a of store.accounts){if((a as {template?:string}).template!=='User'||!(superLive||a.id===caller))continue;
  for(const c of (a as {remote?:{credentials?:{id:string}[]}}).remote?.credentials??[])if(mintHandle(ticket.session.id,a.id,c.id)===value)return {account:a.id,credentialId:c.id};}
 return null;};

/** Native confirmation through the actual HostEntry (the production confirmEffect owner). Only the Mac app is synthetic:
 *  it answers each prompt with 'approve-fresh' (a new local authentication, `fresh`), plain 'approve' (session unlock)
 *  or 'deny' (`refuse`), the RB3 L1 decision shape. Freshness is decided by HostEntry.respond on the server. */
async function setup(t:test.TestContext,names=['Synthetic A','Synthetic B','Synthetic C'],devices=true,extra:Record<string,unknown>={}){
 const signedOut:{account:string;credentialId:string}[]=[];
 const native={fresh:true,prompts:[] as string[],refuse:false,answers:[] as boolean[],during:null as null|((target:string)=>Promise<void>|void)};
 const bound={storeId:'',epoch:0},host=new HostEntry({storeId:()=>bound.storeId,now:()=>Date.now(),epoch:()=>bound.epoch,onLoss:()=>{}}),pipe=new PassThrough();host.attach(pipe);
 const key=randomBytes(32).toString('base64url');pipe.write(JSON.stringify({v:1,key})+'\n');const headers={'x-zeroos-host-key':key};t.after(()=>host.close());
 const confirmEffect=async(b:Parameters<NonNullable<InstanceType<typeof HostEntry>['confirmEffect']>>[0])=>{
  native.prompts.push(b.effect.target);if(native.during){const d=native.during;native.during=null;await d(b.effect.target);}bound.storeId=b.storeId;bound.epoch=b.epoch;const p=host.confirmEffect(b);await tick();
  const q=host.poll(headers) as {id:string;digest:string}|undefined;
  if(q)native.answers.push(host.respond(headers,{id:q.id,digest:q.digest,decision:native.refuse?'deny':native.fresh?'approve-fresh':'approve'}));
  return p;};
 const f=await registeredAdmissionFixture(t,undefined,{nativeConfirmation:{confirm:async()=>({valid:()=>true}),confirmEffect},...(devices?{resolvePhoneDevice:testResolvePhoneDevice as never,deviceRegistry:{signedOut:(i:{account:string;credentialId:string})=>{signedOut.push({...i});}}}:{}),...extra},names);
 const clients=[];for(const a of f.accounts){const c=f.client(a.id);await c.enroll();await c.login();clients.push(c);}
 native.prompts.length=0;signedOut.length=0;return {f,native,clients,signedOut};
}
/** The handle a phone view would show to `viewer` (its current session) for one of `account`'s devices. */
const row=(f:Fixture,id:string)=>f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===id)!;
const mac=(f:Fixture,action:string,id:string,extra:Record<string,unknown>)=>{const r=row(f,id);return f.identity.hostManage(f.admin,{action,targetId:id,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision,...(action.startsWith('set-')?{rolesRevision:r.rolesRevision}:{}),...extra},f.binding);};
const board=async(c:ReturnType<Fixture['client']>['request'])=>{const r=await c('GET','/users');assert.equal(r.status,200,r.text);return r.value.data;};
const phone=async(c:ReturnType<Fixture['client']>,action:string,id:string,extra:Record<string,unknown>={})=>{const b=await board(c.request),p=b.people.find((v:{id:string})=>v.id===id);return c.request('POST','/users/actions',{version:1,action,grantRevision:b.grantRevision,...(p?{targetId:id,accountRevision:p.accountRevision,remoteRevision:p.remoteRevision,...(action==='set-feature'?{rolesRevision:p.rolesRevision}:{})}:{targetId:id,accountRevision:1,remoteRevision:1}),...extra});};


const caps=async(c:{request:ReturnType<Fixture['client']>['request']})=>{const r=await c.request('GET','/context');assert.equal(r.status,200,r.text);return r.value.data.capabilities;};
const invite=async(c:ReturnType<Fixture['client']>,name:string)=>{const b=await board(c.request);return c.request('POST','/users/actions',{version:1,action:'invite',grantRevision:b.grantRevision,displayName:name,expectedRevision:b.revision});};
const rawEnroll=async(f:Fixture,id:string,secret:string)=>{const c=f.client(id as never);
 const begun=await c.request('POST','/enroll/begin',{invitation:secret,browserKey:c.browserKey},false);assert.equal(begun.status,200,begun.text);c.auth.userHandle=begun.value.data.userHandle;
 const done=await c.request('POST','/enroll/finish',{id:begun.value.data.id,response:c.auth.registration(begun.value.data.challenge)},false);assert.equal(done.status,200,done.text);
 return {c,credentialId:done.value.data.id as string,readBack:done.value.data.readBack as string};};
const OPAQUE={ok:false,error:{message:'Personal request unavailable.'}};

test('rb3-r4 canInvite: ON needs a fresh Mac authentication (approve-fresh), OFF is session-covered; labels and activity',async t=>{
 const {f,native}=await setup(t,['Synthetic A']);const [a]=f.accounts.map(x=>x.id);
 assert.equal(requiresFreshAuthentication({kind:'identity.remote',target:`${a}: allow invite`}),true);assert.equal(isInviteGrantEffect({kind:'identity.remote',target:`${a}: allow invite`}),true);
 assert.equal(requiresFreshAuthentication({kind:'identity.remote',target:`${a}: disallow invite`}),false,'OFF is covered by the unlocked session');
 assert.equal(row(f,a).canInvite,false,'a missing field reads false');assert.equal(personRoles(f.identity.snapshot()!,a)!.canInvite,undefined);
 await mac(f,'set-super',a,{super:true});
 native.fresh=false;native.prompts.length=0;await assert.rejects(mac(f,'set-invite',a,{canInvite:true}));assert.deepEqual(native.prompts,[`${a}: allow invite`]);assert.equal(row(f,a).canInvite,false,'plain approve does not turn it on');
 native.fresh=true;native.prompts.length=0;assert.deepEqual(await mac(f,'set-invite',a,{canInvite:true}),{status:'confirmed',targetId:a});assert.deepEqual(native.prompts,[`${a}: allow invite`]);
 assert.equal(row(f,a).canInvite,true);assert.equal(personRoles(f.identity.snapshot()!,a)!.canInvite,true);assert.equal(f.identity.snapshot()!.activity.at(-1)!.kind,'invite-granted');
 native.fresh=false;native.prompts.length=0;assert.deepEqual(await mac(f,'set-invite',a,{canInvite:false}),{status:'confirmed',targetId:a});assert.deepEqual(native.prompts,[`${a}: disallow invite`]);
 assert.equal(row(f,a).canInvite,false);assert.equal(personRoles(f.identity.snapshot()!,a)!.canInvite,undefined,'OFF removes the field');assert.equal(f.identity.snapshot()!.activity.at(-1)!.kind,'invite-revoked');
 assert.doesNotThrow(()=>parseIdentityStore(JSON.stringify(f.identity.snapshot())));
});

test('rb3-r4 canInvite: only for an active Super; Super off, block and retire each clear or refuse it; the parser holds the rule',async t=>{
 const {f,native}=await setup(t,['Synthetic A','Synthetic B']);const [a,b]=f.accounts.map(x=>x.id);native.fresh=true;
 await assert.rejects(mac(f,'set-invite',b,{canInvite:true}));assert.equal(row(f,b).canInvite,false,'cannot be turned on for a non-Super');
 await assert.rejects(mac(f,'set-invite',a,{canInvite:'yes'}));await assert.rejects(mac(f,'set-invite',a,{}));
 // Super off clears it.
 await mac(f,'set-super',a,{super:true});await mac(f,'set-invite',a,{canInvite:true});await mac(f,'set-super',a,{super:false});
 assert.equal(row(f,a).canInvite,false,'Super off clears');assert.equal(personRoles(f.identity.snapshot()!,a)!.canInvite,undefined);
 await mac(f,'set-super',a,{super:true});assert.equal(row(f,a).canInvite,false,'Super back on does not bring it back');
 // Block clears it and it cannot be set while blocked.
 await mac(f,'set-invite',a,{canInvite:true});await mac(f,'block',a,{});assert.equal(row(f,a).canInvite,false,'block clears');
 await assert.rejects(mac(f,'set-invite',a,{canInvite:true}));assert.equal(row(f,a).canInvite,false);
 await f.identity.hostManage(f.admin,{action:'unblock',targetId:a},f.binding);assert.equal(row(f,a).canInvite,false,'unblock does not bring it back');
 // Retire (and any non-active lifecycle), non-Super or blocked: a stored canInvite is refused by the parser.
 await mac(f,'set-invite',a,{canInvite:true});const good=f.identity.snapshot()!;assert.doesNotThrow(()=>parseIdentityStore(JSON.stringify(good)));
 const variant=(edit:(s:{accounts:{id:string;lifecycle:string;remote?:{blocked:boolean}}[];roles:{id:string;super:boolean;canInvite?:unknown}[]})=>void)=>{const s=structuredClone(good) as never;edit(s);return JSON.stringify(s);};
 assert.throws(()=>parseIdentityStore(variant(s=>{s.accounts.find(x=>x.id===a)!.lifecycle='retired';})),'retired keeps no canInvite');
 assert.throws(()=>parseIdentityStore(variant(s=>{s.roles.find(x=>x.id===a)!.super=false;})),'non-Super keeps no canInvite');
 assert.throws(()=>parseIdentityStore(variant(s=>{s.accounts.find(x=>x.id===a)!.remote!.blocked=true;})),'blocked keeps no canInvite');
 assert.throws(()=>parseIdentityStore(variant(s=>{s.roles.find(x=>x.id===a)!.canInvite=false;})),'present means exactly true');
 assert.doesNotThrow(()=>parseIdentityStore(variant(s=>{delete s.roles.find(x=>x.id===a)!.canInvite;})),'older records without the field parse');
});

test('rb3-r4 Owner ruling 6: a Super without canInvite gets the opaque 403 on each phone invite form; with it the Super invites; capabilities.invite follows, the same on every device',async t=>{
 const {f,native,clients}=await setup(t,['Synthetic A','Synthetic B']);const [a]=f.accounts.map(x=>x.id),[sa,sb]=clients;native.fresh=true;
 assert.deepEqual(await caps(sa),{super:false,invite:false});
 await mac(f,'set-super',a,{super:true});await sa.login();
 const m=await mac(f,'invite',a,{}),dev=await rawEnroll(f,a,m.invitation!.secret);await mac(f,'approve',a,{credentialId:dev.credentialId,readBack:dev.readBack});await dev.c.login();
 assert.deepEqual(await caps(sa),{super:true,invite:false});assert.deepEqual(await caps(dev.c),{super:true,invite:false});
 const before=f.identity.snapshot()!.revision;
 const r1=await invite(sa,'No flag');assert.equal(r1.status,403,r1.text);assert.deepEqual(r1.value,OPAQUE);
 const r3=await phone(sa,'invite','person_unknownunknownunknown');assert.equal(r3.status,403,r3.text);
 const r2=await invite(dev.c,'No flag second');assert.equal(r2.status,403,r2.text);
 assert.equal(f.identity.snapshot()!.revision,before,'nothing written');
 await mac(f,'set-invite',a,{canInvite:true});await sa.login();await dev.c.login();
 assert.deepEqual(await caps(sa),{super:true,invite:true});assert.deepEqual(await caps(dev.c),{super:true,invite:true},'the same on the second device');
 assert.deepEqual(await caps(sb),{super:false,invite:false});
 const ok1=await invite(sa,'With flag');assert.equal(ok1.status,200,ok1.text);assert.ok(ok1.value.data.invitation.secret);
 const ok2=await invite(dev.c,'With flag second');assert.equal(ok2.status,200,ok2.text);
 assert.equal((await sb.request('POST','/users/actions',{version:1,action:'invite',grantRevision:1,displayName:'User',expectedRevision:1})).status,403,'a User never invites');
 // Turning it off (or Super off) removes it at once, on both devices.
 await mac(f,'set-invite',a,{canInvite:false});await sa.login();await dev.c.login();assert.deepEqual(await caps(dev.c),{super:true,invite:false});assert.equal((await invite(sa,'Off again')).status,403);
 await mac(f,'set-invite',a,{canInvite:true});await mac(f,'set-super',a,{super:false});await sa.login();assert.deepEqual(await caps(sa),{super:false,invite:false});assert.equal((await sa.request('GET','/users')).status,403,'no management without Super');assert.equal((await sa.request('POST','/users/actions',{version:1,action:'invite',grantRevision:1,displayName:'Super off',expectedRevision:f.identity.snapshot()!.revision})).status,403);assert.equal(row(f,a).canInvite,false);
 // The Mac admin can always invite.
 assert.ok((await mac(f,'invite',a,{})).invitation);
});

const remoteOf=(f:Fixture,id:string)=>(f.identity.snapshot()!.accounts.find(x=>x.id===id) as unknown as {remote:{invitations:unknown[];credentials:{id:string;state:string}[]}}).remote;
