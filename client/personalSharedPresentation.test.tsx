/** Synthetic render-only qualification: no services, storage, network or mounted browser. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFile} from 'node:fs/promises';
import {PersonalInterface,personalPlaces,createPresentationFence} from '../personal/ui/sharedPresentation';
import type {VerifiedContext} from '../personal/ui/capabilityView';
const context:VerifiedContext={principal:'person_'+'a'.repeat(32) as VerifiedContext['principal'],label:'Personal',displayName:'Alice <script>alert(1)</script>',sessionId:'s_abcdefghijkl',repliesAvailable:true,features:{chat:true,projects:true,library:false,memory:false,imagine:false}};
const management={version:1,grantRevision:1,actions:['users.list'] as const};
function render(c:VerifiedContext, rows:unknown[]=[],entryChat?:string){const idle={disabled:false};const snapshot={entryChat,confirmed:true,context:c,status:'Signed in.',availability:'',rows,projects:[],create:idle,refresh:idle,logout:idle,projectSelect:{value:'',options:[]},projectName:{value:''},projectCreate:idle,management:null};return renderToStaticMarkup(<PersonalInterface store={{get:()=>snapshot,subscribe:()=>()=>{},sync(){}} as never} client={{} as never} onError={()=>{}}/>);}
test('Personal renders the actual zeroOS sidebar, canvas, identity and empty Chat surfaces',()=>{
 const html=render(context);for(const value of ['zero-shell','w-[272px]','zero-sidebar-identity','zero-new-chat','data-sidebar-section="recents"','zero-identity','zero-chat-layout','zero-chat-empty'])assert.ok(html.includes(value),value);
 assert.match(html,/Alice &lt;script&gt;alert\(1\)&lt;\/script&gt;/);assert.doesNotMatch(html,/<script>|Admin|Power|Recovery|Imagine|BioVault|Library|Reasoning/);
 assert.match(html,/Choose New chat/);assert.doesNotMatch(html,/aria-label="Send"/,'no invented composer or send before explicit New chat');
});
test('granted and implemented intersection keeps existing Super consumers but never fabricates advanced features',()=>{
 assert.deepEqual(personalPlaces(null),[]);assert.deepEqual(personalPlaces(context),['chat','history','projects','settings']);
 assert.deepEqual(personalPlaces({...context,features:{...context.features!,chat:false}}),['projects','settings']);
 assert.deepEqual(personalPlaces({...context,features:{...context.features!,projects:false}}),['chat','history','settings']);
 assert.deepEqual(personalPlaces({...context,super:true}),['chat','history','projects','settings'],'Super without current management projection is closed');
 assert.deepEqual(personalPlaces({...context,super:true,management:management as never,features:{chat:false,projects:false,library:true,memory:true,imagine:true}}),['users','models','telemetry','system-memory','logs','settings']);
 const html=render({...context,features:{...context.features!,chat:false}});assert.doesNotMatch(html,/New chat|Search chats|Recents/);assert.match(html,/Projects/);
});
test('both host and Personal consume extracted presentation; private view imports no host authority/store',async()=>{
 const read=(name:string)=>readFile(new URL('../'+name,import.meta.url),'utf8');
 for(const [host,shared] of [['AppShell','Shell'],['Sidebar','Shell'],['TopBar','Shell'],['RoleSwitcher','Shell'],['ChatPane','Chat'],['Composer','Chat']])assert.match(await read('src/components/zeroos/'+host+'.tsx'),new RegExp("from './presentation/"+shared+"'"));
 const personal=await read('personal/ui/sharedPresentation.tsx');assert.match(personal,/presentation\/Shell/);assert.match(personal,/presentation\/Chat/);assert.doesNotMatch(personal,/useZeroOS|studioAccess|127\.0\.0\.1|lifecycleApi/);
 for(const shared of ['Shell','Chat'])assert.doesNotMatch(await read('src/components/zeroos/presentation/'+shared+'.tsx'),/useZeroOS|studioAccess|\bfetch\(|localStorage|conversationApi/);
});

 test('presentation fence rejects detached and superseded handlers before touching controller nodes',()=>{
 let confirmed=true,calls=0;const fence=createPresentationFence(()=>confirmed),scope=fence.current();const node={isConnected:true} as HTMLElement;
 assert.equal(fence.run(scope,node,()=>calls++),true);assert.equal(calls,1);
 assert.equal(fence.run(scope,{isConnected:false} as HTMLElement,()=>calls++),false);
 fence.invalidate();assert.equal(fence.run(scope,node,()=>calls++),false);
 const next=fence.current();confirmed=false;assert.equal(fence.run(next,node,()=>calls++),false);
 confirmed=true;assert.equal(fence.run(next,node,()=>calls++),true);assert.equal(calls,2);
 });

test('every signed-in person has baseline Settings without Super host-settings authority',()=>{
 assert.ok(personalPlaces(context).includes('settings'));
 assert.match(render(context),/>Settings</);
});

test('appearance preferences use host values, persist per person only, and tolerate denied storage',async()=>{
 const {readAppearancePreferences,saveAppearancePreferences}=await import('../personal/ui/appearancePreferences');
 const values=new Map<string,string>(),storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};
 assert.equal(saveAppearancePreferences(storage,'person_a',{theme:'light',appearance:'boreal'}),true);
 assert.deepEqual(readAppearancePreferences(storage,'person_a'),{theme:'light',appearance:'boreal'});
 assert.deepEqual(readAppearancePreferences(storage,'person_b'),{theme:'dark',appearance:'steel'});
 assert.equal(values.has('zeroos-local-v5'),false,'never writes a host Zustand snapshot');
 assert.deepEqual(Object.keys(JSON.parse([...values.values()][0])).sort(),['appearance','theme','version']);
 assert.equal(saveAppearancePreferences(undefined,'person_a',{theme:'dark',appearance:'steel'}),false);
 assert.deepEqual(readAppearancePreferences({getItem:()=>{throw Error('blocked');},setItem(){}},'person_a',true),{theme:'light',appearance:'steel'});
 const {AppearanceControls}=await import('../src/components/zeroos/presentation/Appearance');
 const html=renderToStaticMarkup(<AppearanceControls theme="dark" setTheme={()=>{}} appearance="boreal" setAppearance={()=>{}}/>);
 assert.match(html,/aria-label="Theme"/);assert.match(html,/Metallic/);assert.match(html,/Boreal/);
 const host=await readFile(new URL('../src/components/zeroos/workspace.tsx',import.meta.url),'utf8');assert.match(host,/<AppearanceControls/);
});

test('host and Personal share own-history title, recent ordering and message search policies',async()=>{
 const {matchesChatSearch,snippetFor,recentFirst}=await import('../src/lib/zeroos/chatListPresentation');
 const {titleAfterUserMessage}=await import('../src/lib/zeroos/chatTitle');
 const rows=[{id:'old',updatedAt:1,title:'Older title',messages:[{content:'body contains needle'}]},{id:'new',updatedAt:9,title:'Newest title',messages:[]}];
 assert.deepEqual(rows.slice().sort(recentFirst).map(r=>r.id),['new','old']);assert.equal(matchesChatSearch(rows[0],'needle'),true);assert.equal(matchesChatSearch(rows[1],'needle'),false);assert.match(snippetFor(rows[0],'needle'),/needle/);
 assert.equal(titleAfterUserMessage('New Chat',0,'A'.repeat(60)),'A'.repeat(48));assert.equal(titleAfterUserMessage('Manual name',2,'Different'),'Manual name');
 const read=(name:string)=>readFile(new URL('../'+name,import.meta.url),'utf8');
 assert.match(await read('src/lib/zeroos/store/conversationSlice.ts'),/titleAfterUserMessage\(c.title, c.messages.length, text\)/);
 assert.match(await read('src/components/zeroos/workspace.tsx'),/matchesChatSearch/);assert.match(await read('src/components/zeroos/Sidebar.tsx'),/ChatActionsButton/);
 assert.match(await read('personal/ui/sharedPresentation.tsx'),/ConversationRow/);
 assert.match(await read('personal/ui/conversationRow.tsx'),/ChatActionsButton/);
});

test('pending Personal turn renders a polite Thinking indicator immediately after saved history',()=>{
 const node={querySelector:()=>null,querySelectorAll:()=>[]};
 const row={id:'test',title:'Question',node,draft:{value:'',disabled:false},send:{disabled:true},stop:{hidden:false,disabled:false},messages:[{user:true,text:'A saved question',notes:[]}],thinking:true};
 const pending=render(context,[row],row.id);
 assert.match(pending,/A saved question[\s\S]*?<p[^>]+role="status"[^>]*>Thinking…<\/p>[\s\S]*?aria-label="New message"/);
 assert.doesNotMatch(render(context,[{...row,thinking:false}],row.id),/Thinking…/);
});

test('keyboard users can move among the available conversation menu commands without activating them', async()=>{
 const {navigateConversationMenu}=await import('../personal/ui/sharedPresentation');
 const doc={activeElement:null as unknown};
 const enabled=['Rename conversation','Pin','Archive','Delete'].map(label=>({label,focus(){doc.activeElement=this;}}));
 const menu={ownerDocument:doc,querySelectorAll(selector:string){
   assert.equal(selector,'button[role="menuitem"]:not(:disabled)');return enabled;
 }};
 const press=(key:string)=>{let handled=false;navigateConversationMenu({key,currentTarget:menu,preventDefault(){handled=true;},stopPropagation(){}} as never);return handled;};
 enabled[0].focus();
 assert.equal(press('ArrowDown'),true);assert.equal(doc.activeElement,enabled[1]);
 assert.equal(press('End'),true);assert.equal(doc.activeElement,enabled[3]);
 press('ArrowDown');assert.equal(doc.activeElement,enabled[0]);
 press('ArrowUp');assert.equal(doc.activeElement,enabled[3]);
 press('Home');assert.equal(doc.activeElement,enabled[0]);
 assert.equal(press('Enter'),false,'native Enter still activates the focused real action');
 assert.equal(press(' '),false);
});

test('the current host and Personal navigation destination is announced once per navigation list',async()=>{
 const {NavButton}=await import('../src/components/zeroos/presentation/Shell');
 const html=renderToStaticMarkup(<><NavButton active onClick={()=>{}}>Chat</NavButton><NavButton onClick={()=>{}}>Settings</NavButton></>);
 assert.equal((html.match(/aria-current="page"/g)??[]).length,1);
 assert.match(html,/aria-current="page"[^>]*>Chat<\/button>/);
});

test('Personal availability has one announcement and keeps baseline Projects while an optional feature is off',async t=>{
 const {personalPageFixture}=await import('../server/personalPage.fixture');
 for(const available of [false,true]){
  const fixture=await personalPageFixture(t,available?async()=>{throw Error('No generation in this test');}:undefined);
  const page=await fixture.enrolled(),person=await fixture.f.ensurePerson();
  const account=fixture.f.identity.hostUsersView(fixture.f.admin,fixture.f.binding).people.find(p=>p.id===person.id)!;
  await fixture.f.identity.hostManage(fixture.f.admin,{action:'set-feature',targetId:person.id,accountRevision:account.accountRevision,remoteRevision:account.remoteRevision,rolesRevision:account.rolesRevision,feature:'imagine',on:false},fixture.f.binding);
  page.events.get('pagehide')!();const reopened=await fixture.page();
  assert.equal(reopened.node('content').hidden,false);
  const status=reopened.node('status').textContent, availability=reopened.node('reply-availability').textContent;
  assert.equal(status,'Signed in.','fallback status carries sign-in only');
  assert.equal((render(context).match(/signed in/gi)??[]).length,1,'shared header already announces sign-in');
  assert.match(availability,available?/local model/:/switched off/);
  assert.doesNotMatch(availability,/Projects/i);
 }
});

test('Super system status distinguishes unavailable telemetry, unloaded models and loaded models without names',async()=>{
 const {personalModelStatus}=await import('../personal/ui/sharedPresentation');
 const base={state:'ready',contextWindowTokens:null,lastGenerationTps:null,lastInferencePeakGb:null};
 assert.equal(personalModelStatus(null),'Unavailable');
 assert.equal(personalModelStatus({...base,loaded:false,model:'configured-model'}),'None loaded');
 assert.equal(personalModelStatus({...base,loaded:true,model:null}),'Loaded · name unavailable');
 assert.equal(personalModelStatus({...base,loaded:true,model:'model-name'}),'model-name');
});

test('enrollment instructions distinguish opening an invitation link from typing its code',async()=>{
 const html=await readFile(new URL('../personal/index.html',import.meta.url),'utf8');
 assert.match(html,/Open the invitation link|open the link/i);
 assert.match(html,/<label>Invitation code<input id="invitation"[^>]+type="password"/);
 assert.match(html,/Mac admin approves/);
});

test('reusing an empty Personal draft honors its selected Project without moving typed text',async t=>{
 const {personalPageFixture}=await import('../server/personalPage.fixture');
 const fixture=await personalPageFixture(t),page=await fixture.enrolled();
 page.node('project-name').value='Fixture project';page.click(page.node('create-project'));
 const select=page.node('project-select'),create=page.node('create-text');
 await page.wait(()=>select.children.length===2&&!create.disabled);
 const project=select.children[1].value;
 select.value='';page.click(create);
 const id=page.row().querySelector('.reply-send')!.dataset.replySend;
 select.value=project;page.click(create);
 assert.equal(page.row().dataset.project,'true','chosen Project applies to an already open empty draft');
 const composer=page.row().querySelector('.reply-draft')!;
 composer.value='Unsent text';composer.oninput!();
 select.value='';page.click(create);
 assert.equal(page.row().dataset.project,'true');
 assert.equal(page.row().querySelector('.reply-draft')!.value,'Unsent text');
 assert.match(page.node('status').textContent,/current draft/i);
 assert.equal(page.row().querySelector('.reply-send')!.dataset.replySend,id);
 composer.value='';composer.oninput!();
 select.value='';page.click(create);
 assert.equal(page.row().dataset.project,'false','explicitly choosing No Project also works');
 select.value=project;page.click(create);
 assert.equal((await fixture.request('GET','/conversations?access=user')).workspace.conversations.length,0);
 page.row().querySelector('.legacy-draft')!.value='Save in chosen project';
 page.click(page.row().querySelector('.save-text')!);
 await page.wait(()=>page.node('status').textContent==='Text saved.');
 const saved=(await fixture.request('GET','/conversations?access=user')).workspace.conversations;
 assert.deepEqual(saved.map((row:any)=>[row.id,row.projectId]),[[id,project]]);
});


test('Supervisor System group contains only supported granted actions; ordinary accounts have no System group',()=>{
 const ordinary=render(context);assert.doesNotMatch(ordinary,/>System<|>System status<|>Shared settings<|>Users &amp; Access</);
 const superHtml=render({...context,super:true,management:management as never});
 for(const label of ['System','Models','Memory','Logs','Users &amp; Access'])assert.ok(superHtml.includes('>'+label+'<'),label);
 assert.doesNotMatch(superHtml,/>BioVault<|>Network<|>Security<|>Shared settings<|Workspace name|>Recovery<|>Power<|>Coding Agent</);
 assert.doesNotMatch(render({...context,super:true}),/>System<|>Shared settings</,'role alone cannot invent management availability');
});


test('remote System removes the redundant writable settings panel without deleting the compatibility contract',async()=>{
 const source=await readFile(new URL('../personal/ui/sharedPresentation.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(source,/host-settings|Workspace name|\/settings\/ordinary/);
 const contract=await readFile(new URL('../shared/contracts/helper2Rb3.ts',import.meta.url),'utf8');
 assert.match(contract,/workspaceName: string/);
});

// The monitor uses only synthetic projections and injected readers/timers: no sockets, models or owner files.
const monitorFixture = () => ({version:1,at:100_000,status:{lifecycle:'ready',acceptingAIRequests:true,recovery:'idle',health:'ok'},model:{state:'ready',loaded:true,model:'FixtureModel',contextWindowTokens:8192,lastGenerationTps:12.5,lastInferencePeakGb:4.25},workloads:{at:100_000,activeMode:'chat',models:[{capability:'chat',model:'FixtureModel',loaded:true},{capability:'image',model:'FixtureImage',loaded:false}]},system:{ram:{totalGb:24,usedGb:12,headroomPct:50,pressureLevel:'normal'},storage:null,performance:{version:1,source:'macmon',nominalIntervalMs:5000,staleAfterMs:15000,window:{maxSamples:120,maxAgeMs:600000,scope:'process'},metrics:{cpuActivityPct:{value:20,unit:'%',minimum:10,peak:80,observedAt:100_000,from:40_000,samples:12},ramUsedGiB:{value:12,unit:'GiB',minimum:10,peak:14,observedAt:100_000,from:40_000,samples:12}}}},logs:[{id:'one',at:'2026-11-07T12:00:00Z',source:'runtime',level:'INFO',message:'A sanitized entry <script>not code</script>'}],logsWithheld:false,activity:[{id:'event',at:100_000,kind:'signed-in',title:'Signed in',detail:'Registered account',result:'confirmed'}]}) as import('../shared/contracts/helper2Rb3').SuperTelemetry;

test('Supervisor monitoring renders supported server measurements and models without mutable Admin controls',async()=>{
 const {SystemPresentation}=await import('../personal/ui/personalSystem');
 const data=monitorFixture(),snapshot={data,busy:false,error:'',now:100_000};
 const page=(place:import('../personal/ui/personalSystem').SystemPlace)=>renderToStaticMarkup(<SystemPresentation place={place} snapshot={snapshot} refresh={()=>{}}/>);
 const overview=page('telemetry');
 for(const value of ['CPU activity','Min 10','Peak 80','macmon','120 samples','10 minutes','FixtureModel','12.5 tok/s','Read-only'])assert.ok(overview.includes(value),value);
 assert.doesNotMatch(overview,/GPU activity|CPU temperature|System power|Total unified memory/,'unsupported metrics do not become empty cards');
 const models=page('models');
 for(const value of ['Main Assistant','Image Generation','FixtureImage','Not loaded','8,192 tokens','4.3 GiB'])assert.ok(models.includes(value),value);
 for(const place of ['models','telemetry','system-memory','logs'] as const) assert.doesNotMatch(page(place),/<input|<select|<form|Load model|Unload model|Shut down|Start zeroOS|Workspace name|Shared settings|127\.0\.0\.1/);
 assert.match(page('system-memory'),/System-wide macOS memory/);
 const logs=page('logs');assert.match(logs,/Sanitized/);assert.match(logs,/Access activity/);assert.match(logs,/&lt;script&gt;not code&lt;\/script&gt;/);assert.doesNotMatch(logs,/<script>/);
 data.logsWithheld=true;assert.doesNotMatch(page('logs'),/A sanitized entry/);assert.match(page('logs'),/withheld by the server/);
 snapshot.now=116_000;assert.match(page('telemetry'),/Stale sample/,'age marks a formerly fresh sample stale');
 data.system.performance!.metrics.cpuActivityPct!.stale=true;snapshot.now=100_000;assert.match(page('telemetry'),/Stale sample/,'server stale flag survives a client clock behind the server');
 data.workloads!.activeMode=null;
 for(const place of ['models','telemetry'] as const){assert.match(page(place),/Not reported/,'unknown workload is not asserted idle');assert.doesNotMatch(page(place),/>Idle</);}
});

test('MLX reply peak is labelled with its source and scope, never as whole-Mac memory, and hidden when not measured',async()=>{
 const {SystemPresentation}=await import('../personal/ui/personalSystem');
 const data=monitorFixture();
 const page=(place:import('../personal/ui/personalSystem').SystemPlace)=>renderToStaticMarkup(<SystemPresentation place={place} snapshot={{data,busy:false,error:'',now:100_000}} refresh={()=>{}}/>).replaceAll('&#x27;',"'");
 for(const place of ['models','system-memory'] as const){
  const html=page(place);assert.match(html,/Last MLX reply peak/);assert.match(html,/4\.3 GiB/);assert.match(html,/not this Mac's total memory/);
  assert.doesNotMatch(html,/Last inference peak/);
 }
 assert.match(page('system-memory'),/oMLX Coding replies do not report one/);
 for(const unmeasured of [0,null]){
  data.model!.lastInferencePeakGb=unmeasured as never;
  for(const place of ['models','system-memory'] as const)assert.doesNotMatch(page(place),/MLX reply peak/,`${unmeasured} is not shown as a measurement`);
 }
 const admin=await readFile(new URL('../src/components/zeroos/system/RamPolice.tsx',import.meta.url),'utf8');
 assert.match(admin,/Last MLX reply peak · \{ram\.runtime\.lastInferencePeakGb\.toFixed\(2\)\} GiB \(MLX worker only, not whole Mac\)/);
 const models=await readFile(new URL('../src/components/zeroos/workspace.tsx',import.meta.url),'utf8');
 assert.match(models,/`Last MLX reply peak \$\{lastReplyPeakGb\.toFixed\(1\)\} GiB`/);
 assert.doesNotMatch(admin+models,/Last inference peak|GB peak`/);
});

test('Supervisor Models distinguishes an unavailable observation from an empty model list',async()=>{
 const {SystemPresentation}=await import('../personal/ui/personalSystem');
 const data=monitorFixture();data.model=null;delete data.workloads;
 const html=renderToStaticMarkup(<SystemPresentation place="models" snapshot={{data,busy:false,error:'',now:100_000}} refresh={()=>{}}/>);
 assert.match(html,/Model status is currently unavailable/);assert.doesNotMatch(html,/No model loaded|>Idle</);
});

test('Supervisor monitor does not overlap refreshes or publish after scope loss, hiding or disposal',async()=>{
 const {createSystemMonitor}=await import('../personal/ui/systemMonitor');
 type Telemetry=import('../shared/contracts/helper2Rb3').SuperTelemetry;
 let admitted=true,calls=0,now=100_000;
 const requests:Array<{resolve:(value:Telemetry)=>void;reject:(error:unknown)=>void}>=[];
 const scheduled=new Map<number,()=>void>();let id=0;
 const errors:unknown[]=[];
 const monitor=createSystemMonitor({read:()=>{calls++;return new Promise<Telemetry>((resolve,reject)=>requests.push({resolve,reject}));},admitted:()=>admitted,onError:e=>errors.push(e),now:()=>now,schedule:fn=>{scheduled.set(++id,fn);return id as unknown as ReturnType<typeof setTimeout>;},cancel:timer=>{scheduled.delete(timer as unknown as number);}});
 const settle=async()=>{await Promise.resolve();await Promise.resolve();};
 const fire=()=>{const entry=scheduled.entries().next().value!;scheduled.delete(entry[0]);entry[1]();};
 monitor.start();void monitor.refresh();assert.equal(calls,1);assert.equal(monitor.snapshot().busy,true);
 requests[0].resolve(monitorFixture());await settle();assert.equal(monitor.snapshot().data?.model?.model,'FixtureModel');assert.equal(scheduled.size,1);
 fire();assert.equal(calls,2);monitor.visibility(false);assert.equal(monitor.snapshot().data,null);assert.equal(scheduled.size,0);
 monitor.visibility(true);assert.equal(calls,2,'foreground cannot overlap the old outstanding request');
 requests[1].resolve(monitorFixture());await settle();assert.equal(monitor.snapshot().data,null,'hidden-generation response stays discarded');
 fire();admitted=false;requests[2].resolve(monitorFixture());await settle();assert.equal(monitor.snapshot().data,null);assert.equal(scheduled.size,0);
 admitted=true;void monitor.refresh();requests[3].reject(Error('Access refused'));await settle();assert.equal(monitor.snapshot().data,null);assert.equal(errors.length,1);assert.equal(monitor.snapshot().error,'Access refused');
 now=120_000;fire();monitor.stop();requests[4].resolve(monitorFixture());await settle();assert.equal(monitor.snapshot().data,null);assert.equal(scheduled.size,0);assert.equal(monitor.snapshot().busy,false);
});

test('remote System observer uses only the sanitized read contract and no host hooks or persistence',async()=>{
 const source=await readFile(new URL('../personal/ui/personalSystem.tsx',import.meta.url),'utf8');
 assert.match(source,/client.read\('\/status\/telemetry'\)/);
 assert.doesNotMatch(source,/client.write|useZeroOS|studioAccess|lifecycleApi|localStorage|\/identity\/|getRamPoliceStatus|getSupervisorStatus/);
 const observer=await readFile(new URL('../personal/ui/systemMonitor.ts',import.meta.url),'utf8');
 assert.doesNotMatch(observer,/fetch\(|localStorage|writeFile|\/identity\//);
});

 test('remote Users and Access is inside the shared styling boundary',async()=>{
 const source=await readFile(new URL('../personal/ui/sharedPresentation.tsx',import.meta.url),'utf8');
 assert.match(source,/data-users-access[^>]*><ExistingNode node=\{s.management\}/);
 });
 test('normal conversation composer centers the input and send button in the available body',()=>{
 const row={id:'test',title:'Question',node:{querySelector:()=>null,querySelectorAll:()=>[]},draft:{value:'',disabled:false},send:{disabled:false},stop:{hidden:true,disabled:false},messages:[],thinking:false};
 assert.match(render(context,[row],row.id),/class="flex min-w-0 flex-1 items-center gap-2"/);
 });
