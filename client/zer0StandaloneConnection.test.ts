import {availabilityFixture, availabilityV2Fixture, connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ProductClient, productFailure } from '../src/zer0/api/productClient';
import { NavigationController } from '../src/zer0/state/presentation';
import { ActivityController, type PollClock } from '../src/zer0/state/activityController';
const json = (value: unknown, status=200) => new Response(JSON.stringify(value),{status});
function fixture() {
  let online=false, foreign=false, sessionInvalid=false;
  const calls:string[]=[];
  const requestFetch:typeof fetch=async(input)=>{
    const path=new URL(String(input)).pathname;calls.push(path);
    if(!online)throw new TypeError('offline');
    if(path==='/health')return json({ok:true,service:foreign?'foreign':'zeroos-supervisor-api',launcherSessionValid:!sessionInvalid});
    if(path==='/session'){sessionInvalid=false;return new Response(null,{status:204});}
    if(path==='/runtime/availability')return sessionInvalid?json({},401):json(connectedAvailabilityFixture('ready', false));
    if(path==='/coding/product/workspaces')return json({ok:true,data:{items:[],nextCursor:null}});
    throw new Error(path);
  };
  return {calls,client:new ProductClient(requestFetch),online:()=>{online=true;},foreign:()=>{foreign=true;},restart:()=>{sessionInvalid=true;}};
}
test('ZER0 lets eligible cold ordinary Chat send once and keeps Coding admission independent', async t => {
  const {conversationFixture} = await import('./fixtures/zer0ConversationFixture');
  const {BuildClient} = await import('../src/zer0/api/buildClient');
  const {BuildController} = await import('../src/zer0/state/buildController');
  const {ConversationClient} = await import('../src/zer0/api/conversationClient');
  const {ConversationController} = await import('../src/zer0/state/conversationController');
  const fixture = await conversationFixture();
  let availability = connectedAvailabilityFixture('ready', false);
  const request: typeof fetch = (input, init) => new URL(String(input)).pathname === '/runtime/availability'
    ? Promise.resolve(json(availability)) : fixture.fetcher(input, init);
  const navigation = new NavigationController(new ProductClient(request));
  const build = new BuildController(navigation, new BuildClient(request));
  const chat = new ConversationController(navigation, build, new ConversationClient(request));
  t.after(() => { chat.dispose(); build.dispose(); fixture.dispose(); });
  const hot = connectedAvailabilityFixture('ready', true);
  const cold = {...hot.chat, admission: 'unknown', residency: 'cold', readiness: 'waiting'} as const;
  const noDefault = {...availability.chat, selection: 'unset', readiness: 'waiting'} as const;
  availability = {...hot, chat: cold, reasoning: 'unknown', codingSharesChat: false};
  await navigation.connect();
  await chat.refresh();
  navigation.setDraft('Create a page');
  assert.equal(chat.canSend(), true, 'Coding can start without warming Chat');
  assert.equal(chat.canChooseWorkingFolder(), true);

  for (const chatModel of [noDefault, hot.chat, cold]) {
    availability = {...availability, chat: chatModel};
    await navigation.refreshLifecycle();
    assert.equal(chat.canSend(), true);
    assert.equal(chat.canChooseWorkingFolder(), true);
  }

  availability = connectedAvailabilityFixture('stopping', false);
  await navigation.refreshLifecycle();
  assert.equal(chat.canSend(), false);
  assert.equal(chat.canChooseWorkingFolder(), false);
  assert.equal(navigation.getSnapshot().draft, 'Create a page');
  availability = {...hot, chat: noDefault, reasoning: 'unknown', codingSharesChat: false};
  await navigation.refreshLifecycle();
  await chat.setExperience('zeroos');
  navigation.setDraft('Keep this ordinary draft');
  for (const blocked of [
    noDefault, {...cold, selection:'held'}, {...cold, compatibility:'unsupported'},
    {...cold, fit:'too-large'}, {...cold, fit:'unknown'}, {...cold, admission:'waiting-memory'},
    {...cold, admission:'unavailable'}, {...cold, readiness:'unavailable'},
    {...cold, residency:'unknown'}, {...cold, residency:'loading'},
  ] as const) {
    availability = {...availability, chat:blocked};
    await navigation.refreshLifecycle();
    assert.equal(chat.canSend(), false, JSON.stringify(blocked));
    await chat.send();
    assert.equal(navigation.getSnapshot().draft, 'Keep this ordinary draft');
  }
  for (const lifecycle of ['ready', 'stopping', 'off']) {
    availability = {...availability, service:{lifecycle,admission:'closed'}, chat:cold};
    await navigation.refreshLifecycle();
    assert.equal(chat.canSend(), false, lifecycle);
    await chat.send();
  }
  assert.equal(fixture.calls.some(call => call.method === 'POST'), false);
  availability = hot;
  await navigation.refreshLifecycle();
  assert.equal(chat.canSend(), true, 'hot ordinary Chat');
  availability = {...hot, chat:cold, reasoning:'unknown', codingSharesChat:null};
  await navigation.refreshLifecycle();
  assert.equal(chat.canSend(), true, 'eligible cold ordinary Chat can submit its first message');
  await chat.send();
  const routes = fixture.calls.filter(call => call.path === '/conversations/route');
  assert.deepEqual(routes.map(call => call.body.version), [1], 'one ordinary Chat request');
  const [conversation] = fixture.workspace().conversations;
  assert.equal(conversation.experience, 'zeroos');
  assert.deepEqual(conversation.messages.map(message => message.content), ['Keep this ordinary draft', 'Canonical final reply']);
});

test('unknown health service cannot bootstrap a session or claim connected',async()=>{
  const f=fixture();f.online();f.foreign();
  await assert.rejects(f.client.connect(), error=>productFailure(error).code==='UNKNOWN_SERVICE');
  assert.deepEqual(f.calls,['/health']);
});
test('offline timer performs handshake when backend appears; session restart recovers with same loop and draft',async()=>{
  const f=fixture(), nav=new NavigationController(f.client);nav.setDraft('unsent draft');await nav.connect();
  const jobs=new Map<number,()=>void>();let serial=0;
  const timers:PollClock={set:callback=>{const key=++serial;jobs.set(key,callback);return key as unknown as ReturnType<typeof setTimeout>;},clear:key=>{jobs.delete(key as unknown as number);}};
  const activity=new ActivityController(nav,f.client,timers);activity.attach();
  async function tick(){const [key,callback]=[...jobs][0];jobs.delete(key);callback();for(let n=0;n<8;n++)await new Promise<void>(r=>setImmediate(r));}
  f.online();await tick();assert.equal(nav.getSnapshot().connection.status,'online');assert.ok(f.calls.includes('/session'));
  f.restart();await tick();assert.equal(nav.getSnapshot().connection.status,'offline');await tick();assert.equal(nav.getSnapshot().connection.status,'online');assert.equal(nav.getSnapshot().draft,'unsent draft');
  activity.dispose();assert.equal(jobs.size,0);
});
test('manual reconnect coalesces with an automatic in-flight handshake',async()=>{
  const f=fixture();f.online();let release!:()=>void;
  const held=new Promise<void>(r=>{release=r;});let count=0;
  const original=f.client.connect.bind(f.client);f.client.connect=async()=>{count++;await held;return original();};
  const nav=new NavigationController(f.client);const a=nav.connect(),b=nav.connect();release();await Promise.all([a,b]);assert.equal(count,1);assert.equal(nav.getSnapshot().connection.status,'online');
});
test('abort of connection handshake cannot publish late connected state',async()=>{
  const f=fixture();f.online();let release!:()=>void;const held=new Promise<void>(r=>{release=r;});
  const original=f.client.connect.bind(f.client);f.client.connect=async()=>{await held;return original();};
  const nav=new NavigationController(f.client),abort=new AbortController();const result=nav.connect(abort.signal);abort.abort();release();await result;assert.notEqual(nav.getSnapshot().connection.status,'online');
});

// Browser Web IDL operations reject a client object as receiver. Arrow doubles
// and Node's fetch do not reproduce that constraint, so keep this a normal function.
function receiverSensitiveFixture(failure?: { path: string; status: number; body: unknown }) {
  const calls: { path: string; origin: string; method: string; credentials: RequestCredentials | undefined; redirect: RequestRedirect | undefined; cache: RequestCache | undefined }[] = [];
  const incompatibleReceivers: string[] = [];
  const requestFetch: typeof fetch = function (this: unknown, input, init) {
    const url = new URL(String(input));
    if (this !== undefined && this !== null && this !== globalThis) {
      incompatibleReceivers.push(url.pathname);
      return Promise.reject(new TypeError('Synthetic browser fetch: incompatible receiver'));
    }
    calls.push({ path: url.pathname, origin: url.origin, method: init?.method ?? 'GET', credentials: init?.credentials, redirect: init?.redirect, cache: init?.cache });
    if (failure?.path === url.pathname) return Promise.resolve(json(failure.body, failure.status));
    if (url.pathname === '/health') return Promise.resolve(json({ ok: true, service: 'zeroos-supervisor-api', launcherSessionValid: true, lifecycle: 'ready' }));
    if (url.pathname === '/session') return Promise.resolve(new Response(null, { status: 204 }));
    if (url.pathname === '/runtime/availability') return Promise.resolve(json(connectedAvailabilityFixture('ready', true)));
    if (url.pathname === '/coding/product/workspaces') return Promise.resolve(json({ ok: true, data: { items: [], nextCursor: null } }));
    throw new Error(`Unexpected synthetic route ${url.pathname}`);
  };
  return { client: new ProductClient(requestFetch), calls, incompatibleReceivers };
}
for (const inactive of [false, true]) test(`receiver-sensitive bootstrap completes once and preserves draft${inactive ? ' with NOT_ACTIVATED workspaces' : ''}`, async () => {
  const f = receiverSensitiveFixture(inactive ? { path: '/coding/product/workspaces', status: 409, body: { ok: false, code: 'NOT_ACTIVATED' } } : undefined);
  const nav = new NavigationController(f.client); nav.setDraft('unsent receiver regression draft');
  await Promise.all([nav.connect(), nav.connect()]);
  assert.deepEqual(f.incompatibleReceivers, [], 'session fetch must not receive ProductClient as this');
  assert.deepEqual(f.calls.map(call => call.path), ['/health', '/session', '/runtime/availability', '/coding/product/workspaces']);
  assert.ok(f.calls.every(call => call.origin === 'http://127.0.0.1:8787' && call.method === 'GET' && call.credentials === 'include' && call.cache === 'no-store'));
  assert.ok(f.calls.slice(0, 3).every(call => call.redirect === 'error'));
  const state = nav.getSnapshot();
  assert.equal(state.connection.status, 'online'); assert.equal(state.connection.observation?.lifecycle, 'ready');
  assert.equal(state.workspaces.error?.code ?? null, inactive ? 'NOT_ACTIVATED' : null);
  assert.equal(state.draft, 'unsent receiver regression draft');
});
for (const [path, status, body, code] of [
  ['/health', 200, { ok: true, service: 'foreign', launcherSessionValid: true }, 'UNKNOWN_SERVICE'],
  ['/session', 401, { ok: false }, 'AUTHORITY_DENIED'],
  ['/session', 403, { ok: false }, 'AUTHORITY_DENIED'],
  ['/runtime/availability', 401, { ok: false }, 'AUTHORITY_DENIED'],
  ['/runtime/availability', 200, { lifecycle: 'ready' }, 'SOURCE_UNAVAILABLE'],
  ['/runtime/availability', 200, { lifecycle: 'ready', acceptingAIRequests: 'yes' }, 'SOURCE_UNAVAILABLE'],
  ['/coding/product/workspaces', 401, { ok: false }, 'AUTHORITY_DENIED'],
  ['/coding/product/workspaces', 409, { ok: false, code: 'SOURCE_UNAVAILABLE' }, 'SOURCE_UNAVAILABLE'],
] as const) test(`receiver-sensitive refusal remains bounded: ${path} ${status} ${code} ${JSON.stringify(body)}`, async () => {
  const f = receiverSensitiveFixture({ path, status, body }), nav = new NavigationController(f.client); nav.setDraft('keep refusal draft');
  await nav.connect();
  assert.deepEqual(f.incompatibleReceivers, []);
  assert.equal(f.calls.at(-1)?.path, path);
  const state = nav.getSnapshot();
  assert.equal(state.connection.status, path === '/coding/product/workspaces' && code === 'SOURCE_UNAVAILABLE' ? 'online' : 'offline');
  assert.equal((path === '/coding/product/workspaces' ? state.workspaces.error : state.connection.error)?.code, code);
  assert.equal(state.draft, 'keep refusal draft');
});

test('only scheduled ZER0 history reads defer at shutdown and resume when running',async t=>{
 const {conversationFixture}=await import('./fixtures/zer0ConversationFixture');
 const {ConversationClient}=await import('../src/zer0/api/conversationClient');
 const {ConversationController}=await import('../src/zer0/state/conversationController');
 const {BuildController}=await import('../src/zer0/state/buildController');
 const {BuildClient}=await import('../src/zer0/api/buildClient');
 const f=await conversationFixture();t.after(f.dispose);
 const calls:string[]=[];
 let lifecycle='ready',hold=false,loseNext=false,release!:()=>void;
 const read:typeof fetch=async(input,init)=>{
  const url=new URL(String(input));
  if(url.pathname==='/runtime/availability')return json(connectedAvailabilityFixture(lifecycle, false));
  if(url.pathname==='/conversations'){
   calls.push(url.searchParams.get('refresh')??'explicit');
   if(loseNext){loseNext=false;throw new Error('Lost history response');}
   if(hold){hold=false;await new Promise<void>(r=>{release=r;});return json({ok:true,data:{deferred:true}});}
  }
  return f.fetcher(input,init);
 };
 const nav=new NavigationController(new ProductClient(read));
 const build=new BuildController(nav,new BuildClient(read));
 const chat=new ConversationController(nav,build,new ConversationClient(read));
 t.after(()=>{chat.dispose();build.dispose();});
 t.mock.timers.enable({apis:['setTimeout']});
 const tick=async()=>{t.mock.timers.tick(1500);for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
 chat.attach();await nav.connect();await chat.refresh();
 assert.deepEqual(calls,['explicit']);
 hold=true;await tick();
 assert.deepEqual(calls,['explicit','scheduled']);
 const explicit=chat.refresh();
 lifecycle='stopping';await nav.refreshLifecycle();
 release();await explicit;
 assert.deepEqual(calls,['explicit','scheduled','explicit'],'user request still owns one ordinary read');
 await tick();assert.equal(calls.length,3);
 lifecycle='off';await nav.refreshLifecycle();await tick();assert.equal(calls.length,3);
 lifecycle='active';await nav.refreshLifecycle();await tick();
 assert.deepEqual(calls,['explicit','scheduled','explicit','scheduled']);
 // A late server refusal during a still-READY view must preserve the display and draft.
 nav.setDraft('Keep this draft');
 hold=true;await tick();release();for(let i=0;i<6;i++)await new Promise(r=>setImmediate(r));
 assert.equal(chat.getSnapshot().error,null);assert.ok(chat.getSnapshot().workspace);
 assert.equal(chat.getSnapshot().stale,true);assert.equal(nav.getSnapshot().draft,'Keep this draft');
 await tick();assert.equal(chat.getSnapshot().stale,false);
 loseNext=true;await tick();
 assert.equal(chat.getSnapshot().stale,true);assert.match(chat.getSnapshot().error??'',/Lost history response/);
 hold=true;await tick();
 const formerView=chat.refresh(),beforeSwitch=calls.length;
 chat.detach();chat.attach();await chat.refresh();release();await formerView;
 assert.deepEqual(calls.slice(beforeSwitch),['explicit'],'the retired pane cannot queue a second read on the new view');
});

test('a reconnect in the same ZER0 pane revalidates history without ordinary OFF admission',async t=>{
 const {conversationFixture}=await import('./fixtures/zer0ConversationFixture');
 const {ConversationClient}=await import('../src/zer0/api/conversationClient');
 const {ConversationController}=await import('../src/zer0/state/conversationController');
 const {BuildClient}=await import('../src/zer0/api/buildClient');
 const {BuildController}=await import('../src/zer0/state/buildController');
 const f=await conversationFixture();t.after(f.dispose);
 let lifecycle='ready',available=true,defer=false,denied=false,hold=false,release!:()=>void;
 const reads:string[]=[];
 const fetcher:typeof fetch=async(input,init)=>{
  const url=new URL(String(input));
  if(url.pathname==='/runtime/availability'){
   if(!available)throw Error('fixture offline');
   return json(connectedAvailabilityFixture(lifecycle, false));
  }
  if(url.pathname==='/conversations'){
   const kind=url.searchParams.get('refresh')??'explicit';reads.push(kind);
   if(hold){hold=false;await new Promise<void>(r=>{release=r;});}
   if(denied)return json({ok:false,error:{message:'Fixture access ended.'}},403);
   if(kind==='scheduled'&&defer)return json({ok:true,data:{deferred:true}});
  }
  return f.fetcher(input,init);
 };
 const nav=new NavigationController(new ProductClient(fetcher)),build=new BuildController(nav,new BuildClient(fetcher));
 const chat=new ConversationController(nav,build,new ConversationClient(fetcher));
 t.after(()=>{chat.dispose();build.dispose();});
 const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
 const disconnect=async()=>{available=false;assert.equal(await nav.refreshLifecycle(),false);assert.ok(chat.getSnapshot().stale);available=true;};
 const reconnect=async()=>{assert.equal(await nav.refreshLifecycle(),true);await settle();};
 chat.attach();await nav.connect();await settle();
 assert.deepEqual(reads,['explicit']);
 await disconnect();
 lifecycle='off';defer=true;await reconnect();
 assert.deepEqual(reads,['explicit','scheduled']);
 assert.ok(chat.getSnapshot().stale);assert.equal(chat.getSnapshot().error,null);
 await chat.refresh();assert.equal(reads.at(-1),'explicit');assert.equal(chat.getSnapshot().stale,false);
 await disconnect();
 lifecycle='ready';await reconnect();
 assert.equal(reads.at(-1),'scheduled');assert.ok(chat.getSnapshot().stale,'server may already be OFF when the client sees READY');
 await disconnect();
 defer=false;await reconnect();assert.equal(reads.at(-1),'scheduled');assert.equal(chat.getSnapshot().stale,false);
 await disconnect();
 denied=true;await reconnect();
 assert.equal(reads.at(-1),'scheduled');assert.ok(chat.getSnapshot().stale);assert.match(chat.getSnapshot().error??'',/access ended/);
 await disconnect();
 denied=false;hold=true;await reconnect();
 const waiting=chat.refresh(),beforeLoss=reads.length;
 await disconnect();lifecycle='off';defer=true;await reconnect();
 release();await waiting;await settle();
 assert.equal(reads.length,beforeLoss,'an old manual request cannot issue ordinary work after connection loss');
 assert.ok(chat.getSnapshot().stale);
 await disconnect();
 denied=false;lifecycle='off';chat.detach();chat.attach();await reconnect();
 assert.equal(reads.at(-1),'explicit','a fresh attachment may deliberately open history while OFF');
 assert.equal(chat.getSnapshot().stale,false);
});


test('ZER0 connection and refresh request only the matched observation and refuse a legacy response', async () => {
  let response: unknown = availabilityV2Fixture;
  const requests: string[] = [];
  const client = new ProductClient(async input => {
    const url = new URL(String(input));
    if (url.pathname === '/health') return json({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true});
    if (url.pathname === '/session') return new Response(null, {status:204});
    requests.push(url.pathname+url.search);
    return json(response);
  });
  const modelStatusKey = JSON.stringify(['synthetic','loaded','synthetic','loaded',true]);
  assert.deepEqual(await client.connect(), {lifecycle:'ready',acceptingAIRequests:true,serviceAdmissionOpen:true,codingReadiness:'ready',modelStatusKey,sessionChanged:false});
  assert.deepEqual(await client.lifecycle(), {lifecycle:'ready',acceptingAIRequests:true,serviceAdmissionOpen:true,codingReadiness:'ready',modelStatusKey});
  response = {...availabilityFixture,lifecycle:'ready',acceptingAIRequests:true};
  await assert.rejects(client.lifecycle(), error => productFailure(error).code === 'SOURCE_UNAVAILABLE');
  await assert.rejects(client.connect(), error => productFailure(error).code === 'SOURCE_UNAVAILABLE');
  assert.deepEqual(requests, Array(4).fill('/runtime/availability?schema=2'));
});


test('Coding evidence refreshes while Chat stays absent and only read requests are made', async () => {
  const absentChat = {...availabilityV2Fixture, chat: {model:null, selection:'unset', compatibility:'unknown',
    fit:'unknown', admission:'unknown', residency:'unknown', readiness:'waiting'}, reasoning:'unknown', codingSharesChat:null};
  let status: unknown = {...absentChat, coding: {...absentChat.coding, readiness:'waiting', residency:'cold', admission:'unknown'}};
  const methods: string[] = [];
  const client = new ProductClient(async (input, init) => {
    methods.push(init?.method ?? 'GET');
    const url = new URL(String(input));
    if (url.pathname === '/health') return json({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true});
    if (url.pathname === '/session') return new Response(null, {status:204});
    if (url.pathname === '/runtime/availability') return json(status);
    return json({ok:true,data:{items:[],nextCursor:null}});
  });
  const navigation = new NavigationController(client);
  await navigation.connect();
  assert.equal(navigation.getSnapshot().connection.observation?.serviceAdmissionOpen, true);
  assert.equal(navigation.getSnapshot().connection.observation?.codingReadiness, 'waiting');
  assert.equal(navigation.getSnapshot().connection.observation?.acceptingAIRequests, false);
  status = absentChat;
  assert.equal(await navigation.refreshLifecycle(), true);
  assert.equal(navigation.getSnapshot().connection.observation?.codingReadiness, 'ready');
  assert.equal(navigation.getSnapshot().connection.observation?.acceptingAIRequests, false);
  assert.ok(methods.every(method => method === 'GET'));
});

test('a document hidden inside an attached ZER0 pane suspends only scheduled history reads', async t => {
 const {conversationFixture}=await import('./fixtures/zer0ConversationFixture');
 const {ConversationClient}=await import('../src/zer0/api/conversationClient');
 const {ConversationController}=await import('../src/zer0/state/conversationController');
 const {BuildClient}=await import('../src/zer0/api/buildClient');
 const {BuildController}=await import('../src/zer0/state/buildController');
 const f=await conversationFixture();t.after(f.dispose);
 const reads:string[]=[];
 let release:(()=>void)|undefined, holdNext=false, lifecycle='ready';
 const fetcher:typeof fetch=async(input,init)=>{
  const url=new URL(String(input));
  if(url.pathname==='/runtime/availability')return json(connectedAvailabilityFixture(lifecycle,false));
  if(url.pathname==='/conversations'){
   reads.push(url.searchParams.get('refresh')??'explicit');
   if(holdNext){holdNext=false;await new Promise<void>(resolve=>{release=resolve;});}
  }
  return f.fetcher(input,init);
 };
 const nav=new NavigationController(new ProductClient(fetcher)),build=new BuildController(nav,new BuildClient(fetcher));
 const chat=new ConversationController(nav,build,new ConversationClient(fetcher));
 t.after(()=>{chat.dispose();build.dispose();});
 t.mock.timers.enable({apis:['setTimeout']});
 const settle=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
 const interval=async()=>{t.mock.timers.tick(1500);await settle();};
 const visible=(value:boolean)=>chat.setHistoryVisible(value);
 chat.attach();await nav.connect();await settle();
 await interval();await interval();await interval();
 assert.deepEqual(reads,['explicit','scheduled','scheduled','scheduled']);
 holdNext=true;await interval();assert.ok(release);
 visible(false);
 const manual=chat.refresh();
 release();await manual;
 assert.deepEqual(reads.slice(-2),['scheduled','explicit'],'a manual read queued behind the in-flight poll still completes');
 nav.setDraft('Keep my work');
 const before=reads.length;
 await interval();await interval();await interval();
 assert.equal(reads.length,before,'three hidden intervals issue zero full-history requests');
 nav.pauseContent('Revalidating');
 await nav.connect();await settle();
 assert.equal(reads.length,before,'a reconnect while still hidden does not resume polling');
 visible(true);visible(true);await settle();
 assert.deepEqual(reads.slice(before),['scheduled'],'one immediate, lifecycle-guarded read on return');
 assert.equal(nav.getSnapshot().draft,'Keep my work');
 await interval();assert.deepEqual(reads.slice(before),['scheduled','scheduled']);
 visible(false);lifecycle='off';await nav.refreshLifecycle();
 visible(true);await interval();
 assert.equal(reads.length,before+2,'revealing an OFF window cannot start a history read');
 chat.detach();visible(false);visible(true);await interval();
 assert.equal(reads.length,before+2,'detached views stay dormant');
 lifecycle='ready';await nav.refreshLifecycle();chat.attach(false);
 await interval();assert.equal(reads.length,before+2,'mounting a hidden document cannot send a full-history read');
 await chat.refresh();assert.deepEqual(reads.slice(before+2),['explicit'],'deliberate requests on an attached view still work');
 lifecycle='off';await nav.refreshLifecycle();visible(true);await settle();
 assert.equal(reads.length,before+3,'an explicit open while hidden already satisfied initial history admission');
 chat.detach();chat.attach(false);await interval();
 assert.equal(reads.length,before+3);
 visible(true);await settle();
 assert.deepEqual(reads.slice(before+3),['explicit'],'a fresh pane opened while hidden retains its first ordinary history open, even while OFF');
 visible(false);visible(true);await interval();
 assert.equal(reads.length,before+4,'subsequent foreground returns while OFF never repeat the ordinary open');
});

for (const swap of ['cold','loaded'] as const)
test('displayed model follows a '+swap+' Chat replacement even when Send eligibility stays the same', async t => {
  const {TaskController}=await import('../src/zer0/state/taskController');
  const {ConnectionClient}=await import('../src/zer0/api/connection');
  const {modelStatusLabel}=await import('../src/zer0/context/ModelStatusMenu');
  const view=structuredClone(availabilityV2Fixture);
  view.chat={...view.chat,model:'Chat-8B'};
  view.reasoning='unknown';
  view.coding.model='Code-14B';
  view.codingSharesChat=false;
  let reads=0;
  const request:typeof fetch=async(input,init)=>{
    assert.equal(init?.method,'GET');
    const url=new URL(String(input));
    if(url.pathname==='/health')return json({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true});
    if(url.pathname==='/session')return new Response(null,{status:204});
    assert.equal(url.pathname+url.search,'/runtime/availability?schema=2');
    reads++;return json(view);
  };
  const nav=new NavigationController(new ProductClient(request));
  nav.setConversationMode();
  const task=new TaskController(nav,undefined,undefined,new ConnectionClient(request));
  t.after(task.dispose);
  const connection=()=>nav.getSnapshot().connection;
  const label=()=>modelStatusLabel({connection:connection(),readiness:task.getSnapshot().readiness,loading:task.getSnapshot().readinessLoading});
  await nav.connect();
  await task.refreshReadiness();
  assert.equal(label(),'Chat-8B · Model loaded');
  nav.setDraft('Keep this draft');
  const admission=nav.getAdmissionContext();
  // Mirror the visible, online ZER0Shell effect which observes connection.observation by identity.
  const poll=async()=>{
    const previous=connection().observation;
    assert.equal(await nav.refreshLifecycle(),true);
    assert.equal(connection().observation?.acceptingAIRequests,true);
    if(previous!==connection().observation)await task.refreshReadiness();
  };
  view.chat.model='Chat-9B';
  if(swap==='cold')Object.assign(view.chat,{residency:'cold',readiness:'waiting',admission:'unknown'});
  await poll();
  assert.equal(label(),swap==='cold'?'Chat-9B · Model not loaded':'Chat-9B · Model loaded');
  Object.assign(view.chat,{residency:'loaded',readiness:'ready',admission:'admitted'});
  await poll();
  assert.equal(label(),'Chat-9B · Model loaded');
  view.coding.model='Code-32B';
  await poll();
  assert.equal(task.getSnapshot().readiness?.observation?.codingModel,'Code-32B');
  const before=reads,stable=connection().observation;
  await poll();await poll();
  assert.equal(reads-before,2,'unchanged polls must not trigger additional status reads');
  assert.equal(connection().observation,stable);
  assert.equal(nav.getAdmissionContext(),admission);
  assert.equal(nav.getSnapshot().draft,'Keep this draft');
});
