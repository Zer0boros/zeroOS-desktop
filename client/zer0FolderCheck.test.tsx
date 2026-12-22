import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {readFileSync} from 'node:fs';
import {renderToStaticMarkup} from 'react-dom/server';
import {fixture,envelope,view,type Call} from './zer0aGates.fixture';
import {createReviewGates} from '../src/zer0/gates/reviewGates';
import {ReviewGatesContext} from '../src/zer0/gates/reviewGates';
import {ReviewPanel} from '../src/zer0/gates/ReviewPanel';

/** B20 (BE 8ca6c01): "Check my folder" after an Apply whose outcome is unknown. */
const DIGEST='a1'.repeat(32);
type Mod=Record<string,unknown>;
const copyMod=async()=>(await import('../src/zer0/gates/folderCheckCopy').catch(()=>({}))) as Mod;
const C=async()=>((await copyMod()).FOLDER_CHECK_COPY??{}) as Record<string,unknown>&{more:(n:number)=>string};
const result=(state:string,patch:Record<string,unknown>={})=>({version:1,state,files:[{path:'app/index.html',change:'modify',folder:'approved'},{path:'app/new.js',change:'create',folder:'approved'},{path:'app/old.css',change:'delete',folder:'approved'}],filesOmitted:0,applied:3,notApplied:0,other:0,outside:{checked:true,paths:[],pathsOmitted:0},taskId:'task_a',candidateDigest:DIGEST,...patch});
const isCheck=(c:Call)=>c.path==='/coding/build/folder-check';
/** An unknown Apply (the merge POST is lost), then folder checks answered by `answer`. */
async function unknownApply(answer:(n:number)=>Promise<Response>|Response=()=>envelope(result('applied-confirmed'))){
 let n=0;
 const f=await fixture(()=>'review',async call=>{if(call.path==='/coding/tasks/merge')return envelope('gateway lost at /Users/x/secret',503);if(isCheck(call))return answer(n++);});
 f.state.task={...f.state.task,bindingDigest:DIGEST};await f.build.refresh();
 await f.showAll();await f.gates.flow.approve();f.gates.flow.requestApply();await f.gates.flow.confirm();
 assert.deepEqual(f.gates.flow.primary(3,1),{kind:'unconfirmed',gate:'merge'});
 const html=()=>renderToStaticMarkup(<ReviewGatesContext.Provider value={f.gates}><ReviewPanel build={f.build} state={f.build.getSnapshot()}/></ReviewGatesContext.Provider>);
 const folder=(f.gates as unknown as {folder:{check:(id:string,d:string)=>Promise<void>;entry:(id:string,d:string)=>{phase:string}}}).folder;
 return {...f,html,folder,checks:()=>f.calls.filter(isCheck)};
}
const settle=async()=>{for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));};

test('client: GET /coding/build/folder-check?id=&candidateDigest= (no body, no other params)',async()=>{
 const {BuildClient}=await import('../src/zer0/api/buildClient');const seen:{url:string;method:string;body:unknown}[]=[];
 const c=new BuildClient((async(input:unknown,init?:RequestInit)=>{seen.push({url:String(input),method:init?.method??'GET',body:init?.body});return envelope(result('not-applied'));}) as typeof fetch);
 const fc=(c as unknown as {folderCheck?:(id:string,d:string)=>Promise<unknown>}).folderCheck;assert.equal(typeof fc,'function','BuildClient.folderCheck');
 await fc!.call(c,'task_a','a'.repeat(64));
 assert.equal(seen.length,1);assert.match(seen[0].url,new RegExp(`/coding/build/folder-check\\?id=task_a&candidateDigest=${'a'.repeat(64)}$`));assert.equal(seen[0].method,'GET');assert.equal(seen[0].body,undefined);
});

test('unknown Apply: Apply unconfirmed with no Apply button, a Check my folder button, and the check NEVER runs by itself',async()=>{
 const T=await C();const f=await unknownApply();try{
  const html=f.html();assert.match(html,/Apply not confirmed/);assert.doesNotMatch(html,/>Apply \d files?</);assert.doesNotMatch(html,/>Apply</);
  assert.ok(T.check,'copy');assert.ok(html.includes(`>${T.check}</button>`),'Check my folder button');
  await f.build.refresh();await settle();f.html();await f.build.refresh();await settle();
  assert.equal(f.checks().length,0,'product ruling: never auto-run (render, reads and polls send nothing)');
  assert.equal(f.folder.entry('task_a',DIGEST).phase,'idle');
 }finally{f.build.dispose();}
});

test('press: one request per press, no overlap, the button is disabled while it runs',async()=>{
 const T=await C();let release:(()=>void)|null=null;
 const f=await unknownApply(()=>new Promise<Response>(r=>{release=()=>r(envelope(result('applied-confirmed')));}));try{
  const first=f.folder.check('task_a',DIGEST);await settle();
  assert.equal(f.checks().length,1);assert.equal(f.folder.entry('task_a',DIGEST).phase,'checking');
  const html=f.html();assert.match(html,new RegExp(`<button[^>]*disabled=""[^>]*aria-busy="true"[^>]*>${String(T.checking).replace('…','.')}</button>`),'disabled while running');
  await f.folder.check('task_a',DIGEST);await f.folder.check('task_a',DIGEST);assert.equal(f.checks().length,1,'no overlap: presses while running send nothing');
  release!();await first;assert.equal(f.folder.entry('task_a',DIGEST).phase,'done');
  assert.ok(f.html().includes(String(T.appliedConfirmed)));
  await f.folder.check('task_a',DIGEST);assert.equal(f.checks().length,2,'a later press is one new request');
  const panel=readFileSync(new URL('../src/zer0/gates/ReviewPanel.tsx',import.meta.url),'utf8');
  assert.match(panel,/onClick=\{\(\)=>void flow\.check\(task\.id,digest\)\}/,'the button is the only caller');
  assert.equal((panel.match(/\.check\(/g)??[]).length,1,'one call site, inside onClick');
  for(const file of ['../src/zer0/gates/reviewGates.ts','../src/zer0/gates/reviewFlow.ts','../src/zer0/state/buildController.ts','../src/zer0/ZER0Shell.tsx'])assert.doesNotMatch(readFileSync(new URL(file,import.meta.url),'utf8'),/folder\??\.check\(|checkFolder\(task|\.checkFolder\(/,`never auto-run from ${file}`);
 }finally{f.build.dispose();}
});

test('results: the four states map to their labels; partly-applied lists each file; changed-outside lists other and outside paths',async()=>{
 const T=await C();
 const cases:[string,Record<string,unknown>,string][]=[
  ['applied-confirmed',{},String(T.appliedConfirmed)],
  ['not-applied',{files:[{path:'app/index.html',change:'modify',folder:'base'}],applied:0,notApplied:1},String(T.notApplied)],
  ['partly-applied',{files:[{path:'app/index.html',change:'modify',folder:'approved'},{path:'app/new.js',change:'create',folder:'base'}],applied:1,notApplied:1},String(T.partlyApplied)],
  ['changed-outside',{files:[{path:'app/index.html',change:'modify',folder:'other',reason:'content'}],applied:0,other:1,outside:{checked:true,paths:['README.md'],pathsOmitted:2}},String(T.changedOutside)],
 ];
 for(const [state,patch,label] of cases){const f=await unknownApply(()=>envelope(result(state,patch)));try{
  await f.folder.check('task_a',DIGEST);const html=f.html();assert.ok(label&&html.includes(label),state);
  for(const [other,,l] of cases)if(other!==state)assert.ok(!html.includes(l),`${state} shows only its own label`);
  if(state==='partly-applied'){assert.match(html,new RegExp(`app/index\\.html</code> · ${T.fileApplied}`));assert.match(html,new RegExp(`app/new\\.js</code> · ${T.fileNotApplied}`));}
  if(state==='changed-outside'){assert.match(html,new RegExp(`app/index\\.html</code> · ${T.fileOther}`));assert.ok(html.includes(String(T.outsideChanged)));assert.match(html,/<code>README\.md<\/code>/);assert.ok(html.includes(T.more(2)));}
  assert.doesNotMatch(html,/>Apply \d files?</,'no result offers Apply again (BE: a new Apply needs a fresh draft and review)');
  assert.deepEqual(f.gates.flow.primary(3,1),{kind:'unconfirmed',gate:'merge'},'nothing is unlocked');
  assert.equal(f.posts().filter(c=>c.path==='/coding/tasks/merge').length,1);
 }finally{f.build.dispose();}}
});

test('outside not checked: the reason is shown muted as a fixed line, never the server text',async()=>{
 const T=await C();const R=T.outsideNotChecked as Record<string,string>;
 const reasons:[string,string][]=[['The folder is on a different version than the task base; only the changed files were compared.',R?.headMoved],['The rest of the folder could not be compared; only the changed files were compared.',R?.rest],['/Users/x/secret raw failure',R?.generic]];
 for(const [server,fixed] of reasons){const f=await unknownApply(()=>envelope(result('applied-confirmed',{outside:{checked:false,paths:[],pathsOmitted:0,reason:server}})));try{
  await f.folder.check('task_a',DIGEST);const html=f.html();
  assert.ok(fixed&&html.includes(`<p class="zer0-review-note zer0-muted">${fixed.replace(/’/g,'’')}</p>`),'muted fixed reason');assert.ok(!html.includes(server),'never the server string');
 }finally{f.build.dispose();}}
 const f=await unknownApply();try{await f.folder.check('task_a',DIGEST);const html=f.html();const start=html.indexOf('class="zer0-folder-check"');const end=html.indexOf('class="zer0-review-scroll"');const check=start>=0?html.slice(start,end>start?end:undefined):html;assert.doesNotMatch(check,/zer0-muted/,'checked: no reason line');}finally{f.build.dispose();}
});

test('failure: any failure is one fixed line with no server text, and the button works again',async()=>{
 const T=await C();
 const answers:((n:number)=>Promise<Response>|Response)[]=[
  ()=>envelope('Folder check identity is stale; reload the task. /Users/x/secret',409),
  ()=>envelope('Coding store unavailable ENOENT',503),
  ()=>{throw new TypeError('socket hang up /Users/x/secret');},
  ()=>envelope({version:2,state:'applied-confirmed'}),
  ()=>envelope(result('applied-confirmed',{version:2})),
  ()=>envelope(result('applied-confirmed',{taskId:'task_b'})),
  ()=>envelope(result('applied-confirmed',{candidateDigest:'e'.repeat(64)})),
  ()=>envelope(result('weird-state')),
 ];
 for(const answer of answers){const f=await unknownApply(answer);try{
  await f.folder.check('task_a',DIGEST);const html=f.html();
  assert.equal(f.folder.entry('task_a',DIGEST).phase,'failed');assert.ok(html.includes(`<p role="alert">${String(T.failed).replace(/'/g,'&#x27;')}</p>`),'one fixed line');
  assert.doesNotMatch(html,/secret|ENOENT|stale|socket|store/);assert.equal((html.match(/role="alert"/g)??[]).length,1);
  assert.ok(html.includes(`>${T.check}</button>`)&&!/disabled=""[^>]*>Check my folder/.test(html),'press again is possible');
 }finally{f.build.dispose();}}
});

test('scope: only after an unknown Apply (not after an unknown Approve), and only with the bound draft version',async()=>{
 const T=await C();
 const f=await fixture(()=>'review',call=>{if(call.path==='/coding/tasks/review')return envelope('lost',503);});try{
  f.state.task={...f.state.task,bindingDigest:DIGEST};await f.build.refresh();
  await f.showAll();await f.gates.flow.approve();assert.deepEqual(f.gates.flow.primary(3,1),{kind:'unconfirmed',gate:'approve'});
  const html=renderToStaticMarkup(<ReviewGatesContext.Provider value={f.gates}><ReviewPanel build={f.build} state={f.build.getSnapshot()}/></ReviewGatesContext.Provider>);
  assert.ok(T.check);assert.ok(!html.includes(String(T.check)),'no check after an unknown Approve');
 }finally{f.build.dispose();}
});

test('copy r2 (Design ACCEPT): final strings pinned, no DRAFT markers, plain words, the failure line in the Admin form',async()=>{
 const T=await C();const src=readFileSync(new URL('../src/zer0/gates/folderCheckCopy.ts',import.meta.url),'utf8');
 const FINAL={check:'Check my folder',checking:'Checking your folder…',checkHelp:'Compares your folder with the approved changes. It doesn’t change anything.',
  appliedConfirmed:'Applied. Your folder has all the approved changes.',notApplied:'Not applied. Your folder has none of the approved changes.',
  partlyApplied:'Partly applied. Only some of the approved changes are in your folder.',changedOutside:'Your folder was changed outside this task.',
  fileApplied:'applied',fileNotApplied:'not applied',fileOther:'changed outside this task',fileUnchecked:"couldn't be checked",filesLabel:'Files in this draft',outsideChanged:'Other files that changed',
  failed:"Folder check isn't working. Contact your Admin."};
 for(const [k,v] of Object.entries(FINAL))assert.equal(T[k],v,k);
 assert.equal(T.more(4),'and 4 more');
 assert.deepEqual(T.outsideNotChecked,{headMoved:'Your folder is on a different version, so only the files in this draft were checked.',rest:'The rest of your folder couldn’t be compared, so only the files in this draft were checked.',generic:'Only the files in this draft were checked.'});
 assert.doesNotMatch(src,/DRAFT/,'Design accepted: no DRAFT markers');
 for(const line of src.split('\n').filter(l=>/^\s+\w+:\s*['"(]/.test(l)))assert.match(line,/\/\/ FINAL/,`marked FINAL: ${line.trim().slice(0,40)}`);
 assert.equal((await import('../src/zer0/gates/gatesCopy')).GATES_COPY.unconfirmedTitle,'Apply not confirmed','title kept (no rename)');
 const all=JSON.stringify(T)+T.more(3);
 assert.doesNotMatch(all,/\bMac\b|macOS|device|iPhone|Owner|Studio|zeroos\.app|Finder/i);
});

const esc=(t:string)=>t.replace(/'/g,'&#x27;');
const RAW=/symlink|not-a-file|too-large|unreadable|future-kind|>content</;
test('r2 per-file reasons: content → changed outside; symlink/not-a-file/too-large/unreadable and any unknown reason → couldn’t be checked; no server text',async()=>{
 const T=await C();
 const files=[{path:'a/content.txt',change:'modify',folder:'other',reason:'content'},{path:'a/l1.txt',change:'modify',folder:'other',reason:'symlink'},{path:'a/l2.txt',change:'create',folder:'other',reason:'not-a-file'},
  {path:'a/l3.txt',change:'modify',folder:'other',reason:'too-large'},{path:'a/l4.txt',change:'delete',folder:'other',reason:'unreadable'},{path:'a/l5.txt',change:'modify',folder:'other',reason:'future-kind'},{path:'a/l6.txt',change:'modify',folder:'other'},
  {path:'a/ok.txt',change:'modify',folder:'approved'},{path:'a/base.txt',change:'modify',folder:'base'}];
 const f=await unknownApply(()=>envelope(result('changed-outside',{files,applied:1,notApplied:1,other:7})));try{
  await f.folder.check('task_a',DIGEST);const html=f.html();
  const label=(p:string)=>{const m=html.match(new RegExp(`${p.replace('.','\\.')}</code> · ([^<]*)<`));return m?.[1];};
  assert.equal(label('a/content.txt'),T.fileOther);
  for(const p of ['a/l1.txt','a/l2.txt','a/l3.txt','a/l4.txt','a/l5.txt','a/l6.txt'])assert.equal(label(p),esc(String(T.fileUnchecked)),`${p}: couldn't be checked (fail honest)`);
  assert.equal(label('a/ok.txt'),T.fileApplied);assert.equal(label('a/base.txt'),T.fileNotApplied);
  assert.doesNotMatch(html,RAW,'no server reason text');assert.ok(!html.includes(String(T.changedOutside)),'CR 3: unchecked files: the summary is not the changed-outside line');
  assert.equal(html.match(/<div role="status"><p><strong>([^<]*)<\/strong>/)?.[1],'Apply not confirmed');
 }finally{f.build.dispose();}
});
test('r2 summary guard: when any file couldn’t be checked the summary never says Applied; it shows Apply not confirmed (and lists the files)',async()=>{
 const T=await C();const TITLE='Apply not confirmed';
 const cases:[string,unknown[]][]=[
  ['applied-confirmed',[{path:'a/ok.txt',change:'modify',folder:'approved'},{path:'a/l1.txt',change:'modify',folder:'approved',reason:'symlink'}]],
  ['applied-confirmed',[{path:'a/ok.txt',change:'modify',folder:'approved'},{path:'a/l5.txt',change:'modify',folder:'approved',reason:'future-kind'}]],
  ['applied-confirmed',[{path:'a/ok.txt',change:'modify',folder:'approved'},{path:'a/l6.txt',change:'modify',folder:'other'}]],
  ['partly-applied',[{path:'a/ok.txt',change:'modify',folder:'approved'},{path:'a/l3.txt',change:'modify',folder:'base',reason:'too-large'}]],
  ['not-applied',[{path:'a/base.txt',change:'modify',folder:'base'},{path:'a/l4.txt',change:'modify',folder:'base',reason:'unreadable'}]],
  ['changed-outside',[{path:'a/ok.txt',change:'modify',folder:'approved'},{path:'a/l1.txt',change:'modify',folder:'other',reason:'symlink'}]],
  ['changed-outside',[{path:'a/c.txt',change:'modify',folder:'other',reason:'content'},{path:'a/l6.txt',change:'modify',folder:'other'}]],
 ];
 for(const [state,files] of cases){const f=await unknownApply(()=>envelope(result(state,{files})));try{
  await f.folder.check('task_a',DIGEST);const html=f.html();const summary=html.match(/<div role="status"><p><strong>([^<]*)<\/strong>/)?.[1];
  assert.equal(summary,TITLE,`${state} with an unchecked file: Apply not confirmed`);assert.doesNotMatch(String(summary).replace(TITLE,''),/./);assert.doesNotMatch(String(summary),/applied/i,'never Applied');
  for(const l of [T.appliedConfirmed,T.partlyApplied,T.notApplied,T.changedOutside])assert.ok(!html.includes(String(l)),`${state}: never ${l}`);
  assert.ok(html.includes(`</code> · ${esc(String(T.fileUnchecked))}<`),'the unchecked file is listed');assert.doesNotMatch(html,RAW);
 }finally{f.build.dispose();}}
 const ok=await unknownApply(()=>envelope(result('applied-confirmed')));try{await ok.folder.check('task_a',DIGEST);const html=ok.html();assert.ok(html.includes(String(T.appliedConfirmed)),'all checked: Applied line stays');assert.ok(!html.includes(`<strong>${TITLE}</strong></p><ul`));}finally{ok.build.dispose();}
 const bad=await unknownApply(()=>envelope(result('applied-confirmed',{files:[{path:'a/x.txt',change:'modify',folder:'approved',reason:7}]})));try{await bad.folder.check('task_a',DIGEST);assert.equal(bad.folder.entry('task_a',DIGEST).phase,'failed','a non-text reason is a malformed reply');}finally{bad.build.dispose();}
});

/** BE (B20 r2 steering): after a reload the offer is keyed on the task view only: status applying|failed, a bound 64-hex digest, no live Apply run. */
async function reloaded(patch:Record<string,unknown>,answer:(n:number)=>Promise<Response>|Response=()=>envelope(result('not-applied',{files:[{path:'app/index.html',change:'modify',folder:'base'}],applied:0,notApplied:1}))){
 let n=0;const f=await fixture(()=>'review',async call=>{if(isCheck(call))return answer(n++);});
 f.state.task=view('task_a',{bindingDigest:DIGEST,...patch} as never);await f.build.refresh();
 const gates=createReviewGates(f.build);gates.panelAvailable=()=>true;// a fresh shell: no in-memory unknown-Apply entry
 const html=()=>renderToStaticMarkup(<ReviewGatesContext.Provider value={gates}><ReviewPanel build={f.build} state={f.build.getSnapshot()}/></ReviewGatesContext.Provider>);
 const folder=(gates as unknown as {folder:{check:(id:string,d:string)=>Promise<void>;entry:(id:string,d:string)=>{phase:string}}}).folder;
 return {...f,gates,html,folder,checks:()=>f.calls.filter(isCheck)};
}
test('reload: an applying task (no live run, bound digest) offers Check my folder; press only; the result shows',async()=>{
 const T=await C();const f=await reloaded({status:'applying',active:false});try{
  assert.equal(f.gates.flow.primary(3,1).kind,'read-only','no Apply button after reload');
  let html=f.html();assert.ok(html.includes(`>${T.check}</button>`),'offered after reload in applying');assert.doesNotMatch(html,/>Apply \d files?</);
  await f.build.refresh();await settle();f.html();assert.equal(f.checks().length,0,'never auto-run after reload');
  await f.folder.check('task_a',DIGEST);html=f.html();assert.equal(f.checks().length,1);assert.ok(html.includes(String(T.notApplied)));
  assert.equal(f.posts().length,0,'nothing is posted; nothing unlocks');
 }finally{f.build.dispose();}
});
test('reload: a failed task (no live run, bound digest) offers Check my folder',async()=>{
 const T=await C();const f=await reloaded({status:'failed',active:false});try{assert.ok(f.html().includes(`>${T.check}</button>`));}finally{f.build.dispose();}
});
test('reload: a live Apply run hides it; other statuses hide it',async()=>{
 const T=await C();
 for(const status of ['applying','failed']){const f=await reloaded({status,active:true});try{assert.ok(!f.html().includes(String(T.check)),`${status} with a live run: hidden`);}finally{f.build.dispose();}}
 for(const status of ['review_ready','approved','merged','discarded','cancelled','generating','testing','preparing']){const f=await reloaded({status,active:false});try{assert.ok(!f.html().includes(String(T.check)),`${status}: hidden`);}finally{f.build.dispose();}}
});
test('a bad or missing digest hides it (after reload and on the in-memory unknown-Apply path)',async()=>{
 const T=await C();
 for(const d of [null,undefined,'','d1d1d1d1d1d1d1d1','A1'.repeat(32),'a1'.repeat(32)+'0','g'.repeat(64),' '+'a1'.repeat(32)]){
  const f=await reloaded({status:'applying',active:false,bindingDigest:d});try{assert.ok(!f.html().includes(String(T.check)),`digest ${JSON.stringify(d)}: hidden`);}finally{f.build.dispose();}}
 const f=await fixture(()=>'review',call=>{if(call.path==='/coding/tasks/merge')return envelope('lost',503);});try{
  await f.showAll();await f.gates.flow.approve();f.gates.flow.requestApply();await f.gates.flow.confirm();assert.deepEqual(f.gates.flow.primary(3,1),{kind:'unconfirmed',gate:'merge'});
  const html=renderToStaticMarkup(<ReviewGatesContext.Provider value={f.gates}><ReviewPanel build={f.build} state={f.build.getSnapshot()}/></ReviewGatesContext.Provider>);
  assert.match(html,/Apply not confirmed/);assert.ok(!html.includes(String(T.check)),'in-memory path with a non-64-hex digest: hidden');
 }finally{f.build.dispose();}
});
test('R-SIMPLECOPY: every BE refusal (409/400/403/404) shows only the fixed line; the server texts are never shown',async()=>{
 const T=await C();
 const refusals:[number,string][]=[[409,'Apply is still running for this task; check the folder after it ends.'],[409,'Folder check is only for an Apply whose outcome is unknown.'],[409,'This task has no reviewed candidate to compare with.'],
  [400,'Folder check requires the reviewed candidate digest.'],[409,'Folder check identity is stale; reload the task.'],[409,'Folder check unavailable; nothing was changed.'],[409,'The project folder is missing or was moved; nothing was checked.'],
  [409,'The project folder is not the same folder any more; nothing was checked.'],[403,'Folder check requires the Apply permission for this project.'],[404,'Coding task not found.']];
 for(const [status,text] of refusals){const f=await reloaded({status:'applying',active:false},()=>envelope(text,status));try{
  await f.folder.check('task_a',DIGEST);const html=f.html();
  assert.ok(html.includes(`<p role="alert">${esc(String(T.failed))}</p>`),`${status}: the fixed line`);assert.ok(!html.includes(esc(text))&&!html.includes(text),`${status}: never "${text}"`);
  assert.doesNotMatch(html,/still running|outcome is unknown|reviewed candidate|stale|nothing was|permission|not found/i);
 }finally{f.build.dispose();}}
});

test('CR: other + content alone keeps the changed-outside summary and label; no next-step buttons on any result',async()=>{
 const T=await C();const f=await unknownApply(()=>envelope(result('changed-outside',{files:[{path:'a/c.txt',change:'modify',folder:'other',reason:'content'},{path:'a/ok.txt',change:'modify',folder:'approved'}],applied:1,other:1})));try{
  await f.folder.check('task_a',DIGEST);const html=f.html();
  assert.equal(html.match(/<div role="status"><p><strong>([^<]*)<\/strong>/)?.[1],T.changedOutside);assert.match(html,new RegExp(`a/c\\.txt</code> · ${T.fileOther}<`));
  const result=html.slice(html.indexOf('<div role="status"><p><strong>'));assert.doesNotMatch(result,/<button/,'Coordinator: plain copy only, no next-step buttons');
 }finally{f.build.dispose();}
});
test('post-reload keying lives in ONE predicate (applyUnresolved when present; status fallback when absent)',async()=>{
 const m=await import('../src/zer0/gates/folderCheck') as Record<string,unknown>;const pred=m.folderCheckAfterReload as (t:unknown)=>boolean;
 const d='a1'.repeat(32);
 // Flag missing (older servers): previous status keying.
 assert.equal(pred({status:'applying',active:false,bindingDigest:d}),true,'missing flag + applying');assert.equal(pred({status:'failed',active:false,bindingDigest:d}),true,'missing flag + failed');
 assert.equal(pred({status:'applying',active:true,bindingDigest:d}),false);assert.equal(pred({status:'approved',active:false,bindingDigest:d}),false);assert.equal(pred({status:'failed',active:false,bindingDigest:'x'}),false);assert.equal(pred(null),false);
 // Flag present: prefer it; still require applying|failed + digest + !active.
 assert.equal(pred({status:'applying',active:false,bindingDigest:d,applyUnresolved:true}),true,'flag true + applying');
 assert.equal(pred({status:'failed',active:false,bindingDigest:d,applyUnresolved:true}),true,'flag true + failed');
 assert.equal(pred({status:'applying',active:false,bindingDigest:d,applyUnresolved:false}),false,'flag false hides even in applying');
 assert.equal(pred({status:'failed',active:false,bindingDigest:d,applyUnresolved:false}),false,'flag false hides even in failed');
 // undo-incomplete alone: BE sets the flag but the route refuses it — status gate keeps the button hidden.
 assert.equal(pred({status:'merged',active:false,bindingDigest:d,applyUnresolved:true,undo:{state:'undo-incomplete'}}),false,'undo-incomplete alone never shows');
 assert.equal(pred({status:'merged',active:false,bindingDigest:d,applyUnresolved:true}),false,'flag true + merged: status gate');
 assert.equal(pred({status:'review_ready',active:false,bindingDigest:d,applyUnresolved:true}),false);
 assert.equal(pred({status:'applying',active:true,bindingDigest:d,applyUnresolved:true}),false,'live run hides even with the flag');
 const panel=readFileSync(new URL('../src/zer0/gates/ReviewPanel.tsx',import.meta.url),'utf8');const fn=panel.slice(panel.indexOf('function FolderCheck('));
 assert.equal((panel.match(/folderCheckAfterReload\(/g)??[]).length,1,'one call site');assert.doesNotMatch(fn.slice(0,fn.indexOf('\n}\n')),/\.status\b|'applying'|applyUnresolved/,'no status/flag keying inside the block');
});
test('applyUnresolved on the task view: flag true shows after reload; flag false hides; missing falls back; undo-incomplete never shows',async()=>{
 const T=await C();const d=DIGEST;
 {const f=await reloaded({status:'applying',active:false,applyUnresolved:true});try{assert.ok(f.html().includes(`>${T.check}</button>`),'flag true + applying');}finally{f.build.dispose();}}
 {const f=await reloaded({status:'failed',active:false,applyUnresolved:true});try{assert.ok(f.html().includes(`>${T.check}</button>`),'flag true + failed');}finally{f.build.dispose();}}
 {const f=await reloaded({status:'applying',active:false,applyUnresolved:false});try{assert.ok(!f.html().includes(String(T.check)),'flag false + applying: hidden');}finally{f.build.dispose();}}
 {const f=await reloaded({status:'failed',active:false});try{assert.ok(f.html().includes(`>${T.check}</button>`),'flag missing + failed: fallback');}finally{f.build.dispose();}}
 // undo-incomplete: flag true, status not applying|failed (merged is typical after Apply).
 {const f=await reloaded({status:'merged',active:false,applyUnresolved:true,undo:{state:'undo-incomplete'}});try{assert.ok(!f.html().includes(String(T.check)),'undo-incomplete alone: never');}finally{f.build.dispose();}}
 {const f=await reloaded({status:'merged',active:false,applyUnresolved:true});try{assert.ok(!f.html().includes(String(T.check)),'flag true + merged: never');}finally{f.build.dispose();}}
});
