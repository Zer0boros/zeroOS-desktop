// C10-I5 (PLAN 13f017e5): a c08 Identity writer latch during an in-flight W49 Personal reply never strands the reply.
// The latch comes from an outside change to the Identity store detected by the next Identity write (C08 T15 path);
// the write used is an Admin invitation, which revokes no session, so only the latch acts on the reply.
// Through the real Personal listener (W49 r02 harness shape): a finishing reply, a disconnected reply with a
// provider that rejects on abort, and a disconnected reply with a provider that ignores aborts each reach a terminal
// state within a bound. Under the latch the Personal record is not readable (sessions need a ready Identity), so
// "terminal" is observed as: the single Chat generation slot that the reply holds while running is released within
// the bound (a new admission no longer meets 'Another response is in progress'), the record read is a refusal and
// never 'running', nothing partial is saved, and the reply path writes nothing to the Identity store. TEST ONLY.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {IDENTITY_STORE_FILE}=await import('./identity.js');
const r=await import('./chatRequests.js');
type Reply={ok:boolean;text:string;cancelled?:boolean;completionReason?:'eos'};
const BOUND_MS=5000;
/** This isolated listener has one request. Observe it without probing a different account. */
function slotHeld(){return r.chatRequestSlots().personal>0;}
async function released(){const end=Date.now()+BOUND_MS;while(Date.now()<end){if(!slotHeld())return true;await new Promise(x=>setTimeout(x,5));}return false;}
const within=<T,>(p:Promise<T>)=>{let timer!:NodeJS.Timeout;return Promise.race([p.then(v=>v,(e:unknown)=>e),new Promise<'STRANDED'>(ok=>{timer=setTimeout(()=>ok('STRANDED'),BOUND_MS);})]).finally(()=>clearTimeout(timer));};
const rejected=()=>Object.assign(new Error('Personal generation cancelled'),{cancelled:true});

async function latchedListener(t:test.TestContext,mode:'reject'|'hold',requestId:string,client?:AbortSignal){
 let finish!:(v:Reply)=>void,entered!:()=>void;const ready=new Promise<void>(x=>entered=x);const signals:AbortSignal[]=[];
 const f=await privateListenerFixture(t,{},async signal=>{signals.push(signal);entered();return new Promise<Reply>((ok,no)=>{finish=ok;if(mode==='reject')signal.addEventListener('abort',()=>no(rejected()),{once:true});});});
 await f.enroll();const created=await f.request('POST','/conversations/create',{version:1,operationId:'c10i5',access:'user',expectedRevision:0,experience:'zeroos',projectId:null},{},true);assert.equal(created.status,200,created.text);
 const id=created.value.data.conversationId,w=(await f.request('GET','/conversations?access=user',{},{},true)).value.data.workspace;w.conversations[0].messages=[{id:'question',role:'user',content:'ONLY PERSONAL',createdAt:1}];
 assert.equal((await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:id,expectedRevision:1},{},true)).status,200);
 t.after(()=>finish?.({ok:false,text:''}));
 const work=f.request('POST','/chat',{requestId,conversationId:id,userMessageId:'question'},{},true,client);await ready;
 assert.equal(slotHeld(),true,'the in-flight reply holds the Chat slot');
 // c08 latch while the reply is in flight.
 const file=path.join(f.root,'identity',IDENTITY_STORE_FILE),outside=JSON.parse(await fs.readFile(file,'utf8'));outside.revision+=7;const raw=JSON.stringify(outside);await fs.writeFile(file,raw);
 await assert.rejects(f.identity.prepareRemoteInvitation(f.admin,undefined,f.principal),Error,'the next Identity write is refused'); // rb3-r5: the enrolled registered person
 assert.match(String(f.identity.latched),/identity-store-changed-externally/,'c08 latch is set during the in-flight reply');
 /** Under the latch the record read must refuse (never report 'admitting'/'running'). */
 const recordRefused=async()=>{const x=await f.request('GET','/chat/requests?requestId='+requestId,{},{},true);assert.notEqual(x.status,200,JSON.stringify(x.value));assert.ok(!['admitting','running'].includes(String(x.value?.data?.status)));};
 const messages=async()=>JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8')).conversations[0].messages as Array<{role:string;content:string}>;
 const storeUnchanged=async()=>assert.equal(await fs.readFile(file,'utf8'),raw,'the reply path wrote nothing to the Identity store');
 return {f,work,recordRefused,messages,storeUnchanged,finish:(v:Reply)=>finish(v),signal:()=>signals[0]};
}

test('C10-I5 a reply finishing under a c08 latch releases the Chat slot within the bound and its HTTP reply settles',async t=>{
 const l=await latchedListener(t,'hold','c10i5_finish');
 l.finish({ok:true,text:'ANSWER UNDER LATCH',completionReason:'eos'});
 const work=await within(l.work);assert.notEqual(work,'STRANDED',`the /chat reply must settle within ${BOUND_MS} ms under the latch`);
 assert.equal(await released(),true,`the reply must leave the Chat slot within ${BOUND_MS} ms under the latch`);
 const saved=(await l.messages()).map(m=>m.content);
 assert.ok(isDeepStrictEqual(saved,['ONLY PERSONAL'])||isDeepStrictEqual(saved,['ONLY PERSONAL','ANSWER UNDER LATCH']),`never a partial or duplicate save: ${JSON.stringify(saved)}`);
 await l.recordRefused();await l.storeUnchanged();
});

for(const mode of ['reject','hold'] as const)test(`C10-I5 a reply disconnected under a c08 latch (provider ${mode==='reject'?'rejects':'ignores'} the abort) releases the Chat slot within the bound`,async t=>{
 const client=new AbortController(),l=await latchedListener(t,mode,'c10i5_drop_'+mode,client.signal);
 client.abort();assert.equal(l.signal().aborted,true,'the disconnect abandons the generation');
 // W49 design (same without a latch; control run recorded in REPORT): a provider that ignores the abort keeps the
 // slot until it returns. The bound then starts when that provider finally returns its late answer.
 if(mode==='hold')l.finish({ok:true,text:'LATE ANSWER',completionReason:'eos'});
 assert.equal(await released(),true,`the abandoned reply must leave the Chat slot within ${BOUND_MS} ms under the latch`);
 assert.deepEqual((await l.messages()).map(m=>m.content),['ONLY PERSONAL'],'nothing saved');
 await l.recordRefused();await l.storeUnchanged();
});
