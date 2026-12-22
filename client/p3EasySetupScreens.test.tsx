// 205 S8-a (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §5.8, §10, §11; Owner L251): the Network page has two
// separate setup sections, "Your iPhone" and "Other computers (browser)": plain words, one step at a time, a live status line,
// no jargon outside Advanced, exact links, and every error says what to do next. Rendered with synthetic views only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {NetworkPagePresentation,type NetworkPageProps} from '../src/components/zeroos/system/Network';
import {P3NetworkPresentation,type P3NetworkPresentationProps} from '../src/components/zeroos/system/P3NetworkSetup';
import {P3EasySetupPresentation} from '../src/components/zeroos/system/P3EasySetup';
import * as copy from '../src/components/zeroos/system/easySetupCopy';
import {parseP3SetupView,createP3HostApi,P3ConnectError,P3HostError,type P3HostApi} from '../src/lib/zeroos/p3HostApi';
import {P3NetworkSetup,type P3ConnectForm} from '../src/components/zeroos/system/P3NetworkSetup';
import {harness,settle,deferred} from './phase2dUiHarness';
import {stubNetworkStatus} from '../src/lib/zeroos/networkStatusSource';
import {P3_SETUP_ENDPOINT,P3_CONNECT_COPY,type P3SetupView} from '../shared/contracts/p3Setup';
import {PRIVATE_CA_UNAVAILABLE} from '../shared/contracts/privateCa';
import type {PrivateConnectionInput,PrivateConnectionView} from '../shared/contracts/privateConnection';

const sid='srvabcdefghijklmnop',o='https://zeroos.home.arpa';
const base={status:'ready' as const,storeId:'ba7b1fa0-87c6-4e2d-b6d1-a8d7d9ba2ae3',epoch:1,revision:1,configurationSha256:'1'.repeat(64)};
const custody=(c:Record<string,unknown>,provider?:Record<string,unknown>)=>({...base,custody:c,...(provider?{provider}:{})}) as unknown as P3SetupView;
const VIEWS:Record<string,P3SetupView|null>={
 loading:null,'no-package':custody({state:'no-package'}),'old-data':custody({state:'old-data'}),unavailable:custody({state:'unavailable'}),'not-set-up':custody({state:'not-set-up'}),
 absent:custody({state:'absent'}),prepared:custody({state:'prepared',serverId:sid,origin:o}),configured:custody({state:'configured',serverId:sid,origin:o},{state:'absent'}),
 ready:custody({state:'configured',serverId:sid,origin:o},{state:'configured',fingerprint:'d'.repeat(64)}),'provider-unreadable':custody({state:'configured',serverId:sid,origin:o},{state:'unavailable'}),
 // 205 S8-b: an unfinished Connect (Start again), and one where only the profile was not saved (Finish).
 incomplete:custody({state:'incomplete',finish:false}),'incomplete-finish':custody({state:'incomplete',finish:true}),
};
const form=(over:Partial<P3ConnectForm>={}):P3ConnectForm=>({setupKey:'',networkId:'',accountDone:false,working:false,outcome:null,onSetupKey(){},onNetworkId(){},onAccountDone(){},onConnect(){},onStartOver(){},onFinish(){},...over});
const props=(view:P3SetupView|null,over:Partial<P3NetworkPresentationProps>={}):P3NetworkPresentationProps=>({view,busy:false,message:'',locked:false,restart:false,uncertain:false,networkId:'',serverKey:'',
 onNetworkId(){},onServerKey(){},onRefresh(){},onPrepare(){},onEnroll(){},onCancel(){},providerForm:{id:'',secret:'',confirmed:false,onId(){},onSecret(){},onConfirmed(){},onSave(){}},connect:form(),...over});
const easy=(view:P3SetupView|null,over:Partial<P3NetworkPresentationProps>={})=>renderToStaticMarkup(createElement(P3EasySetupPresentation,{...props(view,over),manual:P3NetworkPresentation}));
const draft:PrivateConnectionInput={version:1,origin:'',rpId:'',bindAddress:'',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'',privateKey:''}};
const routeBinding={version:1 as const,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'};
const fixed={version:1 as const,origin:o,rpId:'zeroos.home.arpa',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects' as const,certificate:{provider:'caddy-internal' as const},storeId:base.storeId};
const pv=(profile:PrivateConnectionView['profile']):PrivateConnectionView=>({status:'ready',root:'/synthetic/root',storeId:base.storeId,epoch:1,revision:1,configurationSha256:'1'.repeat(64),profile,legacyOrigin:null});
const PAGE_VIEWS=[pv(null),pv(fixed),pv({...fixed,version:2,routeBinding})];
const page=(over:Partial<NetworkPageProps>)=>renderToStaticMarkup(createElement(NetworkPagePresentation,{view:pv(null),draft,busy:false,message:'',onDraft(){},onRefresh(){},onSave(){},onCancel(){},onRoute(){},configurationAllowed:true,
 status:stubNetworkStatus('not-set-up'),statusFailed:false,phones:null,advanced:false,onAdvanced(){},onRunChecks(){},removing:null,onRemoveAsk(){},onRemoveConfirm(){},phoneMessage:'',...over}));
const visible=(h:string)=>h.replace(/<[^>]*>/g,' ').replaceAll('&#x27;',"'").replaceAll('&quot;','"').replaceAll('&amp;','&').replace(/\s+/g,' ');
test('the public iPhone guide matches the controller entry, credential links and setup result shown on screen',()=>{
 const guide=fs.readFileSync(new URL('../docs/CONNECT-AN-IPHONE.md',import.meta.url),'utf8');
 assert.equal(guide.split('\n')[0],'# Connect an iPhone to zeroOS');
 for(const step of ['Ready to open','Open without starting',copy.SETUP_KEY_HINT.replace('starts with ',''),copy.TAILSCALE_LINKS.keys,copy.TAILSCALE_LINKS.general,'Ready for iPhones'])
  assert.ok(guide.includes(step),step);
 assert.doesNotMatch(guide,/keep the page open/i);
});
/** Every rendering of both sections: each setup state x Simple/Advanced x zeroOS on/off x restart/uncertain, and each page view. */
function* screens(advanced?:boolean){
 for(const [name,view] of Object.entries(VIEWS))for(const adv of advanced===undefined?[false,true]:[advanced])for(const locked of [false,true])for(const flags of [{},{restart:true},{uncertain:true},{message:copy.LOAD_FAILED},{connect:form({accountDone:true,setupKey:'tskey-api-x',networkId:'n'})},{busy:true,connect:form({working:true})},{restart:true,connect:form({outcome:'done'})},{restart:true,message:P3_CONNECT_COPY.E8,connect:form({outcome:'unfinished'})},...Object.values(P3_CONNECT_COPY).map(message=>({message}))])
  yield {name:`${name}/${adv}/${locked}/${JSON.stringify(flags)}`,text:visible(easy(view,{advanced:adv,locked,...flags}))};
 for(const view of PAGE_VIEWS)for(const adv of advanced===undefined?[false,true]:[advanced])for(const running of [false,true])
  yield {name:`page ${view.profile?.version??'none'}/${adv}/${running}`,text:visible(page({view,advanced:adv,configurationAllowed:!running,setup:createElement(P3EasySetupPresentation,{...props(VIEWS['not-set-up']!,{advanced:adv,locked:running}),manual:P3NetworkPresentation})}))};
}

test('no state text mentions Terminal, scripts or "check Tailscale is running"',()=>{
 for(const {name,text} of screens())assert.doesNotMatch(text,/Terminal|\bscripts?\b|private-connection-setup|check Tailscale is running/i,name);
 const sources=['src/components/zeroos/system/P3NetworkSetup.tsx','src/components/zeroos/system/P3EasySetup.tsx','src/components/zeroos/system/easySetupCopy.ts'].map(f=>fs.readFileSync(f,'utf8')).join('\n');
 assert.doesNotMatch(sources,/check Tailscale is running/,'the wrong advice at P3NetworkSetup.tsx:15 and :63 is gone');
});

test('jargon words appear only inside Advanced',()=>{
 // §10 rule 4: Tailscale's own labels the person must find are allowed in quotes ("Tailscale calls it ...").
 const JARGON=/\btags?\b|\bACLs?\b|\bpolic(y|ies)\b|tailnet|StableID|OAuth|server ID/i;
 for(const {name,text} of screens(false))assert.doesNotMatch(text.replace(/"Tailnet ID"|"Generate access token…"|"Tailnet Lock"/g,''),JARGON,name);
 const advanced=[...screens(true)].map(s=>s.text).join(' ');assert.match(advanced,/tag:zeroos-server-/,'self-test: Advanced still shows the manual path with its tags');
});

test('two sections Your iPhone and Other computers (browser)',()=>{
 for(const running of [false,true])for(const advanced of [false,true]){
  const h=page({advanced,configurationAllowed:!running,setup:createElement(P3EasySetupPresentation,{...props(VIEWS['not-set-up']!,{advanced,locked:running}),manual:P3NetworkPresentation})});
  const iphone=h.indexOf('aria-label="Your iPhone"'),other=h.indexOf('aria-label="Other computers (browser)"');
  assert.ok(iphone>=0&&other>=0,'both sections render');assert.equal(h.split('aria-label="Your iPhone"').length,2);assert.equal(h.split('aria-label="Other computers (browser)"').length,2);
  const iphoneEnd=h.indexOf('</section>',iphone);assert.ok(iphoneEnd<other,'the sections are separate, not nested');
  assert.match(visible(h),/Your iPhone .*Other computers \(browser\)/);
 }
});

test('every error string has a next step',()=>{
 const NEXT:Record<string,RegExp>={[copy.NO_PACKAGE]:/Install the zeroOS version/,[copy.OLD_DATA]:/Keep your existing ZeroOS folder.*FAQ/,[copy.UNREADABLE]:/Quit and reopen the zeroOS app\. If this message stays/,
  [copy.LOAD_FAILED]:/Press Check again/,[copy.PROVIDER_UNREADABLE]:/New invitations are unavailable\. Existing pairings are unchanged\..*Quit and reopen the zeroOS app\. If this continues, see the zeroOS FAQ/,[copy.P3_UNCERTAIN_LINE]:/Quit and reopen the zeroOS app\. Then check again/,
  // 206 route 2 (S8-d): step 4's copy failure and name service lines (E-R3 is the gate's exact string).
  [copy.DNS_COPY_FAILED]:/copy it by hand/,[copy.E_R3]:/Turn that off, then turn zeroOS off and on/,[copy.DNS_STATUS_NOT_RUNNING]:/open and signed in, then turn zeroOS off and on/,
  [copy.DNS_STATUS_UNKNOWN]:/If this stays, turn zeroOS off and on/,[copy.E9_FINISH]:/Press Finish \(no key needed\)/,[copy.UNFINISHED_RESTART]:/When zeroOS shows Off, return to Your iPhone in Network/,
  // 205 S8-b: every Connect refusal (§10 E1-E11; EV and EP are implementer decisions).
  [P3_CONNECT_COPY.E1]:/then paste the key that starts with tskey-api-/,[P3_CONNECT_COPY.E2]:/Make a new one on the Keys page/,[P3_CONNECT_COPY.E3]:/Make a new Tailscale account just for zeroOS, or use Advanced → Set up by hand/,
  [P3_CONNECT_COPY.E4]:/Copy "Tailnet ID" from the General settings page/,[P3_CONNECT_COPY.E5]:/Use a new Tailscale account just for zeroOS/,[P3_CONNECT_COPY.E6]:/When zeroOS shows Off, return to Your iPhone and choose Start again/,
  [P3_CONNECT_COPY.E7]:/press Connect again/,[P3_CONNECT_COPY.E8]:/When zeroOS shows Off, return to Your iPhone and choose Start again/,[P3_CONNECT_COPY.E9]:/return to Your iPhone in Network/,[P3_CONNECT_COPY.E11]:/did not confirm this change.*Confirm it in zeroOS on this computer and try again/,
  [P3_CONNECT_COPY.EL]:/press Connect again/,
  [P3_CONNECT_COPY.EV]:/Use Advanced → Set up by hand/,[P3_CONNECT_COPY.EP]:/turn on Advanced at the top, then open Set up by hand/,[copy.BY_HAND_NEEDS_PROFILE]:/Other computers \(browser\) → Set up/,
  // 205 S8-e: the certificate refusal (server) and a failed read.
  [PRIVATE_CA_UNAVAILABLE]:/Turn zeroOS on, then press Save certificate again/,[copy.CERT_SAVE_FAILED]:/Reload this page, then press Save certificate again/};
 assert.deepEqual([...copy.S8_ERRORS].sort(),Object.keys(NEXT).sort(),'every error line is listed with its next step');
 for(const line of copy.S8_ERRORS)assert.match(line,NEXT[line],line);
 // Each state that is an error shows its line, and the Check again button is there when the status could not load.
 assert.ok(visible(easy(VIEWS['no-package'])).includes(copy.NO_PACKAGE));assert.ok(visible(easy(VIEWS['old-data'])).includes(copy.OLD_DATA));
 assert.ok(visible(easy(VIEWS.unavailable)).includes(copy.UNREADABLE));assert.ok(visible(easy(VIEWS['provider-unreadable'])).includes(copy.PROVIDER_UNREADABLE));
 const failed=easy(null,{message:copy.LOAD_FAILED});assert.ok(visible(failed).includes(copy.LOAD_FAILED));assert.match(failed,/<button[^>]*>Check again<\/button>/);
});

test('Your iPhone, not set up: one step at a time, live status, exact links, the two fields and Connect (S8-b)',()=>{
 const first=easy(VIEWS['not-set-up']),t=visible(first);
 assert.match(t,new RegExp(`${copy.I1_STATUS}.*${copy.I1_STEP1_TITLE.replace(/[.()]/g,'\\$&')}`));assert.ok(t.includes(copy.I1_STEP1));
 assert.match(first,/<a [^>]*href="https:\/\/login\.tailscale\.com\/start"[^>]*target="_blank"[^>]*rel="noreferrer"[^>]*>Open Tailscale sign-up<\/a>/);
 assert.match(first,/<button[^>]*>I(&#x27;|')ve done this<\/button>/);
 assert.doesNotMatch(first,/<input/,'one step at a time: no fields before step 1 is done');
 assert.doesNotMatch(t,/Not available in this build yet|comes in a later part of this update/,'S8-a interim lines are gone');
 // After "I've done this": steps 2 and 3 with their exact pages, the two fields, Connect and the Touch ID line.
 const next=easy(VIEWS['not-set-up'],{connect:form({accountDone:true})}),n=visible(next);
 assert.ok(n.includes(copy.I1_STEP2_STATUS));assert.ok(n.includes(copy.I1_STEP2));assert.ok(n.includes(copy.I1_STEP3));
 assert.match(next,/<a [^>]*href="https:\/\/login\.tailscale\.com\/admin\/settings\/keys"[^>]*target="_blank"[^>]*>Open the Keys page<\/a>/);
 assert.match(next,/<a [^>]*href="https:\/\/login\.tailscale\.com\/admin\/settings\/general"[^>]*target="_blank"[^>]*>Open General settings<\/a>/);
 assert.match(next,/<label[^>]*>Setup key<input[^>]*type="password"[^>]*autoComplete="off"|<label[^>]*>Setup key<input[^>]*type="password"/);assert.ok(n.includes(copy.SETUP_KEY_HINT));
 assert.match(next,/<label[^>]*>Network ID<input/);
 assert.match(next,/<button[^>]*disabled=""[^>]*>Connect iPhone access<\/button>/,'Connect waits for both fields');assert.ok(n.includes(copy.TOUCH_ID));
 assert.ok(visible(easy(VIEWS['not-set-up'],{connect:form({accountDone:true,setupKey:'tskey-api-x'})})).includes(copy.I1_STEP3_STATUS));
 const ready=easy(VIEWS['not-set-up'],{connect:form({accountDone:true,setupKey:'tskey-api-x',networkId:'n'})});
 assert.ok(visible(ready).includes(copy.CONNECT_READY));assert.match(ready,/<button(?![^>]*disabled="")[^>]*>Connect iPhone access<\/button>/);
 assert.doesNotMatch(t,/Prepare phone access/,'the manual path is not on the Simple screen');
 for(const name of ['not-set-up','incomplete','incomplete-finish']){const on=easy(VIEWS[name],{locked:true});assert.ok(visible(on).includes(copy.I0),name+' zeroOS on: I-0');assert.doesNotMatch(on,/<input|Open Tailscale sign-up|Start again|>Finish</,name);}
 const adv=easy(VIEWS['not-set-up'],{advanced:true});assert.match(adv,/<summary>Set up by hand<\/summary>/);assert.ok(visible(adv).includes(copy.BY_HAND_NEEDS_PROFILE));
});

test('Your iPhone, working, done, refused and unfinished (S8-b)',()=>{
 const working=visible(easy(VIEWS['not-set-up'],{busy:true,connect:form({accountDone:true,working:true})}));
 let at=-1;for(const line of copy.I2_LINES){const i=working.indexOf(line);assert.ok(i>at,line);at=i;}assert.ok(working.includes(copy.TOUCH_ID));
 const done=easy(VIEWS['not-set-up'],{restart:true,connect:form({outcome:'done'})});assert.ok(visible(done).includes(copy.I3));
 assert.match(done,/<a [^>]*href="https:\/\/login\.tailscale\.com\/admin\/settings\/keys"[^>]*>Open the Keys page<\/a>/);assert.doesNotMatch(done,/<input|Connect iPhone access<\/button>/);
 for(const code of ['E2','E3','E7','E11'] as const){const h=easy(VIEWS['not-set-up'],{message:P3_CONNECT_COPY[code],connect:form({accountDone:true})});assert.ok(visible(h).includes(P3_CONNECT_COPY[code]),code);assert.match(h,/Connect iPhone access<\/button>/,code+': the same button again');}
 const stopped=visible(easy(VIEWS['not-set-up'],{restart:true,message:P3_CONNECT_COPY.E8,connect:form({outcome:'unfinished'})}));
 assert.ok(stopped.includes(P3_CONNECT_COPY.E8));assert.ok(!stopped.includes(copy.P3_RESTART_LINE),'never "Saved." after a failure');
 // Local Start again requires no fields. Finish still requires none.
 const again=easy(VIEWS.incomplete),a=visible(again);assert.ok(a.includes(copy.START_AGAIN_READY));
 assert.match(again,/<button(?![^>]*disabled="")[^>]*>Start again<\/button>/);
 assert.doesNotMatch(again,/<input|Open Tailscale sign-up|Connect iPhone access<\/button>|>Finish</);
 const finish=easy(VIEWS['incomplete-finish']);assert.ok(visible(finish).includes(copy.E9_FINISH));assert.match(finish,/<button(?![^>]*disabled="")[^>]*>Finish<\/button>/);assert.doesNotMatch(finish,/<input|Start again/);
 for(const name of ['incomplete','incomplete-finish'])assert.doesNotMatch(visible(easy(VIEWS[name],{advanced:true})),/Prepare phone access/,name+': Set up by hand offers no Prepare over unfinished files');
});

test('manual phone setup keeps the quit and reopen step after reloading the saved preparation',async()=>{
 const context={allowed:true,session:'synthetic-host'};
 const prepared=custody({state:'prepared',serverId:sid,generation:'01234567-89ab-4cde-8f01-23456789abcd',origin:o,
  recordSha256:'2'.repeat(64),caPin:'sha256:'+'3'.repeat(64),expiresAt:'2030-01-01T00:00:00.000Z'});
 const api=createP3HostApi('',async(_url,init)=>{
  assert.equal(init?.method??'GET','GET');
  return Response.json({ok:true,data:prepared});
 });
 const ui=harness(()=>P3NetworkSetup({context,currentContext:()=>context,api,advanced:true}));
 try{
  ui.render();ui.flush();await settle();
  const presentation=ui.render();
  assert.equal(presentation.props.view?.status,'ready','the actual GET contract reports ready after reload');
  assert.equal(presentation.props.restart,false,'a new page has no previous POST result');
  const text=visible(renderToStaticMarkup(presentation));
  const restart='Before joining, make sure you’ve quit and reopened the zeroOS app since preparing phone access.';
  assert.ok(text.includes(restart),text);
  assert.ok(text.indexOf(restart)<text.indexOf('Join the private phone network'));
 }finally{ui.restore();}
});

test('Your iPhone, by hand and ready states say what is true and where to go',()=>{
 // 205 S8-b: absent (a profile is stored, e.g. by Other computers' Set up, and nothing else) is offered Connect; the server
 // refuses a profile that is not zeroOS's own (EP). Custody made by hand continues by hand.
 assert.ok(visible(easy(VIEWS.absent)).includes(copy.I1_STEP1_TITLE));
 for(const name of ['prepared','configured'])assert.ok(visible(easy(VIEWS[name])).includes(copy.BY_HAND),name);
 assert.match(easy(VIEWS.absent,{advanced:true}),/Prepare phone access/,'Advanced keeps the manual Prepare');
 const ready = visible(easy(VIEWS.ready, { locked: true }));
 assert.match(ready, /Users & Access → Invite to phone app/);
 assert.match(ready, /Users & Access → their name → Add iPhone/);
 assert.ok(visible(easy(VIEWS.ready)).includes(copy.SET_UP_OFF));
 assert.ok(visible(easy(VIEWS.absent,{restart:true})).includes(copy.P3_RESTART_LINE));
});

test('Other computers (browser): steps in order, Set up as step 2, honest about steps this build cannot do, exact links',()=>{
 const off=page({view:pv(null)}),t=visible(off);
 let at=-1;for(const step of copy.O1_STEPS){const i=t.indexOf(step);assert.ok(i>at,step);at=i;}
 assert.ok(t.includes(copy.O_STATUS_NOT_SET));assert.ok(t.includes(copy.DNS_ADDRESS_LATER),'206: before Set up, step 4 says where the address will appear');
 assert.match(off,/<a [^>]*href="https:\/\/tailscale\.com\/download"[^>]*target="_blank"[^>]*rel="noreferrer"[^>]*>Open Tailscale download<\/a>/);
 const section=off.slice(off.indexOf('aria-label="Other computers (browser)"'));assert.match(section,/<button[^>]*>Set up<\/button>/);
 assert.ok(visible(page({view:pv({...fixed,version:2,routeBinding})})).includes(copy.O_STATUS_SET_OFF));
 assert.ok(visible(page({view:pv({...fixed,version:2,routeBinding}),configurationAllowed:false})).includes(copy.O_STATUS_SET_ON));
 const running=visible(page({configurationAllowed:false}));assert.ok(running.includes(copy.O0));
 const hrefs=[...new Set([...(off+easy(VIEWS['not-set-up'])).matchAll(/href="([^"]+)"/g)].map(m=>m[1]))].sort();
 assert.deepEqual(hrefs,[copy.TAILSCALE_LINKS.signUp,copy.TAILSCALE_LINKS.download].sort(),'only exact Tailscale pages are linked');
 const all=[easy(VIEWS['not-set-up'],{connect:form({accountDone:true})}),easy(VIEWS['not-set-up'],{restart:true,connect:form({outcome:'done'})})].join('');
 assert.deepEqual([...new Set([...all.matchAll(/href="([^"]+)"/g)].map(m=>m[1]))].sort(),[copy.TAILSCALE_LINKS.signUp,copy.TAILSCALE_LINKS.keys,copy.TAILSCALE_LINKS.general].sort(),'S8-b: sign-up, Keys and General settings, exactly');
});

// 206 route 2 (S8-d, Owner L305/L306): step 4 shows the address, the DNS page, Copy, and a live line in plain words.
test('206 route 2: step 4 shows the address, the DNS page, Copy and a live working / not yet line',async()=>{
 const set=pv({...fixed,version:2,routeBinding}),at='2026-12-08T13:05:00.000Z',time=new Date(at).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
 const step4=(over:Partial<NetworkPageProps>)=>{const h=page({view:set,...over});return {h,t:visible(h),line:visible(/data-name-service-status[^>]*>([^<]*)</.exec(h)?.[1]??'')};};
 const off=step4({nameService:{status:{state:'port-busy',lastAnsweredAt:null,answeredBefore:false},copied:null,onCopy(){}}});
 assert.ok(off.t.includes(copy.DNS_ADDRESS+' '+routeBinding.ipv4),'the address to enter');
 assert.match(off.h,new RegExp(`<a [^>]*href="${copy.TAILSCALE_LINKS.dns.replaceAll('/','\\/')}"[^>]*target="_blank"[^>]*rel="noreferrer"[^>]*>Open the DNS page</a>`));
 assert.match(off.h,/<button[^>]*>Copy the address<\/button>/);assert.doesNotMatch(off.h,/<button[^>]*disabled=""[^>]*>Copy the address<\/button>/);
 assert.equal(off.line,copy.DNS_STATUS_OFF,'zeroOS off: turn zeroOS on, whatever an old status says');
 const on=(status:NonNullable<NetworkPageProps['nameService']>['status'])=>step4({configurationAllowed:false,nameService:{status,copied:null,onCopy(){}}}).line;
 assert.equal(on('checking'),copy.DNS_STATUS_CHECKING);
 assert.equal(on({state:'answering',lastAnsweredAt:null,answeredBefore:false}),copy.DNS_STATUS_WAITING,'ready, not yet: says what to do');
 assert.equal(on({state:'answering',lastAnsweredAt:at,answeredBefore:true}),copy.DNS_STATUS_WORKING(time),'working, with the time of the last lookup');
 // Lead decision on L306 (review of 8c0f68b): after a restart, if another computer found zeroOS before, a plain Ready line
 // and never "add the address" again; the instruction shows only while it has never worked.
 assert.equal(on({state:'answering',lastAnsweredAt:null,answeredBefore:true}),copy.DNS_STATUS_READY_AGAIN);
 assert.match(copy.DNS_STATUS_READY_AGAIN,/^Ready: your other computers connect to zeroOS as before\.$/);
 assert.doesNotMatch(copy.DNS_STATUS_READY_AGAIN,/Add the address|DNS page/);assert.match(copy.DNS_STATUS_WAITING,/Add the address on Tailscale's DNS page/);
 assert.equal(on({state:'port-busy',lastAnsweredAt:null,answeredBefore:false}),copy.E_R3,'E-R3, the gate string');
 assert.equal(on({state:'not-running',lastAnsweredAt:null,answeredBefore:false}),copy.DNS_STATUS_NOT_RUNNING);
 for(const status of ['failed',{state:'unknown',lastAnsweredAt:null,answeredBefore:false},{state:'not-set-up',lastAnsweredAt:null,answeredBefore:false}] as const)assert.equal(on(status),copy.DNS_STATUS_UNKNOWN,JSON.stringify(status));
 assert.equal(E_R3_GATE,copy.E_R3,'E-R3 is the gate text word for word');
 assert.ok(step4({nameService:{status:'checking',copied:'copied',onCopy(){}}}).t.includes(copy.DNS_COPIED));
 assert.ok(step4({nameService:{status:'checking',copied:'failed',onCopy(){}}}).t.includes(copy.DNS_COPY_FAILED));
 assert.match(page({view:set}),/<button[^>]*disabled=""[^>]*>Copy the address<\/button>/,'not wired: Copy disabled');
 const none=visible(page({view:pv(null),configurationAllowed:false}));
 assert.ok(none.includes(copy.DNS_ADDRESS_LATER)&&!none.includes(copy.DNS_OPEN)&&!none.includes(copy.DNS_COPY),'before Set up: no address, no DNS page, no Copy');
 for(const h of [off.h,page({view:set,configurationAllowed:false})])assert.doesNotMatch(visible(h),/Not available in this build yet|tailnet|ACL|nameserver IP|UDP|port 53/,'no interim line, no jargon');
 for(const line of [copy.DNS_STATUS_WAITING,copy.DNS_STATUS_OFF,copy.DNS_ADDRESS_LATER,copy.DNS_ADDRESS,copy.DNS_OPEN,copy.DNS_COPY,copy.DNS_COPIED,copy.DNS_STATUS_CHECKING])assert.ok(copy.S8_COPY.includes(line),line);
 // The browser reads the status route only, and refuses anything but the closed shape.
 const {createPrivateConnectionApi}=await import('../src/lib/zeroos/privateConnectionApi');
 const {PRIVATE_DNS_STATUS_ENDPOINT}=await import('../shared/contracts/privateDns');const calls:string[]=[];
 const api=(body:unknown,status=200)=>createPrivateConnectionApi('http://h',async(url,init)=>{calls.push(String(url)+' '+(init?.method??'GET'));return Response.json(body,{status});});
 assert.deepEqual(await api({ok:true,data:{state:'answering',lastAnsweredAt:at,answeredBefore:true}}).nameService(new AbortController().signal),{state:'answering',lastAnsweredAt:at,answeredBefore:true});
 assert.deepEqual(calls,['http://h'+PRIVATE_DNS_STATUS_ENDPOINT+' GET']);
 for(const data of [{state:'answering'},{state:'working',lastAnsweredAt:null,answeredBefore:false},{state:'answering',lastAnsweredAt:null,ipv4:'100.64.0.1'}])await assert.rejects(api({ok:true,data}).nameService(new AbortController().signal),JSON.stringify(data));
 await assert.rejects(api({ok:false,error:{message:'x'}},403).nameService(new AbortController().signal));
});
const E_R3_GATE="zeroOS couldn't start its name service because another program uses it (for example Internet Sharing). Turn that off, then turn zeroOS off and on. Other computers can't find zeroOS until then.";

test('the setup view parser accepts the new states and nothing more',()=>{
 for(const state of ['not-set-up','old-data','no-package'])assert.equal(parseP3SetupView(custody({state})).custody.state,state);
 for(const finish of [false,true])assert.deepEqual(parseP3SetupView(custody({state:'incomplete',finish})).custody,{state:'incomplete',finish});
 for(const bad of [{state:'not-set-up',serverId:sid},{state:'old-data',extra:1},{state:'incomplete'},{state:'incomplete',finish:'yes'},{state:'incomplete',finish:true,serverId:sid}])assert.throws(()=>parseP3SetupView(custody(bad)),JSON.stringify(bad));
});

// 205 S8-e (gate §9.3, §10 O-cert; Owner L252): step 7 is the Save certificate button with the strong warning and the
// Windows steps; the fingerprint shown is the one the server computed from the served bytes.
const SHA='AB:'.repeat(31)+'CD',THUMB='ab '.repeat(19)+'cd';
test('S8-e: step 7 offers Save certificate with the strong warning and the Windows steps',()=>{
 for(const running of [false,true]){
  const h=page({configurationAllowed:!running,certificate:{busy:false,sha256:null,thumbprint:null,message:'',onSave(){}}}),t=visible(h),section=h.slice(h.indexOf('aria-label="Other computers (browser)"'));
  assert.match(section,/<button[^>]*>Save certificate<\/button>/);assert.doesNotMatch(section,/<button[^>]*disabled=""[^>]*>Save certificate<\/button>/);
  assert.ok(t.includes(copy.CERT_WARNING),'the strong warning (§9.4 not proven)');assert.ok(!t.includes(copy.CERT_MILDER),'never the milder text');
  let at=t.indexOf(copy.O1_STEPS[6]);for(const step of copy.CERT_WINDOWS_STEPS){const i=t.indexOf(step);assert.ok(i>at,step);at=i;}
  assert.ok(t.includes(copy.CERT_THUMBPRINT_LATER));assert.ok(!t.includes('Not available in this build yet. '+copy.O1_STEPS[7]),'step 7 is no longer "not available"');
 }
 assert.match(page({certificate:{busy:true,sha256:null,thumbprint:null,message:'',onSave(){}}}),/<button[^>]*disabled=""[^>]*>Save certificate<\/button>/,'busy: disabled');
 assert.match(page({}),/<button[^>]*disabled=""[^>]*>Save certificate<\/button>/,'not wired: disabled');
});
test('S8-e: after saving, step 6 shows the served fingerprint; a refusal shows its line',async()=>{
 // 205 S8-b item 4 (lead): step 6 is "compare these" with the SHA-1 thumbprint as the Windows certificate window shows it
 // (Details → Thumbprint); the SHA-256 fingerprint shows only in Advanced; no PowerShell anywhere in the steps.
 const t=visible(page({certificate:{busy:false,sha256:SHA,thumbprint:THUMB,message:copy.CERT_SAVED,onSave(){}}}));
 assert.ok(t.includes(copy.CERT_THUMBPRINT(THUMB)));assert.ok(t.includes(copy.CERT_SAVED));assert.ok(!t.includes(copy.CERT_THUMBPRINT_LATER));
 assert.match(copy.CERT_THUMBPRINT(THUMB),/Details tab.*Thumbprint.*matches/);assert.ok(!t.includes(SHA),'SHA-256 is not on the Simple screen');
 const at=t.indexOf(copy.CERT_WINDOWS_STEPS[4]);assert.ok(at>=0&&t.indexOf(copy.CERT_THUMBPRINT(THUMB))>at,'the compare step is step 6');
 const adv=visible(page({advanced:true,certificate:{busy:false,sha256:SHA,thumbprint:THUMB,message:'',onSave(){}}}));assert.ok(adv.includes(copy.CERT_SHA256(SHA)),'Advanced keeps SHA-256');assert.ok(adv.includes(copy.CERT_THUMBPRINT(THUMB)));
 for(const h of [t,adv,visible(page({}))])assert.doesNotMatch(h,/PowerShell|Get-FileHash|certutil/i);
 const {PRIVATE_CA_UNAVAILABLE}=await import('../shared/contracts/privateCa');
 assert.ok(visible(page({certificate:{busy:false,sha256:null,thumbprint:null,message:PRIVATE_CA_UNAVAILABLE,onSave(){}}})).includes(PRIVATE_CA_UNAVAILABLE));
 assert.match(PRIVATE_CA_UNAVAILABLE,/Turn zeroOS on, then press Save certificate again/,'the refusal says what to do next');
 assert.ok(copy.S8_ERRORS.includes(PRIVATE_CA_UNAVAILABLE));
});
test('S8-e: the client reads the certificate route only and refuses anything but one certificate and its fingerprint',async()=>{
 const {createPrivateConnectionApi}=await import('../src/lib/zeroos/privateConnectionApi');
 const {PRIVATE_CA_CERTIFICATE_ENDPOINT}=await import('../shared/contracts/privateCa');
 const {rootCertificates}=await import('node:tls'),{X509Certificate}=await import('node:crypto');
 const pem=rootCertificates[0],x509=new X509Certificate(pem),sha256=x509.fingerprint256,thumbprint=x509.fingerprint.toLowerCase().replaceAll(':',' ');const calls:string[]=[];
 const api=(body:unknown,status=200)=>createPrivateConnectionApi('http://h',async(url,init)=>{calls.push(String(url)+' '+(init?.method??'GET'));return Response.json(body,{status});});
 assert.deepEqual(await api({ok:true,data:{certificate:pem,sha256}}).certificate(new AbortController().signal),{certificate:pem,sha256,thumbprint},'item 4: the SHA-1 thumbprint of the same verified bytes, lowercase pairs with spaces');
 assert.deepEqual(calls,['http://h'+PRIVATE_CA_CERTIFICATE_ENDPOINT+' GET']);
 for(const data of [{certificate:pem,sha256,key:'x'},{certificate:pem+'-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----\n',sha256},{certificate:pem,sha256:'AB'},{certificate:'not a certificate',sha256},{certificate:pem,sha256:SHA}])
  await assert.rejects(api({ok:true,data}).certificate(new AbortController().signal),JSON.stringify(Object.keys(data)));
 await assert.rejects(api({ok:false,error:{message:'x'}},403).certificate(new AbortController().signal));
});

// 205 S8-b: the browser client sends only the person's setup key and network ID, refuses a wrong key type before any request,
// takes a refusal's line from its own copy by code, and accepts only a restart-required configured result with its invite key.
const node={tailnetId:'synthetic-network',selfStableId:'nSELF',selfKey:'nodekey:'+'e'.repeat(64),hostname:'zeroos-server',controlUrl:'https://controlplane.tailscale.com'};
const configured={state:'configured',recordSha256:'b'.repeat(64),serverId:sid,generation:'01234567-89ab-4cde-8f01-23456789abcd',origin:o,caPin:'sha256:'+'c'.repeat(64),expiresAt:'2030-01-01T00:00:00.000Z',node};
const connected=(over:Record<string,unknown>={})=>({...base,status:'restart-required',configurationSha256:'2'.repeat(64),custody:configured,provider:{state:'configured',fingerprint:'d'.repeat(64)},...over});
test('Connect, Start again and Finish send the closed bodies and verify their respective receipts',async()=>{
 const sent:{url:string;method?:string;body:unknown}[]=[];
 const api=(reply:()=>Response)=>createP3HostApi('',async(url,init)=>{sent.push({url:String(url),method:init?.method,body:init?.body===undefined?undefined:JSON.parse(String(init.body))});return reply();});
 const signal=new AbortController().signal,view=VIEWS['not-set-up']!,ok=()=>Response.json({ok:true,data:connected()});
 assert.equal((await api(ok).connect(view,'connect','tskey-api-SYNTHETIC','synthetic-network',signal)).custody.state,'configured');
 assert.deepEqual(sent.pop(),{url:P3_SETUP_ENDPOINT,method:'POST',body:{operation:'connect',expectedRevision:1,configurationSha256:'1'.repeat(64),setupKey:'tskey-api-SYNTHETIC',networkId:'synthetic-network'}});
 const local={...base,status:'restart-required',custody:{state:'not-set-up'},provider:{state:'absent'},cleanup:{dedicated:true,items:[]}};
 assert.equal((await api(()=>Response.json({ok:true,data:local})).startOver(VIEWS.incomplete!,signal)).custody.state,'not-set-up');
 assert.deepEqual(sent.pop()!.body,{operation:'start-over',expectedRevision:1,configurationSha256:'1'.repeat(64)});
 await assert.rejects(api(ok).startOver(VIEWS.incomplete!,signal),P3HostError);
 sent.pop();
 await api(ok).finish(VIEWS['incomplete-finish']!,signal);assert.deepEqual(sent.pop()!.body,{operation:'finish',expectedRevision:1,configurationSha256:'1'.repeat(64)});
 // A wrong key type or empty network ID never leaves the page.
 await assert.rejects(api(ok).connect(view,'connect','tskey-auth-SYNTHETIC','n',signal),(e:unknown)=>e instanceof P3ConnectError&&e.code==='E1');
 await assert.rejects(api(ok).connect(view,'connect','tskey-api-SYNTHETIC',' ',signal),(e:unknown)=>e instanceof P3ConnectError&&e.code==='E4');assert.equal(sent.length,0);
 // Each refusal code becomes its own line; the server's message text is never shown.
 for(const code of (Object.keys(P3_CONNECT_COPY) as (keyof typeof P3_CONNECT_COPY)[]).filter(code=>code!=='EL'))
  await assert.rejects(api(()=>Response.json({ok:false,code:'ZEROOS-P3-'+code,error:{message:'server words'}},{status:403})).connect(view,'connect','tskey-api-S','n',signal),(e:unknown)=>e instanceof P3ConnectError&&e.code===code&&e.message===P3_CONNECT_COPY[code]);
 const cleanup={dedicated:true,items:[{kind:'device',name:'old-iphone'}]};
 await assert.rejects(api(()=>Response.json({ok:false,code:'ZEROOS-P3-EL',cleanup},{status:403})).connect(view,'connect','tskey-api-S','n',signal),
  (e:unknown)=>e instanceof P3ConnectError&&e.code==='EL'&&e.cleanup?.items[0]?.name==='old-iphone');
 const unsafe={...cleanup,items:[{kind:'device',name:'tskey-api-test'}]};
 await assert.rejects(api(()=>Response.json({ok:false,code:'ZEROOS-P3-EL',cleanup:unsafe},{status:403})).connect(view,'connect','tskey-api-S','n',signal),P3HostError);
 // Unknown codes, uncoded failures and results that are not a finished setup are "could not be confirmed".
 for(const reply of [()=>Response.json({ok:false,code:'ZEROOS-P3-E99',error:{message:'x'}},{status:403}),()=>Response.json({ok:false,error:{message:'x'}},{status:403}),
  ()=>Response.json({ok:true,data:connected({status:'ready'})}),()=>Response.json({ok:true,data:connected({storeId:'another-store'})}),()=>Response.json({ok:true,data:connected({revision:2})}),
  ()=>Response.json({ok:true,data:connected({provider:{state:'absent'}})}),()=>Response.json({ok:true,data:connected({custody:{state:'incomplete',finish:true}})}),()=>Response.json({ok:true,data:connected({custody:{...configured,state:'prepared',node:undefined}})})])
  await assert.rejects(api(reply).connect(view,'connect','tskey-api-S','n',signal),(e:unknown)=>e instanceof P3HostError&&e.outcome==='unknown');
 // Only from the states the server offers them in; nothing is sent.
 sent.length=0;
 for(const v of [VIEWS.ready!,VIEWS.incomplete!])await assert.rejects(api(ok).connect(v,'connect','tskey-api-S','n',signal),P3HostError);
 for(const v of [view,VIEWS.absent!])await assert.rejects(api(ok).startOver(v,signal),P3HostError);
 for(const v of [view,VIEWS.incomplete!])await assert.rejects(api(ok).finish(v,signal),P3HostError);assert.equal(sent.length,0);
});
function connectHarness(initial:P3SetupView){
 let posts=0,saved=structuredClone(initial);const context={allowed:true,session:'synthetic-host'},pending={reply:undefined as undefined|(()=>Promise<P3SetupView>)},calls:unknown[][]=[];
 const api={load:async()=>structuredClone(saved),startOver:async()=>{posts++;calls.push(['start-over']);return {...base,status:'restart-required',custody:{state:'not-set-up'},provider:{state:'absent'},cleanup:{dedicated:true,items:[]}};},connect:async(...args:unknown[])=>{posts++;calls.push(args.slice(1,4));if(pending.reply)return pending.reply();return connected() as unknown as P3SetupView;},finish:async()=>{posts++;calls.push(['finish']);return connected() as unknown as P3SetupView;},invite:async()=>({status:'unknown'})} as unknown as P3HostApi;
 const ui=harness(()=>P3NetworkSetup({context,currentContext:()=>context,api})),props=()=>ui.render().props as P3NetworkPresentationProps;
 return {ui,props,pending,calls,posts:()=>posts,setView:(v:P3SetupView)=>{saved=v;}};
}

test('phone setup explains how to reach OFF settings, confirms a manual check and identifies local approval failure', async () => {
 const locked = visible(easy(VIEWS['not-set-up'], {locked:true}));
 assert.match(locked, /Open without starting/);
 assert.match(locked, /Network/);
 assert.match(copy.I1_STEP2, /Settings.*Keys/);
 const f = connectHarness(VIEWS['not-set-up']!);
 try {
  f.ui.render(); f.ui.flush(); await settle();
  assert.equal(f.props().message, '');
  f.props().onRefresh(); await settle();
  assert.match(f.props().message, /checked/i);
  assert.equal(f.posts(), 0);
  assert.match(visible(renderToStaticMarkup(createElement(P3EasySetupPresentation,{...f.props(),manual:P3NetworkPresentation}))), /checked/i);
  f.pending.reply = async () => { throw new P3ConnectError('E11'); };
  f.props().connect!.onAccountDone();
  f.props().connect!.onSetupKey('tskey-api-SYNTHETIC'); f.props().connect!.onNetworkId('test-network');
  f.props().connect!.onConnect(); await settle();
  assert.match(f.props().message, /This computer did not confirm this change/i);
  assert.match(f.props().message, /try again/i);
  assert.equal(f.props().connect!.setupKey, '');
  assert.equal(f.props().restart, false);
 } finally { f.ui.restore(); }
});
test('S8-b screen: Connect clears the key, retryable refusals keep the same button, E8/E9 ask for a restart, success shows done',async()=>{
 const f=connectHarness(VIEWS['not-set-up']!);
 try{f.ui.render();f.ui.flush();await settle();let c=f.props().connect!;assert.equal(c.accountDone,false);c.onAccountDone();c=f.props().connect!;assert.equal(c.accountDone,true);
  c.onConnect();await settle();assert.equal(f.posts(),0,'nothing to send yet');
  f.props().connect!.onSetupKey('tskey-api-SYNTHETIC');f.props().connect!.onNetworkId(' synthetic-network ');
  const held=deferred<P3SetupView>();f.pending.reply=()=>held.promise;f.props().connect!.onConnect();await settle();
  assert.equal(f.props().connect!.working,true);assert.equal(f.props().connect!.setupKey,'','the key leaves the page state when sent');f.props().connect!.onConnect();assert.equal(f.posts(),1,'one request at a time');
  assert.deepEqual(f.calls[0],['connect','tskey-api-SYNTHETIC','synthetic-network']);
  held.resolve(Promise.reject(new P3ConnectError('E7')) as never);await settle();
  let p=f.props();assert.equal(p.message,P3_CONNECT_COPY.E7);assert.equal(p.uncertain,false);assert.equal(p.restart,false);assert.equal(p.connect!.working,false);assert.equal(p.connect!.networkId,' synthetic-network ','the network ID is kept for another try');
  f.pending.reply=async()=>{throw new P3ConnectError('E8');};p.connect!.onSetupKey('tskey-api-SYNTHETIC');f.props().connect!.onConnect();await settle();
  p=f.props();assert.equal(p.restart,true);assert.equal(p.connect!.outcome,'unfinished');assert.equal(p.message,P3_CONNECT_COPY.E8);
  p.connect!.onSetupKey('tskey-api-SYNTHETIC');f.props().connect!.onConnect();await settle();assert.equal(f.posts(),2,'nothing more until zeroOS is turned off and on');
 }finally{f.ui.restore();}
 const g=connectHarness(VIEWS['not-set-up']!);
 try{g.ui.render();g.ui.flush();await settle();g.props().connect!.onAccountDone();g.props().connect!.onSetupKey('tskey-api-SYNTHETIC');g.props().connect!.onNetworkId('n');g.props().connect!.onConnect();await settle();
  const p=g.props();assert.equal(p.restart,true);assert.equal(p.connect!.outcome,'done');assert.ok(visible(renderToStaticMarkup(createElement(P3EasySetupPresentation,{...p,manual:P3NetworkPresentation}))).includes(copy.I3));
 }finally{g.ui.restore();}
 const h=connectHarness(VIEWS['incomplete-finish']!);
 try{h.ui.render();h.ui.flush();await settle();h.props().connect!.onFinish();await settle();assert.deepEqual(h.calls,[['finish']]);assert.equal(h.props().connect!.outcome,'done');}finally{h.ui.restore();}
 const u=connectHarness(VIEWS['not-set-up']!);
 try{u.ui.render();u.ui.flush();await settle();u.pending.reply=async()=>{throw new P3HostError('unknown','x');};u.props().connect!.onAccountDone();u.props().connect!.onSetupKey('tskey-api-S');u.props().connect!.onNetworkId('n');u.props().connect!.onConnect();await settle();
  assert.equal(u.props().uncertain,true,'an unconfirmed result is never shown as done or as a clean refusal');}finally{u.ui.restore();}
});

test('unfinished setup messages direct the administrator to the next visible screen',()=>{
 for(const code of ['E9'] as const){
  assert.match(P3_CONNECT_COPY[code],/Your iPhone/,code);
  assert.doesNotMatch(P3_CONNECT_COPY[code],/(?:press|choose) (?:Start again|Finish)|nothing is in use/i,code);
 }
 assert.match(easy(VIEWS.incomplete),/>Start again<\/button>/);
 assert.match(easy(VIEWS['incomplete-finish']),/>Finish<\/button>/);
});

test('phone setup gives the same quit-and-reopen instruction wherever a new run is needed',()=>{
 const instruction='Quit and reopen the zeroOS app.';
 const startupReceipt=easy({...VIEWS['not-set-up']!,status:'restart-required',cleanup:{dedicated:true,items:[]}},{restart:true});
 const recoveryScreens=[
  startupReceipt,
  easy(VIEWS['not-set-up'],{restart:true,connect:form({outcome:'done'})}),
  easy(VIEWS.incomplete,{restart:true,message:P3_CONNECT_COPY.E6,connect:form({outcome:'unfinished'})}),
  easy(VIEWS.incomplete,{restart:true,message:P3_CONNECT_COPY.E8,connect:form({outcome:'unfinished'})}),
  easy(VIEWS.incomplete,{restart:true,message:P3_CONNECT_COPY.E9,connect:form({outcome:'unfinished'})}),
  easy(VIEWS.incomplete,{uncertain:true}),
  easy(VIEWS.unavailable),
  renderToStaticMarkup(createElement(P3NetworkPresentation,props(VIEWS.prepared,{restart:true}))),
 ];
 for(const screen of recoveryScreens){
  const words=visible(screen);
  assert.equal(words.split(instruction).length-1,1,words);
  assert.doesNotMatch(words,/leave it off|turn zeroOS off and on|restart zeroOS/i);
 }
 assert.match(visible(startupReceipt),/Off.*Your iPhone.*Connect/);
});

test('Start again receipt lists manual Tailscale cleanup and points back to Connect',()=>{
 const cleanup={dedicated:true,items:[{kind:'device' as const,name:'old-iphone'},{kind:'key' as const,name:'zeroOS server '+sid},{kind:'client' as const,name:'zeroOS phones '+sid}]};
 const h=easy({...VIEWS['not-set-up']!,status:'restart-required',cleanup},{restart:true});
 const t=visible(h);
 for(const {name} of cleanup.items)assert.ok(t.includes(name));
 for(const page of ['admin/machines','admin/settings/keys','admin/settings/trust-credentials','admin/settings/general'])assert.match(h,new RegExp(page));
 assert.match(t,/only for zeroOS/);
 assert.match(t,/press Connect/i);
 assert.doesNotMatch(h,/<input/);
 const unknown=visible(easy({...VIEWS['not-set-up']!,status:'restart-required',cleanup:{dedicated:true,items:[]}},{restart:true}));
 assert.match(unknown,/couldn.t name.*delete.*network/i);
});

test('the mounted Start again action sends nothing from the empty key fields and shows local success',async()=>{
 const f=connectHarness(VIEWS.incomplete!);
 try {
  f.ui.render();f.ui.flush();await settle();
  const c=f.props().connect!;
  assert.equal(c.setupKey,'');
  assert.equal(c.networkId,'');
  c.onStartOver();await settle();
  assert.deepEqual(f.calls,[['start-over']]);
  assert.equal(f.props().restart,true);
  assert.match(visible(renderToStaticMarkup(createElement(P3EasySetupPresentation,f.props()))),/moved aside on this Mac/);
 } finally {f.ui.restore();}
});

test('older workspaces get current recovery guidance without instructions to install a retired build',()=>{
 const text=visible(easy(VIEWS['old-data']));
 assert.doesNotMatch(text,/zeroOS 2\d\d/);
 assert.match(text,/keep your existing (?:zeroOS )?folder/i);
 assert.match(text,/FAQ/);
});

test('a saved key that failed verification never points to the hidden replacement form',()=>{
 const text=visible(easy(VIEWS['provider-unreadable'],{locked:true,advanced:true}));
 assert.match(text,/verify the saved invite key/);
 assert.doesNotMatch(text,/replace the key|Ready for iPhones/i);
});

test('saved setup alone cannot promise new invitations while the live link reports them blocked',()=>{
 const text=visible(easy(VIEWS.ready,{locked:true,invitationsBlocked:true}));
 assert.doesNotMatch(text,/Ready for iPhones|Invite to phone app/);
 assert.match(text,/New invitations are unavailable/);
 assert.doesNotMatch(text,/saved invite key/);
 const absent=visible(easy(VIEWS.configured,{locked:true,invitationsBlocked:true}));
 assert.match(absent,/No invite key is set up/);
 assert.doesNotMatch(absent,/access isn't set up/);
});
