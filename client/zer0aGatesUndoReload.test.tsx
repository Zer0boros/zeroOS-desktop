import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {readFileSync} from 'node:fs';
import {renderToStaticMarkup} from 'react-dom/server';
import {fixture,envelope,type Call} from './zer0aGates.fixture';
import {ReviewPrimary,UndoConfirm} from '../src/zer0/gates/ReviewPanel';
import {UNDO_COPY} from '../src/zer0/gates/undoCopy';
import {undoObservation} from '../src/zer0/gates/undoState';
import {undoConfirmKey,undoFocusTarget} from '../src/zer0/gates/undoApply';
import {BUILD_NOTICE_COPY} from '../src/zer0/state/buildNoticeCopy';
import {BuildReviewDialog} from '../src/zer0/build/BuildWorkspace';
import {REVIEW_PANEL_ACTIONS} from '../src/zer0/ZER0Shell';

/** B16 reload lane: the server's Undo state on the task view (BE d2de4cb) decides what the applied row offers. */
type UndoState='none'|'undone'|'undo-incomplete'|'abandoned'|'unknown';
const DIGEST='d1d1d1d1d1d1d1d1';
const ADMIN="Undo isn't working. Contact your Admin.";
const UNKNOWN='Undo may not have finished. Check todo-app before trying again.';
const UNDO_PATHS=['/coding/tasks/undo-apply','/coding/tasks/undo-resume','/coding/tasks/undo-abandon'];
const undoPosts=(f:{posts:()=>Call[]})=>f.posts().filter(c=>UNDO_PATHS.includes(c.path));
type F=Awaited<ReturnType<typeof fixture>>;
/** Sets the server's derived Undo view on the task (undefined = an older server without the field). */
function observe(f:Pick<F,'state'>,state:UndoState|undefined|unknown){const task={...f.state.task} as Record<string,unknown>;if(state===undefined)delete task.undo;else task.undo=typeof state==='string'?{state}:state;f.state.task=task as typeof f.state.task;}
async function applied(state?:UndoState,script:(call:Call)=>Promise<Response|void>|Response|void=()=>{}){
 const f=await fixture(()=>'review',async call=>{if(UNDO_PATHS.includes(call.path)){const r=await script(call);return r??envelope({id:'task_a'});}});
 f.state.task={...f.state.task,status:'merged'};if(state)observe(f,state);await f.build.refresh();return f;
}
const panel=(f:F,filesUnconfirmed=false)=>renderToStaticMarkup(<ReviewPrimary control={{kind:'applied',filesUnconfirmed}} gates={f.gates} build={f.build} folder="todo-app" seen fileCount={3}/>);
const buttons=(html:string)=>[...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map(m=>({text:m[2],cls:/class="([^"]*)"/.exec(m[1])?.[1]??'',disabled:/ disabled=""/.test(m[1]),focus:/data-default-focus/.test(m[1])}));
const status=(html:string)=>/<p role="status">(.*?)<\/p>/.exec(html)?.[1];
const tick=()=>new Promise(r=>setTimeout(r,20));
/** Nothing in the Undo family can be prepared or requested from this state. */
function nothingOffered(f:F,except:string[]=[]){
 for(const action of ['undo','undo-resume','undo-abandon'] as const){if(except.includes(action))continue;f.build.prepareAction(action);assert.equal(f.build.getSnapshot().review,null,`${action} is not prepared`);}
 const before=f.gates.undo.control();
 if(!except.includes('undo')){f.gates.undo.request();assert.deepEqual(f.gates.undo.control(),before);}
 if(!except.includes('undo-resume')){f.gates.undo.request('resume');assert.deepEqual(f.gates.undo.control(),before);}
 if(!except.includes('undo-abandon')){f.gates.undo.request('abandon');assert.deepEqual(f.gates.undo.control(),before);}
}

test('reload read: a missing field is none; every server state is read; anything malformed is unknown (fail safe)',()=>{
 assert.equal(undoObservation({id:'t'}),'none');assert.equal(undoObservation({id:'t',undo:undefined}),'none');assert.equal(undoObservation(null),'none');
 for(const s of ['none','undone','undo-incomplete','abandoned','unknown'] as const)assert.equal(undoObservation({undo:{state:s}}),s);
 for(const bad of [null,'undone',{},{state:'UNDONE'},{state:'resumable'},{state:1},[],{phase:'undone'}])assert.equal(undoObservation({undo:bad}),'unknown',JSON.stringify(bad));
 const src=readFileSync(new URL('../src/zer0/gates/undoState.ts',import.meta.url),'utf8');assert.match(src,/REDUNDANT once IE lands d2de4cb/);
 for(const f of ['undoApply.ts','undoState.ts','ReviewPanel.tsx'])assert.doesNotMatch(readFileSync(new URL(`../src/zer0/gates/${f}`,import.meta.url),'utf8'),/successors\S*\.undo|catalog\S*\.undo|tasks\S*\.undo/,`${f}: only the task view is the source (CR L-1)`);
});

test('none and a missing field (older server): ordinary results omit Undo',async()=>{
 for(const state of ['none',undefined] as const){
  const f=await applied(state);try{
   assert.deepEqual(f.gates.undo.control(),{kind:'undo',enabled:true},String(state));
   assert.deepEqual(buttons(panel(f)).map(b=>b.text),['Show in Finder']);assert.match(status(panel(f))!,/Applied/);
   f.gates.undo.request('resume');f.gates.undo.request('abandon');assert.deepEqual(f.gates.undo.control(),{kind:'undo',enabled:true},'no Resume/Abandon unless half-finished');
   f.build.prepareAction('undo-resume');assert.equal(f.build.getSnapshot().review,null);f.build.prepareAction('undo-abandon');assert.equal(f.build.getSnapshot().review,null);
   f.gates.undo.request();await f.gates.undo.confirm();assert.deepEqual(undoPosts(f).map(c=>[c.path,c.body]),[['/coding/tasks/undo-apply',{id:'task_a',candidateDigest:DIGEST,confirm:true}]]);
  }finally{f.build.dispose();}
 }
});

test('reload: a fresh view with undo.state undone shows Apply undone and never offers Undo',async()=>{
 const f=await applied('undone');try{
  assert.deepEqual(f.gates.undo.control(),{kind:'undone'});
  const html=panel(f,true);assert.equal(status(html),'Apply undone');assert.doesNotMatch(html,/✓|>Applied<|Wrote|zer0-review-note/);
  assert.deepEqual(buttons(html).map(b=>b.text),['Show in Finder']);nothingOffered(f);
  await f.gates.undo.confirm();assert.equal(undoPosts(f).length,0);
 }finally{f.build.dispose();}
 // The same task seen first as none, then reloaded as undone (another window did it): the Undo button goes away.
 const g=await applied('none');try{g.gates.undo.request();observe(g,'undone');await g.build.refresh();
  assert.deepEqual(g.gates.undo.control(),{kind:'undone'},'the server state wins over an open confirm');await g.gates.undo.confirm();assert.equal(undoPosts(g).length,0);
 }finally{g.build.dispose();}
});

test('undo-incomplete: only Resume undo and Abandon undo, never a new Undo; the status says it did not finish',async()=>{
 const f=await applied('undo-incomplete');try{
  assert.deepEqual(f.gates.undo.control(),{kind:'incomplete',enabled:true});
  const html=panel(f,true);assert.equal(status(html),"Undo didn&#x27;t finish in todo-app.");assert.doesNotMatch(html,/✓|Wrote|zer0-review-note|Undo Apply/);
  assert.deepEqual(buttons(html).map(b=>[b.text,b.cls]),[['Show in Finder',''],['Resume undo','zer0-principal'],['Abandon undo','zer0-review-undo-trigger zer0-danger']],'Design r2: Resume is a normal primary, Abandon is danger');
  f.build.prepareAction('undo');assert.equal(f.build.getSnapshot().review,null,'no new Undo');f.gates.undo.request();assert.deepEqual(f.gates.undo.control(),{kind:'incomplete',enabled:true});
  assert.equal(undoPosts(f).length,0);
 }finally{f.build.dispose();}
});

test('abandoned and unknown offer nothing; unknown or malformed shows no line at all (Design r2)',async()=>{
 const a=await applied('abandoned');try{
  assert.deepEqual(a.gates.undo.control(),{kind:'abandoned'});const html=panel(a,true);
  assert.equal(status(html),'Undo abandoned. Files stay as they are now.');assert.doesNotMatch(html,/✓|Wrote|zer0-review-note/);
  assert.deepEqual(buttons(html).map(b=>b.text),['Show in Finder']);nothingOffered(a);
 }finally{a.build.dispose();}
 for(const state of ['unknown',{state:'resumable'},null] as unknown[]){
  const u=await applied();try{observe(u,state);await u.build.refresh();
   assert.deepEqual(u.gates.undo.control(),{kind:'unavailable'},JSON.stringify(state));const html=panel(u);
   assert.deepEqual(buttons(html).map(b=>b.text),['Show in Finder']);assert.doesNotMatch(html,/isn&#x27;t working|zer0-review-undo-line|role="alert"/,'no line until a person presses and it fails');
   assert.equal([...html.matchAll(/<p /g)].length,2,'only the status row and the summary');nothingOffered(u);
   assert.equal(undoPosts(u).length,0);
  }finally{u.build.dispose();}
 }
});

for(const [op,path,after,label] of [['resume','/coding/tasks/undo-resume','undone','Resume undo'],['abandon','/coding/tasks/undo-abandon','abandoned','Abandon']] as const){
 test(`${op}: one in-place confirm, Cancel sends nothing, then exactly one ${path} with the applied digest`,async()=>{
  let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
  const f=await applied('undo-incomplete',async call=>{await gate;observe(f,after);void call;});try{
   f.gates.undo.request(op);assert.deepEqual(f.gates.undo.control(),{kind:'confirm',op});
   const html=panel(f);const title=op==='resume'?'Finish undoing this Apply in todo-app?':'Abandon this Undo in todo-app?';
   assert.ok(html.includes(`<strong>${title}</strong> ${(op==='resume'?UNDO_COPY.confirmResumeBody:UNDO_COPY.confirmAbandonBody).replace(/'/g,'&#x27;')}`));
   const b=buttons(html).filter(x=>['Cancel',label].includes(x.text));assert.deepEqual(b.map(x=>[x.text,x.cls,x.focus]),[['Cancel','',true],[label,op==='resume'?'zer0-principal':'zer0-principal zer0-danger',false]],'Design r2: Resume confirm primary (not danger), Abandon confirm danger');
   // r3 LOW-1: the row's own labels (Resume undo is now zer0-principal); only the confirm's action may carry a label.
   assert.equal(buttons(html).filter(x=>x.text==='Resume undo').length,op==='resume'?1:0,'the row Resume hides while the confirm is open (only the confirm action remains)');
   assert.ok(!buttons(html).some(x=>x.text==='Abandon undo'),'the row Abandon hides while the confirm is open');
   assert.ok(!buttons(html).some(x=>x.cls==='zer0-review-undo-trigger zer0-danger'),'no row trigger class while the confirm is open');
   f.gates.undo.cancel();assert.deepEqual(f.gates.undo.control(),{kind:'incomplete',enabled:true});assert.equal(undoPosts(f).length,0,'Cancel sends nothing');
   f.gates.undo.request(op);const done=f.gates.undo.confirm();await tick();
   assert.deepEqual(f.gates.undo.control(),{kind:'busy',op});const busy=buttons(panel(f));
   assert.deepEqual(busy.filter(x=>x.disabled&&x.cls.includes('zer0-principal')).map(x=>x.text),[op==='resume'?'Resuming\u2026':'Abandoning\u2026']);assert.ok(!busy.some(x=>x.text==='Cancel'));
   f.gates.undo.request(op);await f.gates.undo.confirm();f.gates.undo.request();await f.gates.undo.confirm();
   release();await done;
   assert.deepEqual(undoPosts(f).map(c=>[c.path,c.body]),[[path,{id:'task_a',candidateDigest:DIGEST,confirm:true}]],'exactly one send');
   assert.deepEqual(f.gates.undo.control(),{kind:after});assert.deepEqual(buttons(panel(f)).map(x=>x.text),['Show in Finder']);
   assert.equal(f.build.getSnapshot().notice,'Done.','LOW-2 plain success notice');
   f.gates.undo.request(op);await f.gates.undo.confirm();assert.equal(undoPosts(f).length,1,'never resent');
  }finally{f.build.dispose();}
 });

 test(`${op}: a definite refusal (409, 403) is the fixed line, no server text, never resent by itself`,async()=>{
  for(const [code,text,leaks] of [[409,'Undo resume was refused: the folder is not in a state Undo can finish from. Reconcile it by hand, then abandon the Undo; nothing was changed.',['Reconcile','folder is not','abandon the Undo']],[403,'No active project approval exists for this operation.',['approval','operation']]] as const){
   const f=await applied('undo-incomplete',()=>envelope(text,code));try{
    f.gates.undo.request(op);await f.gates.undo.confirm();
    assert.deepEqual(f.gates.undo.control(),{kind:'incomplete',enabled:true,refused:true},`${code}`);
    const html=panel(f);assert.match(html,/role="alert">Undo isn&#x27;t working\. Contact your Admin\.</);
    for(const w of leaks)assert.ok(!html.includes(w)&&!String(f.build.getSnapshot().error).includes(w),`server text "${w}" leaks`);
    assert.equal(f.build.getSnapshot().error,ADMIN);assert.equal(f.build.getSnapshot().uncertain,null);
    await f.build.refresh();assert.equal(undoPosts(f).length,1,'nothing retries by itself');
    f.gates.undo.request(op);assert.deepEqual(f.gates.undo.control(),{kind:'confirm',op});await f.gates.undo.confirm();assert.equal(undoPosts(f).length,2,'only an explicit press sends again');
   }finally{f.build.dispose();}
  }
 });

 test(`${op}: an unknown outcome (5xx, network) is latched: unknown line, no controls, never resent`,async()=>{
  for(const script of [()=>envelope('gateway lost',503),()=>{throw new TypeError('fetch failed');}]){
   const f=await applied('undo-incomplete',script);try{
    f.gates.undo.request(op);await f.gates.undo.confirm();
    assert.deepEqual(f.gates.undo.control(),{kind:'unconfirmed'});const html=panel(f);
    assert.match(html,/Undo may not have finished\. Check todo-app before trying again\./);assert.deepEqual(buttons(html).map(x=>x.text),['Show in Finder']);
    assert.equal(f.build.getSnapshot().error,UNKNOWN);assert.equal(f.build.getSnapshot().notice,null,'CR LOW-3: no generic line next to the Undo one');
    f.gates.undo.request(op);await f.gates.undo.confirm();f.gates.undo.request(op==='resume'?'abandon':'resume');await f.gates.undo.confirm();await f.build.refresh();
    assert.equal(undoPosts(f).length,1,'never resent');
   }finally{f.build.dispose();}
  }
 });
}

test('Resume/Abandon use the same pre-checks as Undo: a digest, project or state change before the click sends nothing',async()=>{
 const f=await applied('undo-incomplete');try{
  f.gates.undo.request('resume');f.state.task={...f.state.task,bindingDigest:'e2e2e2e2e2e2e2e2'};await f.build.refresh();
  assert.deepEqual(f.gates.undo.control(),{kind:'incomplete',enabled:true,stale:true});assert.match(panel(f),/role="alert">This Apply has changed, so nothing was undone\.</);
  await f.gates.undo.confirm();assert.equal(undoPosts(f).length,0);
  // controller send-time check: project and state
  f.build.prepareAction('undo-abandon');assert.equal(f.build.getSnapshot().review?.projectId,'cp_fixture');
  f.state.task={...f.state.task,projectId:'cp_other'};await f.build.refresh();await f.build.confirmAction();
  assert.equal(undoPosts(f).length,0,'another project never receives it');assert.equal(f.build.getSnapshot().error,UNDO_COPY.stale);
  f.state.task={...f.state.task,projectId:'cp_fixture'};await f.build.refresh();
  f.build.prepareAction('undo-resume');assert.equal(f.build.getSnapshot().review?.action,'undo-resume');observe(f,'abandoned');await f.build.refresh();await f.build.confirmAction();
  assert.equal(undoPosts(f).length,0,'a state that is no longer half-finished sends nothing');assert.equal(f.build.getSnapshot().uncertain,null);
  observe(f,'undo-incomplete');f.state.task={...f.state.task,active:true};await f.build.refresh();f.build.prepareAction('undo-resume');assert.equal(f.build.getSnapshot().review,null,'a running task offers nothing');
 }finally{f.build.dispose();}
});

/** The confirm's elements (UndoConfirm is hook-free, so its handlers can be read without a DOM). */
const nodes=(e:unknown):React.ReactElement<any>[]=>!React.isValidElement(e)?[]:[e as React.ReactElement<any>,...React.Children.toArray((e.props as {children?:React.ReactNode}).children).flatMap(nodes)];
/** Browser model for a focused <button>: keydown bubbles to the group first; unless prevented, Return and Space click it. */
function press(key:string,target:React.ReactElement<any>,group:React.ReactElement<any>){let prevented=false;group.props.onKeyDown({key,preventDefault(){prevented=true;}});if(!prevented&&(key==='Enter'||key===' ')&&!target.props.disabled)target.props.onClick?.();return prevented;}
test('keys on the new confirms (r4 rule kept): Esc cancels; Return on Cancel cancels; Return on the action runs it once',async()=>{
 for(const [op,go] of [['resume','Resume undo'],['abandon','Abandon']] as const){
  const f=await applied('undo-incomplete');try{
   const tree=()=>{const group=UndoConfirm({busy:false,folder:'todo-app',op,onCancel:()=>f.gates.undo.cancel(),onConfirm:()=>void f.gates.undo.confirm()}) as React.ReactElement<any>;const find=(t:string)=>nodes(group).find(e=>e.type==='button'&&e.props.children===t)!;return {group,cancel:find('Cancel'),go:find(go)};};
   f.gates.undo.request(op);assert.equal(undoConfirmKey('Enter',f.gates.undo),false);assert.equal(undoConfirmKey('Tab',f.gates.undo),false);assert.deepEqual(f.gates.undo.control(),{kind:'confirm',op});
   let t=tree();assert.equal(press('Escape',t.cancel,t.group),true);assert.deepEqual(f.gates.undo.control(),{kind:'incomplete',enabled:true},'Esc cancels');
   for(const key of ['Enter',' ']){f.gates.undo.request(op);t=tree();assert.equal(t.cancel.props['data-default-focus'],'true');assert.equal(press(key,t.cancel,t.group),false);await tick();assert.deepEqual(f.gates.undo.control(),{kind:'incomplete',enabled:true},`${JSON.stringify(key)} on Cancel cancels`);}
   assert.equal(undoPosts(f).length,0,'Return on Cancel never acts');
   f.gates.undo.request(op);t=tree();assert.equal(press('Enter',t.go,t.group),false);await tick();assert.equal(undoPosts(f).length,1,'Return on the action runs it');
   const busy=UndoConfirm({busy:true,folder:'todo-app',op,onCancel:()=>assert.fail('no cancel while running'),onConfirm:()=>assert.fail('no second send')}) as React.ReactElement<any>;
   const label=op==='resume'?'Resuming\u2026':'Abandoning\u2026';const going=nodes(busy).find(e=>e.type==='button'&&e.props.children===label)!;
   assert.equal(going.props.disabled,true);assert.equal(press('Escape',going,busy),false);assert.equal(press('Enter',going,busy),false);
  }finally{f.build.dispose();}
 }
 assert.equal(undoFocusTarget('incomplete','confirm',false),'cancel');assert.equal(undoFocusTarget('confirm','incomplete',true),'trigger','focus returns to Resume/Abandon after Cancel');assert.equal(undoFocusTarget('confirm','incomplete',false),null);
 const src=readFileSync(new URL('../src/zer0/gates/ReviewPanel.tsx',import.meta.url),'utf8');assert.match(src,/\(opened\.current==='resume'\?resume:abandon\)\.current\?\.focus\(\)/);
});

test('the shell dialog never opens for Resume or Abandon (excluded with undo)',async()=>{
 assert.deepEqual([...REVIEW_PANEL_ACTIONS],['review','apply','undo','undo-resume','undo-abandon']);
 for(const action of ['undo-resume','undo-abandon'] as const){
  const f=await applied('undo-incomplete');try{f.build.prepareAction(action);const s=f.build.getSnapshot();assert.equal(s.review?.action,action);
   assert.equal(renderToStaticMarkup(<BuildReviewDialog controller={f.build} state={s} exclude={REVIEW_PANEL_ACTIONS}/>),'');
   assert.match(renderToStaticMarkup(<BuildReviewDialog controller={f.build} state={s}/>),action==='undo-resume'?/Resume undo/:/Abandon undo/,'named if it ever opened');
  }finally{f.build.dispose();}
 }
});

test('LOW-2 copy: plain notices; no old wording left; new strings are one plain line with no device or product words',()=>{
 assert.equal(BUILD_NOTICE_COPY.done,'Done.');assert.equal(BUILD_NOTICE_COPY.unknown('todo-app'),'This may not have finished. Check todo-app before trying again.');
 const ctl=readFileSync(new URL('../src/zer0/state/buildController.ts',import.meta.url),'utf8');
 assert.doesNotMatch(ctl,/request confirmed by Coding|Action outcome not confirmed|Reconcile backend status/);
 const lines=[...Object.values(BUILD_NOTICE_COPY),...Object.values(UNDO_COPY)].map(v=>typeof v==='function'?(v as (s:string)=>string)('todo-app'):v);
 for(const line of lines){assert.doesNotMatch(line,/\b(Mac|macOS|device|iPhone|Owner|Studio)\b|zeroos\.app/i,line);assert.doesNotMatch(line,/\n/);assert.ok(line.length<=110,line);}
 assert.equal(UNDO_COPY.incomplete('todo-app'),"Undo didn't finish in todo-app.");assert.equal(UNDO_COPY.resume,'Resume undo');assert.equal(UNDO_COPY.abandon,'Abandon undo');
 assert.equal(UNDO_COPY.confirmResume('todo-app'),'Finish undoing this Apply in todo-app?');assert.equal(UNDO_COPY.confirmResumeGo,'Resume undo');assert.equal(UNDO_COPY.resuming,'Resuming\u2026');
 assert.equal(UNDO_COPY.confirmResumeBody,'Files go back to how they were before it. If the folder has changed since, nothing is touched.','Design r2 edit');
 assert.equal(UNDO_COPY.confirmAbandon('todo-app'),'Abandon this Undo in todo-app?');assert.equal(UNDO_COPY.confirmAbandonGo,'Abandon');assert.equal(UNDO_COPY.abandoning,'Abandoning\u2026');
 assert.equal(UNDO_COPY.confirmAbandonBody,"Files stay as they are now, and this Apply can't be undone again.");assert.equal(UNDO_COPY.abandoned,'Undo abandoned. Files stay as they are now.');
});

test('defence in depth: a Resume/Abandon click that was not offered opens nothing, even if the state turns half-finished later',async()=>{
 const f=await applied('none');try{
  f.gates.undo.request('resume');f.gates.undo.request('abandon');observe(f,'undo-incomplete');await f.build.refresh();
  assert.deepEqual(f.gates.undo.control(),{kind:'incomplete',enabled:true},'no confirm was opened while Undo was the only offer');
  await f.gates.undo.confirm();assert.equal(undoPosts(f).length,0);
 }finally{f.build.dispose();}
 // The flow itself drops an open confirm whose state changed, even with a controller that would prepare anything.
 const snap:any={task:{id:'t',projectId:'p',status:'merged',active:false,bindingDigest:'d',undo:{state:'undo-incomplete'}},uncertain:null,busy:false,review:null,notice:null,error:null};
 let sent=0;const build:any={getSnapshot:()=>snap,canAct:()=>true,prepareAction(action:string){snap.review={action,id:'t',digest:'d'};},dismissReview(){snap.review=null;},confirmAction:async()=>{sent++;snap.review=null;return true;},loadResult:async()=>{},revealResult:async()=>{}};
 const {UndoApplyFlow}=await import('../src/zer0/gates/undoApply');
 const flow=new UndoApplyFlow(build);flow.request('resume');assert.deepEqual(flow.control(),{kind:'confirm',op:'resume'});
 snap.task={...snap.task,undo:{state:'undone'}};await flow.confirm();assert.equal(sent,0,'a confirm opened for half-finished never sends after the state moved on');
});

test('an unknown Resume/Abandon outcome stays latched for a fresh flow on the same controller (re-read)',async()=>{
 const f=await applied('undo-incomplete',()=>envelope('gateway lost',503));try{
  f.gates.undo.request('abandon');await f.gates.undo.confirm();assert.deepEqual(f.gates.undo.control(),{kind:'unconfirmed'});
  const {UndoApplyFlow}=await import('../src/zer0/gates/undoApply');const fresh=new UndoApplyFlow(f.build);
  assert.deepEqual(fresh.control(),{kind:'unconfirmed'},'derived from the controller’s unknown outcome');fresh.request('abandon');await fresh.confirm();assert.equal(undoPosts(f).length,1);
 }finally{f.build.dispose();}
});

test('older server after a confirmed Abandon (no undo field on the next view): shows Undo abandoned, never Apply undone or Undo',async()=>{
 const f=await applied('undo-incomplete',()=>{observe(f,undefined);});try{
  f.gates.undo.request('abandon');await f.gates.undo.confirm();
  assert.deepEqual(f.gates.undo.control(),{kind:'abandoned'});assert.equal(status(panel(f)),'Undo abandoned. Files stay as they are now.');assert.deepEqual(buttons(panel(f)).map(b=>b.text),['Show in Finder']);
 }finally{f.build.dispose();}
});

test('Design r2 style: Abandon (row and confirm) uses the shared destructive pair; Resume is a normal primary; confirm buttons get a visible focus ring from existing tokens',()=>{
 const css=readFileSync(new URL('../src/zer0/styles.css',import.meta.url),'utf8');
 const danger=/\.zer0-shell :is\(\.zer0-review-confirm, \.zer0-review-actions\) \.zer0-danger \{([^}]*)\}/.exec(css)?.[1]??'';
 assert.match(danger,/background: var\(--zero-theme-fail\);/);assert.match(danger,/border-color: var\(--zero-theme-fail\);/);assert.match(danger,/color: var\(--zero-theme-destructive-fg\);/);
 assert.doesNotMatch(danger,/#[0-9a-f]{3,8}\b|rgb|--zer0-failure/i,'no new colour');
 const ring=/\.zer0-shell \.zer0-review-confirm button:focus-visible \{([^}]*)\}/.exec(css)?.[1]??'';
 assert.match(ring,/outline: 2px solid var\(--zer0-accent-text\);/,'the app\u2019s existing focus outline token');assert.match(ring,/outline-offset: 2px;/);
 assert.match(ring,/box-shadow: 0 0 0 4px color-mix\(in srgb, var\(--zero-theme-skin-dim\) 70%, transparent\);/,'the existing focus halo');
 assert.doesNotMatch(ring,/#[0-9a-f]{3,8}\b|\brgba?\(|hsla?\(/i,'no new colour');
 assert.match(css,/\.zer0-shell :focus-visible \{ outline: 2px solid var\(--zer0-accent-text\);/,'same token as the shell-wide focus style');
 const panelSrc=readFileSync(new URL('../src/zer0/gates/ReviewPanel.tsx',import.meta.url),'utf8');
 assert.match(panelSrc,/className=\{op==='resume'\?'zer0-principal':'zer0-principal zer0-danger'\}/,'Resume confirm primary, Undo/Abandon confirm danger');
});

/** Backend's confirmed shape: success is 200 {ok:true,data:<raw stored task record>}; never a view and never read for undo.state. */
const RAW_TASK=(phase:string)=>({id:'task_a',projectId:'cp_fixture',status:'merged',prompt:'Build',candidate:{digest:DIGEST},undo:{phase,startedAt:1,finishedAt:2,commit:null,reason:null},updatedAt:3});
const seen:string[]=[];
async function appliedAll(state:UndoState,script:(call:Call,f:Pick<F,'state'>)=>Promise<Response|void>|Response|void){
 seen.length=0;
 const f=await fixture(()=>'review',async (call,state)=>{seen.push(`${call.method} ${call.path}`);return script(call,{state});});
 f.state.task={...f.state.task,status:'merged'};observe(f,state);await f.build.refresh();return f;
}
for(const [op,path,after] of [['undo','/coding/tasks/undo-apply','undone'],['resume','/coding/tasks/undo-resume','undone'],['abandon','/coding/tasks/undo-abandon','abandoned']] as const){
 test(`BE shape (${op}): success re-reads the task view and renders its undo.state, never the raw response body`,async()=>{
  const f=await appliedAll(op==='undo'?'none':'undo-incomplete',(call,self)=>{if(call.path===path){observe(self,after);return envelope(RAW_TASK(op==='abandon'?'abandoned':'undone'));}});try{
   op==='undo'?self(f).request():f.gates.undo.request(op);await f.gates.undo.confirm();
   const at=seen.indexOf(`POST ${path}`);assert.ok(at>=0);assert.ok(seen.slice(at+1).includes('GET /coding/build/task'),'success is followed by a task re-read');
   assert.deepEqual(f.gates.undo.control(),{kind:after});assert.equal(undoObservation(f.build.getSnapshot().task),after,'the row reads the re-read view');
   assert.ok(!('phase' in ((f.build.getSnapshot().task as {undo?:object}).undo??{})),'the raw record never becomes the task view');
   assert.deepEqual(buttons(panel(f)).map(b=>b.text),['Show in Finder']);
  }finally{f.build.dispose();}
 });
 test(`BE shape (${op}): a raw-task response and a re-read view without the undo field never bring the control back`,async()=>{
  const f=await appliedAll(op==='undo'?'none':'undo-incomplete',(call,self)=>{if(call.path===path){observe(self,undefined);return envelope(RAW_TASK(op==='abandon'?'abandoned':'undone'));}});try{
   op==='undo'?self(f).request():f.gates.undo.request(op);await f.gates.undo.confirm();
   assert.deepEqual(f.gates.undo.control(),{kind:after});assert.deepEqual(buttons(panel(f)).map(b=>b.text),['Show in Finder'],'no Undo, Resume or Abandon');
   f.gates.undo.request();f.gates.undo.request('resume');f.gates.undo.request('abandon');await f.gates.undo.confirm();assert.equal(undoPosts(f).length,1,'never resent');
  }finally{f.build.dispose();}
 });
 test(`BE shape (${op}): a failed re-read after a confirmed success keeps it locked, nothing resent`,async()=>{
  let fail=false;
  const f=await appliedAll(op==='undo'?'none':'undo-incomplete',(call)=>{if(call.path===path){fail=true;return envelope(RAW_TASK(op==='abandon'?'abandoned':'undone'));}if(fail&&call.path==='/coding/build/task')return envelope('task read failed',500);});try{
   op==='undo'?self(f).request():f.gates.undo.request(op);const ok=await f.gates.undo.confirm();void ok;
   assert.equal(f.build.getSnapshot().stale,true,'the re-read failed, so the old view (pre-success) is still on screen');
   assert.deepEqual(f.gates.undo.control(),{kind:after},'the confirmed receipt wins over the stale pre-success view');
   assert.deepEqual(buttons(panel(f)).map(b=>b.text),['Show in Finder'],'no Undo, Resume or Abandon');
   f.gates.undo.request();f.gates.undo.request('resume');f.gates.undo.request('abandon');await f.gates.undo.confirm();await f.build.refresh();
   assert.equal(undoPosts(f).length,1,'never resent');
   fail=false;observe(f,after);await f.build.refresh();assert.deepEqual(f.gates.undo.control(),{kind:after},'a later good read agrees');
  }finally{f.build.dispose();}
 });
}
/* ---- r3 CR MED-1: the receipt wins only over a stale pre-success view (and an older server's none) ---- */
const LATER:[string,unknown][]=[['unknown','unknown'],["'x'",{state:'x'}],['null',null],['undo-incomplete','undo-incomplete']];
for(const [op,path,after] of [['undo','/coding/tasks/undo-apply','undone'],['resume','/coding/tasks/undo-resume','undone'],['abandon','/coding/tasks/undo-abandon','abandoned']] as const){
 for(const [name,later] of LATER){
  test(`r3 MED-1 (${op}): failed re-read keeps the receipt; a later successful read of ${name} wins and clears it; a stale flip never restores it`,async()=>{
   let fail=false;
   const f=await appliedAll(op==='undo'?'none':'undo-incomplete',(call)=>{if(call.path===path){fail=true;return envelope(RAW_TASK(op==='abandon'?'abandoned':'undone'));}if(fail&&call.path==='/coding/build/task')return envelope('task read failed',500);});try{
    op==='undo'?self(f).request():f.gates.undo.request(op);await f.gates.undo.confirm();
    assert.equal(f.build.getSnapshot().stale,true);assert.deepEqual(f.gates.undo.control(),{kind:after},'receipt wins over the stale pre-success view');
    fail=false;observe(f,later);await f.build.refresh();assert.equal(f.build.getSnapshot().stale,false,'a successful read');
    const html=panel(f);
    if(later==='undo-incomplete'){
     assert.deepEqual(f.gates.undo.control(),{kind:'incomplete',enabled:true},'the live half-finished view offers Resume/Abandon again');
     assert.deepEqual(buttons(html).map(b=>b.text),['Show in Finder','Resume undo','Abandon undo']);
    }else{
     assert.deepEqual(f.gates.undo.control(),{kind:'unavailable'},'MUST (c): live unknown/malformed is the empty fail-safe');
     assert.deepEqual(buttons(html).map(b=>b.text),['Show in Finder']);assert.doesNotMatch(html,/zer0-review-undo-line|role="alert"|isn&#x27;t working|may not have finished|Apply undone|Undo abandoned/,'no line: neither the false success nor an error');
     assert.equal(f.build.getSnapshot().error,null);
    }
    assert.equal(undoPosts(f).length,1,'nothing resent by itself');
    fail=true;await f.build.refresh();assert.equal(f.build.getSnapshot().stale,true,'a later stale flip');
    const k=f.gates.undo.control().kind;assert.notEqual(k,after,'the cleared receipt never comes back over a view that contradicted it');
    assert.deepEqual(f.gates.undo.control(),later==='undo-incomplete'?{kind:'incomplete',enabled:false}:{kind:'unavailable'});
   }finally{f.build.dispose();}
  });
 }
 test(`r3 MED-1 (${op}): failed re-read, then a successful older-server none keeps the receipt, then a stale read still shows it`,async()=>{
  let fail=false;
  const f=await appliedAll(op==='undo'?'none':'undo-incomplete',(call)=>{if(call.path===path){fail=true;return envelope(RAW_TASK(op==='abandon'?'abandoned':'undone'));}if(fail&&call.path==='/coding/build/task')return envelope('task read failed',500);});try{
   op==='undo'?self(f).request():f.gates.undo.request(op);await f.gates.undo.confirm();
   assert.deepEqual(f.gates.undo.control(),{kind:after});
   fail=false;observe(f,undefined);await f.build.refresh();assert.equal(f.build.getSnapshot().stale,false);
   assert.deepEqual(f.gates.undo.control(),{kind:after},'an older server\u2019s none never undoes the receipt');
   fail=true;await f.build.refresh();assert.equal(f.build.getSnapshot().stale,true);
   assert.deepEqual(f.gates.undo.control(),{kind:after},'still the receipt');assert.deepEqual(buttons(panel(f)).map(b=>b.text),['Show in Finder']);
   assert.equal(undoPosts(f).length,1);
  }finally{f.build.dispose();}
 });
 test(`r3 LOW-2 (${op}): a failed re-read after a confirmed success never shows refresh's raw text, now or on a retry`,async()=>{
  let fail=false;
  const f=await appliedAll(op==='undo'?'none':'undo-incomplete',(call)=>{if(call.path===path){fail=true;return envelope(RAW_TASK(op==='abandon'?'abandoned':'undone'));}if(fail&&call.path==='/coding/build/task')return envelope('task read failed ENOENT /Users/x/secret',500);});try{
   op==='undo'?self(f).request():f.gates.undo.request(op);await f.gates.undo.confirm();
   const check=(when:string)=>{const s=f.build.getSnapshot();assert.equal(s.stale,true);assert.equal(s.error,null,`${when}: no raw refresh error`);
    assert.ok(!JSON.stringify([s.error,s.notice,panel(f)]).match(/task read failed|ENOENT|secret/),`${when}: no server text anywhere`);};
   check('after the confirmed success');assert.equal(f.build.getSnapshot().notice,BUILD_NOTICE_COPY.done);
   await f.build.refresh();check('after a failed retry');
   fail=false;observe(f,after);await f.build.refresh();assert.equal(f.build.getSnapshot().stale,false);assert.equal(f.build.getSnapshot().error,null);
   fail=true;await f.build.refresh();assert.notEqual(f.build.getSnapshot().error,null,'quiet only until the next successful read; ordinary read errors are unchanged afterwards');
  }finally{f.build.dispose();}
 });
}
for(const [op,path] of [['resume','/coding/tasks/undo-resume'],['abandon','/coding/tasks/undo-abandon']] as const){
 test(`r3 MED-1 (${op}): a successful post-success re-read that still says undo-incomplete is live and offers Resume/Abandon again`,async()=>{
  const f=await appliedAll('undo-incomplete',(call)=>{if(call.path===path)return envelope(RAW_TASK('undone'));});try{
   f.gates.undo.request(op);await f.gates.undo.confirm();assert.equal(f.build.getSnapshot().stale,false);
   assert.deepEqual(f.gates.undo.control(),{kind:'incomplete',enabled:true},'the live view wins over the receipt');assert.equal(undoPosts(f).length,1,'nothing resent by itself');
  }finally{f.build.dispose();}
 });
}
test('r3 LOW-2: a non-Undo read failure keeps its existing behaviour (scope pin)',async()=>{
 let fail=false;const f=await appliedAll('none',(call)=>{if(fail&&call.path==='/coding/build/task')return envelope('task read failed',500);});try{
  fail=true;await f.build.refresh();assert.equal(f.build.getSnapshot().stale,true);assert.notEqual(f.build.getSnapshot().error,null,'ordinary reads are unchanged by this lane');
 }finally{f.build.dispose();}
 let failG=false;const g=await fixture(()=>'review',call=>{if(call.path==='/coding/tasks/review'){failG=true;return envelope({id:'task_a'});}if(failG&&call.path==='/coding/build/task')return envelope('task read failed',500);});try{
  g.build.prepareAction('review');assert.equal(g.build.getSnapshot().review?.action,'review');assert.equal(await g.build.confirmAction(),true);
  assert.equal(g.build.getSnapshot().stale,true);assert.notEqual(g.build.getSnapshot().error,null,'a non-Undo success with a failed re-read is unchanged');
 }finally{g.build.dispose();}
});
/** A hand-driven build: the snapshot after the confirmed receipt is exactly what the test sets (no fixture reads). */
async function handBuild(after:(snap:any)=>any){
 const {UndoApplyFlow}=await import('../src/zer0/gates/undoApply');
 const task={id:'task_a',projectId:'cp_fixture',status:'merged',active:false,bindingDigest:DIGEST,undo:{state:'undo-incomplete'}};
 let snap:any={task,projectId:'cp_fixture',uncertain:null,busy:false,review:null,notice:null,error:null,stale:false};
 const build:any={getSnapshot:()=>snap,canAct:()=>!snap.stale&&!snap.busy,dismissReview(){snap={...snap,review:null};},
  prepareAction(action:string){snap={...snap,review:{action,id:snap.task.id,digest:snap.task.bindingDigest}};},
  confirmAction:async()=>{snap={...after(snap),review:null};return true;}};
 return {flow:new UndoApplyFlow(build),task,set:(next:(snap:any)=>any)=>{snap=next(snap);}};
}
for(const op of ['resume','abandon'] as const){
 const kind=op==='abandon'?'abandoned':'undone';
 test(`r3 MED-1 (${op}): the receipt is live-overridden only by a successful NEW read: same view object (no read landed) keeps it`,async()=>{
  const {flow}=await handBuild(s=>({...s}));flow.request(op);await flow.confirm();
  assert.deepEqual(flow.control(),{kind},'no new read: the pre-success undo-incomplete object never re-offers Resume/Abandon');
 });
 test(`r3 MED-1 (${op}): a stale view never overrides the receipt, even a different object (e.g. a partial read)`,async()=>{
  const {flow}=await handBuild(s=>({...s,stale:true,task:{...s.task,undo:{state:'unknown'}}}));flow.request(op);await flow.confirm();
  assert.deepEqual(flow.control(),{kind},'stale: the receipt still wins');
 });
 test(`r3 MED-1 (${op}): once a live read clears the receipt, a controller-level unknown Undo outcome for this task still latches`,async()=>{
  const {flow,set}=await handBuild(s=>({...s}));flow.request(op);await flow.confirm();assert.deepEqual(flow.control(),{kind});
  set(s=>({...s,task:{...s.task,undo:{state:'undo-incomplete'}},uncertain:{action:op==='abandon'?'undo-abandon':'undo-resume',id:'task_a'}}));
  assert.deepEqual(flow.control(),{kind:'unconfirmed'},'never offered again while the outcome is unknown');
 });
}
/** The plain Undo trigger (request without op) for the shared BE-shape tests. */
function self(f:F){return {request:()=>f.gates.undo.request()};}

/* ---- CR MUST-hold pins for r2 (a miss is a MED) ---- */
const OPS=[[undefined,'none','Undo'],['resume','undo-incomplete','Resume undo'],['abandon','undo-incomplete','Abandon']] as const;
test('CR MUST (a)+(b): every confirm (Undo, Resume, Abandon) has default focus on Cancel only, and Return on Cancel never runs the action',async()=>{
 for(const [op,state,go] of OPS){
  const f=await applied(state);try{
   f.gates.undo.request(op);assert.deepEqual(f.gates.undo.control(),op?{kind:'confirm',op}:{kind:'confirm'});
   const b=buttons(panel(f)).filter(x=>x.text==='Cancel'||x.text===go);
   assert.deepEqual(b.map(x=>[x.text,x.focus]),[['Cancel',true],[go,false]],`${go}: Cancel first and the only default focus, whatever the action's style`);
   const group=UndoConfirm({busy:false,folder:'todo-app',op,onCancel:()=>f.gates.undo.cancel(),onConfirm:()=>void f.gates.undo.confirm()}) as React.ReactElement<any>;
   const cancel=nodes(group).find(e=>e.type==='button'&&e.props.children==='Cancel')!;
   assert.equal(press('Enter',cancel,group),false);await tick();
   assert.deepEqual(f.gates.undo.control(),state==='none'?{kind:'undo',enabled:true}:{kind:'incomplete',enabled:true},`${go}: Return on Cancel cancels`);
   assert.equal(undoPosts(f).length,0,`${go}: Return on Cancel sends nothing`);
  }finally{f.build.dispose();}
 }
 const src=readFileSync(new URL('../src/zer0/gates/ReviewPanel.tsx',import.meta.url),'utf8');
 assert.match(src,/useEffect\(\(\)=>\{if\(control\.kind==='confirm'\)cancel\.current\?\.focus\(\);\},\[control\.kind\]\);/,'the mounted confirm focuses Cancel for every op');
 assert.equal((src.match(/data-default-focus/g)??[]).length,1,'only Cancel carries the default-focus marker');
});
test('CR MUST (c): unknown or malformed server state shows no controls and no line',async()=>{
 for(const state of ['unknown',{state:'resumable'},'x',null] as unknown[]){
  const f=await applied();try{observe(f,state);await f.build.refresh();const html=panel(f,true);
   assert.deepEqual(buttons(html).map(b=>b.text),['Show in Finder']);assert.doesNotMatch(html,/zer0-review-undo-line|role="alert"|isn&#x27;t working|may not have finished/);
   assert.equal(f.build.getSnapshot().error,null);
  }finally{f.build.dispose();}
 }
});
test('CR MUST (d): no raw server text on any Undo/Resume/Abandon path, including the 400 and 403 bodies',async()=>{
 const bodies:[number,string,string[]][]=[
  [400,'Undo Apply requires explicit confirmation.',['explicit confirmation','requires']],
  [400,'Undo resume requires explicit confirmation.',['explicit confirmation','requires']],
  [400,'Undo abandon requires explicit confirmation.',['explicit confirmation','requires']],
  [403,'Coding permission denied: coding.candidate.merge is not granted for cp_fixture.',['permission','coding.candidate.merge','cp_fixture','granted']],
  [409,'There is no unfinished Undo to resume; nothing was changed.',['unfinished','nothing was changed']],
  [409,'Undo abandon was refused because the project approval or its record changed; nothing was changed.',['approval','record changed']],
  [500,'Error: ENOENT /Users/example/.zeroos/coding/undo/task_a.json',['ENOENT','/Users','.zeroos','task_a.json']],
 ];
 for(const [op,state] of OPS)for(const [code,text,leaks] of bodies){
  const f=await applied(state,()=>envelope(text,code));try{
   f.gates.undo.request(op);await f.gates.undo.confirm();
   const s=f.build.getSnapshot(),html=panel(f),shown=[html,String(s.error),String(s.notice)].join(' ');
   assert.ok(!shown.includes(text),`${op??'undo'} ${code}: body shown`);for(const w of leaks)assert.ok(!shown.includes(w),`${op??'undo'} ${code}: "${w}" leaks`);
   assert.equal(s.error,code>=500?UNKNOWN:ADMIN,`${op??'undo'} ${code}`);
  }finally{f.build.dispose();}
 }
});
test('CR LOW-3: an unknown Undo-family outcome shows only the Undo line; other actions keep the generic notice',async()=>{
 for(const [op,state] of OPS){
  const f=await applied(state,()=>envelope('gateway lost',503));try{
   f.gates.undo.request(op);await f.gates.undo.confirm();const s=f.build.getSnapshot();
   assert.equal(s.notice,null,'no "This may not have finished…"');assert.equal(s.error,UNKNOWN);
   assert.equal((panel(f).match(/may not have finished/g)??[]).length,1,'one line in the panel');
  }finally{f.build.dispose();}
 }
 const g=await fixture(()=>'review',call=>{if(call.path==='/coding/tasks/review')return envelope('gateway lost',503);});try{
  g.build.prepareAction('review');assert.equal(g.build.getSnapshot().review?.action,'review');await g.build.confirmAction();
  assert.equal(g.build.getSnapshot().notice,BUILD_NOTICE_COPY.unknown('todo-app'),'a non-Undo action still says it plainly');
 }finally{g.build.dispose();}
});
