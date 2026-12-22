// Network A5.1-1 step 1 (CURRENT-vs-NEW-v2 #12): Details live on Recovery.
// t2059u: Personal tools is an emergency switch on the zeroOS-off Network setup screen only; Users & Access no longer shows it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {PrivateConnectionView} from '../shared/contracts/privateConnection';
import {UsersAccessView} from '../src/components/zeroos/users';
import {RecoveryView} from '../src/components/zeroos/system/Recovery';
import {PersonalToolsSection,PersonalToolsPresentation} from '../src/components/zeroos/users-access/PersonalToolsSection';
import {RecoveryDetails,RecoveryDetailsPresentation} from '../src/components/zeroos/system/RecoveryDetails';
import {createPrivateConnectionApi} from '../src/lib/zeroos/privateConnectionApi';
import {classifiedRequest,sectionFailureText,SectionRequestError,type SectionFailureKind} from '../src/lib/zeroos/adminSectionFailure';
import {harness,words,elements,settle} from './phase2dUiHarness';
import {useZeroOS} from '../src/lib/zeroos/store';

const stored={version:1 as const,origin:'https://alpha.test:8443',rpId:'alpha.test',bindAddress:'127.0.0.1',serviceMode:'personal-text-projects' as const,storeId:'ba7b1fa0-87c6-4e2d-b6d1-a8d7d9ba2ae3',certificate:{provider:'caddy-internal' as const}};
const view:PrivateConnectionView={status:'ready',root:'/synthetic/root',storeId:stored.storeId,epoch:1,revision:3,configurationSha256:'1'.repeat(64),profile:stored,legacyOrigin:null};

test('t2059u: Users & Access no longer shows the Personal tools panel',()=>{
 const tree=UsersAccessView();
 assert.equal(elements(tree).some(e=>e.type===PersonalToolsSection),false,'Users & Access must not mount Personal tools');
 assert.doesNotMatch(words(tree),/Personal tools/i);
 assert.doesNotMatch(fs.readFileSync('src/components/zeroos/users.tsx','utf8'),/PersonalTools/);
});
test('t2059u: the OFF Network setup screen is the only place that mounts Personal tools',()=>{
 const walk=(d:string):string[]=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(`${d}/${e.name}`):/\.tsx?$/.test(e.name)?[`${d}/${e.name}`]:[]);
 const mounts=walk('src').filter(f=>/<PersonalToolsSection\b/.test(fs.readFileSync(f,'utf8')));
 assert.deepEqual(mounts,['src/components/zeroos/OffNetworkSetup.tsx']);
 assert.ok(fs.existsSync('src/components/zeroos/users-access/PersonalToolsSection.tsx'),'the section still ships for the OFF screen');
});

test('Personal tools presentation shows the setting, its control and the lock line while zeroOS runs',()=>{
 const on=PersonalToolsPresentation({view,locked:true,busy:false,message:'',onToggle(){}});
 assert.match(words(on),/Personal tools/);
 const control=elements(on).find(e=>words(e)==='Enable personal tools')!;assert.ok(control);assert.equal(control.props.disabled,true);
 assert.match(words(on),/Turn zeroOS off to change this\./);
 const off=PersonalToolsPresentation({view,locked:false,busy:false,message:'',onToggle(){}});
 assert.equal(elements(off).find(e=>words(e)==='Enable personal tools')!.props.disabled,false);
 assert.doesNotMatch(words(off),/Turn zeroOS off/);
 const granted=PersonalToolsPresentation({view:{...view,profile:{...stored,serviceMode:'personal-granted-tools-v1'}},locked:false,busy:false,message:'',onToggle(){}});
 assert.ok(elements(granted).find(e=>words(e)==='Turn off personal tools'));
 assert.equal(renderToStaticMarkup(createElement(PersonalToolsPresentation,{view:null,locked:false,busy:false,message:'',onToggle(){}})),'');
});

test('Personal tools on the OFF screen sends just the selected mode while zeroOS is off',async()=>{
 const previous=useZeroOS.getState();useZeroOS.setState({lifecycle:'off',lifecycleRequest:null});
 let posted:unknown;const to='personal-granted-tools-v1' as const;
 const api=createPrivateConnectionApi('',async(_url,init)=>{
  if(init?.method==='POST'){posted=JSON.parse(String(init.body));return Response.json({ok:true,data:{...view,status:'restart-required',profile:{...stored,serviceMode:to}}});}
  return Response.json({ok:true,data:view});
 });
 const ui=harness(()=>PersonalToolsSection({api}));
 try{ui.render();ui.flush();await settle();
  const screen=PersonalToolsPresentation(ui.render().props);
  elements(screen).find(e=>words(e)==='Enable personal tools')!.props.onClick!();await settle();
  assert.deepEqual(posted,{serviceMode:to,expectedRevision:view.revision,configurationSha256:view.configurationSha256});
  assert.equal(ui.render().props.view?.status,'restart-required');
 }finally{ui.restore();useZeroOS.setState(previous);}
});

test('Personal tools never posts while zeroOS runs and reads a plain failure line',async()=>{
 const previous=useZeroOS.getState();useZeroOS.setState({lifecycle:'ready',lifecycleRequest:null});
 let posts=0;
 const api=createPrivateConnectionApi('',async(_url,init)=>{if(init?.method==='POST')posts++;return Response.json({ok:true,data:view});});
 const ui=harness(()=>PersonalToolsSection({api}));
 try{ui.render();ui.flush();await settle();const rendered=ui.render();assert.equal(rendered.props.locked,true);rendered.props.onToggle();await settle();assert.equal(posts,0);}
 finally{ui.restore();useZeroOS.setState(previous);}
 const broken=createPrivateConnectionApi('',classifiedRequest(async()=>{throw Error('raw transport detail 42');}));
 const fail=harness(()=>PersonalToolsSection({api:broken}));
 try{fail.render();fail.flush();await settle();const html=renderToStaticMarkup(createElement(PersonalToolsPresentation,fail.render().props)).replaceAll('&#x27;',"'");
  assert.match(html,/Personal tools isn't working \(PT-NET\)\. Try again\./);assert.doesNotMatch(html,/raw transport detail|Contact your Admin/);}
 finally{fail.restore();}
});

test('Recovery page mounts the read-only Details section for an admin',()=>{
 const previous=useZeroOS.getState();useZeroOS.setState({access:'admin',localSeat:true});
 const ui=harness(()=>RecoveryView());
 try{assert.ok(elements(ui.render()).some(e=>e.type===RecoveryDetails),'Recovery must show Details');}
 finally{ui.restore();useZeroOS.setState(previous);}
});

test('Recovery Details shows data root, store, epoch and identity revision, read-only',()=>{
 const html=renderToStaticMarkup(createElement(RecoveryDetailsPresentation,{view,failed:false}));
 assert.match(html,/Details/);assert.match(html,/\/synthetic\/root/);assert.match(html,new RegExp(view.storeId));assert.match(html,/Epoch: 1/);assert.match(html,/Identity revision: 3/);
 assert.doesNotMatch(html,/<button|<input/);
 const failed=renderToStaticMarkup(createElement(RecoveryDetailsPresentation,{view:null,failed:true})).replaceAll('&#x27;',"'");
 assert.match(failed,/zeroOS couldn't read the storage details because it couldn't reach its own service\. Check zeroOS is still on, then try again\. Code RD-NET/);assert.doesNotMatch(failed,/Contact your Admin/);
});

test('Recovery Details loads once through the private connection read',async()=>{
 let gets=0;const api=createPrivateConnectionApi('',async(_url,init)=>{assert.equal(init?.method,undefined);gets++;return Response.json({ok:true,data:view});});
 const ui=harness(()=>RecoveryDetails({api}));
 try{ui.render();ui.flush();await settle();const p=ui.render().props;assert.equal(gets,1);assert.equal(p.view?.storeId,view.storeId);assert.equal(p.failed,false);}
 finally{ui.restore();}
});

test('Network no longer shows Personal tools or Details (Personal tools: OFF screen only; Details: Recovery)',async()=>{
 const {NetworkProfilePresentation}=await import('../src/components/zeroos/system/Network');
 const draft={version:1 as const,origin:stored.origin,rpId:stored.rpId,bindAddress:stored.bindAddress,serviceMode:stored.serviceMode,certificate:{provider:'external-pem' as const,certificate:'leaf.pem',privateKey:'key.pem'}};
 const html=renderToStaticMarkup(createElement(NetworkProfilePresentation,{view,draft,busy:false,message:'',onDraft(){},onRefresh(){},onSave(){},onCancel(){},onRoute(){}}));
 assert.doesNotMatch(html,/Personal tools|personal tools/);
 assert.doesNotMatch(html,/>Details</);assert.doesNotMatch(html,/Identity revision|\/synthetic\/root/);assert.doesNotMatch(html,new RegExp(view.storeId));
});

test('t2059u: Personal tools on the OFF screen reads as an emergency switch for while zeroOS is off (no "on this page", no Users & Access)',()=>{
 const pv={status:'ready' as const,root:'/r',storeId:'s',epoch:1,revision:1,configurationSha256:'1'.repeat(64),legacyOrigin:null,profile:{version:1 as const,origin:'https://a.test',rpId:'a.test',bindAddress:'127.0.0.1',serviceMode:'personal-granted-tools-v1' as const,storeId:'s',certificate:{provider:'caddy-internal' as const}}};
 const off={...pv,profile:{...pv.profile,serviceMode:'personal-text-projects' as const}};
 const shown=(v:typeof pv|typeof off,locked=false,message='')=>renderToStaticMarkup(createElement(PersonalToolsPresentation,{view:v,locked,busy:false,message,onToggle(){}})).replace(/<[^>]*>/g,' ').replaceAll('&#x27;',"'").replace(/\s+/g,' ');
 const on=shown(pv),offText=shown(off);
 assert.match(on,/Emergency switch\. You can change it only while zeroOS is off\./);assert.match(offText,/Emergency switch\. You can change it only while zeroOS is off\./);
 assert.match(on,/Personal tools are on\. Each person uses only the tools they were given\./);assert.match(offText,/Personal tools are off\. Chat and Projects follow their existing access rules\./);
 assert.match(on,/The change is used the next time zeroOS starts\./);
 for(const t of [on,offText,shown(pv,true),shown({...pv,status:'restart-required'} as unknown as typeof pv),shown(null as unknown as typeof pv,false,sectionFailureText('PT','read the Personal tools setting',new SectionRequestError('transport')))]){
  assert.doesNotMatch(t,/on this page/i);assert.doesNotMatch(t,/Users (&|&amp;|and) Access/i);assert.doesNotMatch(t,/\bOwner\b|Studio|zeroos(phone)?\.app|\bMac\b|macOS|\bdevices?\b|iPhone/i);
 }
 assert.match(fs.readFileSync('src/components/zeroos/OffNetworkSetup.tsx','utf8'),/<PersonalToolsSection\/>/,'mounted on the OFF screen');
});

// Network r3-4: the admin-facing Personal tools and Recovery Details sections say what happened, why, what to try and a small code.
const KINDS:SectionFailureKind[]=['signed-out','not-allowed','not-confirmed','unavailable','malformed','transport'];
const BANNED=/Contact your Admin|\bMac\b|macOS|\bdevices?\b|iPhone|Owner/;
test('r3-4: the classified request tells apart sign-in ended, not Admin, not confirmed, unavailable and transport; OK replies pass through',async()=>{
 const cases:[number,unknown,SectionFailureKind][]=[[401,{ok:false,code:'ZEROOS-IDENTITY-001'},'signed-out'],[403,{ok:false,code:'ZEROOS-IDENTITY-003'},'not-allowed'],
  [403,{ok:false,error:{message:'Private connection configuration was not confirmed.'}},'not-confirmed'],[403,'not json','not-confirmed'],[409,{ok:false},'unavailable'],[503,{ok:false},'unavailable']];
 for(const [status,body,kind] of cases){
  const request=classifiedRequest(async()=>typeof body==='string'?new Response(body,{status}):Response.json(body,{status}));
  await assert.rejects(request('/x'),(e:unknown)=>e instanceof SectionRequestError&&e.kind===kind&&e.status===status,`${status} ${kind}`);
 }
 await assert.rejects(classifiedRequest(async()=>{throw Error('raw ECONNREFUSED 127.0.0.1');})('/x'),(e:unknown)=>e instanceof SectionRequestError&&e.kind==='transport'&&!/ECONNREFUSED/.test(e.message));
 const ok=await classifiedRequest(async()=>Response.json({ok:true,data:1}))('/x');assert.equal(ok.status,200);assert.deepEqual(await ok.json(),{ok:true,data:1});
});
test('r3-4: each failure line says what happened, why, what to try and a PT-/RD- code; never raw text, never "Contact your Admin"',()=>{
 for(const prefix of ['PT','RD'] as const)for(const kind of KINDS){
  const t=sectionFailureText(prefix,'read the storage details',new SectionRequestError(kind,kind==='unavailable'?503:undefined));
  const short=prefix==='PT'&&kind!=='signed-out'&&kind!=='not-allowed';
  if(short)assert.match(t,new RegExp(`^Personal tools isn't working \\(${prefix}-(CONF|503|BAD|NET)\\)\\. Try again\\.$`),kind);
  else{assert.match(t,/^zeroOS couldn't read the storage details/,kind);assert.match(t,new RegExp(` Code ${prefix}-(401|403|CONF|503|BAD|NET)$`),kind);}
  assert.match(t,/Try|Sign in|Check/,kind);assert.doesNotMatch(t,BANNED,kind);
 }
 const code=(e:unknown)=>/\b(PT-[0-9A-Z]+)/.exec(sectionFailureText('PT','x',e))![1];
 assert.equal(code(new SectionRequestError('signed-out',401)),'PT-401');assert.equal(code(new SectionRequestError('not-allowed',403)),'PT-403');assert.equal(code(new SectionRequestError('not-confirmed',403)),'PT-CONF');
 assert.equal(code(new SectionRequestError('unavailable',409)),'PT-409');assert.equal(code(Error('Saved personal tools setting differs.')),'PT-BAD','a reply the client rejects is malformed');
 assert.equal(code(undefined),'PT-NET');assert.doesNotMatch(sectionFailureText('PT','x',Error('raw secret detail')),/raw secret detail/);
});
test('r3-4: Personal tools reads a sign-in failure and a refused change in plain words with codes',async()=>{
 const previous=useZeroOS.getState();useZeroOS.setState({lifecycle:'off',lifecycleRequest:null});
 const signedOut=harness(()=>PersonalToolsSection({api:createPrivateConnectionApi('',classifiedRequest(async()=>Response.json({ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'raw session text'}},{status:401})))}));
 try{signedOut.render();signedOut.flush();await settle();const h=renderToStaticMarkup(createElement(PersonalToolsPresentation,signedOut.render().props)).replaceAll('&#x27;',"'");
  assert.match(h,/zeroOS couldn't read the Personal tools setting because the sign-in on this computer ended\. Sign in again, then try again\. Code PT-401/);assert.doesNotMatch(h,/raw session text|Contact your Admin/);}
 finally{signedOut.restore();}
 const refused=harness(()=>PersonalToolsSection({api:createPrivateConnectionApi('',classifiedRequest(async(_u,init)=>init?.method==='POST'?Response.json({ok:false,error:{message:'raw refusal text'}},{status:403}):Response.json({ok:true,data:view})))}));
 try{refused.render();refused.flush();await settle();const shown=PersonalToolsPresentation(refused.render().props);
  elements(shown).find(e=>words(e)==='Enable personal tools')!.props.onClick!();await settle();
  const h=renderToStaticMarkup(createElement(PersonalToolsPresentation,refused.render().props)).replaceAll('&#x27;',"'");
  assert.match(h,/Personal tools couldn't be changed \(PT-CONF\)\. Try again\./);assert.doesNotMatch(h,/raw refusal text|Contact your Admin/);}
 finally{refused.restore();useZeroOS.setState(previous);}
});
test('r3-4: Recovery Details reads a not-Admin failure in plain words with its code',async()=>{
 const ui=harness(()=>RecoveryDetails({api:createPrivateConnectionApi('',classifiedRequest(async()=>Response.json({ok:false,code:'ZEROOS-IDENTITY-003',error:{message:'raw admin text'}},{status:403})))}));
 try{ui.render();ui.flush();await settle();const h=renderToStaticMarkup(createElement(RecoveryDetailsPresentation,ui.render().props)).replaceAll('&#x27;',"'");
  assert.match(h,/zeroOS couldn't read the storage details because this sign-in isn't the Admin sign-in\. Sign in as Admin on this computer, then try again\. Code RD-403/);assert.doesNotMatch(h,/raw admin text|Contact your Admin/);}
 finally{ui.restore();}
});
test('r3-4: by default both sections read through the classified request (a 401 reads PT-401 / RD-401, not BAD)',async()=>{
 const original=globalThis.fetch,previous=useZeroOS.getState();useZeroOS.setState({lifecycle:'off',lifecycleRequest:null});
 globalThis.fetch=async()=>Response.json({ok:false,code:'ZEROOS-IDENTITY-001',error:{message:'raw session text'}},{status:401});
 try{
  const pt=harness(()=>PersonalToolsSection());
  try{pt.render();pt.flush();await settle();assert.match(renderToStaticMarkup(createElement(PersonalToolsPresentation,pt.render().props)),/Code PT-401/);}finally{pt.restore();}
  const rd=harness(()=>RecoveryDetails());
  try{rd.render();rd.flush();await settle();assert.match(renderToStaticMarkup(createElement(RecoveryDetailsPresentation,rd.render().props)),/Code RD-401/);}finally{rd.restore();}
 }finally{globalThis.fetch=original;useZeroOS.setState(previous);}
});

test('r4: a 409 ZEROOS-NETWORK-LOCKED reads as the one lock line (no code); another 409 stays unavailable',async()=>{
 await assert.rejects(classifiedRequest(async()=>Response.json({ok:false,code:'ZEROOS-NETWORK-LOCKED',error:{message:'Turn zeroOS off to change this.'}},{status:409}))('/x'),(e:unknown)=>e instanceof SectionRequestError&&e.kind==='locked'&&e.status===409);
 await assert.rejects(classifiedRequest(async()=>Response.json({ok:false,code:'OTHER'},{status:409}))('/x'),(e:unknown)=>e instanceof SectionRequestError&&e.kind==='unavailable');
 assert.equal(sectionFailureText('PT','change Personal tools',new SectionRequestError('locked',409)),'🔒 Turn zeroOS off to change this.');
 const previous=useZeroOS.getState();useZeroOS.setState({lifecycle:'off',lifecycleRequest:null});
 const ui=harness(()=>PersonalToolsSection({api:createPrivateConnectionApi('',classifiedRequest(async(_u,init)=>init?.method==='POST'?Response.json({ok:false,code:'ZEROOS-NETWORK-LOCKED',error:{message:'raw lock text'}},{status:409}):Response.json({ok:true,data:view})))}));
 try{ui.render();ui.flush();await settle();elements(PersonalToolsPresentation(ui.render().props)).find(e=>words(e)==='Enable personal tools')!.props.onClick!();await settle();
  assert.equal(ui.render().props.message,'🔒 Turn zeroOS off to change this.');}
 finally{ui.restore();useZeroOS.setState(previous);}
});

// t2062u r2 (item 4): Personal tools lives on the zeroOS-off screen only, so its can't-reach line must not assume zeroOS is on.
test('t2062u r2: the Personal tools can\'t-reach line fits the OFF screen (no "still on"); Recovery Details keeps its line',()=>{
 const net=new SectionRequestError('transport');
 assert.equal(sectionFailureText('PT','read the Personal tools setting',net),"Personal tools isn't working (PT-NET). Try again.");
 assert.equal(sectionFailureText('PT','change Personal tools',undefined),"Personal tools couldn't be changed (PT-NET). Try again.");
 for(const t of [sectionFailureText('PT','read the Personal tools setting',net),sectionFailureText('PT','change Personal tools',net)])assert.doesNotMatch(t,/still on|is on|while zeroOS runs|Contact your Admin|\bMac\b|device|iPhone|Owner|Studio/i);
 assert.equal(sectionFailureText('RD','read the storage details',net),"zeroOS couldn't read the storage details because it couldn't reach its own service. Check zeroOS is still on, then try again. Code RD-NET",'Recovery (zeroOS on) is unchanged');
});

// r2-copy (Design ruling): every Personal tools failure that used to say "restart zeroOS" / "close and reopen zeroOS" is one short line with its own code.
test('r2-copy: Personal tools failures read "<isn\'t working | couldn\'t be changed> (CODE). Try again." from one place; sign-in lines unchanged',()=>{
 const cases:[SectionFailureKind,number|undefined,string][]=[['not-confirmed',403,'PT-CONF'],['unavailable',503,'PT-503'],['unavailable',409,'PT-409'],['malformed',undefined,'PT-BAD'],['transport',undefined,'PT-NET']];
 for(const [kind,status,code] of cases){
  const e=kind==='malformed'?Error('Saved personal tools setting differs.'):new SectionRequestError(kind,status);
  assert.equal(sectionFailureText('PT','read the Personal tools setting',e),`Personal tools isn't working (${code}). Try again.`,`read ${kind}`);
  assert.equal(sectionFailureText('PT','change Personal tools',e),`Personal tools couldn't be changed (${code}). Try again.`,`change ${kind}`);
 }
 for(const kind of KINDS)for(const what of ['read the Personal tools setting','change Personal tools'])assert.doesNotMatch(sectionFailureText('PT',what,new SectionRequestError(kind,kind==='unavailable'?503:undefined)),/restart|reopen|still on|Contact your Admin/i,`${what} ${kind}`);
 assert.equal(sectionFailureText('PT','read the Personal tools setting',new SectionRequestError('signed-out',401)),"zeroOS couldn't read the Personal tools setting because the sign-in on this computer ended. Sign in again, then try again. Code PT-401");
 assert.equal(sectionFailureText('PT','change Personal tools',new SectionRequestError('not-allowed',403)),"zeroOS couldn't change Personal tools because this sign-in isn't the Admin sign-in. Sign in as Admin on this computer, then try again. Code PT-403");
 assert.equal(sectionFailureText('RD','read the storage details',new SectionRequestError('unavailable',503)),"zeroOS couldn't read the storage details right now. Try again in a minute; if it stays, restart zeroOS. Code RD-503",'Recovery Details is unchanged');
 const src=fs.readFileSync('src/lib/zeroos/adminSectionFailure.ts','utf8');
 assert.equal(src.match(/Try again\./g)?.length,1,'the next step is one constant, so a wording swap is a one-line change');
 assert.match(src,/export const PT_NEXT_STEP='Try again\.';/);
});

// UI check 69170 M2: on the OFF screen Personal tools gets its own page heading, same style as "Network", above its card.
test('M2: Personal tools has its own heading in the Network heading style, above its card, shown once',async()=>{
 const {PageHeader}=await import('../src/components/zeroos/primitives');
 const v={...view,profile:{...view.profile!,serviceMode:'personal-granted-tools-v1'}} as PrivateConnectionView;
 for(const [label,p] of [['loaded',{view:v,locked:false,busy:false,message:'',onToggle(){}}],['failed',{view:null,locked:false,busy:false,message:sectionFailureText('PT','read the Personal tools setting',new SectionRequestError('transport')),onToggle(){}}]] as const){
  const tree=PersonalToolsPresentation(p)!;const kids=(tree.props as {children:import('react').ReactElement[]}).children;
  assert.equal(kids[0].type,PageHeader,`${label}: the heading is the shared page heading`);assert.deepEqual(kids[0].props,{title:'Personal tools'},label);
  assert.match(String((kids[1].type as {name?:string}).name),/^Panel$/,`${label}: the card follows the heading`);
  const h=renderToStaticMarkup(tree);assert.equal(h.match(/Personal tools<\/h[12]>/g)?.length,1,`${label}: one heading`);
 }
 assert.equal(PersonalToolsPresentation({view:null,locked:false,busy:false,message:'',onToggle(){}}),null,'nothing (no lone heading) while loading');
 assert.match(fs.readFileSync('src/components/zeroos/system/Network.tsx','utf8'),/<PageHeader title="Network"/,'same component as the Network heading');
});
