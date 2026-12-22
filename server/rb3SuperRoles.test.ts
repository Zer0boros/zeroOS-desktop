/** RB3 L3 server roles: Super per person, Super scope, per-person restart/shutdown permission behind a server flag,
 *  per-person feature switches and the shared Personal route check. Actual Identity, handler and verifier; only the
 *  authenticator, the native confirmation and the lifecycle owner are synthetic. */
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import {PassThrough} from 'node:stream';import {randomBytes,createHash,createHmac} from 'node:crypto';
const power:{lifecycle:string;restarts:number;stops:number}={lifecycle:'ready',restarts:0,stops:0};
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:power.lifecycle}),restart:async()=>{power.restarts++;return {lifecycle:'ready'};},stop:()=>{power.stops++;return {lifecycle:'stopping'};}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const {createPrivateHandler,REMOTE_POWER_ROUTES}=await import('./privateListener.js');
const {privateRequestGuard,PRIVATE_HOST,PRIVATE_ORIGIN}=await import('./privateRequestGuard.js');
const {personRoles,personalRouteAllowed,parseIdentityStore}=await import('./identity.js');type IdentityStore=import('./identity.js').IdentityStore;
const {HostEntry,isSuperGrantEffect,isPowerGrantEffect,requiresFreshAuthentication}=await import('./hostEntry.js');
const {effectDescriptor}=await import('./nativeEffects.js');
const {resolvePhoneDeviceHandle}=await import('./routes/helper2Rb3.js');
const {DEFAULT_FEATURES,FEATURE_KEYS,SUPER_ACTIONS,featureForPersonalRoute,parseManagedDirectory}=await import('../shared/contracts/personalManagement.js');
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
const handleFor=(viewer:{sessionId:()=>string},account:string,credentialId:string)=>mintHandle(viewer.sessionId(),account,credentialId);
const row=(f:Fixture,id:string)=>f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===id)!;
const mac=(f:Fixture,action:string,id:string,extra:Record<string,unknown>)=>{const r=row(f,id);return f.identity.hostManage(f.admin,{action,targetId:id,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision,...(action.startsWith('set-')?{rolesRevision:r.rolesRevision}:{}),...extra},f.binding);};
const board=async(c:ReturnType<Fixture['client']>['request'])=>{const r=await c('GET','/users');assert.equal(r.status,200,r.text);return r.value.data;};
const phone=async(c:ReturnType<Fixture['client']>,action:string,id:string,extra:Record<string,unknown>={})=>{const b=await board(c.request),p=b.people.find((v:{id:string})=>v.id===id);return c.request('POST','/users/actions',{version:1,action,grantRevision:b.grantRevision,...(p?{targetId:id,accountRevision:p.accountRevision,remoteRevision:p.remoteRevision,...(action==='set-feature'?{rolesRevision:p.rolesRevision}:{})}:{targetId:id,accountRevision:1,remoteRevision:1}),...extra});};
/** Posts the action
 *  directly with the Mac view's revisions to show the refusal (403) without reading a board. */
const ownerPhone=(f:Fixture,c:ReturnType<Fixture['client']>,action:string,id:string,extra:Record<string,unknown>={})=>{const p=row(f,id);return c.request('POST','/users/actions',{version:1,action,grantRevision:0,targetId:id,accountRevision:p.accountRevision,remoteRevision:p.remoteRevision,...(action==='set-feature'?{rolesRevision:p.rolesRevision}:{}),...extra});};

test('defaults: nobody is Super, nobody may restart, baseline and Imagine on, BioVault off; nothing is stored for defaults',async t=>{
 const {f}=await setup(t,['Synthetic A']);const id=f.accounts[0].id;
 assert.deepEqual(DEFAULT_FEATURES,{chat:true,projects:true,library:true,memory:true,imagine:true,biovault:false});
 const r=row(f,id);assert.equal(r.super,false);assert.equal(r.canPower,false);assert.equal(r.superChangedAt,null);assert.deepEqual(r.features,DEFAULT_FEATURES);assert.equal(r.approvedCredentials,1);
 assert.equal(f.identity.snapshot()!.roles,undefined,'defaults never write a roles section');assert.equal(personRoles(f.identity.snapshot()!,id)!.revision,0);
});

test('set-super ON: Mac admin only, fresh native authentication enforced on the server, preconditions, stale and same value',async t=>{
 const {f,native,clients}=await setup(t);const [a,b]=f.accounts.map(x=>x.id);
 // Not fresh: the session unlock alone never grants Super (Auditor M1). Nothing changes.
 native.fresh=false;const before=f.identity.snapshot()!.revision;
 await assert.rejects(mac(f,'set-super',a,{super:true}),/NATIVE_EFFECT_REFUSED|Management|unavailable/);
 assert.equal(row(f,a).super,false);assert.equal(f.identity.snapshot()!.revision,before);assert.deepEqual(native.prompts,[`${a}: grant super`]);
 // Native refusal: nothing changes.
 native.fresh=true;native.refuse=true;await assert.rejects(mac(f,'set-super',a,{super:true}));assert.equal(row(f,a).super,false);native.refuse=false;
 // Non-admin: a phone ticket cannot use the Mac route, and the phone route has no set-super / set-power.
 const ticket=f.identity.admitRemote(clients[0].token(),false)!;try{await assert.rejects(f.identity.hostManage(ticket,{action:'set-super',targetId:b,accountRevision:1,remoteRevision:1,super:true},f.binding),/Local Admin required/);}finally{ticket.release();}
 // Stale revision and extra keys: refused, nothing changed.
 const r=row(f,a);await assert.rejects(f.identity.hostManage(f.admin,{action:'set-super',targetId:a,accountRevision:r.accountRevision+1,remoteRevision:r.remoteRevision,rolesRevision:r.rolesRevision,super:true},f.binding),/changed/);
 await assert.rejects(mac(f,'set-super',a,{super:true,role:'owner-super'}),/Management unavailable/);
 await assert.rejects(f.identity.hostManage(f.admin,{action:'set-super',targetId:'owner-personal',accountRevision:1,remoteRevision:1,super:true},f.binding),/Management unavailable/,'the Owner is never a role target');
 await assert.rejects(mac(f,'set-super',a,{super:'yes'}),/Management unavailable/);
 assert.equal(row(f,a).super,false);
 // Fresh: granted, durable, audited.
 native.prompts.length=0;assert.deepEqual(await mac(f,'set-super',a,{super:true}),{status:'confirmed',targetId:a});
 assert.deepEqual(native.prompts,[`${a}: grant super`]);const after=row(f,a);assert.equal(after.super,true);assert.equal(typeof after.superChangedAt,'number');assert.equal(after.canPower,false);
 assert.equal(f.identity.snapshot()!.activity.at(-1)!.kind,'super-granted');assert.doesNotThrow(()=>parseIdentityStore(JSON.stringify(f.identity.snapshot())));
 // Same value: confirmed, no prompt, no write.
 native.prompts.length=0;const rev=f.identity.snapshot()!.revision;assert.deepEqual(await mac(f,'set-super',a,{super:true}),{status:'confirmed',targetId:a});assert.deepEqual(native.prompts,[]);assert.equal(f.identity.snapshot()!.revision,rev);
 // Persisted across a reopen.
 await f.restart();assert.equal(personRoles(f.identity.snapshot()!,a)!.super,true);
});

test('set-super ON refuses a blocked person or one without an approved credential',async t=>{
 const {f}=await setup(t,['Synthetic A']);const a=f.accounts[0].id;
 const fresh=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'No device',expectedRevision:f.identity.snapshot()!.revision});
 assert.equal(row(f,fresh.id).approvedCredentials,0);await assert.rejects(mac(f,'set-super',fresh.id,{super:true}),/unavailable/);
 await mac(f,'block',a,{});assert.equal(row(f,a).status,'blocked');await assert.rejects(mac(f,'set-super',a,{super:true}),/unavailable/);
 assert.equal(row(f,a).super,false);
});

test('Super scope from the phone: list, invite as User, approve/decline, block/unblock, sign out, features; never the Owner, another Super, or a grant',async t=>{
 const {f,clients}=await setup(t);const [a,b,c]=f.accounts.map(x=>x.id),[sa,sb]=clients;
 // Before Super: no management at all.
 assert.equal((await sa.request('GET','/users')).status,403);assert.equal((await sa.request('GET','/context')).value.data.management,undefined);
 await mac(f,'set-super',a,{super:true});await mac(f,'set-invite',a,{canInvite:true});await sa.login();
 const context=(await sa.request('GET','/context')).value.data;assert.deepEqual(context.management.actions,[...SUPER_ACTIONS]);
 const list=await board(sa.request);assert.doesNotThrow(()=>parseManagedDirectory(list),'the phone contract parser accepts the role fields');assert.ok(list.people.some((p:{id:string})=>p.id===b));assert.equal(list.people.some((p:{id:string})=>p.id==='owner-personal'),false,'the Owner is not a managed row');
 // Invite as User only.
 const invited=await sa.request('POST','/users/actions',{version:1,action:'invite',grantRevision:list.grantRevision,displayName:'Invited by Super',expectedRevision:list.revision});assert.equal(invited.status,200,invited.text);
 assert.equal(personRoles(f.identity.snapshot()!,invited.value.data.targetId)!.super,false);
 const forged=await sa.request('POST','/users/actions',{version:1,action:'invite',grantRevision:list.grantRevision,displayName:'Forged',expectedRevision:(await board(sa.request)).revision,super:true});assert.equal(forged.status,403,'invite cannot carry a role');
 // Feature switches on a User.
 assert.equal((await phone(sa,'set-feature',b,{feature:'imagine',on:false})).status,200);assert.equal(row(f,b).features.imagine,false);
 assert.equal((await phone(sa,'set-feature',b,{feature:'imagine',on:false})).status,200,'same value is a no-op');
 assert.equal((await phone(sa,'set-feature',b,{feature:'nope',on:true})).status,403);assert.equal((await phone(sa,'set-feature',b,{feature:'memory',on:'yes'})).status,403);
 // Matrix decision 4: BioVault is switched by the Mac admin only, never by a Super (either direction).
 for(const on of [true,false])assert.equal((await phone(sa,'set-feature',b,{feature:'biovault',on})).status,403,'biovault '+on);assert.equal(row(f,b).features.biovault,false);
 assert.equal(f.identity.snapshot()!.activity.at(-1)!.kind,'feature-changed');assert.equal(f.identity.snapshot()!.activity.at(-1)!.target,`${b}: imagine off`);
 // Block, unblock and sign out a User.
 assert.equal((await phone(sa,'block',c)).status,200);assert.equal((await clients[2].request('GET','/context')).status,401);
 assert.equal((await phone(sa,'unblock',c)).status,200);assert.equal(row(f,c).status,'approved');assert.equal((await phone(sa,'unblock',c)).status,403,'unblock needs a blocked person');
 await clients[2].login();assert.equal((await phone(sa,'revoke-sessions',c)).status,200);assert.equal((await clients[2].request('GET','/context')).status,401);
 // Never grant Super or power from the phone.
 for(const [action,extra] of [['set-super',{super:true}],['set-power',{canPower:true}]] as const)assert.equal((await phone(sa,action,b,extra)).status,403,action);
 assert.equal(row(f,b).super,false);
 // Never act on the Owner.
 for(const action of ['block','revoke-sessions','unblock','set-feature'])assert.equal((await phone(sa,action,'owner-personal',action==='set-feature'?{feature:'projects',on:false}:{})).status,403,action);
 // Never act on another Super (or on themselves).
 await mac(f,'set-super',b,{super:true});await sb.login();
 for(const [action,extra] of [['block',{}],['revoke-sessions',{}],['set-feature',{feature:'projects',on:true}]] as const){assert.equal((await phone(sa,action,b,extra)).status,403,action);assert.equal((await phone(sa,action,a,extra)).status,403,'self '+action);}
 assert.equal(row(f,b).status,'approved');assert.equal((await sb.request('GET','/context')).status,200);
});

test('Super OFF ends that person\'s sessions, removes management, clears canPower; block keeps Super and clears canPower',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B']);const [a,b]=f.accounts.map(x=>x.id),[sa,sb]=clients;
 await mac(f,'set-super',a,{super:true});await mac(f,'set-power',a,{canPower:true});await sa.login();
 assert.equal(row(f,a).canPower,true);assert.equal((await sa.request('GET','/users')).status,200);
 const begun=await sa.request('POST','/login/begin',{credentialId:sa.auth.id,browserKey:sa.browserKey},false);assert.equal(begun.status,200);
 assert.deepEqual(await mac(f,'set-super',a,{super:false}),{status:'confirmed',targetId:a});
 const r=row(f,a);assert.equal(r.super,false);assert.equal(r.canPower,false);assert.equal(f.identity.snapshot()!.activity.at(-1)!.kind,'super-revoked');
 assert.equal((await sa.request('GET','/context')).status,401,'every session of that person ended');
 const finish=await sa.request('POST','/login/finish',{id:begun.value.data.id,response:sa.auth.authentication(begun.value.data.challenge,{},5,99)},false);assert.equal(finish.status,403,'a pending sign-in challenge is gone too');
 await sa.login();assert.equal((await sa.request('GET','/users')).status,403,'a new session has no management');assert.equal((await sb.request('GET','/context')).status,200,'other people keep their sessions');
 // Block keeps the stored Super flag (contract L67), clears canPower; unblock does not restore power.
 await mac(f,'set-super',b,{super:true});await mac(f,'set-power',b,{canPower:true});await mac(f,'block',b,{});
 assert.equal(row(f,b).super,true);assert.equal(row(f,b).canPower,false);await f.identity.hostManage(f.admin,{action:'unblock',targetId:b},f.binding);assert.equal(row(f,b).canPower,false);assert.equal(row(f,b).super,true,'unblock keeps the stored flag; the Mac admin decides again');
});

test('set-power: Super only, fresh authentication for ON, default off; roles parser refuses canPower without Super',async t=>{
 const {f,native}=await setup(t,['Synthetic A']);const a=f.accounts[0].id;
 await assert.rejects(mac(f,'set-power',a,{canPower:true}),/Power requires Super/);
 await mac(f,'set-super',a,{super:true});native.fresh=false;await assert.rejects(mac(f,'set-power',a,{canPower:true}));assert.equal(row(f,a).canPower,false);
 native.fresh=true;native.prompts.length=0;assert.deepEqual(await mac(f,'set-power',a,{canPower:true}),{status:'confirmed',targetId:a});assert.deepEqual(native.prompts,[`${a}: grant power`]);
 assert.equal(f.identity.snapshot()!.activity.at(-1)!.kind,'power-granted');
 native.fresh=false;native.prompts.length=0;await mac(f,'set-power',a,{canPower:false});assert.deepEqual(native.prompts,[`${a}: revoke power`],'OFF is covered by the unlock');assert.equal(row(f,a).canPower,false);
 const bad=structuredClone(f.identity.snapshot()!) as any;bad.roles=[{...personRoles(f.identity.snapshot()!,a),super:false,canPower:true,revision:9}];
 assert.throws(()=>parseIdentityStore(JSON.stringify(bad)));bad.roles=[{...personRoles(f.identity.snapshot()!,a),revision:9,extra:1}];assert.throws(()=>parseIdentityStore(JSON.stringify(bad)));
});

test('remote power routes: flag off refuses for everybody; flag on gates on Super + canPower and uses the lifecycle owner',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B']);const [a,b]=f.accounts.map(x=>x.id),[sa,sb]=clients;
 assert.equal(REMOTE_POWER_ROUTES,false,'shipped default is off');
 await mac(f,'set-super',a,{super:true});await mac(f,'set-power',a,{canPower:true});await sa.login();
 power.restarts=0;power.stops=0;
 // Flag off (shipped composition): the route does not exist, even for a Super with the permission.
 for(const target of ['/power/restart','/power/shutdown'])assert.equal((await sa.request('POST',target,{confirm:target.slice(7).replace('shutdown','shutdown')})).status,403,target);
 const req=(target:string)=>({method:'POST',url:target,rawHeaders:['host',PRIVATE_HOST,'origin',PRIVATE_ORIGIN,'content-type','application/json','content-length','2','x-zeroos-personal','1']});
 assert.throws(()=>privateRequestGuard(req('/power/restart')));assert.equal(privateRequestGuard(req('/power/restart'),false,undefined,true).kind,'protected');
 // Flag on: a handler composed with remotePower:true.
 const on=createPrivateHandler(f.identity,f.binding,{'/':'s','/personal.js':'','/personal.css':''},undefined,{remotePower:true});
 const send=async(c:typeof sa,target:string,body:unknown)=>{const {Readable}=await import('node:stream');const {EventEmitter}=await import('node:events');const raw=JSON.stringify(body);
  const headers={host:PRIVATE_HOST,origin:PRIVATE_ORIGIN,'content-type':'application/json','content-length':String(Buffer.byteLength(raw)),'x-zeroos-personal':'1',cookie:'__Host-zeroos_personal='+c.token(),'x-zeroos-proof':c.proof('POST',target,raw)};
  const rq=Object.assign(Readable.from([Buffer.from(raw)]),{method:'POST',url:target,headers,rawHeaders:Object.entries(headers).flat()});let status=0,text='';
  const rs=Object.assign(new EventEmitter(),{writableEnded:false,destroy:()=>rs,setHeader:()=>{},writeHead:(s:number)=>{status=s;},end:(s:string)=>{text=s;}});await on(rq as never,rs as never);return {status,value:text?JSON.parse(text):null};};
 assert.equal((await send(sb,'/power/restart',{confirm:'restart'})).status,403,'a User may not restart');
 assert.equal((await send(sa,'/power/restart',{})).status,403,'explicit confirm word required');
 assert.equal((await send(sa,'/power/restart',{confirm:'shutdown'})).status,403);
 const ok=await send(sa,'/power/restart',{confirm:'restart'});assert.equal(ok.status,202);assert.deepEqual(ok.value.data,{action:'restart',accepted:true,lifecycle:'ready'});await tick();assert.equal(power.restarts,1);
 power.lifecycle='off';assert.equal((await send(sa,'/power/restart',{confirm:'restart'})).status,409,'restart needs a running zeroOS');power.lifecycle='ready';
 assert.equal((await send(sa,'/power/shutdown',{confirm:'shutdown'})).status,202);await tick();assert.equal(power.stops,1);
 // Permission off again: refused.
 await mac(f,'set-power',a,{canPower:false});assert.equal((await send(sa,'/power/restart',{confirm:'restart'})).status,401);
 // X review L4 (M15): a LIVE fresh session of a Super without canPower is still refused by authorizePower itself.
 await sa.login();assert.equal((await send(sa,'/power/restart',{confirm:'restart'})).status,403,'Super without canPower, live session');assert.equal((await send(sa,'/power/shutdown',{confirm:'shutdown'})).status,403);
 await mac(f,'set-power',a,{canPower:true});await mac(f,'set-super',a,{super:false});await sa.login();assert.equal((await send(sa,'/power/restart',{confirm:'restart'})).status,403,'Super off clears power');
 assert.equal(power.restarts,1);assert.equal(power.stops,1);void b;
});

test('per-person feature switches gate the private listener and dispatch through one shared check',async t=>{
 const {f,clients}=await setup(t,['Synthetic A']);const a=f.accounts[0].id,[sa]=clients;
 assert.equal((await sa.request('GET','/conversations?access=user')).status,200);assert.equal((await sa.request('GET','/projects')).status,200);
 for(const on of [false,true])await assert.rejects(mac(f,'set-feature',a,{feature:'chat',on}),/Management unavailable/);
 await assert.rejects(mac(f,'set-feature',a,{feature:'projects',on:false}));assert.equal((await sa.request('GET','/projects')).status,200);assert.equal((await sa.request('GET','/conversations?access=user')).status,200,'baseline Chat remains available');
 await assert.rejects(mac(f,'set-feature',a,{feature:'shell',on:true}));
 // Shared check: a person follows the switches; unmapped routes are never Personal routes.
 const ticket=f.identity.admitRemote(sa.token(),false)!;try{
  const {resolveContentPartition}=await import('./contentPartition.js'),scope=await resolveContentPartition(ticket,f.binding);
  assert.equal(personalRouteAllowed(scope,'/conversations'),true);assert.equal(personalRouteAllowed(scope,'/projects'),true);assert.equal(personalRouteAllowed(scope,'/memory'),false);
  assert.equal(personalRouteAllowed({...scope,principal:'owner-personal'},'/projects'),false,'rb3-r5 A1/A2: no owner-personal skip');assert.equal(personalRouteAllowed({...scope,principal:'local-admin' as never},'/projects'),false);
  // dispatch.ts:82 fix: a registered person's scope is held to the Personal route set and the switches.
  const {dispatchRoutes}=await import('./routes/dispatch.js');
  const run=async(method:string,url:string)=>{let status=0;const handled=await dispatchRoutes({contentScope:scope,req:{method,headers:{}},res:{},url:new URL('http://127.0.0.1'+url),sendJson:(_r:unknown,s:number)=>{status=s;}} as never,[]);return {handled,status};};
  assert.deepEqual(await run('GET','/memory'),{handled:true,status:403},'not a Personal route');
  assert.notEqual((await run('GET','/projects')).status,403,'baseline Projects admitted');
  assert.notEqual((await run('GET','/conversations?access=user')).status,403,'allowed route passes the partition check (no handler here: not found)');
 }finally{ticket.release();}
 assert.equal(featureForPersonalRoute('/chat/requests?requestId=x'),'chat');assert.equal(featureForPersonalRoute('/projects/members?projectId=x'),'projects');assert.equal(featureForPersonalRoute('/users'),null);
});

test('HostEntry: grant super / grant power needs approve-fresh; plain approve refuses; other effects unchanged',async()=>{
 const epoch=1;const storeId='11111111-1111-4111-8111-111111111111',host=new HostEntry({storeId:()=>storeId,now:()=>Date.now(),epoch:()=>epoch,onLoss:()=>{}});const pipe=new PassThrough();host.attach(pipe);
 const key=randomBytes(32).toString('base64url');pipe.write(JSON.stringify({v:1,key})+'\n');const headers={'x-zeroos-host-key':key};
 try{
  const id='person_'+'a'.repeat(32);assert.equal(isSuperGrantEffect({kind:'identity.remote',target:`${id}: grant super`}),true);assert.equal(isPowerGrantEffect({kind:'identity.remote',target:`${id}: grant power`}),true);
  assert.equal(requiresFreshAuthentication({kind:'identity.remote',target:`${id}: revoke super`}),false);assert.equal(requiresFreshAuthentication({kind:'identity.remote',target:`${id}: feature chat off`}),false);
  const ask=(target:string)=>host.confirmEffect({operationId:'op',sessionId:'s',actor:'local-admin',context:'admin',accountRevision:1,storeId,epoch,effect:effectDescriptor('identity.remote',target,'d',{target})});
  let p=ask(`${id}: grant super`),q=host.poll(headers)!;assert.equal(host.respond(headers,{id:q.id,digest:q.digest,decision:'approve'}),false);assert.equal(await p,null);
  p=ask(`${id}: grant super`);q=host.poll(headers)!;assert.equal(host.respond(headers,{id:q.id,digest:q.digest,decision:'approve-fresh'}),true);const proof=await p;assert.equal(proof?.valid(),true);
  p=ask(`${id}: revoke super`);q=host.poll(headers)!;assert.equal(host.respond(headers,{id:q.id,digest:q.digest,decision:'approve'}),true);assert.equal((await p)?.valid(),true,'revoking is covered by the session unlock');
  const sk=randomBytes(32).toString('base64url');p=host.confirmEffect({operationId:'op',sessionId:'s',actor:'local-admin',context:'admin',accountRevision:1,storeId,epoch,sessionKey:sk,effect:effectDescriptor('identity.remote',`${id}: approve`,'d',{target:`${id}: approve`})});q=host.poll(headers)!;
  assert.equal((q as unknown as {session:string}).session,createHash('sha256').update(sk).digest('hex'),'RB3 L1 session tag');host.respond(headers,{id:q.id,digest:q.digest,decision:'deny'});assert.equal(await p,null);
  p=ask(`${id}: grant power`);q=host.poll(headers)!;assert.equal(host.respond(headers,{id:q.id,digest:q.digest,decision:'approve-sometimes'}),false);host.respond(headers,{id:q.id,digest:q.digest,decision:'deny'});assert.equal(await p,null);
 }finally{host.close();}
});
// RB3 L3 (0007): GET /context carries the signed-in person's own `features` and `canPower`, read live, and nothing of anyone else.
const CONTEXT_KEYS=['canPower','capabilities','displayName','features','label','powerAvailable','principal','repliesAvailable','sessionId'];
test('0007 /context: a default person gets the default switches and no restart permission, and only their own fields',async t=>{
 const {f,clients}=await setup(t,['Synthetic A']);const a=f.accounts[0].id;
 const r=await clients[0].request('GET','/context');assert.equal(r.status,200,r.text);const data=r.value.data;
 assert.deepEqual(Object.keys(data).sort(),CONTEXT_KEYS,'no management for a User; nothing else added');
 assert.equal(data.principal,a);assert.deepEqual(data.features,DEFAULT_FEATURES);assert.deepEqual(Object.keys(data.features).sort(),[...FEATURE_KEYS].sort());assert.equal(data.canPower,false);
 const act=await clients[0].request('GET','/context?activity=user');assert.equal(act.status,200);assert.deepEqual(act.value.data.features,DEFAULT_FEATURES);assert.equal(act.value.data.canPower,false);
});
test('0007 /context: changed switches and Super+canPower show live for that person only; other people see only their own defaults',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B']);const [a,b]=f.accounts.map(x=>x.id),[sa,sb]=clients;
 await mac(f,'set-feature',a,{feature:'imagine',on:false});await mac(f,'set-feature',a,{feature:'library',on:true});await mac(f,'set-feature',a,{feature:'biovault',on:true});
 let ctx=(await sa.request('GET','/context')).value.data;assert.deepEqual(ctx.features,{...DEFAULT_FEATURES,imagine:false,library:true,biovault:true},'same session, live');assert.equal(ctx.canPower,false);
 await mac(f,'set-super',a,{super:true});await mac(f,'set-power',a,{canPower:true});await sa.login();
 ctx=(await sa.request('GET','/context')).value.data;assert.equal(ctx.canPower,true);assert.ok(ctx.management,'Super keeps management');assert.deepEqual(ctx.features,{...DEFAULT_FEATURES,imagine:false,library:true,biovault:true});
 const other=(await sb.request('GET','/context'));assert.equal(other.status,200);const od=other.value.data;
 assert.deepEqual(Object.keys(od).sort(),CONTEXT_KEYS);assert.equal(od.principal,b);assert.deepEqual(od.features,DEFAULT_FEATURES);assert.equal(od.canPower,false);
 assert.equal(other.text.includes(a),false,'no other person\'s id anywhere in the reply');
 assert.equal((await sa.request('GET','/context')).text.includes(b),false);
 await mac(f,'set-feature',b,{feature:'imagine',on:false});assert.deepEqual((await sa.request('GET','/context')).value.data.features,{...DEFAULT_FEATURES,imagine:false,library:true,biovault:true},'B\'s change does not reach A');
 assert.deepEqual((await sb.request('GET','/context')).value.data.features,{...DEFAULT_FEATURES,imagine:false});
 await mac(f,'set-power',a,{canPower:false});assert.equal((await sa.request('GET','/context')).status,401,'a role change ends the old session (0002)');await sa.login();assert.equal((await sa.request('GET','/context')).value.data.canPower,false,'cleared');
});
test('0007 /context: a blocked, signed-out or never-approved person gets the generic refusal and no switches',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B']);const [a]=f.accounts.map(x=>x.id),[sa]=clients;
 await mac(f,'set-feature',a,{feature:'library',on:true});await mac(f,'block',a,{});
 for(const target of ['/context','/context?activity=user']){const r=await sa.request('GET',target);assert.equal(r.status,401);assert.equal(r.text.includes('features'),false);assert.equal(r.text.includes('canPower'),false);}
 const pending=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic Pending',expectedRevision:f.identity.snapshot()!.revision});
 const pc=f.client(pending.id),r=await pc.request('GET','/context');assert.equal(r.status,403);assert.equal(r.text.includes('features'),false);
 const fresh=f.client(f.accounts[1].id),u=await fresh.request('GET','/context');assert.equal(u.status,403,'no session, no switches');
});
// RB3 L3 (0008): `powerAvailable` = server remote-power flag AND the signed-in person's own canPower.
const getOn=(f:Fixture)=>{const on=createPrivateHandler(f.identity,f.binding,{'/':'s','/personal.js':'','/personal.css':''},undefined,{remotePower:true});
 return async(c:ReturnType<Fixture['client']>,target:string)=>{const {Readable}=await import('node:stream');const {EventEmitter}=await import('node:events');
  const headers={host:PRIVATE_HOST,origin:PRIVATE_ORIGIN,cookie:'__Host-zeroos_personal='+c.token(),'x-zeroos-proof':c.proof('GET',target,'')};
  const rq=Object.assign(Readable.from([]),{method:'GET',url:target,headers,rawHeaders:Object.entries(headers).flat()});let status=0,text='';
  const rs=Object.assign(new EventEmitter(),{writableEnded:false,destroy:()=>rs,setHeader:()=>{},writeHead:(s:number)=>{status=s;},end:(s:string)=>{text=s;}});await on(rq as never,rs as never);return {status,text,value:text?JSON.parse(text):null};};};
const TARGETS=['/context','/context?activity=user'];
test('0008 powerAvailable: flag off (shipped) is false even with canPower; flag on follows canPower; no leak between people',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B']);const [a,b]=f.accounts.map(x=>x.id),[sa,sb]=clients,on=getOn(f);
 assert.equal(REMOTE_POWER_ROUTES,false);
 await mac(f,'set-super',a,{super:true});await mac(f,'set-power',a,{canPower:true});await sa.login();
 for(const target of TARGETS){
  const off=(await sa.request('GET',target)).value.data;assert.equal(off.canPower,true);assert.equal(off.powerAvailable,false,'flag off, canPower true -> false '+target);
  const r=await on(sa,target);assert.equal(r.status,200,r.text);assert.deepEqual(Object.keys(r.value.data).sort(),[...CONTEXT_KEYS,'management'].sort());
  assert.equal(r.value.data.canPower,true);assert.equal(r.value.data.powerAvailable,true,'flag on, canPower true -> true '+target);
  const other=await on(sb,target);assert.equal(other.status,200);assert.equal(other.value.data.principal,b);assert.equal(other.value.data.canPower,false);assert.equal(other.value.data.powerAvailable,false,'flag on, canPower false -> false (B is not affected by A)');
  assert.equal(other.text.includes(a),false,'no other person\'s id in the reply');assert.equal(r.text.includes(b),false);
 }
 // Super without canPower, flag on: false.
 await mac(f,'set-super',b,{super:true});await sb.login();const sup=await on(sb,'/context');assert.ok(sup.value.data.management);assert.equal(sup.value.data.canPower,false);assert.equal(sup.value.data.powerAvailable,false,'Super alone is not enough');
 assert.equal((await on(sa,'/context')).value.data.powerAvailable,true,'B\'s change does not reach A');
 // canPower revoked: the old session ends (role change); after sign-in, flag on gives false.
 await mac(f,'set-power',a,{canPower:false});assert.equal((await on(sa,'/context')).status,401);await sa.login();
 for(const target of TARGETS){const d=(await on(sa,target)).value.data;assert.equal(d.canPower,false);assert.equal(d.powerAvailable,false,'flag on, canPower false -> false '+target);}
});
test('0008 powerAvailable: a blocked person (signed: 401 ZEROOS-IDENTITY-001), never-approved and never-signed-in people (unsigned: opaque 403) get no field, flag off or on',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B']);const [a]=f.accounts.map(x=>x.id),[sa]=clients,on=getOn(f);
 await mac(f,'set-super',a,{super:true});await mac(f,'set-power',a,{canPower:true});await sa.login();assert.equal((await on(sa,'/context')).value.data.powerAvailable,true);
 await mac(f,'block',a,{});
 const pending=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Synthetic Pending',expectedRevision:f.identity.snapshot()!.revision});const pc=f.client(pending.id);
 for(const target of TARGETS)for(const [r,signed] of [[await sa.request('GET',target),true],[await on(sa,target),true],[await pc.request('GET',target),false],[await f.client(f.accounts[1].id).request('GET',target),false]] as const){
  assert.equal(r.status,signed?401:403,r.text);assert.equal(r.text.includes('powerAvailable'),false);assert.equal(r.text.includes('canPower'),false);
  if(signed)assert.equal(r.value.code,'ZEROOS-IDENTITY-001');else assert.deepEqual(r.value,{ok:false,error:{message:'Personal request unavailable.'}});}
});

/** A second device for an existing person through a raw invitation secret (no auto-approve). */
const rawEnroll=async(f:Fixture,id:string,secret:string)=>{const c=f.client(id as never);
 const begun=await c.request('POST','/enroll/begin',{invitation:secret,browserKey:c.browserKey},false);assert.equal(begun.status,200,begun.text);c.auth.userHandle=begun.value.data.userHandle;
 const done=await c.request('POST','/enroll/finish',{id:begun.value.data.id,response:c.auth.registration(begun.value.data.challenge)},false);assert.equal(done.status,200,done.text);
 return {c,credentialId:done.value.data.id as string,readBack:done.value.data.readBack as string};};
const remoteOf=(f:Fixture,id:string)=>(f.identity.snapshot()!.accounts.find(x=>x.id===id) as unknown as {remote:{invitations:unknown[];credentials:{id:string;state:string}[]}}).remote;

test('X review H1: Super phone invite with targetId onto an active person is 403 (takeover sequence stops); phone approve onto an approved person is 403; the Mac re-invite still works',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B']);const [a,b]=f.accounts.map(x=>x.id),[sa,sb]=clients;
 await mac(f,'set-super',a,{super:true});await mac(f,'set-invite',a,{canInvite:true});await sa.login();
 // X's exact P4 sequence. Step 1: Super A, phone invite with targetId=B (active, approved device).
 const before=f.identity.snapshot()!.revision,invs=remoteOf(f,b).invitations.length,creds=remoteOf(f,b).credentials.length;
 const r=await phone(sa,'invite',b);assert.equal(r.status,403,r.text);assert.match(r.text,/Personal request unavailable|Management unavailable/);assert.equal(r.text.includes('secret'),false);
 assert.equal(f.identity.snapshot()!.revision,before);assert.equal(remoteOf(f,b).invitations.length,invs);assert.equal(remoteOf(f,b).credentials.length,creds,'no credential');
 // Steps 2-4 with a secret from anywhere else (the Mac re-invite): the attacker device enrolls, Super A approves from the phone -> 403, still pending, cannot sign in.
 const m=await mac(f,'invite',b,{});assert.ok(m.invitation?.secret,'Mac admin re-invite onto an existing person still works');
 const dev=await rawEnroll(f,b,m.invitation!.secret);
 const ap=await phone(sa,'approve',b,{credentialId:dev.credentialId,readBack:dev.readBack});assert.equal(ap.status,403,ap.text);
 assert.equal(remoteOf(f,b).credentials.find(c=>c.id===dev.credentialId)!.state,'pending');
 assert.equal((await dev.c.request('POST','/login/begin',{credentialId:dev.c.auth.id,browserKey:dev.c.browserKey},false)).status,403,'the device cannot sign in as B');
 assert.equal((await dev.c.request('GET','/conversations?access=user')).status===200,false,'and cannot read B\u2019s conversations');
 // B's own device is untouched; a phone invite that creates a NEW person still works.
 assert.equal((await sb.request('GET','/conversations?access=user')).status,200);
 const g=(await board(sa.request)).grantRevision,n=await sa.request('POST','/users/actions',{version:1,action:'invite',grantRevision:g,displayName:'Synthetic New',expectedRevision:f.identity.snapshot()!.revision});assert.equal(n.status,200,n.text);
 // Losing the last active device does not make the existing person's pending passkey a first enrollment.
 await mac(f,'revoke-device',b,{credentialId:sb.auth.id});
 assert.equal((await phone(sa,'approve',b,{credentialId:dev.credentialId,readBack:dev.readBack})).status,403);
 assert.equal(remoteOf(f,b).credentials.find(c=>c.id===dev.credentialId)!.state,'pending');
 const newUser=await rawEnroll(f,n.value.data.targetId,n.value.data.invitation.secret);
 assert.equal((await phone(sa,'approve',n.value.data.targetId,{credentialId:newUser.credentialId,readBack:newUser.readBack})).status,200);
 // The Mac admin may approve the re-invited device for B.
 await mac(f,'approve',b,{credentialId:dev.credentialId,readBack:dev.readBack});assert.equal(remoteOf(f,b).credentials.find(c=>c.id===dev.credentialId)!.state,'active');
});

test('X review M1: approving a device for a Super or power person is fresh-only (approve credential); a plain approve changes nothing',async t=>{
 const {f,native}=await setup(t,['Synthetic A','Synthetic B']);const [a,b]=f.accounts.map(x=>x.id);
 assert.equal(requiresFreshAuthentication({kind:'identity.remote',target:`${a}: approve credential`}),true);assert.equal(requiresFreshAuthentication({kind:'identity.remote',target:`${a}: approve`}),true);
 await mac(f,'set-super',a,{super:true});await mac(f,'set-power',a,{canPower:true});
 for(const [who,label,freshNeeded] of [[a,`${a}: approve credential`,true],[b,`${b}: approve`,true]] as const){
  const m=await mac(f,'invite',who,{}),dev=await rawEnroll(f,who,m.invitation!.secret);
  native.fresh=false;native.prompts.length=0;const before=f.identity.snapshot()!.revision;
  if(freshNeeded){await assert.rejects(mac(f,'approve',who,{credentialId:dev.credentialId,readBack:dev.readBack}));assert.deepEqual(native.prompts,[label]);
   assert.equal(f.identity.snapshot()!.revision,before,'nothing changed');assert.equal(remoteOf(f,who).credentials.find(c=>c.id===dev.credentialId)!.state,'pending');native.fresh=true;}
  await mac(f,'approve',who,{credentialId:dev.credentialId,readBack:dev.readBack});assert.equal(remoteOf(f,who).credentials.find(c=>c.id===dev.credentialId)!.state,'active');assert.equal(native.prompts.at(-1),label);native.fresh=true;
 }
});

test('X review r2 L-2 (MX11): a person who becomes Super or power while a plain approve prompt is pending is not approved under it (409, nothing changed)',async t=>{
 const {f,native}=await setup(t,['Synthetic A','Synthetic B','Synthetic C']);let b=f.accounts[1].id;
 const pendingFor=async()=>{const m=await mac(f,'invite',b,{});return rawEnroll(f,b,m.invitation!.secret);};
 // (1) The real Mac set-super while B's plain '<id>: approve' prompt is pending: the plain proof is bound to the store
 // revision, so it is refused (and the account revision moved too); B's new device stays pending.
 let dev=await pendingFor();native.prompts.length=0;
 native.during=async target=>{assert.equal(target,`${b}: approve`);await mac(f,'set-super',b,{super:true});afterSuper=f.identity.snapshot()!.revision;};
 let afterSuper=-1,before:number=f.identity.snapshot()!.revision;
 await assert.rejects(mac(f,'approve',b,{credentialId:dev.credentialId,readBack:dev.readBack}),/NATIVE_EFFECT_REFUSED/);
 assert.deepEqual(native.prompts,[`${b}: approve`,`${b}: grant super`]);assert.equal(personRoles(f.identity.snapshot()!,b)!.super,true);
 assert.equal(remoteOf(f,b).credentials.find(c=>c.id===dev.credentialId)!.state,'pending','not approved under the plain prompt');
 assert.ok(afterSuper>before);assert.equal(f.identity.snapshot()!.revision,afterSuper,'nothing written after the set-super');
 // (2) Person C. The clause itself (identity.ts, the X review M1 race clause): the roles flip while the prompt is pending and
 // nothing else (account and remote revisions unchanged), so only that clause stands between the plain prompt and
 // the approval. Every current role write also bumps the account revision; this pins the clause for any that does not.
 b=f.accounts[2].id;dev=await pendingFor();native.prompts.length=0;const rt=f.identity as unknown as {store:IdentityStore};
 native.during=()=>{const next=structuredClone(rt.store),r=personRoles(next,b)!;r.super=true;r.superChangedAt=new Date().toISOString();r.revision++;next.roles=[...(next.roles??[]).filter(x=>x.id!==b),r];parseIdentityStore(JSON.stringify(next));rt.store=next;};
 const accountBefore=row(f,b).accountRevision,remoteBefore=row(f,b).remoteRevision;before=f.identity.snapshot()!.revision;
 await assert.rejects(mac(f,'approve',b,{credentialId:dev.credentialId,readBack:dev.readBack}),/changed/);
 assert.deepEqual(native.prompts,[`${b}: approve`]);assert.equal(remoteOf(f,b).credentials.find(c=>c.id===dev.credentialId)!.state,'pending','nothing approved');
 assert.equal(f.identity.snapshot()!.revision,before,'nothing written');assert.equal(row(f,b).accountRevision,accountBefore);assert.equal(row(f,b).remoteRevision,remoteBefore);
 // The same device is approved under the fresh-only prompt now that B is Super.
 native.fresh=true;await mac(f,'approve',b,{credentialId:dev.credentialId,readBack:dev.readBack});assert.equal(native.prompts.at(-1),`${b}: approve credential`);
 assert.equal(remoteOf(f,b).credentials.find(c=>c.id===dev.credentialId)!.state,'active');
});

test('X review L3: the store parser refuses canPower on a blocked person (and without Super)',async t=>{
 const {f}=await setup(t,['Synthetic A']);const a=f.accounts[0].id;
 await mac(f,'set-super',a,{super:true});await mac(f,'set-power',a,{canPower:true});
 const good=JSON.parse(JSON.stringify(f.identity.snapshot()));assert.doesNotThrow(()=>parseIdentityStore(JSON.stringify(good)));
 const blocked=structuredClone(good);blocked.accounts.find((x:{id:string})=>x.id===a).remote.blocked=true;assert.throws(()=>parseIdentityStore(JSON.stringify(blocked)));
 const plain=structuredClone(good);plain.roles.find((x:{id:string})=>x.id===a).super=false;assert.throws(()=>parseIdentityStore(JSON.stringify(plain)));
});

test('X review r2 L-3: set-power ON is refused for a person who is not active or is held; nothing changes; the parser refuses canPower on a non-active person',async t=>{
 const {f,native,clients}=await setup(t,['Synthetic A']);const a=f.accounts[0].id,[sa]=clients;const rt=f.identity as unknown as {store:IdentityStore};
 await mac(f,'set-super',a,{super:true});
 // Not active: a fresh invited person still pending confirmation (Super set directly in the store, as no Mac path grants it).
 const fresh=await f.identity.hostManage(f.admin,{action:'invite',displayName:'Synthetic Pending'},f.binding) as {targetId:string};const p=fresh.targetId;
 assert.notEqual(f.identity.snapshot()!.accounts.find(x=>x.id===p)!.lifecycle,'active');
 {const next=structuredClone(rt.store),r=personRoles(next,p)!;r.super=true;r.superChangedAt=new Date().toISOString();r.revision++;next.roles=[...(next.roles??[]).filter(x=>x.id!==p),r];parseIdentityStore(JSON.stringify(next));rt.store=next;}
 native.prompts.length=0;let before=f.identity.snapshot()!.revision;
 await assert.rejects(mac(f,'set-power',p,{canPower:true}),/unavailable/);assert.equal(personRoles(f.identity.snapshot()!,p)!.canPower,false);
 assert.equal(f.identity.snapshot()!.revision,before,'nothing written');assert.deepEqual(native.prompts,[],'refused before any prompt');
 const forged=structuredClone(f.identity.snapshot()!);const fr=personRoles(forged,p)!;fr.canPower=true;forged.roles=[...forged.roles!.filter(x=>x.id!==p),fr];
 assert.throws(()=>parseIdentityStore(JSON.stringify(forged)),/role/,'the parser refuses canPower on a non-active person');
 // Held: A is active and Super; a hold (as restore/recovery apply it) refuses set-power ON with nothing changed.
 const hold={kind:'recovery' as const,reason:'synthetic test hold',since:new Date().toISOString()};
 const setHold=(h:typeof hold|null)=>{const next=structuredClone(rt.store);(next.accounts.find(x=>x.id===a) as {hold:unknown}).hold=h;parseIdentityStore(JSON.stringify(next));rt.store=next;};
 setHold(hold);native.prompts.length=0;before=f.identity.snapshot()!.revision;
 await assert.rejects(mac(f,'set-power',a,{canPower:true}),/unavailable/);assert.equal(personRoles(f.identity.snapshot()!,a)!.canPower,false);
 assert.equal(f.identity.snapshot()!.revision,before,'nothing written');assert.deepEqual(native.prompts,[],'refused before any prompt');
 // A hold applied after the grant keeps the store readable, and the power is off in effect.
 setHold(null);await mac(f,'set-power',a,{canPower:true});assert.equal(personRoles(f.identity.snapshot()!,a)!.canPower,true);
 setHold(hold);assert.doesNotThrow(()=>parseIdentityStore(JSON.stringify(f.identity.snapshot())),'a held store stays readable');
 assert.equal((await sa.request('GET','/context')).status,401,'a held person reaches nothing, power included');
});

test('X review r2: the removed super-approve / super-decline Mac actions are refused like any unknown action, nothing changes',async t=>{
 const {f,native}=await setup(t,['Synthetic A']);const before=f.identity.snapshot()!.revision;native.prompts.length=0;
 for(const body of [{action:'super-approve',credentialId:'c'.repeat(22),readBack:'1234'},{action:'super-decline',credentialId:'c'.repeat(22)}])
  await assert.rejects(f.identity.hostManage(f.admin,body,f.binding),/unavailable/,body.action);
 assert.equal(f.identity.snapshot()!.revision,before);assert.deepEqual(native.prompts,[]);
});

test('RB3 r3 (Builder delta3 item 1): /context capabilities.super is the person\'s Super grant, the same on each of that person\'s devices; false for a non-Super person; management only with super true',async t=>{
 const {f,native,clients}=await setup(t,['Synthetic A','Synthetic B']);const [a,b]=f.accounts.map(x=>x.id),[sa,sb]=clients;
 // A01:20: `management` is sent only when capabilities.super is true.
 const caps=async(c:{request:ReturnType<Fixture['client']>['request']})=>{const r=await c.request('GET','/context');assert.equal(r.status,200,r.text);const d=r.value.data;assert.equal(d.management!==undefined,d.capabilities.super===true,'management iff super: '+r.text);return d.capabilities;};
 assert.deepEqual(await caps(sa),{super:false,invite:false});assert.deepEqual(await caps(sb),{super:false,invite:false});
 await mac(f,'set-super',a,{super:true});await sa.login();
 // A's second device: invited, enrolled, approved under the fresh-only prompt, signed in.
 const m=await mac(f,'invite',a,{}),dev=await rawEnroll(f,a,m.invitation!.secret);native.fresh=true;
 await mac(f,'approve',a,{credentialId:dev.credentialId,readBack:dev.readBack});await dev.c.login();
 assert.notEqual(dev.c.sessionId(),sa.sessionId(),'two sessions');
 assert.deepEqual(await caps(sa),{super:true,invite:false});assert.deepEqual(await caps(dev.c),{super:true,invite:false},'the same on the second device');
 assert.deepEqual(await caps(sb),{super:false,invite:false},'a non-Super person');
 // Super off: every device of A reads false after signing in again (turning Super off ends A's sessions).
 await mac(f,'set-super',a,{super:false});await sa.login();await dev.c.login();
 assert.deepEqual(await caps(sa),{super:false,invite:false});assert.deepEqual(await caps(dev.c),{super:false,invite:false});
 // Super on again, then blocked: an inactive holder gets no Super and no management on any device (its sessions are over).
 await mac(f,'set-super',a,{super:true});await sa.login();await dev.c.login();assert.deepEqual(await caps(sa),{super:true,invite:false});assert.deepEqual(await caps(dev.c),{super:true,invite:false});
 await mac(f,'block',a,{});for(const c of [sa,dev.c]){const r=await c.request('GET','/context');assert.equal(r.status,401);assert.equal(r.text.includes('management'),false);}
});

test('RB3 r3 (Builder delta3 item 2, X delta3 rec. 2): a phone session that is over gets 401 ZEROOS-IDENTITY-001 on every phone route (revoke-device, sign-out, no session); a live session refused for permission stays the opaque 403',async t=>{
 const {f,native,clients}=await setup(t,['Synthetic A','Synthetic B','Synthetic C']);const [a,b,c]=f.accounts.map(x=>x.id),[sa,sb,sc]=clients;
 await mac(f,'set-super',a,{super:true});await mac(f,'set-super',c,{super:true});await sa.login();await sc.login();native.fresh=true;
 const second=async(id:string)=>{const m=await mac(f,'invite',id,{}),dev=await rawEnroll(f,id,m.invitation!.secret);await mac(f,'approve',id,{credentialId:dev.credentialId,readBack:dev.readBack});await dev.c.login();return dev;};
 const revoked=(r:{status:number;value:{code?:string;error?:{message?:string}};text:string},what:string)=>{assert.equal(r.status,401,what+': '+r.text);assert.equal(r.value.code,'ZEROOS-IDENTITY-001',what);assert.equal(r.value.error!.message,'Sign in again.',what);assert.equal(r.text.includes('features'),false,what);};
 const opaque=(r:{status:number;text:string},what:string)=>{assert.equal(r.status,403,what+': '+r.text);assert.match(r.text,/Personal request unavailable\./,what);assert.equal(r.text.includes('ZEROOS-IDENTITY'),false,what);};
 // Phone revoke-device: a Super (A) revokes B's second device; that device is over on /context and on a data route.
 const bDev=await second(b);
 const ok=await phone(sa,'revoke-device',b,{handle:handleFor(sa,b,bDev.credentialId)});assert.equal(ok.status,200,ok.text);
 revoked(await bDev.c.request('GET','/context'),'revoked device, /context');revoked(await bDev.c.request('GET','/conversations?access=user'),'revoked device, /conversations');
 assert.equal((await sb.request('GET','/context')).status,200,'B\'s other device stays live');
 // A non-permitted action from a live session stays the opaque 403 (B is not Super; its own /users/devices view is allowed).
 assert.equal((await sb.request('GET','/users/devices')).status,200);opaque(await sb.request('POST','/users/actions',{version:1,action:'block',grantRevision:1,targetId:c,accountRevision:1,remoteRevision:1}),'non-Super block');{const r=await sb.request('GET','/users/activity');assert.equal(r.status,403,'Helper2 Super-only route keeps its 403');assert.equal(r.text.includes('ZEROOS-IDENTITY'),false);}
 // Mac revoke-device on Super C's second device: GET /users/devices (not /context) is 401 ZEROOS-IDENTITY-001 for it, 200 for C's live device.
 const cDev=await second(c);assert.equal((await cDev.c.request('GET','/users/devices')).status,200);
 await mac(f,'revoke-device',c,{credentialId:cDev.credentialId});
 revoked(await cDev.c.request('GET','/users/devices'),'revoked Super device, /users/devices');revoked(await cDev.c.request('POST','/users/actions',{version:1,action:'block',grantRevision:1,targetId:b,accountRevision:1,remoteRevision:1}),'revoked Super device, /users/actions');
 assert.equal((await sc.request('GET','/users/devices')).status,200,'C\'s other device stays live');
 // Sign-out: the signed-out session is over on /context and on a data route.
 const out=await sb.request('POST','/logout',{});assert.equal(out.status,200,out.text);
 revoked(await sb.request('GET','/context'),'signed out, /context');revoked(await sb.request('GET','/conversations?access=user'),'signed out, /conversations');
 // An unsigned request (never signed in: no session, no proof) stays the opaque 403 (Next6 step02 contract).
 opaque(await f.client(b).request('GET','/context'),'no session, /context');opaque(await f.client(b).request('GET','/projects'),'no session, /projects');
});

test('X review r2 L-1: rolesRevision is monotonic; a view taken at 0 does not match again after a switch goes on and back to default (stale replay is 409, nothing changes)',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B']);const [a,b]=f.accounts.map(x=>x.id),[sa]=clients;
 await mac(f,'set-super',a,{super:true});await sa.login();
 const stale=(await board(sa.request)).people.find((p:{id:string})=>p.id===b);assert.equal(stale.rolesRevision,0,'B was never written');
 const macStale=row(f,b);assert.equal(macStale.rolesRevision,0);
 await mac(f,'set-feature',b,{feature:'imagine',on:false});await mac(f,'set-feature',b,{feature:'imagine',on:true});
 assert.deepEqual(row(f,b).features,DEFAULT_FEATURES,'back to the defaults');assert.equal(row(f,b).rolesRevision,2,'the revision is kept, not reset to 0');
 assert.equal(f.identity.snapshot()!.roles!.find(r=>r.id===b)!.revision,2,'the entry stays stored');
 const before=f.identity.snapshot()!.revision;
 const r=await sa.request('POST','/users/actions',{version:1,action:'set-feature',grantRevision:(await board(sa.request)).grantRevision,targetId:b,accountRevision:stale.accountRevision,remoteRevision:stale.remoteRevision,rolesRevision:stale.rolesRevision,feature:'imagine',on:false});
 assert.equal(r.status,409,r.text);assert.equal(row(f,b).features!.imagine,true,'the latest explicit choice stays');assert.equal(f.identity.snapshot()!.revision,before,'nothing written');
 await assert.rejects(f.identity.hostManage(f.admin,{action:'set-feature',targetId:b,accountRevision:macStale.accountRevision,remoteRevision:macStale.remoteRevision,rolesRevision:0,feature:'imagine',on:false},f.binding),/changed/,'Mac stale-at-0 replay');
 assert.equal(row(f,b).features!.imagine,true);assert.equal(f.identity.snapshot()!.revision,before);
 // The kept default entry survives a reload (the closed parser accepts it).
 assert.equal(parseIdentityStore(JSON.stringify(f.identity.snapshot())).roles!.find(r=>r.id===b)!.revision,2);
});

test('X review L2: set-feature, set-super and set-power are a compare-and-swap on rolesRevision; stale gets 409 and nothing changes',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B']);const [a,b]=f.accounts.map(x=>x.id),[sa]=clients;
 await mac(f,'set-super',a,{super:true});await sa.login();
 // X's P9: a Super phone holds the board from before the Mac switches B's Imagine off.
 const stale=(await board(sa.request)).people.find((p:{id:string})=>p.id===b);
 await mac(f,'set-feature',b,{feature:'imagine',on:false});assert.equal(row(f,b).features!.imagine,false);
 const before=f.identity.snapshot()!.revision;
 const r=await sa.request('POST','/users/actions',{version:1,action:'set-feature',grantRevision:(await board(sa.request)).grantRevision,targetId:b,accountRevision:stale.accountRevision,remoteRevision:stale.remoteRevision,rolesRevision:stale.rolesRevision,feature:'imagine',on:true});
 assert.equal(r.status,409,r.text);assert.equal(row(f,b).features!.imagine,false,'the newer switch stays');assert.equal(f.identity.snapshot()!.revision,before);
 // Missing rolesRevision: refused as malformed.
 const g=(await board(sa.request)).grantRevision,cur=row(f,b);assert.equal((await sa.request('POST','/users/actions',{version:1,action:'set-feature',grantRevision:g,targetId:b,accountRevision:cur.accountRevision,remoteRevision:cur.remoteRevision,feature:'imagine',on:true})).status,403);
 // Mac set-feature / set-super / set-power with a stale rolesRevision: refused, nothing changes.
 for(const [action,extra] of [['set-feature',{feature:'library',on:true}],['set-super',{super:true}],['set-power',{canPower:true}]] as const){const id=action==='set-power'?a:b,x=row(f,id),rev=f.identity.snapshot()!.revision;
  await assert.rejects(f.identity.hostManage(f.admin,{action,targetId:id,accountRevision:x.accountRevision,remoteRevision:x.remoteRevision,rolesRevision:x.rolesRevision!+1,...extra},f.binding),/changed/,action);assert.equal(f.identity.snapshot()!.revision,rev,action);}
 // Fresh rolesRevision: works; set-feature still does not bump the account revision (matrix L233 as amended).
 const accBefore=row(f,b).accountRevision;await mac(f,'set-feature',b,{feature:'imagine',on:true});assert.equal(row(f,b).features!.imagine,true);assert.equal(row(f,b).accountRevision,accBefore);
});

test('revoke-device: ends only that device; other devices stay live; stale is 409; a Super cannot revoke on the Owner or another Super; Mac covered by the unlock',async t=>{
 const {f,native,clients}=await setup(t,['Synthetic A','Synthetic B','Synthetic C']);const [a,b,c]=f.accounts.map(x=>x.id),[sa,sb,sc]=clients;
 await mac(f,'set-super',a,{super:true});await mac(f,'set-super',c,{super:true});await sa.login();await sc.login();
 const m=await mac(f,'invite',b,{}),dev=await rawEnroll(f,b,m.invitation!.secret);await mac(f,'approve',b,{credentialId:dev.credentialId,readBack:dev.readBack});await dev.c.login();
 for(const x of [sb,dev.c])assert.equal((await x.request('GET','/conversations?access=user')).status,200);
 // Stale board: 409, nothing changes.
 const stale=(await board(sa.request)).people.find((p:{id:string})=>p.id===b);
 const g=(await board(sa.request)).grantRevision;
 await mac(f,'revoke-sessions',b,{});
 const s409=await sa.request('POST','/users/actions',{version:1,action:'revoke-device',grantRevision:g,targetId:b,accountRevision:stale.accountRevision,remoteRevision:stale.remoteRevision,handle:handleFor(sa,b,dev.credentialId)});assert.equal(s409.status,409,s409.text);
 assert.equal(remoteOf(f,b).credentials.find(x=>x.id===dev.credentialId)!.state,'active','stale: nothing changed');
 // (revoke-sessions above ended B's sessions; sign both B devices back in)
 await sb.login();await dev.c.login();
 // Super A revokes B's second device from the phone.
 // The phone never sends a credential id: a raw credentialId body is malformed (403, nothing changed).
 assert.equal((await phone(sa,'revoke-device',b,{credentialId:dev.credentialId})).status,403);assert.equal(remoteOf(f,b).credentials.find(x=>x.id===dev.credentialId)!.state,'active');
 const ok=await phone(sa,'revoke-device',b,{handle:handleFor(sa,b,dev.credentialId)});assert.equal(ok.status,200,ok.text);
 assert.notEqual((await dev.c.request('GET','/conversations?access=user')).status,200,'that device is signed out');assert.equal(remoteOf(f,b).credentials.find(x=>x.id===dev.credentialId)!.state,'revoked');
 assert.equal((await sb.request('GET','/conversations?access=user')).status,200,'B\u2019s other device stays signed in');
 assert.equal((await dev.c.request('POST','/login/begin',{credentialId:dev.c.auth.id,browserKey:dev.c.browserKey},false)).status,403,'cannot sign back in');
 // Already revoked / unknown credential: refused.
 assert.equal((await phone(sa,'revoke-device',b,{handle:handleFor(sa,b,dev.credentialId)})).status,403);
 // A Super cannot revoke on another Super, nor on the Owner.
 const cCred=remoteOf(f,c).credentials.find(x=>x.state==='active')!.id;assert.equal((await phone(sa,'revoke-device',c,{handle:handleFor(sa,c,cCred)})).status,403);assert.equal((await sc.request('GET','/conversations?access=user')).status,200);
 const oCred=f.identity.snapshot()!.remote?.credentials?.[0]?.id??'x';assert.equal((await phone(sa,'revoke-device','owner-personal',{handle:handleFor(sa,'owner-personal',oCred)})).status,403);
 // A User (not Super) cannot revoke anything.
 {const x=row(f,b);assert.equal((await sb.request('POST','/users/actions',{version:1,action:'revoke-device',grantRevision:1,targetId:b,accountRevision:x.accountRevision,remoteRevision:x.remoteRevision,handle:handleFor(sb,b,remoteOf(f,b).credentials.find(y=>y.state==='active')!.id)})).status,403);}
 // Mac, prompt '<id>: revoke-device'. X ruling (REVIEW-helper1-rb3-r2 section 8): revoke-device is in the shared covered list
 // (shared/contracts/freshAuth.ts COVERED_REMOTE_PATTERN, byte-identical to Swift HostConfirmation.coveredRemote), like
 // revoke-sessions and block, so a session-unlock approval is enough. It ends only that device; the person's other device stays live.
 const m2=await mac(f,'invite',b,{}),dev2=await rawEnroll(f,b,m2.invitation!.secret);await mac(f,'approve',b,{credentialId:dev2.credentialId,readBack:dev2.readBack});await dev2.c.login();
 native.fresh=false;native.prompts.length=0;await mac(f,'revoke-device',b,{credentialId:dev2.credentialId});assert.deepEqual(native.prompts,[`${b}: revoke-device`]);native.fresh=true;
 assert.notEqual((await dev2.c.request('GET','/conversations?access=user')).status,200,'a session-unlock approval revokes the device');assert.equal((await sb.request('GET','/conversations?access=user')).status,200);
 assert.equal(requiresFreshAuthentication({kind:'identity.remote',target:`${b}: revoke-device`}),false);
 // Negative: revoke-device is covered only for person_ targets, never for the Owner's own device or a malformed target.
 for(const target of ['owner: revoke-device',`x: ${b}: revoke-device`,`${b}: revoke-device `,`${b}: revoke-devices`,'person_1: revoke-device'])assert.equal(requiresFreshAuthentication({kind:'identity.remote',target}),true,target);
});

test('X N-2: PHONE REVOKE-DEVICE TAKES ONLY A HANDLE OF THE CALLER\u2019S OWN SESSION - forged, stale, another caller\u2019s, retired-id-target and wrong-target handles are 403 with nothing changed',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B','Synthetic C','Synthetic D']);const [a,b,c,d]=f.accounts.map(x=>x.id),[sa,sb,sc,sd]=clients;
 await mac(f,'set-super',a,{super:true});await mac(f,'set-super',c,{super:true});await sa.login();await sc.login();
 const bCred=remoteOf(f,b).credentials.find(x=>x.state==='active')!.id,dCred=remoteOf(f,d).credentials.find(x=>x.state==='active')!.id;
 const refused=async(label:string,target:string,handle:unknown)=>{const rev=f.identity.snapshot()!.revision;
  const r=await phone(sa,'revoke-device',target,{handle});assert.equal(r.status,403,`${label}: ${r.text}`);assert.equal(r.value.error?.message,'Personal request unavailable.',label);
  assert.equal(f.identity.snapshot()!.revision,rev,`${label}: nothing written`);
  for(const [id,cred] of [[b,bCred],[d,dCred]] as const)assert.equal(remoteOf(f,id).credentials.find(x=>x.id===cred)!.state,'active',`${label}: ${id} device untouched`);
  assert.equal(f.identity.snapshot()!.remote?.credentials?.length??0,0,`${label}: the top-level remote holds no device (ruling 16)`);
  for(const x of [sb,sd])assert.equal((await x.request('GET','/conversations?access=user')).status,200,`${label}: still signed in`);};
 // Forged: right shape, never minted. Malformed: wrong shape / not a string.
 await refused('forged',b,'dh_'+randomBytes(24).toString('base64url'));await refused('malformed',b,bCred);await refused('not a string',b,42);
 // Another caller's: Super C's view handle for B's device, replayed by Super A.
 await refused('another caller\u2019s handle',b,handleFor(sc,b,bCred));
 // Stale: minted for A's previous session; A signs in again (new session), the old handle no longer resolves.
 const old=handleFor(sa,b,bCred);await sa.login();await refused('stale (previous session)',b,old);
 // Retired id: since ruling 16 the Owner has no phone device; a valid handle for B's device sent with the retired id as target is refused.
 await refused('handle for B, retired id as target','owner-personal',handleFor(sa,b,bCred));
 // Wrong target: a valid handle for B's device sent with targetId D (the target must be the device's own person).
 await refused('handle for B, target D',d,handleFor(sa,b,bCred));
 // Control: A's own current-session handle for B's device works and ends only that device.
 const ok=await phone(sa,'revoke-device',b,{handle:handleFor(sa,b,bCred)});assert.equal(ok.status,200,ok.text);
 assert.equal(remoteOf(f,b).credentials.find(x=>x.id===bCred)!.state,'revoked');assert.notEqual((await sb.request('GET','/conversations?access=user')).status,200);
 assert.equal((await sd.request('GET','/conversations?access=user')).status,200);
});

test('X N-2: THE CALLER RE-CHECKS WHATEVER THE RESOLVER RETURNS - a resolved device of another account, of the Owner, or of a non-person is refused even when the credential id exists on the target',async t=>{
 let answer:{account:string;credentialId:string}|null=null;const seen:{store:boolean;valid:boolean;account:string;context:string;h:unknown}[]=[];
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B','Synthetic C'],true,{resolvePhoneDevice:(rt:{snapshot():unknown},ticket:{valid():boolean;session:{account:string;context:string}},h:unknown)=>{seen.push({store:rt.snapshot()!==null,valid:ticket.valid(),account:ticket.session.account,context:ticket.session.context,h});return answer;}});const [a,b,c]=f.accounts.map(x=>x.id),[sa]=clients;
 await mac(f,'set-super',a,{super:true});await sa.login();
 const bCred=remoteOf(f,b).credentials.find(x=>x.state==='active')!.id;const handle='dh_'+'A'.repeat(32);
 for(const [label,acct] of [['other account',c],['Owner','owner-personal'],['non-person','local-admin']] as const){answer={account:acct,credentialId:bCred};const rev=f.identity.snapshot()!.revision;
  const r=await phone(sa,'revoke-device',b,{handle});assert.equal(r.status,403,`${label}: ${r.text}`);assert.equal(f.identity.snapshot()!.revision,rev,`${label}: nothing written`);
  assert.equal(remoteOf(f,b).credentials.find(x=>x.id===bCred)!.state,'active',label);}
 assert.deepEqual(seen.at(-1),{store:true,valid:true,account:a,context:'personal',h:handle},'called as resolvePhoneDeviceHandle(runtime, live caller ticket, handle)');
 answer={account:b,credentialId:bCred};const ok=await phone(sa,'revoke-device',b,{handle});assert.equal(ok.status,200,ok.text);assert.equal(remoteOf(f,b).credentials.find(x=>x.id===bCred)!.state,'revoked');
});

test('X N-2 / Helper2 0028: THE CALLER RE-CHECKS THE TARGET IS LIVE - a resolved device of a target whose lifecycle is not active is refused with nothing changed',async t=>{
 let answer:{account:string;credentialId:string}|null=null;
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B'],true,{resolvePhoneDevice:()=>answer});const [a,b]=f.accounts.map(x=>x.id),[sa]=clients;
 await mac(f,'set-super',a,{super:true});await sa.login();
 const bCred=remoteOf(f,b).credentials.find(x=>x.state==='active')!.id,handle='dh_'+'B'.repeat(32);answer={account:b,credentialId:bCred};
 const board0=await board(sa.request),p0=board0.people.find((v:{id:string})=>v.id===b);
 // Synthetic store state only (no route makes a registered person non-active while keeping an active device): flip b's lifecycle in memory.
 const live=(f.identity as unknown as {store:{accounts:{id:string;lifecycle:string}[]}}).store.accounts.find(x=>x.id===b)!;live.lifecycle='pending';
 const rev=f.identity.snapshot()!.revision;
 const r=await sa.request('POST','/users/actions',{version:1,action:'revoke-device',grantRevision:board0.grantRevision,targetId:b,accountRevision:p0.accountRevision,remoteRevision:p0.remoteRevision,handle});
 assert.equal(r.status,403,r.text);assert.equal(f.identity.snapshot()!.revision,rev,'nothing written');assert.equal(remoteOf(f,b).credentials.find(x=>x.id===bCred)!.state,'active');
 live.lifecycle='active';const ok=await phone(sa,'revoke-device',b,{handle});assert.equal(ok.status,200,ok.text);
});

test('X N-2 / L-4 INTEGRATION WIRING: createPrivateHandler attaches Helper2\'s real resolvePhoneDeviceHandle - a Super revokes with a handle from GET /users/devices; a test-minted handle is refused',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B'],false);const [a,b]=f.accounts.map(x=>x.id),[sa,sb]=clients;
 await mac(f,'set-super',a,{super:true});await sa.login();const bCred=remoteOf(f,b).credentials.find(x=>x.state==='active')!.id;
 assert.equal((await phone(sa,'revoke-device',b,{handle:handleFor(sa,b,bCred)})).status,403,'a handle Helper2 did not mint is refused');
 const dv=await sa.request('GET','/users/devices');assert.equal(dv.status,200,dv.text);
 const person=(dv.value.data.people as {id:string;devices:{handle:string}[]}[]).find(p=>p.id===b)!;assert.equal(person.devices.length,1);
 const ok=await phone(sa,'revoke-device',b,{handle:person.devices[0].handle});assert.equal(ok.status,200,ok.text);
 assert.equal(remoteOf(f,b).credentials.find(x=>x.id===bCred)!.state,'revoked');assert.notEqual((await sb.request('GET','/conversations?access=user')).status,200);
 assert.equal((await phone(sa,'revoke-device',b,{handle:person.devices[0].handle})).status,403,'a spent handle is refused');
});

test('ca6f0e2 / Helper2 0028 (real resolver): revoke-device on a person who is no longer active (blocked) is the generic phone 403 with nothing changed; sign-out still reaches the registry; the Mac core refuses a blocked target as well; after unblock it works',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B'],false);const [a,b]=f.accounts.map(x=>x.id),[sa]=clients;
 const seen:{account:string;credentialId:string}[]=[];f.identity.attachPhoneDevices({resolvePhoneDevice:resolvePhoneDeviceHandle,deviceRegistry:{signedOut:i=>{seen.push({...i});}}});
 await mac(f,'set-super',a,{super:true});await sa.login();const bCred=remoteOf(f,b).credentials.find(x=>x.state==='active')!.id;
 const dv=await sa.request('GET','/users/devices');assert.equal(dv.status,200,dv.text);const h=(dv.value.data.people as {id:string;devices:{handle:string}[]}[]).find(p=>p.id===b)!.devices[0].handle;
 seen.length=0;await mac(f,'block',b,{});assert.deepEqual(seen,[{account:b,credentialId:bCred}],'block ends B\u2019s session and tells the registry (no resolver involved)');
 const rev=f.identity.snapshot()!.revision,r=await phone(sa,'revoke-device',b,{handle:h});
 assert.equal(r.status,403,r.text);assert.match(r.text,/Personal request unavailable\./);assert.equal(f.identity.snapshot()!.revision,rev,'nothing written');
 assert.equal(remoteOf(f,b).credentials.find(x=>x.id===bCred)!.state,'active','the credential is untouched');
 // The Mac core refuses a blocked target too (remoteReady), so both surfaces agree; after unblock a fresh handle works again.
 await assert.rejects(mac(f,'revoke-device',b,{credentialId:bCred}),/unavailable/);assert.equal(remoteOf(f,b).credentials.find(x=>x.id===bCred)!.state,'active');
 await f.identity.hostManage(f.admin,{action:'unblock',targetId:b},f.binding);const dv2=await sa.request('GET','/users/devices');const h2=(dv2.value.data.people as {id:string;devices:{handle:string}[]}[]).find(p=>p.id===b)!.devices[0].handle;
 const ok=await phone(sa,'revoke-device',b,{handle:h2});assert.equal(ok.status,200,ok.text);assert.equal(remoteOf(f,b).credentials.find(x=>x.id===bCred)!.state,'revoked');
});

test('X N-2: with no test resolver (production wiring), a phone handle not minted by Helper2 is always refused; the Mac still revokes by credentialId',async t=>{
 const {f,clients}=await setup(t,['Synthetic A','Synthetic B'],false);const [a,b]=f.accounts.map(x=>x.id),[sa,sb]=clients;
 await mac(f,'set-super',a,{super:true});await sa.login();const bCred=remoteOf(f,b).credentials.find(x=>x.state==='active')!.id,rev=f.identity.snapshot()!.revision;
 assert.equal((await phone(sa,'revoke-device',b,{handle:handleFor(sa,b,bCred)})).status,403);assert.equal(f.identity.snapshot()!.revision,rev);
 assert.equal((await sb.request('GET','/conversations?access=user')).status,200);
 await mac(f,'revoke-device',b,{credentialId:bCred});assert.equal(remoteOf(f,b).credentials.find(x=>x.id===bCred)!.state,'revoked');
});

test('X L-4: SESSION END TELLS THE DEVICE REGISTRY - revoke-sessions and block (Mac and Super phone) call signedOut for every ended device; revoke-device for that one only',async t=>{
 const {f,clients,signedOut}=await setup(t,['Synthetic A','Synthetic B','Synthetic C','Synthetic D']);const [a,b,c,d]=f.accounts.map(x=>x.id),[sa,sb,sc,sd]=clients;
 await mac(f,'set-super',a,{super:true});await sa.login();signedOut.length=0;
 const m=await mac(f,'invite',b,{}),dev=await rawEnroll(f,b,m.invitation!.secret);await mac(f,'approve',b,{credentialId:dev.credentialId,readBack:dev.readBack});await dev.c.login();
 const bCreds=remoteOf(f,b).credentials.filter(x=>x.state==='active').map(x=>x.id).sort();assert.equal(bCreds.length,2);signedOut.length=0;
 const ids=(account:string)=>signedOut.filter(x=>x.account===account).map(x=>x.credentialId).sort();
 // Mac revoke-sessions (revoke-all): both of B's devices are reported signed out; nobody else.
 await mac(f,'revoke-sessions',b,{});assert.deepEqual(ids(b),bCreds);assert.deepEqual(signedOut.filter(x=>x.account!==b),[]);
 // Super phone block on C: C's device reported.
 signedOut.length=0;const cCred=remoteOf(f,c).credentials.find(x=>x.state==='active')!.id;
 assert.equal((await phone(sa,'block',c)).status,200);assert.deepEqual(signedOut,[{account:c,credentialId:cCred}]);
 // Super phone revoke-sessions on D.
 signedOut.length=0;const dCred=remoteOf(f,d).credentials.find(x=>x.state==='active')!.id;
 assert.equal((await phone(sa,'revoke-sessions',d)).status,200);assert.deepEqual(signedOut,[{account:d,credentialId:dCred}]);
 // revoke-device: only that device.
 await sb.login();await dev.c.login();signedOut.length=0;
 assert.equal((await phone(sa,'revoke-device',b,{handle:handleFor(sa,b,dev.credentialId)})).status,200);assert.deepEqual(signedOut,[{account:b,credentialId:dev.credentialId}]);
 void sc;void sd;
});

test('X L-4: SESSION EXPIRY TELLS THE DEVICE REGISTRY - an idle-expired phone session calls signedOut once; a live one does not',async t=>{
 // Injected server clock; sessions are admitted on the runtime directly (as identityRemote.test.ts does), so no wall-time browser proof is involved.
 const clock={at:Date.now()};const {f,clients,signedOut}=await setup(t,['Synthetic A','Synthetic B'],true,{now:()=>clock.at});
 const [a,b]=f.accounts.map(x=>x.id),[sa,sb]=clients;const aCred=remoteOf(f,a).credentials.find(x=>x.state==='active')!.id;
 // B's device signs in a second time; its first session will idle out while the second stays live.
 const bOld=sb.token();await sb.login();assert.notEqual(sb.token(),bOld);
 clock.at+=30*60_000;f.identity.admitRemote(sb.token(),true)!.release();assert.equal(signedOut.length,0);
 clock.at+=31*60_000;// A idle 61 min (past the 60-min personal idle), B idle 31 min
 assert.equal(f.identity.admitRemote(sa.token(),false),null,'A expired');assert.deepEqual(signedOut,[{account:a,credentialId:aCred}]);
 const live=f.identity.admitRemote(sb.token(),false);assert.ok(live,'B live');live!.release();assert.deepEqual(signedOut.filter(x=>x.account===b),[]);
 assert.equal(f.identity.admitRemote(sa.token(),false),null);assert.equal(signedOut.length,1,'reported once');
 // B's first session expires, but the same device is still signed in on its second session: not reported.
 assert.equal(f.identity.admitRemote(bOld,false),null,'B first session expired');assert.deepEqual(signedOut.filter(x=>x.account===b),[],'device still signed in elsewhere');
});

test('X native delta (1): BIOVAULT ON FROM A PHONE IS 403 - a Super phone set-feature {feature:biovault,on:true} changes nothing; the Mac admin can switch it',async t=>{
 const {f,native,clients}=await setup(t,['Synthetic A','Synthetic B']);const [a,b]=f.accounts.map(x=>x.id),[sa]=clients;
 await mac(f,'set-super',a,{super:true});await sa.login();
 const snap=()=>JSON.stringify({rev:f.identity.snapshot()!.revision,row:row(f,b)});const before=snap();native.prompts.length=0; // ruling 16: the Owner-phone half is gone with the account
 const s=await phone(sa,'set-feature',b,{feature:'biovault',on:true});assert.equal(s.status,403,s.text);assert.match(s.text,/Personal request unavailable/);
 assert.equal(snap(),before,'Super phone: nothing changed');assert.equal(row(f,b).features.biovault,false);
 assert.deepEqual(native.prompts,[],'no Mac prompt was raised');
 // The Mac admin can still switch BioVault (fresh for ON, covered for OFF).
 await mac(f,'set-feature',b,{feature:'biovault',on:true});assert.equal(row(f,b).features.biovault,true);
 await mac(f,'set-feature',b,{feature:'biovault',on:false});assert.equal(row(f,b).features.biovault,false);
});

test('X N-5: SUPER INVITE CAPACITY - no owner row shows in a Super board; 32 open person invites refuse with the generic text',async t=>{
 const {f,clients}=await setup(t);const [a,b,c]=f.accounts.map(x=>x.id),[sa]=clients;
 await mac(f,'set-super',a,{super:true});await mac(f,'set-invite',a,{canInvite:true});await sa.login();
 for(let i=0;i<16;i++)await mac(f,'invite',b,{});for(let i=0;i<11;i++)await mac(f,'invite',c,{});
 const open=(s:ReturnType<typeof f.identity.snapshot>)=>s!.accounts.flatMap(x=>(x as {remote?:{invitations:{state:string;expiresAt:number}[]}}).remote?.invitations??[]).filter(i=>i.state==='prepared').length;
 assert.equal(open(f.identity.snapshot()),27,'27 open person invites');
 for(let i=0;i<4;i++){const l=await board(sa.request),r=await sa.request('POST','/users/actions',{version:1,action:'invite',grantRevision:l.grantRevision,displayName:'Synthetic Cap '+(28+i),expectedRevision:f.identity.snapshot()!.revision});assert.equal(r.status,200,r.text);}
 assert.equal(open(f.identity.snapshot()),31);
 const list=await board(sa.request);assert.equal(list.people.some((p:{id:string})=>p.id==='owner-personal'),false,'no Owner row in the Super board');
 assert.equal(JSON.stringify(list).includes('owner-personal'),false);
 const ok=await sa.request('POST','/users/actions',{version:1,action:'invite',grantRevision:list.grantRevision,displayName:'Synthetic Cap 32',expectedRevision:f.identity.snapshot()!.revision});
 assert.equal(ok.status,200,ok.text);assert.equal(open(f.identity.snapshot()),32);
 const l2=await board(sa.request),refused=await sa.request('POST','/users/actions',{version:1,action:'invite',grantRevision:l2.grantRevision,displayName:'Synthetic Cap 33',expectedRevision:f.identity.snapshot()!.revision});
 assert.equal(refused.status,403,refused.text);
 const other=await sa.request('POST','/users/actions',{version:1,action:'invite',grantRevision:l2.grantRevision,displayName:'Synthetic Forged',expectedRevision:f.identity.snapshot()!.revision,super:true});
 assert.equal(other.status,403);assert.equal(refused.text,other.text,'capacity refusal is the same generic text as any other refusal');
 assert.equal(/capacity|limit|owner/i.test(refused.text),false);
 assert.equal(open(f.identity.snapshot()),32,'no invite was added');
 // The Mac/Owner path keeps Helper2's host-wide cap (Owner rows count there; the Mac may see them).
 await assert.rejects(mac(f,'invite',b,{}),/Invitation capacity unavailable\./,'the Mac is limited by the host-wide cap, not by the Super person count');
});

test('X N-5: an in-review person invite (pending device) counts toward a Super\'s capacity like an open one',async t=>{
 const {f,clients}=await setup(t);const [a,b,c]=f.accounts.map(x=>x.id),[sa]=clients;
 await mac(f,'set-super',a,{super:true});await sa.login();
 for(let i=0;i<16;i++)await mac(f,'invite',b,{});for(let i=0;i<15;i++)await mac(f,'invite',c,{});
 const m=await mac(f,'invite',c,{});await rawEnroll(f,c,m.invitation!.secret);
 assert.ok(remoteOf(f,c).credentials.some(x=>x.state==='pending'),'one invite is in review');
 const l=await board(sa.request),r=await sa.request('POST','/users/actions',{version:1,action:'invite',grantRevision:l.grantRevision,displayName:'Synthetic Over',expectedRevision:f.identity.snapshot()!.revision});
 assert.equal(r.status,403,'31 open + 1 in review = 32: '+r.text);
});

// X r2 M-1(b) / rb3-r4 Auditor FA-o (Owner ruling 4): the Owner-phone targeted re-invite is removed entirely;
// no phone re-invites an existing person, with or without an approved device; only the Mac does.

// X r2 M-1(a), decided (no longer pending): no phone, the Owner's included, approves a
// device onto a person who already has an approved one; only the Mac admin does.

// X r2 M-1(a)+(b), decided, end to end: once B has an approved device, the Owner's phone can neither re-invite
// B, nor approve a device that enrolled onto B (even with an invitation the Owner's phone made before B was approved); the Mac can.

// rb3-r5 F2 (Code Reviewer r4 F2/M3): Super and Can-invite toggles each bump the person's account, remote and roles
// revisions, so every session of that person ends (401) and the device signs in again. Behaviour kept, not roles-only.
test('rb3-r5 F2: set-super and set-invite ON and OFF each bump account, remote and roles revisions and end the person\'s sessions',async t=>{
 const {f,clients}=await setup(t,['Synthetic A']);const a=f.accounts[0].id,[sa]=clients;
 const step=async(action:string,extra:Record<string,unknown>)=>{
  const r0=row(f,a);assert.equal((await sa.request('GET','/context')).status,200,'live before '+action);
  await mac(f,action,a,extra);const r1=row(f,a);
  assert.equal(r1.accountRevision,r0.accountRevision+1,action+' bumps accountRevision');
  assert.equal(r1.remoteRevision,r0.remoteRevision+1,action+' bumps remoteRevision');
  assert.equal(r1.rolesRevision,r0.rolesRevision+1,action+' bumps rolesRevision');
  assert.equal((await sa.request('GET','/context')).status,401,action+' ends the session');
  await sa.login();assert.equal((await sa.request('GET','/context')).status,200,'signs in again after '+action);};
 await step('set-super',{super:true});await step('set-invite',{canInvite:true});
 await step('set-invite',{canInvite:false});await step('set-super',{super:false});
});

// rb3-r5 F1: /context management.actions lists users.invite only while capabilities.invite is true.
test('rb3-r5 F1: management.actions omits users.invite while capabilities.invite is false and lists it once Can invite is on',async t=>{
 const {f,clients}=await setup(t,['Synthetic A']);const a=f.accounts[0].id,[sa]=clients;
 await mac(f,'set-super',a,{super:true});await sa.login();
 let c=(await sa.request('GET','/context')).value.data;assert.equal(c.capabilities.invite,false);
 assert.deepEqual(c.management.actions,SUPER_ACTIONS.filter(x=>x!=='users.invite'),'no users.invite without Can invite');
 await mac(f,'set-invite',a,{canInvite:true});await sa.login();
 c=(await sa.request('GET','/context')).value.data;assert.equal(c.capabilities.invite,true);assert.deepEqual(c.management.actions,[...SUPER_ACTIONS]);
 await mac(f,'set-invite',a,{canInvite:false});await sa.login();
 c=(await sa.request('GET','/context')).value.data;assert.equal(c.capabilities.invite,false);assert.equal(c.management.actions.includes('users.invite'),false);
});

test('only the Mac may confirm or discard an enabled permission from the legacy profile',async t=>{
 const {LEGACY_PRIVATE_AUTHORITY}=await import('../shared/contracts/privateConnection.js');
 const authority={...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile' as const,personalTools:undefined as true|undefined};
 const {f,clients}=await setup(t,['Synthetic Super','Synthetic target'],true,{privateAuthority:authority});
 const [s,target]=f.accounts.map(p=>p.id),[superClient,user]=clients;
 await mac(f,'set-super',s,{super:true});
 await mac(f,'set-feature',target,{feature:'imagine',on:false});await mac(f,'set-feature',target,{feature:'imagine',on:true});
 authority.personalTools=true;await f.restart();
 await superClient.login();await user.login();
 const session=await f.identity.issueHostSession({description:'Synthetic Mac after restart'});
 const admin=f.identity.admit(session.token,'admin')!;t.after(()=>admin.release());
 const expanded={...f,admin};
 assert.equal((await user.request('GET','/context')).value.data.availableFeatures.imagine,false);
 for(const on of [false,true]){
  assert.equal((await phone(superClient,'set-feature',target,{feature:'imagine',on})).status,403);
 }
 await mac(expanded,'set-feature',target,{feature:'imagine',on:true});
 assert.equal((await user.toolRequest('GET','/imagine')).status,200);
 assert.equal((await phone(superClient,'set-feature',target,{feature:'imagine',on:false})).status,200);
 assert.equal((await user.toolRequest('GET','/imagine')).status,403);
 assert.equal((await phone(superClient,'set-feature',target,{feature:'imagine',on:true})).status,200);
 assert.equal((await user.toolRequest('GET','/imagine')).status,200);
 for(const on of [false,true])assert.equal((await phone(superClient,'set-feature',target,{feature:'biovault',on})).status,403);
});

test('mounted Personal manager uses signed feature, unblock and confirmed device routes; stale and other-person authority fail closed',async t=>{
 const {El,doc}=await import('../client/managedPeopleDom.fixture.js');
 const {mountPersonalUsersAccess}=await import('../src/lib/zeroos/personalUsersAccessView.js');
 const {createPersonalUsersAccessApi}=await import('../src/lib/zeroos/personalUsersAccessApi.js');
 const {PersonalRequestError}=await import('../client/personalClient.js');
 const {f,clients}=await setup(t,['Super One','User Two','Super Three'],false);
 const [a,b,c]=f.accounts.map(x=>x.id),[sa,sb]=clients;
 await mac(f,'set-super',a,{super:true});await mac(f,'set-super',c,{super:true});await sa.login();
 const calls:{path:string;action:Record<string,unknown>;status:number}[]=[],errors:unknown[]=[];
 let refuseReads=false;
 const api=createPersonalUsersAccessApi({
  async read(path){if(refuseReads)throw Error('Offline');const res=await sa.request('GET',path);assert.equal(res.status,200,res.text);return res.value.data;},
  async write(path,body){const res=await sa.request('POST',path,body as Record<string,unknown>);calls.push({path,action:body as Record<string,unknown>,status:res.status});
   if(res.status!==200)throw new PersonalRequestError(res.status===403?'forbidden':'operation','Change not confirmed.');return res.value.data;}
 });
 const root=new El('section'),view=mountPersonalUsersAccess(root as unknown as HTMLElement,api,e=>errors.push(e),doc as unknown as Document,PRIVATE_ORIGIN);
 t.after(()=>view.destroy());
 const wait=async(check:()=>boolean)=>{for(let i=0;i<300&&!check();i++)await new Promise(r=>setTimeout(r,5));assert.ok(check(),'mounted view settled');};
 const card=(id:string)=>root.all().find(n=>n.tagName==='article'&&n.dataset.personId===id);
 const find=(text:string)=>card(b)?.all().find(n=>n.tagName==='button'&&!n.disabled&&(n.textContent===text||(text==='Imagine'&&n.attrs.role==='switch'&&n.attrs['aria-label']==='Imagine for User Two')));
 const ctx=async()=>(await sa.request('GET','/context')).value.data.management;
 view.setContext(await ctx());await wait(()=>!!find('Imagine'));
 assert.deepEqual(card(b)!.all().filter(n=>n.attrs.role==='switch').map(n=>n.attrs['aria-label']),['Imagine for User Two']);
 assert.equal(card(a)!.all().some(n=>n.tagName==='button'),false);
 assert.equal(card(c)!.all().some(n=>n.tagName==='button'),false);
 find('Imagine')!.onclick!();await wait(()=>find('Imagine')?.attrs['aria-checked']==='false');
 assert.equal(calls.at(-1)?.path,'/users/actions');assert.equal(calls.at(-1)?.action.targetId,b);assert.equal(row(f,b).features.imagine,false);
 // A Mac change made after the row was displayed must refuse the stale CAS. No stale data remains visible if the reread fails.
 const stale=find('Imagine')!;await mac(f,'set-feature',b,{feature:'biovault',on:true});refuseReads=true;
 stale.onclick!();await wait(()=>errors.length>0&&!card(b));assert.equal(calls.at(-1)?.status,409);assert.equal(row(f,b).features.imagine,false);
 refuseReads=false;await mac(f,'block',b,{});view.setContext(await ctx());await wait(()=>!!find('Unblock access'));
 assert.equal(find('Imagine'),undefined);assert.equal(find('Remove device'),undefined);
 find('Unblock access')!.onclick!();await wait(()=>!!find('Remove device'));assert.equal(row(f,b).status,'approved');
 await sb.login();view.setContext(await ctx());await wait(()=>!!find('Remove device'));const before=calls.length;find('Remove device')!.onclick!();assert.ok(find('Keep device'));assert.equal(calls.length,before);
 find('Keep device')!.onclick!();assert.equal(calls.length,before);find('Remove device')!.onclick!();find('Remove device')!.onclick!();
 await wait(()=>calls.length===before+1);assert.equal(calls.at(-1)?.status,200);await wait(()=>card(b)!==undefined&&!find('Remove device')&&!find('Keep device'));
 const {action,status}=calls.at(-1)!;assert.equal(status,200);assert.equal(action.targetId,b);assert.match(String(action.handle),/^dh_[A-Za-z0-9_-]{32}$/);assert.equal(action.credentialId,undefined);
 assert.equal((await sb.request('GET','/context')).status,401);assert.equal((await sa.request('GET','/context')).status,200);
 view.setContext(null);assert.equal(root.hidden,true);assert.equal(root.all().some(n=>n.dataset.personId!==undefined),false);
});
