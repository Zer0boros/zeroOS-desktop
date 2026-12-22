// W49 F3 (with F1/F2 end to end): the compiled web page says 'Stopped.' only after this page's own Stop.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {personalPageFixture}=await import('./personalPage.fixture.js');
const requests=await import('./chatRequests.js');
const STOPPED='Stopped. Your saved messages are kept.',NOT_SAVED='No reply was saved. Your message is saved; you can send another message.';
type Reply={ok:boolean;text:string;cancelled?:boolean};
async function working(t:test.TestContext,settleOnAbort:boolean){
 let finish:((v:Reply)=>void)|undefined,entered!:()=>void,signal!:AbortSignal;const ready=new Promise<void>(r=>entered=r);
 t.after(async()=>{finish?.({ok:false,text:''});await new Promise(r=>setImmediate(r));});
 const fixture=await personalPageFixture(t,async s=>{signal=s;entered();return new Promise<Reply>(r=>{finish=r;if(settleOnAbort)s.addEventListener('abort',()=>r({ok:false,text:'',cancelled:true}),{once:true});});});
 const p=await fixture.enrolled();p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);
 const input=p.row().querySelector('.reply-draft')!;input.value='W49 QUESTION';input.oninput?.();p.click(p.row().querySelector('.reply-send')!);await ready;
 return {fixture,p,signal:()=>signal,finish:(v:Reply)=>finish!(v)};
}
const hostShutdown=()=>{const observed=requests.observeChatShutdown();assert.ok(observed,'a current reply is observable');return requests.beginConfirmedChatShutdown(observed);};
const retry=async(p:Awaited<ReturnType<typeof working>>['p'])=>{await p.wait(()=>p.node('login').textContent==='Retry connection');p.click(p.node('login'));await p.wait(()=>p.node('status').textContent===STOPPED||p.node('status').textContent===NOT_SAVED);};

test('T5 own Stop shows Stopped.',async t=>{
 const w=await working(t,true);w.p.click(w.p.row().querySelector(".reply-stop")!);
 await w.p.wait(()=>w.p.node('status').textContent===STOPPED);assert.equal(w.signal().aborted,true);
});
test('T5 cancelled without this page pressing Stop (host-confirmed shutdown) does not say Stopped.',async t=>{
 const w=await working(t,true);const stop=hostShutdown();
 try{await w.p.wait(()=>[STOPPED,NOT_SAVED].includes(w.p.node('status').textContent));await stop.settled;}finally{stop.release();}
 assert.equal(w.p.node('status').textContent,NOT_SAVED,'only stopRequested may show Stopped.');
});
test('T5 recovery read of a cancelled reply without stopRequested does not say Stopped.',async t=>{
 const w=await working(t,true);const stop=hostShutdown();
 try{w.fixture.f.getResponse()!.destroy();await stop.settled;}finally{stop.release();}
 await retry(w.p);assert.equal(w.p.node('status').textContent,NOT_SAVED);
});
test('T5 page journey: connection lost then host shutdown does not say Stopped.',async t=>{
 // better-chats-1 (2): the lost connection detaches (generation continues); the host shutdown then cancels it.
 const w=await working(t,false);w.fixture.f.getResponse()!.destroy();await new Promise(r=>setTimeout(r,10));assert.equal(w.signal().aborted,false,'lost connection no longer aborts generation');
 const stop=hostShutdown();try{w.finish({ok:false,text:'',cancelled:true});await stop.settled;}finally{stop.release();}
 await retry(w.p);assert.equal(w.p.node('status').textContent,NOT_SAVED);
});
