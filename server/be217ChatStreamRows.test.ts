// 217 rows #29 and #35 (Backend Engineer source guards) on the real registered Chat routes with a stand-in provider.
// Synthetic accounts and text only. No inference runs.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const requests=await import('./chatRequests.js');
const {configurePersonalReplyConcurrency}=await import('./parallelReplies.js');
type Reply={ok:boolean;text:string;cancelled?:boolean;completionReason?:'eos'|'length'};
type Provider=import('./privateListener.js').PersonalReplyProvider;
const GIB=1024**3;
const slots=(t:test.TestContext,n:number)=>{assert.equal(configurePersonalReplyConcurrency('auto',Math.ceil(n*0.65*GIB)),n);t.after(()=>configurePersonalReplyConcurrency(undefined));};
type Open={type:(text:string)=>void;finish:(r:Reply)=>void;signal:AbortSignal;history:{role:string;content:string}[]};
function typist(){
 const open=new Map<string,Open>(),waiters:(()=>void)[]=[];
 const provider:Provider=async(signal,context)=>{
  const history=requests.checkPersonalChatContext(context).map((m:any)=>({role:String(m.role),content:String(m.content)}));
  const key=history.at(-1)!.content,sink=context.publicPreview!;let sequence=0;
  return new Promise<Reply>(finish=>{
   open.set(key,{type:text=>sink({sequence:++sequence,text}),finish,signal,history});
   signal.addEventListener('abort',()=>finish({ok:false,text:'',cancelled:true}),{once:true});
   waiters.splice(0).forEach(w=>w());
  });
 };
 const until=async(key:string)=>{while(!open.has(key))await new Promise<void>(r=>waiters.push(r));return open.get(key)!;};
 return {provider,until,finishAll:()=>{for(const o of open.values())o.finish({ok:false,text:''});}};
}
const post=(c:any,id:string,messageId:string)=>c.request('POST','/chat',{requestId:id,conversationId:'qa',userMessageId:messageId});
const poll=async(c:any,id:string)=>(await c.request('GET','/chat/requests?requestId='+id)).value.data;
async function pollUntil(c:any,id:string,ok:(d:any)=>boolean){let d;for(let i=0;i<400;i++){d=await poll(c,id);if(ok(d))return d;await new Promise(r=>setTimeout(r,10));}assert.fail('poll never matched: '+JSON.stringify(d));}
const workspace=async(c:any)=>(await c.request('GET','/conversations?access=user')).value.data.workspace;
async function account(t:test.TestContext,provider:Provider,question:string){
 const f=await registeredAdmissionFixture(t,provider,{},['Synthetic QA']),c=f.client(f.accounts[0].id);
 await c.enroll();await c.login();
 const s=await c.request('POST','/conversations/save',{access:'user',conversations:[{id:'qa',title:'QA',createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'q1',role:'user',content:question,createdAt:1}]}],currentId:'qa',expectedRevision:0});
 assert.equal(s.status,200,s.text);return c;
}

test('#29 a reply streams as growing prefixes and completes once with the full text saved',async t=>{
 slots(t,2);const h=typist();const c=await account(t,h.provider,'Name six garden herbs.');t.after(h.finishAll);
 const pending=post(c,'qa_stream','q1');const o=await h.until('Name six garden herbs.');
 const full='1. Basil 2. Thyme 3. Mint 4. Sage 5. Dill 6. Chives';
 const seen:string[]=[];
 for(const n of [9,26,40]){o.type(full.slice(0,n));const d=await pollUntil(c,'qa_stream',x=>x.preview===full.slice(0,n));assert.equal(d.status,'running');seen.push(d.preview);}
 for(let i=1;i<seen.length;i++)assert.ok(seen[i].startsWith(seen[i-1])&&seen[i].length>seen[i-1].length,'each preview grows the previous one');
 o.finish({ok:true,text:full,completionReason:'eos'});
 const done=(await pending).value.data;
 assert.equal(done.status,'completed');assert.equal(done.assistant.content,full);assert.equal('preview' in done,false);
 const msgs=(await workspace(c)).conversations[0].messages;
 assert.deepEqual(msgs.map((m:any)=>m.role),['user','assistant'],'exactly one saved reply');
 assert.equal(msgs[1].content,full);assert.equal(msgs[1].completionReason,'eos');assert.equal(msgs[1].endedEarly,undefined);
});

test('#35 Stop mid-stream, then send again: the new reply streams, completes and both turns stay in order',async t=>{
 slots(t,2);const h=typist();const c=await account(t,h.provider,'Write a long synthetic list.');t.after(h.finishAll);
 const first=post(c,'qa_first','q1');const o1=await h.until('Write a long synthetic list.');
 o1.type('Alpha, Beta');await pollUntil(c,'qa_first',d=>d.preview==='Alpha, Beta');
 assert.equal((await c.request('POST','/chat/cancel',{requestId:'qa_first'})).status,200);
 const r1=(await first).value.data;assert.equal(r1.status,'cancelled');assert.equal(r1.assistant.endedEarly,'stopped');
 assert.equal(o1.signal.aborted,true,'Stop aborts the provider');
 const ws=await workspace(c);const conv=ws.conversations[0];
 assert.equal(typeof ws.revision,'number','workspace revision for the next save');
 const saved=await c.request('POST','/conversations/save',{access:'user',conversations:[{...conv,messages:[...conv.messages,{id:'q2',role:'user',content:'Now just say done.',createdAt:2}]}],currentId:'qa',expectedRevision:ws.revision});
 assert.equal(saved.status,200,saved.text);
 const second=post(c,'qa_second','q2');const o2=await h.until('Now just say done.');
 assert.equal(o2.history[0].content,'Write a long synthetic list.','the first question still reaches the provider');
 console.log('# #35 second request context: '+JSON.stringify(o2.history.map(m=>[m.role,m.content])));
 assert.equal(o2.history.at(-1)!.content,'Now just say done.');
 o2.type('Do');await pollUntil(c,'qa_second',d=>d.preview==='Do');
 o2.finish({ok:true,text:'Done.',completionReason:'eos'});
 const r2=(await second).value.data;assert.equal(r2.status,'completed');assert.equal(r2.assistant.content,'Done.');
 const msgs=(await workspace(c)).conversations[0].messages;
 assert.deepEqual(msgs.map((m:any)=>[m.role,m.content,m.endedEarly??null]),[
  ['user','Write a long synthetic list.',null],['assistant','Alpha, Beta','stopped'],['user','Now just say done.',null],['assistant','Done.',null]]);
 assert.equal((await poll(c,'qa_first')).status,'cancelled','the stopped request stays cancelled after the new reply');
});

