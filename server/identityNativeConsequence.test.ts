// Disposable roots and real Identity/HostEntry HTTP. All human/platform decisions are injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import type {IdentityStore} from './identity.js';
import {UI,raw,fixture} from './testSupport/identityConsequenceFixture.js';
async function pending(f:Awaited<ReturnType<typeof fixture>>){
 for(let i=0;i<200;i++){const row=f.host.poll(f.headers);if(row?.kind==='identity.review-hold')return row;await new Promise(r=>setTimeout(r,5));}
 throw Error('no native hold confirmation');
}
for(const scenario of ['approve','cancel','deny','expired','wrong-digest','wrong-operation','wrong-target','controller-exit','Stop','browser-forgery']){
 test('Run36 exact HTTP hold release: '+scenario,{timeout:15000},async t=>{
  const f=await fixture();t.after(f.close);const before=await f.readStore();
  const operation=scenario==='wrong-operation'?{kind:'sign-out'}:scenario==='wrong-target'?{...f.operation,targetId:'owner-personal'}:f.operation;
  const committing=f.signed('/identity/commit',{operation,operationId:f.operationId});
  if(['wrong-operation','wrong-target'].includes(scenario))assert.equal((await committing).json.data.status,'refused');
  else {
   const p=await pending(f);assert.equal(p.target,'studio');assert.equal(p.revision,f.operation.expectedRevision);
   if(scenario==='controller-exit')f.host.close();
   else if(scenario==='Stop'){
    const stopped=await raw(f.origin+'/lifecycle/stop','POST',{Origin:UI,Cookie:f.cookie},{});assert.equal(stopped.status,200);assert.ok(f.effects.includes('/lifecycle/stop'));
   } else if(scenario==='expired')f.tick();
   else if(scenario==='browser-forgery'){
    const result=await raw(f.origin+'/identity/host/confirmation','POST',{Origin:UI,Cookie:f.cookie},{id:p.id,digest:p.digest,decision:'approve-fresh'});assert.equal(result.status,403);
   }
   const invalid=['expired','controller-exit','Stop'].includes(scenario);
   const digest=scenario==='wrong-digest'?'0'.repeat(64):p.digest;
   const decision=scenario==='cancel'||scenario==='deny'?scenario:'approve-fresh';
   if(scenario==='browser-forgery'||scenario==='wrong-digest'){
    if(scenario==='wrong-digest')assert.equal(f.host.respond(f.headers,{id:p.id,digest,decision}),false);
    assert.equal(await f.readStore(),before,'bad browser/digest causes no write');
    f.host.respond(f.headers,{id:p.id,digest:p.digest,decision:'cancel'});
   } else assert.equal(f.host.respond(f.headers,{id:p.id,digest,decision}),!invalid);
   const outcome=await committing;
   if(scenario==='approve'){
    assert.equal(outcome.json.data.status,'confirmed');const after=await f.readStore(),saved=JSON.parse(after) as IdentityStore;
    assert.equal(saved.accounts[0].hold,null);assert.equal(saved.accounts[0].revision,f.operation.expectedRevision!+1);
    assert.deepEqual(saved.accounts[1],(JSON.parse(before) as IdentityStore).accounts[1]);
    assert.equal(saved.accounts[0].lifecycle,'active');
    assert.equal(f.host.respond(f.headers,{id:p.id,digest:p.digest,decision:'approve-fresh'}),false,'proof response is one-use');
    assert.equal((await f.signed('/identity/commit',{operation:f.operation,operationId:f.operationId})).json.data.status,'refused','operation is one-use');
    assert.equal(await f.readStore(),after,'duplicate cannot write');
   } else assert.ok(outcome.status===401||outcome.json.data.status==='refused');
  }
  if(scenario!=='approve')assert.equal(await f.readStore(),before,'denied release must not write anything');
 });
}
test('Run36 stale target revision at the writer turn cannot release or record twice',{timeout:15000},async t=>{
 const f=await fixture();t.after(f.close);const before=JSON.parse(await f.readStore()) as IdentityStore;
 const review=await f.signed('/identity/review',{operation:f.operation});assert.equal(review.json.data.status,'ready');
 const first=f.signed('/identity/commit',{operation:f.operation,operationId:f.operationId});
 const p=await pending(f);
 const token=f.cookie.match(/(?:^|; )zeroos_identity=([^;]+)/)![1],ticket=f.runtime.admit(token,'admin')!;
 assert.ok(ticket);t.after(ticket.release);
 // The second valid Admin review enters the same owner while the first native prompt waits.
 const second=f.runtime.commit(ticket,f.operation,review.json.data.effect!.operationId);
 assert.equal(f.host.respond(f.headers,{id:p.id,digest:p.digest,decision:'approve-fresh'}),true);
 assert.equal((await first).json.data.status,'confirmed');
 const next=f.host.poll(f.headers)!;assert.notEqual(next.id,p.id);
 assert.equal(f.host.respond(f.headers,{id:next.id,digest:next.digest,decision:'approve-fresh'}),true);
 assert.equal((await second).status,'refused');
 const after=JSON.parse(await f.readStore()) as IdentityStore;
 assert.equal(after.revision,before.revision+1);
 assert.equal(after.accounts[0].revision,before.accounts[0].revision+1);
 assert.equal(after.activity.filter(a=>a.kind==='hold-released').length,1);
 assert.deepEqual(after.accounts[1],before.accounts[1]);ticket.release();
});
// A real Swift peer is opt-in. The default safe suite does not launch a compiler or any native UI.
for(const scenario of ['approve','cancel','deny','availability-loss','inactive','return','hidden','minimized','ordered-out','readback','expiry','closed','Stop','revoked','consumed']){
 test('Run36 Swift → HTTP → durable Identity: '+scenario,{skip:!process.env.ZEROOS_CONSEQUENCE_PEER,timeout:15000},async t=>{
  const f=await fixture();t.after(f.close);const before=await f.readStore();
  const committing=f.signed('/identity/commit',{operation:f.operation,operationId:f.operationId});const p=await pending(f);
  const child=spawn(process.env.ZEROOS_CONSEQUENCE_PEER!,[],{stdio:['pipe','pipe','pipe'],env:process.env});
  t.after(()=>{if(child.exitCode===null)child.kill();});const exited=once(child,'exit');let stderr='';child.stderr.on('data',d=>{stderr+=d;});
  child.stdin.write(JSON.stringify({origin:f.origin,key:f.key,now:f.now()})+'\n');
  let prompts=0,posts=-1,decision='';
  for await(const line of createInterface({input:child.stdout})){
   const message=JSON.parse(line) as {event:string;id:string;digest:string;target:string;revision:number;epoch:number;reason:string;posts:number;decision:string};
   if(message.event==='prompt'){
    prompts++;assert.equal(message.id,p.id);assert.equal(message.digest,p.digest);assert.equal(message.target,p.target);assert.equal(message.revision,p.revision);assert.equal(message.epoch,p.epoch);assert.match(message.reason,/Release the Identity hold on studio/);
    if(scenario==='Stop')assert.equal((await raw(f.origin+'/lifecycle/stop','POST',{Origin:UI,Cookie:f.cookie},{})).status,200);
    if(scenario==='closed')f.host.close();
    // The current contract is one fresh native decision. Interrupt it before its callback returns.
    assert.equal(await f.readStore(),before);
    if(scenario==='revoked')f.runtime.endHostAdmin();
    if(scenario==='consumed')assert.equal(f.host.respond(f.headers,{id:p.id,digest:p.digest,decision:'cancel'}),true);
    child.stdin.write(scenario+'\n');
   } else if(message.event==='done'){posts=message.posts;decision=message.decision;}
  }
  const [code]=await exited;assert.equal(code,0,stderr);assert.equal(prompts,1);
  if(scenario==='expiry')f.tick(); // Reap the unanswered expired proof without waiting two minutes.
  if(['expiry','closed','Stop'].includes(scenario))f.host.poll(f.headers);
  const outcome=await committing;
  if(['cancel','availability-loss','inactive','return','hidden','minimized','ordered-out','readback'].includes(scenario))assert.equal(decision,'cancel');
  if(scenario==='approve'){
   assert.equal(outcome.json.data.status,'confirmed');assert.equal(f.runtime.snapshot()!.accounts[0].hold,null);assert.equal(posts,1);
  }else{assert.ok(outcome.status===401||outcome.json.data.status==='refused');assert.equal(await f.readStore(),before);}
  if(['closed','Stop','expiry'].includes(scenario))assert.equal(posts,0,'late callback must never POST');
  else assert.equal(posts,1,'duplicate poll cannot repeat submission');
 });
}

test('hold HTTP disconnect removes pending prompt without a write',{timeout:10000},async t=>{
 const f=await fixture();t.after(f.close);const before=await f.readStore(),abort=new AbortController();
 const request=f.signed('/identity/commit',{operation:f.operation,operationId:f.operationId},abort.signal);
 const rejected=assert.rejects(request,/abort/i);const p=await pending(f);abort.abort();await rejected;
 for(let i=0;i<200&&f.host.poll(f.headers);i++)await new Promise(r=>setTimeout(r,5));
 assert.equal(f.host.poll(f.headers),null);
 assert.equal(f.host.respond(f.headers,{id:p.id,digest:p.digest,decision:'approve-fresh'}),false);
 assert.equal(await f.readStore(),before);
});
