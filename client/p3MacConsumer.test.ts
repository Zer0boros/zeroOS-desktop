import {P3_NETWORK_COPY} from '../shared/contracts/p3NetworkStatus';
import {P3EasySetupPresentation} from '../src/components/zeroos/system/P3EasySetup';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {createP3HostApi,parseP3SetupView,type P3HostApi} from '../src/lib/zeroos/p3HostApi';
import {P3NetworkSetup,P3NetworkPresentation,type P3NetworkContext,type P3NetworkPresentationProps} from '../src/components/zeroos/system/P3NetworkSetup';
import {UsersAccessBoard,phoneInvite} from '../src/components/zeroos/users-access/UsersAccessBoard';
import {createUsersAccessClient} from '../src/lib/zeroos/usersAccessClient';
import {harness,settle,deferred} from './phase2dUiHarness';
import type {P3SetupView} from '../shared/contracts/p3Setup';
import type {P3PhoneInvitationResult} from '../shared/contracts/p3PhoneInvitation';
import test from 'node:test';
import assert from 'node:assert/strict';
import {UsersAccessBoardController,needsFreshApprove} from '../src/lib/zeroos/usersAccessBoard';
import {detail} from '../src/components/zeroos/users-access/UsersAccessBoard';
import type {BoardPerson,BoardData,UsersAccessClient} from '../src/lib/zeroos/usersAccessClient';
import {words,elements} from './phase2dUiHarness';
const now=1800000000000;
const person:BoardPerson={id:'person_'+'a'.repeat(32),name:'Synthetic Casey',accountRevision:3,remoteRevision:4,status:'approved',signedIn:false,super:false,superChangedAt:null,canPower:false,canInvite:false,rolesRevision:0,features:{chat:true,projects:true,library:false,memory:false,imagine:true,biovault:false},approvedCredentials:1,devices:[],lastSeenAt:null};
const data:BoardData={serverNow:now,fetchedAt:now,reviewMs:900000,origin:'https://zeroos.home.arpa:8443',people:[person],requests:[],invites:[],inviteLimit:32,remotePower:'disabled'};
test('existing person has a separate Add iPhone action beside unchanged browser Add device',()=>{
 const c=new UsersAccessBoardController({} as UsersAccessClient,{data,sel:person.id},()=>now),tree=detail(c.state,c,c.selected());assert.ok(elements(tree).some(e=>words(e).trim()==='Add device'));assert.ok(elements(tree).some(e=>words(e).trim()==='Add iPhone'));
});
test('ordinary person device approval also announces existing fresh Mac authentication',()=>{assert.equal(needsFreshApprove(person),true);});

const vector=(JSON.parse(readFileSync(new URL('../shared/contracts/p3Codec.vectors.json',import.meta.url),'utf8')) as {invitation:{text:string;passphrase:string}}).invitation;
const setup:P3SetupView={status:'ready',storeId:'synthetic-store',epoch:1,revision:8,configurationSha256:'a'.repeat(64),custody:{state:'configured',recordSha256:'b'.repeat(64),serverId:'srvabcdefghijklmnop',generation:'01234567-89ab-4cde-8f01-23456789abcd',origin:'https://zeroos.home.arpa',caPin:'sha256:'+'c'.repeat(64),expiresAt:'2030-01-01T00:00:00.000Z',node:{tailnetId:'synthetic-network',selfStableId:'synthetic-server',selfKey:'nodekey:'+'a'.repeat(64),hostname:'synthetic-service',controlUrl:'https://controlplane.tailscale.com'}}};
const preparedSetup:P3SetupView={...setup,custody:{...setup.custody,state:'prepared',node:undefined} as P3SetupView['custody']};
const absent:P3SetupView={...setup,custody:{state:'absent'}};
const key='tskey-auth-SYNTHETIC_PHONE_ONLY';
const issued=(targetId=person.id,keyUntil=now+60000):P3PhoneInvitationResult=>({status:'prepared',targetId:targetId as never,invitation:{id:'AAAAAAAAAAAAAAAAAAAAAA',text:vector.text,passphrase:vector.passphrase,expiresAt:now+300000,keyUntil}});
const json=(data:unknown,status=200)=>Response.json({ok:true,data},{status});
test('typed P3 host client preserves exact closed prepare/enroll request and saved restart response',async()=>{
 for(const kind of ['prepare','enroll'] as const){const view=kind==='prepare'?absent:preparedSetup,calls:{url:string;init?:RequestInit}[]=[],api=createP3HostApi('',async(url,init)=>{calls.push({url:String(url),init});return json({...view,status:'restart-required',custody:kind==='prepare'?preparedSetup.custody:setup.custody});});const signal=new AbortController().signal;
  assert.equal((kind==='prepare'?await api.prepare(view,signal):await api.enroll(view,'synthetic-network','tskey-auth-SYNTHETIC_SERVER',signal)).status,'restart-required');assert.equal(calls.length,1);assert.equal(calls[0].init?.credentials,'include');assert.equal(calls[0].init?.cache,'no-store');assert.equal(calls[0].url,kind==='prepare'?'/identity/p3-setup':'/identity/p3-enroll');
  assert.deepEqual(Object.keys(JSON.parse(String(calls[0].init?.body))).sort(),(kind==='prepare'?['operation','expectedRevision','configurationSha256','recordSha256']:['expectedRevision','configurationSha256','recordSha256','expectedTailnetId','authKey']).sort());
 }
 for(const change of [{status:'connected'},{revision:-1},{configurationSha256:'bad'},{custody:{state:'configured'}},{extra:true}])assert.throws(()=>parseP3SetupView({...setup,...change}));
 const wrong=createP3HostApi('',async()=>json({...preparedSetup,status:'restart-required',storeId:'another-store'}));await assert.rejects(wrong.prepare(absent,new AbortController().signal),/unconfirmed/);
});
test('provider setup consumes optional closed provider state and preserves configured service on save',async()=>{
 const view={...setup,provider:{state:'absent' as const}},saved={...setup,status:'restart-required',provider:{state:'configured',fingerprint:'d'.repeat(64)}};let sent:any;
 assert.deepEqual(parseP3SetupView(view),view);
 for(const provider of [{state:'configured'},{state:'configured',fingerprint:'bad'},{state:'absent',extra:true},{state:'ready'}])assert.throws(()=>parseP3SetupView({...setup,provider}));
 const api=createP3HostApi('',async(_url,init)=>{sent=JSON.parse(String(init?.body));return json(saved);});
 await api.configureProvider(view,'synthetic-client','tskey-client-SYNTHETIC_ONLY',true,new AbortController().signal);
 assert.deepEqual(sent,{operation:'provider',expectedRevision:8,configurationSha256:setup.configurationSha256,recordSha256:'b'.repeat(64),providerFingerprint:null,clientId:'synthetic-client',clientSecret:'tskey-client-SYNTHETIC_ONLY',networkRequirementsConfirmed:true});
 const changed=createP3HostApi('',async()=>json({...saved,custody:{...setup.custody,recordSha256:'e'.repeat(64)}}));await assert.rejects(changed.configureProvider(view,'synthetic-client','tskey-client-SYNTHETIC_ONLY',true,new AbortController().signal),/unconfirmed/);
 assert.throws(()=>api.configureProvider(setup,'synthetic-client','tskey-client-SYNTHETIC_ONLY',true,new AbortController().signal));
 assert.throws(()=>api.configureProvider(view,'synthetic-client','tskey-client-SYNTHETIC_ONLY',false,new AbortController().signal));
});
test('typed issuer consumes all409 outcomes and rejects malformed/mismatched/late secret responses without retry',async()=>{
 const input={targetId:person.id as never,accountRevision:3,remoteRevision:4,configurationSha256:'a'.repeat(64),recordSha256:'b'.repeat(64),authKey:key,keyUntil:now+60000};
 for(const status of ['not-created','unknown','prepared-but-undelivered'] as const){let posts=0;const api=createP3HostApi('',async()=>{posts++;return json({status},409);});assert.deepEqual(await api.invite(input,new AbortController().signal),{status});assert.equal(posts,1);}
 for(const value of [issued('person_'+'b'.repeat(32)),{...issued(),extra:true},{status:'prepared',targetId:person.id,invitation:{id:'bad',text:'bad',passphrase:'bad',expiresAt:now+1,keyUntil:input.keyUntil}}]){let posts=0;const api=createP3HostApi('',async()=>{posts++;return json(value);});assert.equal((await api.invite(input,new AbortController().signal)).status,'unknown');assert.equal(posts,1);}
 const wait=deferred<Response>(),controller=new AbortController();let posts=0;const api=createP3HostApi('',async()=>{posts++;return wait.promise;}),result=api.invite(input,controller.signal);controller.abort();assert.equal((await result).status,'unknown');wait.resolve(json(issued()));await settle();assert.equal(posts,1);
 const failed=createP3HostApi('',async()=>{throw Error('transport lost');});assert.equal((await failed.invite(input,new AbortController().signal)).status,'unknown');
});
test('actual UsersAccessClient maps one selected person and current service digests to the phone issuer',async()=>{
 let request:unknown;const api=createP3HostApi('',async(url,init)=>{if(!init?.method)return json(setup);request=JSON.parse(String(init.body));return json(issued());});const client=createUsersAccessClient({} as never,{} as never,()=>now,undefined,api);const signal=new AbortController().signal,view=await client.phoneSetup!(signal);assert.equal((await client.addIPhone!(person,view,key,now+60000,signal)).status,'prepared');assert.deepEqual(request,{targetId:person.id,accountRevision:3,remoteRevision:4,configurationSha256:'a'.repeat(64),recordSha256:'b'.repeat(64),authKey:key,keyUntil:now+60000});
});
function phoneBoard(){
 let at=now,current=structuredClone(data),authority:string|null='synthetic-host',posts=0,reads=0;const wait={issue:undefined as undefined|(()=>Promise<P3PhoneInvitationResult>)};
 const client={load:async()=>{reads++;return structuredClone(current);},phoneSetup:async()=>structuredClone(setup),addIPhone:async(p:BoardPerson,_view:P3SetupView,_key:string,keyUntil:number)=>{posts++;if(wait.issue)return wait.issue();const result=issued(p.id,keyUntil);if(result.status==='prepared'){current.people[0].remoteRevision++;current.invites=[{id:result.invitation.id,name:p.name,targetId:p.id,createdAt:now,openBy:result.invitation.expiresAt,state:'prepared'}];}return result;}} as unknown as UsersAccessClient;
 const c=new UsersAccessBoardController(client,{data:structuredClone(current),sel:person.id},()=>at,()=>authority);
 const draft=async(keyUntil=now+60000)=>{await c.addIPhone();assert.equal(c.state.phone?.phase,'draft');c.phoneDraft('key',key);c.phoneDraft('keyUntil',new Date(keyUntil).toISOString());};
 return {c,client,wait,draft,posts:()=>posts,reads:()=>reads,advance:(n:number)=>{at+=n;},loss:()=>{authority=null;c.refreshPhoneAuthority();},data:()=>current,replace:(d:BoardData)=>{current=d;}};
}
test('actual phone controller shows one full selectable package/passphrase, uses earlier expiry and renders the one-scan QR',async()=>{
 const f=phoneBoard();await f.draft();assert.equal(f.c.canMakePhone(),true);await f.c.makePhone();assert.equal(f.posts(),1);assert.equal(f.c.state.phone?.phase,'prepared');const rendered=renderToStaticMarkup(phoneInvite(f.c.state,f.c));assert.ok(rendered.includes(vector.text));assert.ok(rendered.includes(vector.passphrase));assert.match(rendered,/Copy invitation|Invitation package/);assert.match(rendered,/Invitation QR code/);assert.match(rendered,/<svg/);assert.match(rendered,/1:00/);f.c.dismissInvite();assert.equal(f.c.state.phone,null);await f.c.load();assert.equal(f.c.state.phone,null);assert.equal(f.posts(),1);
});
test('empty/invalid key or expired key cannot submit; native wait cannot publish twice',async()=>{
 const f=phoneBoard();await f.c.addIPhone();await f.c.makePhone();assert.equal(f.posts(),0);f.c.phoneDraft('key','wrong');f.c.phoneDraft('keyUntil',new Date(now+60000).toISOString());await f.c.makePhone();assert.equal(f.posts(),0);f.c.phoneDraft('key',key);f.c.phoneDraft('keyUntil',new Date(now).toISOString());await f.c.makePhone();assert.equal(f.posts(),0);
 f.c.phoneDraft('keyUntil',new Date(now+60000).toISOString());const held=deferred<P3PhoneInvitationResult>();f.wait.issue=()=>held.promise;const pending=f.c.makePhone();await f.c.makePhone();assert.equal(f.posts(),1);assert.equal(f.c.state.phone?.phase,'waiting');assert.equal(JSON.stringify(f.c.state).includes(key),false);held.resolve({status:'unknown'});await pending;assert.equal(f.c.state.phone,null);assert.match(f.c.state.note!.text,/could not be confirmed/);assert.doesNotMatch(f.c.state.note!.text,/Nothing changed/);
});
for(const exit of ['tab','person','session','dispose','revision'] as const)test('late phone result cannot reveal a package after '+exit+' change',async()=>{
 const f=phoneBoard();await f.draft();const held=deferred<P3PhoneInvitationResult>();f.wait.issue=()=>held.promise;const pending=f.c.makePhone();
 if(exit==='tab')f.c.tab('people');else if(exit==='person')f.c.open('person_'+'b'.repeat(32));else if(exit==='session')f.loss();else if(exit==='dispose')f.c.dispose();else{f.data().people[0].accountRevision++;await f.c.load();}
 held.resolve(issued());await pending;assert.equal(f.c.state.phone,null);assert.equal(JSON.stringify(f.c.state).includes(vector.passphrase),false);assert.equal(f.posts(),1);
});
for(const expired of ['key','claim'] as const)test('phone package disappears at '+expired+' expiry without another POST',async()=>{const f=phoneBoard();await f.draft(expired==='key'?now+60000:now+600000);await f.c.makePhone();f.advance(expired==='key'?60000:300000);f.c.tick();assert.equal(f.c.state.phone,null);assert.equal(f.posts(),1);});
test('backend phone outcomes retain truthful distinct messages with no secret reconstruction',async()=>{
 for(const status of ['not-created','unknown','prepared-but-undelivered'] as const){const f=phoneBoard();await f.draft();f.wait.issue=async()=>({status});await f.c.makePhone();assert.equal(f.c.state.phone,null);assert.equal(f.posts(),1);assert.equal(f.c.state.note?.tone,'fail');assert.doesNotMatch(f.c.state.note!.text,/Nothing changed/);assert.match(f.c.state.note!.text,status==='not-created'?/No iPhone invitation was created/:status==='unknown'?/could not be confirmed/:/was prepared.*not delivered/);}
});
function networkHarness(initial:P3SetupView=absent){
 let context:P3NetworkContext={allowed:true,session:'synthetic-host'},saved=structuredClone(initial),posts=0,loads=0;const pending={enroll:undefined as undefined|(()=>Promise<P3SetupView>),provider:undefined as undefined|((signal:AbortSignal)=>Promise<P3SetupView>)};
 const api={configureProvider:async(_v:P3SetupView,_id:string,_secret:string,_ack:boolean,signal:AbortSignal)=>{posts++;if(pending.provider)return pending.provider(signal);return {...saved,status:'restart-required',provider:{state:'configured',fingerprint:'d'.repeat(64)}};},load:async()=>{loads++;return structuredClone(saved);},prepare:async()=>{posts++;saved=structuredClone(preparedSetup);return {...saved,status:'restart-required'};},enroll:async()=>{posts++;if(pending.enroll)return pending.enroll();saved=structuredClone(setup);return {...saved,status:'restart-required'};},invite:async()=>({status:'unknown'}),/* 205 S8-c: minting is not used by these manual-path checks. */mint:async()=>({status:'unknown'}),/* 205 S8-b: Connect is not used by these manual-path checks. */connect:async()=>{throw Error('not used');},startOver:async()=>{throw Error('not used');},finish:async()=>{throw Error('not used');}} as P3HostApi;
 const ui=harness(()=>P3NetworkSetup({context,currentContext:()=>context,api})),props=()=>ui.render().props as P3NetworkPresentationProps;
 return {ui,props,api,pending,posts:()=>posts,loads:()=>loads,setView:(v:P3SetupView)=>{saved=v;},setContext:(v:P3NetworkContext)=>{context=v;}};
}
test('actual Network component prepares once and retains quit/reopen through GET refresh',async()=>{
 const f=networkHarness();try{f.ui.render();f.ui.flush();await settle();await f.props().onPrepare();await settle();assert.equal(f.posts(),1);let p=f.props();assert.equal(p.restart,true);assert.match(words(P3NetworkPresentation(p)),/Quit and reopen the zeroOS app\..*Your iPhone/s);p.onRefresh();await settle();p=f.props();assert.equal(p.restart,true);p.onPrepare();p.onEnroll();await settle();assert.equal(f.posts(),1);}finally{f.ui.restore();}
});
test('actual Network enrollment uses a separate masked server key and uncertain outcome remains read-only after refresh',async()=>{
 const f=networkHarness(preparedSetup);try{f.ui.render();f.ui.flush();await settle();f.props().onNetworkId('synthetic-network');f.props().onServerKey('tskey-auth-SYNTHETIC_SERVER');f.pending.enroll=async()=>{throw Error('transport lost');};const before=renderToStaticMarkup(P3NetworkPresentation({...f.props(),advanced:true}));/* r2-6: tags show in Advanced only */assert.equal(f.props().advanced,false);assert.match(before,/type="password"/);assert.match(before,/tag:zeroos-server-srvabcdefghijklmnop/);f.props().onEnroll();await settle();assert.equal(f.posts(),1);assert.equal(f.props().serverKey,'');assert.equal(f.props().uncertain,true);f.setView(preparedSetup);f.props().onRefresh();await settle();assert.equal(f.props().uncertain,true);f.props().onEnroll();await settle();assert.equal(f.posts(),1);assert.doesNotMatch(words(P3NetworkPresentation(f.props())),/Server join key/);}finally{f.ui.restore();}
});
test('attempted state and non-OFF context cannot submit; unmount suppresses late saved result',async()=>{
 const attempted={...preparedSetup,custody:{...preparedSetup.custody,enrollment:'attempted'}} as P3SetupView,screen=P3NetworkPresentation({view:attempted,busy:false,message:'',locked:false,restart:false,uncertain:false,networkId:'',serverKey:'',onNetworkId(){},onServerKey(){},onRefresh(){},onPrepare(){},onEnroll(){},onCancel(){}});assert.match(words(screen),/attempt was recorded/);assert.doesNotMatch(words(screen),/Server join key|Connect this Mac|Retry/);
 const f=networkHarness(preparedSetup);try{f.ui.render();f.ui.flush();await settle();f.setContext({allowed:false,session:'synthetic-host'});f.props().onEnroll();await settle();assert.equal(f.posts(),0);f.setContext({allowed:true,session:'synthetic-host'});f.props().onNetworkId('synthetic-network');f.props().onServerKey('tskey-auth-SYNTHETIC_SERVER');const late=deferred<P3SetupView>();f.pending.enroll=()=>late.promise;f.props().onEnroll();await settle();const updates=f.ui.updates();f.ui.unmount();late.resolve({...setup,status:'restart-required'});await settle();assert.equal(f.ui.updates(),updates);assert.equal(f.posts(),1);}finally{f.ui.restore();}
});

test('expired phone-key draft and session loss clear transient key without submission',async()=>{for(const reason of ['expiry','session']){const f=phoneBoard();await f.draft();if(reason==='expiry'){f.advance(60000);f.c.tick();}else f.loss();assert.equal(f.c.state.phone,null);assert.equal(f.posts(),0);assert.equal(JSON.stringify(f.c.state).includes(key),false);}});
test('failed public readback after prepared response suppresses secrets and reports unconfirmed outcome',async()=>{const f=phoneBoard();await f.draft();f.client.load=async()=>{throw Error('readback unavailable');};await f.c.makePhone();assert.equal(f.posts(),1);assert.equal(f.c.state.phone,null);assert.match(f.c.state.note!.text,/could not be confirmed/);assert.equal(JSON.stringify(f.c.state).includes(vector.passphrase),false);});
test('stopping a pending phone request suppresses late delivery and keeps truthful unknown message',async()=>{const f=phoneBoard();await f.draft();const held=deferred<P3PhoneInvitationResult>();f.wait.issue=()=>held.promise;const pending=f.c.makePhone();f.c.clearPhone();assert.match(f.c.state.note!.text,/could not be confirmed/);held.resolve(issued());await pending;assert.equal(f.c.state.phone,null);assert.equal(f.posts(),1);});
test('network refresh clears server key draft and never submits it',async()=>{const f=networkHarness(preparedSetup);try{f.ui.render();f.ui.flush();await settle();f.props().onServerKey('tskey-auth-SYNTHETIC_SERVER');f.props().onNetworkId('synthetic-network');f.props().onRefresh();await settle();assert.equal(f.props().serverKey,'');assert.equal(f.props().networkId,'');assert.equal(f.posts(),0);}finally{f.ui.restore();}});

for(const reason of ['valid','absent-invitation','expired-key','expired-claim','changed-account','changed-remote'] as const)test('every subscriber observes only validated phone publication: '+reason,async()=>{
 const f=phoneBoard();await f.draft(reason==='expired-claim'?now+600000:now+60000);const read=deferred<BoardData>(),started=deferred<void>();f.client.load=()=>{started.resolve();return read.promise;};let preparedSnapshots=0;
 f.c.subscribe(()=>{if(f.c.state.phone?.phase==='prepared')preparedSnapshots++;});const pending=f.c.makePhone();await started.promise;const view=structuredClone(f.data());
 if(reason==='absent-invitation')view.invites=[];else if(reason==='expired-key')f.advance(60000);else if(reason==='expired-claim')f.advance(300000);else if(reason==='changed-account')view.people[0].accountRevision++;else if(reason==='changed-remote')view.people[0].remoteRevision++;
 read.resolve(view);await pending;assert.equal(f.posts(),1);if(reason==='valid'){assert.equal(f.c.state.phone?.phase,'prepared');assert.ok(preparedSnapshots>0);}else{assert.equal(f.c.state.phone,null);assert.equal(preparedSnapshots,0,'Do not notify subscribers of rejected invitation material');}f.c.dispose();
});

test('mounted provider setup needs acknowledgment and clears credentials after save',async()=>{const f=networkHarness({...setup,provider:{state:'absent'}});try{f.ui.render();f.ui.flush();await settle();f.props().providerForm!.onId('synthetic-client');f.props().providerForm!.onSecret('tskey-client-synthetic');f.props().providerForm!.onSave();await settle();assert.equal(f.posts(),0);f.props().providerForm!.onConfirmed(true);f.props().providerForm!.onSave();await settle();assert.equal(f.posts(),1);assert.equal(f.props().providerForm!.secret,'');assert.equal(f.props().providerForm!.id,'');assert.equal(f.props().restart,true);assert.doesNotMatch(words(P3NetworkPresentation(f.props())),/Client secret/);}finally{f.ui.restore();}});
test('cancelled provider setup stays unconfirmed and cannot resubmit after a late reply',async()=>{const f=networkHarness({...setup,provider:{state:'absent'}}),wait=deferred<P3SetupView>();let signal:AbortSignal|undefined;f.pending.provider=async s=>{signal=s;return wait.promise;};try{f.ui.render();f.ui.flush();await settle();f.props().providerForm!.onId('synthetic-client');f.props().providerForm!.onSecret('tskey-client-synthetic');f.props().providerForm!.onConfirmed(true);f.props().providerForm!.onSave();await settle();assert.equal(f.posts(),1);f.props().onCancel();assert.equal(signal!.aborted,true);assert.equal(f.props().providerForm!.secret,'');wait.resolve({...setup,status:'restart-required',provider:{state:'configured',fingerprint:'d'.repeat(64)}});await settle();assert.equal(f.props().uncertain,true);assert.equal(f.props().restart,false);f.props().providerForm!.onSave();await settle();assert.equal(f.posts(),1);}finally{f.ui.restore();}});

for(const retirement of ['hidden','unmount'] as const)test('mounted Add iPhone QR retires on '+retirement,async()=>{
 const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
 const doc=Object.assign(new EventTarget(),{hidden:false});
 Object.defineProperty(globalThis,'document',{configurable:true,value:doc});
 const f=phoneBoard(),ui=harness(()=>UsersAccessBoard({controller:f.c}));
 try{
  ui.render();ui.flush();await settle();await f.draft();await f.c.makePhone();
  assert.equal(f.c.state.phone?.phase,'prepared');
  if(retirement==='hidden'){doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));}else ui.unmount();
  assert.equal(f.c.state.phone,null);assert.equal(JSON.stringify(f.c.state).includes(vector.passphrase),false);
  assert.equal(f.posts(),1);
 }finally{ui.unmount();ui.restore();f.c.dispose();if(previous)Object.defineProperty(globalThis,'document',previous);else Reflect.deleteProperty(globalThis,'document');}
});

const existingProvider={state:'configured' as const,fingerprint:'d'.repeat(64)};
const configuredSetup={...setup,provider:existingProvider};
const providerResponse={...setup,status:'restart-required' as const,provider:{state:'configured' as const,fingerprint:'e'.repeat(64)}};
async function configureReply(before:P3SetupView,response:unknown){
 const calls:{url:string;method?:string;body:Record<string,unknown>}[]=[];
 const api=createP3HostApi('',async(url,init)=>{
  calls.push({url:String(url),method:init?.method,body:JSON.parse(String(init?.body)) as Record<string,unknown>});
  return json(response);
 });
 try{return await api.configureProvider(before,'synthetic-client','tskey-client-SYNTHETIC_ONLY',true,new AbortController().signal);}
 finally{
  assert.equal(calls.length,1,'no automatic retry');
  const {url,method,body}=calls[0];
  assert.equal(url,'/identity/p3-setup');assert.equal(method,'POST');
  assert.deepEqual([body.operation,body.expectedRevision,body.providerFingerprint],['provider',setup.revision,before.provider?.state==='configured'?before.provider.fingerprint:null]);
 }
}
test('configureProvider accepts same-revision setup and replacement',async()=>{
 for(const before of [{...setup,provider:{state:'absent' as const}},configuredSetup]){
  assert.deepEqual(await configureReply(before,providerResponse),providerResponse);
 }
});
test('configureProvider accepts a single settlement revision on an otherwise identical replacement',async()=>{
 const after={...providerResponse,revision:setup.revision+1};
 assert.deepEqual(await configureReply(configuredSetup,after),after);
});
test('configureProvider rejects stale revisions, skipped revisions and a settlement revision on first setup',async()=>{
 for(const revision of [setup.revision-1,setup.revision+2,Number.MAX_SAFE_INTEGER]){
  await assert.rejects(configureReply(configuredSetup,{...providerResponse,revision}),/unconfirmed/);
 }
 await assert.rejects(configureReply({...setup,provider:{state:'absent'}},{...providerResponse,revision:setup.revision+1}),/unconfirmed/);
});
test('configureProvider rejects the old fingerprint even when the response looks successful',async()=>{
 for(const revision of [setup.revision+1,setup.revision]){
  await assert.rejects(configureReply(configuredSetup,{...providerResponse,revision,provider:existingProvider}),/unconfirmed/);
 }
});
test('configureProvider rejects revision-compatible replies with changed binding or unexpected fields',async()=>{
 const c=setup.custody;assert.equal(c.state,'configured');assert.ok(c.node);
 for(const revision of [setup.revision,setup.revision+1]){
  for(const change of [
   {storeId:'other'},{epoch:setup.epoch+1},{configurationSha256:'f'.repeat(64)},{status:'ready'},
   {custody:{...c,recordSha256:'a'.repeat(64)}},{custody:{...c,node:{...c.node,tailnetId:'other'}}},
   {custody:{...c,node:{...c.node,selfKey:'nodekey:'+'b'.repeat(64)}}},{custody:{...c,extra:true}},
   {provider:{state:'absent'}},{provider:{state:'unavailable'}},{provider:{...providerResponse.provider,fingerprint:'invalid'}},
   {provider:{...providerResponse.provider,extra:true}},{extra:true}
  ])await assert.rejects(configureReply(configuredSetup,{...providerResponse,revision,...change}),/unconfirmed/);
 }
});
test('a refused invitation client change explains the next step and stays locked in both views',async()=>{
 const f=networkHarness(configuredSetup);
 f.pending.provider=async()=>{throw Error('synthetic-private-detail');};
 try{
  f.ui.render();f.ui.flush();await settle();
  f.props().providerForm!.onId('synthetic-client');
  f.props().providerForm!.onSecret('tskey-client-SYNTHETIC_ONLY');
  f.props().providerForm!.onConfirmed(true);f.props().providerForm!.onSave();await settle();
  for(const refresh of [false,true]){
   if(refresh){f.props().onRefresh();await settle();}
   const p=f.props();
   assert.equal(p.uncertain,true);assert.equal(p.providerForm!.secret,'');
   for(const panel of [P3EasySetupPresentation(p),P3NetworkPresentation(p)]){
    const line=words(panel);
    assert.ok(line.includes(P3_NETWORK_COPY.inviteKeyNotReplaced));
    assert.doesNotMatch(line,/network entry may remain|synthetic-private-detail|saved key is still|SYNTHETIC_ONLY/i);
   }
   f.props().providerForm!.onId('synthetic-client');
   f.props().providerForm!.onSecret('tskey-client-SYNTHETIC_ONLY');
   f.props().providerForm!.onConfirmed(true);f.props().providerForm!.onSave();await settle();assert.equal(f.posts(),1);
  }
 }finally{f.ui.restore();}
});
