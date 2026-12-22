import assert from 'node:assert/strict';
import test from 'node:test';
import {asksAboutRun, explainChatRun, explainCodingRun, UNAVAILABLE} from '../src/lib/zeroos/runExplanation';
import type {ChatMessage, Conversation} from '../src/lib/zeroos/types';
import type {ChatRequestOrigin} from '../shared/contracts/chatRequest';
import type {BuildTaskView} from '../shared/buildObservation';
import {conversationFixture, conversationView} from './fixtures/zer0ConversationFixture';
import type {ConversationState} from '../src/zer0/state/conversationController';
import {ConversationComposer} from '../src/zer0/chat/ConversationWorkspace';
import {DictationController} from '../src/zer0/dictation/controller';
import {elements, harness, words} from './phase2dUiHarness';

const origin:ChatRequestOrigin={id:'r',userMessageId:'q',conversationId:'chat1',access:'user',mode:'chat',capability:'chat'};
const user:ChatMessage={id:'q',role:'user',content:'fixture task',createdAt:1000};
const chat={id:'chat1',messages:[user]};
test('only a standalone request for runtime status bypasses the model',()=>{
  for(const question of ['Why is this reply taking so long?', 'Why did this run take so long?', 'Why was my coding run slow?'])
    assert.ok(asksAboutRun(question,false),question);
  for(const question of ['Why is it taking so long?', 'Hey, why is it taking so long?', 'Hey, why it’s taking so long?', "Hey, why it's taking so long?"])
    assert.ok(asksAboutRun(question,true),question);
  assert.equal(asksAboutRun('Why is it taking so long?',false),false);
  for (const question of ['Hey, why is my page slow?', 'Why is my code slow?', 'Explain why this loop is slow.', 'Why is this run slow? Make it faster.', 'Write “why is this run slow?”'])
    assert.equal(asksAboutRun(question,true),false,question);
});
test('chat uses only the measured phase for the current user question and access',()=>{
  assert.match(explainChatRun(chat,'user',{origin,phase:'waiting',waitingReason:'memory'},6000),/memory.*5 s/);
  assert.match(explainChatRun(chat,'user',{origin,phase:'waiting',waitingReason:'model-busy'}),/model to become available/);
  assert.match(explainChatRun(chat,'user',{origin,phase:'running'}),/not been measured/);
  assert.equal(explainChatRun(chat,'admin',{origin,phase:'waiting',waitingReason:'memory'}),UNAVAILABLE);
  assert.equal(explainChatRun({...chat,id:'other'},'user',{origin,phase:'waiting'}),UNAVAILABLE);
  assert.equal(explainChatRun(chat,'user',{origin:{...origin,userMessageId:'old'},phase:'running'}),UNAVAILABLE);
  assert.equal(explainChatRun(chat,'user',{origin,phase:'unconfirmed'}),UNAVAILABLE);
});
test('idle and finished chat never borrow another conversation’s timing',()=>{
  assert.match(explainChatRun(undefined,'user',undefined),/no reply/);
  assert.match(explainChatRun(chat,'user',undefined),/no confirmed reply timing/);
  const reply:ChatMessage={id:'answer',role:'assistant',content:'ok',runtime:'mlx-lm',createdAt:4000};
  const finished={...chat,messages:[user,reply]};
  assert.match(explainChatRun(finished,'user',undefined),/saved reply: 3 s/);
  assert.doesNotMatch(explainChatRun(finished,'user',undefined),/MLX/);
  assert.match(explainChatRun({...chat,messages:[user,{...reply,provenanceOrigin:'server-recorded'}]},'user',undefined),/recorded engine was MLX/);
});
test('Coding requires the current conversation, access, linked draft and head, and labels historical fallback precisely',()=>{
  const reference={version:1,requestId:'r',taskId:'task',draftId:'draft',expectedDraftRevision:0,userTextSha256:'0'.repeat(64)} as const;
  const linked={...chat,messages:[{...user,workRef:reference}]};
  const task=conversationView('task',{draft:{id:'draft',headId:'task',revision:1,access:'user',conversationId:'chat1'},status:'testing',active:true,updatedAt:5000,
    inference:{engine:'omlx',fellBack:true,fallbackReason:'memory-pressure',generationTps:23.49} as BuildTaskView['inference']});
  task.budget.elapsedMs=1500;
  const out=explainCodingRun(linked,'user',task,false,8000);
  for(const measured of ['running checks','1 s','3 s ago','oMLX','direct MLX for a step','memory pressure','23.5 tokens/s']) assert.ok(out.includes(measured),out);
  for(const text of [explainCodingRun(chat,'user',task,false),explainCodingRun(linked,'admin',task,false),
    explainCodingRun(linked,'user',{...task,id:'old'},false),explainCodingRun({...linked,id:'other'},'user',task,false),explainCodingRun(linked,'user',task,true)])
    assert.doesNotMatch(text,/tokens\/s|pressure|23\.5/);
});
test('an ended Coding run reports independent measurements when its total time is unconfirmed', () => {
  const workRef = {version:1,requestId:'r',taskId:'task',draftId:'draft',expectedDraftRevision:0,userTextSha256:'0'.repeat(64)} as const;
  const linked = {...chat,messages:[{...user,workRef}]};
  const task = conversationView('task', {
    draft:{id:'draft',headId:'task',revision:1,access:'user',conversationId:chat.id},
    status:'failed',active:false,startedAt:1000,updatedAt:7000,
    inference:{engine:'omlx',fellBack:false,generationTps:21},
    latestRun:{id:'command',argv:['test'],state:'settled',result:{
      status:'exited',settlement:'confirmed',exitCode:0,exitSignal:null,durationMs:2250,stdout:'',stderr:'',
    }},
  });
  const explain = (budget:BuildTaskView['budget']) => explainCodingRun(linked,'user',{...task,budget},false,12_000);
  const output = explain({...task.budget,elapsedMs:0,elapsedUnconfirmed:true});
  assert.match(output,/total run time is unavailable/i);
  assert.doesNotMatch(output,/Recorded run time:|under a second/);
  for (const fact of ['no longer running','Last engine reported: oMLX','21 tokens/s','latest command ran for 2 s']) {
    assert.ok(output.includes(fact),output);
  }
  assert.match(explain({...task.budget,elapsedMs:6000}),/Recorded run time: 6 s/);
  assert.match(explain({...task.budget,elapsedMs:0}),/Recorded run time: under a second/);
});

test('ZER0 Send answers a status question in place without starting a chat task or a model call',async()=>{
  const f=await conversationFixture(),dictation=new DictationController(f.navigation);
  const view=harness(()=>ConversationComposer({chat:f.chat,state:f.chat.getSnapshot(),navigation:f.navigation,nav:f.navigation.getSnapshot(),
    build:f.build,input:{current:null},dictation,dictationState:dictation.getSnapshot(),taskState:{readinessLoading:false} as never}));
  try {
    assert.doesNotMatch(words(view.render()),/measurements for a Coding run|no reply to explain/);
    f.navigation.setDraft('Why is this run taking so long?');
    const count=f.calls.length;
    const send=elements(view.render()).find(e=>e.props['aria-label']==='Send');
    assert.ok(send);assert.equal(send.props.disabled,false);
    send.props.onClick!();
    assert.equal(f.navigation.getSnapshot().draft,'');
    assert.equal(f.calls.length,count);
    assert.match(words(view.render()),/no (?:reply to explain|measurements for a Coding run|confirmed reply timing)/);
  } finally{view.restore();f.dispose();}
});

test('web Send answers the current question while busy and clears it when switching chats', async () => {
  const previousFetch = globalThis.fetch;
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    localStorage: storage, sessionStorage: storage, addEventListener() {}, removeEventListener() {},
  } });
  const calls: string[] = [];
  globalThis.fetch = async input => {
    const route = new URL(String(input)).pathname;
    calls.push(route);
    if (route === '/health') return Response.json({ok:true,service:'zeroos-supervisor-api'});
    if (route === '/session') return new Response(null,{status:204});
    if (route === '/identity/context') return Response.json({data:{status:'unavailable',state:'disabled'}});
    throw new Error('Unexpected fixture route ' + route);
  };
  try {
    const {revalidateStudioAccess, studioContentIdentity} = await import('../src/lib/zeroos/studioAccess');
    await revalidateStudioAccess();
    assert.equal(studioContentIdentity(),'disabled');
    const [{Composer}, {useZeroOS}] = await Promise.all([
      import('../src/components/zeroos/Composer'), import('../src/lib/zeroos/store'),
    ]);
    const draftKey=JSON.stringify(['user','chat1']);
    const setText=(text:string) => useZeroOS.setState({composerDrafts:{[draftKey]:{text,files:[]}}});
    useZeroOS.setState({nav:'chat',access:'user',capability:'auto',currentId:'chat1',composerDraftIdentity:'disabled',sending:true});
    let sends=0, explanations=0, stale=false;
    const view=harness(()=>Composer({onSend:()=>{sends++;return true;}, sendingInConversation:true, runIdentity:'r',runObservationStale:stale,
      runExplanation:()=>{explanations++;return stale ? UNAVAILABLE : 'Waiting for the model in this chat.';}}));
    try {
      setText('Hey, why is it taking so long?');
      assert.doesNotMatch(words(view.render()),/Waiting for the model in this chat/);
      const send=()=>elements(view.render()).find(e=>e.props['aria-label']==='Send')!;
      const startCalls=calls.length;
      send().props.onClick!();
      assert.match(words(view.render()),/Waiting for the model in this chat/);
      assert.equal(explanations,1);assert.equal(sends,0);assert.equal(calls.length,startCalls);
      stale=true;
      assert.doesNotMatch(words(view.render()),/Waiting for the model in this chat/);
      view.flush();
      stale=false;
      assert.doesNotMatch(words(view.render()),/Waiting for the model in this chat/);
      setText('Hey, why is my page slow?');send().props.onClick!();
      assert.equal(explanations,1);assert.doesNotMatch(words(view.render()),/Waiting for the model in this chat/);
      setText('Why is this run slow?');send().props.onClick!();
      useZeroOS.setState({currentId:'chat2'});
      assert.doesNotMatch(words(view.render()),/Waiting for the model in this chat/);
    } finally {view.restore();}
  } finally {
    globalThis.fetch=previousFetch;
    if(previousWindow) Object.defineProperty(globalThis,'window',previousWindow);
    else Reflect.deleteProperty(globalThis,'window');
  }
});

test('an active ordinary reply in a Coding chat reports its own wait and sends no steer or model request',async()=>{
  const f=await conversationFixture(),dictation=new DictationController(f.navigation);
  const conversation:Conversation={...chat,title:'Busy coding chat',experience:'zer0',createdAt:1000,updatedAt:1000};
  const state:ConversationState={...f.chat.getSnapshot(),stale:false,loading:false,selectedId:conversation.id,
    workspace:{...f.workspace(),conversations:[conversation]},active:{origin,status:'running',phase:'waiting',waitingReason:'memory'}};
  const view=harness(()=>ConversationComposer({chat:f.chat,state,navigation:f.navigation,nav:f.navigation.getSnapshot(),
    build:f.build,input:{current:null},dictation,dictationState:dictation.getSnapshot(),taskState:{readinessLoading:false} as never}));
  try {
    f.navigation.setDraft('Hey, why it’s taking so long?');
    const calls=f.calls.length;
    const send=elements(view.render()).find(e=>e.props['aria-label']==='Send');
    assert.ok(send);assert.equal(send.props.disabled,false);
    send.props.onClick!();
    assert.equal(f.calls.length,calls);
    assert.equal(f.navigation.getSnapshot().draft,'');
    assert.match(words(view.render()),/waiting for memory/);
    state.selectedId='somewhere-else';
    assert.doesNotMatch(words(view.render()),/waiting for memory/);
  } finally{view.restore();f.dispose();}
});
