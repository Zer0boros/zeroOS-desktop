// live-typing-1 (11)/(12), BGE S-1 / BA N-1 (audit 94fce31, option 2): when (a) the rendered chat prompt ends inside
// an open <think>, or (b) the chat template has <think> but no enable_thinking switch, the reply may start inside
// reasoning (no opening tag in its output), so the live preview is OFF for the whole reply and nothing is kept if it
// ends early. End to end: the REAL worker chat path (liveTypingStartThinkWorker.test.py runs mlxRuntimeWorker.generate_chat
// + build_prompt + ReplyText with a fake tokenizer and stream) -> the deltas a runtime forwards -> the real phone
// routes and keepTyped. Shipped chat (template with the switch, enable_thinking=False) is unchanged. No model, no MLX.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import readline from 'node:readline';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const requests=await import('./chatRequests.js');
const {configurePersonalReplyConcurrency}=await import('./parallelReplies.js');
const {PersonalReplyFailure}=await import('../shared/contracts/personalReply.js');
type Provider=import('./privateListener.js').PersonalReplyProvider;
type Kind='opens'|'noswitch'|'closed'|'none';
const WORKER=fileURLToPath(new URL('./liveTypingStartThinkWorker.test.py',import.meta.url));
const row={id:'same',title:'Synthetic',createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'question',role:'user',content:'Synthetic question',createdAt:1}]};
const CODE={'timed-out':'PERSONAL_TIMED_OUT',stalled:'PERSONAL_STALLED',restarted:'PERSONAL_RUNTIME_RESTARTED'} as const;

/** One reply = one real worker process; its deltas become the entry preview exactly as mlxRuntime's forwarder does
 *  (full visible text so far; a withdrawal disables the preview). */
function realWorker(kind:Kind){
 let live:{chunk:(text:string)=>Promise<void>;end:()=>Promise<any>;fail:(e:unknown)=>void}|undefined;const waiters:(()=>void)[]=[],children:ReturnType<typeof spawn>[]=[],settles:(()=>void)[]=[];
 const provider:Provider=async(signal,context)=>{
  requests.checkPersonalChatContext(context);const sink=context.publicPreview!;assert.equal(typeof sink,'function');
  const child=spawn('/usr/bin/python3',[WORKER,kind],{cwd:fileURLToPath(new URL('.',import.meta.url)),env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},stdio:['pipe','pipe','pipe']});children.push(child);
  let visible='',sequence=0,acks=0;const ackWaiters:(()=>void)[]=[];let final:(v:any)=>void=()=>{};const finalP=new Promise<any>(r=>{final=r;});
  let ended:string|undefined;
  const complete=(value:any)=>{
   if(ended!==undefined)return;
   ended=value.error??'Worker ended before acknowledging a chunk';
   final(value);ackWaiters.splice(0).forEach(w=>w());
  };
  child.once('error',error=>complete({ok:false,error:error.message}));
  child.once('close',code=>complete({ok:false,error:'Worker closed before final frame: '+code}));
  readline.createInterface({input:child.stdout!}).on('line',line=>{const m=JSON.parse(line);
   if(typeof m.delta==='string'){visible+=m.delta;sink({sequence:++sequence,text:visible});}
   else if(m.withdrawn)sink({sequence:++sequence,text:visible,disabled:true});
   else if(m.ack){acks=m.ack;ackWaiters.splice(0).forEach(w=>w());}
   else if(m.final)complete(m.final);});
  return new Promise((finish,fail)=>{
   let n=0;settles.push(()=>finish({ok:false,text:'',cancelled:true}));
   live={chunk:async text=>{child.stdin!.write(JSON.stringify({chunk:text})+'\n');const want=++n;while(acks<want){if(ended!==undefined)throw Error(ended);await new Promise<void>(r=>ackWaiters.push(r));}},
    end:async()=>{child.stdin!.write('{"end":true}\n');const r=await finalP;assert.equal(r.ok,true,r.error);finish({ok:r.ok,text:r.text,completionReason:'eos'});return r;},
    fail:e=>{child.stdin!.end();fail(e);}};
   signal.addEventListener('abort',()=>{child.stdin!.end();finish({ok:false,text:'',cancelled:true});},{once:true});
   waiters.splice(0).forEach(w=>w());
  });
 };
 return {provider,get live(){return live!;},ready:async()=>{while(!live)await new Promise<void>(r=>waiters.push(r));},kill:()=>{settles.splice(0).forEach(s=>s());for(const c of children)c.kill('SIGKILL');}};
}
async function phone(t:test.TestContext,kind:Kind){
 assert.equal(configurePersonalReplyConcurrency('auto',Math.ceil(2*0.65*1024**3)),2);t.after(()=>configurePersonalReplyConcurrency(undefined));
 const w=realWorker(kind);t.after(w.kill); // a failed assertion must not leave the reply (and the fixture) open
 const f=await registeredAdmissionFixture(t,w.provider,{},['Synthetic A']),c=f.client(f.accounts[0].id);await c.enroll();await c.login();
 assert.equal((await c.request('POST','/conversations/save',{access:'user',conversations:[row],currentId:'same',expectedRevision:0})).status,200);
 const p=c.request('POST','/chat',{requestId:'st',conversationId:'same',userMessageId:'question'});await w.ready();
 const poll=async()=>(await c.request('GET','/chat/requests?requestId=st')).value.data;
 const messages=async()=>(await c.request('GET','/conversations?access=user')).value.data.workspace.conversations[0].messages;
 return {w,c,p,poll,messages};
}
/** The preview after every chunk has been processed by the worker and forwarded (settles within a few polls). */
async function previewAfter(poll:()=>Promise<any>,expect:string|undefined){let d;for(let i=0;i<60;i++){d=await poll();if(d.preview===expect)break;await new Promise(r=>setTimeout(r,10));}return d.preview;}
const REASONING=['SECRET-G prelude',' still reasoning SECRET-H'];
const GATED=[['opens','(a) prompt ends inside <think>'],['noswitch','(b) <think> template without enable_thinking']] as const;

for(const [kind,why] of GATED)for(const ending of ['stopped','stalled','timed-out','restarted'] as const)test(`${why}, ${ending}: no preview, nothing saved, the user message stays`,async t=>{
 const {w,c,p,poll,messages}=await phone(t,kind);
 for(const chunk of REASONING)await w.live.chunk(chunk);
 for(let i=0;i<10;i++){const d=await poll();assert.equal(d.preview,undefined,'no preview: '+JSON.stringify(d.preview));await new Promise(r=>setTimeout(r,5));}
 if(ending==='stopped')assert.equal((await c.request('POST','/chat/cancel',{requestId:'st'})).status,200);
 else w.live.fail(new Error('wrapped',{cause:new PersonalReplyFailure(CODE[ending])}));
 const r=(await p).value.data;
 assert.equal(r.assistant,undefined,'no kept partial');assert.equal(r.result.endedEarly,undefined);assert.equal(JSON.stringify(r).includes('SECRET'),false);
 const saved=await messages();assert.deepEqual(saved.map((m:any)=>[m.id,m.role,m.content]),[['question','user','Synthetic question']]);
});

for(const [kind,why] of GATED)test(`${why}: the preview stays off for the whole reply, also after </think>, and a Stop then keeps nothing`,async t=>{
 const {w,c,p,poll,messages}=await phone(t,kind);
 for(const chunk of [...REASONING,'</think>','Final G.'])await w.live.chunk(chunk);
 for(let i=0;i<10;i++)assert.equal((await poll()).preview,undefined);
 assert.equal((await c.request('POST','/chat/cancel',{requestId:'st'})).status,200);
 assert.equal((await p).value.data.assistant,undefined);assert.equal((await messages()).length,1);
});

for(const [kind,why] of GATED)test(`${why}: the final (non-partial) reply is unchanged`,async t=>{
 const {w,p,messages}=await phone(t,kind);
 for(const chunk of [...REASONING,'</think>','Final G.'])await w.live.chunk(chunk);
 const final=await w.live.end();assert.equal(final.text,'Final G.');
 const r=(await p).value.data;assert.equal(r.status,'completed');
 const last=(await messages()).at(-1);assert.equal(last.content,'Final G.');assert.equal(last.endedEarly,undefined);
});

for(const kind of ['closed','none'] as const)test(`shipped chat (${kind==='closed'?'template with the switch, enable_thinking=False':'no think in the template'}): unchanged, text is live and a Stop keeps it`,async t=>{
 const {w,c,p,poll}=await phone(t,kind);
 await w.live.chunk('Hello there');assert.equal(await previewAfter(poll,'Hello there'),'Hello there');
 assert.equal((await c.request('POST','/chat/cancel',{requestId:'st'})).status,200);assert.equal((await p).value.data.assistant.content,'Hello there');
});
