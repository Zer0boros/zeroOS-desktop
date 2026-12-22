// live-typing-1 (7) S-5 (BA audit 32fc3f7, probe S2-Q2c), lead decision: the reply-handler pool is 2 x ceiling + 16, so
// every account's running reply plus its one waiting duplicate always fits and 16 stay spare for Imagine and the rest.
// Real phone routes, real registered accounts; fake chat provider and fake image engine; no inference runs.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {LEGACY_PRIVATE_AUTHORITY} from '../shared/contracts/privateConnection.js';
mock.module(new URL('./supervisor.js',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const requests=await import('./chatRequests.js');
const {configurePersonalReplyConcurrency,PARALLEL_REPLY_MEMORY}=await import('./parallelReplies.js');
const {PRIVATE_REPLY_HANDLER_CAP}=await import('./privateListener.js');
type Reply={ok:boolean;text:string;completionReason?:'eos'|'length'};
type Provider=import('./privateListener.js').PersonalReplyProvider;
const GIB=1024**3,CEILING=PARALLEL_REPLY_MEMORY.ceiling;
const row=(name:string)=>({id:'same',title:name,createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'question',role:'user',content:name,createdAt:1}]});
const post=(c:any,id:string)=>c.request('POST','/chat',{requestId:id,conversationId:'same',userMessageId:'question'});
const PENDING=Symbol('pending');
const within=(p:Promise<any>,ms=400)=>Promise.race([p,new Promise(r=>setTimeout(()=>r(PENDING),ms))]);

test('S-5: at the maximum ceiling every account has a reply plus 1 waiting duplicate, and one more account and an Imagine request still get in',async t=>{
 assert.equal(CEILING,32);assert.equal(requests.MAX_WAITING_DUPLICATES,1);
 assert.equal(PRIVATE_REPLY_HANDLER_CAP,2*CEILING+16,'pool = 2 x ceiling + 16');
 assert.equal(configurePersonalReplyConcurrency('auto',Math.ceil(CEILING*0.65*GIB)),CEILING);t.after(()=>configurePersonalReplyConcurrency(undefined));
 const open=new Map<string,(r:Reply)=>void>(),waiters:(()=>void)[]=[];
 const provider:Provider=async(signal,context)=>{const key=String(requests.checkPersonalChatContext(context).at(-1)!.content);return new Promise<Reply>(finish=>{open.set(key,finish);signal.addEventListener('abort',()=>finish({ok:false,text:''}),{once:true});waiters.splice(0).forEach(w=>w());});};
 const until=async(n:number)=>{while(open.size<n)await new Promise<void>(r=>waiters.push(r));};
 t.after(()=>{for(const f of open.values())f({ok:false,text:''});});
 let images=0;
 const engine={ready:()=>true,generate:async(_p:string,signal:AbortSignal,check:()=>void)=>{signal.throwIfAborted();check();images++;return Buffer.alloc(512*512*3,7);}};
 const names=Array.from({length:CEILING+1},(_,i)=>'Synthetic '+i);
 const f=await registeredAdmissionFixture(t,provider,{privateAuthority:{...LEGACY_PRIVATE_AUTHORITY,mode:'stored-profile',personalTools:true}},names,engine);
 const clients=f.accounts.map(a=>f.client(a.id));
 for(const [n,c]of clients.entries()){await c.enroll();await c.login();const s=await c.request('POST','/conversations/save',{access:'user',conversations:[row('Account '+n)],currentId:'same',expectedRevision:0});assert.equal(s.status,200,s.text);}
 // BA's probe S2-Q2c: 24 accounts, each a running reply plus 1 waiting duplicate = 48 handlers (the old pool size).
 const originals:Promise<any>[]=[],dups:Promise<any>[]=[];
 const fill=async(from:number,to:number)=>{for(let i=from;i<to;i++){originals.push(post(clients[i],'s5_'+i));await until(i+1);const d=post(clients[i],'s5_'+i);dups.push(d);assert.equal(await within(d),PENDING,'duplicate '+i+' waits');}};
 await fill(0,24);
 // A 25th account is admitted (with the old 48 pool it got 403 "Personal request unavailable." with 8 reply slots free).
 const p24=post(clients[24],'s5_24');originals.push(p24);
 await Promise.race([until(25),p24.then((r:any)=>assert.fail('the 25th account was refused: '+r.status+' '+r.text))]);
 assert.equal(open.has('Account 24'),true,'the 25th account is generating');
 const d24=post(clients[24],'s5_24');dups.push(d24);assert.equal(await within(d24),PENDING);
 // Every slot: 32 accounts x (reply + waiter) = 64 handlers.
 await fill(25,CEILING);
 assert.deepEqual(requests.chatRequestSlots(),{running:CEILING,personal:CEILING,limit:CEILING});
 // One more account still gets admission without consuming a poll/Stop handler.
 const extra=post(clients[CEILING],'s5_extra');await until(CEILING+1);
 assert.equal((await clients[CEILING].request('POST','/chat/cancel',{requestId:'s5_extra'})).status,200);
 assert.equal((await extra).value.data.status,'cancelled');
 // An Imagine request from that account still gets a handler and generates.
 const r=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===clients[CEILING].principal)!;
 await f.identity.hostManage(f.admin,{action:'set-feature',feature:'imagine',targetId:r.id,on:true,rolesRevision:r.rolesRevision,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision},f.binding);
 const c=clients[CEILING],io=await c.toolRequest('GET','/imagine/conversations');assert.equal(io.status,200,io.text);
 const conversationId=randomUUID(),userMessageId=randomUUID();
 const saved=await c.toolRequest('POST','/imagine/conversations/save',{access:'user',conversationId,expectedRevision:io.value.data.workspace.revision,edit:{kind:'append',messageId:userMessageId,text:'A synthetic lighthouse',title:'Lighthouse',draft:{createdAt:1,projectId:null}}});assert.equal(saved.status,200,saved.text);
 const image=await c.toolRequest('POST','/imagine/generate',{requestId:userMessageId,conversationId,userMessageId});
 assert.equal(image.status,200,image.text);assert.equal(images,1);
 // Polls still answer while the pool holds 64 reply handlers.
 const poll=await clients[3].request('GET','/chat/requests?requestId=s5_3');assert.equal(poll.status,200,poll.text);assert.equal(poll.value.data.status,'running');
 for(const [key,finish]of open)finish({ok:true,text:'Reply for '+key,completionReason:'eos'});
 const [o,w]=[await Promise.all(originals),await Promise.all(dups)];
 for(const [i,x]of o.entries()){assert.equal(x.value.data.status,'completed');assert.deepEqual(w[i].value.data,x.value.data);}
 assert.equal(requests.chatRequestSlots().running,0);
});
