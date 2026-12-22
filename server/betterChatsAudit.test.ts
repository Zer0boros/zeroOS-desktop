// better-chats-1 audit fixes (BackendAuditor, AUDIT-BETTER-CHATS-1-9f757ea): S-1 (a poll racing the run's own save never
// fails on the word count) and N-4 (Recall is sized against the 16k-token window that is sent, R23 keeps it on).
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {installedReplyProvider}=await import('./applicationIdentity.js');
const {publishedAccess,PORTLESS}=await import('./personalAccess.fixture.js');
const {loadPersonalAccess}=await import('./personalPreview.js');
type Fixture=Awaited<ReturnType<typeof privateListenerFixture>>;
type Msg={id:string;role:'user'|'assistant';content:string;createdAt:number};
const WORDS=['wordCount','wordLimit','wordWarnAt','limitState'];
async function create(f:Fixture,operationId:string){const w=(await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;
 const r=await f.request('POST','/conversations/create',{version:1,operationId,access:'user',expectedRevision:w.revision,experience:'zeroos',projectId:null},{},true);assert.equal(r.status,200,r.text);return r.value.data.conversationId as string;}
async function seed(f:Fixture,chats:Msg[][]){
 await f.enroll();const ids:string[]=[];for(const [i] of chats.entries())ids.push(await create(f,'audit'+i));
 const w=(await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;
 for(const [i,id] of ids.entries())w.conversations.find((c:{id:string})=>c.id===id).messages=chats[i];
 const saved=await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:ids.at(-1),expectedRevision:w.revision},{},true);assert.equal(saved.status,200,saved.text);return ids;
}
const q=(content:string,n=0):Msg=>({id:'question',role:'user',content,createdAt:n+1});

test('S-1 a poll while the run publishes (its own save in flight, storage unreadable) answers 200 from memory, never 403',async t=>{
 let release!:()=>void,paused!:()=>void,armed=true;const gate=new Promise<void>(r=>release=r),atRename=new Promise<void>(r=>paused=r);armed=false;
 const rename=fs.rename.bind(fs),open=fs.open.bind(fs);let blockReads=false;
 t.mock.method(fs,'rename',async(...a:Parameters<typeof fs.rename>)=>{if(armed&&String(a[1]).endsWith('/conversations/user.json')){armed=false;paused();await gate;}return rename(...a);});
 t.mock.method(fs,'open',async(...a:Parameters<typeof fs.open>)=>{if(blockReads&&String(a[0]).endsWith('/conversations/user.json'))throw Object.assign(Error('SYNTHETIC concurrent write'),{code:'EBUSY'});return open(...a);});
 const f=await privateListenerFixture(t,{},async()=>({ok:true,text:'SAVED ANSWER',completionReason:'eos'}));const [id]=await seed(f,[[q('one two three')]]);
 armed=true;const post=f.request('POST','/chat',{requestId:'s1_race',conversationId:id,userMessageId:'question'},{},true);
 await atRename;blockReads=true;
 let poll;try{poll=await f.request('GET','/chat/requests?requestId=s1_race',{}, {},true);}finally{blockReads=false;}
 assert.equal(poll.status,200,'a readable request is never a 403 because of the word count: '+poll.text);assert.equal(poll.value.data.status,'running');
 assert.equal(poll.value.data.wordCount,3,'counts come from the reservation, in memory');
 release();const done=await post;assert.equal(done.status,200,done.text);assert.equal(done.value.data.status,'completed');assert.equal(done.value.data.wordCount,5,'recounted at publish: question + reply');
 const after=await f.request('GET','/chat/requests?requestId=s1_race',{}, {},true);assert.equal(after.status,200);assert.equal(after.value.data.assistant.content,'SAVED ANSWER');assert.equal(after.value.data.wordCount,5);
});
test('S-1 a request refused before its reservation omits the word fields instead of failing',async t=>{
 const f=await privateListenerFixture(t,{},async()=>({ok:true,text:'X',completionReason:'eos'}));const [id]=await seed(f,[[q('hi')]]);
 const r=await f.request('POST','/chat',{requestId:'s1_bad_turn',conversationId:id,userMessageId:'not_the_last'},{},true);
 const poll=await f.request('GET','/chat/requests?requestId=s1_bad_turn',{}, {},true);
 if(poll.status===200)assert.ok(WORDS.every(k=>!(k in poll.value.data)),'no counts without a reservation');
 assert.notEqual(r.status,403);
});

async function installed(t:test.TestContext){const p=await publishedAccess(t,PORTLESS,true);const a=loadPersonalAccess(p.binding,p.release)!;assert.equal(a.kind,'access');return {p,a};}
const reply={ok:true as const,text:'RECALL REPLY',model:'synthetic',runtime:'mlx-lm' as const,mode:'chat' as const,thinkingHidden:false,completionReason:'eos' as const};
const noKnowledge=async(t:test.TestContext)=>{const sk=await import('./sharedKnowledge.js'),real=sk.sharedKnowledgeDeps.retrieve;sk.sharedKnowledgeDeps.retrieve=async()=>({sources:[]});t.after(()=>{sk.sharedKnowledgeDeps.retrieve=real;});};
const older:Msg[]=[{id:'o1',role:'user',content:'Remember: the zebrafinch launch code is TUESDAY-4417.',createdAt:1},{id:'o2',role:'assistant',content:'Noted, the zebrafinch launch code is TUESDAY-4417.',createdAt:2}];
const longChat=(n:number,size:number,question:string):Msg[]=>[...Array.from({length:n},(_,i)=>({id:'m'+i,role:(i%2?'assistant':'user') as Msg['role'],content:`turn ${i} `+'lorem ipsum '.repeat(size),createdAt:i+10})),q(question,n+10)];

// BGE reproduced Recall dropping at 233k and 576k characters (INTERIM-better-chats-1-9f757ea-BGE); both sizes are pinned.
for(const [label,n,size,min,max] of [['233k',130,149,233000,234500],['576k',319,150,576000,577500]] as const)test(`N-4 a ${label}-character chat still gets Recall context (sized against the window that is sent)`,async t=>{
 await noKnowledge(t);let seen:{role:string;content:string}[]=[];
 const {p,a}=await installed(t),f=await privateListenerFixture(t,{},installedReplyProvider(p.binding,a,(async(m:typeof seen)=>{seen=m;return reply;}) as never));
 const chat=longChat(n,size,'What is the zebrafinch launch code?'),chars=chat.reduce((x,m)=>x+m.content.length,0);assert.ok(chars>=min&&chars<=max,`${label}: ${chars} characters`);
 const [,id]=await seed(f,[older,chat]);
 const r=await f.request('POST','/chat',{requestId:'n4_long',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(r.status,200,r.text);assert.equal(r.value.data.status,'completed',r.text);
 assert.ok(seen.length<chat.length,'the prompt is the trimmed window');
 // server-fix-1120: Recall rides in its own leading system block (optional background); the user's turn is the raw text.
 assert.equal(seen[0].role,'system');assert.match(seen[0].content,/TUESDAY-4417/,'Recall is on for the long chat');
 assert.equal(seen.at(-1)!.content,'What is the zebrafinch launch code?');
});
test('N-4 when the newest turn plus Recall cannot fit 16k tokens, Recall is dropped (the reply still runs); a bare turn over the window is refused',async t=>{
 await noKnowledge(t);let seen:{role:string;content:string}[]=[],calls=0;
 const {p,a}=await installed(t),f=await privateListenerFixture(t,{},installedReplyProvider(p.binding,a,(async(m:typeof seen)=>{calls++;seen=m;return reply;}) as never));
 const big='zebrafinch launch code? '+'x'.repeat(47900);
 const [,id,tooBig]=await seed(f,[older,longChat(2,5,big),longChat(2,5,'zebrafinch '+'y'.repeat(49000))]);
 const r=await f.request('POST','/chat',{requestId:'n4_drop',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(r.value.data.status,'completed',r.text);assert.equal(seen.at(-1)!.content,big,'Recall dropped to fit, the question kept whole');
 // Code Reviewer N1 (434b331): the last turn is always raw now, so check the drop itself (no Recall block, no fact anywhere).
 assert.ok(seen[0].role!=='system'&&!seen.some(m=>/TUESDAY-4417/.test(m.content)),'Recall dropped');
 const refused=await f.request('POST','/chat',{requestId:'n4_refuse',conversationId:tooBig,userMessageId:'question'},{},true);
 assert.equal(refused.value.data.result.code,'PERSONAL_MESSAGE_TOO_LONG',refused.text);assert.equal(calls,1,'no model call for the refused turn');
});
