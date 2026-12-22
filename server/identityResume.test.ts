// Remembered ZER0 re-entry after a zeroOS restart (t129u). The frozen key helper stays bound to its
// session id and signs only zeroos-request-v1 for it, so resume proves possession with that proof over
// {reservation,publicKey,sessionId}. Only the controller's remembered-key rule (simulated here exactly
// as HostEntryClient.pairOnce) may approve; the server re-issues the same id with a new token.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {PassThrough} from 'node:stream';
import {generateKeyPairSync,sign,createHash,randomBytes,type KeyObject} from 'node:crypto';
import {cookieValue,identityCookieName} from './requestGuard.js';
import {hostFixture} from './testSupport/identityHost.js';
import {identityContentProof,durableIdentityIO,parseIdentityStore,IdentityRefusal,type IdentityStore} from './identity.js';
import {HostEntry,type PairRequest} from './hostEntry.js';
import {browserRegistrationMessage,browserProofMessage} from '../shared/contracts/identityProof.js';
const CONTENT='http://127.0.0.1:8090',ADMIN='http://127.0.0.1:8080';
type Key={privateKey:KeyObject;publicKeyText:string};
type Fixture=Awaited<ReturnType<typeof hostFixture>>;
type Remembered={publicKey:string;ceiling:string;storeId:string;epoch:number};
function pair():Key{const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const j=keys.publicKey.export({format:'jwk'});return {privateKey:keys.privateKey,publicKeyText:Buffer.concat([Buffer.from([4]),Buffer.from(j.x!,'base64url'),Buffer.from(j.y!,'base64url')]).toString('base64url')};}
const sig=(k:Key,message:string)=>sign('sha256',Buffer.from(message),{key:k.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
function send(url:string,method:string,headers:Record<string,string>,data?:string):Promise<{status:number;cookie:string;json:any}>{return new Promise((resolve,reject)=>{const r=http.request(url,{method,headers:{...headers,...(data===undefined?{}:{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(data))})}},res=>{let bytes='';res.on('data',d=>bytes+=d);res.on('end',()=>resolve({status:res.statusCode!,cookie:(res.headers['set-cookie']??[]).map(s=>s.split(';')[0]).join('; '),json:bytes?JSON.parse(bytes):null}));});r.on('error',reject);r.end(data??'');});}
/** Exactly what the frozen helper signs for the bound session: zeroos-request-v1 over the resume POST. */
function proofHeader(origin:string,k:Key,sessionId:string,data:string,over:{at?:number;nonce?:string;path?:string}={}){
 const p={sessionId,at:over.at??Date.now(),nonce:over.nonce??randomBytes(16).toString('base64url'),body:createHash('sha256').update(data).digest('hex')};
 const signature=sig(k,browserProofMessage(p,{method:'POST',url:origin+(over.path??'/identity/content/resume'),contentType:'application/json',filename:''}));
 return Buffer.from(JSON.stringify({...p,signature})).toString('base64url');
}
async function boot(f:Fixture){return (await send(f.origin+'/session','GET',{Origin:CONTENT})).cookie;}
async function reserve(f:Fixture,cookie:string){const r=await send(f.origin+'/identity/content/entry','POST',{Origin:CONTENT,Cookie:cookie},'{}');assert.equal(r.status,200);return r.json.reservation as string;}
function resume(f:Fixture,cookie:string,data:string,header:string){return send(f.origin+'/identity/content/resume','POST',{Origin:CONTENT,Cookie:cookie,'x-zeroos-proof':header},data);}
const body=(reservation:string,k:Key,sessionId:string)=>JSON.stringify({reservation,publicKey:k.publicKeyText,sessionId});
/** HostEntryClient.pairOnce: remembered resume sends approve-known; fresh content requests need live intent and local approval. */
function controller(f:Fixture,remembered:Remembered[],intent:string|null=null){
 const headers={'x-zeroos-host-key':f.key};const q=f.host.poll(headers) as PairRequest|null;assert.ok(q&&q.kind==='identity.pair','a pair request reaches the controller');
 const known=remembered.some(r=>r.publicKey===q.publicKey&&r.ceiling===q.ceiling&&r.storeId===q.storeId&&r.epoch===q.epoch);
 const decision=known&&q.intent===null?'approve-known':q.ceiling==='content'&&intent!==null&&q.intent===intent?'approve-fresh':'deny';
 const receipt=q.reauthorize&&decision==='approve-fresh'?f.host.approveBoundPair(headers,q.id,q.digest):undefined;
 if(q.reauthorize&&decision==='approve-fresh')assert.ok(receipt);
 else assert.equal(f.host.respond(headers,{id:q.id,digest:q.digest,decision}),true);
 return {decision,request:q,receipt};
}
const signedGet=(f:Fixture,cookie:string,sessionId:string,k:Key,path='/conversations')=>{const p={sessionId,at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:createHash('sha256').update('').digest('hex')};const signature=sig(k,browserProofMessage(p,{method:'GET',url:f.origin+path,contentType:'',filename:''}));return send(f.origin+path,'GET',{Origin:CONTENT,Cookie:cookie,'x-zeroos-proof':Buffer.from(JSON.stringify({...p,signature})).toString('base64url')});};
/** First Pair ZER0: separate native approval from the final HTTP redemption. */
async function offerFreshPair(f:Fixture,k:Key){
 const cookie=await boot(f);const intent=(await send(f.origin+'/identity/host/pair-content','POST',{'x-zeroos-host-key':f.key},'{}')).json.nonce as string;
 const reservation=await reserve(f,cookie);const data=JSON.stringify({reservation,publicKey:k.publicKeyText,signature:sig(k,browserRegistrationMessage(reservation,k.publicKeyText))});
 const redeem=()=>send(f.origin+'/identity/entry/complete','POST',{Origin:CONTENT,Cookie:cookie},data);
 assert.equal((await redeem()).status,202);
 const cancel=()=>send(f.origin+'/identity/entry/cancel','POST',{Origin:CONTENT,Cookie:cookie},data);
 return {cookie,redeem,cancel,intent};
}
async function prepareFreshPair(f:Fixture,k:Key,remembered:Remembered[]=[]){
 const {cookie,redeem,intent}=await offerFreshPair(f,k);
 const {decision,request}=controller(f,remembered,intent);assert.equal(decision,'approve-fresh');
 return {cookie,redeem,request};
}
async function firstPair(f:Fixture,k:Key){
 return finishFreshPair(await prepareFreshPair(f,k));
}
async function finishFreshPair({cookie,redeem,request}:Awaited<ReturnType<typeof prepareFreshPair>>){
 const issued=await redeem();assert.equal(issued.status,200);
 return {sessionId:issued.json.sessionId as string,cookie:cookie+'; '+issued.cookie,identityCookie:issued.cookie,remembered:[{publicKey:request.publicKey,ceiling:request.ceiling,storeId:request.storeId,epoch:request.epoch}]};
}

test('t129 remembered ZER0 re-enters after restart via known-key approval: same session id, new token',async t=>{
 const f=await hostFixture();t.after(f.close);const k=pair();const first=await firstPair(f,k);
 assert.equal((await signedGet(f,first.cookie,first.sessionId,k)).status,200);
 // Compare the identity inputs used by the Coding draft continuity check, never the bearer token.
 const draftOwner=(cookie:string)=>{
  const ticket=f.runtime.admit(cookieValue(cookie,identityCookieName(CONTENT)));
  assert.ok(ticket);
  try{
   const {root,principal,partitionId,storeId,epoch,accountRevision,sessionId}=identityContentProof(ticket);
   return {root,principal,partitionId,storeId,epoch,accountRevision,sessionId};
  }finally{ticket.release();}
 };
 const before=draftOwner(first.identityCookie);
 await f.restart();
 const cookie=await boot(f);
 assert.equal((await signedGet(f,cookie+'; '+first.identityCookie,first.sessionId,k,'/identity/context')).status,401,'69112 symptom: memory-only session is gone after restart');
 const reservation=await reserve(f,cookie),data=body(reservation,k,first.sessionId);
 const pending=await resume(f,cookie,data,proofHeader(f.origin,k,first.sessionId,data));assert.equal(pending.status,202);assert.equal(pending.json.status,'pending');
 const {decision,request}=controller(f,first.remembered);assert.equal(decision,'approve-known');assert.equal(request.intent,null);assert.equal(request.ceiling,'content');
 const done=await resume(f,cookie,data,proofHeader(f.origin,k,first.sessionId,data));
 assert.equal(done.status,200);assert.equal(done.json.sessionId,first.sessionId,'helper binding stays valid');
 assert.match(done.cookie,/^zeroos_identity_zer0=/);assert.notEqual(done.cookie,first.identityCookie,'new token');
 assert.deepEqual(draftOwner(done.cookie),before,'a remembered restart must preserve the draft owner');
 assert.equal((await signedGet(f,cookie+'; '+done.cookie,first.sessionId,k)).status,200);
 assert.equal((await signedGet(f,cookie+'; '+done.cookie,first.sessionId,k,'/config')).status,403,'content ceiling only');
 assert.equal((await signedGet(f,cookie+'; '+first.identityCookie,first.sessionId,k)).status,401,'old token stays dead');
 assert.equal((await resume(f,cookie,data,proofHeader(f.origin,k,first.sessionId,data))).status,403,'reservation is single-use');
 // Without restart, a second resume of the live session by the same key replaces the token only.
 const again=await reserve(f,cookie),d2=body(again,k,first.sessionId);
 assert.equal((await resume(f,cookie,d2,proofHeader(f.origin,k,first.sessionId,d2))).status,202);controller(f,first.remembered);
 const second=await resume(f,cookie,d2,proofHeader(f.origin,k,first.sessionId,d2));assert.equal(second.status,200);assert.equal(second.json.sessionId,first.sessionId);
 assert.equal((await signedGet(f,cookie+'; '+done.cookie,first.sessionId,k)).status,401,'superseded token ends');
 assert.equal((await signedGet(f,cookie+'; '+second.cookie,first.sessionId,k)).status,200);
});

type Paired = Awaited<ReturnType<typeof firstPair>>;
const context='/identity/context';
async function commit(f:Fixture,k:Key,paired:Paired,operation:
 {kind:'sign-out'|'sign-out-everywhere'}|{kind:'revoke-session';sessionId:string}){
 const post=(path:string,data:unknown)=>{
  const encoded=JSON.stringify(data);
  return send(f.origin+path,'POST',{Origin:CONTENT,Cookie:paired.cookie,
   'x-zeroos-proof':proofHeader(f.origin,k,paired.sessionId,encoded,{path})},encoded);
 };
 const review=await post('/identity/review',{operation});
 assert.equal(review.status,200);assert.equal(review.json.data.status,'ready');
 const committed=await post('/identity/commit',{operation,operationId:review.json.data.effect.operationId});
 assert.equal(committed.status,200);
 return committed.json.data;
}
async function prepareReconnect(f:Fixture,k:Key,paired:Paired,remembered=paired.remembered){
 const cookie=await boot(f);
 const reservation=await reserve(f,cookie),entry=body(reservation,k,paired.sessionId);
 const redeem=()=>resume(f,cookie,entry,proofHeader(f.origin,k,paired.sessionId,entry));
 assert.equal((await redeem()).status,202);
 const {decision,request}=controller(f,remembered);
 assert.equal(request.intent,null);
 assert.equal(decision,remembered.length?'approve-known':'deny');
 return redeem;
}
async function reconnect(f:Fixture,k:Key,paired:Paired,remembered=paired.remembered){
 return (await prepareReconnect(f,k,paired,remembered))();
}
function forget(f:Fixture){
 return send(f.origin+'/identity/host/forget','POST',{'x-zeroos-host-key':f.key},'{}');
}

test('remembered ZER0 stays signed out across repeated restarts and explicit pairing gets a new ID',async t=>{
 const f=await hostFixture();t.after(f.close);const key=pair(),first=await firstPair(f,key);
 assert.equal((await signedGet(f,first.cookie,first.sessionId,key,context)).status,200);
 assert.equal((await commit(f,key,first,{kind:'sign-out'})).status,'confirmed');
 assert.equal((await signedGet(f,first.cookie,first.sessionId,key,context)).status,401,'the prior token is revoked');
 assert.equal((await reconnect(f,key,first)).status,403,'reopening ZER0 during the same run must also refuse');
 for(let i=0;i<3;i++){
  await f.restart();
  const refused=await reconnect(f,key,first);
  assert.equal(refused.status,403);
  assert.equal(refused.cookie,'');
  assert.equal(refused.json.code,'ZEROOS-REMEMBERED-PAIRING-ENDED');
 }
 const replacementKey=pair(),replacement=await firstPair(f,replacementKey);
 assert.notEqual(replacement.sessionId,first.sessionId);
 assert.equal((await signedGet(f,replacement.cookie,replacement.sessionId,replacementKey)).status,200);
 await f.restart();
 assert.equal((await reconnect(f,key,first)).status,403);
 assert.equal((await reconnect(f,replacementKey,replacement)).status,200);
});

test('Sign out everywhere removes remembered ZER0 bindings with no live session',async t=>{
 const f=await hostFixture();t.after(f.close);
 const firstKey=pair(),first=await firstPair(f,firstKey);
 await f.restart();
 const secondKey=pair(),second=await firstPair(f,secondKey);
 assert.equal((await commit(f,secondKey,second,{kind:'sign-out-everywhere'})).status,'confirmed');
 assert.equal((await signedGet(f,second.cookie,second.sessionId,secondKey)).status,401);
 assert.equal((await reconnect(f,secondKey,second)).status,403,'sign out everywhere also fences the current run');
 await f.restart();
 assert.equal((await reconnect(f,firstKey,first)).status,403);
 assert.equal((await reconnect(f,secondKey,second)).status,403);
});

test('revoking another ZER0 session removes only its remembered eligibility',async t=>{
 const f=await hostFixture();t.after(f.close);
 const firstKey=pair(),first=await firstPair(f,firstKey);
 const secondKey=pair(),second=await firstPair(f,secondKey);
 assert.equal((await commit(f,firstKey,first,{kind:'revoke-session',sessionId:second.sessionId})).status,'confirmed');
 assert.equal((await signedGet(f,second.cookie,second.sessionId,secondKey)).status,401);
 assert.equal((await reconnect(f,secondKey,second)).status,403);
 await f.restart();
 assert.equal((await reconnect(f,secondKey,second)).status,403);
 assert.equal((await reconnect(f,firstKey,first)).status,200);
});

test('Supervisor-only Forget defeats a native approval if the saved controller key survives',async t=>{
 const f=await hostFixture();t.after(f.close);
 const key=pair(),first=await firstPair(f,key);
 assert.equal((await forget(f)).status,200);
 assert.equal((await signedGet(f,first.cookie,first.sessionId,key)).status,401);
 await f.restart();
 assert.equal((await reconnect(f,key,first)).status,403);
 const cookie=await boot(f),reservation=await reserve(f,cookie);
 const redeclaration=JSON.stringify({reservation,publicKey:key.publicKeyText,signature:sig(key,browserRegistrationMessage(reservation,key.publicKeyText))});
 const complete=()=>send(f.origin+'/identity/entry/complete','POST',{Origin:CONTENT,Cookie:cookie},redeclaration);
 assert.equal((await complete()).status,202);
 assert.equal(controller(f,first.remembered).decision,'approve-known');
 assert.equal((await complete()).status,403,'known approval cannot create a fresh session ID');
});

test('controller-only Forget cannot re-admit the old pairing if the Supervisor did not receive Forget',async t=>{
 const f=await hostFixture();t.after(f.close);
 const key=pair(),first=await firstPair(f,key);
 await f.restart();
 assert.equal((await reconnect(f,key,first,[])).status,403);
 assert.equal((await reconnect(f,key,first)).status,200,'control: the Supervisor still has matching eligibility');
});

test('a sign-out save failure ends access and reports recovery without confirming sign-out',async t=>{
 let fail=false;
 const f=await hostFixture(0,false,()=>null,'ready',{io:{...durableIdentityIO,write:async(...args)=>{
  if(fail)throw Object.assign(Error('synthetic write failure'),{code:'EIO'});
  await durableIdentityIO.write(...args);
 }}});
 t.after(f.close);
 const key=pair(),first=await firstPair(f,key);
 fail=true;
 const outcome=await commit(f,key,first,{kind:'sign-out'});
 assert.equal(outcome.status,'unknown');
 assert.match(outcome.reason,/could not save sign-out/i);
 assert.match(outcome.reason,/recover/i);
 assert.ok(!JSON.stringify(outcome).includes('Signed out'));
 assert.equal((await signedGet(f,first.cookie,first.sessionId,key)).status,401);
 const cookie=await boot(f);
 assert.equal((await send(f.origin+'/identity/content/entry','POST',{Origin:CONTENT,Cookie:cookie},'{}')).status,403,'the writer latch blocks remembered re-entry for the rest of the run');
 fail=false;
 await f.restart();
 const disk=JSON.parse(await f.readStore());
 assert.equal(disk.accounts[0].hold.kind,'recovery');
 assert.deepEqual(disk.rememberedHost,[],'recovery review cannot later re-admit a possibly revoked binding');
});

test('sign-out ends access while its confirmation waits for the durable write',async t=>{
 let slow=false,acknowledged=false;
 let started!:()=>void,unblock!:()=>void;
 const writing=new Promise<void>(resolve=>{started=resolve;});
 const release=new Promise<void>(resolve=>{unblock=resolve;});
 const f=await hostFixture(0,false,()=>null,'ready',{io:{...durableIdentityIO,write:async(...args)=>{
  if(slow){started();await release;}
  await durableIdentityIO.write(...args);
 }}});
 t.after(f.close);
 const key=pair(),first=await firstPair(f,key);
 slow=true;
 const pending=commit(f,key,first,{kind:'sign-out'}).then(result=>{acknowledged=true;return result;});
 try {
  await writing;
  assert.equal(acknowledged,false);
  assert.equal((await signedGet(f,first.cookie,first.sessionId,key)).status,401);
 } finally {unblock();}
 assert.equal((await pending).status,'confirmed');
 assert.deepEqual(JSON.parse(await f.readStore()).rememberedHost,[]);
});

function barrier(){
 let open!:()=>void;
 const wait=new Promise<void>(resolve=>{open=resolve;});
 return {wait,open};
}

async function slowPairingWrite(t:import('node:test').TestContext){
 const entered=barrier(),release=barrier();
 let blockNext=false;
 const f=await hostFixture(0,false,()=>null,'ready',{io:{...durableIdentityIO,write:async(...args)=>{
  if(blockNext){blockNext=false;entered.open();await release.wait;}
  await durableIdentityIO.write(...args);
 }}});
 t.after(f.close);
 return {f,entered,release,block:()=>{blockNext=true;}};
}

function observeLiveRevocation(t:import('node:test').TestContext,f:Fixture){
 const reached=barrier(),realCommit=f.runtime.commit.bind(f.runtime);
 t.mock.method(f.runtime,'commit',(...args:Parameters<typeof realCommit>)=>{
  const result=realCommit(...args);
  reached.open();
  return result;
 });
 return reached.wait;
}

test('queued remembered admission is fenced when sign-out wins during another pairing write',async t=>{
 const {f,entered,release,block}=await slowPairingWrite(t);
 const key=pair(),old=await firstPair(f,key);
 const other=await prepareFreshPair(f,pair()),resumeOld=await prepareReconnect(f,key,old);
 const revoked=observeLiveRevocation(t,f);
 block();
 const writing=other.redeem();
 try {
  await entered.wait;
  const queued=barrier();
  // Observe the writer admission without changing its ordering or production behavior.
  const owner=f.runtime as unknown as {mutate:(...args:unknown[])=>Promise<unknown>};
  const real=owner.mutate.bind(owner);
  t.mock.method(owner,'mutate',(...args:unknown[])=>{const result=real(...args);queued.open();return result;});
  const resuming=resumeOld();
  await queued.wait;
  const signedOut=commit(f,key,old,{kind:'sign-out'});
  await revoked;
  release.open();
  const refused=await resuming;
  assert.equal(refused.status,403);
  assert.equal(refused.cookie,'');
  assert.equal((await signedOut).status,'confirmed');
  assert.equal((await signedGet(f,old.cookie,old.sessionId,key)).status,401);
 }finally {release.open();await writing;}
});

test('fresh pairing cannot publish a token after Sign out everywhere during its disk write',async t=>{
 const {f,entered,release,block}=await slowPairingWrite(t);
 const key=pair(),old=await firstPair(f,key),fresh=await prepareFreshPair(f,pair());
 const revoked=observeLiveRevocation(t,f);
 block();
 const writing=fresh.redeem();
 try {
  await entered.wait;
  const signedOut=commit(f,key,old,{kind:'sign-out-everywhere'});
  await revoked;
  release.open();
  const refused=await writing;
  assert.equal(refused.status,403);
  assert.equal(refused.cookie,'');
  assert.equal((await signedOut).status,'confirmed');
  assert.deepEqual(JSON.parse(await f.readStore()).rememberedHost,[]);
 }finally {release.open();await writing;}
});

for(const kind of ['sign-out','sign-out-everywhere'] as const){
 test(`${kind} refuses remembered entry for the rest of the run after an unlatched save refusal`,async t=>{
  const f=await hostFixture();t.after(f.close);
  const key=pair(),old=await firstPair(f,key),otherKey=pair(),other=await firstPair(f,otherKey);
  const owner=f.runtime as unknown as {bindEnrolled:(store:IdentityStore)=>IdentityStore};
  const actual=owner.bindEnrolled.bind(owner);
  t.mock.method(owner,'bindEnrolled',(store:IdentityStore)=>{
   if(store.activity.at(-1)?.kind===(kind==='sign-out'?'pairing-cleared':'signed-out-everywhere'))throw new IdentityRefusal('Synthetic refusal before disk IO.');
   return actual(store);
  });
  assert.equal((await commit(f,key,old,{kind})).status,'unknown');
  assert.equal(f.runtime.latched,null,'the writer latch cannot explain the refusal');
  assert.equal((JSON.parse(await f.readStore()).rememberedHost as unknown[]).length,2,'no removal reached disk');
  const refused=await reconnect(f,key,old);
  assert.equal(refused.status,403);
  assert.equal(refused.json.code,'ZEROOS-REMEMBERED-PAIRING-ENDED');
  assert.equal((await reconnect(f,otherKey,other)).status,kind==='sign-out'?200:403);
  if(kind==='sign-out'){
   const newKey=pair(),replacement=await firstPair(f,newKey);
   assert.equal((await signedGet(f,replacement.cookie,replacement.sessionId,newKey)).status,200,'fresh approved entry still works');
  }
 });
}

// Owner L310: ZER0 has no sign-out. When ZER0's own pairing is ended (Clear client pairing), the
// activity record says "pairing cleared", never "signed out". The mechanism is the same sign-out step.
test('ending ZER0\'s own pairing records "ZER0 pairing cleared", not a sign-out',async t=>{
 const f=await hostFixture();t.after(f.close);
 const key=pair(),paired=await firstPair(f,key);
 assert.equal((await commit(f,key,paired,{kind:'sign-out'})).status,'confirmed');
 const stored=(JSON.parse(await f.readStore()).activity as {kind:string;target:string}[]).filter(row=>row.target===paired.sessionId);
 assert.deepEqual(stored.map(row=>row.kind),['pairing-cleared']);
 assert.deepEqual(JSON.parse(await f.readStore()).rememberedHost,[],'the mechanism is unchanged: the place is freed');
 // The Mac admin's activity list reads only the ticket's admin context.
 const adminView=f.runtime.activity({session:{context:'admin'}} as unknown as Parameters<typeof f.runtime.activity>[0])!;
 const shown=adminView.events.filter(event=>event.summary.endsWith(paired.sessionId)).map(event=>event.summary);
 assert.deepEqual(shown,[`ZER0 pairing cleared · ${paired.sessionId}`]);
});

/** HostEntryClient.pairOnce for a full saved list: the native prompt names the oldest saved key, and
 * the controller sends that exact key with its replace decision (206 fix 6). Default: a key zeroOS never saw. */
async function replacementOffer(f:Fixture,k:Key,replaces:string=pair().publicKeyText){
 const offer=await offerFreshPair(f,k),headers={'x-zeroos-host-key':f.key};
 const request=f.host.poll(headers) as PairRequest;
 assert.equal(request.intent,offer.intent);
 const decision=JSON.stringify({id:request.id,digest:request.digest,decision:'approve-fresh-replace',replaces});
 const path=f.origin+'/identity/host/confirmation';
 assert.equal((await send(path,'POST',{Origin:CONTENT,Cookie:offer.cookie},decision)).status,403);
 let finished=false;
 const receipt=send(path,'POST',headers,decision).then(result=>{finished=true;return result;});
 // Wait for the real native POST to record its decision, or settle if the protocol refuses it.
 for(let attempt=0;attempt<100&&!finished&&f.host.poll(headers);attempt++)await new Promise(resolve=>setTimeout(resolve,2));
 assert.equal(f.host.poll(headers),null,'the native decision opens redemption of the exact approved request');
 return {...offer,request,receipt,finished:()=>finished};
}

test('replacement confirmation reports issuance only after the Supervisor saves the new admission',async t=>{
 const {f,entered,release,block}=await slowPairingWrite(t);
 const key=pair(),old=await firstPair(f,key);
 assert.equal((await commit(f,key,old,{kind:'sign-out'})).status,'confirmed');
 const offer=await replacementOffer(f,pair());
 block();const redeem=offer.redeem();
 try {
  await entered.wait;
  assert.equal(offer.finished(),false,'the native receipt must wait while Identity is saving');
  assert.deepEqual(JSON.parse(await f.readStore()).rememberedHost,[]);
 }finally{release.open();}
 assert.equal((await redeem).status,200);
 assert.deepEqual((await offer.receipt).json,{ok:true,issued:true});
 assert.equal(JSON.parse(await f.readStore()).rememberedHost.length,1);
});

// 206 fix 6 (Owner plan, L299/L301): "approving replaces the oldest". This reverses the 205 pin that a
// full list refused even after the Owner approved "replace the oldest" on the Mac.
test('approving "replace the oldest" removes exactly the named pairing in the same save and admits the new ZER0',async t=>{
 const f=await hostFixture();t.after(f.close);
 const keys=[pair(),pair(),pair(),pair()],bindings:Paired[]=[];
 for(const key of keys)bindings.push(await firstPair(f,key));
 const rows=async()=>(JSON.parse(await f.readStore()).rememberedHost as {keyDigest:string}[]).map(row=>row.keyDigest);
 const digest=(k:Key)=>createHash('sha256').update(k.publicKeyText).digest('hex');
 assert.deepEqual(await rows(),keys.map(digest));
 const fresh=pair(),offer=await replacementOffer(f,fresh,keys[0].publicKeyText);
 const paired=await finishFreshPair(offer);
 assert.deepEqual((await offer.receipt).json,{ok:true,issued:true},'the Mac learns the replacement was saved');
 assert.deepEqual(await rows(),[...keys.slice(1),fresh].map(digest),'the named oldest is gone; the others stay');
 assert.equal((await signedGet(f,paired.cookie,paired.sessionId,fresh)).status,200,'the new ZER0 is in');
 assert.equal((await signedGet(f,bindings[0].cookie,bindings[0].sessionId,keys[0])).status,401,'the replaced pairing no longer has access');
 assert.equal((await signedGet(f,bindings[1].cookie,bindings[1].sessionId,keys[1])).status,200,'other pairings keep access');
 const refused=await reconnect(f,keys[0],bindings[0]);
 assert.equal(refused.status,403);
 assert.equal(refused.json.code,'ZEROOS-REMEMBERED-PAIRING-ENDED','the replaced pairing cannot come back by itself');
});

// Review N1: the Mac's list and the server's list can differ in order, so the rule is "remove exactly
// the named row", never "remove the first row". Name a pairing in the middle of the server's list.
test('approving a replacement that names a pairing other than the first removes exactly that pairing',async t=>{
 const f=await hostFixture();t.after(f.close);
 const keys=[pair(),pair(),pair(),pair()],bindings:Paired[]=[];
 for(const key of keys)bindings.push(await firstPair(f,key));
 const rows=async()=>(JSON.parse(await f.readStore()).rememberedHost as {keyDigest:string}[]).map(row=>row.keyDigest);
 const digest=(k:Key)=>createHash('sha256').update(k.publicKeyText).digest('hex');
 const fresh=pair(),offer=await replacementOffer(f,fresh,keys[2].publicKeyText);
 const paired=await finishFreshPair(offer);
 assert.deepEqual((await offer.receipt).json,{ok:true,issued:true});
 assert.deepEqual(await rows(),[keys[0],keys[1],keys[3],fresh].map(digest),'only the named pairing is gone');
 assert.equal((await signedGet(f,paired.cookie,paired.sessionId,fresh)).status,200,'the new ZER0 is in');
 assert.equal((await signedGet(f,bindings[2].cookie,bindings[2].sessionId,keys[2])).status,401,'the named pairing no longer has access');
 for(const index of [0,1,3])assert.equal((await signedGet(f,bindings[index].cookie,bindings[index].sessionId,keys[index])).status,200,`pairing ${index} keeps access`);
});

test('a replacement naming a pairing zeroOS does not hold still refuses when four are saved, and writes nothing',async t=>{
 const f=await hostFixture();t.after(f.close);
 for(let index=0;index<4;index++)await firstPair(f,pair());
 const before=await f.readStore(),offer=await replacementOffer(f,pair());
 const result=await offer.redeem();
 assert.equal(result.status,403);
 assert.equal(result.json.code,'ZEROOS-REMEMBERED-PAIRINGS-FULL');
 assert.deepEqual((await offer.receipt).json,{ok:true,issued:false});
 assert.equal(await f.readStore(),before);
});

test('a replace decision must name one other saved key; otherwise the Mac decision is refused',async t=>{
 const f=await hostFixture();t.after(f.close);
 const fresh=pair(),offer=await offerFreshPair(f,fresh),headers={'x-zeroos-host-key':f.key};
 const request=f.host.poll(headers) as PairRequest,path=f.origin+'/identity/host/confirmation';
 for(const body of [
  {id:request.id,digest:request.digest,decision:'approve-fresh-replace'},
  {id:request.id,digest:request.digest,decision:'approve-fresh-replace',replaces:fresh.publicKeyText},
  {id:request.id,digest:request.digest,decision:'approve-fresh-replace',replaces:'not a key'},
  {id:request.id,digest:request.digest,decision:'approve-fresh',replaces:pair().publicKeyText},
 ])assert.equal((await send(path,'POST',headers,JSON.stringify(body))).status,body.decision==='approve-fresh'||!('replaces' in body)?403:409,JSON.stringify(body));
 assert.ok(f.host.poll(headers),'the request is still waiting for a valid decision');
 assert.equal((await offer.redeem()).status,202);
});

test('a replacement that cannot be saved says so, reports no issuance and leaves every saved pairing as it was',async t=>{
 let fail=false;
 const f=await hostFixture(0,false,()=>null,'ready',{io:{...durableIdentityIO,write:async(...args)=>{
  if(fail){fail=false;throw Object.assign(new Error('synthetic disk full'),{code:'ENOSPC'});}
  await durableIdentityIO.write(...args);
 }}});t.after(f.close);
 const keys=[pair(),pair(),pair(),pair()];
 for(const key of keys)await firstPair(f,key);
 const before=await f.readStore(),offer=await replacementOffer(f,pair(),keys[0].publicKeyText);
 fail=true;
 const result=await offer.redeem();
 assert.equal(result.status,403);
 assert.equal(result.json.code,'ZEROOS-REMEMBERED-PAIRING-NOT-SAVED','ZER0 is told the pairing could not be saved, not that it was refused');
 assert.equal(result.cookie,'','no access is handed out');
 assert.deepEqual((await offer.receipt).json,{ok:true,issued:false},'the Mac keeps every saved key');
 assert.equal(await f.readStore(),before,'nothing changed on disk');
});

test('cancelling a full replacement before publication preserves the old pairing and allows retry',async t=>{
 const {f,entered,release,block}=await slowPairingWrite(t);
 const oldKey=pair(),old=await firstPair(f,oldKey);
 for(let slot=1;slot<4;slot++)await firstPair(f,pair());
 const before=await f.readStore(),fresh=pair();
 const offer=await replacementOffer(f,fresh,oldKey.publicKeyText);
 block();const redeem=offer.redeem();
 try {
  await entered.wait;
  assert.equal((await offer.cancel()).status,200);
  assert.deepEqual((await offer.receipt).json,{ok:true,issued:false});
 }finally{release.open();}
 const refused=await redeem;
 assert.equal(refused.status,403);
 assert.equal(refused.cookie,'');
 assert.equal(await f.readStore(),before);
 assert.equal((await signedGet(f,old.cookie,old.sessionId,oldKey)).status,200);
 const retry=await replacementOffer(f,fresh,oldKey.publicKeyText);
 const accepted=await finishFreshPair(retry);
 assert.deepEqual((await retry.receipt).json,{ok:true,issued:true});
 assert.equal((await signedGet(f,accepted.cookie,accepted.sessionId,fresh)).status,200);
 assert.equal((await signedGet(f,old.cookie,old.sessionId,oldKey)).status,401);
});

for(const action of ['cancel','stop'] as const) test(`${action} after publication keeps the durable replacement receipt`,async t=>{
 const written=barrier(),release=barrier();
 let pause=false;
 const f=await hostFixture(0,false,()=>null,'ready',{io:{...durableIdentityIO,write:async(...args)=>{
  await durableIdentityIO.write(...args);
  if(pause){pause=false;written.open();await release.wait;}
 }}});t.after(f.close);
 const oldKey=pair(),old=await firstPair(f,oldKey);
 for(let slot=1;slot<4;slot++)await firstPair(f,pair());
 const fresh=pair(),offer=await replacementOffer(f,fresh,oldKey.publicKeyText);
 pause=true;const redeem=offer.redeem();
 try {
  await written.wait;
  if(action==='cancel')assert.equal((await offer.cancel()).status,403);
  else await f.host.duringSafetyStop(async()=>{});
 }finally{release.open();}
 const result=await redeem;
 assert.deepEqual((await offer.receipt).json,{ok:true,issued:true});
 if(action==='stop'){
  assert.equal(result.status,403);
  assert.equal(result.cookie,'');
  const {publicKey,ceiling,storeId,epoch}=offer.request;
  const keysInStore=async()=>((JSON.parse(await f.readStore()).rememberedHost) as {keyDigest:string}[]).map(row=>row.keyDigest).sort();
  const savedRows=await keysInStore();
  const accepted=await finishFreshPair(await prepareFreshPair(f,fresh,[{publicKey,ceiling,storeId,epoch}]));
  assert.equal((await signedGet(f,accepted.cookie,accepted.sessionId,fresh)).status,200);
  assert.deepEqual(await keysInStore(),savedRows,'a same-key retry must not evict another pairing');
 }else{
  const accepted=await finishFreshPair({...offer,redeem:()=>redeem});
  assert.equal((await signedGet(f,accepted.cookie,accepted.sessionId,fresh)).status,200);
 }
 assert.equal((await signedGet(f,old.cookie,old.sessionId,oldKey)).status,401);
});

async function expectReplacementRefusedPromptly(receipt:Awaited<ReturnType<typeof replacementOffer>>['receipt'],action:string){
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const result=await Promise.race([receipt,new Promise<never>((_,reject)=>{
   timer=setTimeout(()=>reject(new Error(action+' did not end the replacement wait within one second')),1000);
  })]);
  assert.deepEqual(result.json,{ok:true,issued:false});
 }finally{clearTimeout(timer);}
}

test('Forget promptly cancels an approved replacement which has not been redeemed',async t=>{
 const f=await hostFixture();t.after(f.close);
 const offer=await replacementOffer(f,pair());
 assert.equal((await forget(f)).status,200);
 await expectReplacementRefusedPromptly(offer.receipt,'Forget');
 assert.equal((await offer.redeem()).status,403);
});

test('pending Stop promptly cancels an approved replacement',async t=>{
 const f=await hostFixture();t.after(f.close);
 const offer=await replacementOffer(f,pair());
 await f.host.duringSafetyStop(async()=>{
  await expectReplacementRefusedPromptly(offer.receipt,'Stop');
 });
 assert.equal((await offer.redeem()).status,403);
});

test('failed Forget denies remembered entry for both ceilings without latching the writer',async t=>{
 const f=await hostFixture();t.after(f.close);
 const content=pair(),old=await firstPair(f,content),admin=pair();
 const headers={'x-zeroos-host-key':f.key};
 async function open(decision:'approve-fresh'|'approve-known'){
  const entry=f.host.mint(headers)!;
  const reservation=f.host.prepare(entry)!;
  const data=JSON.stringify({reservation,publicKey:admin.publicKeyText,signature:sig(admin,browserRegistrationMessage(reservation,admin.publicKeyText))});
  const claim=()=>send(f.origin+'/identity/entry/complete','POST',{Origin:ADMIN},data);
  assert.equal((await claim()).status,202);
  const request=f.host.poll(headers)!;
  assert.equal(f.host.respond(headers,{id:request.id,digest:request.digest,decision}),true);
  return claim();
 }
 assert.equal((await open('approve-fresh')).status,200);
 const before=await f.readStore(),owner=f.runtime as unknown as {bindEnrolled:(store:IdentityStore)=>IdentityStore};
 const actual=owner.bindEnrolled.bind(owner);
 let refuse=true;
 t.mock.method(owner,'bindEnrolled',(store:IdentityStore)=>{
  if(refuse&&store.rememberedHost?.length===0)throw new IdentityRefusal('Synthetic Forget refusal before IO.');
  return actual(store);
 });
 assert.equal((await forget(f)).status,503);
 assert.equal(await f.readStore(),before);
 assert.equal(f.runtime.latched,null);
 for(const result of [await reconnect(f,content,old),await open('approve-known')]){
  assert.equal(result.status,403);
  assert.equal(result.json.code,'ZEROOS-REMEMBERED-PAIRING-ENDED');
 }
 assert.equal((await open('approve-fresh')).status,200);
 assert.equal((await open('approve-known')).status,200,'fresh approval restores eligibility for only that key');
 assert.equal((await reconnect(f,content,old)).status,403);
 refuse=false;
 assert.equal((await forget(f)).status,200);
 assert.deepEqual(JSON.parse(await f.readStore()).rememberedHost,[]);
});

test('five consecutive sign-outs allow fresh pairing including two accepted capacity replacements',async t=>{
 const f=await hostFixture();t.after(f.close);
 let key=pair(),active=await firstPair(f,key);
 for(let cycle=1;cycle<=5;cycle++){
  assert.equal((await commit(f,key,active,{kind:'sign-out'})).status,'confirmed');
  assert.equal((await reconnect(f,key,active)).status,403);
  const next=pair();
  const offer=cycle>=4?await replacementOffer(f,next):{...await prepareFreshPair(f,next),receipt:null};
  const paired=await finishFreshPair(offer);
  if(offer.receipt)assert.deepEqual((await offer.receipt).json,{ok:true,issued:true});
  assert.notEqual(paired.sessionId,active.sessionId);
  assert.equal((await signedGet(f,paired.cookie,paired.sessionId,next)).status,200);
  assert.equal((JSON.parse(await f.readStore()).rememberedHost as unknown[]).length,1);
  key=next;active=paired;
 }
});

test('remembered admission is bounded and sign-out frees only the ended binding',async t=>{
 const f=await hostFixture();t.after(f.close);
 const keys=[pair(),pair(),pair(),pair()],bindings:Paired[]=[];
 for(const key of keys)bindings.push(await firstPair(f,key));
 const disk=JSON.parse(await f.readStore());
 assert.equal(disk.schemaVersion,11,'a new binding selects the build 205 reader');
 assert.equal(disk.rememberedHost.length,4);
 assert.throws(()=>parseIdentityStore(JSON.stringify({...disk,schemaVersion:2})));
 assert.throws(()=>parseIdentityStore(JSON.stringify({...disk,rememberedHost:[disk.rememberedHost[0],disk.rememberedHost[0]]})));
 const extra=pair(),cookie=await boot(f);
 const intent=(await send(f.origin+'/identity/host/pair-content','POST',{'x-zeroos-host-key':f.key},'{}')).json.nonce;
 const reservation=await reserve(f,cookie);
 const registration=JSON.stringify({reservation,publicKey:extra.publicKeyText,signature:sig(extra,browserRegistrationMessage(reservation,extra.publicKeyText))});
 const complete=()=>send(f.origin+'/identity/entry/complete','POST',{Origin:CONTENT,Cookie:cookie},registration);
 assert.equal((await complete()).status,202);
 controller(f,[],intent);
 const full=await complete();
 assert.equal(full.status,403);
 assert.equal(full.json.code,'ZEROOS-REMEMBERED-PAIRINGS-FULL');
 assert.equal((await commit(f,keys[0],bindings[0],{kind:'sign-out'})).status,'confirmed');
 const replacement=await firstPair(f,extra);
 assert.equal(JSON.parse(await f.readStore()).rememberedHost.length,4);
 await f.restart();
 assert.equal((await reconnect(f,keys[0],bindings[0])).status,403);
 for(let i=1;i<keys.length;i++)assert.equal((await reconnect(f,keys[i],bindings[i])).status,200);
 assert.equal((await reconnect(f,extra,replacement)).status,200);
 await f.runtime.applyRestoreHold('Synthetic restore');
 assert.deepEqual(JSON.parse(await f.readStore()).rememberedHost,[]);
});

test('t129 Forget refuses remembered resume (controller forgets key; server cancels outstanding reservations)',async t=>{
 const f=await hostFixture();t.after(f.close);const k=pair();const first=await firstPair(f,k);const cookie=await boot(f);
 const stale=await reserve(f,cookie);
 assert.equal((await send(f.origin+'/identity/host/forget','POST',{'x-zeroos-host-key':f.key},'{}')).status,200);
 const s=body(stale,k,first.sessionId);assert.equal((await resume(f,cookie,s,proofHeader(f.origin,k,first.sessionId,s))).status,403,'pre-Forget reservation is dead');
 const reservation=await reserve(f,cookie),data=body(reservation,k,first.sessionId);
 assert.equal((await resume(f,cookie,data,proofHeader(f.origin,k,first.sessionId,data))).status,202);
 assert.equal(controller(f,[]).decision,'deny','Forget cleared the remembered binding');
 assert.equal((await resume(f,cookie,data,proofHeader(f.origin,k,first.sessionId,data))).status,403);
 assert.equal((await signedGet(f,first.cookie,first.sessionId,k)).status,401);
});

test('t129 unknown key never self-authorizes, even during an open Pair ZER0 window; cannot take a live id',async t=>{
 const f=await hostFixture();t.after(f.close);const k=pair(),other=pair();const first=await firstPair(f,k);const cookie=await boot(f);
 const intent=(await send(f.origin+'/identity/host/pair-content','POST',{'x-zeroos-host-key':f.key},'{}')).json.nonce as string;
 const reservation=await reserve(f,cookie),data=body(reservation,other,first.sessionId);
 assert.equal((await resume(f,cookie,data,proofHeader(f.origin,other,first.sessionId,data))).status,202);
 const {decision,request}=controller(f,first.remembered,intent);assert.equal(request.intent,null,'resume never carries Pair ZER0 intent');assert.equal(decision,'deny');
 assert.equal((await resume(f,cookie,data,proofHeader(f.origin,other,first.sessionId,data))).status,403);
 // Even a remembered second key cannot take over a live session id bound to another key.
 const r2=await reserve(f,cookie),d2=body(r2,other,first.sessionId);
 assert.equal((await resume(f,cookie,d2,proofHeader(f.origin,other,first.sessionId,d2))).status,202);
 controller(f,[...first.remembered,{...first.remembered[0],publicKey:other.publicKeyText}]);
 assert.equal((await resume(f,cookie,d2,proofHeader(f.origin,other,first.sessionId,d2))).status,403,'session id conflict refused at issue');
 assert.equal((await signedGet(f,first.cookie,first.sessionId,k)).status,200,'original session untouched');
});

test('t129 replay, stale proof and proof over wrong session/reservation/key/path/origin are refused before the controller',async t=>{
 const f=await hostFixture();t.after(f.close);const k=pair(),other=pair();const first=await firstPair(f,k);await f.restart();const cookie=await boot(f);const id=first.sessionId;
 const cases:Array<[string,(r:string)=>{data:string;header:string;origin?:string}]>=[
  ['stale proof',r=>{const data=body(r,k,id);return {data,header:proofHeader(f.origin,k,id,data,{at:Date.now()-31_000})};}],
  ['header session differs from body session',r=>{const data=body(r,k,id);return {data,header:proofHeader(f.origin,k,'s_AAAAAAAAAAAA',data)};}],
  ['proof body hash over another reservation',r=>{const data=body(r,k,id);return {data,header:proofHeader(f.origin,k,id,body('x'.repeat(43),k,id))};}],
  ['proof body hash over another session id',r=>{const data=body(r,k,id);return {data,header:proofHeader(f.origin,k,id,body(r,k,'s_BBBBBBBBBBBB'))};}],
  ['signature by a different key',r=>{const data=body(r,k,id);return {data,header:proofHeader(f.origin,other,id,data)};}],
  ['request proof for another path',r=>{const data=body(r,k,id);return {data,header:proofHeader(f.origin,k,id,data,{path:'/identity/content/entry'})};}],
  ['admin origin',r=>{const data=body(r,k,id);return {data,header:proofHeader(f.origin,k,id,data),origin:'http://127.0.0.1:8080'};}],
 ];
 for(const [name,make] of cases){
  const reservation=await reserve(f,cookie),{data,header,origin}=make(reservation);
  const r=await send(f.origin+'/identity/content/resume','POST',{Origin:origin??CONTENT,Cookie:cookie,'x-zeroos-proof':header},data);
  assert.equal(r.status,403,name);assert.equal(f.host.poll({'x-zeroos-host-key':f.key}),null,`${name}: nothing reaches the controller`);
 }
 assert.equal((await send(f.origin+'/identity/content/resume','POST',{Origin:CONTENT,Cookie:cookie},body(await reserve(f,cookie),k,id))).status,400,'missing proof');
 // Exact replay of an accepted proof kills the reservation.
 const reservation=await reserve(f,cookie),data=body(reservation,k,id),header=proofHeader(f.origin,k,id,data);
 assert.equal((await resume(f,cookie,data,header)).status,202);
 assert.equal((await resume(f,cookie,data,header)).status,403,'replayed proof');
 assert.equal(f.host.poll({'x-zeroos-host-key':f.key}),null,'replay cancelled the pending request');
 assert.equal((await resume(f,cookie,data,proofHeader(f.origin,k,id,data))).status,403,'reservation gone after replay');
 // Register and resume cannot be mixed on one reservation.
 const mixed=await reserve(f,cookie),md=body(mixed,k,id);assert.equal((await resume(f,cookie,md,proofHeader(f.origin,k,id,md))).status,202);
 const reg=JSON.stringify({reservation:mixed,publicKey:k.publicKeyText,signature:sig(k,browserRegistrationMessage(mixed,k.publicKeyText))});
 assert.equal((await send(f.origin+'/identity/entry/complete','POST',{Origin:CONTENT,Cookie:cookie},reg)).status,403);
});

test('t129 HostEntry resume: epoch change, storeId change, expiry and admin ceiling refuse; authorize binds session id',()=>{
 let now=1800000000000,epoch=1,storeId='11111111-1111-4111-8111-111111111111';
 const host=new HostEntry({storeId:()=>storeId,epoch:()=>epoch,now:()=>now,onLoss:()=>{}});const lane=new PassThrough();host.attach(lane);const K=randomBytes(32).toString('base64url');lane.write(JSON.stringify({v:1,key:K})+'\n');const headers={'x-zeroos-host-key':K};
 const k=pair(),id='s_abcdefghijkl',url='http://127.0.0.1:8787/identity/content/resume';
 const input=(reservation:string,sessionId=id,claimed=id)=>{const data=body(reservation,k,claimed);const p={sessionId,at:now,nonce:randomBytes(16).toString('base64url'),body:createHash('sha256').update(data).digest('hex')};
  const signature=sig(k,browserProofMessage(p,{method:'POST',url,contentType:'application/json',filename:''}));
  return {description:'ZER0 content',entry:reservation,browserKey:k.publicKeyText,resume:{sessionId:claimed,proof:Buffer.from(JSON.stringify({...p,signature})).toString('base64url'),request:{method:'POST',url,contentType:'application/json',filename:''},body:p.body}};};
 const approve=()=>{const q=host.poll(headers) as PairRequest;assert.equal(q.intent,null);assert.ok(host.respond(headers,{id:q.id,digest:q.digest,decision:'approve-fresh'}));};
 return (async()=>{
  let r=host.prepareContent()!;assert.ok(host.beginPair(input(r),'content'));epoch=2;assert.equal(await host.authorize(input(r)),null,'epoch change');epoch=1;
  r=host.prepareContent()!;assert.ok(host.beginPair(input(r),'content'));approve();storeId='22222222-2222-4222-8222-222222222222';assert.equal(await host.authorize(input(r)),null,'storeId change');storeId='11111111-1111-4111-8111-111111111111';
  r=host.prepareContent()!;now+=60_001;assert.equal(host.beginPair(input(r),'content'),null,'expired reservation');
  r=host.prepareContent()!;assert.equal(host.beginPair(input(r),'admin'),null,'resume is content-only');
  r=host.prepareContent()!;assert.ok(host.beginPair(input(r),'content'));approve();
  assert.equal(await host.authorize(input(r,'s_zzzzzzzzzzzz','s_zzzzzzzzzzzz')),null,'authorize for another session id');
  assert.equal(await host.authorize({description:'ZER0 content',entry:r,browserKey:k.publicKeyText,signature:sig(k,browserRegistrationMessage(r,k.publicKeyText))}),null,'register claim cannot redeem a resume approval');
  const ok=await host.authorize(input(r));assert.ok(ok?.valid());assert.equal(ok?.admin,false);assert.equal(await host.authorize(input(r)),null,'single use');
  assert.equal(host.cancelClaim(input(host.prepareContent()!)),false,'resume claims are not cancel material');
 })().finally(()=>host.close());
});

test('content reservation HTTP response advertises only the captured live controller intent',async()=>{
 const f=await hostFixture();try{
  const cookie=await boot(f);
  const reserve=()=>send(f.origin+'/identity/content/entry','POST',{Origin:CONTENT,Cookie:cookie},'{}');
  const absent=await reserve();assert.equal(absent.status,200);assert.equal(absent.json.pairable,false);assert.equal(absent.json.intent,null);assert.equal(absent.json.intentExpiresAt,null);assert.match(absent.json.reservation,/^[A-Za-z0-9_-]{43}$/);
  const intent=(await send(f.origin+'/identity/host/pair-content','POST',{'x-zeroos-host-key':f.key},'{}')).json;
  const armed=await reserve();assert.equal(armed.status,200);assert.equal(armed.json.pairable,true);assert.equal(armed.json.intent,intent.nonce);assert.equal(armed.json.intentExpiresAt,intent.expiresAt);assert.ok(Number.isSafeInteger(armed.json.expiresAt));
 }finally{await f.close();}
});

test('219 bound ZER0 can enroll on another workspace only with a fresh approval, without clearing',async t=>{
 const old=await hostFixture();t.after(old.close);const k=pair(),first=await firstPair(old,k);
 const f=await hostFixture();t.after(f.close);const cookie=await boot(f),id=first.sessionId;
 const claim=async()=>{
  const reservation=await reserve(f,cookie);
  const data=JSON.stringify({reservation,publicKey:k.publicKeyText,sessionId:id,reauthorize:true});
  return ()=>resume(f,cookie,data,proofHeader(f.origin,k,id,data));
 };
 const arm=async()=> (await send(f.origin+'/identity/host/pair-content','POST',{'x-zeroos-host-key':f.key},'{}')).json.nonce as string;
 assert.equal((await (await claim())()).status,403);
 await arm();const denied=await claim();assert.equal((await denied()).status,202);
 assert.equal(controller(f,[]).decision,'deny');assert.equal((await denied()).status,403);
 const intent=await arm(),approve=await claim();assert.equal((await approve()).status,202);
 const consent=controller(f,[],intent);assert.equal(consent.decision,'approve-fresh');
 const issued=await approve();assert.equal(await consent.receipt,true);assert.equal(issued.status,200);assert.equal(issued.json.sessionId,id);
 assert.notEqual(issued.cookie,first.identityCookie);assert.equal((await approve()).status,403);
 const live=cookie+'; '+issued.cookie;
 assert.equal((await signedGet(f,live,id,k)).status,200);
 assert.equal((await signedGet(f,live,id,k,'/config')).status,403);
 const again=await arm(),collision=await claim();assert.equal((await collision()).status,202);
 const refused=controller(f,[],again);assert.equal((await collision()).status,403);assert.equal(await refused.receipt,false);
 assert.equal((await signedGet(f,live,id,k)).status,200);
});

test('219 revoked key cannot recover through known approval, mode switch or interrupted new approval',async t=>{
 const f=await hostFixture();t.after(f.close);
 const owner=pair(),active=await firstPair(f,owner),k=pair(),removed=await firstPair(f,k);
 const id=removed.sessionId;
 assert.equal((await commit(f,owner,active,{kind:'revoke-session',sessionId:id})).status,'confirmed');
 const headers={'x-zeroos-host-key':f.key};
 const pending=async()=>{
  const cookie=await boot(f);
  const intent=(await send(f.origin+'/identity/host/pair-content','POST',headers,'{}')).json.nonce;
  const reservation=await reserve(f,cookie);
  const claim=async(fresh=true)=>{
   const data=fresh?JSON.stringify({reservation,publicKey:k.publicKeyText,sessionId:id,reauthorize:true}):body(reservation,k,id);
   return resume(f,cookie,data,proofHeader(f.origin,k,id,data));
  };
  assert.equal((await claim()).status,202);
  const q=f.host.poll(headers) as PairRequest;assert.equal(q.intent,intent);
  const decide=(decision:string)=>f.host.respond(headers,{id:q.id,digest:q.digest,decision});
  const approve=()=>f.host.approveBoundPair(headers,q.id,q.digest);
  const cancel=()=>{
   const raw=JSON.stringify({reservation,publicKey:k.publicKeyText,sessionId:id,reauthorize:true,cancel:true});
   return resume(f,cookie,raw,proofHeader(f.origin,k,id,raw));
  };
  return {claim,decide,approve,cancel};
 };
 const denied=await pending();assert.equal(denied.decide('approve-known'),false);
 assert.equal(denied.decide('cancel'),true);assert.equal((await denied.claim()).status,403);
 const abandoned=await pending();assert.equal(abandoned.decide('approve-fresh'),false);
 assert.equal((await abandoned.cancel()).status,200);assert.equal(f.host.poll(headers),null);
 assert.equal(abandoned.approve(),null);assert.equal((await abandoned.claim()).status,403);
 const late=await pending(),waiting=late.approve();assert.ok(waiting);
 assert.equal((await late.cancel()).status,200);assert.equal(await waiting,false);
 const switched=await pending();const switchedReceipt=switched.approve();assert.ok(switchedReceipt);
 assert.equal((await switched.claim(false)).status,403);assert.equal((await switched.claim()).status,403);
 assert.equal(await switchedReceipt,false);
 const interrupted=await pending();assert.ok(interrupted.approve());
 await f.restart();assert.notEqual((await interrupted.claim()).status,200);
 assert.equal((await reconnect(f,k,removed)).status,403);
 assert.equal((await reconnect(f,owner,active)).status,200);
});

test('219 reauthorization cannot borrow a normal resume proof or take another client label',async t=>{
 const f=await hostFixture();t.after(f.close);
 const k=pair(),other=pair(),active=await firstPair(f,other),id=active.sessionId,cookie=await boot(f);
 const intent=(await send(f.origin+'/identity/host/pair-content','POST',{'x-zeroos-host-key':f.key},'{}')).json.nonce;
 const reservation=await reserve(f,cookie),plain=body(reservation,k,id);
 const data=(reservation:string)=>JSON.stringify({reservation,publicKey:k.publicKeyText,sessionId:id,reauthorize:true});
 assert.equal((await resume(f,cookie,data(reservation),proofHeader(f.origin,k,id,plain))).status,403);
 const request=data(await reserve(f,cookie));
 const redeem=()=>resume(f,cookie,request,proofHeader(f.origin,k,id,request));
 assert.equal((await redeem()).status,202);assert.equal(controller(f,[],intent).decision,'approve-fresh');
 assert.equal((await redeem()).status,403);
 assert.equal((await signedGet(f,active.cookie,id,other)).status,200);
});
