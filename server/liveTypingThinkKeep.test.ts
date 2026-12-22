// live-typing-1 (8) SF-2 (BA audit affc282): keepTyped re-applies the Mac side think rule (personalVisibleText) to the
// typed text before saving it, for all four early endings, and saves nothing if the rule would change it. The fake
// provider types what a faulty worker could send (the old leaking previews). Real phone routes; no inference.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const requests=await import('./chatRequests.js');
const {configurePersonalReplyConcurrency}=await import('./parallelReplies.js');
const {PersonalReplyFailure,PERSONAL_FAILURE_COPY}=await import('../shared/contracts/personalReply.js');
type Reply={ok:boolean;text:string;cancelled?:boolean;completionReason?:'eos'|'length'};
type Provider=import('./privateListener.js').PersonalReplyProvider;
const GIB=1024**3;
const slots=(t:test.TestContext,n:number)=>{assert.equal(configurePersonalReplyConcurrency('auto',Math.ceil(n*0.65*GIB)),n);t.after(()=>configurePersonalReplyConcurrency(undefined));};
const row=(name:string)=>({id:'same',title:name,createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'question',role:'user',content:name,createdAt:1}]});
async function accounts(t:test.TestContext,provider:Provider,names:readonly string[]=['Synthetic A','Synthetic B']){
 const f=await registeredAdmissionFixture(t,provider,{},names),clients=f.accounts.map(a=>f.client(a.id));
 for(const [n,c]of clients.entries()){await c.enroll();await c.login();const s=await c.request('POST','/conversations/save',{access:'user',conversations:[row('Account '+n)],currentId:'same',expectedRevision:0});assert.equal(s.status,200,s.text);}
 return {f,clients};
}
/** A provider that types and settles only when the test says so. By default Stop ends it like the runtime (cancelled). */
function typist(autoCancel=true){
 type Open={type:(text:string)=>void;withdraw:()=>void;finish:(r:Reply)=>void;fail:(e:unknown)=>void;signal:AbortSignal};
 const open=new Map<string,Open>(),waiters:(()=>void)[]=[];
 const provider:Provider=async(signal,context)=>{
  const key=String(requests.checkPersonalChatContext(context).at(-1)!.content),sink=context.publicPreview!;let sequence=0,typed='';
  assert.equal(typeof sink,'function','phone replies get the entry preview sink');
  return new Promise<Reply>((finish,fail)=>{
   open.set(key,{type:text=>{typed=text;sink({sequence:++sequence,text});},withdraw:()=>sink({sequence:++sequence,text:typed,disabled:true}),finish,fail,signal});
   if(autoCancel)signal.addEventListener('abort',()=>finish({ok:false,text:'',cancelled:true}),{once:true});
   waiters.splice(0).forEach(w=>w());
  });
 };
 const until=async(n:number)=>{while(open.size<n)await new Promise<void>(r=>waiters.push(r));};
 return {provider,open,until,finishAll:()=>{for(const o of open.values())o.finish({ok:false,text:''});}};
}
const post=(c:any,id:string)=>c.request('POST','/chat',{requestId:id,conversationId:'same',userMessageId:'question'});
const poll=async(c:any,id:string)=>(await c.request('GET','/chat/requests?requestId='+id)).value.data;
async function pollUntil(c:any,id:string,ok:(d:any)=>boolean){let d;for(let i=0;i<400;i++){d=await poll(c,id);if(ok(d))return d;await new Promise(r=>setTimeout(r,10));}assert.fail('poll never matched: '+JSON.stringify(d));}
const messages=async(c:any)=>(await c.request('GET','/conversations?access=user')).value.data.workspace.conversations[0].messages;
const {personalVisibleText}=await import('../shared/contracts/personalReply.js');
const LEAKED=['SECRET</think>Answer','</think>SECRET','x<think>SECRET','A <THINK>hidden</think>B','Answer</THINK>'] as const;
const ENDINGS=['stopped','timed-out','stalled','restarted'] as const;
const CODE={'timed-out':'PERSONAL_TIMED_OUT',stalled:'PERSONAL_STALLED',restarted:'PERSONAL_RUNTIME_RESTARTED'} as const;
async function endEarly(t:test.TestContext,id:string,typed:string,ending:typeof ENDINGS[number]){
 slots(t,4);
 const h=typist(),{clients:[a]}=await accounts(t,h.provider);t.after(h.finishAll);
 const pa=post(a,id);await h.until(1);const o=h.open.get('Account 0')!;
 o.type(typed);await pollUntil(a,id,d=>d.preview===typed);
 if(ending==='stopped')assert.equal((await a.request('POST','/chat/cancel',{requestId:id})).status,200);
 else o.fail(new Error('wrapped',{cause:new PersonalReplyFailure(CODE[ending])}));
 return {r:(await pa).value.data,saved:(await messages(a)).at(-1)};
}
test('the leaked previews are exactly the texts the Mac rule would change',()=>{
 for(const text of LEAKED)assert.notEqual(personalVisibleText(text),text,text);
 assert.equal(personalVisibleText('Plain answer'),'Plain answer');
});
for(const ending of ENDINGS){
 for(const [i,text] of LEAKED.entries())test(`${ending}: a typed text the think rule would change is not saved (${JSON.stringify(text)})`,async t=>{
  const {r,saved}=await endEarly(t,'th_'+i,text,ending);
  assert.equal(r.assistant,undefined,'nothing kept');assert.equal(r.result.endedEarly,undefined);
  assert.equal(saved.role,'user','the chat still ends with the user message');
  assert.ok(!JSON.stringify(r).includes('SECRET')&&!JSON.stringify(r).includes('hidden'));
 });
 test(`${ending}: a clean typed text is still kept`,async t=>{
  const {r,saved}=await endEarly(t,'th_clean',' Clean so far ',ending);
  assert.equal(r.assistant.content,'Clean so far');assert.equal(r.assistant.endedEarly,ending);assert.equal(saved.content,'Clean so far');
 });
}
