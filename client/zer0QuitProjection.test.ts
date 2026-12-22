import test from 'node:test';
import assert from 'node:assert/strict';
import {createReviewFixture} from './fixtures/zer0VisualReview';
import {TaskController} from '../src/zer0/state/taskController';
import {OwnerReviewController} from '../src/zer0/state/ownerReviewController';
import {QuitStatusTracker} from '../src/zer0/state/quitProjection';
import type {NavigationState} from '../src/zer0/state/presentation';
const base=await createReviewFixture('running');
function fixture(){return {nav:structuredClone(base.navigation.getSnapshot()),task:new TaskController(base.navigation).getSnapshot(),owner:new OwnerReviewController(base.navigation).getSnapshot()};}
base.dispose();
const idleNav=()=>{const nav=fixture().nav;nav.detail.value=null;nav.histories={};nav.draft='';return nav;};
function project(nav:NavigationState,task=fixture().task,owner=fixture().owner,tracker=new QuitStatusTracker()){return tracker.project(nav,task,owner,{working:{}});}
test('history and historical recovery alone are idle; only closed flags cross the bridge',()=>{
 const f=fixture();f.nav.draft='';f.nav.detail.value=null;assert.deepEqual(project(f.nav),{version:1,taskActive:false,taskAwaitingAccess:false,taskStatusUnknown:false,sendUnconfirmed:false,actionUnconfirmed:false,unsentDraft:false});
});
test('known running and stale task warnings follow fresh state without network actions',()=>{
 const f=fixture(),tracker=new QuitStatusTracker();f.nav.draft='';assert.ok(f.nav.detail.value);
 f.nav.detail.value!.phase='running';f.nav.detail.value!.outcome=null;f.nav.detail.value!.pendingAccess=null;
 assert.equal(project(f.nav,f.task,f.owner,tracker).taskActive,true);
 f.nav.detail.stale=true;assert.equal(project(f.nav,f.task,f.owner,tracker).taskStatusUnknown,true);assert.equal(project(f.nav,f.task,f.owner,tracker).taskActive,false);
 f.nav.detail.stale=false;f.nav.detail.value!.phase='terminal';f.nav.detail.value!.publicationAcknowledged=true;
 assert.equal(project(f.nav,f.task,f.owner,tracker).taskStatusUnknown,false);
});
test('recent working observation is retained as uncertainty after hiding or loss',()=>{
 const f=fixture(),tracker=new QuitStatusTracker();f.nav.detail.value=null;f.nav.draft='';
 assert.equal(tracker.project(f.nav,f.task,f.owner,{working:{ce_observed:true}}).taskActive,true);
 assert.equal(tracker.project(f.nav,f.task,f.owner,{working:{}}).taskStatusUnknown,true);
});
test('each pending receipt, Stop, permission, recovery and nonempty draft is exact local evidence',()=>{
 for(const phase of ['pending','uncertain'] as const){const nav=idleNav(),f=fixture();assert.equal(project(nav,{...f.task,phase}).sendUnconfirmed,true);
 assert.equal(project(nav,{...f.task,stop:{...f.task.stop,phase}}).actionUnconfirmed,true);
 assert.equal(project(nav,f.task,{...f.owner,action:{...f.owner.action,phase}}).actionUnconfirmed,true);}
 for(const phase of ['confirming','uncertain'] as const){const nav=idleNav(),f=fixture();assert.equal(project(nav,f.task,{...f.owner,recovery:{...f.owner.recovery,phase}}).actionUnconfirmed,true);}
 const nav=idleNav();nav.draft='  request  ';assert.equal(project(nav).unsentDraft,true);nav.draft=' \n ';assert.equal(project(nav).unsentDraft,false);
});
test('fresh pending access warns, historical settled recovery does not',()=>{
 const f=fixture();f.nav.draft='';f.nav.detail.value!.pendingAccess={state:'pending',decision:null};
 assert.equal(project(f.nav).taskAwaitingAccess,true);
 f.nav.detail.value!.pendingAccess=null;f.nav.detail.value!.phase='terminal';f.nav.detail.value!.publicationAcknowledged=true;
 assert.equal(project(f.nav).taskAwaitingAccess,false);
});
test('verified retired nonterminal history never promises live continuation or warns for history alone',()=>{
 const f=fixture();f.nav.draft='';f.nav.detail.value!.phase='running';f.nav.detail.value!.historyInert=true;f.nav.detail.value!.live=false;f.nav.detail.value!.recovery.requiresOwnerReview=true;
 const p=project(f.nav);assert.equal(p.taskActive,false);assert.equal(p.taskAwaitingAccess,false);assert.equal(p.taskStatusUnknown,false);
});
