import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {type NetworkPageProps,NetworkProfilePresentation,NetworkPagePresentation,NetworkView} from '../src/components/zeroos/system/Network';
import {stubNetworkStatus} from '../src/lib/zeroos/networkStatusSource';
import {S8_COPY} from '../src/components/zeroos/system/easySetupCopy';
import {createPrivateConnectionApi} from '../src/lib/zeroos/privateConnectionApi';
import type {PrivateConnectionInput,PrivateConnectionView} from '../shared/contracts/privateConnection';
import {PendingPhoneSetup} from '../src/components/zeroos/PendingPhoneSetup';
import {harness,words,elements,settle} from './phase2dUiHarness';
import {studioAccess} from '../src/lib/zeroos/studioAccess';
import {useZeroOS} from '../src/lib/zeroos/store';
const access={phase:'allowed' as const,enabled:true,admin:true,reachable:true,generation:1,sessionId:'synthetic',account:'test',message:''};
const browserSource={kind:'stub' as const,load:async()=>stubNetworkStatus('not-set-up'),phones:async()=>null,removePhone:async()=>{assert.fail();}};
function renderBrowserAddress() {
 const page=NetworkView({source:browserSource});
 assert.equal(page.type,NetworkPagePresentation);
 return page.props as NetworkPageProps;
}
const profile:PrivateConnectionInput={version:1,origin:'https://alpha.test:8443',rpId:'alpha.test',bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}};
const view:PrivateConnectionView={status:'ready',root:'/synthetic/root',storeId:'ba7b1fa0-87c6-4e2d-b6d1-a8d7d9ba2ae3',epoch:1,revision:3,configurationSha256:'1'.repeat(64),profile:null,legacyOrigin:null};
const render=(v:PrivateConnectionView|null,message='',busy=false)=>renderToStaticMarkup(createElement(NetworkProfilePresentation,{view:v,draft:profile,busy,message,onDraft(){},onRefresh(){},onSave(){},onCancel(){},onRoute(){}}));
// Network A5.1-1: the whole page, OFF screen (editable) unless configurationAllowed is false.
const renderPage=(v:PrivateConnectionView|null,configurationAllowed=true,advanced=true)=>renderToStaticMarkup(createElement(NetworkPagePresentation,{view:v,draft:profile,busy:false,message:'',onDraft(){},onRefresh(){},onSave(){},onCancel(){},onRoute(){},configurationAllowed,status:stubNetworkStatus('ready'),statusFailed:false,phones:[],advanced,onAdvanced(){},onRunChecks(){},removing:null,onRemoveAsk(){},onRemoveConfirm(){},phoneMessage:''}));
test('Browser address (expert) card labels host fields and separates unknown, saved and next start',()=>{
 const tree=NetworkProfilePresentation({view,draft:profile,busy:false,message:'',onDraft(){},onRefresh(){},onSave(){},onCancel(){}}),closed=elements(tree).find(e=>e.type==='details'&&words(e).startsWith('Browser address (expert)'));assert.ok(closed,'manual editing has a default-closed disclosure');assert.equal('open' in closed.props,false);assert.match(words(closed),/Secure address/);assert.match(words(closed),/Save, used at next start/);
 const html=render(view);assert.match(html,/Secure address/);assert.match(html,/Sign-in name/);assert.match(html,/Bind address/);assert.match(html,/Private key file/);assert.match(html,/No browser address saved yet/);assert.doesNotMatch(html,/role="status"|Tailscale executable.*detected/);
 const accepted=render({...view,status:'restart-required',profile:{...profile,storeId:view.storeId}});assert.match(accepted,/Saved\. Used at next start\./);assert.match(accepted,/disabled/);assert.doesNotMatch(accepted,/Connected|Service running/);
 const failed=render(null,"zeroOS couldn't read the saved network settings. Run checks again; if it stays, restart zeroOS.");assert.match(failed,/role="status"/);assert.match(failed,/couldn(?:'|&#x27;)t read the saved network settings/);assert.doesNotMatch(failed,/No browser address saved yet/);assert.match(render(view,'Confirm the change in zeroOS.',true),/>Cancel</);
});

test('OFF browser address keeps invalid drafts editable and sends only a corrected proposal',async t=>{
 t.mock.method(studioAccess,'get',()=>access);
 const previous=useZeroOS.getState(),original=globalThis.fetch,posts:unknown[]=[];
 useZeroOS.setState({lifecycle:'off',lifecycleRequest:null});
 globalThis.fetch=async(_url,init)=>{
  if(init?.method==='POST'){
   posts.push(JSON.parse(String(init.body)));
   return Response.json({ok:false},{status:503});
  }
  return Response.json({ok:true,data:view});
 };
 const ui=harness(()=>NetworkView());
 try{
  ui.render();ui.flush();await settle();
  const initial=ui.render().props;
  assert.deepEqual(initial.view,view);
  for(const draft of [initial.draft,{...profile,origin:'https://mismatch.test'},{...profile,bindAddress:'192.168.2.255'},{...profile,certificate:{...profile.certificate,privateKey:'/private/secret.pem'}}]){
   ui.render().props.onDraft(draft);
   ui.render().props.onSave();
   await settle();
   const shown=ui.render().props;
   assert.equal(shown.view,initial.view);
   assert.deepEqual(shown.draft,draft);
   assert.equal(shown.busy,false);
   assert.deepEqual(posts,[]);
   assert.match(shown.message,/five fields.*HTTPS.*sign-in name.*IPv4.*different \.pem file names/i);
   assert.doesNotMatch(shown.message,/mismatch\.test|secret\.pem|Confirm|couldn.t read/i);
   const html=renderToStaticMarkup(createElement(NetworkProfilePresentation,shown));
   assert.match(html,/role="status"/);
   assert.equal(html.match(/<input\b/g)?.length,5);
   assert.doesNotMatch(html,/\s(?:disabled|readonly)=/i);
  }
  ui.render().props.onDraft(profile);
  assert.equal(ui.render().props.message,'');
  ui.render().props.onSave();await settle();
  assert.deepEqual(posts,[{profile,expectedRevision:view.revision,configurationSha256:view.configurationSha256}]);
  const failed=ui.render().props;
  assert.equal(failed.view,null);
  assert.match(failed.message,/couldn.t confirm.*browser address.*run checks again/i);
 }finally{ui.restore();globalThis.fetch=original;useZeroOS.setState(previous);}
});

test('OFF browser address retries an unconfirmed save only on request and keeps the edit on an unchanged read',async t=>{
 const previous=useZeroOS.getState(),original=globalThis.fetch,posts:unknown[]=[];
 const saved={...view,profile:{...profile,storeId:view.storeId}},edited={...profile,origin:'https://beta.test:8443',rpId:'beta.test'};
 t.mock.method(studioAccess,'get',()=>access);
 useZeroOS.setState({lifecycle:'off',lifecycleRequest:null});
 globalThis.fetch=async(_url,init)=>{
  if(init?.method!=='POST')return Response.json({ok:true,data:saved});
  posts.push(JSON.parse(String(init.body)));
  if(posts.length===1)return Response.json({ok:false,error:{message:'private details'}},{status:403});
  return Response.json({ok:true,data:{...saved,status:'restart-required',revision:4,profile:{...edited,storeId:view.storeId}}});
 };
 const ui=harness(renderBrowserAddress),shown=()=>ui.render();
 try{
  ui.render();ui.flush();await settle();shown().onDraft(edited);shown().onSave();await settle();
  const failed=shown();assert.equal(failed.view,null);assert.match(failed.message,/browser address.*not confirmed.*run checks again/i);
  assert.doesNotMatch(failed.message,/read the saved|private details/i);failed.onSave();failed.onRunChecks();await settle();
  assert.equal(posts.length,1);assert.deepEqual(shown().draft,edited);assert.match(shown().message,/not saved/i);
  const html=renderToStaticMarkup(createElement(NetworkProfilePresentation,shown()));
  assert.match(html,/value="https:\/\/beta\.test:8443"/);assert.doesNotMatch(html,/>Saved\.</);
  shown().onSave();await settle();assert.equal(posts.length,2);assert.deepEqual(posts[1],{profile:edited,expectedRevision:view.revision,configurationSha256:view.configurationSha256});
  assert.equal(shown().view?.status,'restart-required');assert.equal(shown().message,'');
 }finally{ui.restore();globalThis.fetch=original;useZeroOS.setState(previous);}
});
test('OFF browser address refresh keeps only edits on the same session, selection and unchanged settings',async t=>{
 const previous=useZeroOS.getState(),original=globalThis.fetch;
 let active=access;
 t.mock.method(studioAccess,'get',()=>active);
 try{
  for(const change of ['same','session','selection','service','epoch','revision','store','digest','removed']){
   useZeroOS.setState({lifecycle:'off',lifecycleRequest:null,selectedUser:'first'});active=access;
   let stored:PrivateConnectionView={...view,profile:{...profile,storeId:view.storeId}};let posts=0;
   globalThis.fetch=async(_url,init)=>{if(init?.method==='POST')posts++;return Response.json({ok:true,data:stored});};
   const ui=harness(renderBrowserAddress),shown=()=>ui.render();
   try{
    ui.render();ui.flush();await settle();shown().onDraft({...profile,origin:'unsaved'});
    if(change==='session')active={...access,sessionId:'second'};
    if(change==='selection')useZeroOS.setState({selectedUser:'second'});
    if(change==='service')stored={...stored,profile:{...stored.profile!,serviceMode:'personal-granted-tools-v1'}};
    if(change==='epoch')stored={...stored,epoch:2};
    if(change==='revision')stored={...stored,revision:4};
    if(change==='store')stored={...stored,storeId:'ba7b1fa0-87c6-4e2d-b6d1-a8d7d9ba2ae4',profile:null};
    if(change==='digest')stored={...stored,configurationSha256:'2'.repeat(64)};
    if(change==='removed')stored={...stored,profile:null};
    shown().onRunChecks();await settle();
    assert.equal(shown().draft.origin,change==='same'?'unsaved':stored.profile?.origin??'',change);
    assert.equal(shown().draft.serviceMode,stored.profile?.serviceMode??profile.serviceMode);assert.equal(posts,0);
   }finally{ui.restore();}
  }
 }finally{globalThis.fetch=original;useZeroOS.setState(previous);}
});

test('OFF browser address preserves edits during a same-session visibility check but cannot save while checking',async t=>{
 const previous=useZeroOS.getState(),original=globalThis.fetch;
 let active:ReturnType<typeof studioAccess.get>=access,posts=0;
 t.mock.method(studioAccess,'get',()=>active);
 const saved={...view,profile:{...profile,storeId:view.storeId}},edited={...profile,origin:'https://beta.test:8443',rpId:'beta.test'};
 useZeroOS.setState({lifecycle:'off',lifecycleRequest:null});
 globalThis.fetch=async(_url,init)=>{if(init?.method==='POST')posts++;return Response.json({ok:true,data:saved});};
 const ui=harness(renderBrowserAddress),shown=()=>ui.render();
 try{
  ui.render();ui.flush();await settle();shown().onDraft(edited);const before=shown();
  active={...access,phase:'checking',generation:2};
  before.onSave();const hidden=shown();ui.flush();assert.deepEqual(hidden.draft,edited);
  hidden.onSave();await settle();assert.equal(posts,0);
  active={...access,generation:3};shown().onRunChecks();await settle();assert.deepEqual(shown().draft,edited);
  active={...access,generation:4,admin:false};assert.deepEqual(shown().draft,profile);ui.flush();
  active={...access,generation:5};assert.deepEqual(shown().draft,profile);assert.equal(posts,0);
 }finally{ui.restore();globalThis.fetch=original;useZeroOS.setState(previous);}
});

test('Network route actions use closed intents and render saved address without claiming live connection',async()=>{
 const routeBinding={version:1 as const,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'};
 const base={...profile,origin:'https://alpha.test',listenPort:8443,storeId:view.storeId};
 const stored={...base,version:2 as const,routeBinding};
 const text=renderPage({...view,profile:stored});assert.doesNotMatch(text,/>Route</,'N1 does not report a saved route; the row is hidden');assert.match(text,/100\.64\.10\.1 · port 8443/);assert.match(text,/Reachable now.*not checked/);assert.match(text,/>Change</);assert.match(text,/>Remove</);assert.doesNotMatch(S8_COPY.reduce((x,line)=>x.split(line.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll("'",'&#x27;')).join(' '),text),/Users &amp; Access|Service running/,'205 S8-a: only the gate\'s exact setup strings may name Users & Access');
 {const ineligible=renderPage({...view,profile:{...profile,storeId:view.storeId}});assert.doesNotMatch(ineligible,/>Change</);assert.match(ineligible,/<button[^>]*disabled=""[^>]*>Set up<\/button>/,'M1: Set up shows, disabled, when the address can\'t take a route');}{const simple=renderPage({...view,profile:stored},true,false),step4=/<span[^>]*\bdata-dns-address\b[^>]*>100\.64\.10\.1<\/span>/g;assert.equal(simple.match(step4)?.length,1,'206 route 2 (205 gate line 623): the step 4 address is the one Simple place for the tailnet IP');assert.doesNotMatch(simple.replace(step4,' '),/100\.64\.10\.1/,'Simple shows no address');}
 for(const action of ['select-current','remove'] as const){
  const original=globalThis.fetch;let posted:unknown;
  globalThis.fetch=async(_url,init)=>{if(init?.method==='POST'){posted=JSON.parse(String(init.body));return Response.json({ok:true,data:{...view,status:'restart-required',profile:action==='remove'?base:stored}});}return Response.json({ok:true,data:{...view,profile:stored}});};
  const ui=harness(()=>NetworkView());
  try{ui.render();ui.flush();await settle();(ui.render() as ReturnType<typeof NetworkView>).props.onRoute(action);await settle();const shown=ui.render() as ReturnType<typeof NetworkView>;
   assert.deepEqual(posted,{routeAction:action,expectedRevision:3,configurationSha256:'1'.repeat(64)});assert.equal(shown.props.view?.status,'restart-required');assert.equal(shown.props.message,'');
  }finally{ui.restore();globalThis.fetch=original;}
 }
});
test('route action response preserves root/store/authority and other profile fields; removal needs no selected Self',async()=>{
 const base={...profile,origin:'https://alpha.test',listenPort:8443,storeId:view.storeId},routeBinding={version:1 as const,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'},saved={...base,version:2 as const,routeBinding};
 for(const action of ['select-current','remove'] as const){
  for(const patch of [{},{root:'/other'},{storeId:'fa7b1fa0-87c6-4e2d-b6d1-a8d7d9ba2ae3'},{profile:{...(action==='remove'?base:saved),listenPort:9443}},{profile:action==='remove'?saved:base}]){
   const api=createPrivateConnectionApi('',async()=>Response.json({ok:true,data:{...view,status:'restart-required',profile:action==='remove'?base:saved,...patch}}));
   const promise=api.changeRoute(action,{...view,profile:saved},new AbortController().signal);
   if(Object.keys(patch).length)await assert.rejects(promise);else assert.equal((await promise).status,'restart-required');
  }
 }
});
test('Network route cancellation drops late responses and does not claim a saved route',async()=>{
 const original=globalThis.fetch;let finish!:(v:Response)=>void;const stored={...profile,origin:'https://alpha.test',listenPort:8443,storeId:view.storeId};
 globalThis.fetch=async(_url,init)=>init?.method==='POST'?new Promise(r=>finish=r):Response.json({ok:true,data:{...view,profile:stored}});
 const ui=harness(()=>NetworkView());try{ui.render();ui.flush();await settle();(ui.render() as ReturnType<typeof NetworkView>).props.onRoute('select-current');await settle();(ui.render() as ReturnType<typeof NetworkView>).props.onCancel();finish(Response.json({ok:true,data:{...view,status:'restart-required',profile:{...stored,version:2,routeBinding:{version:1,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'}}}}));await settle();const shown=ui.render() as ReturnType<typeof NetworkView>;assert.equal(shown.props.view,null);assert.match(shown.props.message,/^Cancelled\./);assert.equal(shown.props.busy,false);}finally{ui.restore();globalThis.fetch=original;}
});

test('READY Network explains the normal OFF path and cannot submit configuration or start/stop services',async()=>{
 const previous=useZeroOS.getState(),original=globalThis.fetch;let posts=0;
 useZeroOS.setState({lifecycle:'ready',lifecycleRequest:null});
 globalThis.fetch=async(_url,init)=>{if(init?.method==='POST')posts++;return Response.json({ok:true,data:{...view,profile:{...profile,origin:'https://alpha.test',listenPort:8443,storeId:view.storeId}}});};
 const ui=harness(()=>NetworkView());
 try{ui.render();ui.flush();await settle();const rendered=ui.render(),screen=NetworkProfilePresentation(rendered.props);
  assert.match(words(screen),/Turn zeroOS off to change this\./);assert.equal(rendered.props.configurationAllowed,false);
  assert.doesNotMatch(renderToStaticMarkup(rendered),/>Change<|>Set up<|Save, used at next start/);
  rendered.props.onRoute('select-current');rendered.props.onSave();await settle();assert.equal(posts,0);assert.equal(useZeroOS.getState().lifecycle,'ready');assert.equal(useZeroOS.getState().lifecycleRequest,null);
 }finally{ui.restore();globalThis.fetch=original;useZeroOS.setState(previous);}
});
test('Boot pending action is absent without valid host input and confirms through the existing hash-only API',async()=>{
 const original=globalThis.fetch;
 const pending:PrivateConnectionView={...view,profile:{...profile,storeId:view.storeId},associationProposal:{sha256:'a'.repeat(64)}};
 for(const available of [false,true]){
  let posted:unknown,posts=0;
  globalThis.fetch=async(_input,init)=>{
   if(init?.method==='POST'){posts++;posted=JSON.parse(String(init.body));return Response.json({ok:true,data:{...pending,status:'restart-required',configurationSha256:'2'.repeat(64),associationProposal:undefined}});}
   return Response.json({ok:true,data:available?pending:view});
  };
  const ui=harness(()=>PendingPhoneSetup());
  try{
   assert.equal(ui.render(),null);ui.flush();await settle();const shown=ui.render();
   if(!available){assert.equal(shown,null);assert.equal(posts,0);continue;}
   assert.match(words(shown),/Finish iPhone setup/);assert.doesNotMatch(words(shown),/alpha\.test|webcredentials|TEAM/);
   elements(shown).find(e=>words(e)==='Finish iPhone setup')!.props.onClick!();await settle();
   assert.equal(posts,1);assert.deepEqual(posted,{associationProposalSha256:'a'.repeat(64),expectedRevision:3,configurationSha256:'1'.repeat(64)});
   assert.match(words(ui.render()),/iPhone setup saved/);
   assert.equal(elements(ui.render()).find(e=>words(e)==='Finish iPhone setup')!.props.disabled,true);
  }finally{ui.restore();}
 }
 globalThis.fetch=original;
});
test('pending action never claims success after native refusal',async()=>{
 const original=globalThis.fetch,pending={...view,profile:{...profile,storeId:view.storeId},associationProposal:{sha256:'a'.repeat(64)}};
 globalThis.fetch=async(_input,init)=>init?.method==='POST'?Response.json({ok:false},{status:403}):Response.json({ok:true,data:pending});
 const ui=harness(()=>PendingPhoneSetup());try{ui.render();ui.flush();await settle();elements(ui.render()).find(e=>words(e)==='Finish iPhone setup')!.props.onClick!();await settle();assert.match(words(ui.render()),/not confirmed/);assert.doesNotMatch(words(ui.render()),/setup saved/);}finally{ui.restore();globalThis.fetch=original;}
});
test('signed-fetch adapter binds expected config/revision and rejects unavailable or mismatched response',async()=>{
 let sent:RequestInit|undefined;const c=new AbortController(),api=createPrivateConnectionApi('http://synthetic',async(url,init)=>{assert.equal(String(url),'http://synthetic/identity/private-connection');sent=init;return Response.json({ok:true,data:{...view,status:'restart-required',profile:{...profile,storeId:view.storeId}}});});
 assert.equal((await api.save(profile,view,c.signal)).status,'restart-required');assert.deepEqual(JSON.parse(String(sent!.body)),{profile,expectedRevision:3,configurationSha256:'1'.repeat(64)});assert.equal(sent!.signal,c.signal);assert.equal(sent!.credentials,'include');
 for(const response of [()=>Response.json({ok:false},{status:403}),()=>new Response('{'),()=>Response.json({ok:true,data:{...view,status:'confirmed'}}),()=>Response.json({ok:true,data:{...view,status:'restart-required',profile:{...profile,origin:'https://different.test',storeId:view.storeId}}})])await assert.rejects(createPrivateConnectionApi('',async()=>response()).save(profile,view,c.signal));
});
test('prepared association request carries only file hash/current config/revision and validates unchanged projected profile',async()=>{
 const pending={...view,profile:{...profile,storeId:view.storeId},associationProposal:{sha256:'a'.repeat(64)}};
 let sent:RequestInit|undefined;
 const api=createPrivateConnectionApi('http://synthetic',async(_url,init)=>{sent=init;return Response.json({ok:true,data:{...pending,status:'restart-required',configurationSha256:'2'.repeat(64),associationProposal:undefined}});});
 assert.equal(typeof (api as any).applyAssociation,'function','existing API must expose the native-confirmed pending-file action');
 const result=await (api as any).applyAssociation(pending,new AbortController().signal);
 assert.equal(result.status,'restart-required');
 assert.deepEqual(JSON.parse(String(sent!.body)),{associationProposalSha256:'a'.repeat(64),expectedRevision:3,configurationSha256:'1'.repeat(64)});
 assert.equal(sent!.credentials,'include');assert.ok(!String(sent!.body).includes('webcredentials'));
 for(const value of [{...pending,status:'restart-required',profile:{...pending.profile,rpId:'other.test'}},{...pending,status:'ready'},{...pending,status:'restart-required',profile:{...pending.profile,associatedApps:{webcredentials:['DUMMYTEAM0.local.zeroos.phone']}}}]){
  const bad=createPrivateConnectionApi('',async()=>Response.json({ok:true,data:value}));await assert.rejects((bad as any).applyAssociation(pending,new AbortController().signal));
 }
});

test('existing Network form projects v2 stored profile into v1 input and saves without dropping the selected route',async t=>{
 t.mock.method(studioAccess,'get',()=>access);
 const {NetworkView}=await import('../src/components/zeroos/system/Network');
 const {parsePrivateConnection}=await import('../shared/contracts/privateConnection');
 const stored={...profile,origin:'https://alpha.test',listenPort:8443,version:2 as const,storeId:view.storeId,routeBinding:{version:1 as const,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'}};
 const original=globalThis.fetch;let posted:Record<string,unknown>|undefined;
 globalThis.fetch=async(_url,init)=>{if(init?.method==='POST'){posted=JSON.parse(String(init.body));return Response.json({ok:true,data:{...view,status:'restart-required',profile:stored}});}return Response.json({ok:true,data:{...view,profile:stored}});};
 const ui=harness(()=>NetworkView());
 try{
  ui.render();ui.flush();await settle();let shown=ui.render() as ReturnType<typeof NetworkView>;
  assert.equal(shown.props.draft.version,1);assert.equal(Object.hasOwn(shown.props.draft,'routeBinding'),false);assert.doesNotThrow(()=>parsePrivateConnection(shown.props.draft));
  shown.props.onSave();await settle();shown=ui.render() as ReturnType<typeof NetworkView>;
  assert.equal((posted?.profile as PrivateConnectionInput).version,1);assert.equal(Object.hasOwn(posted!.profile as object,'routeBinding'),false);
  assert.equal(shown.props.view?.status,'restart-required');assert.equal(shown.props.message,'');
 }finally{ui.restore();globalThis.fetch=original;}
});
test('profile save confirms retained exact route binding and refuses changed or removed binding',async()=>{
 const input={...profile,origin:'https://alpha.test',listenPort:8443},routeBinding={version:1 as const,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'},stored={...input,version:2 as const,routeBinding,storeId:view.storeId};
 for(const binding of [routeBinding,{...routeBinding,nodeId:'foreign'},undefined]){
  const response={...view,status:'restart-required',profile:binding?{...stored,routeBinding:binding}:{...input,storeId:view.storeId}};
  const promise=createPrivateConnectionApi('',async()=>Response.json({ok:true,data:response})).save(input,{...view,profile:stored},new AbortController().signal);
  if(binding===routeBinding)assert.equal((await promise).status,'restart-required');else await assert.rejects(promise,/Saved profile differs/);
 }
});

test('Personal tools (OFF screen emergency switch) API sends just the selected mode and verifies the stored result',async()=>{
 const stored={...profile,storeId:view.storeId,certificate:{provider:'caddy-internal' as const}},to='personal-granted-tools-v1' as const;
 for(const mismatch of [{root:'/other'},{revision:4},{profile:{...stored,serviceMode:to,origin:'https://another.test',rpId:'another.test'}},{profile:stored}]){
  const api=createPrivateConnectionApi('',async()=>Response.json({ok:true,data:{...view,status:'restart-required',profile:{...stored,serviceMode:to},...mismatch}}));
  await assert.rejects(api.changeServiceMode(to,{...view,profile:stored},new AbortController().signal));
 }
});
