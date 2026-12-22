/** RB3 L2 (M3): B1 shared design source, phone role sidebar, approval wait and phone copy. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {SHELL_NAV,SHELL_GROUP_LABELS,SHELL_WIDE_QUERY,mayUse,navFor} from '../src/zer0/design/shellNav.ts';
import {APPROVED_LINE,CONTINUE_LABEL,CONTINUE_LINE,DECLINED_LINE,EXPIRED_LINE,WAITING_BODY,WAITING_TITLE,WAIT_POLL_MS,approvalStatusOf,checkApproval,continueAfterApproval,enrollmentStatus,startApprovalWait,type ApprovalStatus} from '../personal/ui/approvalWait.ts';
import {PHONE_POWER_MOCK,placeAllowed,roleOf} from '../personal/ui/phoneShell.ts';
const src=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const places=(r:'user'|'super')=>navFor(r).map(i=>i.place);

test('rb3 B1 shellNav: a User gets Chat, History and Projects; a Super adds people, telemetry and settings',()=>{
 assert.deepEqual(places('user'),['chat','history','projects']);
 assert.deepEqual(places('super'),['chat','history','projects','users','telemetry','settings']);
 assert.deepEqual(places('nobody' as never),places('user'),'unknown role: closed default');
 for(const p of ['users','telemetry','settings'] as const){assert.equal(mayUse('user',p),false,p);assert.equal(mayUse('super',p),true,p);}
 assert.equal(SHELL_NAV.map(i=>i.label).join('|'),'Chat|History & Search|Projects|Users & Access|System status|Settings');
 assert.ok(Object.isFrozen(SHELL_NAV)&&SHELL_NAV.every(Object.isFrozen));
 assert.deepEqual(SHELL_GROUP_LABELS,{work:'Workspace',admin:'This Mac'});
 assert.doesNotMatch(src('src/zer0/design/shellNav.ts'),/^\s*import /m,'import-free (allow-listed in the phone bundle)');
});

test('rb3 B1 role on the phone comes only from the verified Super flag (delta3 (d): never from owner-personal or management)',()=>{
 assert.equal(roleOf(null),'user');
 assert.equal(roleOf({principal:'owner-personal',label:'P',sessionId:'s_x',repliesAvailable:true} as never),'user');
 assert.equal(roleOf({principal:'owner-personal',label:'P',sessionId:'s_x',repliesAvailable:true,management:{version:1,grantRevision:1,actions:['users.list']}} as never),'user');
 assert.equal(roleOf({principal:'person_'+'a'.repeat(32),label:'P',sessionId:'s_x',repliesAvailable:true,super:true} as never),'super');
});

test('rb3 M3 placeAllowed = role AND feature; the phone power MOCK is marked; no role-fields MOCK is left',()=>{
 const base={principal:'owner-personal',label:'P',sessionId:'s_x',repliesAvailable:true};
 const sup={...base,super:true,management:{version:1,grantRevision:1,actions:['users.list']}};
 assert.deepEqual(['chat','history','projects','users','telemetry','settings'].filter(p=>placeAllowed(null,p as never)),['chat','history','projects'],'no context: User with defaults');
 assert.deepEqual(['chat','history','projects','users','telemetry','settings'].filter(p=>placeAllowed({...sup,features:{chat:false,projects:false,library:true,memory:true,imagine:true}} as never,p as never)),['users','telemetry','settings']);
 assert.deepEqual(['chat','history','projects','users'].filter(p=>placeAllowed({...base,features:{chat:true,projects:false,library:false,memory:false,imagine:false}} as never,p as never)),['chat','history']);
 assert.match(PHONE_POWER_MOCK,/send nothing/);
 const shell=src('personal/ui/phoneShell.ts');
 assert.match(shell,/MOCK\(rb3\)[^\n]*POST \/power/);
 assert.doesNotMatch(shell,/PHONE_ROLE_FIELDS_MOCK|does not carry `features`|DISABLED_MODES|NOT_ON_PHONE/);
 assert.doesNotMatch(shell,/fetch\(|\/power\/(restart|shutdown)['"`]/,'the phone shell never calls power');
});

test('the retained ZER0 and fallback shell tokens agree, and ordinary Personal uses the actual zeroOS shell',()=>{
 const shell=src('src/zer0/design/shell.css'),mac=src('src/zer0/styles.css'),build=src('scripts/build-personal.mjs');
 assert.match(mac,/@import "\.\/design\/shell\.css";/);
 for(const v of ['--zs-topbar-h','--zs-font','--zs-brand-size','--zs-row-h','--zs-row-pad','--zs-row-radius'])assert.match(mac,new RegExp('var\\('+v+'\\)'),v);
 assert.match(src('src/main.tsx'),/import "\.\/styles\.css"/);
 assert.match(build,/input:path\.join\(root,'personal\/shared\.css'\)/);
 assert.match(src('personal/shared.css'),/^@import "\.\.\/src\/styles\.css";/);
 for(const page of ['src/components/zeroos/AppShell.tsx','personal/ui/sharedPresentation.tsx']){
  assert.match(src(page),/import \{[^}]*DesktopSidebar[^}]*\} from ['"][^'"]*presentation\/Shell['"]/);
  assert.match(src(page),/<DesktopSidebar[ >]/);
 }
 const navW=/--zs-nav-w:\s*([0-9]+px)/.exec(shell)?.[1],macW=/--zer0-nav-width:\s*([0-9]+px)/.exec(mac)?.[1];
 assert.ok(navW&&macW);assert.equal(macW,navW,'--zer0-nav-width must equal --zs-nav-w');
 const wide=/--zs-wide:\s*([0-9]+px)/.exec(shell)?.[1];assert.equal(SHELL_WIDE_QUERY,`(min-width: ${wide})`);
 assert.doesNotMatch(shell.replace(/\/\*[\s\S]*?\*\//g,''),/^\s*[^:\s-][^{]*\{/m,'only custom properties in :root, no selectors that restyle the Mac');
});

function timers(){let fn:(()=>void)|null=null,cleared=0;return {t:{setInterval(f:()=>void){fn=f;return 1;},clearInterval(){cleared++;fn=null;}},fire(){fn?.();},get cleared(){return cleared;},get on(){return fn!==null;}};}
const flush=()=>new Promise(r=>setTimeout(r,0));
test('rb3 approval wait: auto-continues on approved; ends on the server\'s declined and expired; past the review time it keeps asking (delta5 M-2, Helper2 FINAL: the server decides); one check at a time',async()=>{
 for(const want of ['approved','declined','expired'] as const){
  const T=timers(),ends:string[]=[];let n=0,now=0;
  startApprovalWait({credentialId:'c1',timers:T.t,now:()=>now,onEnd:s=>ends.push(s),check:async()=>(++n<2?'pending':want) as ApprovalStatus});
  await flush();assert.deepEqual(ends,[]);now=WAIT_POLL_MS;T.fire();await flush();
  assert.deepEqual(ends,[want]);assert.equal(T.on,false,'timer cleared');T.fire();await flush();assert.deepEqual(ends,[want],'ends once');
 }
 const T=timers(),ends:string[]=[],stills:string[]=[];let now=1000,polls=0;
 const w=startApprovalWait({credentialId:'c',timers:T.t,onEnd:s=>ends.push(s),onStill:s=>stills.push(s.reason),check:async()=>{polls++;return 'pending';},now:()=>now});
 await flush();now=2001;T.fire();await flush();assert.equal(polls,1,'not before the 5 s poll');now=1000+WAIT_POLL_MS;T.fire();await flush();
 assert.deepEqual(ends,[],'X C-6: no local expiry ends the wait');assert.deepEqual(stills,['pending','pending'],'pending stays pending');assert.equal(polls,2,'automatic checks continue');
 assert.equal(await w.checkNow(),true,'Check again still asks');assert.equal(polls,3);assert.deepEqual(ends,[]);w();
 const S=timers();let calls=0,release:(v:ApprovalStatus)=>void=()=>{},sn=0;
 const stop=startApprovalWait({credentialId:'c',timers:S.t,now:()=>sn,onEnd:()=>{},check:()=>{calls++;return new Promise<ApprovalStatus>(r=>{release=r;});}});
 S.fire();S.fire();assert.equal(calls,1,'no overlapping checks');release('pending');await flush();sn=WAIT_POLL_MS;S.fire();assert.equal(calls,2);
 stop();assert.equal(S.on,false);
 const U=timers(),u:string[]=[];startApprovalWait({credentialId:'c',timers:U.t,onEnd:s=>u.push(s),check:async()=>{throw new Error('net');}});await flush();U.fire();await flush();assert.deepEqual(u,[],'a failed check keeps waiting');
});

test('rb3 M3 enrollmentStatus: without a prover it sends nothing and the outcome is unknown (never a verdict); status maps exactly (Helper2 FINAL data.status)',async()=>{
 const g=globalThis as {fetch?:unknown};const saved=g.fetch;let fetched=0;g.fetch=()=>{fetched++;throw new Error('no network');};
 try{assert.deepEqual(await enrollmentStatus('c1'),{status:'unknown',reason:'unavailable'});assert.deepEqual(await checkApproval('c1'),{status:'unknown',reason:'unavailable'});}finally{g.fetch=saved;}
 for(const [v,want] of [[{status:'pending',checkedAt:'2026-10-31T00:00:00.000Z'},'pending'],[{status:'approved',checkedAt:'x'},'approved'],[{status:'declined'},'declined'],[{status:'expired'},'expired'],[{status:'removed'},'unknown'],[{status:'waiting'},'unknown'],[{state:'approved'},'unknown'],[{status:'APPROVED'},'unknown'],[{},'unknown'],[null,'unknown'],['approved','unknown'],[['approved'],'unknown']] as const)assert.equal(approvalStatusOf(v),want,JSON.stringify(v));
 assert.equal(fetched,0);
 assert.doesNotMatch(src('personal/ui/approvalWait.ts'),/MOCK/,'delta5: the MOCK transport is gone');
});

test('rb3 phone copy: index.html carries the wait copy verbatim (no Use passkey help since delta3 (b)); main.ts wires the lines',()=>{
 const html=src('personal/index.html'),main=src('personal/main.ts');
 assert.ok(html.includes(`>${WAITING_TITLE}<`),'waiting title');
 assert.ok(html.includes(`id="approval-help">${WAITING_BODY}<`),'waiting body');
 assert.equal(html.includes('passkey-help'),false,'delta3 (b): no pre-approval Use passkey explanation');
 assert.match(main,/startApprovalWait\(/);for(const k of ['APPROVED_LINE','DECLINED_LINE','EXPIRED_LINE'])assert.match(main,new RegExp(k));
 assert.match(main,/if\(status==='approved'\)\{[^\n]*message\(APPROVED_LINE\);void continueAfterApproval\(\{signIn:async\(\)=>\{await login\(\);return verified;\}/,'RB3 M3 approved: passkey sign-in starts on its own');
 assert.match(main,/showContinue:\(\)=>\{if\(verified\)return;message\(CONTINUE_LINE\);if\(!resumeButton\)\{element\('login'\)\.focus\(\);return;\}resumeButton\.hidden=false;controls\(\);resumeButton\.focus\(\);\}/,'fallback: one-tap Continue');
 assert.match(main,/const resumeButton=document\.getElementById\('continue'\) as HTMLButtonElement\|null;/);
 assert.match(main,/\nif\(resumeButton\)resumeButton\.onclick=\(\)=>\{resumeButton\.hidden=true;void login\(\);\};/);
 assert.match(main,/element\('login'\)\.onclick=\(\)=>\{void login\(\);\};/);
 assert.ok(html.includes(`<button id="continue" hidden>${CONTINUE_LABEL}</button>`),'Continue is hidden until needed');
 for(const l of [APPROVED_LINE,CONTINUE_LINE,DECLINED_LINE,EXPIRED_LINE])assert.doesNotMatch(l,/Owner|Choose Use passkey/);
});

test('rb3 M3 continueAfterApproval: signs in by itself; a refused or failed passkey prompt shows the one-tap Continue',async()=>{
 const run=async(signIn:()=>Promise<boolean>)=>{let shown=0,calls=0;await continueAfterApproval({signIn:async()=>{calls++;return signIn();},showContinue:()=>{shown++;}});return {shown,calls};};
 assert.deepEqual(await run(async()=>true),{shown:0,calls:1},'signed in: no Continue');
 assert.deepEqual(await run(async()=>false),{shown:1,calls:1},'not signed in (browser wanted a tap): Continue');
 assert.deepEqual(await run(async()=>{const e=new Error('x');e.name='NotAllowedError';throw e;}),{shown:1,calls:1},'thrown: Continue, never retried by itself');
});

test('rb3 phone product copy: no "Owner", no "coming later", no "preview" wording',()=>{
 const strip=(s:string)=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/^\s*\/\/.*$/gm,'').replace(/\/\/[^'"`\n]*$/gm,'').replace(/<!--[\s\S]*?-->/g,'');
 const quoted=(s:string)=>(strip(s).match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g)??[]).join('\n');
 for(const f of ['personal/main.ts','personal/ui/approvalWait.ts','personal/ui/phoneShell.ts','personal/ui/capabilityView.ts','personal/ui/accessViews.ts']){
  const q=quoted(src(f)).replace(/owner-personal/g,'').replace(/'Owner decision \w+;[^'\n]*'/g,''); // evidence notes are not shown
  assert.doesNotMatch(q,/\bOwner\b/,f);assert.doesNotMatch(q,/coming later/i,f);assert.doesNotMatch(q,/in this preview/i,f);
 }
 const html=strip(src('personal/index.html')).replace(/<[^>]+>/g,' ');
 assert.doesNotMatch(html,/\bOwner\b|coming later/i);
});

test('RB3 M3 sharedKnowledge module: exact label, exact-true flag only, import-free', async () => {
 const m = await import('../personal/ui/sharedKnowledge');
 assert.equal(m.SHARED_KNOWLEDGE_LABEL, 'Answered using shared knowledge');
 for (const [v, want] of [[{ sharedKnowledge: true }, true], [{ sharedKnowledge: 'true' }, false], [{ sharedKnowledge: 1 }, false], [{}, false], [null, false], [[true], false], [true, false]] as const) assert.equal(m.sharedKnowledgeOf(v), want, JSON.stringify(v));
 assert.equal(m.turnUsedSharedKnowledge({ role: 'assistant', sharedKnowledge: true }), true);
 assert.equal(m.turnUsedSharedKnowledge({ role: 'user', sharedKnowledge: true }), false);
 const src = (await import('node:fs')).readFileSync(new URL('../personal/ui/sharedKnowledge.ts', import.meta.url), 'utf8');
 assert.doesNotMatch(src, /^\s*import\s/m, 'import-free');
});
