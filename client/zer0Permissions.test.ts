import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductClient } from '../src/zer0/api/productClient';
import { NavigationController } from '../src/zer0/state/presentation';
import { OwnerReviewController, normalAccessReason } from '../src/zer0/state/ownerReviewController';
import type { ExecutionDetail, PermissionView, PendingAccess, GrantBody } from '../src/zer0/api/productTypes';
const ws='ws_11111111-1111-4111-8111-111111111111',wt='wt_22222222-2222-4222-8222-222222222222',ce='ce_33333333-3333-4333-8333-333333333333',cg='cg_44444444-4444-4444-8444-444444444444',ca='ca_55555555-5555-4555-8555-555555555555';
const sha='a'.repeat(64),preview='b'.repeat(64);
const access=():PendingAccess=>({requestId:ca,executionId:ce,relativePath:'src/<literal>.ts',operation:'edit',extent:'file',profileId:null,reason:'Stored <reason>',sourcePeRevision:1,state:'pending',acknowledged:false,peRevision:2,decision:null,acknowledgementPending:false,completionPending:false,decisionPreview:{peRevision:2,operations:['edit'],scopes:[{id:ca,kind:'file',path:'src/<literal>.ts'}],checkProfiles:[],previewDigest:preview}});
const canonical=():ExecutionDetail=>({executionId:ce,threadId:wt,turnId:'wu_66666666-6666-4666-8666-666666666666',threadRevision:1,requestText:'Fixture request',phase:'terminal',outcome:'awaiting_access',publicationAcknowledged:true,previousExecutionId:null,selection:{provider:'fixture',model:'scripted',runtime:'fixture',mode:'coding',maxTokens:1024,temperature:0},budget:{generations:1,tools:0,checks:0,pendingAccess:1,dispatchDeadline:1},answer:null,pause:null,live:false,stopTarget:null,historyInert:false,workspaceIsolated:false,scopeBlocked:false,recovery:{callerSettled:false,workspaceAction:null,checkBlocked:false,requiresOwnerReview:false},pendingAccess:access()});
const permissions=():PermissionView=>({workspaceId:ws,peRevision:2,rootBinding:sha,profiles:[],profileAvailability:'unavailable',grants:{items:[],nextCursor:null}});
const envelope=(data:unknown)=>new Response(JSON.stringify({ok:true,data}));
async function setup(handler?:(url:URL,init?:RequestInit)=>Promise<Response|null>){
 const calls:{url:URL;init?:RequestInit;body:Record<string,unknown>|null}[]=[],view=permissions(),detail=canonical();let offline=false,sessionChanged=false;
 const requestFetch:typeof fetch=async(input,init)=>{
  const url=new URL(String(input));calls.push({url,init,body:init?.body?JSON.parse(String(init.body)) as Record<string,unknown>:null});const special=await handler?.(url,init);if(special)return special;
  if(url.pathname==='/health'){if(offline)throw new TypeError('offline');return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:!sessionChanged}));}
  if(url.pathname==='/session')return new Response(null,{status:204});if(url.pathname==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture('ready', true)));
  if(url.pathname==='/coding/product/workspaces')return envelope({items:[{kind:'workspace',id:ws,label:'Fixture Project',registeredAt:1,rootBinding:sha,matchingCodingProjectIds:[],grantIds:view.grants.items.filter(g=>g.revokedAt===null).map(g=>g.id),grantCount:view.grants.items.filter(g=>g.revokedAt===null).length,grantIdsTruncated:false,authorityState:view.grants.items.some(g=>g.revokedAt===null)?'active':'none',workState:'available'}],nextCursor:null});
  if(url.pathname==='/coding/product/threads')return envelope({items:[{id:wt,workspaceId:ws,revision:1,turnCount:1,lastTurnId:detail.turnId,lastExecutionId:ce}],nextCursor:null});
  if(url.pathname==='/coding/product/executions')return envelope({items:[{turnId:detail.turnId,executionId:ce,threadId:wt,turnState:'awaiting_access',phase:'terminal',outcome:'awaiting_access',publicationAcknowledged:true,previousExecutionId:null,requestPreview:'Fixture',requestPreviewTruncated:false}],nextCursor:null});
  if(url.pathname==='/coding/product/execution')return envelope(detail);
  if(url.pathname==='/permissions/coding')return envelope(view);
  if(url.pathname==='/permissions/coding/grants'){const body=JSON.parse(String(init?.body)) as GrantBody;view.peRevision++;view.grants.items.push({id:body.grantId,source:'caller',revision:view.peRevision,operations:body.operations,scopes:body.scopes,checkProfiles:body.checkProfiles,grantedAt:3,revokedAt:null});return envelope({workspaceId:ws,grantId:body.grantId,revision:view.peRevision,peRevision:view.peRevision,created:true});}
  if(url.pathname==='/permissions/coding/revoke-grant'){view.peRevision++;const g=view.grants.items.find(g=>g.id===calls.at(-1)!.body!.grantId)!;g.revokedAt=4;g.revision=view.peRevision;return envelope({workspaceId:ws,grantId:g.id,revision:g.revision,peRevision:view.peRevision,revokedAt:4});}
  if(url.pathname==='/coding/product/access-decision'){const body=calls.at(-1)!.body!;detail.pendingAccess={...access(),decision:body.decision as 'accept'|'decline',state:body.decision==='accept'?'accepted':'declined',acknowledged:true,acknowledgementPending:false,completionPending:false,decisionPreview:null};return envelope({requestId:ca,decision:body.decision,state:body.decision==='accept'?'accepted':'declined',grantId:body.decision==='accept'?cg:null,peRevision:view.peRevision,acknowledged:true});}
  throw new Error('Unsupported '+url.pathname);
 };
 const product=new ProductClient(requestFetch),nav=new NavigationController(product);await nav.connect();await nav.selectWorkspace(ws);await nav.selectThread(wt);await nav.selectExecution(ce);
 const owner=new OwnerReviewController(nav,product,()=>cg);owner.attach();await owner.load();
 return {nav,owner,product,calls,view,detail,posts:()=>calls.filter(c=>c.init?.method==='POST'),offline:()=>{offline=true;},changeSession:()=>{sessionChanged=true;}};
}
const draft={operations:['read','edit'] as ('read'|'edit')[],scopes:[{id:'scope-1',kind:'subtree' as const,path:'src'}],checkProfiles:[]};

test('opening permissions and preparing/cancelling a scope review never grants; confirmation sends exact closed P10 body',async()=>{
 const f=await setup();await f.owner.openPermissions();assert.equal(f.posts().length,0);await f.owner.reviewGrant(draft);assert.equal(f.posts().length,0);assert.equal(f.owner.getSnapshot().review?.kind,'grant');f.owner.cancelReview();assert.equal(f.posts().length,0);
 await f.owner.reviewGrant(draft);await Promise.all([f.owner.confirm(),f.owner.confirm()]);assert.equal(f.posts().length,1);assert.deepEqual(f.posts()[0].body,{workspaceId:ws,grantId:cg,expectedRevision:2,rootBinding:sha,operations:['read','edit'],scopes:draft.scopes,checkProfiles:[],confirm:true});assert.equal(f.owner.getSnapshot().permissions.value?.grants.items[0].revokedAt,null);f.owner.dispose();
});
test('normal ACCEPT uses current preview/revision; DECLINE sends null preview and no authority fields',async()=>{
 for(const decision of ['accept','decline'] as const){const f=await setup();await f.owner.reviewAccess(decision);assert.equal(f.posts().length,0);await f.owner.confirm();assert.deepEqual(f.posts()[0].body,{requestId:ca,decision,expectedRevision:2,previewDigest:decision==='accept'?preview:null,confirm:true});assert.ok(f.calls.every(c=>!c.url.pathname.includes('/continue')&&!c.url.pathname.includes('/recovery/')));f.owner.dispose();}
});
test('interrupted/pre-awaiting publication is never normal approval, even with a preview or live:false',()=>{
 for(const override of [{phase:'settling'},{outcome:'interrupted_uncertain'},{publicationAcknowledged:false},{phase:'running',live:false}]){const detail={...canonical(),...override};assert.match(normalAccessReason(detail,'accept')!,/Recovery unavailable|normal publication/);assert.ok(normalAccessReason(detail,'decline'));}
});

import { grantDraftReason } from '../src/zer0/state/ownerReviewController';
const drain=()=>new Promise(resolve=>setImmediate(resolve));
test('caller revoke requires its own visible review and preserves revoked truth with exact P10 body',async()=>{
 const f=await setup();await f.owner.reviewGrant(draft);await f.owner.confirm();await f.owner.reviewRevoke(cg);assert.equal(f.owner.getSnapshot().review?.kind,'revoke');assert.equal(f.posts().length,1);await f.owner.confirm();assert.deepEqual(f.posts()[1].body,{workspaceId:ws,grantId:cg,expectedRevision:3,confirm:true});assert.equal(f.owner.getSnapshot().permissions.value?.grants.items[0].revokedAt,4);await f.owner.reviewRevoke(cg);assert.equal(f.owner.getSnapshot().review,null);assert.equal(f.posts().length,2);f.owner.dispose();
});
test('legacy root/workspace grants display but cannot use the caller revoke endpoint',async()=>{
 const f=await setup();f.view.grants.items.push({id:'wg_legacy',source:'workspace',revision:1,operations:['read'],scopes:[{id:null,kind:'root',path:''}],checkProfiles:[],grantedAt:1,revokedAt:null});await f.owner.load();await f.owner.reviewRevoke('wg_legacy');assert.equal(f.owner.getSnapshot().review,null);assert.equal(f.posts().length,0);f.owner.dispose();
});
test('stale PE revision or ACCESS preview is reread before POST and requires a new review',async()=>{
 const f=await setup();await f.owner.reviewGrant(draft);f.view.peRevision++;await f.owner.confirm();assert.equal(f.posts().length,0);assert.equal(f.owner.getSnapshot().action.phase,'refused');assert.match(f.owner.getSnapshot().message!,/source changed|Refresh/);f.owner.dispose();
 const a=await setup();await a.owner.reviewAccess('accept');a.detail.pendingAccess={...access(),peRevision:3,decisionPreview:{...access().decisionPreview!,peRevision:3,previewDigest:'c'.repeat(64)}};await a.owner.confirm();assert.equal(a.posts().length,0);assert.equal(a.owner.getSnapshot().review,null);a.owner.dispose();
});
test('durable same-decision completion uses null preview and no second grant, including a revoked grant',async()=>{
 for(const decision of ['accept','decline'] as const){const f=await setup();f.detail.pendingAccess={...access(),decision,state:decision==='accept'?'accepted':'declined',acknowledged:true,completionPending:true,decisionPreview:null};f.view.grants.items.push({id:cg,source:'caller',revision:2,operations:['edit'],scopes:[{id:ca,kind:'file',path:access().relativePath}],checkProfiles:[],grantedAt:1,revokedAt:2});await f.nav.selectExecution(ce);await f.owner.reviewAccess(decision);assert.equal(f.owner.getSnapshot().review?.kind,'access');assert.equal((f.owner.getSnapshot().review as {completion:boolean}).completion,true);await f.owner.confirm();assert.deepEqual(f.posts()[0].body,{requestId:ca,decision,expectedRevision:2,previewDigest:null,confirm:true});assert.ok(f.calls.every(c=>!c.url.pathname.endsWith('/grants')&&!c.url.pathname.includes('/continue')));assert.equal(f.view.grants.items[0].revokedAt,2);f.owner.dispose();}
});
test('CHECK fresh acceptance is never offered despite a server preview; Decline remains a normal decision',async()=>{
 const f=await setup();f.detail.pendingAccess={...access(),operation:'check',profileId:'fixed',decisionPreview:{...access().decisionPreview!,operations:['check']}};await f.nav.selectExecution(ce);assert.match(f.owner.accessReason('accept')!,/CHECK ACCESS acceptance is unavailable/);await f.owner.reviewAccess('accept');assert.equal(f.owner.getSnapshot().review,null);await f.owner.reviewAccess('decline');await f.owner.confirm();assert.equal(f.posts()[0].body!.previewDigest,null);assert.equal(f.posts()[0].body!.decision,'decline');f.owner.dispose();
});
test('new grants reject blanket root/wildcard/absolute paths and unavailable or invented CHECK profiles',()=>{
 const v=permissions();for(const path of ['', '.', '/', '../x','src/.git/config','*.ts','C:\\private'])assert.ok(grantDraftReason({...draft,scopes:[{id:'s',kind:'subtree',path}]},v));
 assert.ok(grantDraftReason({...draft,operations:[]},v));assert.ok(grantDraftReason({...draft,operations:['check'],checkProfiles:[]},v));
 assert.ok(grantDraftReason({...draft,operations:['check'],checkProfiles:[{id:'invented',revision:1,sha256:sha,inputScopeIds:['scope-1']}]},v));
 v.profileAvailability='available';v.profiles=[{id:'fixed',revision:1,sha256:sha,checkKind:'typecheck',available:true}];const valid={...draft,operations:['read','check'] as ('read'|'check')[],checkProfiles:[{id:'fixed',revision:1,sha256:sha,inputScopeIds:['scope-1']}]};assert.equal(grantDraftReason(valid,v),null);assert.ok(grantDraftReason({...valid,checkProfiles:[{...valid.checkProfiles[0],inputScopeIds:['foreign']}]},v));
});
test('Project/task switch and reconnect invalidate reviews; old confirmation cannot POST',async()=>{
 for(const action of ['project','task','reconnect'] as const){const f=await setup();await f.owner.reviewAccess('accept');if(action==='project')await f.nav.selectWorkspace(ws);else if(action==='task')await f.nav.selectThread(wt);else await f.nav.connect();assert.equal(f.owner.getSnapshot().review,null);await f.owner.confirm();assert.equal(f.posts().length,0);f.owner.dispose();}
});
test('lost grant reply reconciles by exact canonical ID/scope; never automatically retries POST',async()=>{
 const f=await setup(async(u,init)=>{if(u.pathname!=='/permissions/coding/grants')return null;const b=JSON.parse(String(init?.body)) as GrantBody;f.view.peRevision++;f.view.grants.items.push({id:b.grantId,source:'caller',revision:f.view.peRevision,operations:b.operations,scopes:b.scopes,checkProfiles:b.checkProfiles,grantedAt:3,revokedAt:null});throw new TypeError('lost response');});
 await f.owner.reviewGrant(draft);await f.owner.confirm();assert.equal(f.posts().length,1);assert.equal(f.owner.getSnapshot().action.phase,'confirmed');assert.match(f.owner.getSnapshot().message!,/Grant verified/);await f.owner.load();await f.nav.connect();assert.equal(f.posts().length,1);f.owner.dispose();
});
test('an unconfirmed grant can only retry its explicit reviewed frozen same-action body',async()=>{
 let fail=true;const f=await setup(async u=>{if(u.pathname==='/permissions/coding/grants'&&fail){fail=false;throw new TypeError('lost before receipt');}return null;});await f.owner.reviewGrant(draft);await f.owner.confirm();assert.equal(f.owner.getSnapshot().action.phase,'uncertain');assert.equal(f.posts().length,1);await f.owner.load();assert.equal(f.posts().length,1);await f.owner.reviewSameAction();assert.equal(f.owner.getSnapshot().review?.retry,true);assert.equal(f.posts().length,1);await f.owner.confirm();assert.equal(f.posts().length,2);assert.deepEqual(f.posts()[0].body,f.posts()[1].body);f.owner.dispose();
});
test('cancel during an asynchronous preparation cannot reopen a hidden grant review',async()=>{
 let hold=false,release:(r:Response)=>void=()=>{};const f=await setup(async u=>hold&&u.pathname==='/permissions/coding'?new Promise<Response>(resolve=>{release=resolve;}):null);hold=true;const reading=f.owner.reviewGrant(draft);await drain();f.owner.cancelReview();release(envelope(f.view));await reading;assert.equal(f.owner.getSnapshot().review,null);assert.equal(f.posts().length,0);f.owner.dispose();
});

import { GrantReview } from '../src/zer0/permissions/GrantReview';
import { AccessRequestCard, AccessDecisionReview } from '../src/zer0/permissions/AccessDecisionReview';
import { GrantEditor, PermissionDrawer } from '../src/zer0/permissions/PermissionDrawer';
import { TaskController } from '../src/zer0/state/taskController';
import { CallerClient } from '../src/zer0/api/connection';
import { ContextRail } from '../src/zer0/context/ContextRail';

test('P10 list pagination preserves opaque cursors and current root/revision; opening and refreshing remain GET-only',async()=>{
 const rows=Array.from({length:26},(_,i)=>({id:`cg_${String(i).padStart(8,'0')}-4444-4444-8444-444444444444`,source:'caller' as const,revision:1,operations:['read' as const],scopes:[{id:'scope',kind:'file' as const,path:`src/${i}.ts`}],checkProfiles:[],grantedAt:1,revokedAt:null}));
 const f=await setup(async u=>u.pathname==='/permissions/coding'?envelope({...permissions(),grants:{items:u.searchParams.has('cursor')?rows.slice(25):rows.slice(0,25),nextCursor:u.searchParams.has('cursor')?null:'opaque+/cursor.123'}}):null);
 await f.owner.load(true);assert.equal(f.owner.getSnapshot().permissions.value?.grants.items.length,26);const request=f.calls.find(c=>c.url.searchParams.has('cursor'))!;assert.equal(request.url.searchParams.get('cursor'),'opaque+/cursor.123');assert.deepEqual(Object.fromEntries(request.url.searchParams),{workspaceId:ws,limit:'25',cursor:'opaque+/cursor.123'});assert.equal(request.init?.credentials,'include');assert.equal(f.posts().length,0);f.owner.dispose();
});
test('stale page cursor restarts only permission GET and never carries an old review forward',async()=>{
 let stale=false;const f=await setup(async u=>{if(u.pathname!=='/permissions/coding')return null;if(u.searchParams.has('cursor')){stale=true;return new Response(JSON.stringify({ok:false,code:'STALE_VIEW'}),{status:409});}return envelope({...permissions(),peRevision:stale?3:2,grants:{items:[],nextCursor:stale?null:'opaque-old'}});});
 await f.owner.load(true);assert.equal(f.owner.getSnapshot().permissions.value?.peRevision,3);assert.equal(f.owner.getSnapshot().permissions.stale,false);assert.equal(f.owner.getSnapshot().review,null);assert.equal(f.posts().length,0);f.owner.dispose();
});
test('GET failures retain stale scoped permission records; explicit refresh clears error without any POST',async()=>{
 let fail=false;const f=await setup(async u=>fail&&u.pathname==='/permissions/coding'?new Response(JSON.stringify({ok:false,code:'SOURCE_UNAVAILABLE'}),{status:503}):null);
 fail=true;await f.owner.load();assert.equal(f.owner.getSnapshot().permissions.stale,true);assert.equal(f.owner.getSnapshot().permissions.value?.peRevision,2);await f.owner.reviewGrant(draft);assert.equal(f.owner.getSnapshot().review,null);assert.equal(f.posts().length,0);fail=false;await f.owner.load();assert.equal(f.owner.getSnapshot().permissions.stale,false);f.owner.dispose();
});
test('late permission reads or preparation cannot populate another selected Project/task',async()=>{
 let hold=false,release:(r:Response)=>void=()=>{};let signal:AbortSignal|null|undefined;
 const f=await setup(async(u,init)=>hold&&u.pathname==='/permissions/coding'?(signal=init?.signal,new Promise<Response>(resolve=>{release=resolve;})):null);hold=true;const reading=f.owner.reviewGrant(draft);await drain();await f.nav.selectThread(wt);release(envelope(f.view));await reading;assert.equal(signal?.aborted,true);assert.equal(f.owner.getSnapshot().review,null);assert.equal(f.posts().length,0);f.owner.dispose();
});
test('late confirmed POST cannot reopen a review or select the originating task after task switching',async()=>{
 let release:(r:Response)=>void=()=>{};const f=await setup(async u=>u.pathname==='/coding/product/access-decision'?new Promise<Response>(resolve=>{release=resolve;}):null);
 await f.owner.reviewAccess('decline');const pending=f.owner.confirm();await drain();await f.nav.selectThread(wt);release(envelope({requestId:ca,decision:'decline',state:'declined',grantId:null,peRevision:3,acknowledged:true}));await pending;assert.equal(f.nav.getSnapshot().selection.executionId,null);assert.equal(f.owner.getSnapshot().review,null);assert.match(f.owner.getSnapshot().message!,/earlier Project\/task/);assert.equal(f.posts().length,1);f.owner.dispose();
});
test('lost ACCESS ACK reply exposes durable same-decision completion instead of a second fresh accept',async()=>{
 let failed=true;const f=await setup(async u=>{if(u.pathname!=='/coding/product/access-decision'||!failed)return null;failed=false;f.detail.pendingAccess={...access(),decision:'accept',acknowledgementPending:true,completionPending:true,decisionPreview:null};throw new TypeError('lost ACK reply');});
 await f.owner.reviewAccess('accept');await f.owner.confirm();assert.equal(f.owner.getSnapshot().action.phase,'uncertain');assert.equal(f.posts().length,1);await f.owner.reviewSameAction();assert.equal(f.owner.getSnapshot().review?.kind,'access');assert.equal((f.owner.getSnapshot().review as {completion:boolean}).completion,true);assert.equal((f.owner.getSnapshot().review!.body as {previewDigest:string|null}).previewDigest,null);await f.owner.confirm();assert.equal(f.posts().length,2);assert.equal(f.posts()[1].body!.requestId,ca);assert.equal(f.posts()[1].body!.decision,'accept');assert.equal(f.posts()[1].body!.previewDigest,null);assert.ok(f.calls.every(c=>!c.url.pathname.endsWith('/grants')&&!c.url.pathname.includes('/continue')));f.owner.dispose();
});
test('lost revoke reply reconciles a revoked grant and cannot revive it',async()=>{
 const f=await setup(async u=>{if(u.pathname!=='/permissions/coding/revoke-grant')return null;f.view.peRevision++;f.view.grants.items[0].revokedAt=7;f.view.grants.items[0].revision=f.view.peRevision;throw new TypeError('lost revoke reply');});
 await f.owner.reviewGrant(draft);await f.owner.confirm();await f.owner.reviewRevoke(cg);await f.owner.confirm();assert.equal(f.posts().length,2);assert.equal(f.owner.getSnapshot().action.phase,'confirmed');assert.equal(f.owner.getSnapshot().permissions.value?.grants.items[0].revokedAt,7);await f.owner.reviewSameAction();assert.equal(f.owner.getSnapshot().review,null);assert.equal(f.posts().length,2);f.owner.dispose();
});
test('offline and changed session drop old confirmations; reconnect never repeats a decision',async()=>{
 const f=await setup();await f.owner.reviewGrant(draft);f.offline();await f.nav.connect();assert.equal(f.owner.getSnapshot().review,null);await f.owner.confirm();assert.equal(f.posts().length,0);f.owner.dispose();
 const s=await setup();await s.owner.reviewAccess('accept');s.changeSession();await s.nav.connect();assert.equal(s.owner.getSnapshot().review,null);assert.equal(s.nav.getSnapshot().selection.workspaceId,null);await s.owner.confirm();assert.equal(s.posts().length,0);s.owner.dispose();
});
test('scope review and editor show literal effects, fixed profiles and explicit confirmation with no default approval',async()=>{
 const f=await setup();await f.owner.reviewGrant({...draft,scopes:[{id:'scope-1',kind:'file',path:'src/<literal>.ts'}]});const modal=renderToStaticMarkup(React.createElement(GrantReview,{controller:f.owner,state:f.owner.getSnapshot()}));assert.match(modal,/Confirm scoped grant/);assert.match(modal,/Root binding/);assert.match(modal,/Expected PE revision/);assert.match(modal,/read, edit/);assert.match(modal,/file · src\/&lt;literal&gt;\.ts/);assert.doesNotMatch(modal,/<literal>|Auto-approve|Full Access/);
 const form=renderToStaticMarkup(React.createElement(GrantEditor,{controller:f.owner,value:f.view}));assert.doesNotMatch(form,/checked=""/);assert.match(form,/disabled=""/);assert.match(form,/Nothing is approved by default/);assert.match(form,/Root · existing grants only/);assert.equal(f.posts().length,0);f.owner.dispose();
});
test('normal ACCESS card separates requested/granted state and its modal escapes stored model text',async()=>{
 const f=await setup();const card=renderToStaticMarkup(React.createElement(AccessRequestCard,{controller:f.owner,navigation:f.nav.getSnapshot()}));assert.match(card,/Requested access is not granted access/);assert.match(card,/Review Accept/);assert.match(card,/Review Decline/);assert.match(card,/Stored &lt;reason&gt;/);assert.doesNotMatch(card,/Within approved scope|<reason>|Continue/);
 await f.owner.reviewAccess('decline');const modal=renderToStaticMarkup(React.createElement(AccessDecisionReview,{controller:f.owner,state:f.owner.getSnapshot()}));assert.match(modal,/Confirm ACCESS decline/);assert.match(modal,/does not claim the current target was re-observed/);assert.match(modal,/None · no fresh acceptance preview/);assert.match(modal,/src\/&lt;literal&gt;\.ts/);assert.equal(f.posts().length,0);f.owner.dispose();
});
test('interrupted ACCESS renders conditional restart/recovery guidance without enabled normal actions',async()=>{
 const f=await setup();f.detail.phase='settling';f.detail.outcome='interrupted_uncertain';f.detail.publicationAcknowledged=false;await f.nav.selectExecution(ce);const html=renderToStaticMarkup(React.createElement(AccessRequestCard,{controller:f.owner,navigation:f.nav.getSnapshot()}));assert.match(html,/Recovery unavailable in this session/);assert.match(html,/may still belong/);assert.match(html,/Restart zeroOS\/ZER0/);assert.match(html,/Recovery controls are unavailable/);assert.doesNotMatch(html,/<button|Confirm recovery|Decline now|producer is retired/);f.owner.dispose();
});
test('permission drawer and rail show actual loaded active/revoked counts, scopes and unavailable fixed profiles',async()=>{
 const f=await setup();f.view.grants.items.push({id:cg,source:'caller',revision:2,operations:['read'],scopes:[{id:'s',kind:'subtree',path:'src'}],checkProfiles:[],grantedAt:1,revokedAt:2});await f.owner.openPermissions();const drawer=renderToStaticMarkup(React.createElement(PermissionDrawer,{controller:f.owner,state:f.owner.getSnapshot()}));assert.match(drawer,/Revoked/);assert.match(drawer,/subtree · src/);assert.match(drawer,/No fixed CHECK profiles available/);assert.doesNotMatch(drawer,/Review revoke|Within approved scope/);
 const rail=renderToStaticMarkup(React.createElement(ContextRail,{tab:'Context',onSelectTab(){},overlay:false,onClose(){},project:f.nav.getSnapshot().workspaces.items[0] as never,owner:f.owner.getSnapshot(),onOpenPermissions(){}}));assert.match(rail,/0 active \/ 1 revoked loaded/);assert.match(rail,/CHECK profiles unavailable/);assert.equal(f.posts().length,0);f.owner.dispose();
});
test('pending or unresolved Owner decisions gate new Send/Continue without modifying the closed caller contract',async()=>{
 let release:(r:Response)=>void=()=>{};const f=await setup(async u=>u.pathname==='/permissions/coding/grants'?new Promise<Response>(resolve=>{release=resolve;}):null);const task=new TaskController(f.nav,f.product,new CallerClient(async()=>{throw new Error('Caller must not be reached');}));task.setOwnerActionSource(f.owner.actionReason);f.nav.setDraft('Keep draft');await f.owner.reviewGrant(draft);const pending=f.owner.confirm();await drain();assert.match(task.sendReason()!,/permission\/ACCESS decision is pending/);await task.send();assert.equal(f.nav.getSnapshot().draft,'Keep draft');assert.equal(f.posts().length,1);release(envelope({workspaceId:ws,grantId:cg,revision:3,peRevision:3,created:true}));await pending;task.dispose();f.owner.dispose();
});

test('fixed CHECK grant body uses only available server descriptors and explicitly chosen input scope IDs',async()=>{
 const f=await setup();f.view.profileAvailability='available';f.view.profiles=[{id:'fixed-typecheck',revision:1,sha256:sha,checkKind:'typecheck',available:true},{id:'fixed-tests',revision:2,sha256:preview,checkKind:'tests',available:true}];await f.owner.load();const checkDraft={operations:['read','check'] as ('read'|'check')[],scopes:[{id:'one',kind:'subtree' as const,path:'src'},{id:'two',kind:'file' as const,path:'package.json'}],checkProfiles:[{id:'fixed-tests',revision:2,sha256:preview,inputScopeIds:['two']}]};await f.owner.reviewGrant(checkDraft);await f.owner.confirm();assert.deepEqual(f.posts()[0].body,{workspaceId:ws,grantId:cg,expectedRevision:2,rootBinding:sha,...checkDraft,confirm:true});assert.doesNotMatch(JSON.stringify(f.posts()[0].body),/dependencyApprovalRefs|command|env|rootIdentity/);f.owner.dispose();
});
test('ordinary P3 refresh does not erase a review when request/revision are unchanged; changed request invalidates it',async()=>{
 const f=await setup();await f.owner.reviewAccess('accept');await f.nav.selectExecution(ce);assert.equal(f.owner.getSnapshot().review?.kind,'access');f.detail.pendingAccess={...access(),reason:'Changed stored reason'};await f.nav.selectExecution(ce);assert.equal(f.owner.getSnapshot().review,null);assert.equal(f.posts().length,0);f.owner.dispose();
});
test('Projectless New Chat still prepares a local Project-required Send while an unrelated Owner decision is unresolved',async()=>{
 const f=await setup(),nav=new NavigationController(f.product);await nav.connect();await nav.newChat();const task=new TaskController(nav,f.product,new CallerClient(async()=>{throw new Error('Caller must not be reached');}));task.setOwnerActionSource(()=> 'Permission outcome unconfirmed');nav.setDraft('Projectless draft');await task.send();assert.equal(task.getSnapshot().phase,'needs-project');assert.equal(nav.getSnapshot().draft,'Projectless draft');assert.equal(f.posts().length,0);task.dispose();f.owner.dispose();
});

test('cancel during same-action preparation cannot reopen a consequential review',async()=>{
 let lost=true,hold=false,release:(r:Response)=>void=()=>{};const f=await setup(async u=>{if(u.pathname==='/permissions/coding/grants'&&lost){lost=false;throw new TypeError('lost response');}if(hold&&u.pathname==='/permissions/coding')return new Promise<Response>(resolve=>{release=resolve;});return null;});await f.owner.reviewGrant(draft);await f.owner.confirm();assert.equal(f.owner.getSnapshot().action.phase,'uncertain');hold=true;const read=f.owner.reviewSameAction();await drain();f.owner.cancelReview();release(envelope(f.view));await read;assert.equal(f.owner.getSnapshot().review,null);assert.equal(f.posts().length,1);f.owner.dispose();
});

test('duplicate ACCESS confirmation clicks dispatch at most one decision and never automatically Continue',async()=>{
 const f=await setup();await f.owner.reviewAccess('decline');await Promise.all([f.owner.confirm(),f.owner.confirm()]);assert.equal(f.posts().length,1);assert.equal(f.posts()[0].body!.requestId,ca);assert.equal(f.posts()[0].body!.decision,'decline');assert.ok(f.calls.every(c=>!c.url.pathname.includes('/continue')&&!c.url.pathname.includes('/coding/caller/')));f.owner.dispose();
});
