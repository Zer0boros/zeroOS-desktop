// server-fix-1120 (Owner via Coordinator, 20 Nov 2026 17:40 CET): robotic phone chat. Recall (R23: ON by default)
// is sent as its own optional-background system block; the user's turn is exactly the user's text; a repeated greeting
// or the model's own earlier reply no longer hijacks the prompt; a real recall question keeps the strict passages mode.
// Real phone routes and the installed provider; the model is a fake that records the exact messages. No inference runs.
import test,{mock} from 'node:test';import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const recall=await import('./conversationRecall.js');
let searches=0;
mock.module('./conversationRecall.js',{namedExports:{...recall,search:(...args:Parameters<typeof recall.search>)=>{
 searches++;return recall.search(...args);
}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {installedReplyProvider}=await import('./applicationIdentity.js');
const {publishedAccess,PORTLESS}=await import('./personalAccess.fixture.js');
const {loadPersonalAccess}=await import('./personalPreview.js');
const {PersonalReplyFailure,PERSONAL_FAILURE_COPY}=await import('../shared/contracts/personalReply.js');
type Fixture=Awaited<ReturnType<typeof privateListenerFixture>>;
type Msg={id:string;role:'user'|'assistant';content:string;createdAt:number};
type Seen={role:string;content:string}[];
async function create(f:Fixture,operationId:string){const w=(await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;
 const r=await f.request('POST','/conversations/create',{version:1,operationId,access:'user',expectedRevision:w.revision,experience:'zeroos',projectId:null},{},true);assert.equal(r.status,200,r.text);return r.value.data.conversationId as string;}
async function seed(f:Fixture,chats:Msg[][]){
 await f.enroll();const ids:string[]=[];for(const [i] of chats.entries())ids.push(await create(f,'bg'+i));
 const w=(await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;
 for(const [i,id] of ids.entries())w.conversations.find((c:{id:string})=>c.id===id).messages=chats[i];
 const saved=await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:ids.at(-1),expectedRevision:w.revision},{},true);assert.equal(saved.status,200,saved.text);return ids;
}
const q=(content:string):Msg=>({id:'question',role:'user',content,createdAt:100});
const m=(id:string,role:Msg['role'],content:string,createdAt:number):Msg=>({id,role,content,createdAt});
const reply={ok:true as const,text:'NATURAL REPLY',model:'synthetic',runtime:'mlx-lm' as const,mode:'chat' as const,thinkingHidden:false,completionReason:'eos' as const};
const noKnowledge=async(t:test.TestContext)=>{const sk=await import('./sharedKnowledge.js'),real=sk.sharedKnowledgeDeps.retrieve;sk.sharedKnowledgeDeps.retrieve=async()=>({sources:[]});t.after(()=>{sk.sharedKnowledgeDeps.retrieve=real;});};
type PersonalTextFake=(messages:Seen,signal:AbortSignal,check:()=>void,starting:unknown,preview?:(v:{sequence:number;text:string})=>void)=>Promise<unknown>;
async function phone(t:test.TestContext,chats:Msg[][],question:string,model:PersonalTextFake=async()=>reply){
 await noKnowledge(t);const seen:Seen[]=[];
 const p=await publishedAccess(t,PORTLESS,true),a=loadPersonalAccess(p.binding,p.release)!;assert.equal(a.kind,'access');
 const f=await privateListenerFixture(t,{},installedReplyProvider(p.binding,a,(async(messages:Seen,...rest:Parameters<PersonalTextFake> extends [unknown,...infer R]?R:never)=>{seen.push(messages.map(x=>({role:x.role,content:x.content})));return model(messages,...rest);}) as never));
 const ids=await seed(f,[...chats,[q(question)]]);
 const r=await f.request('POST','/chat',{requestId:'bg_'+seen.length+Math.random().toString(36).slice(2),conversationId:ids.at(-1),userMessageId:'question'},{},true);
 assert.equal(r.status,200,r.text);return {r:r.value.data,seen};
}
const ANSWER_ONLY=/answer[^.]*only from|only from these|Grounding rules|Current question and approved context/i;
const userTurnIsRaw=(s:Seen,question:string)=>{assert.equal(s.at(-1)!.role,'user');assert.equal(s.at(-1)!.content,question,'the user turn is exactly the user text');
 assert.ok(s.slice(1).every(x=>x.role!=='system'),'at most one system block, and only first');};

test('R23: Recall is ON by default on the phone and sits in a separate background block with no "answer only" rule',async t=>{
 const {r,seen:[s]}=await phone(t,[[m('o1','user','Remember: the zebrafinch launch code is TUESDAY-4417.',1),m('o2','assistant','Noted.',2)]],'What is the zebrafinch launch code?');
 assert.equal(r.status,'completed',JSON.stringify(r));
 assert.equal(s[0].role,'system','Recall is its own leading system message');
 assert.match(s[0].content,/^OPTIONAL BACKGROUND FROM EARLIER CHATS/);assert.match(s[0].content,/TUESDAY-4417/);
 assert.match(s[0].content,/use them only if they are relevant/i);assert.doesNotMatch(s[0].content,ANSWER_ONLY);
 assert.match(s[0].content,/role: assistant \(your own earlier reply; not something the user said\)/,'assistant lines are clearly marked');
 userTurnIsRaw(s,'What is the zebrafinch launch code?');
});
test('"Sup homie" style: a prior chat with the same words no longer hijacks the reply prompt',async t=>{
 const {r,seen:[s]}=await phone(t,[
  [m('a1','user','Sup homie',1),m('a2','assistant','The provided conversation recall does not contain anything about that.',2)],
  [m('b1','user','sup homie!',3),m('b2','assistant','Hey! What can I do for you?',4)]],'Sup homie');
 assert.equal(r.status,'completed');assert.ok(s.every(x=>x.role!=='system'),'no Recall block for a repeated greeting');
 assert.deepEqual(s,[{role:'user',content:'Sup homie'}]);
});
test('the model\'s own earlier replies matched by shared words are not injected as Recall (difftest P7)',async t=>{
 const {seen:[s]}=await phone(t,[[m('h1','user','Tell me about home heating.',1),m('h2','assistant','A heat pump moves heat from outside air into a house in winter.',2)]],
  'Explain in about 300 words how a heat pump heats a house in winter.');
 assert.ok(s.every(x=>x.role!=='system'),'an assistant-only match is not background');
 userTurnIsRaw(s,'Explain in about 300 words how a heat pump heats a house in winter.');
});
test('a real recall question keeps the strict passages mode (still a separate block, user turn raw)',async t=>{
 const question='What did I say about the zebrafinch launch code?';
 const {seen:[s]}=await phone(t,[[m('o1','user','Remember: the zebrafinch launch code is TUESDAY-4417.',1),m('o2','assistant','Noted.',2)]],question);
 assert.equal(s[0].role,'system');assert.match(s[0].content,/^HISTORICAL CONVERSATION EVIDENCE/);
 assert.match(s[0].content,/Answer historical claims only from these supplied passages/);assert.match(s[0].content,/TUESDAY-4417/);
 userTurnIsRaw(s,question);
});
test('phone twin of row 34: plain coding text with identical earlier chats gets no Recall block and a raw user turn',async t=>{
 const {r,seen:[s]}=await phone(t,[[m('c1','user','Write a JavaScript function.',1)],[m('c2','user','Write a JavaScript function.',2)]],'Write a JavaScript function.');
 assert.equal(r.status,'completed');assert.deepEqual(s,[{role:'user',content:'Write a JavaScript function.'}]);
});
test('a phone time-out with Recall attached still keeps the typed text as endedEarly timed-out with the approved line',async t=>{
 const {r,seen:[s]}=await phone(t,[[m('o1','user','Remember: the zebrafinch launch code is TUESDAY-4417.',1)]],'What is the zebrafinch launch code?',
  async(_m,_signal,_check,_starting,preview)=>{assert.ok(preview,'phone replies get the preview sink');preview({sequence:1,text:'Typed so far'});
   throw new Error('wrapped',{cause:new PersonalReplyFailure('PERSONAL_TIMED_OUT')});});
 assert.equal(s[0].role,'system');
 assert.equal(r.status,'failed');assert.equal(r.message,PERSONAL_FAILURE_COPY.PERSONAL_TIMED_OUT);
 assert.equal(r.result.endedEarly,'timed-out');assert.equal(r.assistant.content,'Typed so far');assert.equal(r.assistant.endedEarly,'timed-out');
});
test('unit: background filter and framing; strict text unchanged for real recall questions',()=>{
 const passage=(id:string,role:'user'|'assistant',content:string,conversationId='c')=>({conversationId,conversationTitle:'T',matchedMessageId:id,messages:[{id,role,content,createdAt:1}]});
 assert.equal(recall.recallContextMode('Sup homie'),'background');assert.equal(recall.recallContextMode('What did I say about the budget?'),'strict');
 const kept=recall.backgroundRecallPassages([passage('u1','user','I prefer oat milk.'),passage('a1','assistant','Oat milk is great.'),passage('u2','user','Sup, homie!'),passage('u3','user','I like tea.','current')],'sup homie','current');
 assert.deepEqual(kept,[],'a greeting cannot use an unrelated milk preference');
 const relevant=recall.backgroundRecallPassages([passage('u1','user','I prefer oat milk.'),passage('a1','assistant','Oat milk is great.'),passage('u3','user','I prefer coconut milk.','current')],'What milk do I prefer?','current');
 assert.deepEqual(relevant.map(p=>p.matchedMessageId),['u1']);
 const bg=recall.buildBackgroundRecallContext(relevant);assert.match(bg,/OPTIONAL BACKGROUND FROM EARLIER CHATS/);assert.doesNotMatch(bg,ANSWER_ONLY);
 assert.equal(recall.buildBackgroundRecallContext([]),'');
 const strict=recall.recallContextFor([passage('a1','assistant','Oat milk is great.')],'What did I say about oat milk?');
 assert.equal(strict.mode,'strict');assert.equal(strict.passages.length,1);assert.match(strict.context,/Answer historical claims only from these supplied passages/);
 assert.equal(recall.recallContextFor([passage('a1','assistant','x')],'hello',undefined,true).mode,'strict','an explicit API Recall request stays strict');
});
test('R20 guard: no code path folds Recall into the user turn again (whole server tree, comments excepted)',async()=>{
 const {readdir,readFile}=await import('node:fs/promises');const hits:string[]=[];
 for(const dir of ['.','routes']){for(const f of await readdir(new URL(`./${dir}/`,import.meta.url))){
  if(!f.endsWith('.ts')||f.endsWith('.test.ts'))continue;const text=await readFile(new URL(`./${dir}/${f}`,import.meta.url),'utf8');
  for(const [i,line] of text.split('\n').entries())if(/Current question and approved context/.test(line)&&!/^\s*(\/\/|\*|\/\*\*)/.test(line))hits.push(`${dir}/${f}:${i+1}`);}}
 assert.deepEqual(hits,[]);
});

test('phone ordinary Chat omits an earlier one-line programming exercise',async t=>{
 const question='Show a Python expression to count an empty list.';
 const {seen:[s]}=await phone(t,[[m('p1','user','Give a Python expression to count an empty list.',1)]],question);
 assert.deepEqual(s,[{role:'user',content:question}]);
});

test('phone checks the full user turn for a history veto before searching',async t=>{
 const prior=[[m('orig','user','The nightjar launch code is MONDAY-4321.',1)]];
 const text='What did I say about the nightjar launch code?'.padEnd(1005);
 searches=0;
 const control=await phone(t,prior,text+' Please answer.');
 assert.ok(searches>0);
 assert.match(control.seen[0][0].content,/MONDAY-4321/);
 searches=0;
 const question=text+' No Recall.';
 const {r,seen:[s]}=await phone(t,prior,question);
 assert.equal(r.status,'completed');
 assert.equal(searches,0);
 userTurnIsRaw(s,question);
 assert.doesNotMatch(JSON.stringify(s),/MONDAY-4321/);
});
