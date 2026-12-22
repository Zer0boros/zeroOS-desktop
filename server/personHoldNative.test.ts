// Routine-safe: actual Identity/HostEntry and durable IO on fixture-owned temporary roots.
// No listener, GUI, LocalAuthentication, helper, Keychain, model or Owner data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough,Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import path from 'node:path';
import {registeredFoundation} from './registeredPrincipals.fixture.js';
import {createIdentityRuntime,type Operation,type RegisteredAccount} from './identity.js';
import {HostEntry,type ConfirmationRequest} from './hostEntry.js';
import {browserRegistrationMessage} from '../shared/contracts/identityProof.js';
import {createIdentityRouteHandler} from './routes/identity.js';
import {readJson} from './identity.fixture.js';
import {createHttpUsersAccessAdapter} from '../src/lib/zeroos/usersAccessApi.js';
import {holdReviewOperation} from '../src/components/zeroos/users-access/HoldReview.js';
import {normalizeView} from '../src/lib/zeroos/usersAccessClient.js';
import {listedPeople} from '../src/lib/zeroos/usersAccessBoard.js';

async function fixture(t:test.TestContext){
 const f=await registeredFoundation(t);
 const second=await f.runtime.provisionRegisteredAccount(f.ticket,f.binding,{displayName:'Synthetic Person',expectedRevision:f.runtime.snapshot()!.revision});
 await f.runtime.applyRestoreHold('synthetic recovery');
 f.ticket.release();assert.equal(await f.runtime.close({timeoutMs:2000}),'clean');
 let now=Date.now();
 const host=new HostEntry({epoch:()=>rt.snapshot()?.epoch??null,storeId:()=>rt.snapshot()?.storeId??null,onLoss:()=>{},now:()=>now});
 const rt=createIdentityRuntime({directory:path.join(f.root,'identity'),listenerAudience:'host-local',remotePreview:true,reviewTtlMs:60000,now:()=>now,
  lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},hostEntryAuthority:host,nativeConfirmation:host});
 assert.equal(await rt.open(),'ready');
 const pipe=new PassThrough(),key=randomBytes(32).toString('base64url'),headers={'x-zeroos-host-key':key};
 host.attach(pipe);pipe.write(JSON.stringify({v:1,key})+'\n');
 const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),j=pair.publicKey.export({format:'jwk'});
 const browserKey=Buffer.concat([Buffer.from([4]),Buffer.from(j.x!,'base64url'),Buffer.from(j.y!,'base64url')]).toString('base64url');
 const tokens=new Map<string,string>();
 const session=async(admin=true)=>{
  const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),j=pair.publicKey.export({format:'jwk'});
  const browserKey=Buffer.concat([Buffer.from([4]),Buffer.from(j.x!,'base64url'),Buffer.from(j.y!,'base64url')]).toString('base64url');
  const entry=admin?host.prepare(host.mint(headers)!)!:host.prepareContent()!;
  const input={description:'synthetic registered hold',entry,browserKey,signature:sign('sha256',Buffer.from(browserRegistrationMessage(entry,browserKey)),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};
  assert.ok(host.beginPair(input,admin?'admin':'content'));const p=host.poll(headers)!;
  assert.ok(host.respond(headers,{id:p.id,digest:p.digest,decision:'approve-fresh'}));
  const issued=await rt.issueHostSession(input),ticket=rt.admit(issued.token,admin?'admin':'personal')!;assert.ok(ticket);tokens.set(ticket.session.id,issued.token);return ticket;
 };
 const admin=await session();
 t.after(async()=>{admin.release();host.close();await rt.close({timeoutMs:2000});});
 const account=(id:string)=>rt.snapshot()!.accounts.find(a=>a.id===id)!;
 const review=(id:string)=>{const operation:Operation={kind:'review-hold',targetId:id,expectedRevision:account(id).revision};const result=rt.review(admin,operation);assert.equal(result.status,'ready');if(result.status!=='ready')throw Error('review');return {operation,id:result.effect.operationId};};
 const pending=(id:string,signal?:AbortSignal)=>{const r=review(id),outcome=rt.commit(admin,r.operation,r.id,signal),request=host.poll(headers) as ConfirmationRequest|null;assert.ok(request,'registered-person review must reach native broker');assert.equal(request.target,id);return {...r,outcome,request};};
 const respond=(request:ConfirmationRequest,decision:string,digest=request.digest)=>host.respond(headers,{id:request.id,digest,decision});
 const handler=createIdentityRouteHandler(rt,f.binding);
 const adapter=(ticket=admin)=>createHttpUsersAccessAdapter('http://127.0.0.1:3000',async(input,init)=>{
  const req=Object.assign(Readable.from(init?.body?[Buffer.from(String(init.body))]:[]),{method:init?.method??'GET',headers:{origin:'http://127.0.0.1:3000',cookie:'zeroos_identity='+tokens.get(ticket.session.id)}}) as IncomingMessage;
  const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;
  let status=0,body:unknown;
  await handler({req,res,url:new URL(String(input)),readJson,sendJson:(_res,s,b)=>{status=s;body=b;}});
  assert.notEqual(status,0,'actual route must deliver an outcome');
  return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
 });
 return {...f,rt,host,headers,browserKey,admin,session,adapter,account,review,pending,respond,ids:[f.person!.id,second.id],tick:(ms:number)=>{now+=ms;}};
}

for(const order of ['first-then-later','later-then-first'] as const)test(`actual directory and UI hold selection reach native review: ${order}`,async t=>{
 const f=await fixture(t),api=f.adapter(),before=f.rt.snapshot()!;
 const ids=order==='first-then-later'?f.ids:[...f.ids].reverse();
 const board=()=>listedPeople(normalizeView(f.rt.hostUsersView(f.admin,f.binding),Date.now())).map(p=>p.id);
 assert.deepEqual(board(),f.ids);
 const initial=await api.loadDirectory();assert.equal(initial.status,'ready');if(initial.status!=='ready')throw Error('directory unavailable');
 assert.deepEqual(initial.people.map(p=>p.id),before.accounts.map(a=>a.id),'Admin directory must include every account, not only the first two');
 for(const row of initial.people){
  const canonical=before.accounts.find(a=>a.id===row.id)!;
  const keys=['id','displayName','template','lifecycle','hold','passkeys','grants','revision',...(canonical.reason?['reason']:[])].sort();
  assert.deepEqual(Object.keys(row).sort(),keys,'directory exposes only the existing metadata whitelist');
 }
 assert.deepEqual(f.rt.snapshot()!.accounts,before.accounts,'directory and board reads never release holds');assert.equal(f.host.poll(f.headers),null);
 for(const [index,id] of ids.entries()){
  const directory=await api.loadDirectory(),selected=holdReviewOperation(directory,id);assert.ok(selected,'held account is actionable through the production selector');
  assert.equal(selected.op.targetId,id);assert.equal(selected.op.expectedRevision,f.account(id).revision);
  const reviewed=await api.review(selected.op);assert.equal(reviewed.status,'ready');if(reviewed.status!=='ready')throw Error('review unavailable');
  assert.equal(f.host.poll(f.headers),null,'review alone does not request native authentication');
  const outcome=api.commit(selected.op,reviewed.effect.operationId);
  let request:ConfirmationRequest|null=null;
  for(let i=0;i<20&&!request;i++){await new Promise<void>(resolve=>setImmediate(resolve));request=f.host.poll(f.headers) as ConfirmationRequest|null;}
  assert.ok(request,'actual adapter/route commit reaches native confirmation');assert.equal(request.target,id);assert.equal(request.revision,selected.op.expectedRevision);assert.equal(request.epoch,before.epoch);
  assert.ok(f.account(id).hold,'native request is not approval');assert.ok(f.respond(request,'approve-fresh'));assert.equal((await outcome).status,'confirmed');
  const previous=before.accounts.find(a=>a.id===id)!;assert.deepEqual(f.account(id),{...previous,hold:null,revision:previous.revision+1});
  assert.equal(holdReviewOperation(await api.loadDirectory(),id),null,'released account has no second release action');
  if(index===0){assert.ok(board().includes(ids[1]));assert.ok(holdReviewOperation(await api.loadDirectory(),ids[1]),'other held account remains actionable after list refresh');assert.deepEqual(f.account(ids[1]),before.accounts.find(a=>a.id===ids[1]));}
 }
 assert.deepEqual(f.account('studio'),before.accounts[0]);assert.deepEqual(f.rt.snapshot()!.roles,before.roles);
 const studio=f.pending('studio');assert.ok(f.respond(studio.request,'approve-fresh'));assert.equal((await studio.outcome).status,'confirmed');
 const content=await f.session(false);t.after(()=>content.release());const personal=f.adapter(content);
 assert.equal((await personal.loadDirectory()).status,'unavailable','content session cannot read Admin directory');
 assert.equal((await personal.review({kind:'review-hold',targetId:f.ids[0],expectedRevision:f.account(f.ids[0]).revision})).status,'unavailable');
 assert.equal(f.host.poll(f.headers),null,'refused content requests never reach native broker');content.release();
});

test('two same-name registered holds use exact native proof and persist independently',async t=>{
 const f=await fixture(t),before=f.rt.snapshot()!;
 const held=f.account(f.ids[0]) as RegisteredAccount;assert.throws(()=>f.rt.beginRemoteAuthentication(held.remote.credentials[0].id,f.browserKey),/sign-in unavailable/i);
 for(const id of f.ids){
  const p=f.pending(id);assert.equal(p.request.revision,f.account(id).revision);assert.equal(p.request.epoch,before.epoch);
  assert.equal(f.respond(p.request,'approve-fresh','0'.repeat(64)),false);
  assert.ok(f.respond(p.request,'approve-fresh'));assert.equal((await p.outcome).status,'confirmed');
  assert.equal(f.respond(p.request,'approve-fresh'),false,'native response is single use');
  assert.equal((await f.rt.commit(f.admin,p.operation,p.id)).status,'refused','review is single use');
  const old=before.accounts.find(a=>a.id===id)!;
  assert.deepEqual(f.account(id),{...old,hold:null,revision:old.revision+1});
  if(id===f.ids[0])assert.deepEqual(f.account(f.ids[1]),before.accounts.find(a=>a.id===f.ids[1]));
 }
 assert.deepEqual(f.account('studio'),before.accounts[0],'person release does not clear Studio hold');
 assert.deepEqual(f.rt.snapshot()!.roles,before.roles);
 const active=f.account(f.ids[0]) as RegisteredAccount;
 assert.ok(f.rt.beginRemoteAuthentication(active.remote.credentials[0].id,f.browserKey),'existing active credential can reach sign-in after hold release');
 const saved=f.rt.snapshot()!;f.admin.release();assert.equal(await f.rt.close({timeoutMs:2000}),'clean');
 const restarted=createIdentityRuntime({directory:path.join(f.root,'identity'),listenerAudience:'host-local',lifetimes:{admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}}});
 assert.equal(await restarted.open(),'ready');assert.deepEqual(restarted.snapshot()!.accounts,saved.accounts,'clean reopen retains exact releases');assert.equal(await restarted.close({timeoutMs:2000}),'left-open','read-only reopen has not opened an authentication generation');
});

for(const mode of ['deny','cancel','approve','approve-known','abort','expiry','forget','lane-loss','sign-out','restore'] as const)test(`registered hold refuses ${mode} without clearing any account`,async t=>{
 const f=await fixture(t),before=f.rt.snapshot()!,controller=new AbortController(),p=f.pending(f.ids[0],controller.signal);
 if(mode==='abort')controller.abort();
 else if(mode==='expiry'){f.tick(120001);assert.equal(f.respond(p.request,'approve-fresh'),false);}
 else if(mode==='forget')f.host.forget();
 else if(mode==='lane-loss')f.host.close();
 else if(mode==='sign-out'){
  const op:Operation={kind:'sign-out'},r=f.rt.review(f.admin,op);assert.equal(r.status,'ready');if(r.status!=='ready')throw Error('review');await f.rt.commit(f.admin,op,r.effect.operationId);f.respond(p.request,'approve-fresh');
 }else if(mode==='restore'){await f.rt.applyRestoreHold('second synthetic restore');assert.equal(f.respond(p.request,'approve-fresh'),false);}
 else {f.respond(p.request,mode);if(mode==='approve-known')controller.abort();}
 assert.equal((await p.outcome).status,'refused');
 for(const a of before.accounts)assert.deepEqual(f.account(a.id).hold,a.hold);
 assert.equal(f.rt.snapshot()!.activity.some(a=>a.kind==='hold-released'),false);
});

test('registered hold review rejects content, unknown target, changed operation and wrong session before native work',async t=>{
 const f=await fixture(t),r=f.review(f.ids[0]),other=await f.session();t.after(()=>other.release());
 assert.equal((await f.rt.commit(other,r.operation,r.id)).status,'refused');assert.equal(f.host.poll(f.headers),null);
 const swapped=f.review(f.ids[0]);assert.equal((await f.rt.commit(f.admin,{...swapped.operation,targetId:f.ids[1]},swapped.id)).status,'refused');assert.equal(f.host.poll(f.headers),null);
 for(const targetId of ['unknown','person_'+'0'.repeat(32)])assert.equal(f.rt.review(f.admin,{kind:'review-hold',targetId,expectedRevision:1}).status,'unavailable');
 assert.equal(f.rt.review(f.admin,{...r.operation,expectedRevision:0}).status,'unavailable');
 const studio=f.pending('studio');assert.ok(f.respond(studio.request,'approve-fresh'));assert.equal((await studio.outcome).status,'confirmed');
 const content=await f.session(false);t.after(()=>content.release());assert.equal(f.rt.review(content,r.operation).status,'unavailable');content.release();other.release();
});

 test('concurrent registered hold reviews recheck the target revision before durable release',async t=>{
 const f=await fixture(t),first=f.review(f.ids[0]),second=f.review(f.ids[0]);
 const firstOutcome=f.rt.commit(f.admin,first.operation,first.id),firstRequest=f.host.poll(f.headers) as ConfirmationRequest;assert.ok(firstRequest);
 const secondOutcome=f.rt.commit(f.admin,second.operation,second.id);
 assert.ok(f.respond(firstRequest,'approve-fresh'));assert.equal((await firstOutcome).status,'confirmed');
 const request=f.host.poll(f.headers) as ConfirmationRequest;assert.ok(request);assert.ok(f.respond(request,'approve-fresh'));
 assert.equal((await secondOutcome).status,'refused');assert.equal(f.rt.snapshot()!.activity.filter(a=>a.kind==='hold-released').length,1);
 assert.ok(f.account(f.ids[1]).hold);
});
