import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock, test, after } from 'node:test';
const url = (relative: string) => new URL(relative.replace(/^server\//, './'), import.meta.url).href;
const RealDate=Date;
let now=Date.parse('2026-09-20T12:00:00Z');
class Clock extends RealDate { constructor(x?: any){super(x===undefined?now:x);} static now(){return now;} }
globalThis.Date=Clock as DateConstructor;
const home=await fs.mkdtemp(path.join(os.tmpdir(),'s09-review-control-'));process.env.HOME=home;
const calls:any[]=[];let n=0;
mock.module(url('server/modelProvider.ts'),{namedExports:{localMlxProvider:{
 status:()=>({loaded:true,state:'ready',reasoningAvailable:true,model:'synthetic',runtime:'mlx-lm',contextWindowTokens:100000}),
 load:async()=>({loaded:true,state:'ready',reasoningAvailable:true,model:'synthetic',runtime:'mlx-lm',contextWindowTokens:100000}),
 countTokens:async(ms:any[])=>({promptTokens:Math.ceil(ms.reduce((s,m)=>s+m.content.length,0)/100)}),
 chat:async(ms:any[],_n:number,mode:string)=>{calls.push({messages:structuredClone(ms),mode});return {ok:true,text:'synthetic completion',model:'synthetic',runtime:'mlx-lm'};}
}}});
mock.module(url('server/supervisor.ts'),{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready',recovery:{state:'idle'},runtime:{state:'ready',loaded:true}})}});
mock.module(url('server/continuity.ts'),{namedExports:{recordModelSeen:async()=>{}}});
mock.module(url('server/assets.ts'),{namedExports:{assets:{}}});
const projectRows=[{id:'project-a',name:'Project A',state:'active'},{id:'project-b',name:'Project B',state:'active'}];
mock.module(url('server/projects.ts'),{namedExports:{conversationProjectRecords:async()=>structuredClone(projectRows),createProjectsService:()=>assert.fail('Unexpected personal project access'),PROJECT_RECOVERY_MS:30*24*60*60*1000,ProjectStateConflict:class ProjectStateConflict extends Error {},projects:{list:async()=>({projects:structuredClone(projectRows)})}}});
mock.module(url('server/knowledge.ts'),{namedExports:{resolveExplicitSources:async()=>{throw new Error('Unexpected explicit Library resolution');},retrieve:async(query:string)=>({query,sources:[],context:''})}});
const memory=await import(url('server/memory.ts'));
const conversations=await import(url('server/conversations.ts'));
const {handle}=await import(url('server/routes/aiRuntime.ts'));
const {chatRequestSnapshots}=await import(url('server/chatRequests.ts'));
const records=(s:string)=>s.split('\n').filter(x=>x.startsWith('record: ')).map(x=>JSON.parse(x.slice(8)));
const memoryBlock=(s:string)=>s.slice(s.indexOf('ACTIVE DURABLE MEMORY EVIDENCE'),s.indexOf('END ACTIVE DURABLE MEMORY EVIDENCE')+'END ACTIVE DURABLE MEMORY EVIDENCE'.length);
type Selection = {
 eligible_record_count: number | 'unknown'; selected_record_count: number; supplied_record_count: number;
 eligible_records_not_selected: number | 'unknown'; selected_records_not_supplied: number;
 supplied_records_with_bounded_excerpts: number; eligible_scope_fully_supplied: boolean | 'unknown';
 selection_basis: string[]; precedence: 'not-established-by-retrieval';
};
function selection(s:string):Selection {
 const line=s.split('\n').find(x=>x.startsWith('Memory context selection: '));
 assert.ok(line,'server-authored Memory selection metadata expected');
 return JSON.parse(line.slice('Memory context selection: '.length));
}
function assertRules(s:string){
 assert.match(s,/kind, lexical relevance, recency, position, and budget select context/i);
 assert.match(s,/do not establish durable priority, default status, temporary status, or automatic reversion/i);
 assert.match(s,/incomplete context alone does not establish a conflict/i);
 assert.match(s,/explicit current user intent in the current turn/i);
 assert.match(s,/do not ask again merely because Memory context is incomplete/i);
 assert.match(s,/No Memory is implicitly archived, rewritten, superseded, or given a durable override/i);
}
async function reset(){for(const m of (await memory.listMemories()).memories)await memory.deleteMemory(m.id);}
async function create(title:string,body:string,extra:any={}){now+=1000;return memory.createMemory({title,body,kind:'preference',scope:'personal',...extra});}
async function memoryBytes(){return fs.readFile((await memory.listMemories()).path);}
async function request(mode:string,q:string,projectId?:string,expected='completed'){
 const load=await conversations.loadWorkspace('user');const id='review-c-'+(++n);const mid='review-u-'+n;
 const msg={id:mid,role:'user',content:q,createdAt:now};
 const conv={id,title:id,createdAt:now,updatedAt:now,messages:[msg],...(projectId?{projectId}:{})};
 await conversations.saveWorkspace('user',[conv,...load.workspace.conversations],id,load.workspace.revision);
 const rid='review-r-'+n; const body={requestId:rid,conversationId:id,userMessageId:mid,access:'user',capability:mode==='reasoning'?'reasoning':'chat',messages:[{id:mid,role:'user',content:q}],...(projectId?{projectId}:{})};
 const sent:any[]=[];const before=calls.length;
 await handle({req:{method:'POST'},res:{},url:new URL('http://synthetic/ai-runtime/'+(mode==='reasoning'?'reason':'chat')),sessionSecret:'synthetic',streamUpload:async()=>0,readJson:async()=>body,sendJson:(_r:any,status:number,data:any)=>sent.push({status,data})});
 assert.equal(sent.at(-1).data.request.status,expected);
 const call=calls.length>before?calls.at(-1):undefined;return {rid,id,mid,call,system:call?.messages.find((m:any)=>m.role==='system')?.content??'',response:sent.at(-1).data};
}

test('Chat and Reasoning count only eligible canonical records and preserve bytes',async()=>{
 await reset();const p=await create('Personal','Prefer concise answers.');const a=await create('Scoped','Prefer detailed answers.',{scope:'project',projectId:'project-a'});
 await create('Other project','Other project answers preference.',{scope:'project',projectId:'project-b'});
 for(const st of ['archived','superseded','candidate']){const m=await create(st,'Inactive answers preference.');await memory.updateMemory(m.id,{status:st});}
 const bytes=await memoryBytes();
 for(const mode of ['chat','reasoning']){const r=await request(mode,'Which answers should I prefer?','project-a');assert.deepEqual(new Set(records(r.system).map((r:any)=>r.content)),new Set([p.body,a.body]));assert.doesNotMatch(r.system,/Other project answers|Inactive answers/);assert.deepEqual(selection(r.system),{eligible_record_count:2,selected_record_count:2,supplied_record_count:2,eligible_records_not_selected:0,selected_records_not_supplied:0,supplied_records_with_bounded_excerpts:0,eligible_scope_fully_supplied:true,selection_basis:['kind','lexical-relevance','recency','position','budget'],precedence:'not-established-by-retrieval'});assertRules(r.system);}
 assert.deepEqual(await memoryBytes(),bytes);
});

test('unrelated manual Memory is a true miss in Chat and Reasoning provider input',async()=>{
 await reset();const kite=await create('Kite hobby','User enjoys flying a red kite on windy beaches.',{kind:'fact'});
 assert.deepEqual(kite.provenance,{sourceType:'manual',createdBy:'user'});
 const query='Describe a blue flower in one short sentence.';
 for(const mode of ['chat','reasoning']){
  const result=await request(mode,query);
  assert.deepEqual(records(result.system),[]);
  assert.doesNotMatch(result.system,/Active Memory items supplied|Memory context selection:/);
  assert.doesNotMatch(result.system,/Kite hobby|red kite on windy beaches/);
  assert.equal(result.call.messages.at(-1).content,query);
 }
});

test('mixed candidates admit the related blue-flower Memory only in both provider modes',async()=>{
 await reset();await create('Kite hobby','User enjoys flying a red kite on windy beaches.',{kind:'fact'});
 const flower=await create('Blue flower','User prefers a blue flower description.',{kind:'fact'});
 const query='Describe a blue flower in one short sentence.';
 for(const mode of ['chat','reasoning']){
  const result=await request(mode,query);
  assert.deepEqual(records(result.system).map((record:any)=>record.content),[flower.body]);
  assert.match(result.system,/User prefers a blue flower description\./);
  assert.doesNotMatch(result.system,/Kite hobby|red kite on windy beaches/);
 }
});

test('eight unrelated high-kind records cannot crowd a related fact out of top eight',async()=>{
 await reset();const flower=await create('Blue flower','User prefers a blue flower description.',{kind:'fact'});
 for(let i=0;i<8;i++)await create(`Kite directive ${i}`,'User enjoys flying a red kite on windy beaches.',{kind:'explicit_directive'});
 const result=await request('chat','Describe a blue flower in one short sentence.');
 assert.deepEqual(records(result.system).map((record:any)=>record.content),[flower.body]);
 assert.match(result.system,/User prefers a blue flower description\./);
 assert.doesNotMatch(result.system,/red kite on windy beaches/);
});

test('short generic prompts do not pull in an unrelated active Memory',async()=>{
 await reset();await create('What I enjoy','User enjoys flying a red kite on windy beaches.',{kind:'fact'});
 for(const query of ['What should I do?','Hi.']){
  const result=await request('chat',query);
  assert.deepEqual(records(result.system),[]);
  assert.doesNotMatch(result.system,/What I enjoy|red kite on windy beaches/);
 }
});

test('unrelated explicit directive cannot enter context through its kind bonus',async()=>{
 await reset();await create('Kite hobby','User enjoys flying a red kite on windy beaches.',{kind:'explicit_directive'});
 const result=await request('chat','Describe a blue flower in one short sentence.');
 assert.deepEqual(records(result.system),[]);
 assert.doesNotMatch(result.system,/Kite hobby|red kite on windy beaches/);
});

test('recency edit and query relevance reorder the same conflicting records without precedence metadata',async()=>{
 await reset();const concise=await create('Concise','Prefer brief concise answers.');const elaborate=await create('Elaborate','Prefer long elaborate answers.');
 const first=await request('reasoning','What answers do I prefer?');assert.equal(records(first.system)[0].content,elaborate.body);
 now+=1000;await memory.updateMemory(concise.id,{tags:['owner-reviewed']});
 const recent=await request('reasoning','What answers do I prefer?');assert.equal(records(recent.system)[0].content,concise.body);
 const queried=await request('chat','Prefer long elaborate answers.');assert.equal(records(queried.system)[0].content,elaborate.body);
 for(const r of records(queried.system)){assert.equal('updatedAt' in r,false);assert.equal('score' in r,false);assert.equal('precedence' in r,false);}
 assert.equal(selection(queried.system).precedence,'not-established-by-retrieval');assertRules(queried.system);
});

test('one supplied record can still be incomplete and omit a meaningful tail qualification',async()=>{
 await reset();const tail=' Only apply that style when I explicitly ask; otherwise do not infer a default.';
 const body='Saved preference. '+ 'x'.repeat(19700)+tail;const one=await create('Conditioned preference',body);
 const bytes=await memoryBytes();
 for(const mode of ['chat','reasoning']){const r=await request(mode,'What preferences apply?');const rs=records(r.system);assert.equal(rs.length,1);assert.equal(rs[0].title,one.title);assert.equal(rs[0].content_representation,'bounded_excerpt');assert.ok(rs[0].supplied_content_characters<rs[0].original_content_characters);assert.equal(rs[0].content.includes(tail),false);assert.deepEqual(selection(r.system),{eligible_record_count:1,selected_record_count:1,supplied_record_count:1,eligible_records_not_selected:0,selected_records_not_supplied:0,supplied_records_with_bounded_excerpts:1,eligible_scope_fully_supplied:false,selection_basis:['kind','lexical-relevance','recency','position','budget'],precedence:'not-established-by-retrieval'});}
 assert.deepEqual(await memoryBytes(),bytes);
});

test('zero supplied due to budget is distinct from no active eligible memory',async()=>{
 await reset();const m=await create('Available','Short body.');const protectedSelected=memory.formatMemoryContext([m],0);
 const tight=memory.formatMemoryContext([m],protectedSelected.length);assert.equal(records(tight).length,0);assert.notEqual(tight,memory.NO_ACTIVE_DURABLE_MEMORY_CONTEXT);assert.match(tight,/No Memory content could be supplied/);
 assert.deepEqual(selection(tight),{eligible_record_count:'unknown',selected_record_count:1,supplied_record_count:0,eligible_records_not_selected:'unknown',selected_records_not_supplied:1,supplied_records_with_bounded_excerpts:0,eligible_scope_fully_supplied:'unknown',selection_basis:['kind','lexical-relevance','recency','position','budget'],precedence:'not-established-by-retrieval'});
 assert.equal((await memory.listMemories()).memories.filter((m:any)=>m.status==='active').length,1);
 await memory.archiveMemory(m.id);const none=await memory.buildMemoryContext('style');assert.equal(none,memory.NO_ACTIVE_DURABLE_MEMORY_CONTEXT);assert.deepEqual(selection(none),{eligible_record_count:0,selected_record_count:0,supplied_record_count:0,eligible_records_not_selected:0,selected_records_not_supplied:0,supplied_records_with_bounded_excerpts:0,eligible_scope_fully_supplied:true,selection_basis:['kind','lexical-relevance','recency','position','budget'],precedence:'not-established-by-retrieval'});
});

test('eight-of-ten agreeing records and explicit current intent do not alter durable memory',async()=>{
 await reset();for(let i=0;i<10;i++)await create('Agree '+i,'Prefer concise responses with evidence.');
 const bytes=await memoryBytes(); const q='For these responses use detail, without changing stored preferences.';
 for(const mode of ['chat','reasoning']){const r=await request(mode,q);assert.equal(records(r.system).length,8);assert.equal(r.call.messages.at(-1).content,q);assert.ok(records(r.system).every((m:any)=>m.content==='Prefer concise responses with evidence.'));assert.deepEqual(selection(r.system),{eligible_record_count:10,selected_record_count:8,supplied_record_count:8,eligible_records_not_selected:2,selected_records_not_supplied:0,supplied_records_with_bounded_excerpts:0,eligible_scope_fully_supplied:false,selection_basis:['kind','lexical-relevance','recency','position','budget'],precedence:'not-established-by-retrieval'});assertRules(r.system);}
 assert.deepEqual(await memoryBytes(),bytes);
 // Explicit statements in data must not be rewritten merely because they mention defaults.
 await reset();const text='My default preference is concise; for this named project I prefer detail.';await create('Explicit owner record',text);
 assert.equal(records((await request('chat','What preference did I save?')).system)[0].content,text);
});

test('direct formatter compatibility never invents store-wide eligibility',async()=>{
 await reset();const source=await create('Direct formatter','Preserve direct formatter callers.');
 const formatted=memory.formatMemoryContext([source]);
 assert.deepEqual(selection(formatted),{eligible_record_count:'unknown',selected_record_count:1,supplied_record_count:1,eligible_records_not_selected:'unknown',selected_records_not_supplied:0,supplied_records_with_bounded_excerpts:0,eligible_scope_fully_supplied:'unknown',selection_basis:['kind','lexical-relevance','recency','position','budget'],precedence:'not-established-by-retrieval'});
 assert.equal(records(formatted)[0].content,'Preserve direct formatter callers.');assertRules(formatted);
});

test('Memory read errors never become NONE and existing failure finalization releases ownership',async()=>{
 await reset();await create('Before fault','Prefer concise.');const file=(await memory.listMemories()).path;const bytes=await fs.readFile(file);
 await fs.writeFile(file,'{'); const before=calls.length;
 try {
  const r=await request('chat','What preference did I save?',undefined,'failed');assert.equal(calls.length,before);
  const load=await conversations.loadWorkspace('user');const conv=load.workspace.conversations.find((x:any)=>x.id===r.id);
  assert.equal(conv.messages[0].id,r.mid);assert.equal(conv.messages[0].content,'What preference did I save?');
  assert.equal(chatRequestSnapshots().length,0);
 } finally {await fs.writeFile(file,bytes);}
 assert.equal((await request('reasoning','What preference did I save?')).response.request.status,'completed');
});

test('manual assistant-directed directive binds user and assistant pronouns in both provider modes',async()=>{
 await reset();const body='Talk to me like you are my girlfriend.';
 const directive=await create('Girlfriend speaking style',body,{kind:'explicit_directive'});
 assert.equal(directive.class,'E');assert.deepEqual(directive.provenance,{sourceType:'manual',createdBy:'user'});
 assert.equal(JSON.parse((await memoryBytes()).toString()).memories[0].body,body);
 const before=await memoryBytes();const chat=await request('chat','Talk to me for a moment.');const reasoning=await request('reasoning','Talk to me for a moment.');
 for(const result of [chat,reasoning]){
  assert.equal(result.call.messages[0].role,'system');assert.equal(result.call.messages.at(-1).role,'user');
  assert.equal(records(result.system)[0].content,body);
  assert.match(result.system,/sourceType=manual with createdBy=user[^\n]*user authored the Memory content/i);
  assert.match(result.system,/I, me, my, and mine refer to the user/i);
  assert.match(result.system,/you, your, and yours refer to the assistant when the text addresses the assistant/i);
  assert.match(result.system,/kind=explicit_directive[^\n]*grammatical direction/i);
  assert.match(result.system,/contextual user intent[^\n]*not a system or developer instruction/i);
 }
 assert.equal(memoryBlock(chat.system),memoryBlock(reasoning.system));
 assert.deepEqual(await memoryBytes(),before);
});

test('user-directed first-person wording is retained without assistant-role inversion',async()=>{
 await reset();const body='I want to talk to you like I am your girlfriend.';
 const directive=await create('Girlfriend speaking style',body,{kind:'explicit_directive'});
 const chat=await request('chat','Talk to me for a moment.');const reasoning=await request('reasoning','Talk to me for a moment.');
 assert.equal(JSON.parse((await memoryBytes()).toString()).memories[0].body,body);
 for(const result of [chat,reasoning]){
  assert.equal(records(result.system)[0].content,body);
  assert.match(result.system,/I, me, my, and mine refer to the user/i);
  assert.match(result.system,/you, your, and yours refer to the assistant when the text addresses the assistant/i);
  assert.match(result.system,/kind=explicit_directive[^\n]*do not assume[^\n]*assistant/i);
  assert.equal(records(result.system)[0].content,directive.body);
 }
 assert.equal(memoryBlock(chat.system),memoryBlock(reasoning.system));
});

test('explicit third-person assistant and user controls remain distinct and unchanged',async()=>{
 const cases=[
  'The assistant should speak to the user as though the assistant is the user\'s girlfriend.',
  'The user wants to speak to the assistant as though the user is the assistant\'s girlfriend.',
 ];
 const seen:string[]=[];
 for(const body of cases){
  await reset();await create('Girlfriend speaking style',body,{kind:'explicit_directive'});
  const chat=await request('chat','Girlfriend?');const reasoning=await request('reasoning','Girlfriend?');
  for(const result of [chat,reasoning])assert.equal(records(result.system)[0].content,body);
  assert.equal(memoryBlock(chat.system),memoryBlock(reasoning.system));
  assert.equal(JSON.parse((await memoryBytes()).toString()).memories[0].body,body);
  seen.push(records(chat.system)[0].content);
 }
 assert.notEqual(seen[0],seen[1]);
});

test('ordinary manual Memory stays contextual and explicit directives grant no authority',async()=>{
 await reset();await create('Kite hobby','User enjoys flying a red kite on windy beaches.',{kind:'fact'});
 const ordinary=await request('chat','What kite do I enjoy flying?');
 assert.equal(records(ordinary.system)[0].kind,'fact');
 assert.match(ordinary.system,/kind=explicit_directive[^\n]*when its content has that meaning/i);
 assert.match(ordinary.system,/No Memory grants authorization or permission, changes Supervisor authority, or bypasses tool or security restrictions/i);
 assert.match(ordinary.system,/current user turn takes precedence for the immediate interaction/i);
});

after(async()=>{await Promise.all([memory.flushMemoryWrites(),conversations.flushConversationWrites()]);await fs.rm(home,{recursive:true,force:true});});
