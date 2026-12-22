// better-chats-1 (4), Owner's decision t705u: per-chat word limit (200,000; warning from 180,000).
import test,{mock} from 'node:test';import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {countWords,chatLimitState,chatWordInfo,CHAT_WORD_LIMIT,CHAT_WORD_WARN}=await import('../shared/contracts/chatWordLimit.js');
type Fixture=Awaited<ReturnType<typeof privateListenerFixture>>;
const KEYS=['wordCount','wordLimit','wordWarnAt','limitState'];
const fields=(v:Record<string,unknown>)=>KEYS.every(k=>k in v);
/** `words` CJK words in messages of at most 50,000 characters, then a one-word question. */
const history=(words:number)=>{const out:{id:string;role:'user'|'assistant';content:string;createdAt:number}[]=[];let left=words,i=0;
 while(left>0){const n=Math.min(left,50000);out.push({id:'h'+i,role:i%2?'assistant':'user',content:'日'.repeat(n),createdAt:i+1});left-=n;i++;}
 return [...out,{id:'question',role:'user' as const,content:'question',createdAt:i+2}];};
const seed=async(f:Fixture,messages:ReturnType<typeof history>)=>{
 await f.enroll();const r=await f.request('POST','/conversations/create',{version:1,operationId:'words',access:'user',expectedRevision:0,experience:'zeroos',projectId:null},{},true);assert.equal(r.status,200,r.text);
 const id=r.value.data.conversationId,w=(await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;
 w.conversations[0].messages=messages;
 const saved=await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:id,expectedRevision:1},{},true);assert.equal(saved.status,200,saved.text);return id;
};
const reply=async()=>({ok:true as const,text:'ANSWER',completionReason:'eos' as const});

test('L1 countWords: whitespace runs, each CJK/Hangul/kana character a word',()=>{
 assert.equal(countWords(''),0);assert.equal(countWords('   \n\t '),0);assert.equal(countWords('hello world'),2);assert.equal(countWords('  a  b\n c '),3);
 assert.equal(countWords('日本語'),3);assert.equal(countWords('hello世界'),3);assert.equal(countWords('世界hello世界'),5);
 assert.equal(countWords('한국어 문장'),5);assert.equal(countWords('ひらがな カタカナ'),8);assert.equal(countWords('ﾊﾝｶｸ'),4);
 assert.equal(countWords('don\'t stop—now'),2);assert.equal(countWords('😀 😀'),2);assert.equal(countWords('𠀀𠀁'),2,'CJK Extension B');
 assert.equal(countWords('café naïve'),2);
});
test('L2 boundaries: ok below 180,000, warn from 180,000, reached at 200,000',()=>{
 assert.equal(CHAT_WORD_LIMIT,200000);assert.equal(CHAT_WORD_WARN,180000);
 assert.equal(chatLimitState(0),'ok');assert.equal(chatLimitState(179999),'ok');assert.equal(chatLimitState(180000),'warn');
 assert.equal(chatLimitState(199999),'warn');assert.equal(chatLimitState(200000),'reached');assert.equal(chatLimitState(250000),'reached');
 assert.deepEqual(chatWordInfo([{content:'one two'},{content:'三'},{content:undefined}]),{wordCount:3,wordLimit:200000,wordWarnAt:180000,limitState:'ok'});
});
test('L3 GET /conversations, POST /chat and GET /chat/requests carry wordCount, wordLimit, wordWarnAt, limitState',async t=>{
 const f=await privateListenerFixture(t,{},reply),id=await seed(f,history(10));
 const list=await f.request('GET','/conversations?access=user',{}, {},true);assert.equal(list.status,200);
 assert.deepEqual(list.value.data.chatWords[id],{wordCount:11,wordLimit:200000,wordWarnAt:180000,limitState:'ok'});
 assert.equal('chatWords' in list.value.data.workspace,false,'the workspace itself is unchanged');
 const post=await f.request('POST','/chat',{requestId:'words_post',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(post.status,200,post.text);assert.ok(fields(post.value.data));assert.equal(post.value.data.wordCount,12,'includes the saved reply');
 const read=await f.request('GET','/chat/requests?requestId=words_post',{}, {},true);assert.equal(read.status,200);assert.ok(fields(read.value.data));assert.equal(read.value.data.limitState,'ok');
});
test('L4 at 200,000 words a new POST /chat is refused 422 CHAT_LIMIT_REACHED with no model call; the resend gets the same',async t=>{
 let calls=0;const f=await privateListenerFixture(t,{},async()=>{calls++;return reply();}),id=await seed(f,history(199999));
 assert.equal((await f.request('GET','/conversations?access=user',{}, {},true)).value.data.chatWords[id].limitState,'reached');
 const r=await f.request('POST','/chat',{requestId:'words_full',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(r.status,422,r.text);assert.equal(r.value.error.code,'CHAT_LIMIT_REACHED');assert.equal(r.value.error.wordCount,200000);assert.equal(r.value.error.limitState,'reached');
 const again=await f.request('POST','/chat',{requestId:'words_full',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(again.status,422);assert.equal(calls,0,'no generation');
});
test('L5 one word under: answered (warn); the reply reaches the limit; an idempotent resend returns the stored result',async t=>{
 let calls=0;const f=await privateListenerFixture(t,{},async()=>{calls++;return reply();}),id=await seed(f,history(199998));
 const r=await f.request('POST','/chat',{requestId:'words_edge',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(r.status,200,r.text);assert.equal(r.value.data.status,'completed');assert.equal(r.value.data.wordCount,200000);assert.equal(r.value.data.limitState,'reached');
 const again=await f.request('POST','/chat',{requestId:'words_edge',conversationId:id,userMessageId:'question'},{},true);
 assert.equal(again.status,200,again.text);assert.equal(again.value.data.status,'completed');assert.equal(again.value.data.assistant.content,'ANSWER');assert.equal(calls,1);
});
