// MAE-217 pairing-loop server checks (Mac App Engineer, isolated source copy of aaed593).
// Controller answers deny-unknown and plain deny on remembered ZER0 resumes, asserted at the Supervisor.
// Synthetic keys and disposable temp stores only.
// Helpers mirror server/identityResume.test.ts (not exported there) so this file stays standalone.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {generateKeyPairSync,sign,createHash,randomBytes,type KeyObject} from 'node:crypto';
import {hostFixture} from './testSupport/identityHost.js';
import {parseIdentityStore} from './identity.js';
import {type PairRequest} from './hostEntry.js';
import {browserRegistrationMessage,browserProofMessage} from '../shared/contracts/identityProof.js';
const CONTENT='http://127.0.0.1:8090';
type Key={privateKey:KeyObject;publicKeyText:string};
type Fixture=Awaited<ReturnType<typeof hostFixture>>;
type Remembered={publicKey:string;ceiling:string;storeId:string;epoch:number};
function pair():Key{const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const j=keys.publicKey.export({format:'jwk'});return {privateKey:keys.privateKey,publicKeyText:Buffer.concat([Buffer.from([4]),Buffer.from(j.x!,'base64url'),Buffer.from(j.y!,'base64url')]).toString('base64url')};}
const sig=(k:Key,message:string)=>sign('sha256',Buffer.from(message),{key:k.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
function send(url:string,method:string,headers:Record<string,string>,data?:string):Promise<{status:number;cookie:string;json:any}>{return new Promise((resolve,reject)=>{const r=http.request(url,{method,headers:{...headers,...(data===undefined?{}:{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(data))})}},res=>{let bytes='';res.on('data',d=>bytes+=d);res.on('end',()=>resolve({status:res.statusCode!,cookie:(res.headers['set-cookie']??[]).map(s=>s.split(';')[0]).join('; '),json:bytes?JSON.parse(bytes):null}));});r.on('error',reject);r.end(data??'');});}
function proofHeader(origin:string,k:Key,sessionId:string,data:string,over:{at?:number;nonce?:string;path?:string}={}){
 const p={sessionId,at:over.at??Date.now(),nonce:over.nonce??randomBytes(16).toString('base64url'),body:createHash('sha256').update(data).digest('hex')};
 const signature=sig(k,browserProofMessage(p,{method:'POST',url:origin+(over.path??'/identity/content/resume'),contentType:'application/json',filename:''}));
 return Buffer.from(JSON.stringify({...p,signature})).toString('base64url');
}
async function boot(f:Fixture){return (await send(f.origin+'/session','GET',{Origin:CONTENT})).cookie;}
async function reserve(f:Fixture,cookie:string){const r=await send(f.origin+'/identity/content/entry','POST',{Origin:CONTENT,Cookie:cookie},'{}');assert.equal(r.status,200);return r.json.reservation as string;}
function resume(f:Fixture,cookie:string,data:string,header:string){return send(f.origin+'/identity/content/resume','POST',{Origin:CONTENT,Cookie:cookie,'x-zeroos-proof':header},data);}
const body=(reservation:string,k:Key,sessionId:string)=>JSON.stringify({reservation,publicKey:k.publicKeyText,sessionId});
const hostHeaders=(f:Fixture)=>({'x-zeroos-host-key':f.key});
/** Honest controller, exactly HostEntryClient.pairOnce's remembered-key rule. */
function controller(f:Fixture,remembered:Remembered[],intent:string|null=null){
 const q=f.host.poll(hostHeaders(f)) as PairRequest|null;assert.ok(q&&q.kind==='identity.pair','a pair request reaches the controller');
 const known=remembered.some(r=>r.publicKey===q.publicKey&&r.ceiling===q.ceiling&&r.storeId===q.storeId&&r.epoch===q.epoch);
 const decision=known&&q.intent===null?'approve-known':q.ceiling==='content'&&intent!==null&&q.intent===intent?'approve-fresh':'deny';
 assert.equal(f.host.respond(hostHeaders(f),{id:q.id,digest:q.digest,decision}),true);return {decision,request:q};
}
/** Wrong or compromised controller: answers the pending request with a chosen decision regardless of its records. */
function forceDecision(f:Fixture,decision:string){
 const q=f.host.poll(hostHeaders(f)) as PairRequest|null;assert.ok(q&&q.kind==='identity.pair','a pair request reaches the controller');
 return {accepted:f.host.respond(hostHeaders(f),{id:q.id,digest:q.digest,decision}),request:q};
}
const signedGet=(f:Fixture,cookie:string,sessionId:string,k:Key,path='/conversations',over:{at?:number;nonce?:string}={})=>{const p={sessionId,at:over.at??Date.now(),nonce:over.nonce??randomBytes(16).toString('base64url'),body:createHash('sha256').update('').digest('hex')};const signature=sig(k,browserProofMessage(p,{method:'GET',url:f.origin+path,contentType:'',filename:''}));return send(f.origin+path,'GET',{Origin:CONTENT,Cookie:cookie,'x-zeroos-proof':Buffer.from(JSON.stringify({...p,signature})).toString('base64url')});};
async function firstPair(f:Fixture,k:Key){
 const cookie=await boot(f);const intent=(await send(f.origin+'/identity/host/pair-content','POST',hostHeaders(f),'{}')).json.nonce as string;
 const reservation=await reserve(f,cookie);const data=JSON.stringify({reservation,publicKey:k.publicKeyText,signature:sig(k,browserRegistrationMessage(reservation,k.publicKeyText))});
 const redeem=()=>send(f.origin+'/identity/entry/complete','POST',{Origin:CONTENT,Cookie:cookie},data);
 assert.equal((await redeem()).status,202);
 const {decision,request}=controller(f,[],intent);assert.equal(decision,'approve-fresh');
 const issued=await redeem();assert.equal(issued.status,200);
 return {sessionId:issued.json.sessionId as string,cookie:cookie+'; '+issued.cookie,identityCookie:issued.cookie,redeem,
  remembered:[{publicKey:request.publicKey,ceiling:request.ceiling,storeId:request.storeId,epoch:request.epoch}] as Remembered[]};
}
type Paired=Awaited<ReturnType<typeof firstPair>>;
async function commit(f:Fixture,k:Key,paired:Paired,operation:{kind:'sign-out'|'sign-out-everywhere'}|{kind:'revoke-session';sessionId:string}){
 const post=(path:string,data:unknown)=>{const encoded=JSON.stringify(data);return send(f.origin+path,'POST',{Origin:CONTENT,Cookie:paired.cookie,'x-zeroos-proof':proofHeader(f.origin,k,paired.sessionId,encoded,{path})},encoded);};
 const review=await post('/identity/review',{operation});assert.equal(review.status,200);assert.equal(review.json.data.status,'ready');
 const committed=await post('/identity/commit',{operation,operationId:review.json.data.effect.operationId});assert.equal(committed.status,200);return committed.json.data;
}
const rememberedCount=async(f:Fixture)=>(parseIdentityStore(await f.readStore()).rememberedHost??[]).filter(r=>r.ceiling==='content').length;
/** Opens a remembered resume and returns the pending state plus a redeem that re-sends with a fresh proof. */
async function openResume(f:Fixture,k:Key,sessionId:string,at?:()=>number){
 const cookie=await boot(f);const reservation=await reserve(f,cookie),data=body(reservation,k,sessionId);
 const redeem=()=>resume(f,cookie,data,proofHeader(f.origin,k,sessionId,data,at?{at:at()}:{}));
 const pending=await redeem();return {cookie,data,pending,redeem};
}
function refusedWithoutToken(r:{status:number;cookie:string},why:string){assert.equal(r.status,403,why);assert.equal(r.cookie,'',why+' (no token cookie)');}


const KEY_UNKNOWN='ZEROOS-REMEMBERED-KEY-UNKNOWN';
function answer(f:Fixture,decision:string){const q=f.host.poll(hostHeaders(f)) as PairRequest|null;assert.ok(q&&q.kind==='identity.pair');return {accepted:f.host.respond(hostHeaders(f),{id:q.id,digest:q.digest,decision}),request:q};}
test('MAE-217-S1 (#91) controller confirms an unknown remembered key: the resume gets a coded refusal, no token, nothing remembered',async t=>{
 const a=await hostFixture();t.after(a.close);const k=pair();const first=await firstPair(a,k);
 const b=await hostFixture();t.after(b.close);
 const open=await openResume(b,k,first.sessionId);assert.equal(open.pending.status,202);
 const {accepted,request}=answer(b,'deny-unknown');assert.equal(request.intent,null);assert.equal(accepted,true,'deny-unknown is a valid answer to a resume');
 const r=await open.redeem();refusedWithoutToken(r,'confirmed unknown key');assert.equal(r.json.code,KEY_UNKNOWN);
 assert.equal(await rememberedCount(b),0);
 const again=await open.redeem();refusedWithoutToken(again,'reservation consumed');assert.notEqual(again.json.code,KEY_UNKNOWN);
});
test('MAE-217-S2 negative: deny-unknown on a new-key registration is a plain deny and never approves anything',async t=>{
 const f=await hostFixture();t.after(f.close);const k=pair();
 const cookie=await boot(f);await send(f.origin+'/identity/host/pair-content','POST',hostHeaders(f),'{}');
 const reservation=await reserve(f,cookie);const data=JSON.stringify({reservation,publicKey:k.publicKeyText,signature:sig(k,browserRegistrationMessage(reservation,k.publicKeyText))});
 const redeem=()=>send(f.origin+'/identity/entry/complete','POST',{Origin:CONTENT,Cookie:cookie},data);
 assert.equal((await redeem()).status,202);
 const {accepted,request}=answer(f,'deny-unknown');assert.notEqual(request.intent,null);assert.equal(accepted,true,'CR MED2: on a non-resume row deny-unknown is accepted as a plain deny, so the controller gets no 409');
 const r=await redeem();refusedWithoutToken(r,'refused registration');assert.notEqual(r.json.code,KEY_UNKNOWN);
 assert.equal(await rememberedCount(f),0);
});
test('MAE-217-S3 negative: a plain deny on a resume stays an ambiguous codeless refusal',async t=>{
 const a=await hostFixture();t.after(a.close);const k=pair();const first=await firstPair(a,k);
 const b=await hostFixture();t.after(b.close);const open=await openResume(b,k,first.sessionId);
 assert.equal(answer(b,'deny').accepted,true);const r=await open.redeem();refusedWithoutToken(r,'plain deny');assert.equal(r.json.code,undefined);
});
test('MAE-217-S4 a wrong deny-unknown for a good key never drops its saved binding; after two restarts the same key resumes',async t=>{
 const f=await hostFixture();t.after(f.close);const k=pair();const first=await firstPair(f,k);
 const before=parseIdentityStore(await f.readStore()).rememberedHost;
 let open=await openResume(f,k,first.sessionId);assert.equal(answer(f,'deny-unknown').accepted,true);
 const r=await open.redeem();refusedWithoutToken(r,'refused once');
 assert.deepEqual(parseIdentityStore(await f.readStore()).rememberedHost,before,'binding unchanged');
 await f.restart();await f.restart();
 open=await openResume(f,k,first.sessionId);assert.equal(open.pending.status,202);
 assert.equal(answer(f,'approve-known').accepted,true);const ok=await open.redeem();assert.equal(ok.status,200);assert.equal(ok.json.sessionId,first.sessionId);
});

test('MAE-217-S5 a refused row is never offered to the controller again and does not block the next request',async t=>{
 const a=await hostFixture();t.after(a.close);const k=pair();const first=await firstPair(a,k);
 const b=await hostFixture();t.after(b.close);const open=await openResume(b,k,first.sessionId);
 assert.equal(answer(b,'deny-unknown').accepted,true);
 assert.equal(b.host.poll(hostHeaders(b)),null,'refused row not polled again');
});

test('MAE-217-S6 (CR MED2) deny-unknown on a non-resume content registration with no intent is accepted as a plain deny: codeless 403, no token, nothing remembered',async t=>{
 const f=await hostFixture();t.after(f.close);const k=pair();
 const cookie=await boot(f);const reservation=await reserve(f,cookie);
 const data=JSON.stringify({reservation,publicKey:k.publicKeyText,signature:sig(k,browserRegistrationMessage(reservation,k.publicKeyText))});
 const redeem=()=>send(f.origin+'/identity/entry/complete','POST',{Origin:CONTENT,Cookie:cookie},data);
 assert.equal((await redeem()).status,202);
 const q=f.host.poll(hostHeaders(f)) as PairRequest|null;assert.ok(q&&q.kind==='identity.pair');assert.equal(q.intent,null);
 assert.equal(f.host.respond(hostHeaders(f),{id:q.id,digest:q.digest,decision:'deny-unknown'}),true,'accepted like a plain deny, no 409');
 const r=await redeem();refusedWithoutToken(r,'non-resume registration');assert.equal(r.json.code,undefined,'no coded refusal');
 assert.equal(f.host.poll(hostHeaders(f)),null,'entry dropped like a plain deny');
 assert.equal(await rememberedCount(f),0);
});
test('MAE-217-S7 (CR MED2) the same non-resume row answered plain deny behaves identically',async t=>{
 const f=await hostFixture();t.after(f.close);const k=pair();
 const cookie=await boot(f);const reservation=await reserve(f,cookie);
 const data=JSON.stringify({reservation,publicKey:k.publicKeyText,signature:sig(k,browserRegistrationMessage(reservation,k.publicKeyText))});
 const redeem=()=>send(f.origin+'/identity/entry/complete','POST',{Origin:CONTENT,Cookie:cookie},data);
 assert.equal((await redeem()).status,202);
 const q=f.host.poll(hostHeaders(f)) as PairRequest|null;assert.ok(q);
 assert.equal(f.host.respond(hostHeaders(f),{id:q.id,digest:q.digest,decision:'deny'}),true);
 const r=await redeem();refusedWithoutToken(r,'plain deny');assert.equal(r.json.code,undefined);
});
