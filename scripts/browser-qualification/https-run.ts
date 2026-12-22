/** Connection05 manual opt-in only:
 *   ZEROOS_H05_HTTPS_LAB=1 ZEROOS_H05_EVIDENCE=<tmp dir> ZEROOS_H05_CADDY=<pinned 2.11.7> ZEROOS_H05_CHROME=<chrome> \
 *   node --experimental-test-module-mocks --import tsx --test scripts/browser-qualification/https-run.ts
 * Real compiled Personal assets, real guard/Identity/PE/writers, product-rendered Caddyfile over actual TLS, real Chrome cookie jar.
 * Synthetic accounts, synthetic host proof, CDP virtual authenticator (not Face ID/AASA), scripted provider, synthetic clock. Loopback only. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import {spawnSync} from 'node:child_process';
import {build} from 'esbuild';
import {launchChrome} from './cdp.mjs';
mock.module('../../server/supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const lab=await import('./https-lab.js');
const {comparisonCode}=await import('../../shared/contracts/personalEnrollment.js');
const {PERSONAL_SESSION_POLICY}=await import('../../shared/contracts/personalSession.js');
const gate=await lab.labGate();
const NAMES={a:'h05-a.zeroos.test',b:'h05-b.zeroos.test'};
type Status='PASS'|'FAIL'|'EXPECTED-REFUSAL'|'BLOCKED'|'OBSERVED';
test('Connection05 real HTTPS / browser lab',{skip:gate?false:'opt-in: ZEROOS_H05_HTTPS_LAB=1 plus explicit evidence, Caddy and Chrome'},async t=>{
 const g=gate!,repo=process.cwd(),results:Array<{id:string;status:Status;layer:string;detail?:unknown}>=[];
 const log=(id:string,status:string,layer:string,detail?:unknown)=>{results.push({id,status:status as Status,layer,detail});console.log(`H05 ${status} ${id}`);};
 const shots=path.join(g.evidence,'screenshots');await fs.mkdir(shots,{recursive:true});
 const provider=lab.scriptedProvider();
 const L=await lab.composeLab(g,repo,NAMES,provider.provider,log);
 const origin=L.origin,originB=L.authorityB.origin,portA=g.port;
 type Chrome={name:string;b:any;credentials:unknown[];args:string[];close():Promise<unknown>};const browsers:Chrome[]=[];const held:{wrongServer?:https.Server}={};
 t.after(async()=>{
  const retired:Record<string,unknown>={};for(const b of browsers.splice(0))try{retired['chrome-'+b.name]=await b.close();}catch(e){retired['chrome-'+b.name]=String(e);}
  if(held.wrongServer){const w=held.wrongServer;await new Promise<void>(r=>{w.close(()=>r());w.closeAllConnections();});}
  retired.lab=await L.close();
  const leftovers=spawnSync('ps',['-eo','pid,args'],{encoding:'utf8'}).stdout.split('\n').filter(l=>l.includes(L.top));
  if(process.env.ZEROOS_H05_KEEP!=='1')await fs.rm(L.top,{recursive:true,force:true});const removed=await fs.stat(L.top).then(()=>false,()=>true);
  log('cleanup.retired',leftovers.length===0&&removed?'PASS':'FAIL','process',{retired,leftovers,profilesRemoved:removed});
  await fs.writeFile(path.join(g.evidence,'RESULTS.json'),JSON.stringify({schema:1,harness:'connection05-https-lab',caddySha256:g.caddySha,results},null,1));
 });
 // In-page probe bundle (real client code; evaluated via CDP, never served as a Personal asset).
 const probeOut=path.join(L.top,'probe.js');await build({entryPoints:['scripts/browser-qualification/https-probe.ts'],absWorkingDir:repo,outfile:probeOut,bundle:true,format:'iife',platform:'browser',target:['chrome120']});
 const probeSource=await fs.readFile(probeOut,'utf8');
 // Versions (no automatic downloads: every binary is operator-supplied and already present).
 const ver=(cmd:string,args:string[])=>spawnSync(cmd,args,{encoding:'utf8'}).stdout.trim().split('\n')[0];
 log('env.versions','OBSERVED','environment',{node:process.version,openssl:ver('openssl',['version']),caddy:ver(g.caddy,['version']),caddySha256:g.caddySha,chrome:ver(g.chrome,['--version'])});
 // ---- Independent TLS verification (not the browser) ----
 const pki=L.pki;
 const okA=await lab.verifyTls(portA,NAMES.a,pki.ca,L.authority.host);
 log('tls.independent.hostname-chain',okA.authorized&&okA.fingerprint256===pki.fingerprintA?'PASS':'FAIL','actual TLS (node tls, lab CA only)',okA);
 const sniB=await lab.verifyTls(portA,NAMES.b,pki.ca,L.authority.host);
 log('tls.independent.other-sni-refused',!sniB.authorized?'EXPECTED-REFUSAL':'FAIL','actual TLS (strict SNI)',sniB);
 const wrongAnchor=await lab.verifyTls(portA,NAMES.a,await pki.read('wrong-ca.pem'),L.authority.host);
 log('tls.independent.wrong-anchor-refused',!wrongAnchor.authorized?'EXPECTED-REFUSAL':'FAIL','actual TLS',wrongAnchor);
 const wrongServer=held.wrongServer=https.createServer({cert:await pki.read('wrong-a.pem'),key:await pki.read('wrong-a.key')},(_q,s)=>{s.writeHead(200,{'content-type':'text/plain'});s.end('WRONG CERTIFICATE SERVER');});
 await new Promise<void>(r=>wrongServer.listen(portA+2,'127.0.0.1',()=>r()));
 // ---- Browser launch: per-process narrow SPKI pin, private resolver map, disposable HOME/profile ----
 async function launch(name:string):Promise<Chrome>{
  const profile=path.join(L.top,'chrome-'+name),home=path.join(L.top,'home-'+name);await fs.mkdir(profile,{recursive:true,mode:0o700});await fs.mkdir(home,{recursive:true,mode:0o700});
  const args=[`--host-resolver-rules=MAP ${NAMES.a} 127.0.0.1,MAP ${NAMES.b} 127.0.0.1,MAP * ~NOTFOUND`,`--ignore-certificate-errors-spki-list=${pki.spkiA},${pki.spkiB}`,'--no-proxy-server','--password-store=basic','--disable-features=MediaRouter,OptimizationHints','--window-size=1280,900'];
  const env={PATH:'/usr/bin:/bin',HOME:home,TMPDIR:home,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home,LANG:'en_US.UTF-8'};
  const b=await launchChrome(L.top,profile,{binary:g.chrome,args,env});
  const state:Chrome={name,b,credentials:[],args,close:()=>b.close()};
  browsers.push(state);return state;
 }
 type Page={targetId:string;sessionId:string;call(method:string,params?:object):Promise<any>;eval(expr:string):Promise<any>;owner:Chrome;authenticatorId:string;statuses:Array<{url:string;status:number}>;clock():Promise<void>;go(url:string):Promise<string>;probe<T=unknown>(expr:string):Promise<T>;saveCredentials():Promise<void>;shot(name:string):Promise<void>;close():Promise<void>};let browserOffset=0;const live=new Set<Page>();
 const clockScript=()=>`(()=>{const R=Date.__h05real||Date.now;Date.__h05real=R;const o=${browserOffset};Date.now=()=>R.call(Date)+o;})()`;
 async function openPage(s:Chrome,phone=false):Promise<Page>{
  const p=await s.b.page();await p.call('Network.enable',{});await p.call('WebAuthn.enable',{enableUI:false});
  const {authenticatorId}=await p.call('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
  for(const credential of s.credentials)await p.call('WebAuthn.addCredential',{authenticatorId,credential});
  let script=(await p.call('Page.addScriptToEvaluateOnNewDocument',{source:clockScript()})).identifier;
  if(phone)await p.call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  else await p.call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
  const statuses:Array<{url:string;status:number}>=[];s.b.on('Network.responseReceived',(e:{response:{url:string;status:number}},sid:string)=>{if(sid===p.sessionId)statuses.push({url:e.response.url,status:e.response.status});});
  const page:Page={...p,owner:s,authenticatorId,statuses,
   async clock(){await p.call('Page.removeScriptToEvaluateOnNewDocument',{identifier:script});script=(await p.call('Page.addScriptToEvaluateOnNewDocument',{source:clockScript()})).identifier;await p.eval(clockScript());},
   async go(url:string){const r=await p.call('Page.navigate',{url});if(r.errorText)return r.errorText as string;await waitFor(page,'document.readyState==="complete"');return '';},
   async probe<T=unknown>(expr:string):Promise<T>{if(!await p.eval('!!globalThis.__h05probe'))await p.eval(probeSource);return p.eval(expr) as Promise<T>;},
   async saveCredentials(){s.credentials=(await p.call('WebAuthn.getCredentials',{authenticatorId})).credentials;},
   async shot(name:string){const {data}=await p.call('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(shots,name+'.png'),Buffer.from(data,'base64'));},
   async close(){live.delete(page);await p.close();}};
  live.add(page);return page;
 }
 const delay=lab.delay;
 async function waitFor(p:{eval(e:string):Promise<unknown>},expr:string,ms=15000){const until=Date.now()+ms;let last:unknown;while(Date.now()<until){try{last=await p.eval(expr);if(last)return last;}catch(e){last=String(e);}await delay(100);}throw Error('Timed out waiting for '+expr+' last='+JSON.stringify(last));}
 const text=(p:Page,sel:string)=>p.eval(`document.querySelector(${JSON.stringify(sel)})?.textContent??null`) as Promise<string|null>;
 const visible=(sel:string)=>`(()=>{const n=document.querySelector(${JSON.stringify(sel)});return !!n&&!n.closest('[hidden]')&&n.getClientRects().length>0;})()`;
 const click=(p:Page,sel:string)=>p.eval(`(()=>{const n=document.querySelector(${JSON.stringify(sel)});if(!n)throw Error('missing ${sel.replace(/'/g,'')}');n.click();return true;})()`);
 const clickText=(p:Page,scope:string,label:string)=>p.eval(`(()=>{const n=[...document.querySelectorAll(${JSON.stringify(scope+' button')})].find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.disabled);if(!n)throw Error('no enabled button ${label}');n.click();return true;})()`);
 const status=(p:Page)=>text(p,'#status');
 const cookies=async(p:Page,url:string)=>(await p.call('Network.getCookies',{urls:[url]})).cookies as Array<{name:string;value:string;secure:boolean;httpOnly:boolean;sameSite?:string;path:string;expires:number;session:boolean;domain:string}>;
 const cookieShape=(c:Awaited<ReturnType<typeof cookies>>)=>c.map(({name,secure,httpOnly,sameSite,path:p,expires,session,domain})=>({name,secure,httpOnly,sameSite,path:p,domain,session,expiresInH:Math.round((expires*1000-Date.now())/360000)/10}));
 async function setClock(ms:number){L.clock.offset=ms;browserOffset=ms;for(const p of live)await p.clock().catch(()=>{});}
 async function scenario(id:string,layer:string,fn:()=>Promise<unknown>){try{const r=await fn();if(r!==undefined&&typeof r==='object'&&r&&'status' in (r as object))log(id,(r as {status:string}).status,layer,(r as {detail?:unknown}).detail);}catch(e){log(id,'FAIL',layer,{error:String((e as Error).stack??e).slice(0,1200)});}}
 const REAL='real Chrome + actual TLS (lab SPKI pin) + real cookie jar';
 // ---- Smoke ----
 const owner=await launch('owner');log('browser.launch','OBSERVED','process',{chrome:owner.b.version.Browser,args:owner.args.filter((a:string)=>!a.startsWith('--ignore-certificate-errors-spki-list')).concat(['--ignore-certificate-errors-spki-list=<lab leaf SPKI A,B>']),sandboxDisabled:owner.args.includes('--no-sandbox')});
 let op=await openPage(owner);
 await scenario('browser.https-load',REAL,async()=>{const err=await op.go(origin+'/');const info=await op.eval('({protocol:location.protocol,secure:window.isSecureContext,origin:location.origin,cookie:document.cookie})');const top=op.statuses.find((s:{url:string;status:number})=>s.url===origin+'/');return {status:!err&&top?.status===200&&(info as {secure:boolean}).secure?'PASS':'FAIL',detail:{err,info,top}};});
 await scenario('browser.wrong-certificate-rejected',REAL,async()=>{const err=await op.go(`https://${NAMES.a}:${portA+2}/`);return {status:/CERT|SSL/.test(err)?'EXPECTED-REFUSAL':'FAIL',detail:{errorText:err}};});
 await scenario('browser.unpinned-name-on-endpoint',REAL,async()=>{const err=await op.go(`https://${NAMES.b}:${portA}/`);const body=err?'':await op.eval('document.body?.innerText?.slice(0,80)??""');return {status:err?'EXPECTED-REFUSAL':'FAIL',detail:{errorText:err,body}};});
 // ---- Owner enrollment through the host-issued invitation ----
 const hostInvite=await L.identity.prepareRemoteInvitation(L.admin);
 await scenario('owner.enroll-pending-approve-signin',REAL+' + virtual authenticator',async()=>{
  op=await openPage(owner,true);await op.go(origin+'/#invite='+hostInvite.secret);
  const fragmentGone=await op.eval('location.hash===""');await waitFor(op,'!document.querySelector("#enroll").disabled');await click(op,'#enroll');
  await waitFor(op,visible('#readback')+'&&document.querySelector("#readback").textContent.length>0');const shown=await text(op,'#readback');
  const pending=L.identity.remoteMetadata(L.admin) as unknown as {credentials:Array<{id:string;state:string;readBack:string}>};const cred=pending.credentials.find(c=>c.state==='pending')!;
  const refusedBeforeApproval=await op.probe(`__h05probe.raw('GET','/context')`);
  await L.identity.approveRemoteCredential(L.admin,cred.id,cred.readBack);
  await click(op,'#login');await waitFor(op,visible('#content'));await op.saveCredentials();
  const jar=await cookies(op,origin);const js=await op.eval('document.cookie');
  const c=jar.find(x=>x.name==='__Host-zeroos_personal');
  const ok=fragmentGone&&!!shown?.startsWith(comparisonCode(cred.readBack)+' ·')&&!!c&&c.secure&&c.httpOnly&&c.sameSite==='Strict'&&c.path==='/'&&!c.session&&js==='';
  return {status:ok?'PASS':'FAIL',detail:{shown,expected:comparisonCode(cred.readBack),fragmentConsumed:fragmentGone,codeMatches:!!shown?.startsWith(comparisonCode(cred.readBack)+' ·'),beforeApproval:refusedBeforeApproval,cookie:cookieShape(jar),documentCookieEmpty:js===''}};
 });
 // ---- Remote/ordinary attempts at host-only setup. RB3 clean (r5): the host management setup route is removed, so that
 // setup step, its remote POST probe and its evidence are gone; the remaining refusals still hold. ----
 await scenario('host-setup.remote-attempt-refused',REAL,async()=>{
  const b=await op.probe(`__h05probe.raw('GET','/identity/private-connection')`) as {status:number;text:string};
  const c=await op.probe(`__h05probe.call('POST','/users/actions',{version:1,action:'configure',grantRevision:0})`) as {ok:boolean};
  return {status:b.status===403&&!c.ok?'EXPECTED-REFUSAL':'FAIL',detail:{remotePrivateConnectionGet:b,remoteUsersActionWithoutGrant:c}};
 });
 await fs.writeFile(path.join(g.evidence,'host-setup-views.json'),JSON.stringify({privateConnection:{before:L.setupViews.before,saved:L.setupViews.saved}},null,1));
 if(process.env.ZEROOS_H05_STAGE==='smoke')return;
 log('people.phone-management','BLOCKED','RB3',{reason:'the second Super flow was removed in RB3 r5; needs rebase onto Mac-granted Super'}); return; // RB3 (a): the phone people-management stages are BLOCKED until rebased onto a Mac-granted Super (post-RB3).
 // ===== Mac admin + A + B via the phone management UI (real HTTPS/cookies), approval only through the matching code =====
 const until=async(f:()=>boolean,ms=15000)=>{const end=Date.now()+ms;while(!f()){if(Date.now()>end)throw Error('until timed out');await delay(50);}};
 const press=(p:Page,label:string)=>clickText(p,'#users-management',label);
 const mgmtIdle=(p:Page)=>waitFor(p,'!!document.querySelector("#users-management")&&!document.querySelector("#users-management button").disabled');
 async function openManagement(p:Page){await waitFor(p,"document.documentElement.dataset.layout==='phone'");await click(p,'.menu-btn');await waitFor(p,"!document.querySelector('.navrow[data-screen=users]').hidden");await click(p,'.navrow[data-screen=users]');await waitFor(p,visible('#users-management'));await mgmtIdle(p);}
 const members:Record<string,{chrome:Chrome;page:Page;id:string;name:string}>={};
 await op.call('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
 await scenario('admin.people-management-visible-after-host-setup',REAL,async()=>{await click(op,'#reload');await waitFor(op,visible('#content'));await openManagement(op);await op.shot('phone-management-empty');return {status:'PASS'};});
 async function invite(name:string,key:string){
  await mgmtIdle(op);await op.eval(`(()=>{const i=document.querySelector('[aria-label="New person name"]');i.value=${JSON.stringify(name)};i.dispatchEvent(new Event('input',{bubbles:true}));})()`);await press(op,'Invite');
  await waitFor(op,"!!document.querySelector('.users-invitation a')&&!document.querySelector('#users-management button').disabled");
  const link=await op.eval("document.querySelector('.users-invitation a').href") as string;await op.shot(`phone-management-invited-${key}`);
  const id=(await op.eval(`[...document.querySelectorAll('#users-management article[data-person-id]')].find(a=>a.innerText.includes(${JSON.stringify(name)}))?.dataset.personId`)) as string;
  const chrome=await launch(key),page=await openPage(chrome);const err=await page.go(link);
  await waitFor(page,'!document.querySelector("#enroll").disabled');await click(page,'#enroll');await waitFor(page,visible('#readback')+'&&document.querySelector("#readback").textContent.length>0');
  const shown=(await text(page,'#readback'))!.split(' ·')[0];
  const premature=await page.probe(`__h05probe.raw('GET','/context')`);
  await press(op,'Refresh people');await waitFor(op,`document.querySelector('[data-person-id="${id}"]').innerText.includes('Approve matching code')`);await mgmtIdle(op);
  const rowCode=await op.eval(`document.querySelector('[data-person-id="${id}"]').innerText`) as string;await op.shot(`phone-management-pending-${key}`);
  await op.eval(`[...document.querySelectorAll('[data-person-id="${id}"] button')].find(b=>b.textContent.trim()==='Approve matching code').click()`);
  await waitFor(op,`!document.querySelector('[data-person-id="${id}"]').innerText.includes('Approve matching code')&&(document.querySelector('#users-management [role=status], #users-management p')?.textContent??'').length>=0`,20000);await mgmtIdle(op);
  await click(page,'#login');await waitFor(page,visible('#content'));await page.saveCredentials();
  await press(op,'Refresh people');await waitFor(op,`document.querySelector('[data-person-id="${id}"]').innerText.includes('Signed in')`);await op.shot(`phone-management-signed-in-${key}`);
  members[key]={chrome,page,id,name};
  return {status:!err&&rowCode.includes(shown)&&premature&&(premature as {status:number}).status===403?'PASS':'FAIL',detail:{account:id,linkOrigin:new URL(link).origin,fragmentOnly:new URL(link).search==='',codeShownOnRow:rowCode.includes(shown),beforeApproval:premature,cookie:cookieShape(await cookies(page,origin))}};
 }
 await scenario('people.invite-pending-approve-signin.A',REAL+' + virtual authenticator',()=>invite('Synthetic Alpha','alpha'));
 await scenario('people.invite-pending-approve-signin.B',REAL+' + virtual authenticator',()=>invite('Synthetic Beta','beta'));
 const A=members.alpha,B=members.beta;
 if(!A||!B)return;
 // ===== Own text / Projects isolation =====
 type Out={ok:boolean;data?:any;kind?:string;message?:string};
 const ids:Record<string,{project?:string;conversation?:string}>={};
 const read=async(p:Page)=>({projects:(await p.probe<Out>(`__h05probe.call('GET','/projects')`)).data as {revision:number;projects:Array<{id:string;name:string}>},texts:((await p.probe<Out>(`__h05probe.call('GET','/conversations?access=user')`)).data as {workspace:{revision:number;conversations:Array<{id:string;projectId?:string|null;title?:string}>}}).workspace});
 await scenario('isolation.own-text-projects',REAL+' (Personal UI create actions)',async()=>{
  for(const [k,p] of [['owner',op],['alpha',A.page],['beta',B.page]] as Array<[string,Page]>){
   await p.eval(`(()=>{const i=document.getElementById('project-name');i.value='Project ${k}';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);await click(p,'#create-project');
   await until(()=>false,0).catch(()=>{});let st=await read(p);const end=Date.now()+10000;while(!st.projects?.projects.some(x=>x.name==='Project '+k)&&Date.now()<end){await delay(150);st=await read(p);}
   const project=st.projects.projects.find(x=>x.name==='Project '+k)!.id;
   await waitFor(p,`[...document.querySelectorAll('#project-select option')].some(o=>o.value===${JSON.stringify(project)})`);
   await p.eval(`(()=>{const s=document.getElementById('project-select');s.value=${JSON.stringify(project)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`);await click(p,'#create-text');
   let t2=await read(p);const end2=Date.now()+10000;while(!t2.texts?.conversations.some(c=>c.projectId===project)&&Date.now()<end2){await delay(150);t2=await read(p);}
   ids[k]={project,conversation:t2.texts.conversations.find(c=>c.projectId===project)?.id};
  }
  const lists:Record<string,unknown>={};let isolated=true;
  for(const [k,p] of [['owner',op],['alpha',A.page],['beta',B.page]] as Array<[string,Page]>){
   const r=await read(p),pj=JSON.stringify(r.projects),cj=JSON.stringify(r.texts);lists[k]={projects:r.projects.projects.map(x=>x.name),texts:r.texts.conversations.length};
   for(const other of Object.keys(ids).filter(o=>o!==k)){if(pj.includes(ids[other].project!)||cj.includes(ids[other].conversation!))isolated=false;}
   if(!ids[k].conversation||!pj.includes(ids[k].project!)||!cj.includes(ids[k].conversation!))isolated=false;
  }
  await A.page.shot('phone-alpha-own-projects');
  return {status:isolated?'PASS':'FAIL',detail:{ids,lists}};
 });
 await scenario('isolation.same-id-negative-controls',REAL,async()=>{
  const aBefore=JSON.stringify(await read(A.page)),bState=await read(B.page);
  const rename=await B.page.probe<Out>(`__h05probe.call('PATCH','/projects/${ids.alpha.project}',{name:'Renamed by beta',expectedRevision:${bState.projects.revision}})`);
  const rows=(bState.texts.conversations as Array<Record<string,unknown>>).map(c=>c.id===ids.beta.conversation?{...c,id:ids.alpha.conversation}:c);
  const save=await B.page.probe<Out>(`__h05probe.call('POST','/conversations/save',${JSON.stringify({access:'user',conversations:rows,currentId:ids.alpha.conversation,expectedRevision:bState.texts.revision})})`);
  const aAfter=JSON.stringify(await read(A.page)),bAfter=await read(B.page);
  const aUnchanged=aBefore===aAfter;
  return {status:!rename.ok&&aUnchanged?'EXPECTED-REFUSAL':'FAIL',detail:{renameOtherProfilesProjectId:rename,saveUsingOtherProfilesConversationId:{ok:save.ok,refusal:save.ok?null:save.message},alphaUnchanged:aUnchanged,betaTextsAfter:bAfter.texts.conversations.map(c=>c.id===ids.alpha.conversation?'(same id as alpha, in beta partition only)':'own'),note:'IDs are per-partition; a same-ID write by beta can only ever touch beta\'s own partition.'}};
 });
 // ===== Cross-profile cookie and key: A's HttpOnly cookie copied into B's jar cannot act as A (B's key never matches A's proof) =====
 await scenario('isolation.cross-profile-cookie-and-key',REAL,async()=>{
  const aCookie=(await cookies(A.page,origin)).find(c=>c.name==='__Host-zeroos_personal')!;const aResume=await A.page.probe<{resume:{sessionId:string}}>('__h05probe.storage()');
  const bOwn=(await cookies(B.page,origin)).find(c=>c.name==='__Host-zeroos_personal')!;
  await B.page.call('Network.setCookie',{name:aCookie.name,value:aCookie.value,url:origin+'/',secure:true,httpOnly:true,sameSite:'Strict',path:'/',expires:aCookie.expires});
  const asA=await B.page.probe<Out>(`__h05probe.call('GET','/context',undefined,${JSON.stringify(aResume.resume.sessionId)})`);
  const asBWithACookie=await B.page.probe<Out>(`__h05probe.call('GET','/context')`);
  await B.page.call('Network.setCookie',{name:bOwn.name,value:bOwn.value,url:origin+'/',secure:true,httpOnly:true,sameSite:'Strict',path:'/',expires:bOwn.expires});
  const restored=await B.page.probe<Out>(`__h05probe.call('GET','/context')`);const aFine=await A.page.probe<Out>(`__h05probe.call('GET','/context')`);
  const otherOrigin=await cookies(op,originB);
  return {status:!asA.ok&&!asBWithACookie.ok&&restored.ok&&aFine.ok&&otherOrigin.length===0?'EXPECTED-REFUSAL':'FAIL',detail:{aSessionWithACookieButBKey:asA,bSessionWithACookie:asBWithACookie,bRestored:restored.ok,aUnaffected:aFine.ok,cookiesForOtherEndpoint:otherOrigin.length}};
 });
 await scenario('endpoint.cross-endpoint-refused',REAL,async()=>{
  const p=await openPage(owner);const err=await p.go(originB+'/');const top=p.statuses.find((s:{url:string})=>s.url===originB+'/');
  const st=await p.probe<{database:boolean;resume:unknown}>('__h05probe.storage()').catch(e=>({error:String(e)}));await p.close();
  return {status:!err&&top?.status===403?'EXPECTED-REFUSAL':'FAIL',detail:{errorText:err,status:top?.status,storageAtOtherOrigin:st,note:'h05-b is a valid TLS endpoint (own pinned leaf) proxied to the same listener; the guard refuses its Host/Origin.'}};
 });
 if(process.env.ZEROOS_H05_STAGE==='people')return;
 // ===== Passive polls do not extend; 60-minute idle; 12-hour absolute (synthetic clock shared by server and page) =====
 const P=PERSONAL_SESSION_POLICY as unknown as {idleMs:number;absoluteMs:number};
 async function relogin(p:Page){await p.go(origin+'/');await waitFor(p,`${visible('#login')}||${visible('#content')}`);for(let i=0;i<3&&!(await p.eval(visible('#content')));i++){await click(p,'#login');if(await waitFor(p,visible('#content'),6000).then(()=>true,()=>false)){if(i>0)loginPresses.push(i+1);break;}}await waitFor(p,visible('#content'));}
 const loginPresses:number[]=[];
 await scenario('session.passive-poll-and-idle',REAL+' + synthetic clock',async()=>{
  await relogin(A.page);const t0=L.clock.offset;
  await setClock(t0+50*60000);const passive=await A.page.probe<Out>(`__h05probe.call('GET','/context')`);
  await setClock(t0+61*60000);const afterIdle=await A.page.probe<Out>(`__h05probe.call('GET','/context')`);
  const raw=await A.page.probe<{status:number;text:string}>(`__h05probe.raw('GET','/context')`);const np=await openPage(B.chrome);await np.go(origin+'/');const never=await np.probe<{status:number;text:string}>(`__h05probe.raw('GET','/context',{})`);await np.close();
  await A.page.go(origin+'/');await waitFor(A.page,`${visible('#login')}||${visible('#signin')}`);const st=await status(A.page);
  return {status:passive.ok&&!afterIdle.ok&&raw.status===403&&raw.text===never.text?'PASS':'FAIL',detail:{policy:P,passiveAt50min:passive.ok,afterIdle61min:afterIdle,expiredBody:raw,unrelatedRefusalBody:never,sameGeneric403:raw.text===never.text,pageStatusAfterReopen:st}};
 });
 await scenario('session.absolute-12h',REAL+' + synthetic clock',async()=>{
  await relogin(A.page);const t0=L.clock.offset,steps:Array<[number,boolean]>=[];
  for(let m=50;m<=760;m+=50){await setClock(t0+m*60000);const r=await A.page.probe<Out>(`__h05probe.call('GET','/context?activity=user')`);steps.push([m,r.ok]);if(!r.ok)break;}
  const last=steps.at(-1)!,okUntil=steps.filter(s=>s[1]).at(-1)?.[0];
  return {status:!last[1]&&last[0]>=720&&okUntil===700?'PASS':'FAIL',detail:{absoluteMs:P.absoluteMs,activityEvery50min:steps,firstRefusedAtMin:last[0]}};
 });
 await setClock(L.clock.offset);
 // ===== Close/reopen (tab, and whole browser process on the same disposable profile) =====
 await scenario('session.close-reopen-tab',REAL,async()=>{
  await relogin(op);const before=await op.probe<{resume:{sessionId:string}}>('__h05probe.storage()');await op.close();
  op=await openPage(owner,true);await op.go(origin+'/');await waitFor(op,`${visible('#content')}||${visible('#login')}`);const resumed=await op.eval(visible('#content'));
  const after=await op.probe<{resume:{sessionId:string}|null}>('__h05probe.storage()');
  return {status:resumed&&after.resume?.sessionId===before.resume.sessionId?'PASS':'FAIL',detail:{resumedWithoutPasskey:resumed,sameSession:after.resume?.sessionId===before.resume.sessionId}};
 });
 await scenario('session.close-reopen-browser-process',REAL,async()=>{
  const sid=(await op.probe<{resume:{sessionId:string}}>('__h05probe.storage()')).resume.sessionId;await op.saveCredentials();
  live.delete(op);const creds=owner.credentials;const retired=await owner.close();browsers.splice(browsers.indexOf(owner),1);
  const again=await launch('owner');browsers.splice(browsers.indexOf(again),1,owner);Object.assign(owner,again,{credentials:creds});
  op=await openPage(owner,true);const jar=await cookies(op,origin);await op.go(origin+'/');await waitFor(op,`${visible('#content')}||${visible('#login')}`);
  const resumed=await op.eval(visible('#content')),after=await op.probe<{resume:{sessionId:string}|null}>('__h05probe.storage()');
  return {status:resumed&&after.resume?.sessionId===sid&&jar.some(c=>c.name==='__Host-zeroos_personal')?'PASS':'FAIL',detail:{retired,cookiePersistedOnDisk:cookieShape(jar),resumed,sameSession:after.resume?.sessionId===sid}};
 });
 // ===== BFCache: observe eligibility; any restore must stay truthful =====
 await scenario('session.bfcache',REAL,async()=>{
  const reasons:unknown[]=[];owner.b.on('Page.backForwardCacheNotUsed',(e:unknown,sid:string)=>{if(sid===op.sessionId)reasons.push(e);});
  await op.eval("sessionStorage.setItem('h05-doc',String(Math.random()));window.__h05doc=sessionStorage.getItem('h05-doc')");const docBefore=await op.eval('window.__h05doc');
  await op.go(`https://${NAMES.a}:${portA}/?bfcache-away`);const hist=await op.call('Page.getNavigationHistory',{});await op.call('Page.navigateToHistoryEntry',{entryId:hist.entries[hist.currentIndex-1].id});
  await delay(1500);await waitFor(op,'document.readyState==="complete"');const restored=await op.eval('window.__h05doc')===docBefore;
  await waitFor(op,`${visible('#content')}||${visible('#login')}`);
  return {status:'OBSERVED',detail:{restoredFromBFCache:restored,notUsedReasons:reasons,contentShownAfterBack:await op.eval(visible('#content')),note:'Personal responses carry Cache-Control: no-store; the page is revalidated rather than restored when Chrome declines BFCache.'}};
 });
 // ===== Delayed logout Set-Cookie arriving after a newer sign-in in the same jar =====
 await scenario('session.delayed-logout-after-new-signin',REAL+' + harness response delay',async()=>{
  await relogin(op);const tab1=op,oldSid=(await tab1.probe<{resume:{sessionId:string}}>('__h05probe.storage()')).resume.sessionId;
  const gate=lab.latch();let seen!:()=>void;const arrived=new Promise<void>(r=>seen=r);L.holds.logout={hold:gate.hold,seen};
  await click(tab1,'#logout');await arrived;
  const tab2=await openPage(owner,true);await tab2.go(origin+'/');await waitFor(tab2,`${visible('#login')}||${visible('#content')}`);const showedContentWhileOldRevoked=await tab2.eval(visible('#content'));
  let signInWhileLogoutPending:unknown='not-needed',released=false;
  if(!showedContentWhileOldRevoked){const attempts:unknown[]=[];let got=false;for(let i=0;i<3&&!got;i++){const before=await status(tab2);await click(tab2,'#login');got=await waitFor(tab2,visible('#content'),5000).then(()=>true,()=>false);attempts.push({click:i+1,statusBefore:before,statusAfter:await status(tab2),content:got});}signInWhileLogoutPending={completed:got,attempts};
   if(!got){released=true;gate.release();await waitFor(tab2,`${visible('#content')}||!document.querySelector('#login').disabled`,15000);if(!(await tab2.eval(visible('#content')))){await click(tab2,'#login');}await waitFor(tab2,visible('#content'));}}
  const newSid=(await tab2.probe<{resume:{sessionId:string}}>('__h05probe.storage()')).resume.sessionId;const before=(await cookies(tab2,origin)).find(c=>c.name==='__Host-zeroos_personal')?.value;
  if(!released)gate.release();await waitFor(tab1,`(document.querySelector('#status')?.textContent??'').length>0&&!${visible('#content')}`).catch(()=>{});await delay(500);
  const after=(await cookies(tab2,origin)).find(c=>c.name==='__Host-zeroos_personal')?.value;
  const newCtx=await tab2.probe<Out>(`__h05probe.call('GET','/context')`);
  await tab2.go(origin+'/');await waitFor(tab2,`${visible('#content')}||${visible('#login')}`);const tab2Content=await tab2.eval(visible('#content')),tab2Status=await status(tab2);
  const tab1Status=await status(tab1);op=tab2;
  const truthful=tab2Content===newCtx.ok;
  return {status:truthful?(released?'OBSERVED':'PASS'):'FAIL',detail:{lateLogoutReleasedBeforeNewSignIn:released,signInWhileLogoutPending,oldSessionDiffers:oldSid!==newSid,tab2ShowedContentWhileOldLogoutPending:showedContentWhileOldRevoked,cookieBeforeRelease:!!before,cookieAfterLateLogout:after===undefined?'cleared':after===before?'kept':'changed',newSessionUsableAfterLateLogout:newCtx.ok,newSessionRefusal:newCtx.ok?null:newCtx.message,tab2ContentAfterReload:tab2Content,tab2Status,tab1Status,note:'The late Max-Age=0 for the single __Host- cookie name applies to the shared jar; UI truthfulness is what is asserted.'}};
 });
 if(!(await op.eval(visible('#content'))))await relogin(op).catch(e=>log('session.relogin-after-delayed-logout','FAIL',REAL,{error:String(e)}));
 // ===== Stop vs disconnect vs unknown delivery; no automatic resend =====
 const lastSel=(cls:string)=>`[...document.querySelectorAll('.${cls}')].at(-1)`;
 async function ensureSignedIn(p:Page){await p.go(origin+'/');await waitFor(p,`${visible('#content')}||${visible('#login')}`);if(!(await p.eval(visible('#content'))))await relogin(p);await waitFor(p,visible('#content'));await delay(800);}
 async function openConversation(p:Page){const n=await p.eval("document.querySelectorAll('.reply-draft').length") as number;await click(p,'#create-text');try{await waitFor(p,`document.querySelectorAll('.reply-draft').length>${n}&&!${lastSel('reply-draft')}.disabled`);}catch(e){throw Error(`${(e as Error).message} drafts-before=${n} status=${JSON.stringify(await p.eval("document.getElementById('status')?.textContent"))} content-hidden=${await p.eval("document.getElementById('content')?.hidden")} url=${await p.eval('location.href')} owner=${p.owner}`);}}
 async function send(p:Page,msg:string){await p.eval(`(()=>{const t=${lastSel('reply-draft')};t.value=${JSON.stringify(msg)};t.dispatchEvent(new Event('input',{bubbles:true}));const b=${lastSel('reply-send')};if(b.disabled)throw Error('send disabled');b.click();})()`);}
 await scenario('reply.stop',REAL+' + scripted provider',async()=>{
  await ensureSignedIn(A.page);await openConversation(A.page);const n=provider.calls.length;provider.script('held');await send(A.page,'Synthetic stop probe');
  await until(()=>provider.calls.length===n+1);await waitFor(A.page,`(()=>{const b=${lastSel('reply-stop')};return !!b&&!b.hidden&&!b.disabled;})()`);await A.page.eval(`${lastSel('reply-stop')}.click()`);
  await waitFor(A.page,`(document.querySelector('#status')?.textContent??'').includes('Stopped')||document.body.innerText.includes('Stopped. Your saved messages are kept.')`);await until(()=>provider.calls[n].outcome!=='running');
  await delay(500);return {status:provider.calls[n].outcome==='aborted'&&provider.calls.length===n+1?'PASS':'FAIL',detail:{providerOutcome:provider.calls[n].outcome,providerCalls:provider.calls.length-n,shown:await A.page.eval("document.body.innerText.includes('Stopped. Your saved messages are kept.')")}};
 });
 await scenario('reply.disconnect-no-resend',REAL+' + scripted provider',async()=>{
  await ensureSignedIn(A.page);await openConversation(A.page);const n=provider.calls.length;provider.script('held');await send(A.page,'Synthetic disconnect probe');await until(()=>provider.calls.length===n+1);
  await A.page.close();await until(()=>provider.calls[n].outcome!=='running',10000).catch(()=>{});
  A.page=await openPage(A.chrome);await A.page.go(origin+'/');await waitFor(A.page,visible('#content'));await delay(1500);
  return {status:provider.calls[n].outcome==='aborted'&&provider.calls.length===n+1?'PASS':'FAIL',detail:{providerOutcome:provider.calls[n].outcome,providerCallsAfterReopen:provider.calls.length-n}};
 });
 await scenario('reply.unknown-delivery-no-resend',REAL+' + scripted provider + CDP Fetch response-stage connection reset (fault injection after the server answered; not TLS/cookie interception)',async()=>{
  await ensureSignedIn(A.page);await openConversation(A.page);const pg=A.page;let armed=true,failed=0;
  A.chrome.b.on('Fetch.requestPaused',(e:any,sid:string)=>{if(sid!==pg.sessionId)return;if(armed&&e.request.method==='POST'&&new URL(e.request.url).pathname==='/chat'){armed=false;failed++;void pg.call('Fetch.failRequest',{requestId:e.requestId,errorReason:'ConnectionReset'}).catch(()=>{});}else void pg.call('Fetch.continueRequest',{requestId:e.requestId}).catch(()=>{});});
  await pg.call('Fetch.enable',{patterns:[{urlPattern:'*/chat',requestStage:'Response'}]});
  const n=provider.calls.length;provider.script('held');await send(pg,'Synthetic unknown-delivery probe');await until(()=>provider.calls.length===n+1);provider.releaseAll();
  await until(()=>provider.calls[n].outcome!=='running',10000).catch(()=>{});
  const uncertainText='The reply was not confirmed. Refresh saved history before sending again.';
  const shown=await waitFor(pg,`document.body.innerText.includes(${JSON.stringify(uncertainText)})`,10000).then(()=>true,()=>false);
  await pg.shot('phone-unknown-delivery');await pg.call('Fetch.disable').catch(()=>{});armed=false;
  await delay(3000);const callsAfterWait=provider.calls.length-n;
  return {status:shown&&failed===1&&provider.calls[n].outcome==='completed'&&callsAfterWait===1?'PASS':'FAIL',detail:{serverSideOutcome:provider.calls[n].outcome,responsesReset:failed,uncertainShown:shown,providerCallsAfter3s:callsAfterWait,note:'The server completed and saved the reply; the response was lost in transit. The page must say the reply was not confirmed and must not resend.'}};
 });
 // ===== Background job is session-bound: revoking A's sessions while a reply is held =====
 await scenario('reply.revoke-cancels-held-job',REAL+' + scripted provider',async()=>{
  await ensureSignedIn(A.page);
  await openConversation(A.page);const n=provider.calls.length;provider.script('held');await send(A.page,'Synthetic revoke probe');await until(()=>provider.calls.length===n+1);
  await press(op,'Refresh people');await mgmtIdle(op);await op.eval(`[...document.querySelectorAll('[data-person-id="${A.id}"] button')].find(b=>b.textContent.trim()==='Revoke sessions').click()`);await mgmtIdle(op);
  const cancelledByRevoke=await until(()=>provider.calls[n].outcome!=='running',5000).then(()=>true,()=>false);const outcomeAfterRevoke=provider.calls[n].outcome;
  if(!cancelledByRevoke)provider.releaseAll();await until(()=>provider.calls[n].outcome!=='running',10000).catch(()=>{});await delay(1500);
  const ctx=await A.page.probe<Out>(`__h05probe.call('GET','/context')`);
  await relogin(A.page);const ws=await A.page.probe<Out>(`__h05probe.call('GET','/conversations?access=user')`);
  const conv=(ws.data?.workspace?.conversations??[]).find((c:any)=>JSON.stringify(c).includes('Synthetic revoke probe'));const saved=!!conv&&conv.messages.some((m:any)=>m.role==='assistant');
  const status=!ctx.ok&&!saved?(cancelledByRevoke?'PASS':'OBSERVED'):'FAIL';
  return {status,detail:{providerCancelledWithin5sOfRevoke:cancelledByRevoke,outcomeAfterRevoke,finalProviderOutcome:provider.calls[n].outcome,aContextAfterRevoke:ctx,assistantReplySavedAfterRevoke:saved,userTurnFound:!!conv,readOk:ws.ok,note:cancelledByRevoke?'Revoke aborted the provider call.':'Revoke did not abort the provider call; the result was refused at publish (session-bound), so nothing was saved.'}};
 });
 // ===== Target block (B) and revoke =====
 log('ux.relogin-after-server-side-end','OBSERVED','real Chrome + actual TLS',{extraPressesNeeded:loginPresses,note:'After the server ended a remembered session (revoke/logout elsewhere), a Sign in press first runs recovery of the stale remembered sign-in (status: Access was not accepted. Sign in again.) instead of starting a passkey sign-in; extraPressesNeeded lists the press on which sign-in finally succeeded for each affected relogin.'});
 await scenario('people.block-B',REAL,async()=>{
  await press(op,'Refresh people');await mgmtIdle(op);await op.eval(`[...document.querySelectorAll('[data-person-id="${B.id}"] button')].find(b=>b.textContent.trim()==='Block').click()`);
  await waitFor(op,`document.querySelector('[data-person-id="${B.id}"]').innerText.toLowerCase().includes('blocked')`);await mgmtIdle(op);await op.shot('phone-management-blocked-B');
  const ctx=await B.page.probe<Out>(`__h05probe.call('GET','/context')`);await B.page.go(origin+'/');await waitFor(B.page,`${visible('#login')}||${visible('#content')}`);
  const content=await B.page.eval(visible('#content'));let relogin:unknown='not-attempted';if(!content){await click(B.page,'#login');await delay(2500);relogin={content:await B.page.eval(visible('#content')),status:await status(B.page)};}
  const ownerOk=(await op.probe<Out>(`__h05probe.call('GET','/context')`)).ok;
  return {status:!ctx.ok&&!content&&!(relogin as {content:boolean}).content&&ownerOk?'PASS':'FAIL',detail:{bContext:ctx,bContentAfterReload:content,bSignInAttempt:relogin,ownerUnaffected:ownerOk}};
 });
 // ===== Certificate renewal compatibility (D04-4): same name, same CA, new serial; and key rotation =====
 // ===== Certificate renewal compatibility (D04-4): same-key renewal keeps the browser's narrow SPKI pin and passes the product's re-read probe pin; a re-keyed leaf needs a re-pin =====
 await scenario('tls.renewal-compatibility',REAL+' + actual TLS',async()=>{
  const same=await lab.renewLeaf(pki,NAMES.a,true),rekey=await lab.renewLeaf(pki,NAMES.a,false),port=portA+3,out:Record<string,unknown>={};
  for(const [label,c] of [['same-key',same],['new-key',rekey]] as const){
   const srv=https.createServer({cert:c.cert+pki.ca,key:c.key},(_q,s)=>{s.writeHead(200,{'content-type':'text/plain'});s.end('RENEWED '+label);});await new Promise<void>(r=>srv.listen(port,'127.0.0.1',()=>r()));
   try{const tlsCheck=await lab.verifyTls(port,NAMES.a,pki.ca,NAMES.a);const p=await openPage(owner);const err=await p.go(`https://${NAMES.a}:${port}/`);const body=err?'':await p.eval('document.body.innerText');await p.close();
    out[label]={fingerprintChanged:c.fingerprint256!==pki.fingerprintA,spkiUnchanged:c.spki===pki.spkiA,independentTls:{authorized:tlsCheck.authorized,error:tlsCheck.error},chromeError:err,chromeBody:body};}
   finally{await new Promise<void>(r=>{srv.close(()=>r());srv.closeAllConnections();});}
  }
  const s=out['same-key'] as {spkiUnchanged:boolean;chromeError:string;independentTls:{authorized:boolean}},k=out['new-key'] as {spkiUnchanged:boolean;chromeError:string;independentTls:{authorized:boolean}};
  return {status:s.spkiUnchanged&&!s.chromeError&&s.independentTls.authorized&&!k.spkiUnchanged&&/CERT|SSL/.test(k.chromeError)&&k.independentTls.authorized?'PASS':'FAIL',detail:{...out,note:'Independent TLS (CA anchor + hostname) accepts both renewals; the lab browser pin is SPKI-scoped, so only a same-key renewal is transparent to it. Product probe pin behaviour is unit-tested (connection05Certificate.test.ts).'}};
 });
 await op.shot('phone-final-owner');
});
