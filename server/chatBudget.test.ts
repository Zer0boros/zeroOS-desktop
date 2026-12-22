import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { assembleActiveContext, createContinuationPacket } from './context.js';
import { captureRequestClockSnapshot } from './requestGrounding.js';
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-budget-'));
test.after(() => fs.rm(root, {recursive:true, force:true}));
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
let capacity: number | undefined = 10000;
let count: unknown = 1;
let fail = false;
let generated: Array<Array<{role: string; content: string}>> = [];
let counted: Array<Array<{role: string; content: string}>> = [];
let evidence = 'Knowledge evidence';
let recall = false;
let continuation: ReturnType<typeof createContinuationPacket> | undefined;
stub('modelProvider', {localMlxProvider: {
 status: () => ({loaded:true,model:'synthetic',reasoningAvailable:true,contextWindowTokens:capacity}),
 countTokens: async (messages: Array<{role:string;content:string}>) => {
  counted.push(structuredClone(messages));
  if (fail) throw Error('synthetic counter failure');
  return {promptTokens: count};
 },
 chat: async (messages: Array<{role:string;content:string}>, _max: number, _mode: string, _thinking: number, requireAdmission: boolean) => { assert.equal(requireAdmission,true); generated.push(structuredClone(messages)); return {ok:true,text:'synthetic',model:'synthetic',runtime:'synthetic'}; },
}});
stub('supervisor', {canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}});
stub('knowledge', {resolveExplicitSources: async () => { throw new Error('Unexpected explicit Library resolution'); }, retrieve:async()=>({context:evidence,sources:[]})});
stub('continuity', {recordModelSeen:async()=>{}});
stub('assets', {assets:{}});
stub('config', {configFilePath:()=>path.join(root,'config.json'),readConfig:async()=>({dataRoot:root,layoutVersion:1})});
stub('conversations', {createConversationOwner:()=>assert.fail('Unexpected personal workspace access'),parseConversationAccess:()=> 'user',servingConversations:async()=>({conversations:[{id:'current',continuation}]})});
stub('conversationRecall', {
 declinesSavedMemory:()=>false, declinesHistory:()=>false, isExplicitRecallRequest:()=>recall,
 search:async()=>({results:recall?[{conversationId:'previous',sourceMessageIds:['fact'],matchedMessageId:'fact',access:'user'}]:[]}),
 fetchPassages:()=>({passages:recall?[{conversationId:'previous',messageId:'fact',access:'user'}]:[]}),
 recallContextFor:(passages:unknown[])=>({passages,context:passages.length?'Conversation Recall evidence':''}),
 canonicalRecallResults:(search:unknown)=>search, isDeterministicRecallMiss:()=>false,
});
const memory = await import('./memory.js');
// Budget composition is exercised beneath the separately tested ownership route.
const {generate:handle} = await import('./routes/aiRuntime.js');
const canonicalContext = Object.freeze({ clockSnapshot: captureRequestClockSnapshot({
 now: () => new Date('2026-09-19T12:34:56.789Z'), resolveTimeZone: () => 'UTC',
}) });
const messages = [{id:'owner',role:'user',content:'newest owner request'}];
async function request(reasoning=false, text=messages[0].content) {
 const sent: Array<{status:number;body:unknown}> = [];
 await handle({req:{method:'POST'} as IncomingMessage,res:{} as ServerResponse,
 url:new URL(`http://synthetic/ai-runtime/${reasoning?'reason':'chat'}`),sessionSecret:'synthetic',streamUpload:async()=>0,
 readJson:async()=>({messages:[{...messages[0],content:text}],maxTokens:100,thinkingBudget:32,conversationId:'current'}),
 sendJson:(_res,status,body)=>sent.push({status,body})},undefined,canonicalContext);
 return sent;
}
test.beforeEach(()=>{capacity=10000;count=1;fail=false;generated=[];counted=[];recall=false;evidence='Knowledge evidence';continuation=undefined;delete process.env.ZEROOS_CONTEXT_WINDOW_TOKENS;});
test('valid exact zero reaches Chat with original owner input',async()=>{count=0;assert.equal((await request())[0].status,200);assert.equal(generated.length,1);assert.deepEqual(generated[0].at(-1),{role:'user',content:messages[0].content});});
for(const invalid of [undefined,null,NaN,Infinity,-1,{},'0',0.5]) test(`malformed count ${String(invalid)} never invokes Chat`,async()=>{count=invalid;await assert.rejects(request(),/count.*malformed/);assert.equal(generated.length,0);});
test('failed counter refuses a long input without estimation or generation',async()=>{fail=true;await assert.rejects(request(false,'long '.repeat(10000)),/counting failed/);assert.equal(generated.length,0);});
test('known unusable window refuses before generation',async()=>{capacity=99;await assert.rejects(request(),/capacity.*unusable/);assert.equal(generated.length,0);});
test('exact fit includes one output reservation; one extra token denies',async()=>{capacity=110;count=10;assert.equal((await request())[0].status,200);assert.equal(generated.length,1);generated=[];count=11;assert.equal((await request())[0].status,413);assert.equal(generated.length,0);});
test('unknown capacity refuses; explicit existing configuration bounds admission',async()=>{capacity=undefined;await assert.rejects(request(),/capacity is unknown/);assert.equal(generated.length,0);process.env.ZEROOS_CONTEXT_WINDOW_TOKENS='110';count=11;assert.equal((await request())[0].status,413);assert.equal(generated.length,0);count=10;assert.equal((await request())[0].status,200);});
test('normal Reasoning reserves its private pass output once',async()=>{capacity=40;count=8;assert.equal((await request(true))[0].status,200);assert.equal(generated.length,1);generated=[];count=9;assert.equal((await request(true))[0].status,413);assert.equal(generated.length,0);});
test('actual Chat composition counts Memory Knowledge Recall and continuation together',async()=>{
 await memory.createMemory({title:'R18 Memory',body:'Memory evidence',kind:'fact',scope:'personal'});
 evidence='Knowledge evidence '.repeat(100);recall=true;
 continuation=createContinuationPacket({id:'old',title:'old',messages:[{id:'old-owner',role:'user',content:'previous goal'}]},1);
 count=10001;const query='Memory evidence newest owner request';const sent=await request(false,query);assert.equal(sent[0].status,413);assert.equal(generated.length,0);
 const system=counted[0][0].content;
 for(const text of ['Knowledge evidence','Conversation Recall evidence','END ACTIVE DURABLE MEMORY EVIDENCE','DERIVED CONVERSATION CONTINUATION','old-owner']) assert.ok(system.includes(text),text);
 assert.equal(counted[0].at(-1)?.content,query);
});
test('newest owner turn cannot be removed even when followed by assistant text',async()=>{
 const input=[{id:'old',role:'user' as const,content:'old'}, {id:'latest',role:'user' as const,content:'X'.repeat(20000)}, {id:'reply',role:'assistant' as const,content:'short'}];
 let calls=0;await assert.rejects(async()=>{const a=await assembleActiveContext({baseSystemContext:'system',messages:input,mode:'chat',maxTokens:100,runtime:{model:'synthetic',contextWindowTokens:1000},countTokens:async m=>m.reduce((n,x)=>n+x.content.length,0)});calls++;return a;},/too large/);assert.equal(calls,0);assert.equal(input[1].content.length,20000);
});

test('no counter is an unavailable admission, not an estimate', async()=>{
 let generation=0;
 await assert.rejects(async()=>{await assembleActiveContext({baseSystemContext:'system',messages:[],mode:'chat',maxTokens:10,runtime:{model:'synthetic',contextWindowTokens:10000}});generation++;},/counting is unavailable/);
 assert.equal(generation,0);
});
test('known zero capacity is not replaced by configured capacity',async()=>{
 capacity=0;process.env.ZEROOS_CONTEXT_WINDOW_TOKENS='100000';await assert.rejects(request(),/unusable/);assert.equal(generated.length,0);
});
