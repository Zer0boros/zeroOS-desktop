// better-chats-1 (3): the phone prompt window adapter (server/phonePromptWindow.ts) and its call site in the
// installed reply provider. Storage is never trimmed; only the prompt the model reads.
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {installedReplyProvider}=await import('./applicationIdentity.js');
const {publishedAccess,PORTLESS}=await import('./personalAccess.fixture.js');
const {loadPersonalAccess}=await import('./personalPreview.js');
const {conservativeTokenCount,windowPhonePrompt,PHONE_HISTORY_BUDGET_TOKENS,PhoneHistoryTooLarge}=await import('./phonePromptWindow.js');
const {PHONE_SUMMARY_RESERVE_TOKENS}=await import('./phoneHistoryWindow.js');
const {PERSONAL_REPLY_LIMITS,PERSONAL_MESSAGE_TOO_LONG}=await import('../shared/contracts/personalReply.js');
type Fixture=Awaited<ReturnType<typeof privateListenerFixture>>;
type Msg={id:string;role:'user'|'assistant';content:string;createdAt:number};
const chat=(n:number,size:number,last='NEWEST QUESTION'):Msg[]=>[...Array.from({length:n},(_,i)=>({id:'m'+i,role:(i%2?'assistant':'user') as Msg['role'],content:`turn ${i} `+'x'.repeat(size),createdAt:i+1})),{id:'question',role:'user',content:last,createdAt:n+1}];
const seed=async(f:Fixture,messages:Msg[])=>{
 await f.enroll();const r=await f.request('POST','/conversations/create',{version:1,operationId:'window',access:'user',expectedRevision:0,experience:'zeroos',projectId:null},{},true);assert.equal(r.status,200,r.text);
 const id=r.value.data.conversationId,w=(await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;
 w.conversations[0].messages=messages;
 const saved=await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:id,expectedRevision:1},{},true);assert.equal(saved.status,200,saved.text);return id;
};
const reply={ok:true as const,text:'WINDOWED REPLY',model:'synthetic',runtime:'mlx-lm' as const,mode:'chat' as const,thinkingHidden:false,completionReason:'eos' as const};
async function installed(t:test.TestContext){const p=await publishedAccess(t,PORTLESS,true);const a=loadPersonalAccess(p.binding,p.release)!;assert.equal(a.kind,'access');return {p,a};}
const noKnowledge=async(t:test.TestContext)=>{const sk=await import('./sharedKnowledge.js'),real=sk.sharedKnowledgeDeps.retrieve;sk.sharedKnowledgeDeps.retrieve=async()=>({sources:[]});t.after(()=>{sk.sharedKnowledgeDeps.retrieve=real;});return sk;};

test('W1 conservative counter: ASCII 1/3, CJK/Hangul/kana 1.5, emoji 3 per char, plus 8 per message',()=>{
 assert.equal(conservativeTokenCount(''),8);assert.equal(conservativeTokenCount('a'.repeat(300)),108);
 assert.equal(conservativeTokenCount('日本語'),13);assert.equal(conservativeTokenCount('한국어'),13);assert.equal(conservativeTokenCount('ひらがなカタカナ'),20);
 assert.equal(conservativeTokenCount('😀😀'),14);assert.equal(conservativeTokenCount('é'),9);
 assert.ok(conservativeTokenCount('word '.repeat(1000))>=5000/4,'never under the 4-chars-per-token estimate');
});
test('W2 a chat that fits is sent unchanged; a long chat keeps the newest turns, the newest message, and a summary within 16k',()=>{
 const small=chat(4,100),w=windowPhonePrompt(small,[small.at(-1)!.content]);
 assert.equal(w.trimmed,false);assert.deepEqual(w.messages,small.map(m=>({role:m.role,content:m.content})));
 const big=chat(200,1200),b=windowPhonePrompt(big,[big.at(-1)!.content]);
 assert.equal(b.trimmed,true);assert.ok(b.droppedCount>0);assert.equal(b.messages.at(-1)!.content,'NEWEST QUESTION');
 assert.ok(b.usedTokens<=PHONE_HISTORY_BUDGET_TOKENS);assert.equal(b.summaryIncluded,true,'Option B summary of the dropped turns');
 assert.ok(b.messages.reduce((n,m)=>n+m.content.length,0)<PERSONAL_REPLY_LIMITS.maxInputChars,'the 200k-character check sees the trimmed window');
 assert.equal(PHONE_SUMMARY_RESERVE_TOKENS,1500);
});
test('W3 an oversized Recall/Knowledge newest turn falls back (Recall dropped, then Knowledge) before refusing',()=>{
 const base=chat(6,100),bare=base.at(-1)!.content,knowledge='K'.repeat(30000)+bare,recall='R'.repeat(90000)+knowledge;
 assert.equal(windowPhonePrompt(base,[recall,knowledge,bare]).candidate,1,'Recall dropped');
 assert.equal(windowPhonePrompt(base,['R'.repeat(90000)+bare,'K'.repeat(90000)+bare,bare]).candidate,2,'both dropped');
 assert.throws(()=>windowPhonePrompt(chat(2,10,'Q'.repeat(60000)),['Q'.repeat(60000)]),PhoneHistoryTooLarge);
});
test('W4 installed provider: the model receives the trimmed window; storage keeps every message; the reply is saved',async t=>{
 await noKnowledge(t);let seen:{role:string;content:string}[]=[];
 const {p,a}=await installed(t),f=await privateListenerFixture(t,{},installedReplyProvider(p.binding,a,(async(m:typeof seen)=>{seen=m;return reply;}) as never)),messages=chat(120,1500),id=await seed(f,messages);
 const r=await f.request('POST','/chat',{requestId:'window_long',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(r.status,200,r.text);assert.equal(r.value.data.status,'completed');
 assert.ok(seen.length<messages.length,'older turns are not in the prompt');assert.equal(seen.at(-1)!.content,'NEWEST QUESTION');
 assert.ok(seen.reduce((n,m)=>n+conservativeTokenCount(m.content),0)<=PHONE_HISTORY_BUDGET_TOKENS);
 assert.match(seen[0].content,/DERIVED CONVERSATION COMPACTION/,'the dropped turns are summarized, not model-written');
 const stored=JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8')).conversations[0].messages;
 assert.equal(stored.length,messages.length+1,'storage is untouched and the reply is appended');
});
test('W5 installed provider: a newest message over the window is refused PERSONAL_MESSAGE_TOO_LONG; nothing is generated or saved',async t=>{
 await noKnowledge(t);let calls=0;
 const {p,a}=await installed(t),f=await privateListenerFixture(t,{},installedReplyProvider(p.binding,a,(async()=>{calls++;return reply;}) as never)),id=await seed(f,chat(2,10,'Q '.repeat(40000)));
 const r=await f.request('POST','/chat',{requestId:'window_too_long',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(r.value.data.status,'failed',r.text);assert.equal(r.value.data.result.code,'PERSONAL_MESSAGE_TOO_LONG');assert.equal(r.value.data.message,PERSONAL_MESSAGE_TOO_LONG);
 assert.equal(calls,0,'no model call');
});
test('W6 installed provider: oversized Knowledge text is dropped rather than refusing the message',async t=>{
 const sk=await import('./sharedKnowledge.js'),real=sk.sharedKnowledgeDeps.retrieve;sk.sharedKnowledgeDeps.retrieve=async()=>({sources:[{name:'Big.md',path:'Big.md',sourceId:'s1',excerpt:'E'.repeat(60000)}]});t.after(()=>{sk.sharedKnowledgeDeps.retrieve=real;});
 let seen:{role:string;content:string}[]=[];
 const {p,a}=await installed(t),f=await privateListenerFixture(t,{},installedReplyProvider(p.binding,a,(async(m:typeof seen)=>{seen=m;return reply;}) as never)),id=await seed(f,chat(2,10));
 const r=await f.request('POST','/chat',{requestId:'window_knowledge',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(r.value.data.status,'completed',r.text);assert.equal(seen.at(-1)!.content,'NEWEST QUESTION','Knowledge dropped to fit');
});
