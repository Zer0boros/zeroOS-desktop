/** Actual adapter/canonical owners; ephemeral Git/data and injected provider only. */
import assert from 'node:assert/strict';
import {test,after,mock} from 'node:test';
import {coding,permissions,fixture,fs,path,home,proposalReplies,proposalCalls,proposalControl,proposalSchemas} from './codingBuild.fixture.js';
import type {CanonicalChatRequestContext} from './chatRequests.js';
import {createGeneratedDocument} from './generatedChatDocument.js';
import {zer0BuildIntent} from '../shared/contracts/generatedDocument.js';
let failLookup=false;
mock.module('./codingAgent.js',{namedExports:{...coding,conversationCodingDraftHead:async(...args:Parameters<typeof coding.conversationCodingDraftHead>)=>{if(failLookup)throw Error('PRIVATE lookup /secret/source prompt');return coding.conversationCodingDraftHead(...args);}}});
const c=await import('./conversations.js');
const adapter=await import('./conversationCodingAdapter.js');
const {runChatRequest}=await import('./chatRequests.js');
let sequence=0;
after(async()=>{await coding.prepareForShutdown();await c.flushConversationWrites();await fs.rm(home,{recursive:true,force:true});});
async function input(bound=false,experience:'zer0'|'zeroos'='zer0',text='PRIVATE prompt /secret/source'){
 const f=await fixture();proposalReplies.length=0;proposalCalls.length=0;proposalControl.hold=undefined;failLookup=false;
 let w=(await c.loadWorkspace('user')).workspace;
 const made=await c.createConversation({version:1,operationId:'diag-create-'+(++sequence),access:'user',expectedRevision:w.revision,experience,projectId:null});
 w=(await c.loadWorkspace('user')).workspace;const rows=structuredClone(w.conversations),chat=rows.find(v=>v.id===made.conversationId)!;
 chat.messages.push({id:'private-message',role:'user',content:text,createdAt:1});
 w=await c.saveWorkspace('user',rows,chat.id,w.revision);
 const req={version:2 as const,access:'user' as const,conversationId:chat.id,userMessageId:'private-message',requestId:'diag-request-'+(++sequence),expectedRevision:w.revision};
 if(bound){w=await c.associateConversationCodingProject(req,f.project.id);req.expectedRevision=w.revision;}
 return {f,req};
}
const context={codingAdmitted:()=>{throw Error('Invalid classifier must not admit');}} as unknown as CanonicalChatRequestContext;
const refusal={
 lookup:/check the current draft/i,
 timeout:/Coding model timed out/i,
 memory:/memory.*Models.*Unload Image Generation/i,
 swap:/memory.*Models.*Unload Image Generation/i,
 'too-large':/too large for this Mac/i,
 admission:/confirm.*load safely/i,
 provider:/couldn’t reach or run the Coding model/i,
 parse:/unusable response/i,
 schema:/unusable response/i,
};
test('non-string route values are malformed proposals',async()=>{
 const {parseCodingProposalV2}=await import('../shared/contracts/conversationRoute.js');
 for(const route of [['chat'],['build'],['ask']])
  assert.throws(()=>parseCodingProposalV2({version:2,route,reason:'Invalid type.'}));
});
for(const [text,route] of [
 ['Create index.html with one heading Maple 209. Use plain HTML.','build'],
 ['Show the JavaScript code to sort [10, 2] numerically in descending order.','chat'],
 ['Do something.','ask'],
] as const)test('constrains the selected Coding model to one proposal: '+route,async()=>{
 const {req}=await input(false,'zer0',text);
 proposalReplies.push(JSON.stringify({version:2,route,reason:'Scripted decision.'}));
 proposalSchemas.length=0;
 const prepared=await adapter.prepareConversationRouteV2(req);
 const result=await prepared.run(new AbortController().signal,context);
 assert.equal(proposalCalls.length,1);
 assert.deepEqual(proposalSchemas,[{
  type:'object',additionalProperties:false,required:['version','route','reason'],
  'x-guidance':{whitespace_flexible:false},
  properties:{version:{const:2},route:{enum:['chat','build','ask']},reason:{type:'string',maxLength:200}},
 }]);
 if(route==='chat')assert.equal(result,undefined);
 else if(route==='ask')assert.deepEqual(result,{ok:true,text:'Scripted decision.'});
 else assert.equal(result?.routeResult?.status,'needs-area-consent');
 assert.equal((await coding.listStatus()).tasks.length,0);
});
test('a provider without structured generation keeps a single text classification',async t=>{
 const {localMlxProvider}=await import('./modelProvider.js');
 const capabilities=localMlxProvider as {supportsStructuredCaller():boolean};
 t.mock.method(capabilities,'supportsStructuredCaller',()=>false);
 const {req}=await input(false,'zer0','Explain what Python len([]) returns.');
 proposalReplies.push(JSON.stringify({version:2,route:'chat',reason:'Programming question.'}));
 proposalSchemas.length=0;
 const prepared=await adapter.prepareConversationRouteV2(req);
 assert.equal(await prepared.run(new AbortController().signal,context),undefined);
 assert.equal(proposalCalls.length,1);
 assert.equal(proposalSchemas.length,0);
});
for(const kind of ['lookup','timeout','provider','parse','schema','memory','swap','too-large','admission'] as const)test('classifier evidence distinguishes '+kind+' and produces no Coding effects',async t=>{
 const {f,req}=await input(kind==='lookup'),prepared=await adapter.prepareConversationRouteV2(req);
 const before=await Promise.all(['coding/store.json','permissions/store.json','conversations/user.json'].map(p=>fs.readFile(path.join(f.root,p),'utf8')));
 if(kind==='lookup')failLookup=true;
 if(kind==='timeout')proposalControl.hold=async()=>{throw Error('PRIVATE wrapper /secret/source',{cause:Error('MLX worker timed out')});};
 if(kind==='provider')proposalControl.hold=async()=>{throw Object.assign(Error('PRIVATE provider refusal /secret/source'),{reasonCode:'memory'});};
 if(kind==='memory'||kind==='swap'||kind==='too-large'||kind==='admission')proposalControl.hold=async signal=>{
  const {createRoleModelRuntime}=await import('./roleModels.js');
  const {localMlxProvider}=await import('./modelProvider.js');
  const {defaultRamLimits}=await import('../shared/contracts/runtimePreferences.js');
  const runtime=createRoleModelRuntime({
   primary:localMlxProvider,async retireCoding(){},makeProvider(){throw Error('unexpected model load');},
   sample:async()=>({totalGb:24,headroomGb:kind==='swap'?20:1,swapRisingFast:kind==='swap',policy:defaultRamLimits(24),swap:{usedGb:0}} as import('./ramPolice.js').RamPoliceStatus),
  });
  await runtime.open({
   id:'fixture',name:'fixture',modelPath:'/secret/source',modelSnapshot:'fixture',modelFingerprint:'fixture',locatorKind:'approved-directory',
   architecture:'fixture',parameters:null,quantizationBits:null,contextTokens:4096,sizeBytes:0,
   memoryBytes:kind==='admission'?null:(kind==='too-large'?30:4)*1024**3,revalidate:async()=>{},
  },signal,true);
 };
 if(kind==='parse')proposalReplies.push('PRIVATE invalid JSON /secret/source');
 if(kind==='schema')proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'PRIVATE model reasoning',extra:'forged'}));
 const lines:unknown[][]=[];t.mock.method(console,'log',(...args:unknown[])=>{lines.push(args);});
 try{
  const response=await prepared.run(new AbortController().signal,context);
  assert.ok(response?.ok && response.text);
  assert.match(response.text,refusal[kind]);
  assert.doesNotMatch(response.text,/Would you like|PRIVATE|secret|diag-request|model reasoning/);
  assert.equal(response.routeResult,undefined);
  const stage=['timeout','memory','swap','too-large','admission'].includes(kind)?'provider':kind,result=kind==='timeout'?'timeout':'error';
  assert.deepEqual(lines,[[`[coding-classifier] stage=${stage} result=${result} route=ask`]]);
  assert.doesNotMatch(JSON.stringify(lines),/PRIVATE|secret|diag-request|model reasoning/);
  assert.deepEqual(await Promise.all(['coding/store.json','permissions/store.json','conversations/user.json'].map(p=>fs.readFile(path.join(f.root,p),'utf8'))),before);
  assert.equal((await coding.listStatus()).tasks.length,0);assert.equal((await permissions.readManagedArea()).area,null);
  assert.equal(await fs.readFile(path.join(f.repo,'src/base.txt'),'utf8'),'base\n');assert.equal(proposalCalls.length,kind==='lookup'?0:1);
 }finally{proposalControl.hold=undefined;failLookup=false;}
});
for(const route of ['chat','ask','build'] as const)test('valid '+route+' classification records accepted and preserves existing route behavior',async t=>{
 const {req}=await input();proposalReplies.push(JSON.stringify({version:2,route,reason:'PRIVATE valid reason'}));const prepared=await adapter.prepareConversationRouteV2(req),lines:unknown[][]=[];t.mock.method(console,'log',(...args:unknown[])=>{lines.push(args);});
 const result=await prepared.run(new AbortController().signal,context);
 assert.deepEqual(lines,[[`[coding-classifier] stage=schema result=accepted route=${route}`]]);assert.equal(proposalCalls.length,1);assert.equal(proposalCalls[0].maxTokens,256);
 if(route==='chat')assert.equal(result,undefined);else if(route==='ask')assert.deepEqual(result,{ok:true,text:'PRIVATE valid reason'});else assert.equal(result?.routeResult?.status,'needs-area-consent');
 assert.equal((await coding.listStatus()).tasks.length,0);
});
test('cancellation is observed but never converted to fallback',async t=>{
 const {req}=await input(),prepared=await adapter.prepareConversationRouteV2(req),abort=new AbortController(),reason=Error('PRIVATE cancellation');proposalControl.hold=async()=>{abort.abort(reason);throw reason;};const lines:unknown[][]=[];t.mock.method(console,'log',(...a:unknown[])=>{lines.push(a);});
 try{await assert.rejects(prepared.run(abort.signal,context),e=>e===reason);assert.deepEqual(lines,[['[coding-classifier] stage=provider result=cancelled']]);assert.equal((await coding.listStatus()).tasks.length,0);}finally{proposalControl.hold=undefined;}
});
test('failed diagnostic sink cannot alter classification or route',async t=>{
 const {req}=await input();proposalReplies.push(JSON.stringify({version:2,route:'chat',reason:'ordinary'}));const prepared=await adapter.prepareConversationRouteV2(req);t.mock.method(console,'log',()=>{throw Error('log sink unavailable');});assert.equal(await prepared.run(new AbortController().signal,context),undefined);assert.equal((await coding.listStatus()).tasks.length,0);
});
test('ordinary zeroOS route never calls classifier or emits its diagnostic',async t=>{
 const {req}=await input(false,'zeroos'),lines:unknown[][]=[];t.mock.method(console,'log',(...a:unknown[])=>{lines.push(a);});const result=await adapter.routeConversationTurnHttp({...req,version:1});assert.equal(result.proposal.route,'chat');assert.ok(result.chatBody);assert.equal(proposalCalls.length,0);assert.deepEqual(lines,[]);
});
test('a linked ZER0 chat runs the classifier even when the context suggests document generation',async()=>{
 const {req}=await input(true);
 proposalReplies.push(JSON.stringify({version:2,route:'ask',reason:'Which project file should I change?'}));
 const prepared=await adapter.prepareConversationRouteV2(req);
 const result=await prepared.run(new AbortController().signal,{...context,documentFormat:'pdf'});
 assert.equal(proposalCalls.length,1);
 assert.equal(JSON.parse(proposalCalls[0].messages[1].content).hasWorkingFolder,true);
 assert.deepEqual(result,{ok:true,text:'Which project file should I change?'});
});
test('a linked ZER0 document request retains the document format after the classifier chooses Chat',async()=>{
 const {req}=await input(true,'zer0','Create a one-page PDF report.');
 proposalReplies.push(JSON.stringify({version:2,route:'chat',reason:'A standalone PDF report.'}));
 const prepared=await adapter.prepareConversationRouteV2(req);
 const origin={id:req.requestId,access:req.access,conversationId:req.conversationId,userMessageId:req.userMessageId,mode:'chat',capability:'chat'} as const;
 const snapshot=await runChatRequest(origin,prepared.body,()=>true,async(signal,current)=>{
  assert.equal(current.documentFormat,'pdf');
  assert.equal(await prepared.run(signal,current),undefined);
  return {ok:true,text:'The document path was selected.'};
 });
 assert.equal(snapshot.status,'completed',snapshot.message??JSON.stringify(snapshot));
 assert.equal(snapshot.assistant?.content,'The document path was selected.');
 assert.equal(proposalCalls.length,1);
 assert.equal((await coding.listStatus()).tasks.length,0);
});

for(const bound of [false,true])test('verbless Hello World classified as Chat asks for a folder or for confirmation, bound='+bound,async t=>{
 const {req}=await input(bound,'zer0','a simple hello world html page with nice colours');
 proposalReplies.push(JSON.stringify({version:2,route:'chat',reason:'PRIVATE reason'}));
 const prepared=await adapter.prepareConversationRouteV2(req),lines:unknown[][]=[];
 t.mock.method(console,'log',(...args:unknown[])=>{lines.push(args);});
 const routed=await prepared.run(new AbortController().signal,context);
 assert.deepEqual(lines.filter(row=>typeof row[0]==='string'&&row[0].startsWith('[coding-classifier]')),
  [['[coding-classifier] stage=schema result=accepted route=build']]);
 assert.equal(routed?.routeResult?.proposal.route,'build');
 assert.equal(routed?.routeResult?.status,bound?'needs-build-confirmation':'needs-area-consent');
 assert.equal((await coding.listStatus()).tasks.length,0);
});

test('the fallback recognizes concrete artifacts without treating questions or declarations as edits',()=>{
 for(const text of ['How does this app work?', 'The HTML page is blue.', 'Write about HTML scripts.', 'a PDF file about gardening',
  'I need a Word memo', 'Create a Word memo', '"Build a tiny app"', 'I want to play games tonight', 'I would like to learn HTML',
  'I need the files from yesterday', 'Remove the tools from my list', 'I need a dashboard for inventory',
  'Delete that game idea', 'Edit this sentence: the files are here', 'Create a list of tools', 'Prepare a list of games',
  'Make a recommendation for a website', 'Add a game idea to my list', 'Hello world HTML page is an example',
  'Build a case study about an app', 'Change the subject from our app', 'Create a blog post about my website'])
  assert.equal(zer0BuildIntent(text),false,text);
 for(const text of ['hello world html page', 'a simple hello world html page with nice colours', 'Build a PDF merger',
  'Update index.html', 'Can you fix the bug in main.py?', 'Build me a website', 'Make me a calculator app', 'Make a hello world page',
  'Create a web page that includes the date', 'Add a button to index.html'])assert.equal(zer0BuildIntent(text),true,text);
});

test('the fallback classifies all eleven review phrases and rejects similar ordinary Chat',()=>{
 const review = [
  ['hello world html page',true],
  ['a simple hello world html page',true],
  ['landing page for my bakery',true],
  ['make me a snake game',true],
  ['fix the bug in app.js',true],
  ['add a dark mode to my page',true],
  ['what does this regex do',false],
  ['explain how CSS grid works',false],
  ['show me an example of a for loop',false],
  ['I want to play games tonight',false],
  ['I need the files from yesterday',false],
 ] as const;
 for(const [phrase,build] of review)assert.equal(zer0BuildIntent(phrase),build,phrase);
 for(const phrase of ['create a snake game','make a pong game','build me a game','make a page','add a button to the page',
  'make me a workout app','website for my bakery','mobile app for tracking walks','a simple portfolio site for my ceramics'])
  assert.equal(zer0BuildIntent(phrase),true,phrase);
 for(const phrase of ['What is a landing page for my bakery?','Find a landing page for my bakery',
  'Recommend a mobile app for tracking walks','landing page for my bakery?', 'game ideas for my bakery',
  'write a page about my bakery','make a list of games','make a recommendation about my page',
  'write about the game','add a new game idea to my list','a page of notes','Explain a game for my class'])
  assert.equal(zer0BuildIntent(phrase),false,phrase);
});

for(const phrase of ['landing page for my bakery','make me a snake game','add a dark mode to my page']){
 test('a new artifact phrasing classified as Chat still needs bound-folder confirmation: '+phrase,async()=>{
  const {req}=await input(true,'zer0',phrase);
  proposalReplies.push(JSON.stringify({version:2,route:'chat',reason:'Scripted model decision.'}));
  const prepared=await adapter.prepareConversationRouteV2(req);
  const result=await prepared.run(new AbortController().signal,context);
  assert.equal(result?.routeResult?.proposal.route,'build');
  assert.equal(result?.routeResult?.status,'needs-build-confirmation');
  assert.equal((await coding.listStatus()).tasks.length,0);
 });
}

for (const choice of ['build', 'chat'] as const) test('a fresh ZER0 document request follows the classifier ' + choice + ' decision', async () => {
 const text='Create a one-page PDF report.';
 const {req}=await input(false,'zer0',text);
 proposalReplies.push(JSON.stringify({version:2,route:choice,reason:'Scripted routing decision.'}));
 const prepared=await adapter.prepareConversationRouteV2(req);
 const origin={id:req.requestId,access:req.access,conversationId:req.conversationId,userMessageId:req.userMessageId,mode:'chat',capability:'chat'} as const;
 let documentRuns=0;
 const snapshot=await runChatRequest(origin,prepared.body,()=>true,async(signal,current)=>{
  assert.equal(current.documentFormat,'pdf');
  const routed=await prepared.run(signal,current);
  if(routed)return routed;
  documentRuns++;
  return {ok:true,text:'Created route-proof.pdf.',generatedDocument:await createGeneratedDocument('pdf',
   JSON.stringify({title:'Route proof',blocks:[{kind:'paragraph',text:'Synthetic report.'}]}),signal,current.checkDocumentText)};
 });
 assert.equal(snapshot.status,'completed',snapshot.message??JSON.stringify(snapshot));
 assert.equal(proposalCalls.length,1);
 assert.deepEqual(JSON.parse(proposalCalls[0].messages[1].content),{text,hasWorkingFolder:false,hasDraftHead:false});
 if(choice==='build'){
  assert.equal(snapshot.routeResult?.status,'needs-area-consent');
  assert.equal(documentRuns,0);
  assert.equal(snapshot.assistant?.generatedDocument,undefined);
 }else{
  assert.equal(documentRuns,1);
  assert.equal(snapshot.assistant?.generatedDocument?.format,'pdf');
 }
 assert.equal((await coding.listStatus()).tasks.length,0);
});

test('a fresh ZER0 PDF merger gets a Build proposal without entering document generation',async()=>{
 const text='Build a PDF merger';
 const {req}=await input(false,'zer0',text);
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Software that handles PDFs.'}));
 const prepared=await adapter.prepareConversationRouteV2(req);
 const origin={id:req.requestId,access:req.access,conversationId:req.conversationId,userMessageId:req.userMessageId,mode:'chat',capability:'chat'} as const;
 const snapshot=await runChatRequest(origin,prepared.body,()=>true,async(signal,current)=>{
  assert.equal(current.documentFormat,undefined);
  return (await prepared.run(signal,current)) ?? {ok:false,error:'The Build proposal was lost.'};
 });
 assert.equal(snapshot.status,'completed',snapshot.message??JSON.stringify(snapshot));
 assert.equal(snapshot.routeResult?.status,'needs-area-consent');
 assert.equal(proposalCalls.length,1);
 assert.equal(snapshot.assistant?.generatedDocument,undefined);
});
