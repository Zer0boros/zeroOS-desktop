import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {readFileSync} from 'node:fs';
import {renderToStaticMarkup} from 'react-dom/server';
import {fixture,envelope,type Call} from './zer0aGates.fixture';
import {ReviewPrimary,UndoConfirm,ResultUndo} from '../src/zer0/gates/ReviewPanel';
import {ReviewGatesContext} from '../src/zer0/gates/reviewGates';
import {UNDO_COPY} from '../src/zer0/gates/undoCopy';
import {undoConfirmKey,undoFocusTarget,UndoApplyFlow} from '../src/zer0/gates/undoApply';
import {UNDO_STALE,UNDO_ERROR} from '../src/zer0/state/buildController';
import {BuildReviewDialog} from '../src/zer0/build/BuildWorkspace';
import {REVIEW_PANEL_ACTIONS} from '../src/zer0/ZER0Shell';

const DIGEST='d1d1d1d1d1d1d1d1';
const undoPosts=(f:{posts:()=>Call[]})=>f.posts().filter(c=>c.path==='/coding/tasks/undo-apply');
async function applied(script:(call:Call)=>Promise<Response|void>|Response|void=()=>{}){
 const f=await fixture(()=>'review',async call=>{if(call.path==='/coding/tasks/undo-apply'){const r=await script(call);return r??envelope({id:'task_a'});}});
 f.state.task={...f.state.task,status:'merged'};await f.build.refresh();return f;
}
const panel=(f:Awaited<ReturnType<typeof applied>>)=>renderToStaticMarkup(<ReviewPrimary control={{kind:'applied',filesUnconfirmed:false}} gates={f.gates} build={f.build} folder="todo-app" seen fileCount={3}/>);
/** The status row's buttons, in order, with their classes. */
const buttons=(html:string)=>[...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map(m=>({text:m[2],cls:/class="([^"]*)"/.exec(m[1])?.[1]??'',disabled:/ disabled=""/.test(m[1]),focus:/data-default-focus/.test(m[1])}));

test('ordinary Coding results and Review omit Undo even when the applied version is eligible',async()=>{
 const f=await fixture(()=>'review');try{
  for(const status of ['review_ready','approved'] as const){
   f.state.task={...f.state.task,status};await f.build.refresh();
   assert.deepEqual(f.gates.undo.control(),{kind:'none'},status);
   f.gates.undo.request();assert.deepEqual(f.gates.undo.control(),{kind:'none'});
   f.build.prepareAction('undo');assert.equal(f.build.getSnapshot().review,null,`${status}: the controller refuses to prepare an Undo`);
  }
  f.state.task={...f.state.task,status:'merged',active:true};await f.build.refresh();
  assert.deepEqual(f.gates.undo.control(),{kind:'none'},'a running task has no Undo');
  f.state.task={...f.state.task,status:'merged',active:false};await f.build.refresh();
  assert.deepEqual(f.gates.undo.control(),{kind:'undo',enabled:true});
  const html=renderToStaticMarkup(<ReviewPrimary control={{kind:'applied',filesUnconfirmed:false}} gates={f.gates} build={f.build} folder="todo-app" seen fileCount={3}/>);
  assert.match(html,/>Applied</);
  assert.deepEqual(buttons(html).map(b=>b.text),['Show in Finder']);
  assert.doesNotMatch(card(f),/<button\b/,'the applied result offers no Undo action');
  assert.equal(undoPosts(f).length,0);
 }finally{f.build.dispose();}
});

test('pressing Undo opens one in-place confirm and sends nothing; Cancel sends nothing',async()=>{
 const f=await applied();try{
  f.gates.undo.request();assert.deepEqual(f.gates.undo.control(),{kind:'confirm'});
  const html=panel(f);assert.match(html,/<strong>Undo this Apply in todo-app\?<\/strong> Files go back to how they were before it\. If the folder has changed since, nothing is undone\.<\/p>/);
  const b=buttons(html).filter(x=>['Cancel','Undo'].includes(x.text));
  assert.deepEqual(b.map(x=>x.text),['Cancel','Undo'],'Cancel then Undo');assert.equal(b[0].cls,'','Cancel is secondary');assert.equal(b[1].cls,'zer0-principal zer0-danger','Undo is primary/danger');
  assert.ok(b[0].focus&&!b[1].focus,'default focus is Cancel');assert.ok(!buttons(html).some(x=>x.text==='Undo Apply'),'the trigger hides while the confirm is open');
  assert.equal(undoPosts(f).length,0,'opening the confirm sends nothing');
  f.gates.undo.cancel();assert.deepEqual(f.gates.undo.control(),{kind:'undo',enabled:true});
  await f.gates.undo.confirm();assert.equal(undoPosts(f).length,0,'confirm without an open confirm sends nothing');
 }finally{f.build.dispose();}
});

test('Apply then Undo: exactly one undo-apply with the applied digest and confirm:true, then Apply undone with no Undo button',async()=>{
 let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
 const f=await fixture(()=>'review',async call=>{if(call.path==='/coding/tasks/undo-apply'){await gate;return envelope({id:'task_a'});}});try{
  const native=globalThis.confirm;(globalThis as {confirm?:unknown}).confirm=()=>assert.fail('no native confirmation step');
  try{
   await f.showAll();await f.gates.flow.approve();f.gates.flow.requestApply();await f.gates.flow.confirm();
   assert.equal(f.gates.flow.primary(3,1).kind,'applied');assert.deepEqual(f.gates.undo.control(),{kind:'undo',enabled:true});
   f.gates.undo.request();const done=f.gates.undo.confirm();await new Promise(r=>setTimeout(r,5));
   assert.deepEqual(f.gates.undo.control(),{kind:'busy'});const busy=buttons(panel(f));
   assert.deepEqual(busy.filter(x=>x.text==='Undoing…').map(x=>x.disabled),[true],'Undoing… is disabled');assert.ok(!busy.some(x=>x.text==='Cancel'),'Cancel is hidden while it runs');
   f.gates.undo.request();await f.gates.undo.confirm();
   release();await done;
  }finally{(globalThis as {confirm?:unknown}).confirm=native;}
  assert.deepEqual(undoPosts(f).map(c=>c.body),[{id:'task_a',candidateDigest:DIGEST,confirm:true}],'one explicit Undo, exact digest');
  assert.deepEqual(f.posts().map(c=>c.path),['/coding/tasks/review','/coding/tasks/merge','/coding/tasks/undo-apply']);
  assert.deepEqual(f.gates.undo.control(),{kind:'undone'});
  const html=panel(f);assert.match(html,/<p role="status">Apply undone<\/p>/,'Apply undone replaces ✓ Applied');assert.doesNotMatch(html,/✓|>Applied</);
  assert.doesNotMatch(html,/Wrote|zer0-review-note/,'CR L-5: the applied summary goes too; only Apply undone shows');
  assert.doesNotMatch(renderToStaticMarkup(<ReviewPrimary control={{kind:'applied',filesUnconfirmed:true}} gates={f.gates} build={f.build} folder="todo-app" seen fileCount={3}/>),/zer0-review-note/,'CR L-5: and the files-unconfirmed note');
  assert.deepEqual(buttons(html).map(x=>x.text),['Show in Finder'],'the Undo button hides');
  f.gates.undo.request();await f.gates.undo.confirm();assert.equal(undoPosts(f).length,1,'never resent');
 }finally{f.build.dispose();}
});

const ADMIN="Undo isn't working. Contact your Admin.";
const UNKNOWN='Undo may not have finished. Check todo-app before trying again.';
/** CR MED-1: every server refusal shows only the fixed line; no server text in the panel or the build error. */
async function refusal(status:number,text:string,leaks:string[]){
 const f=await applied(()=>envelope(text,status));try{
  f.gates.undo.request();await f.gates.undo.confirm();
  assert.deepEqual(f.gates.undo.control(),{kind:'undo',enabled:true,refused:true},String(status));
  const html=panel(f);assert.match(html,/role="alert">Undo isn&#x27;t working\. Contact your Admin\.</);
  assert.ok(!html.includes(text.split('\n')[0]));for(const word of leaks)assert.ok(!html.includes(word)&&!String(f.build.getSnapshot().error).includes(word),`server text "${word}" leaks (${status})`);
  assert.equal(f.build.getSnapshot().error,ADMIN,'the build error is the fixed line too, never server text');assert.equal(f.build.getSnapshot().uncertain,null);
  assert.equal(undoPosts(f).length,1);await f.build.refresh();assert.equal(undoPosts(f).length,1,'nothing retries by itself');
  f.gates.undo.request();assert.deepEqual(f.gates.undo.control(),{kind:'confirm'});await f.gates.undo.confirm();assert.equal(undoPosts(f).length,2,'only the second explicit press sends again');
 }finally{f.build.dispose();}
}
test('CR MED-1: a definite 409 refusal shows one fixed line, no server text, and is never resent',()=>refusal(409,'Folder drift at /synthetic/Projects/todo-app/app/x.js (code: UNDO_DRIFT); nothing was changed.\nsecond line',['drift','synthetic','UNDO_DRIFT','code','second line','nothing was changed']));
test('CR MED-1: 403 permission refusal shows the fixed line, not the permission reason',()=>refusal(403,'No active project approval exists for this operation.',['approval','operation','active project']));
test('CR MED-1: 409 already-undone shows the fixed line, not the server sentence',()=>refusal(409,'This Apply was already undone; Undo is not repeated.',['already','repeated','was already undone']));
test('CR MED-1 (choice): a server "stale" refusal is a server refusal too: the fixed line, not the client stale line',()=>refusal(409,'Undo identity is stale or missing; nothing was changed.',['identity','stale','missing','This Apply has changed']));

test('unknown Undo outcome: Undo not confirmed, the button never returns, nothing is resent',async()=>{
 const f=await applied(()=>envelope('gateway lost',503));try{
  f.gates.undo.request();await f.gates.undo.confirm();
  assert.deepEqual(f.gates.undo.control(),{kind:'unconfirmed'});
  assert.equal(f.build.getSnapshot().error,UNKNOWN,'CR LOW-1: build error and panel say the same unknown line');assert.notEqual(f.build.getSnapshot().error,ADMIN);
  f.gates.undo.request();await f.gates.undo.confirm();await f.build.refresh();
  assert.equal(undoPosts(f).length,1,'never resent');assert.deepEqual(f.gates.undo.control(),{kind:'unconfirmed'});
  const html=panel(f);assert.match(html,/Undo may not have finished\. Check todo-app before trying again\./);
  assert.deepEqual(buttons(html).map(x=>x.text),['Show in Finder'],'no Undo button while the outcome is unknown');
 }finally{f.build.dispose();}
});

test('Undo stays with its own project and applied digest: a change before the confirmed click sends nothing',async()=>{
 const f=await applied();try{
  f.gates.undo.request();f.state.task={...f.state.task,bindingDigest:'e2e2e2e2e2e2e2e2'};await f.build.refresh();
  assert.deepEqual(f.gates.undo.control(),{kind:'undo',enabled:true,stale:true},'a new digest drops the old confirm and says so');
  assert.match(panel(f),/role="alert">This Apply has changed, so nothing was undone\.</);
  await f.gates.undo.confirm();assert.equal(undoPosts(f).length,0);
  f.build.prepareAction('undo');const review=f.build.getSnapshot().review;assert.equal(review?.projectId,'cp_fixture');assert.equal(review?.digest,'e2e2e2e2e2e2e2e2');
  f.state.task={...f.state.task,projectId:'cp_other'};await f.build.refresh();
  await f.build.confirmAction();assert.equal(undoPosts(f).length,0,'another project never receives this Undo');
  assert.equal(f.build.getSnapshot().error,'This Apply has changed, so nothing was undone.');assert.equal(f.build.getSnapshot().uncertain,null,'a definite refusal, not an unknown outcome');
 }finally{f.build.dispose();}
});

test('Undo copy: no device, platform, Owner or Studio words; errors stay one line; no native confirm in the flow',()=>{
 const text=Object.values(UNDO_COPY).map(v=>typeof v==='function'?(v as (s:string)=>string)('todo-app'):v);
 for(const line of text){assert.doesNotMatch(line,/\b(Mac|macOS|device|iPhone|Owner|Studio)\b|zeroos\.app/i,line);assert.doesNotMatch(line,/\n/);}
 const source=readFileSync(new URL('../src/zer0/gates/undoApply.ts',import.meta.url),'utf8');
 assert.doesNotMatch(source,/window\.|globalThis\.confirm|\bconfirm\(\s*['"`]/,'no native dialog');
});

test('CR MED-3: Esc cancels; Return is never handled by the confirm (other keys neither); nothing is sent',async()=>{
 const f=await applied();try{
  f.gates.undo.request();assert.equal(undoConfirmKey('Tab',f.gates.undo),false);assert.deepEqual(f.gates.undo.control(),{kind:'confirm'});
  assert.equal(undoConfirmKey('Enter',f.gates.undo),false,'Return is left to the focused button');await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(f.gates.undo.control(),{kind:'confirm'},'the confirm stays open');assert.equal(undoPosts(f).length,0,'Return through the key handler sends nothing');
  assert.equal(undoConfirmKey('Escape',f.gates.undo),true);assert.deepEqual(f.gates.undo.control(),{kind:'undo',enabled:true});assert.equal(undoPosts(f).length,0,'Esc sends nothing');
 }finally{f.build.dispose();}
});

/** The confirm's elements (UndoConfirm is hook-free, so its tree and handlers can be read without a DOM). */
const nodes=(e:unknown):React.ReactElement<any>[]=>!React.isValidElement(e)?[]:[e as React.ReactElement<any>,...React.Children.toArray((e.props as {children?:React.ReactNode}).children).flatMap(nodes)];
function confirmTree(f:Awaited<ReturnType<typeof applied>>,busy=false){
 const group=UndoConfirm({busy,folder:'todo-app',onCancel:()=>f.gates.undo.cancel(),onConfirm:()=>void f.gates.undo.confirm()}) as React.ReactElement<any>;
 const btn=(text:string)=>nodes(group).find(e=>e.type==='button'&&e.props.children===text);
 return {group,cancel:btn('Cancel'),undo:btn(busy?'Undoing\u2026':'Undo')};
}
/** Browser model for a focused <button>: keydown bubbles to the group first; unless prevented, Return and Space activate (click) it. */
function press(key:string,target:React.ReactElement<any>,group:React.ReactElement<any>){
 let prevented=false;group.props.onKeyDown({key,preventDefault(){prevented=true;}});
 if(!prevented&&(key==='Enter'||key===' ')&&!target.props.disabled)target.props.onClick?.();return prevented;
}
test('CR MED-3: Return (or Space) on the focused Cancel cancels natively and sends nothing',async()=>{
 const f=await applied();try{
  for(const key of ['Enter',' ']){
   f.gates.undo.request();const t=confirmTree(f);assert.equal(t.cancel?.props['data-default-focus'],'true','Cancel has default focus');
   assert.equal(press(key,t.cancel!,t.group),false,'Cancel\u2019s own activation is not blocked');await new Promise(r=>setTimeout(r,20));
   assert.deepEqual(f.gates.undo.control(),{kind:'undo',enabled:true},`${JSON.stringify(key)} on Cancel cancels`);
  }
  assert.equal(undoPosts(f).length,0,'Return on Cancel never undoes');
 }finally{f.build.dispose();}
});
test('CR MED-3: Return or a click on the focused Undo button does undo (exactly one request)',async()=>{
 for(const how of ['Enter','click'] as const){
  const f=await applied();try{
   f.gates.undo.request();const t=confirmTree(f);
   if(how==='click')t.undo!.props.onClick();else assert.equal(press('Enter',t.undo!,t.group),false);
   await new Promise(r=>setTimeout(r,20));
   assert.equal(undoPosts(f).length,1,how);assert.deepEqual(f.gates.undo.control(),{kind:'undone'},how);
  }finally{f.build.dispose();}
 }
 const f=await applied();try{f.gates.undo.request();const t=confirmTree(f,true);assert.equal(t.cancel,undefined,'no Cancel while running');
  assert.equal(press('Enter',t.undo!,t.group),false);assert.equal(press('Escape',t.undo!,t.group),false,'keys are off while running');assert.equal(undoPosts(f).length,0);
 }finally{f.build.dispose();}
});

test('final copy strings (Design r2 + CR MED-1 fixed refusal line)',()=>{
 assert.equal(UNDO_COPY.undo,'Undo');assert.equal(UNDO_COPY.confirmGo,'Undo');assert.equal(UNDO_COPY.confirmCancel,'Cancel');assert.equal(UNDO_COPY.undoing,'Undoing\u2026');
 assert.equal(UNDO_COPY.confirmUndo('todo-app')+' '+UNDO_COPY.confirmUndoBody,'Undo this Apply in todo-app? Files go back to how they were before it. If the folder has changed since, nothing is undone.');
 assert.equal(UNDO_COPY.undone,'Apply undone');assert.equal(UNDO_COPY.refused,ADMIN);assert.equal(UNDO_ERROR,ADMIN,'controller error = panel line');
 assert.equal(UNDO_COPY.offline,'Connect to zeroOS before undoing.');assert.equal(UNDO_COPY.busy,'You can undo when the current action is done.');
 assert.equal(UNDO_COPY.unknown('todo-app'),'Undo may not have finished. Check todo-app before trying again.');
 assert.equal(UNDO_COPY.stale,'This Apply has changed, so nothing was undone.');assert.equal(UNDO_STALE,UNDO_COPY.stale,'controller refusal and copy agree');
 assert.ok(!('refusedFallback' in UNDO_COPY),'the reason sanitizer and its fallback are gone (MED-1)');
});

/** CR L-3: every unknown outcome (timeout, network, non-JSON, 5xx) latches the unknown line; nothing resent; no transport text. */
async function unknown(script:(call:Call)=>Promise<Response|void>|Response|void,arm?:()=>void,drive?:(f:Awaited<ReturnType<typeof applied>>)=>Promise<void>){
 const f=await applied(script);try{
  arm?.();f.gates.undo.request();const done=f.gates.undo.confirm();if(drive)await drive(f);await done;
  assert.deepEqual(f.gates.undo.control(),{kind:'unconfirmed'});assert.equal(f.build.getSnapshot().error,UNKNOWN,'CR LOW-1: the build error is the panel\u2019s unknown line; no transport text');
  assert.match(panel(f),/Undo may not have finished\. Check todo-app before trying again\./);assert.doesNotMatch(panel(f),/did not complete|ms\b|fetch failed|proxy/);
  f.gates.undo.request();await f.gates.undo.confirm();assert.equal(undoPosts(f).length,1,'never resent');
 }finally{f.build.dispose();}
}
test('CR L-3: the 15 s client timeout is an unknown outcome (mocked clock), never success',async t=>{
 await unknown(()=>new Promise<Response>(()=>{}),()=>t.mock.timers.enable({apis:['setTimeout']}),async f=>{
  for(let i=0;i<200&&undoPosts(f).length===0;i++)await new Promise(r=>setImmediate(r));
  assert.equal(undoPosts(f).length,1,'the undo request is in flight');
  t.mock.timers.tick(14999);await new Promise(r=>setImmediate(r));assert.deepEqual(f.gates.undo.control(),{kind:'busy'},'still waiting just before 15 s');
  t.mock.timers.tick(1);
 });
});
test('CR L-3: network failure and non-JSON body are unknown outcomes',async()=>{
 await unknown(()=>{throw new TypeError('fetch failed');});
 await unknown(()=>new Response('<html>proxy</html>',{status:200,headers:{'Content-Type':'text/html'}}));
});

test('CR L-2: success comes from the confirmed result, never from a notice being set',async()=>{
 const snap:any={task:{id:'t',projectId:'p',status:'merged',active:false,bindingDigest:'d'},uncertain:null,busy:false,review:null,notice:null,error:null};
 let result:boolean|void=false;
 const build:any={getSnapshot:()=>snap,canAct:()=>true,prepareAction(){snap.review={action:'undo',id:'t',digest:'d'};},dismissReview(){snap.review=null;},
  confirmAction:async()=>{snap.review=null;snap.notice='Done.';return result;},loadResult:async()=>{},revealResult:async()=>{}};
 const flow=new UndoApplyFlow(build);flow.request();await flow.confirm();
 assert.deepEqual(flow.control(),{kind:'undo',enabled:true,refused:true},'a notice without a confirmed result is not success');
 result=true;snap.notice=null;flow.request();await flow.confirm();assert.deepEqual(flow.control(),{kind:'undone'},'the confirmed result alone is success');
 const f=await applied();try{f.build.prepareAction('undo');assert.equal(await f.build.confirmAction(),true,'BuildController returns the confirmed result');}finally{f.build.dispose();}
});

test('CR MED-2: the shell dialog never opens for undo (excluded like review/apply), even while busy',async()=>{
 assert.ok((['review','apply','undo'] as const).every(a=>(REVIEW_PANEL_ACTIONS as readonly string[]).includes(a)),'B16 reload adds undo-resume/undo-abandon (pinned in zer0aGatesUndoReload)');
 let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
 const f=await applied(async()=>{await gate;});try{
  f.gates.undo.request();const done=f.gates.undo.confirm();await new Promise(r=>setTimeout(r,5));
  const s=f.build.getSnapshot();assert.equal(s.review?.action,'undo');assert.equal(s.busy,true);
  assert.equal(renderToStaticMarkup(<BuildReviewDialog controller={f.build} state={s} exclude={REVIEW_PANEL_ACTIONS}/>),'','no modal dialog for undo');
  assert.match(renderToStaticMarkup(<BuildReviewDialog controller={f.build} state={s}/>),/<dialog[^>]*>.*Undo/,'without the exclusion it would open (named, not blank)');
  release();await done;
 }finally{f.build.dispose();}
});

test('focus moves to Cancel and returns to the interrupted-operation control',()=>{
 assert.equal(undoFocusTarget('undo','confirm',false),'cancel');assert.equal(undoFocusTarget(null,'confirm',false),'cancel');
 assert.equal(undoFocusTarget('confirm','undo',true),'trigger');
 assert.equal(undoFocusTarget('confirm','undo',false),null,'not after a digest change');assert.equal(undoFocusTarget('confirm','busy',false),null);assert.equal(undoFocusTarget('undo','undo',true),null);
 const source=readFileSync(new URL('../src/zer0/gates/ReviewPanel.tsx',import.meta.url),'utf8');
 assert.match(source,/undoFocusTarget\(previous\.current,undo\.kind,cancelled\.current\)==='trigger'\)\(opened\.current==='resume'\?resume:abandon\)\.current\?\.focus\(\)/,'AppliedRow returns focus to the recovery control');
 assert.match(source,/onCancel=\{\(\)=>\{cancelled\.current=true;gates\.undo\.cancel\(\);\}\}/,'Cancel (button and Esc) marks the return');
});

test('r3 style: the confirm Undo uses the shared destructive pair (fail fill, destructive-fg ink), no new colour',()=>{
 const css=readFileSync(new URL('../src/zer0/styles.css',import.meta.url),'utf8');
 const rule=/\.zer0-shell :is\(\.zer0-review-confirm, \.zer0-review-actions\) \.zer0-danger \{([^}]*)\}/.exec(css)?.[1]??'';
 assert.match(rule,/background: var\(--zero-theme-fail\);/);assert.match(rule,/color: var\(--zero-theme-destructive-fg\);/);
 assert.doesNotMatch(rule,/#[0-9a-f]{3,8}\b|rgb|--zer0-failure|--zer0-bg/i,'no new colour and not the pink mix');
 const button=readFileSync(new URL('../src/components/ui/button.tsx',import.meta.url),'utf8');assert.match(button,/destructive:\s*"bg-fail text-destructive-fg/,'same pair as the destructive Button');
 const tokens=readFileSync(new URL('../src/theme/room-tokens.css',import.meta.url),'utf8');
 assert.match(tokens,/--zero-theme-fail: color-mix\(in srgb, #d46a62 .*#b54b45\)/);assert.match(tokens,/--zero-theme-destructive-fg: color-mix\(in srgb, #090b12 .*#fff\)/);
 const L=(h:string)=>{const c=[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)/255).map(x=>x<=0.03928?x/12.92:((x+0.055)/1.055)**2.4);return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2];};
 const ratio=(a:string,b:string)=>{const [x,y]=[L(a),L(b)].sort((m,n)=>n-m);return (x+0.05)/(y+0.05);};
 assert.ok(ratio('#d46a62','#090b12')>=4.5,'dark theme');assert.ok(ratio('#b54b45','#ffffff')>=4.5,'light theme');
});

function card(f:Awaited<ReturnType<typeof applied>>){
 return renderToStaticMarkup(<ReviewGatesContext.Provider value={f.gates}><ResultUndo build={f.build}/></ReviewGatesContext.Provider>);
}

test('the Undo confirm renders next to the button that opened it, inside the panel header',async()=>{
 const f=await applied();try{
  f.gates.undo.request(undefined,'panel');
  assert.match(panel(f),/zer0-review-confirm/,'confirm sits in the panel toolbar');
  assert.doesNotMatch(card(f),/zer0-review-confirm/,'the card does not also show that confirm');
  f.gates.undo.cancel();
  f.gates.undo.request(undefined,'card');
  assert.match(card(f),/zer0-review-confirm/,'confirm sits next to the card Undo');
  assert.doesNotMatch(panel(f),/zer0-review-confirm/,'the panel does not also show that confirm');
 }finally{f.build.dispose();}
});

test('a press that cannot open Undo shows a quiet reason, not silence',async()=>{
 const f=await fixture(()=>'review');try{
  f.state.task={...f.state.task,status:'review_ready'};await f.build.refresh();
  assert.deepEqual(f.gates.undo.control(),{kind:'none'});
  f.gates.undo.request();assert.deepEqual(f.gates.undo.control(),{kind:'none'},'source-less API stays a silent no-op');
  f.state.task={...f.state.task,status:'merged',active:false};await f.build.refresh();
  assert.deepEqual(f.gates.undo.control(),{kind:'undo',enabled:true});
  // A Resume press when only Undo is offered cannot open a confirm and is not a server refusal.
  f.gates.undo.request('resume','panel');
  assert.deepEqual(f.gates.undo.control(),{kind:'undo',enabled:true});
  const html=renderToStaticMarkup(<ReviewPrimary control={{kind:'applied',filesUnconfirmed:false}} gates={f.gates} build={f.build} folder="todo-app" seen fileCount={3}/>);
  assert.doesNotMatch(html,/zer0-review-confirm|Contact your Admin|Undo isn/);
 }finally{f.build.dispose();}
});

function both(f:Awaited<ReturnType<typeof applied>>){
 return renderToStaticMarkup(<ReviewGatesContext.Provider value={f.gates}><div data-surface="panel"><ReviewPrimary control={{kind:'applied',filesUnconfirmed:false}} gates={f.gates} build={f.build} folder="todo-app" seen fileCount={3}/></div><div data-surface="card"><ResultUndo build={f.build}/></div></ReviewGatesContext.Provider>);
}
function surface(html:string,which:'panel'|'card'){
 const i=html.indexOf(`data-surface="${which}"`);
 const j=which==='panel'?html.indexOf('data-surface="card"'):html.length;
 return i>=0?html.slice(i,j>i?j:undefined):'';
}
function hasLine(html:string,line:string){return html.includes(line);}
function hasRefused(html:string){
 return html.includes(UNDO_COPY.refused)||html.includes(UNDO_COPY.refused.replace("'",'&#x27;').replace('\u2019','&#x27;'));
}
function blockPress(f:Awaited<ReturnType<typeof applied>>,kind:'offline'|'busy'|'uncertain'|'loading'|'advisoryPending'|'securityPending'){
 const get=f.build.getSnapshot.bind(f.build);
 if(kind==='offline'){f.build.online=()=>false;f.build.canAct=()=>false;return;}
 const patch:Record<string,unknown>=kind==='uncertain'?{uncertain:{action:'apply',id:'task_a'}}:kind==='advisoryPending'?{advisoryPending:true}:kind==='securityPending'?{securityPending:true}:kind==='loading'?{loading:true}:{busy:true};
 f.build.getSnapshot=()=>({...get(),...patch});
 f.build.online=()=>true;
 f.build.canAct=()=>false;
}

test('when the panel and card are both mounted, only one confirm is visible, on the surface that was pressed',async()=>{
 const f=await applied();try{
  f.gates.undo.request(undefined,'panel');
  let html=both(f);
  assert.equal((html.match(/zer0-review-confirm/g)??[]).length,1,'only one confirm in the combined tree');
  assert.match(surface(html,'panel'),/zer0-review-confirm/);
  assert.doesNotMatch(surface(html,'card'),/zer0-review-confirm/);
  f.gates.undo.cancel();
  f.gates.undo.request(undefined,'card');
  html=both(f);
  assert.equal((html.match(/zer0-review-confirm/g)??[]).length,1,'only one confirm after pressing the card');
  assert.match(surface(html,'card'),/zer0-review-confirm/);
  assert.doesNotMatch(surface(html,'panel'),/zer0-review-confirm/);
 }finally{f.build.dispose();}
});

test('a not-enabled press shows the offline or busy line on the pressed surface, never the refused text',async()=>{
 const cases:[Parameters<typeof blockPress>[1],string][]=[
  ['offline',UNDO_COPY.offline],
  ['busy',UNDO_COPY.busy],
  ['uncertain',UNDO_COPY.busy],
  ['loading',UNDO_COPY.busy],
  ['advisoryPending',UNDO_COPY.busy],
  ['securityPending',UNDO_COPY.busy],
 ];
 for(const [kind,line] of cases){
  for(const side of ['panel','card'] as const){
   const f=await applied();try{
    blockPress(f,kind);
    assert.equal(f.gates.undo.control().kind,'undo');assert.equal((f.gates.undo.control() as {enabled:boolean}).enabled,false,kind);
    const before=both(f);
    assert.doesNotMatch(before,/aria-label="Undo"|>Undo</,kind);
    f.gates.undo.request(undefined,side);
    const ctl=f.gates.undo.control() as {kind:string;enabled:boolean;blocked?:string;refused?:true};
    assert.equal(ctl.blocked,kind==='offline'?'offline':'busy',`${kind} on ${side}`);
    assert.equal(ctl.refused,undefined,`${kind} is not a server refusal`);
    const html=both(f);
    assert.ok(hasLine(surface(html,side),line),`${kind} line on ${side}`);
    assert.ok(!hasLine(surface(html,side==='panel'?'card':'panel'),line),`${kind} only on ${side}`);
    assert.ok(!hasRefused(html),`not-enabled ${kind} never shows refused`);
    assert.doesNotMatch(html,/zer0-review-confirm/);assert.equal(undoPosts(f).length,0,kind);
   }finally{f.build.dispose();}
  }
 }
});

test('when offline and busy both apply, the offline line wins',async()=>{
 const f=await applied();try{
  const get=f.build.getSnapshot.bind(f.build);
  f.build.getSnapshot=()=>({...get(),busy:true});
  f.build.online=()=>false;f.build.canAct=()=>false;
  f.gates.undo.request(undefined,'panel');
  assert.deepEqual((f.gates.undo.control() as {blocked?:string}).blocked,'offline');
  const html=both(f);
  assert.ok(hasLine(surface(html,'panel'),UNDO_COPY.offline));
  assert.ok(!hasLine(html,UNDO_COPY.busy));assert.ok(!hasRefused(html));
 }finally{f.build.dispose();}
});

test('a server 4xx after confirm still shows the refused line, not the press lines',async()=>{
 const f=await applied(()=>envelope('Folder drift at /synthetic/Projects/todo-app/app/x.js',409));try{
  f.gates.undo.request(undefined,'panel');await f.gates.undo.confirm();
  assert.deepEqual(f.gates.undo.control(),{kind:'undo',enabled:true,refused:true});
  const html=both(f);
  assert.ok(hasRefused(surface(html,'panel')),'refused sits on the panel that confirmed');
  assert.ok(!hasRefused(surface(html,'card')));
  assert.ok(!hasLine(html,UNDO_COPY.offline));assert.ok(!hasLine(html,UNDO_COPY.busy));
 }finally{f.build.dispose();}
});

test('stale after going offline uses the offline line on the pressed surface',async()=>{
 for(const side of ['panel','card'] as const){
  const f=await applied();try{
   const get=f.build.getSnapshot.bind(f.build);
   f.build.getSnapshot=()=>({...get(),stale:true});
   f.build.online=()=>false;f.build.canAct=()=>false;
   f.gates.undo.request(undefined,side);
   assert.equal((f.gates.undo.control() as {blocked?:string}).blocked,'offline');
   const html=both(f);
   assert.ok(hasLine(surface(html,side),UNDO_COPY.offline),side);
   assert.ok(!hasLine(surface(html,side==='panel'?'card':'panel'),UNDO_COPY.offline));
   assert.ok(!hasRefused(html));
  }finally{f.build.dispose();}
 }
});
