// R-SIMPLECOPY guard for the Network A5.1-1 lane: visible text on Network, its setup card, the OFF-screen wrapper and the
// two sections moved out of Network (Personal tools, Details) never says Mac, macOS, device or iPhone.
// Same scanner rules as rb3SimpleCopyGuard (SIMPLECOPY-WEB r4), which is not in the server-69169 lineage; see DELIVERY.md.
// It also renders the page in every state and mode and checks the visible HTML text.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {NetworkPagePresentation} from '../src/components/zeroos/system/Network';
import {P3NetworkPresentation} from '../src/components/zeroos/system/P3NetworkSetup';
import {PersonalToolsPresentation} from '../src/components/zeroos/users-access/PersonalToolsSection';
import {RecoveryDetailsPresentation} from '../src/components/zeroos/system/RecoveryDetails';
import {sectionFailureText,SectionRequestError,type SectionFailureKind} from '../src/lib/zeroos/adminSectionFailure';
import {stubNetworkStatus,NetworkStatusError,networkStatusFailureText,type PhoneConnectionState,type NetworkStatusFailureKind} from '../src/lib/zeroos/networkStatusSource';
import type {P3SetupView} from '../shared/contracts/p3Setup';
import {S8_COPY} from '../src/components/zeroos/system/easySetupCopy';

export const FILES=['src/lib/zeroos/networkControlSource.ts','src/lib/zeroos/adminSectionFailure.ts','src/components/zeroos/system/Network.tsx','src/components/zeroos/system/P3NetworkSetup.tsx','src/components/zeroos/OffNetworkSetup.tsx',
 'src/components/zeroos/users-access/PersonalToolsSection.tsx','src/components/zeroos/system/RecoveryDetails.tsx','src/lib/zeroos/networkStatusSource.ts'];
const FORBIDDEN=/\bMac\b|macOS|\bdevices?\b|\biPhones?\b/i;
const stripComments=(s:string)=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g,'').replace(/(^|[^:'"`\\])\/\/.*$/gm,'$1');
function copyRuns(src:string){const s=stripComments(src).replace(/(\w)<[^<>()=;'"`]*>(?=\()/g,'$1'),out:string[]=[];
 for(const m of s.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g))out.push(m[1]??m[2]??m[3]??'');
 for(const m of s.matchAll(/(?:(?<!=)>|\})([^<>{}]*[A-Za-z][^<>{}]*)(?=[<{])/g))out.push(m[1]);return out;}
const clean=(t:string)=>{let x=t;for(let i=0;i<5;i++)x=x.replace(/\$\{[^{}]*\}/g,'');return x.replace(/\/[A-Za-z0-9_\/.?&=-]*/g,'').replace(/\b[_a-z][_a-zA-Z0-9]*[Dd]evice[s]?[_a-zA-Z0-9]*\b/g,'').replace(/\b[A-Z][a-zA-Z0-9]*Device[sA-Za-z0-9]*\b/g,'');};
const internalId=(t:string)=>{t=t.trim();return !t||!/\s/.test(t)&&(/[/.#@:`-]/.test(t)||/^[a-z][a-zA-Z0-9]*$/.test(t)&&/[A-Z]/.test(t)||/^(device|devices)$/.test(t));};
const CODE=/\bconst\b|\buse[A-Z]\w*\(|\)\s*;|\bimport\b|\btype\b|=>|\bexport\b/;
export function hits(rel:string,src:string){return copyRuns(src).map(clean).filter(t=>!internalId(t)&&!(t.includes('\n')&&CODE.test(t))&&FORBIDDEN.test(t)).map(t=>`${rel}: ${t.trim().slice(0,90)}`);}
const visible=(h:string)=>h.replace(/<code[^>]*>[^<]*<\/code>/g,' ').replace(/<[^>]*>/g,' ').replaceAll('&#x27;',"'");
// 205 S8-a (gate §10, Owner L251): the "Your iPhone" and "Other computers (browser)" sections carry the gate's exact strings,
// which name the iPhone and the Mac on purpose (src/components/zeroos/system/easySetupCopy.ts). Exactly those strings are taken
// out of the rendered text; every other line keeps this rule. easySetupCopy.ts is not in FILES for the same reason.
const unescape=(h:string)=>h.replaceAll('&quot;','"').replaceAll('&amp;','&');
const shown=(h:string)=>S8_COPY.reduce((x,line)=>x.split(line).join(' '),unescape(visible(h)));

test('source scan: no Mac, macOS, device or iPhone in visible copy of the lane files',()=>{
 assert.deepEqual(FILES.flatMap(f=>hits(f,fs.readFileSync(f,'utf8'))),[]);
});
test('rendered scan: Network in every state, Simple and Advanced, running and OFF',()=>{
 const view={status:'ready' as const,root:'/r',storeId:'ba7b1fa0-87c6-4e2d-b6d1-a8d7d9ba2ae3',epoch:1,revision:1,configurationSha256:'1'.repeat(64),profile:null,legacyOrigin:null};
 const draft={version:1 as const,origin:'',rpId:'',bindAddress:'',serviceMode:'personal-text-projects' as const,certificate:{provider:'external-pem' as const,certificate:'',privateKey:''}};
 for(const st of ['not-set-up','off','starting','ready','not-working'] as PhoneConnectionState[])for(const advanced of [false,true])for(const configurationAllowed of [false,true])for(const failure of [null,'signed-out','not-allowed','unavailable','malformed','transport'] as (NetworkStatusFailureKind|null)[]){const statusFailed=failure!==null;
  const h=renderToStaticMarkup(createElement(NetworkPagePresentation,{view,draft,busy:false,message:'',onDraft(){},onRefresh(){},onSave(){},onCancel(){},onRoute(){},configurationAllowed,
   status:statusFailed?null:stubNetworkStatus(st),statusFailed,statusFailure:failure?new NetworkStatusError(failure,503):null,phones:[{id:'a',name:'A phone',online:true,lastSeenAt:Date.now()}],advanced,onAdvanced(){},onRunChecks(){},removing:'a',onRemoveAsk(){},onRemoveConfirm(){},phoneMessage:''}));
  assert.doesNotMatch(shown(h),FORBIDDEN,`${st} ${advanced} ${configurationAllowed} ${failure}`);
  if(failure)assert.ok(visible(h).includes(networkStatusFailureText(new NetworkStatusError(failure,503))),`${failure} line shown`);
 }
});
test('rendered scan: setup card states, Personal tools and Details',()=>{
 const base={busy:false,message:'',locked:false,restart:false,uncertain:false,networkId:'',serverKey:'',onNetworkId(){},onServerKey(){},onRefresh(){},onPrepare(){},onEnroll(){},onCancel(){},
  providerForm:{id:'',secret:'',confirmed:false,onId(){},onSecret(){},onConfirmed(){},onSave(){}}};
 const sid='srvabcdefghijklmnop';
 const views=[null,{custody:{state:'unavailable'}},{custody:{state:'absent'}},{custody:{state:'prepared',serverId:sid,origin:'https://zeroos.home.arpa:8443',enrollment:'none'}},
  {custody:{state:'prepared',serverId:sid,origin:'https://zeroos.home.arpa:8443',enrollment:'attempted'}},{custody:{state:'configured',serverId:sid,origin:'https://zeroos.home.arpa:8443'},provider:{state:'absent'}},
  {custody:{state:'configured',serverId:sid,origin:'https://zeroos.home.arpa:8443'},provider:{state:'unavailable'}}] as unknown as (P3SetupView|null)[];
 for(const v of views)for(const flags of [{},{advanced:true},{locked:true},{restart:true},{uncertain:true}])assert.doesNotMatch(shown(renderToStaticMarkup(createElement(P3NetworkPresentation,{...base,...flags,view:v}))),FORBIDDEN);
 const pv={status:'ready' as const,root:'/r',storeId:'s',epoch:1,revision:1,configurationSha256:'1'.repeat(64),legacyOrigin:null,profile:{version:1 as const,origin:'https://a.test',rpId:'a.test',bindAddress:'127.0.0.1',serviceMode:'personal-text-projects' as const,storeId:'s',certificate:{provider:'caddy-internal' as const}}};
 for(const locked of [true,false])assert.doesNotMatch(visible(renderToStaticMarkup(createElement(PersonalToolsPresentation,{view:pv,locked,busy:false,message:'',onToggle(){}}))),FORBIDDEN);
 for(const failed of [true,false])assert.doesNotMatch(visible(renderToStaticMarkup(createElement(RecoveryDetailsPresentation,{view:failed?null:pv,failed}))),FORBIDDEN);
});
// Ruling r2-0: the Network page and its setup card are read by the Admin, so their copy never hands off to "Contact your Admin".
// r3-4: the admin-facing Personal tools (t2059u: the OFF screen only) and Recovery Details sections too.
export const ADMIN_FILES=['src/components/zeroos/system/Network.tsx','src/components/zeroos/system/P3NetworkSetup.tsx','src/lib/zeroos/networkStatusSource.ts',
 'src/components/zeroos/system/P3EasySetup.tsx','src/components/zeroos/system/easySetupCopy.ts',
 'src/components/zeroos/users-access/PersonalToolsSection.tsx','src/components/zeroos/system/RecoveryDetails.tsx','src/lib/zeroos/adminSectionFailure.ts',
 'src/lib/zeroos/networkControlSource.ts'];
export const adminHandOffs=(rel:string,src:string)=>copyRuns(src).filter(t=>/Contact your Admin/i.test(t)).map(t=>`${rel}: ${t.trim().slice(0,90)}`);
test('source scan: no "Contact your Admin" on the admin Network page, its setup card, its status source, Personal tools or Recovery Details',()=>{
 assert.deepEqual(ADMIN_FILES.flatMap(f=>adminHandOffs(f,fs.readFileSync(f,'utf8'))),[]);
 assert.equal(adminHandOffs('x.tsx',"<p>Network status isn't working. Contact your Admin.</p>").length,1,'self-test: JSX text is a hit');
 assert.equal(adminHandOffs('x.ts',"const A=\"Remove isn't working. Contact your Admin.\";").length,1,'self-test: a string is a hit');
 assert.deepEqual(adminHandOffs('x.ts','// the old line said Contact your Admin\nconst a=1;'),[],'self-test: comments are not');
});
test('rendered scan (r3-4): Personal tools and Recovery Details failure lines, every kind',()=>{
 for(const kind of ['signed-out','not-allowed','not-confirmed','unavailable','malformed','transport'] as SectionFailureKind[]){
  const e=new SectionRequestError(kind,kind==='unavailable'?503:undefined);
  const pt=visible(renderToStaticMarkup(createElement(PersonalToolsPresentation,{view:null,locked:false,busy:false,message:sectionFailureText('PT','read the Personal tools setting',e),onToggle(){}})));
  const rd=visible(renderToStaticMarkup(createElement(RecoveryDetailsPresentation,{view:null,failed:true,failure:e})));
  for(const t of [pt,rd]){assert.doesNotMatch(t,FORBIDDEN,kind);assert.doesNotMatch(t,/Contact your Admin/,kind);assert.match(t,/(Code |\()(PT|RD)-/,kind);}
 }
});
test('rendered scan (r4): every Phone access / Restart failure line and the not-working line on the page',async()=>{
 const {networkControlFailureText,NetworkControlError,CONTROL_NOT_WORKING}=await import('../src/lib/zeroos/networkControlSource');
 const view={status:'ready' as const,root:'/r',storeId:'ba7b1fa0-87c6-4e2d-b6d1-a8d7d9ba2ae3',epoch:1,revision:1,configurationSha256:'1'.repeat(64),profile:null,legacyOrigin:null};
 const draft={version:1 as const,origin:'',rpId:'',bindAddress:'',serviceMode:'personal-text-projects' as const,certificate:{provider:'external-pem' as const,certificate:'',privateKey:''}};
 const lines=[CONTROL_NOT_WORKING,...(['phone-access-on','phone-access-off','restart'] as const).flatMap(a=>(['busy','off','bad-request','unavailable','signed-out','not-allowed','malformed','transport'] as const).map(k=>networkControlFailureText(a,new NetworkControlError(k,503))))];
 for(const message of lines)for(const confirmOff of [false,true]){
  const h=shown(renderToStaticMarkup(createElement(NetworkPagePresentation,{view,draft,busy:false,message:'',onDraft(){},onRefresh(){},onSave(){},onCancel(){},onRoute(){},configurationAllowed:false,
   status:stubNetworkStatus('ready'),statusFailed:false,phones:null,advanced:true,onAdvanced(){},onRunChecks(){},removing:null,onRemoveAsk(){},onRemoveConfirm(){},phoneMessage:'',control:{busy:false,message,confirmOff},onPhoneAccess(){},onConfirmOff(){},onRestart(){}})));
  assert.doesNotMatch(h,FORBIDDEN);assert.doesNotMatch(h,/Contact your Admin/);assert.ok(h.includes(message));
 }
});
test('self-test: the old Network and setup lines are hits; ids and comments are not',()=>{
 assert.equal(hits('x.tsx','<p>Private connection settings for this Mac.</p>').length,1);
 assert.equal(hits('x.tsx',"<h2>iPhone connection</h2>").length,1);
 assert.equal(hits('x.tsx',"<p>View approved devices and recent account activity.</p>").length,1);
 assert.equal(hits('x.ts',"const a='Use this Mac’s Tailscale connection';").length,1);
 assert.deepEqual(hits('x.tsx',"<code>{'devices:core'}</code>"),[]);
 assert.deepEqual(hits('x.ts','// this Mac and this device\nconst a=1;'),[]);
 assert.deepEqual(hits('x.ts',"import type {PersonDevice} from './helper2Rb3';"),[]);
});
test('the scan covers every lane file',()=>{for(const f of FILES)assert.ok(fs.existsSync(f),f);});
// t2059u: Personal tools is an emergency switch on the zeroOS-off screen only. Its copy never points elsewhere or says "on this page".
test('rendered scan (t2059u): Personal tools never says "on this page", never points to Users & Access, never says Owner or Studio',()=>{
 const pv={status:'ready' as const,root:'/r',storeId:'s',epoch:1,revision:1,configurationSha256:'1'.repeat(64),legacyOrigin:null,profile:{version:1 as const,origin:'https://a.test',rpId:'a.test',bindAddress:'127.0.0.1',serviceMode:'personal-text-projects' as const,storeId:'s',certificate:{provider:'caddy-internal' as const}}};
 const views=[pv,{...pv,profile:{...pv.profile,serviceMode:'personal-granted-tools-v1' as const}},{...pv,status:'restart-required' as const}];
 const BAD=/on this page|Users (&|and) Access|\bOwner\b|Studio|zeroos(phone)?\.app/i;
 for(const view of views)for(const locked of [true,false])assert.doesNotMatch(visible(renderToStaticMarkup(createElement(PersonalToolsPresentation,{view:view as never,locked,busy:false,message:'',onToggle(){}}))).replaceAll('&amp;','&'),BAD);
 assert.deepEqual(copyRuns(fs.readFileSync('src/components/zeroos/users-access/PersonalToolsSection.tsx','utf8')).filter(t=>BAD.test(t)),[],'source copy too');
});
