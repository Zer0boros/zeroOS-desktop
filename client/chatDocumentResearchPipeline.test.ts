import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test,mock,after,before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
// This route/controller fixture omits AppShell. Establish its disabled composition explicitly.
before(disabledIdentityPresentation);
import {syncBuiltinESMExports} from 'node:module';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {Attachment,Conversation} from '../src/lib/zeroos/types';
import type {WorkspacePayload} from '../src/lib/zeroos/conversationDurability';
import type {DocumentResearchSession} from '../server/agentSessionContracts';
import type {ChatRequestSnapshot} from '../shared/contracts/chatRequest';
import type {ModelProvider} from '../server/modelProvider';
// Eager isolation precedes application/fixture imports and cleanup registration.
assert.ok(process.env.HOME?.startsWith('/private/tmp/zeroos-validate-safe-'));
assert.ok(process.env.XDG_CONFIG_HOME?.startsWith('/private/tmp/zeroos-validate-safe-'));
const lane=await fs.mkdtemp(path.join(os.tmpdir(),'chat-document-research-'));
mock.method(os,'homedir',()=>lane);syncBuiltinESMExports();
const stub=(name:string,exports:Record<string,unknown>)=>mock.module(new URL(`../server/${name}.ts`,import.meta.url).href,{exports} as Parameters<typeof mock.module>[1]);
const answered={version:1,status:'answered',blocks:[{text:'Retention is seven days.',basis:'source',citations:[{sourceId:'D1',startLine:2,endLine:2}]}],gaps:[]};
let output=JSON.stringify(answered),loaded=true,model='synthetic',ready=true,hold:Promise<void>|undefined,tokenHold:Promise<void>|undefined,tokenEntered=()=>{},unknownReply=false,entered=()=>{},tokenRefused=false,finishReason='stop';
let begins=0,ends=0,generations=0;
const wires:unknown[]=[];
const provider:Pick<ModelProvider,'id'|'status'|'chat'>={id:'local-mlx',status:()=>({state:loaded?'ready':'stopped',loaded,model,runtime:'mlx-lm',reasoningAvailable:false,visionAvailable:false,imageAvailable:false}),chat:async(messages,maxTokens,mode,_thinking,requireContextAdmission,signal,_preview,inspect,before,context)=>{
 wires.push(structuredClone(messages));await context?.beforeDispatch();try{tokenEntered();await tokenHold;if(signal?.aborted)throw Object.assign(Error('Token count cancelled.'),{cancelled:true});if(tokenRefused)throw Object.assign(Error('Complete context exceeds token budget.'),{cancelled:false});}finally{context?.settled();}
 inspect?.(JSON.stringify({id:'synthetic-wire',op:'chat',protocol:1,messages,maxTokens,mode,temperature:0.7,requireContextAdmission}));await before?.();generations++;entered();await hold;if(signal?.aborted)throw Object.assign(Error('Scripted provider settled cancellation.'),{cancelled:true});
 if(unknownReply)throw Error('Synthetic provider settlement is unknown.');
 return {ok:true,text:output,model,runtime:'mlx-lm',mode:'chat',thinkingHidden:true,finishReason};
}};
stub('modelProvider',{localMlxProvider:provider,ModelProviderError:class extends Error{}});
stub('supervisor',{canAcceptAIRequests:()=>ready,beginAIRequest:()=>{begins++;return ready;},endAIRequest:()=>{ends++;},status:()=>({lifecycle:ready?'ready':'off',recovery:{state:'idle'},runtime:{loaded,state:'ready'}})});
stub('continuity',{recordModelSeen:async()=>{}});
const values=new Map<string,string>(),storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v);},removeItem:(k:string)=>{values.delete(k);}};
Object.assign(globalThis,{localStorage:storage,window:{localStorage:storage,sessionStorage:storage,addEventListener:()=>{}}});
const {useZeroOS:store}=await import('../src/lib/zeroos/store/index.ts');
const {conversationDurability:durability}=await import('../src/lib/zeroos/conversationApi.ts');
const {createChatRequestClient}=await import('../src/lib/zeroos/chatRequest.ts');
const service=await import('../server/conversations.ts');
const {handle:ai}=await import('../server/routes/aiRuntime.ts');
const {handleControl:models}=await import('../server/routes/models.ts');
const {handle:conversations}=await import('../server/routes/conversations.ts');
const {dispatchRoutes}=await import('../server/routes/dispatch.ts');
const {ordinaryOperations}=await import('../server/ordinaryOperations.ts');
const {readConfig,writeConfig}=await import('../server/config.ts');
const {parseAgentSessionStore,parseResearchSession,isDocumentResearchSession}=await import('../server/agentSessionContracts.ts');
const {recoverAgentSessions}=await import('../server/agentSessions.ts');
const {harness,words,elements}=await import('./phase2dUiHarness.ts');
const {ResearchDisclosure}=await import('../src/components/zeroos/ResearchDisclosure.tsx');
const {ChatPane}=await import('../src/components/zeroos/ChatPane.tsx');
const {ConversationWorkspace,ConversationComposer}=await import('../src/zer0/chat/ConversationWorkspace.tsx');
const {ConversationClient}=await import('../src/zer0/api/conversationClient.ts');
const {ConversationController}=await import('../src/zer0/state/conversationController.ts');
const {conversationFixture}=await import('./fixtures/zer0ConversationFixture.ts');
const {DictationController}=await import('../src/zer0/dictation/controller.ts');
type RouteResult={request?:ChatRequestSnapshot;requests?:ChatRequestSnapshot[];data?:{conversationId:string}};
const requests:Array<{path:string;body:Record<string,unknown>}>=[];
const routeFetch:typeof fetch=async(input,init)=>{const url=new URL(String(input)),body:Record<string,unknown>=init?.body?JSON.parse(String(init.body)) as Record<string,unknown>:{};requests.push({path:url.pathname,body});let response:Response|undefined;await dispatchRoutes({req:{method:init?.method??'GET'} as IncomingMessage,res:{} as ServerResponse,url,sessionSecret:'synthetic',readJson:async()=>body,streamUpload:async()=>{throw Error('No upload transport');},sendJson:(_res,status,data)=>{response=new Response(JSON.stringify(data),{status});}},[ai,conversations,models]);assert.ok(response,'only in-process routes permitted');return response;};
mock.method(globalThis,'fetch',routeFetch);
let sequence=0;
const doc=(text='Policy\nRetention: 7 days.\n',id='doc_1'):Attachment=>({id,name:'notes.txt',kind:'file',dataUrl:'data:text/plain;base64,'+Buffer.from(text).toString('base64')});
async function fixture(){ordinaryOperations.open('running');await durability.settle('user');output=JSON.stringify(answered);loaded=true;model='synthetic';ready=true;hold=undefined;tokenHold=undefined;tokenEntered=()=>{};unknownReply=false;entered=()=>{};tokenRefused=false;finishReason='stop';begins=0;ends=0;generations=0;wires.length=0;requests.length=0;const loadedW=await service.loadWorkspace('user'),id='research_'+(++sequence);const conv:Conversation={id,title:id,createdAt:1,updatedAt:1,messages:[]};await service.saveWorkspace('user',[conv,...loadedW.workspace.conversations],id,loadedW.workspace.revision);const remote=(await service.loadSectionWorkspace('user','zeroos')).workspace;await durability.resolve('user',async()=>remote as WorkspacePayload);durability.discardRecovery('user');const state=store.getState(),workspace={conversations:remote.conversations as Conversation[],currentId:id};store.setState({access:'user',lifecycle:'ready',...workspace,workspaces:{...state.workspaces,user:workspace},sending:false,capability:'auto',reasoningChats:{},nav:'chat',projects:[]});return {id,client:createChatRequestClient({store,durability,fetch:routeFetch,storage,pollMs:1})};}
async function settle(run:ReturnType<ReturnType<typeof createChatRequestClient>['startChatRequest']>){if(run)await run.done;await durability.settle('user');await service.flushConversationWrites();}
async function saved(id:string){return (await service.loadWorkspace('user')).workspace.conversations.find(c=>c.id===id)!;}
after(async()=>{await durability.settle('user');await service.flushConversationWrites();}); // preserve disposable evidence, no historical cleanup

test('zeroOS controller → actual route → Runtime → canonical cited reply, exact snapshots and reload',async()=>{
 const f=await fixture(),attachment=doc();await settle(f.client.startChatRequest('How long is retention?',[attachment],true));const c=await saved(f.id),reply=c.messages.at(-1)!;
 assert.ok(reply.research,JSON.stringify(c));assert.equal(reply.provenanceOrigin,'server-recorded');assert.equal(reply.research.answer.blocks[0].citations[0].startLine,2);assert.equal(c.messages[0].attachments?.[0].dataUrl,attachment.dataUrl);assert.equal((await service.loadWorkspace('user')).workspace.schemaVersion,6);assert.equal(generations,1);assert.equal(begins,1);assert.equal(ends,1);assert.equal(store.getState().capability,'auto');
 const wire=JSON.stringify((wires[0] as Array<{content:string}>)[1]);assert.doesNotMatch(wire,/dataRoot|permissions|repository|transportSha256|rawSha256/);assert.ok(requests.some(r=>r.path==='/ai-runtime/research'));assert.ok(!requests.some(r=>r.path==='/conversations/route'));
 const root=(await readConfig()).dataRoot,bytes=await fs.readFile(path.join(root,'agent-sessions/store.json'),'utf8'),runtime=parseAgentSessionStore(JSON.parse(bytes)),session=runtime.sessions.find(s=>s.id===reply.research!.sessionId)!;
 if(process.env.RESEARCH_EVIDENCE_DIR)await fs.writeFile(path.join(process.env.RESEARCH_EVIDENCE_DIR,'scripted-sample.json'),JSON.stringify({workspace:(await service.loadWorkspace('user')).workspace,sessionStore:runtime},null,2));
 assert.ok(isDocumentResearchSession(session));assert.equal(session.calls.length,0);assert.equal(session.snapshots[0].document.text,'Policy\nRetention: 7 days.');assert.throws(()=>parseResearchSession(session));assert.equal((await recoverAgentSessions(root)).find(s=>s.sessionId===session.id)?.runnable,false);
 const ui=harness(()=>ResearchDisclosure({research:reply.research!}));assert.match(words(ui.render()),/captured text, lines\s+2\s*–\s*2/);assert.match(words(ui.render()),/Retention: 7 days/);assert.match(words(ui.render()),/do not verify/);ui.restore();assert.deepEqual(reply.research.excerpts,[['Retention: 7 days.']]);const pane=harness(()=>ChatPane());try{const disclosure=elements(pane.render()).find(e=>e.type===ResearchDisclosure);assert.ok(disclosure,'zeroOS Chat displays shared citation component');assert.deepEqual((disclosure.props as {research:unknown}).research,reply.research);}finally{pane.restore();}
 store.setState({conversations:[],currentId:''});await store.getState().hydrateConversations('user');assert.deepEqual(store.getState().conversations.find(c=>c.id===f.id)!.messages.at(-1)!.research,reply.research);
});
test('unsupported output, insufficient evidence, unavailable model, token refusal and truncated output stay truthful',async()=>{
 for(const kind of ['invalid','insufficient','unavailable','tokens','truncated']){const f=await fixture();if(kind==='invalid')output='{"version":1,"status":"answered","blocks":[{"text":"Invented","basis":"source","citations":[{"sourceId":"D9","startLine":1,"endLine":1}]}],"gaps":[]}';if(kind==='insufficient')output=JSON.stringify({version:1,status:'insufficient',blocks:[],gaps:['These files do not establish the answer.']});if(kind==='unavailable')loaded=false;if(kind==='tokens')tokenRefused=true;if(kind==='truncated')finishReason='length';await settle(f.client.startChatRequest('Question',[doc()],true));const reply=(await saved(f.id)).messages.at(-1)!;if(kind==='insufficient')assert.equal(reply.research?.answer.status,'insufficient');else{assert.equal(reply.research,undefined);assert.ok(reply.error||reply.role==='user');}if(kind==='unavailable'||kind==='tokens')assert.equal(generations,0);assert.equal(begins,ends);}
});
test('Stop during pending provider settles existing owner and publishes no late findings',async()=>{
 const f=await fixture();let release!:()=>void;hold=new Promise(r=>{release=r;});let enteredResolve!:()=>void;const waiting=new Promise<void>(r=>{enteredResolve=r;});entered=enteredResolve;const run=f.client.startChatRequest('Question',[doc()],true);await waiting;const request=requests.find(r=>r.path==='/ai-runtime/research')!.body;const {cancelOwnedChatRequest}=await import('../server/chatRequests.ts');assert.equal(cancelOwnedChatRequest(request.requestId).cancelled,true);release();await settle(run);assert.equal((await saved(f.id)).messages.length,1);assert.equal(begins,ends);
});
test('canonical source mutation is refused while pending; provider change suppresses publication',async()=>{
 const f=await fixture();let release!:()=>void;hold=new Promise(r=>{release=r;});let resolve!:()=>void;const waiting=new Promise<void>(r=>{resolve=r;});entered=resolve;const run=f.client.startChatRequest('Question',[doc()],true);await waiting;const w=(await service.loadWorkspace('user')).workspace,changed=structuredClone(w.conversations);changed.find(c=>c.id===f.id)!.messages[0].attachments=[doc('Different')];await assert.rejects(service.saveWorkspace('user',changed,f.id,w.revision));model='changed';release();await settle(run);assert.equal((await saved(f.id)).messages.at(-1)?.research,undefined);
});
test('current selection is mandatory; forged descriptors and body deduplication refuse before generation',async()=>{
 const f=await fixture();await settle(f.client.startChatRequest('Question',[doc()],true));assert.equal(f.client.startChatRequest('New question',[],true),null);const old=requests.find(r=>r.path==='/ai-runtime/research')!.body;
 for(const body of [{...old,requestId:'other_'+sequence,attachmentSelection:[]},{...old,requestId:'other_'+sequence,access:'admin'},{...old,messages:[]}]){const response=await routeFetch('http://synthetic/ai-runtime/research',{method:'POST',body:JSON.stringify(body)});const result=await response.json() as RouteResult;assert.ok(!response.ok||result.request?.status==='interrupted');}assert.equal(generations,1);
 const w=(await service.loadWorkspace('user')).workspace,changed=structuredClone(w.conversations),r=changed.find(c=>c.id===f.id)!.messages.at(-1)!;r.research!.answer.blocks[0].text='Forged conclusion';await assert.rejects(service.saveWorkspace('user',changed,f.id,w.revision));
});

async function zer0Fixture(id:string){
 const support=await conversationFixture(),chat=new ConversationController(support.navigation,support.build,new ConversationClient(routeFetch));await chat.setExperience('zeroos');await chat.refresh();await chat.select(id);
 return {...support,chat,dispose(){chat.dispose();support.dispose();}};
}
test('ZER0 shared zeroOS mode sends through real document route, renders same citations, and has no Coding Research control',async()=>{
 const f=await fixture(),z=await zer0Fixture(f.id),dictation=new DictationController(z.navigation);
 try{
  z.navigation.setDraft('How long is retention?');z.chat.setAttachments([doc()]);await z.chat.send(true);assert.equal(z.chat.getSnapshot().phase,'idle',z.chat.getSnapshot().error??'');assert.equal(generations,1);assert.ok(!requests.some(r=>r.path==='/conversations/route'||r.path==='/conversations/turn'||r.path.startsWith('/coding/')));
  const reply=(await saved(f.id)).messages.at(-1)!;assert.ok(reply.research);
  const view=harness(()=>ConversationWorkspace({chat:z.chat,state:z.chat.getSnapshot(),build:z.build,buildState:z.build.getSnapshot()}));try{const disclosure=elements(view.render()).find(e=>e.type===ResearchDisclosure);assert.ok(disclosure);assert.deepEqual((disclosure.props as {research:unknown}).research,reply.research);}finally{view.restore();}
  const composer=harness(()=>ConversationComposer({chat:z.chat,state:z.chat.getSnapshot(),navigation:z.navigation,nav:z.navigation.getSnapshot(),build:z.build,input:{current:null},dictation,dictationState:dictation.getSnapshot(),taskState:{readinessLoading:false} as never}));try{assert.ok(!elements(composer.render()).some(e=>e.type==='button'&&words(e)==='Research'),'t1003s3329: no Research action in zeroOS mode either');await z.chat.setExperience('zer0');assert.ok(!elements(composer.render()).some(e=>e.type==='button'&&words(e)==='Research'));const before=requests.length;z.navigation.setDraft('Do not research in Coding');z.chat.setAttachments([doc()]);await z.chat.send(true);assert.equal(requests.length,before);}finally{composer.restore();}
 }finally{dictation.dispose();z.dispose();}
});
test('ZER0 shared Chat Stop uses existing request identity; late response cannot attach after cancellation',async()=>{
 const f=await fixture(),z=await zer0Fixture(f.id);let release!:()=>void;hold=new Promise(r=>{release=r;});let resolve!:()=>void;const waiting=new Promise<void>(r=>{resolve=r;});entered=resolve;
 try{z.navigation.setDraft('Question');z.chat.setAttachments([doc()]);const run=z.chat.send(true);await waiting;await z.chat.refresh();assert.ok(z.chat.stopTarget());z.chat.newChat();assert.equal(z.chat.getSnapshot().selectedId,f.id);await z.chat.stop();release();await run;assert.equal((await saved(f.id)).messages.length,1);assert.equal(generations,1);assert.ok(requests.some(r=>r.path==='/ai-runtime/cancel'));assert.ok(!requests.some(r=>r.path.startsWith('/coding/')));}finally{release?.();z.dispose();}
});

test('Research request cache and duplicate POST cannot disclose captured evidence after deletion',async()=>{
 const f=await fixture();await settle(f.client.startChatRequest('Question',[doc()],true));const body=requests.find(r=>r.path==='/ai-runtime/research')!.body;const w=(await service.loadWorkspace('user')).workspace;await service.transitionConversation('user',f.id,'deleted',w.revision);assert.ok(!(await service.servingConversations('user','active')).conversations.some(c=>c.id===f.id));
 const read=await routeFetch('http://synthetic/ai-runtime/requests?requestId='+body.requestId);const snapshot=(await read.json() as RouteResult).requests!.find((r:{origin:{id:string}})=>r.origin.id===body.requestId);assert.equal(snapshot?.assistant,undefined,'deleted origin must not expose cached Research answer or documents');
 const replay=await routeFetch('http://synthetic/ai-runtime/research',{method:'POST',body:JSON.stringify(body)});assert.equal((await replay.json() as RouteResult).request?.assistant,undefined);assert.equal(generations,1);
});

test('ZER0 shared Chat displays a complete-selection admission refusal',async()=>{
 const f=await fixture(),z=await zer0Fixture(f.id);try{z.navigation.setDraft('Question');z.chat.setAttachments([doc('x'.repeat(16385))]);await z.chat.send(true);assert.equal(generations,0);assert.equal((await saved(f.id)).messages.length,1);assert.match(z.chat.getSnapshot().notice??'',/Research|bound|limit/);}finally{z.dispose();}
});

test('source bytes, scoped access and root drift during a held reply suppress current publication',async()=>{
 for(const fault of ['bytes','access','root','lifecycle']){
  const f=await fixture(),originalConfig=await readConfig(),workspaceFile=await service.workspacePath('user');let release!:()=>void;hold=new Promise(r=>{release=r;});let resolve!:()=>void;const waiting=new Promise<void>(r=>{resolve=r;});entered=resolve;const run=f.client.startChatRequest('Question',[doc()],true);await waiting;
  const original=await fs.readFile(workspaceFile,'utf8');try{
   if(fault==='root'){const other=await fs.mkdtemp(path.join(lane,'other-root-'));await writeConfig({dataRoot:other});}
   else if(fault==='lifecycle')ready=false;
   else{const corrupted=JSON.parse(original) as WorkspacePayload;if(fault==='bytes')corrupted.conversations.find((c:{id:string})=>c.id===f.id)!.messages[0].attachments=[doc('Changed after admission')];else corrupted.conversations=corrupted.conversations.filter((c:{id:string})=>c.id!==f.id);await fs.writeFile(workspaceFile,JSON.stringify(corrupted));}
   release();await settle(run);
   const actual=JSON.parse(await fs.readFile(workspaceFile,'utf8')) as WorkspacePayload;assert.ok(!actual.conversations.find((c:{id:string})=>c.id===f.id)?.messages.some((m:{research?:unknown})=>m.research));assert.equal(begins,ends);
  }finally{ready=true;await writeConfig(originalConfig);await fs.writeFile(workspaceFile,original);release();}
 }
});
test('pending selection cannot be superseded or revoked by a normal writer; no continuation or retry',async()=>{
 const f=await fixture();let release!:()=>void;hold=new Promise(r=>{release=r;});let resolve!:()=>void;const waiting=new Promise<void>(r=>{resolve=r;});entered=resolve;const run=f.client.startChatRequest('Question',[doc()],true);await waiting;
 try{const w=(await service.loadWorkspace('user')).workspace;await assert.rejects(service.transitionConversation('user',f.id,'deleted',w.revision));const changed=structuredClone(w.conversations);changed.find(c=>c.id===f.id)!.messages.push({id:'successor',role:'user',content:'New question',createdAt:2});await assert.rejects(service.saveWorkspace('user',changed,f.id,w.revision));}finally{release();await settle(run);}assert.equal(generations,1);assert.ok((await saved(f.id)).messages.at(-1)?.research);
});
test('runtime v2 document envelope and saved excerpts reject forged provenance',async()=>{
 const f=await fixture();await settle(f.client.startChatRequest('Question',[doc()],true));const reply=(await saved(f.id)).messages.at(-1)!,root=(await readConfig()).dataRoot;const store=parseAgentSessionStore(JSON.parse(await fs.readFile(path.join(root,'agent-sessions/store.json'),'utf8')));
 for(const mutate of [(s:DocumentResearchSession)=>{s.snapshots[0].document.text='Forged';},(s:DocumentResearchSession)=>{s.envelope.capabilities[0].documents[0].rawSha256='0'.repeat(64);},(s:DocumentResearchSession)=>{s.exchange!.framing='zeroos.research.v1' as never;},(s:DocumentResearchSession)=>{s.roleContract.version=1 as never;},(s:DocumentResearchSession)=>{(s.envelope.capabilities[0] as unknown as Record<string,unknown>).permission={write:true};}]){const bad=structuredClone(store);const session=bad.sessions.find(s=>s.id===reply.research!.sessionId);assert.ok(isDocumentResearchSession(session));mutate(session);assert.throws(()=>parseAgentSessionStore(bad));}
 const {parseDocumentResearchView}=await import('../shared/contracts/documentResearch.ts');const bad=structuredClone(reply.research!);bad.excerpts[0][0]='Model-invented passage';assert.throws(()=>parseDocumentResearchView(bad));
 const {requireDocumentResearchAdmission}=await import('../server/chatRequests.ts');assert.throws(()=>requireDocumentResearchAdmission({} as never));
});

test('removed canonical Research answer cannot be resurrected by request cache or duplicate POST',async()=>{
 const f=await fixture();await settle(f.client.startChatRequest('Question',[doc()],true));const body=requests.find(r=>r.path==='/ai-runtime/research')!.body,w=(await service.loadWorkspace('user')).workspace;const rows=structuredClone(w.conversations);rows.find(c=>c.id===f.id)!.messages.pop();await service.saveWorkspace('user',rows,f.id,w.revision);assert.equal((await saved(f.id)).messages.length,1);
 for(const response of [await routeFetch('http://synthetic/ai-runtime/requests?requestId='+body.requestId),await routeFetch('http://synthetic/ai-runtime/research',{method:'POST',body:JSON.stringify(body)})]){const result=await response.json() as RouteResult;assert.equal((result.request??result.requests![0]).assistant,undefined);}assert.equal(generations,1);
});

test('complete source set may fit extraction yet exceed wire size; no source-bearing provider call',async()=>{
 const f=await fixture();await settle(f.client.startChatRequest('Question',Array.from({length:4},(_,i)=>doc('x\n'.repeat(8192),'lines_'+i)),true));assert.equal(wires.length,0);assert.equal(generations,0);assert.equal((await saved(f.id)).messages.at(-1)?.research,undefined);
});
test('Stop during token admission waits for the scripted provider to settle and dispatches no generation',async()=>{
 const f=await fixture();let release!:()=>void;tokenHold=new Promise(r=>{release=r;});let resolve!:()=>void;const waiting=new Promise<void>(r=>{resolve=r;});tokenEntered=resolve;const run=f.client.startChatRequest('Question',[doc()],true);await waiting;const body=requests.find(r=>r.path==='/ai-runtime/research')!.body;const {cancelOwnedChatRequest}=await import('../server/chatRequests.ts');cancelOwnedChatRequest(body.requestId);assert.equal(ends,0);release();await settle(run);assert.equal(generations,0);assert.equal((await saved(f.id)).messages.length,1);assert.equal(begins,ends);
});
test('actual Research admission rejects a Coding-owned conversation without consulting Coding grants',async()=>{
 await fixture();const w=(await service.loadSectionWorkspace('user','zer0')).workspace;const create=await routeFetch('http://synthetic/conversations/create?experience=zer0',{method:'POST',body:JSON.stringify({version:1,operationId:crypto.randomUUID(),access:'user',expectedRevision:w.revision,experience:'zer0',projectId:null})});const id=(await create.json() as RouteResult).data!.conversationId;const current=(await service.loadWorkspace('user')).workspace;const rows=structuredClone(current.conversations),c=rows.find(c=>c.id===id)!;c.messages.push({id:'coding_question',role:'user',content:'Read selected file',createdAt:1,attachments:[doc()]});await service.saveWorkspace('user',rows,id,current.revision);const {selectionDescriptor}=await import('../server/chatAttachmentValidation.ts');const result=await routeFetch('http://synthetic/ai-runtime/research',{method:'POST',body:JSON.stringify({requestId:crypto.randomUUID(),conversationId:id,userMessageId:'coding_question',access:'user',capability:'research',messages:c.messages.map(({id,role,content})=>({id,role,content})),attachmentSelection:selectionDescriptor({messageId:'coding_question',current:true,attachments:[doc()]})})});const body=await result.json() as RouteResult;assert.match(body.request?.message??'',/only in zeroOS Chat/);assert.equal(generations,0);assert.equal(wires.length,0);
});
test('uncertain provider settlement stays interrupted and inert on recovery; never a sourced answer',async()=>{
 const f=await fixture();unknownReply=true;await settle(f.client.startChatRequest('Question',[doc()],true));const root=(await readConfig()).dataRoot,recovery=await recoverAgentSessions(root),last=parseAgentSessionStore(JSON.parse(await fs.readFile(path.join(root,'agent-sessions/store.json'),'utf8'))).sessions.at(-1),row=recovery.find(s=>s.sessionId===last?.id);assert.equal(row?.runnable,false);assert.equal(row?.lifecycle,'interrupted');assert.equal(row?.generationOutcome,'unknown');if(process.env.RESEARCH_EVIDENCE_DIR)await fs.writeFile(path.join(process.env.RESEARCH_EVIDENCE_DIR,'unknown-root.json'),JSON.stringify({root}));assert.equal((await saved(f.id)).messages.at(-1)?.research,undefined);assert.equal(generations,1);
});
