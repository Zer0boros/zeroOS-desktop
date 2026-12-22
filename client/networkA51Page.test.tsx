// Network page A5.1-1 (design/network-page-v1, NETWORK-SPEC.md): layout, locks and the typed N1 stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {NetworkPagePresentation,NetworkView,REMOVE_FAILED,LOCK_LINE,NETWORK_FAILED,notWorkingNext,type NetworkPageProps} from '../src/components/zeroos/system/Network';
import {P3_STOP_STAGES} from '../shared/contracts/p3NetworkStatus';
import {NetworkStatusError,type NetworkStatusFailureKind} from '../src/lib/zeroos/networkStatusSource';
import {NetworkControlError,networkControlFailureText,CONTROL_NOT_WORKING,type NetworkControlSource,type NetworkControlAction,type NetworkControlResult} from '../src/lib/zeroos/networkControlSource';
import {P3NetworkPresentation} from '../src/components/zeroos/system/P3NetworkSetup';
import type {P3SetupView} from '../shared/contracts/p3Setup';
import {stubNetworkStatus,type NetworkStatusSource,type PhoneConnectionState} from '../src/lib/zeroos/networkStatusSource';
import type {PrivateConnectionInput,PrivateConnectionView} from '../shared/contracts/privateConnection';
import * as React from 'react';
import {studioAccess} from '../src/lib/zeroos/studioAccess';
import {harness,words as hwords,elements as helements,settle} from './phase2dUiHarness';
import {P3NetworkSetup} from '../src/components/zeroos/system/P3NetworkSetup';
import {S8_COPY} from '../src/components/zeroos/system/easySetupCopy';
/** Expand hook-free function components (Card, Line, Panel, …) so the tree shows real controls; Button/Input stay leaves. */
function expand(node:React.ReactNode):React.ReactNode{
 if(Array.isArray(node))return node.map(expand);
 if(!React.isValidElement(node))return node;
 const e=node as React.ReactElement<{children?:React.ReactNode}>;
 if(typeof e.type==='function'&&e.type!==NetworkView&&e.type!==P3NetworkSetup)return expand((e.type as (p:unknown)=>React.ReactNode)(e.props));
 return e.props.children===undefined?e:React.cloneElement(e,undefined,...React.Children.toArray(e.props.children).map(expand));
}
const elements=(n:React.ReactNode)=>helements(expand(n));
const words=(n:React.ReactNode)=>hwords(expand(n)).replace(/\s+/g,' ').trim();
import {useZeroOS} from '../src/lib/zeroos/store';

const NOW=Date.parse('2026-11-12T13:30:00.000Z');
const draft:PrivateConnectionInput={version:1,origin:'https://alpha.test:8443',rpId:'alpha.test',bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}};
const routeBinding={version:1 as const,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'};
const view:PrivateConnectionView={status:'ready',root:'/synthetic/root',storeId:'ba7b1fa0-87c6-4e2d-b6d1-a8d7d9ba2ae3',epoch:1,revision:3,configurationSha256:'1'.repeat(64),
 profile:{...draft,origin:'https://alpha.test',listenPort:8443,version:2,routeBinding,storeId:'ba7b1fa0-87c6-4e2d-b6d1-a8d7d9ba2ae3'},legacyOrigin:null};
const phones=[{id:'p1',name:'Alex’s phone',online:true,lastSeenAt:NOW-2*60_000},{id:'p2',name:'Old phone',online:false,lastSeenAt:NOW-41*86_400_000}];
const STATES:PhoneConnectionState[]=['not-set-up','off','starting','ready','not-working'];
const props=(over:Partial<NetworkPageProps>={}):NetworkPageProps=>({view,draft,busy:false,message:'',onDraft(){},onRefresh(){},onSave(){},onCancel(){},onRoute(){},configurationAllowed:false,
 status:stubNetworkStatus('ready',NOW),statusFailed:false,phones,advanced:false,onAdvanced(){},onRunChecks(){},removing:null,onRemoveAsk(){},onRemoveConfirm(){},phoneMessage:'',now:NOW,...over});
const page=(over:Partial<NetworkPageProps>={})=>NetworkPagePresentation(props(over));
const html=(over:Partial<NetworkPageProps>={})=>renderToStaticMarkup(createElement(NetworkPagePresentation,props(over))).replaceAll('&#x27;',"'").replaceAll('&amp;','&');
// 205 S8-a (gate §10, Owner L251): the two setup sections carry the gate's exact strings, which name the Mac and Users & Access on
// purpose. The older A5.1-1 guards below keep applying to every other line: exactly those strings are taken out first.
const s8=(t:string)=>S8_COPY.reduce((x,line)=>x.split(line).join(' ').split(line.replaceAll('"','&quot;')).join(' '),t);
const visible=(h:string)=>s8(h.replace(/<[^>]*>/g,' '));
const every=()=>STATES.flatMap(st=>[false,true].flatMap(advanced=>[false,true].map(running=>({st,advanced,running}))));

test('the page reads phone-link status only through networkStatusSource',()=>{
 const src=fs.readFileSync('src/components/zeroos/system/Network.tsx','utf8');
 assert.doesNotMatch(src,/p3-network-status|P3_NETWORK_STATUS_ENDPOINT|fetch\(/,'the page reads status only through networkStatusSource');
});

test('hero shows the four states with their plain lines',()=>{
 const text=(st:PhoneConnectionState)=>words(page({status:stubNetworkStatus(st,NOW)}));
 assert.match(text('ready'),/Phone connection.*Ready.*Phone network connected\. No phone turned away since the last good join\. Last phone check-in 2 min ago\./s);
 assert.match(text('starting'),/Starting….*Joining the private phone network\. This takes up to 30 seconds\./s);
 assert.match(text('off'),/Off.*Phones can’t reach this server\. Turn on Phone access to let them in\./s);
 assert.match(text('not-working'),/Not working.*The phone link stopped\..*Stopped: needs sign-in to the network\..*was signed out of its private phone network/s);
 assert.match(text('not-set-up'),/Not set up.*Phone access is not set up yet\./s,'205 S8-a: the old "Not set up yet" invite-client card is replaced by the Your iPhone section');
});

test('turned-away line: not approved and wrong group, with plain guidance and no button',()=>{
 const s=stubNetworkStatus('ready',NOW);
 const at='2026-11-12T12:13:00.000Z';
 const na=page({status:{...s,phoneLink:{...s.phoneLink,turnedAwaySinceLastJoin:1,lastTurnedAway:{at,class:'not-approved',reason:'not-authorized'}}}});
 const line=elements(na).find(e=>(e.props as {['data-turned-away']?:boolean})['data-turned-away'])!;
 assert.match(words(line),/A phone tried to connect at \d\d:\d\d and was turned away — not recognised as approved\..*Try again in a minute\./s);
 assert.equal(elements(line).some(e=>!!e.props.onClick),false);
 assert.doesNotMatch(words(na),/No phone turned away since/);
 const wg=words(page({status:{...s,phoneLink:{...s.phoneLink,turnedAwaySinceLastJoin:1,lastTurnedAway:{at,class:'wrong-group',reason:'tag-mismatch'}}}}));
 assert.match(wg,/it isn’t in the phone group\..*Fix its group in the network admin, or add it again\./s);
});

test('GUARD: Network has no Users & Access content and no invite controls, in any state or mode',()=>{
 for(const {st,advanced,running} of every()){
  const tree=page({status:stubNetworkStatus(st,NOW),advanced,configurationAllowed:!running}),text=visible(html({status:stubNetworkStatus(st,NOW),advanced,configurationAllowed:!running}));
  assert.doesNotMatch(text,/Users\s*&\s*Access|\bUsers\b|People|Add phones/,`${st}/${advanced}/${running}`);
  // "invite" may appear only as the Invite client key label, its setup sentence and the read-only "Invites can be made".
  const stripped=text.replace(/Invite client( ID| secret| key| saved|'s)?|invite client( key| to)?|Set up the invite client|Invites can be made|A phone invite uses a different key/g,'');
  assert.doesNotMatch(stripped,/invit/i,`${st}/${advanced}/${running}: ${stripped.match(/.{0,40}invit.{0,40}/i)?.[0]}`);
  for(const e of elements(tree))if(e.props.onClick)assert.doesNotMatch(words(e),/invite|users|access$/i,words(e));
 }
 const src=fs.readFileSync('src/components/zeroos/system/Network.tsx','utf8')+fs.readFileSync('src/components/zeroos/system/P3NetworkSetup.tsx','utf8');
 assert.doesNotMatch(src,/users-access|usersAccess|NewPhoneInvitation|hostPhoneInvitation|setNav\('users'\)|onDevices/,'no Users & Access or invite code on the Network page');
});

test('GUARD: expert settings are editable only while zeroOS is off',()=>{
 for(const running of [true,false]){
  const tree=page({advanced:true,configurationAllowed:!running});
  const card=elements(tree).find(e=>e.type==='details')!;assert.ok(card,'Browser address (expert) is a collapsed details card');assert.equal('open' in card.props,false);
  const inputs=elements(tree).filter(e=>e.type!=='details'&&(e.props as {value?:unknown}).value!==undefined&&(e.props as {onChange?:unknown}).onChange);
  assert.equal(inputs.length,5,'secure address, sign-in name, bind address, certificate file, private key file');
  for(const i of inputs)assert.equal(i.props.disabled,running,`input disabled=${running}`);
  const save=elements(tree).find(e=>!!e.props.onClick&&words(e)==='Save, used at next start');
  if(running){assert.equal(save,undefined);assert.match(words(card),/Turn zeroOS off to change this\./);}
  else{assert.equal(save!.props.disabled,false);assert.doesNotMatch(words(card),/Turn zeroOS off/);}
  const section=elements(tree).find(e=>e.props['aria-label']==='Other computers (browser)')!;
  const home=elements(section).filter(e=>e.props.onClick&&/^(Change|Remove|Set up)$/.test(words(e)));
  if(running)assert.equal(home.length,0,'Home network Change/Remove only on the OFF screen');else assert.deepEqual(home.map(words),['Change','Remove']);
  assert.equal(words(tree).split(LOCK_LINE).length-1,running?3:0,'one lock line each: Home network, Home network details, Browser address (r4: Phone access works while running)');
 }
});

test('GUARD: the running page never posts Network changes',async()=>{
 const previous=useZeroOS.getState(),original=globalThis.fetch;let posts=0;
 useZeroOS.setState({lifecycle:'ready',lifecycleRequest:null});
 globalThis.fetch=async(_url,init)=>{if(init?.method==='POST')posts++;return Response.json({ok:true,data:view});};
 const ui=harness(()=>NetworkView());
 try{ui.render();ui.flush();await settle();const p=ui.render().props as NetworkPageProps;assert.equal(p.configurationAllowed,false);p.onRoute!('select-current');p.onRoute!('remove');p.onSave();await settle();assert.equal(posts,0);}
 finally{ui.restore();globalThis.fetch=original;useZeroOS.setState(previous);}
});

test('Self-hosted is only a disabled "coming later" placeholder; Control server reads Hosted',()=>{
 const tree=page({advanced:true});
 const self=elements(tree).find(e=>(e.props as {['data-self-hosted']?:boolean})['data-self-hosted'])!;
 assert.match(words(self),/^Self-hosted \(coming later\)$/);
 assert.equal(elements(self).find(e=>e.type==='input')!.props.disabled,true);
 assert.equal(elements(tree).find(e=>e.type==='fieldset')!.props.disabled,true);
 assert.match(words(tree),/Control server.*Hosted/s);
});

test('Simple shows no tags, keys, addresses or log; Advanced shows the spec sections',()=>{
 const simpleHtml=html({advanced:false}),step4=/<span[^>]*\bdata-dns-address\b[^>]*>100\.64\.10\.1<\/span>/g;
 assert.equal(simpleHtml.match(step4)?.length,1,'206 route 2 (205 gate line 623): Simple shows the tailnet IP once, only as the step 4 address');
 const simple=visible(simpleHtml.replace(step4,' '));
 assert.doesNotMatch(simple,/tag:|••••|100\.64|port 8443|Readiness|Network log|Browser address/);
 const adv=visible(html({advanced:true}));
 for(const t of ['Restart phone link','Readiness','Run checks again','Started','Setup done','Listening for phones','Phones reached the server','3 in 15 min','can’t be checked from here','Re-reads status. It is not a live test.',
  'Phone link','Last stop','needs sign-in to the network','Joined','since last good join','Certificate expires','Keys','Server join key','Used at setup','saved · ••••3f2a','Replace',
  'Identity','Hostname','Server tag','Phone tag','Network type','Private phone network','Home network','Reachable now','not checked','100.64.10.1 · port 8443','Status extras','Invites can be made','Browser address (expert)','Network log','phone link ready'])
  assert.ok(adv.includes(t),t);
 assert.doesNotMatch(adv,/\[private\]/);
});

test('N1 limits: no Route saved or Leftover entries rows; hostname is the fixed service name; not-checked rows',()=>{
 const adv=visible(html({advanced:true}));
 assert.doesNotMatch(adv,/\bRoute\b|Leftover|Short hostname/);
 assert.match(adv,/Hostname\s+zeroos\.home\.arpa/);assert.match(adv,/Network rules\s+can’t be checked from here/);assert.match(adv,/Reachable now\s+not checked/);
});

test('Connected phones card is hidden while phones are not wired (null)',()=>{
 const t=visible(html({phones:null}));assert.doesNotMatch(t,/Connected phones|No phones yet/);
 assert.match(visible(html({phones:[]})),/No phones yet/);
});

test('certificate expiry row only when N1 returns it',()=>{
 const s=stubNetworkStatus('ready',NOW);
 assert.doesNotMatch(visible(html({advanced:true,status:{...s,phoneLink:{...s.phoneLink,certificateExpiresAt:null}}})),/Certificate expires/);
});

test('connected phones: last check-in and Remove with the plain confirm; failure never shows the raw error',async()=>{
 assert.match(words(page()),/Alex’s phone.*Last check-in 2 min ago.*Old phone.*Last check-in 41 days ago/s);
 const ask=words(page({removing:'p2'}));
 assert.match(ask,/Remove “Old phone”\? This signs it out of zeroOS\. You can add it again later\./);
 assert.doesNotMatch(s8(ask),/network entry|Users/);
 const previous=useZeroOS.getState(),original=globalThis.fetch;
 globalThis.fetch=async()=>Response.json({ok:true,data:view});
 const source:NetworkStatusSource={kind:'stub',load:async()=>stubNetworkStatus('ready',NOW),phones:async()=>phones,removePhone:async()=>{throw Error('raw remove detail 500');}};
 const ui=harness(()=>NetworkView({source}));
 try{ui.render();ui.flush();await settle();let p=ui.render().props as NetworkPageProps;assert.equal(p.phones.length,2);
  p.onRemoveAsk('p2');p=ui.render().props as NetworkPageProps;assert.equal(p.removing,'p2');p.onRemoveConfirm();await settle();p=ui.render().props as NetworkPageProps;
  assert.equal(p.phoneMessage,REMOVE_FAILED);assert.doesNotMatch(renderToStaticMarkup(createElement(NetworkPagePresentation,p)),/raw remove detail/);}
 finally{ui.restore();globalThis.fetch=original;useZeroOS.setState(previous);}
});

test('status read failure says what failed and what to try, with its code, never the raw error',async()=>{
 const original=globalThis.fetch;globalThis.fetch=async()=>{throw Error('raw network detail ECONNRESET');};
 const source:NetworkStatusSource={kind:'stub',load:async()=>{throw new NetworkStatusError('signed-out');},phones:async()=>[],removePhone:async()=>{}};
 const ui=harness(()=>NetworkView({source}));
 try{ui.render();ui.flush();await settle();const p=ui.render().props as NetworkPageProps;assert.equal(p.statusFailed,true);
  const h=renderToStaticMarkup(createElement(NetworkPagePresentation,{...p,advanced:true})).replaceAll('&#x27;',"'");
  assert.match(h,/zeroOS couldn't read the network status because the sign-in on this computer ended\. Sign in again, then run checks again\. Code N1-401/);
  assert.ok(h.includes(NETWORK_FAILED));assert.doesNotMatch(h,/raw (status|network) detail|ECONNRESET|Contact your Admin/);}
 finally{ui.restore();globalThis.fetch=original;}
});

test('Run checks again re-reads status, phones and the saved settings; it posts nothing',async()=>{
 const original=globalThis.fetch;let gets=0,posts=0;globalThis.fetch=async(_u,init)=>{if(init?.method==='POST')posts++;else gets++;return Response.json({ok:true,data:view});};
 let loads=0,lists=0;const source:NetworkStatusSource={kind:'stub',load:async()=>{loads++;return stubNetworkStatus('ready',NOW);},phones:async()=>{lists++;return [];},removePhone:async()=>{}};
 const ui=harness(()=>NetworkView({source}));
 try{ui.render();ui.flush();await settle();(ui.render().props as NetworkPageProps).onRunChecks();await settle();assert.equal(loads,2);assert.equal(lists,2);assert.equal(gets,2);assert.equal(posts,0);}
 finally{ui.restore();globalThis.fetch=original;}
 const runs=elements(page({advanced:true})).filter(e=>e.props.onClick&&words(e)==='Run checks again');assert.equal(runs.length,1,'one Run checks again (#14)');
});

test('product copy never names Owner, Studio or the retired app domains',()=>{
 for(const {st,advanced,running} of every()){const t=visible(html({status:stubNetworkStatus(st,NOW),advanced,configurationAllowed:!running}));assert.doesNotMatch(t,/Owner|Studio|zeroos\.app|zeroosphone\.app/,`${st}/${advanced}/${running}`);}
});

test('GUARD: the admin Network page never hands off to "Contact your Admin" (every state, mode, failure kind and setup card state)',()=>{
 const kinds:(NetworkStatusFailureKind|null)[]=[null,'signed-out','not-allowed','unavailable','malformed','transport'];
 const sid='srvabcdefghijklmnop',o='https://zeroos.home.arpa';
 const setups=[null,{custody:{state:'unavailable'}},{custody:{state:'absent'}},{custody:{state:'prepared',serverId:sid,origin:o}},{custody:{state:'configured',serverId:sid,origin:o},provider:{state:'unavailable'}},{custody:{state:'configured',serverId:sid,origin:o},provider:{state:'absent'}}] as unknown as (P3SetupView|null)[];
 const setupProps={busy:false,message:'',locked:false,restart:false,uncertain:false,networkId:'',serverKey:'',onNetworkId(){},onServerKey(){},onRefresh(){},onPrepare(){},onEnroll(){},onCancel(){},providerForm:{id:'',secret:'',confirmed:false,onId(){},onSecret(){},onConfirmed(){},onSave(){}}};
 for(const {st,advanced,running} of every())for(const kind of kinds){
  const s=stubNetworkStatus(st,NOW),failed=kind!==null;
  const t=visible(html({status:failed?null:{...s,keys:{...s.keys,inviteClient:{state:'unavailable',masked:null}}},statusFailed:failed,statusFailure:kind?new NetworkStatusError(kind,kind==='unavailable'?503:undefined):null,advanced,configurationAllowed:!running,view:failed?null:view,message:failed?NETWORK_FAILED:'',phones:[],phoneMessage:failed?REMOVE_FAILED:''}));
  assert.doesNotMatch(t,/Contact your Admin/,`${st}/${advanced}/${running}/${kind}`);
  if(kind)assert.match(t,/(Code |\()N1-[0-9A-Z]+/);
 }
 for(const v of setups)for(const flags of [{},{uncertain:true},{restart:true}])assert.doesNotMatch(visible(renderToStaticMarkup(createElement(P3NetworkPresentation,{...setupProps,...flags,view:v})).replaceAll('&#x27;',"'")),/Contact your Admin/);
});

test('r2-6: the setup card shows the server and phone tags in Advanced only; Simple says where to find them',()=>{
 const sid='srvabcdefghijklmnop',o='https://zeroos.home.arpa';
 const base={busy:false,message:'',locked:false,restart:false,uncertain:false,networkId:'',serverKey:'',onNetworkId(){},onServerKey(){},onRefresh(){},onPrepare(){},onEnroll(){},onCancel(){},providerForm:{id:'',secret:'',confirmed:false,onId(){},onSecret(){},onConfirmed(){},onSave(){}}};
 const views=[{custody:{state:'prepared',serverId:sid,origin:o,enrollment:'none'}},{custody:{state:'configured',serverId:sid,origin:o},provider:{state:'absent'}}] as unknown as P3SetupView[];
 const render=(v:P3SetupView,advanced?:boolean)=>visible(renderToStaticMarkup(createElement(P3NetworkPresentation,{...base,view:v,...(advanced===undefined?{}:{advanced})})).replaceAll('&#x27;',"'"));
 for(const v of views){
  for(const simple of [render(v,false),render(v)]){assert.doesNotMatch(simple,/tag:zeroos-|Copy server tag/,'Simple (and the default) hides tags');assert.match(simple,/Turn on Advanced to see the (server|phone) tag/);}
  const adv=render(v,true);assert.match(adv,new RegExp(`tag:zeroos-(server|phone)-${sid}`));assert.doesNotMatch(adv,/Turn on Advanced to see/);
 }
 assert.match(render(views[0],true),/Copy server tag/);assert.match(render(views[1],true),/tag:zeroos-phone-/);
});
test('r2-6: the Network page hands its Simple/Advanced choice to the setup card',async()=>{
 const original=globalThis.fetch,previous=useZeroOS.getState();useZeroOS.setState({lifecycle:'off',lifecycleRequest:null});
 globalThis.fetch=async()=>Response.json({ok:true,data:view});
 const source:NetworkStatusSource={kind:'stub',load:async()=>stubNetworkStatus('not-set-up',NOW),phones:async()=>null,removePhone:async()=>{}};
 const ui=harness(()=>NetworkView({source}));
 try{ui.render();ui.flush();await settle();let p=ui.render().props as NetworkPageProps;
  assert.equal((p.setup as React.ReactElement<{advanced?:boolean}>).props.advanced,false);p.onAdvanced(true);p=ui.render().props as NetworkPageProps;
  assert.equal((p.setup as React.ReactElement<{advanced?:boolean}>).props.advanced,true);}
 finally{ui.restore();globalThis.fetch=original;useZeroOS.setState(previous);}
});
test('r3-3: the setup card shows Service details (service id and address) in Advanced only',()=>{
 const sid='srvabcdefghijklmnop',o='https://zeroos.home.arpa:8443';
 const base={busy:false,message:'',locked:false,restart:false,uncertain:false,networkId:'',serverKey:'',onNetworkId(){},onServerKey(){},onRefresh(){},onPrepare(){},onEnroll(){},onCancel(){},providerForm:{id:'',secret:'',confirmed:false,onId(){},onSecret(){},onConfirmed(){},onSave(){}}};
 const views=[{custody:{state:'prepared',serverId:sid,origin:o,enrollment:'none'}},{custody:{state:'prepared',serverId:sid,origin:o,enrollment:'attempted'}},{custody:{state:'configured',serverId:sid,origin:o},provider:{state:'absent'}},{custody:{state:'configured',serverId:sid,origin:o},provider:{state:'configured',fingerprint:'d'.repeat(64)}}] as unknown as P3SetupView[];
 const render=(v:P3SetupView,advanced?:boolean)=>renderToStaticMarkup(createElement(P3NetworkPresentation,{...base,view:v,...(advanced===undefined?{}:{advanced})}));
 for(const v of views){
  for(const simple of [render(v,false),render(v)]){assert.doesNotMatch(simple,/Service details/,'Simple hides Service details');assert.ok(!simple.includes(sid),'Simple shows no service id');assert.ok(!simple.includes(o),'Simple shows no service address');}
  const adv=render(v,true);assert.match(adv,/<summary>Service details<\/summary>/);assert.match(adv,new RegExp(`Service: ${sid}`));assert.ok(adv.includes(`Address: ${o}`));
 }
});

// ---- r4 (F-C1): Phone access switch, Restart phone link, lock refusals, plain control failures ----
const ACCESS=(over:Partial<NonNullable<ReturnType<typeof stubNetworkStatus>['phoneAccess']>>={})=>({setting:'on' as const,change:'idle' as const,controls:'available' as const,lastChange:null,...over});
const sw=(tree:React.ReactNode)=>elements(tree).find(e=>e.props['aria-label']==='Phone access'&&e.props.role==='switch')!;
const restartButton=(tree:React.ReactNode)=>elements(tree).find(e=>!!e.props.onClick&&words(e)==='Restart phone link');
test('r4: Phone access switch follows N1 phoneAccess and works while zeroOS runs; OFF screen says "Used at next start"',()=>{
 for(const running of [true,false]){
  const on=page({configurationAllowed:!running,status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS()}),onPhoneAccess(){}});
  assert.equal(sw(on).props['aria-checked'],true);assert.equal(sw(on).props.disabled,false,`enabled running=${running}`);
  const section=elements(on).find(e=>e.props['aria-label']==='Phone access setting')!;
  assert.equal(/Used at next start\./.test(words(section)),!running,'Used at next start only on the OFF screen');
  const off=page({configurationAllowed:!running,status:stubNetworkStatus('off',NOW,{phoneAccess:ACCESS({setting:'off'})}),onPhoneAccess(){}});
  assert.equal(sw(off).props['aria-checked'],false);assert.equal(sw(off).props.disabled,false);
 }
 assert.equal(sw(page({status:stubNetworkStatus('not-set-up',NOW),onPhoneAccess(){}})).props.disabled,true,'no phone link: switch disabled');
 const unavailable=page({status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS({controls:'unavailable'})}),onPhoneAccess(){}});
 assert.equal(sw(unavailable).props.disabled,true);assert.match(words(unavailable),/Phone access can’t be changed right now\. Try restarting zeroOS\./);
 for(const [change,label] of [['turning-on','Turning on…'],['turning-off','Turning off…'],['restarting','Restarting…']] as const){
  const t=page({status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS({change})}),onPhoneAccess(){}});assert.equal(sw(t).props.disabled,true,change);assert.match(words(t),new RegExp(label));
 }
 assert.equal(sw(page({status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS()}),onPhoneAccess(){},control:{busy:true,message:'',confirmOff:false}})).props.disabled,true,'disabled while an action runs');
});
test('r4: Restart phone link (Advanced) is enabled only when phone access is on, idle and controllable',()=>{
 assert.equal(restartButton(page({advanced:true,status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS()}),onRestart(){}}))!.props.disabled,false);
 const off=page({advanced:true,status:stubNetworkStatus('off',NOW,{phoneAccess:ACCESS({setting:'off'})}),onRestart(){}});
 assert.equal(restartButton(off)!.props.disabled,true);assert.match(words(off),/Turn on phone access first\./);
 assert.equal(restartButton(page({advanced:true,status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS({change:'restarting'})}),onRestart(){}}))!.props.disabled,true);
 assert.equal(restartButton(page({advanced:true,status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS({controls:'unavailable'})}),onRestart(){}}))!.props.disabled,true);
 assert.equal(restartButton(page({advanced:true,status:null,statusFailed:true,onRestart(){}}))!.props.disabled,true);
});
function controlStub(reply:(a:NetworkControlAction)=>Promise<NetworkControlResult>){
 const calls:NetworkControlAction[]=[];
 return {calls,source:{kind:'stub',act:async(a:NetworkControlAction)=>{calls.push(a);return reply(a);}} as NetworkControlSource};
}
async function withPage(status:ReturnType<typeof stubNetworkStatus>,control:NetworkControlSource,body:(ui:ReturnType<typeof harness>)=>Promise<void>,lifecycle:'off'|'ready'='ready'){
 const original=globalThis.fetch,previous=useZeroOS.getState();useZeroOS.setState({lifecycle,lifecycleRequest:null});
 const requests:string[]=[];globalThis.fetch=async(url,init)=>{requests.push(`${init?.method??'GET'} ${new URL(String(url)).pathname}`);return Response.json({ok:true,data:view});};
 const source:NetworkStatusSource={kind:'stub',load:async()=>status,phones:async()=>null,removePhone:async()=>{}};
 const ui=harness(()=>NetworkView({source,control}));
 try{ui.render();ui.flush();await settle();await body(ui);assert.deepEqual(requests.filter(r=>r.startsWith('POST')),[],'controls never post through anything but the control source (no native confirmation step)');}
 finally{ui.restore();globalThis.fetch=original;useZeroOS.setState(previous);}
}
const props_=(ui:ReturnType<typeof harness>)=>ui.render().props as NetworkPageProps;
test('r4: turning Phone access off asks first on the page, then sends one phone-access-off; turning on sends at once',async()=>{
 const after=stubNetworkStatus('off',NOW,{phoneAccess:ACCESS({setting:'off',lastChange:{action:'phone-access-off',result:'done',at:new Date(NOW).toISOString()}})});
 const c=controlStub(async()=>({result:'done',status:after}));
 await withPage(stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS()}),c.source,async ui=>{
  props_(ui).onPhoneAccess!();await settle();assert.deepEqual(c.calls,[],'Off asks first');
  let p=props_(ui);assert.equal(p.control?.confirmOff,true);
  const dialog=elements(NetworkPagePresentation(p)).find(e=>e.props.role==='alertdialog'&&e.props['aria-label']==='Turn off phone access')!;assert.ok(dialog);
  assert.match(words(dialog),/Turn off phone access\? Phones can’t reach this server until you turn it back on\./);
  p.onConfirmOff!(false);await settle();assert.equal(props_(ui).control?.confirmOff,false);assert.deepEqual(c.calls,[]);
  props_(ui).onPhoneAccess!();await settle();props_(ui).onConfirmOff!(true);await settle();
  assert.deepEqual(c.calls,['phone-access-off']);p=props_(ui);assert.equal(p.status?.phoneAccess?.setting,'off','status comes from the control reply');assert.equal(p.control?.busy,false);assert.equal(p.control?.message,'');
  p.onPhoneAccess!();await settle();assert.deepEqual(c.calls,['phone-access-off','phone-access-on'],'On sends at once');
 });
});
test('r4: Restart phone link and the hero Try again send restart; a fresh link that does not start reads plainly',async()=>{
 const c=controlStub(async()=>({result:'not-working',status:null}));
 await withPage(stubNetworkStatus('not-working',NOW,{phoneAccess:ACCESS()}),c.source,async ui=>{
  const tryAgain=elements(NetworkPagePresentation(props_(ui))).find(e=>!!e.props.onClick&&words(e)==='Try again')!;assert.ok(tryAgain,'hero Try again when not working');
  tryAgain.props.onClick!();await settle();assert.deepEqual(c.calls,['restart']);assert.equal(props_(ui).control?.message,CONTROL_NOT_WORKING);
  props_(ui).onRestart!();await settle();assert.deepEqual(c.calls,['restart','restart']);
 });
 assert.equal(elements(page({status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS()}),onRestart(){}})).filter(e=>!!e.props.onClick&&words(e)==='Try again').length,0,'Try again only when not working');
});
test('r4: control failures read what happened, why and what to try, with PA- codes; never raw text, never "Contact your Admin"',async()=>{
 for(const [kind,code] of [['busy','PA-BUSY'],['off','PA-OFF'],['bad-request','PA-400'],['unavailable','PA-503'],['signed-out','PA-401'],['not-allowed','PA-403'],['malformed','PA-BAD'],['transport','PA-NET']] as const){
  const c=controlStub(async()=>{throw new NetworkControlError(kind,kind==='unavailable'?503:undefined);});
  await withPage(stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS()}),c.source,async ui=>{
   props_(ui).onRestart!();await settle();const p=props_(ui);
   assert.equal(p.control?.message,networkControlFailureText('restart',new NetworkControlError(kind,503)));assert.ok(p.control!.message.endsWith(`Code ${code}`),kind);
   const t=visible(html({...p,now:NOW}));assert.ok(t.includes(p.control!.message),'shown on the page');assert.doesNotMatch(t,/Contact your Admin|\bMac\b|\bdevices?\b/);
  });
 }
 const raw=controlStub(async()=>{throw Error('raw ECONNRESET 127.0.0.1');});
 await withPage(stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS()}),raw.source,async ui=>{props_(ui).onPhoneAccess!();await settle();props_(ui).onConfirmOff!(true);await settle();const m=props_(ui).control!.message;assert.match(m,/Code PA-NET$/);assert.doesNotMatch(m,/ECONNRESET|127\.0/);});
});
test('r4: a 409 ZEROOS-NETWORK-LOCKED on Home network or Expert shows the one lock line, not a failure',async t=>{
 const access={phase:'allowed' as const,enabled:true,admin:true,reachable:true,generation:1,sessionId:'synthetic',account:'test',message:''};
 t.mock.method(studioAccess,'get',()=>access);
 const original=globalThis.fetch,previous=useZeroOS.getState();useZeroOS.setState({lifecycle:'off',lifecycleRequest:null});
 globalThis.fetch=async(_u,init)=>init?.method==='POST'?Response.json({ok:false,code:'ZEROOS-NETWORK-LOCKED',error:{message:'Turn zeroOS off to change this.'}},{status:409}):Response.json({ok:true,data:view});
 const source:NetworkStatusSource={kind:'stub',load:async()=>stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS()}),phones:async()=>null,removePhone:async()=>{}};
 const ui=harness(()=>NetworkView({source,control:controlStub(async()=>({result:'done',status:null})).source}));
 try{ui.render();ui.flush();await settle();
  props_(ui).onRoute!('select-current');await settle();let p=props_(ui);
  assert.equal(p.routeMessage,LOCK_LINE);assert.notEqual(p.message,NETWORK_FAILED);assert.ok(p.view,'the saved view stays');
  const section=elements(NetworkPagePresentation({...p,now:NOW})).find(e=>e.props['aria-label']==='Other computers (browser)')!;assert.match(words(section),/Turn zeroOS off to change this\./);
  p.onSave();await settle();p=props_(ui);assert.equal(p.message,LOCK_LINE);assert.ok(p.view);
 }finally{ui.restore();globalThis.fetch=original;useZeroOS.setState(previous);}
});
test('r4: N1 settings locked keeps Home network and Expert read-only even on the OFF screen',()=>{
 const locked=stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS(),settings:{homeNetwork:'locked',expert:'locked'}});
 const tree=page({advanced:true,configurationAllowed:true,status:locked});
 const section=elements(tree).find(e=>e.props['aria-label']==='Other computers (browser)')!;
 assert.equal(elements(section).filter(e=>e.props.onClick&&/^(Change|Remove|Set up)$/.test(words(e))).length,0);assert.match(words(section),/Turn zeroOS off to change this\./);
 assert.equal(elements(tree).find(e=>!!e.props.onClick&&words(e)==='Save, used at next start'),undefined,'Expert save hidden while locked');
 const open=page({advanced:true,configurationAllowed:true,status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS()})});
 assert.ok(elements(open).find(e=>!!e.props.onClick&&words(e)==='Save, used at next start'),'editable when N1 says editable and zeroOS is off');
});

test('r4: the page sends controls only through networkControlSource (no direct route, no native confirmation call)',()=>{
 const src=fs.readFileSync('src/components/zeroos/system/Network.tsx','utf8');
 assert.doesNotMatch(src,/p3-network-control|P3_NETWORK_CONTROL_ENDPOINT|confirmEffect|nativeConfirmation|freshAuth/);
 assert.match(src,/controlSource\.act\(action/);
});

// t2062u: the Advanced control is the app's standard on/off switch, the same one the per-person Imagine/BioVault switches use.
test('t2062u: Advanced is the shared Users & Access on/off switch (role switch, label Advanced, state shown)',async()=>{
 for(const advanced of [false,true]){
  let asked:boolean|null=null;
  const tree=page({advanced,onAdvanced:v=>{asked=v;}});
  const control=elements(tree).find(e=>(e.props as Record<string,unknown>)['aria-label']==='Advanced')!;assert.ok(control,'an Advanced control');
  const pr=control.props as Record<string,unknown>&{onClick():void};
  assert.equal(control.type,'button');assert.equal(pr.role,'switch');assert.equal(pr['aria-checked'],advanced,'the switch shows its state');assert.equal(pr.className,'ua-switch ');
  pr.onClick();assert.equal(asked,!advanced,'one click flips it');
  assert.match(html({advanced}),new RegExp(`<label class="zero-on-off [^"]*">Advanced<button type="button" class="ua-switch " role="switch" aria-checked="${advanced}" aria-label="Advanced"></button>`),'inside the .zero-on-off scope so it gets the same look');
 }
 const {sw}=await import('../src/components/zeroos/onOffSwitch');
 assert.equal(renderToStaticMarkup(sw(true,'Imagine',()=>{},false)),'<button type="button" class="ua-switch " role="switch" aria-checked="true" aria-label="Imagine"></button>','the Imagine/BioVault switch markup is unchanged');
 assert.equal(renderToStaticMarkup(sw(false,'BioVault',()=>{},true,'super')),'<button type="button" class="ua-switch super" role="switch" aria-checked="false" aria-label="BioVault" disabled=""></button>');
 const board=fs.readFileSync('src/components/zeroos/users-access/UsersAccessBoard.tsx','utf8'),net=fs.readFileSync('src/components/zeroos/system/Network.tsx','utf8');
 assert.match(board,/import \{sw\} from '\.\.\/onOffSwitch';/);assert.doesNotMatch(board,/function sw\(/,'one switch, not a copy');
 assert.match(net,/import \{sw\} from '\.\.\/onOffSwitch';/);assert.doesNotMatch(net,/aria-label="Advanced"/,'the old hand-made button is gone');
 const css=fs.readFileSync('src/components/zeroos/users-access/usersAccess.css','utf8');
 for(const rule of ['.ua-switch{','.ua-switch:after{','.ua-switch[aria-checked=true]{','.ua-switch[aria-checked=true]:after{'])assert.ok(css.includes(`[data-users-access] ${rule.slice(0,-1)},.zero-on-off ${rule}`),`one look for both scopes: ${rule}`);
});

// t2062u layout: Network (Advanced off and on) sits in the same standard page frame as Users & Access, not a page-specific width.
test('t2062u layout: Network uses the Users & Access standard page frame, Advanced off and on',async()=>{
 const primitives=await import('../src/components/zeroos/primitives') as Record<string,unknown>;
 const OUTER=primitives.STANDARD_PAGE_OUTER,INNER=primitives.STANDARD_PAGE_INNER;
 assert.equal(OUTER,'h-full min-w-0 overflow-x-hidden overflow-y-auto px-3.5 pt-5 pb-14 sm:px-[30px] sm:pt-[30px] sm:pb-[60px]','the frame Users & Access already used');
 assert.equal(INNER,'mx-auto max-w-[1240px]','the Users & Access content width, not a new one');
 const {UsersAccessView}=await import('../src/components/zeroos/users');
 const users=UsersAccessView() as React.ReactElement<{className:string;children:React.ReactElement<{className:string}>}>;
 assert.equal(users.props.className,OUTER);assert.equal(users.props.children.props.className,INNER);
 const frames:string[]=[];
 for(const advanced of [false,true]){
  const tree=page({advanced}) as React.ReactElement<{className:string;children:React.ReactNode}>;
  assert.equal(tree.props.className,OUTER,`outer frame, advanced=${advanced}`);
  const kids=React.Children.toArray(tree.props.children) as React.ReactElement<{className:string;children:React.ReactNode}>[];
  assert.equal(kids.length,1,'everything sits in the one content column');assert.equal(kids[0].props.className,INNER,`content column, advanced=${advanced}`);
  const h=html({advanced});assert.match(h,/^<div class="[^"]*" data-network-page="true"><div class="mx-auto max-w-\[1240px\]">/);
  frames.push(h.slice(0,h.indexOf('>',h.indexOf('max-w-[1240px]'))+1));
 }
 assert.equal(frames[0],frames[1],'Simple and Advanced share the same frame');
 assert.match(fs.readFileSync('src/components/zeroos/OffNetworkSetup.tsx','utf8'),/<div className="px-3\.5 pt-4 sm:px-\[30px\]"><div className=\{STANDARD_PAGE_INNER\}><PersonalToolsSection\/><\/div><\/div>/,'the OFF screen panel uses the same side padding and content column as Network');
});

// t2062u r2 (narrow-column bug): the page grid's single column used to be an implicit `auto` track, sized to its content
// and stretched only by the engine's default. With short Simple content and no stretch that is a narrow left column, while
// Advanced (long lines) reaches full width. Pin an explicit full-width track so the width never depends on content.
test('t2062u r2 layout: Simple and Advanced fill one explicit full-width column (width never depends on content)',()=>{
 const COLUMN='grid w-full grid-cols-[minmax(0,1fr)] gap-4';
 const grids:string[]=[];
 for(const advanced of [false,true])for(const st of STATES)for(const phonesList of [null,phones]){
  const tree=page({advanced,status:stubNetworkStatus(st,NOW),phones:phonesList}) as React.ReactElement<{children:React.ReactElement<{children:React.ReactNode}>}>;
  const inner=tree.props.children;
  const kids=React.Children.toArray(inner.props.children) as React.ReactElement<{className?:string;children?:React.ReactNode}>[];
  assert.equal(kids.length,2,'the header, then the one column');
  assert.equal(kids[1].type,'div');assert.equal(kids[1].props.className,COLUMN,`${advanced}/${st}`);grids.push(kids[1].props.className!);
  const h=html({advanced,status:stubNetworkStatus(st,NOW),phones:phonesList});
  if(advanced)assert.match(h,/<div class="grid w-full grid-cols-\[minmax\(0,1fr\)\] gap-4" data-network-advanced="true">/,'Advanced block: same explicit column');
  else assert.doesNotMatch(h,/data-network-advanced/);
 }
 assert.equal(new Set(grids).size,1,'Simple and Advanced share the same column');
});

// t2062u r2: Phone access uses the same on/off switch as Advanced and the per-person Imagine/BioVault switches.
// Its behaviour (confirm before off, lock line, PA codes, disabled/busy) stays pinned by the r4 tests above.
test('t2062u r2: Phone access is the shared on/off switch (role switch, label Phone access, state shown, same enable rules)',()=>{
 const pa=(tree:React.ReactNode)=>elements(tree).find(e=>e.props['aria-label']==='Phone access'&&e.props.role==='switch')!;
 for(const on of [true,false])for(const running of [true,false]){
  let clicks=0;
  const tree=page({configurationAllowed:!running,status:stubNetworkStatus(on?'ready':'off',NOW,{phoneAccess:ACCESS({setting:on?'on':'off'})}),onPhoneAccess(){clicks++;}});
  const s=pa(tree);assert.equal(s.type,'button');assert.equal(s.props.className,'ua-switch ');assert.equal(s.props['aria-checked'],on);assert.equal(s.props.disabled,false);
  (s.props.onClick as ()=>void)();assert.equal(clicks,1,'one click asks the page once');
  assert.match(html({configurationAllowed:!running,status:stubNetworkStatus(on?'ready':'off',NOW,{phoneAccess:ACCESS({setting:on?'on':'off'})}),onPhoneAccess(){}}),new RegExp(`<div class="zero-on-off flex flex-col items-end gap-1"><button type="button" class="ua-switch " role="switch" aria-checked="${on}" aria-label="Phone access"></button>`));
 }
 assert.equal(pa(page({status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS()})})).props.disabled,true,'not wired: disabled');
 assert.equal(pa(page({status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS({change:'turning-off'})}),onPhoneAccess(){}})).props.disabled,true,'changing: disabled');
 assert.equal(pa(page({status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS()}),onPhoneAccess(){},control:{busy:true,message:'',confirmOff:false}})).props.disabled,true,'busy: disabled');
 const net=fs.readFileSync('src/components/zeroos/system/Network.tsx','utf8');
 assert.match(net,/sw\(access\.on,'Phone access',/);assert.doesNotMatch(net,/aria-label="Phone access"/,'the hand-made pill is gone');
});

// CR LOW on r1: outside Users & Access the shared switch must get the same keyboard focus ring as inside it.
test('t2062u r2: the shared switch keeps the Users & Access focus ring on Network (Advanced, Phone access)',()=>{
 const css=fs.readFileSync('src/components/zeroos/users-access/usersAccess.css','utf8');
 assert.ok(css.includes('[data-users-access] :focus-visible,.zero-on-off .ua-switch:focus-visible{outline:2px solid var(--color-accent);outline-offset:2px}'),'one focus-ring rule for both scopes, same declarations as Users & Access');
 for(const label of ['Advanced','Phone access'])assert.match(html({status:stubNetworkStatus('ready',NOW,{phoneAccess:ACCESS()}),onPhoneAccess(){}}),new RegExp(`class="zero-on-off [^"]*">(Advanced)?<button type="button" class="ua-switch " role="switch" aria-checked="(true|false)" aria-label="${label}"`),`${label} sits in the .zero-on-off scope`);
});

// UI check 69170 M1: on the OFF screen the Home network row always has its control. It was hidden when the saved browser
// address has no listen port (the server refuses a route for it); it never depended on Phone access.
test('M1: OFF screen Home network shows Set up; disabled with a plain line when the browser address can\'t take a route (not tied to Phone access)',()=>{
 const {routeBinding:_r,listenPort:_p,...noPort}=view.profile!;void _r;void _p;
 const ineligible={...view,profile:{...noPort,version:1 as const}} as unknown as PrivateConnectionView;
 const home=(over:Partial<NetworkPageProps>)=>elements(page({configurationAllowed:true,...over})).find(e=>e.props['aria-label']==='Other computers (browser)')!;
 for(const on of [true,false]){
  const status=stubNetworkStatus('ready',NOW,{phoneAccess:{setting:on?'on':'off',controls:'available',change:'idle',lastChange:null}});
  const s=home({view:ineligible,status}),buttons=elements(s).filter(e=>/^(Change|Remove|Set up)$/.test(words(e))&&(e.props as {variant?:string}).variant==='outline');
  assert.deepEqual(buttons.map(b=>[words(b),b.props.disabled]),[['Set up',true]],`phone access ${on}`);
  assert.match(words(s),/Set up isn't available yet\./);assert.doesNotMatch(words(s),/isn’t available|for this browser address/,'r2-copy2: straight apostrophe, short line');assert.doesNotMatch(words(s),/Turn on Phone access first/);
 }
 const ok=home({view});assert.deepEqual(elements(ok).filter(e=>/^(Change|Remove|Set up)$/.test(words(e))&&(e.props as {variant?:string}).variant==='outline').map(b=>[words(b),b.props.disabled]),[['Change',false],['Remove',false]]);
 assert.doesNotMatch(words(ok),/Set up isn't available yet/);
 const unsaved={...view,profile:{...view.profile!,routeBinding:undefined}} as PrivateConnectionView;
 assert.deepEqual(elements(home({view:unsaved})).filter(e=>/^(Change|Remove|Set up)$/.test(words(e))&&(e.props as {variant?:string}).variant==='outline').map(b=>[words(b),b.props.disabled]),[['Set up',false]]);
 const running=elements(page({configurationAllowed:false,view:ineligible})).find(e=>e.props['aria-label']==='Other computers (browser)')!;
 assert.equal(elements(running).filter(e=>/^(Change|Remove|Set up)$/.test(words(e))).length,0);assert.match(words(running),/Turn zeroOS off to change this\./);
});

// UI check 69170 M3: the Advanced phone-link control card is labelled "Phone link" in the same eyebrow style as READINESS.
test('M3: Advanced phone-link control card has the "Phone link" eyebrow, same style as Readiness',()=>{
 for(const st of STATES)for(const running of [false,true]){
  const h=html({advanced:true,status:stubNetworkStatus(st,NOW),configurationAllowed:!running});
  const ready=/<p class="([^"]+)">Readiness<\/p>/.exec(h)![1];
  const card=/<div class="zero-panel[^"]*"[^>]*><div class="[^"]*" data-phone-link-control="true"><p class="([^"]+)">Phone link<\/p>[\s\S]*?Restart phone link<\/button><\/div><\/div>/.exec(h);
  assert.ok(card,`${st}/${running}: the control card starts with the Phone link label`);assert.equal(card![1],ready,'same eyebrow style as Readiness');
 }
});

// UI check 69170 M4: at 1024 px the Last stop value broke mid-word ("sig n-in", "01: 23"). Values wrap at words; the time stays whole.
test('M4: Advanced values wrap at words only (no break-all) and the Last stop time never splits',()=>{
 const src=fs.readFileSync('src/components/zeroos/system/Network.tsx','utf8');
 assert.doesNotMatch(src,/break-all|break-anywhere|overflow-wrap:\s*anywhere|word-break:\s*break-all/,'no mid-word breaking anywhere on the page');
 const h=html({advanced:true,status:stubNetworkStatus('not-working',NOW)});
 const dds=[...h.matchAll(/<dd class="([^"]*)">/g)].map(m=>m[1]);assert.ok(dds.length>5);for(const c of dds)assert.equal(c,'min-w-0 break-words');
 const stop=/<dt class="text-muted">Last stop<\/dt><dd class="[^"]*">([\s\S]*?)<\/dd>/.exec(h)![1];
 assert.match(stop,/^[^<]*needs sign-in to the network · <span class="whitespace-nowrap">[^<]+<\/span>$/,'the time is one unbreakable span');
});

// r2-copy2 (Design): one PHONE LINK eyebrow only. The restart strip keeps "Phone link"; the details card is "Link details".
test('r2-copy2: the details card eyebrow is "Link details"; "Phone link" labels only the restart strip',()=>{
 for(const st of STATES){
  const h=html({advanced:true,status:stubNetworkStatus(st,NOW)});
  assert.equal(h.match(/>Phone link<\/p>/g)?.length,1,`${st}: one Phone link eyebrow`);
  assert.match(h,/data-phone-link-control="true"><p class="[^"]+">Phone link<\/p>/,`${st}: on the restart strip`);
  const ready=/<p class="([^"]+)">Readiness<\/p>/.exec(h)![1];
  const card=/<section aria-label="Link details"><div class="[^"]*"><p class="([^"]+)">Link details<\/p><\/div><dl[^>]*><div class="contents"><dt class="text-muted">Last stop<\/dt>/.exec(h);
  assert.ok(card,`${st}: the details card is Link details, holding Last stop`);assert.equal(card![1],ready,'same eyebrow style');
 }
});

// Final UI check 69170 F1: the Storage "Used" bar is clipped only by its track's overflow:hidden. Anything that lifts
// overflow (the full-page renderer sets overflow:visible on every element) lets the full-width, translated indicator
// draw outside the card and across the sidebar. The track also clips by clip-path, which overflow overrides can't lift.
test('F1: every progress bar track clips its indicator by clip-path as well as overflow (bar stays inside its card)',async()=>{
 const {Progress}=await import('../src/components/ui/progress');
 const h=renderToStaticMarkup(createElement(Progress,{value:44}));
 const cls=/<div[^>]*role="progressbar"[^>]*class="([^"]+)"|<div[^>]*class="([^"]+)"[^>]*role="progressbar"/.exec(h)!;const c=(cls[1]??cls[2]).split(' ');
 for(const k of ['relative','w-full','overflow-hidden','rounded-full','[clip-path:inset(0_round_9999px)]'])assert.ok(c.includes(k),k);
 assert.match(fs.readFileSync('src/components/zeroos/system/Storage.tsx','utf8'),/<Progress value=\{pct \?\? 0\} className="mt-4" \/>/,'Storage uses the shared bar');
});

// Final UI check 69170 F2: on System > Storage the cards sit in a mx-auto max-w-5xl frame but the title and tabs did not,
// so at 1440+ the header started left of the cards. The header (first child) now gets the same frame.
test('F2: Storage puts the System title and tabs in the same frame as its cards',()=>{
 const src=fs.readFileSync('src/components/zeroos/system/Storage.tsx','utf8');
 const m=/<div className="([^"]*)">\s*<SystemChrome tab="storage" \/>\s*<div className="([^"]*)">/.exec(src)!;assert.ok(m,'scroller > SystemChrome, then the card frame');
 const scroller=m[1].split(' '),frame=m[2].split(' ');
 assert.deepEqual(frame,['mx-auto','max-w-5xl']);
 for(const k of frame)assert.ok(scroller.includes(`[&>:first-child]:${k}`),`header gets ${k}`);
 for(const k of ['p-4','md:p-7'])assert.ok(scroller.includes(k),'same padding (one scroller)');
});
// 205 S8-a D2b (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §9.1): with no stored profile, Set up shows (enabled on
// the OFF screen); the Supervisor publishes the fixed profile plus the route in that one write.
test('Home network Set up shows when no profile is stored',()=>{
 const none={...view,profile:null},section=(over:Partial<NetworkPageProps>)=>elements(page({view:none,...over})).find(e=>e.props['aria-label']==='Other computers (browser)')!;
 let clicked='';const off=section({configurationAllowed:true,onRoute:a=>{clicked=a;}});
 const buttons=elements(off).filter(e=>/^(Change|Remove|Set up)$/.test(words(e))&&(e.props as {variant?:string}).variant==='outline');
 assert.deepEqual(buttons.map(b=>[words(b),b.props.disabled]),[['Set up',false]]);buttons[0].props.onClick!();assert.equal(clicked,'select-current');
 assert.doesNotMatch(words(off),/Set up isn't available yet/);
 assert.equal(elements(section({configurationAllowed:false})).filter(e=>/^(Change|Remove|Set up)$/.test(words(e))).length,0,'running: lock line only');
});

// 205 S8-b item 3 (gate §10 rules 2 and 6, Owner L251): the phone link runs zeroOS's own built-in network connection, so "check
// Tailscale is running" was wrong advice. Each way it can stop gets its own line that says what to do next.
test('not working: a line for each stop that says what to do next, never "check Tailscale is running"',()=>{
 const NEXT:Record<string,RegExp>={'needs-login':/signed out of its private phone network.*Try again won.t fix this\. Keep this screen and ask for help\./,
  'needs-machine-auth':/waiting for approval.*Machines page.*approve it, then press Try again\./,'wait-deadline':/couldn.t reach Tailscale in time\. Check this computer.s internet connection, then press Try again\./,
  'clean-stop':/was stopped\. Press Try again\./,stopped:/was stopped\. Press Try again\./};
 const lines=new Set<string>();
 for(const stage of [...P3_STOP_STAGES,null]){const line=notWorkingNext(stage);lines.add(line);
  assert.match(line,stage&&NEXT[stage]?NEXT[stage]:/Press Try again\. If it stops again, turn zeroOS off and on\./,String(stage));
  assert.doesNotMatch(line,/check Tailscale is running|\bMac\b|macOS|\bdevices?\b|iPhone/,String(stage));
  const st=stubNetworkStatus('not-working',NOW);st.phoneConnection.stopStage=stage;
  const t=words(page({status:st,onRestart(){}}));assert.ok(t.includes(line),String(stage));assert.match(t,/Try again/);
 }
 assert.ok(lines.size>=4,'the lines differ by stop');
 for(const f of ['src/components/zeroos/system/Network.tsx','src/lib/zeroos/networkStatusSource.ts','src/lib/zeroos/networkControlSource.ts'])assert.doesNotMatch(fs.readFileSync(f,'utf8'),/check Tailscale is running/,f);
});

test('a ready link with new invitations blocked identifies the paired-phone scope in Simple and Advanced',()=>{
 for(const advanced of [false,true]){
  const status=stubNetworkStatus('ready',NOW);
  assert.doesNotMatch(words(page({status,advanced})),/Ready for paired phones|New invitations are unavailable/);
  status.invitesCanBeMade=false;
  for(const state of ['saved','unavailable','not-saved'] as const){
   status.keys.inviteClient=state==='saved'?{state,masked:'••••3f2a'}:{state,masked:null};
   const text=words(page({status,advanced}));
   assert.match(text,/Ready for paired phones.*New invitations are unavailable/);
   assert.doesNotMatch(text,/Phone access is not set up/);
  }
 }
});
