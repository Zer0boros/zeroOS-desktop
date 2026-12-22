import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createProductRead} from './codingProductRead.js';
import {parseProductQuery,productPage} from './codingProductForms.js';
import {productFixture,productId} from './codingProductFixture.js';
import {readProductBytes} from './codingProductSource.js';
import {rootIdentity} from './lifecycleStoreIO.js';
const reader=createProductRead({profiles:async()=>[]});
const query=(route:any,params:Record<string,string>={})=>parseProductQuery(route,new URLSearchParams(params));
test('all nine read views return exact trusted projections without changing stores',async()=>{
 const f=await productFixture(true),paths=['coding/store.json','permissions/store.json','agent-sessions/store.json'];const before=await Promise.all(paths.map(p=>fs.readFile(f.root+'/'+p)));
 const cases:any[]=[['workspaces',{}],['threads',{workspaceId:f.ids.ws}],['executions',{threadId:f.ids.thread}],['execution',{executionId:f.ids.execution}],['activity',{executionId:f.ids.execution}],['evidence',{executionId:f.ids.execution}],['writes',{executionId:f.ids.execution}],['checks',{executionId:f.ids.execution}],['permissions',{workspaceId:f.ids.ws}]];
 for(const [route,params]of cases){const result=await reader(f.root,route,query(route,params));assert.ok(result);const bytes=JSON.stringify(result);assert.doesNotMatch(bytes,/frozenAuthorityRef|recipeRef|private-one-use|\/private\/tmp|"pid"|"pgid"|"incarnation"/);}
 const detail:any=await reader(f.root,'execution',query('execution',{executionId:f.ids.execution}));assert.equal(detail.answer,'Exact public answer');assert.equal(detail.live,false);assert.equal(detail.stopTarget,null);assert.equal(detail.outcome,'completed');
 assert.deepEqual(await Promise.all(paths.map(p=>fs.readFile(f.root+'/'+p))),before);
});
test('closed query forms bound identifiers, limits and exclusive detail parameters',()=>{
 const good=productId('ce');for(const [route,p]of [['workspaces',{limit:'51'}],['workspaces',{limit:'0'}],['workspaces',{limit:'1.5'}],['execution',{executionId:good,limit:'2'}],['writes',{executionId:good,content:'pair'}],['writes',{executionId:good,writeId:productId('ww'),cursor:'x'}],['evidence',{executionId:good,evidenceId:'a'.repeat(64)}],['checks',{executionId:good,jobId:productId('ev')}]] as any[])assert.throws(()=>query(route,p),/INVALID_REQUEST/);
 assert.equal(query('workspaces').limit,25);assert.equal(query('workspaces',{limit:'50'}).limit,50);
});
test('collection cursors reject tampering, foreign filters and changed history',async()=>{
 const f=await productFixture();for(let i=0;i<3;i++)f.c.threads.push({id:productId('wt'),workspaceId:f.ids.ws,revision:0,turns:[]});await f.save();
 const p:any=await reader(f.root,'threads',query('threads',{workspaceId:f.ids.ws,limit:'1'}));assert.equal(p.items[0].id,f.ids.thread);assert.ok(p.nextCursor);
 const next:any=await reader(f.root,'threads',query('threads',{workspaceId:f.ids.ws,limit:'1',cursor:p.nextCursor}));assert.equal(next.items[0].id,f.c.threads[1].id);
 await assert.rejects(reader(f.root,'threads',query('threads',{workspaceId:f.ids.ws,cursor:p.nextCursor+'x'})),/INVALID_REQUEST/);
 f.c.threads.push({id:productId('wt'),workspaceId:f.ids.ws,revision:0,turns:[]});await f.save();await assert.rejects(reader(f.root,'threads',query('threads',{workspaceId:f.ids.ws,cursor:p.nextCursor})),/STALE_VIEW/);
});
test('page byte caps reduce pages and never drop an oversized record silently',()=>{
 const rows=Array.from({length:5},(_,i)=>({id:i,text:'x'.repeat(60000)}));const p=productPage(rows,query('workspaces'),{route:'workspaces',root:'root',filter:null});assert.equal(p.items.length,2);assert.ok(p.nextCursor);
 assert.throws(()=>productPage([{text:'x'.repeat(140000)}],query('workspaces'),{route:'workspaces',root:'root',filter:null}),/CAPACITY/);
});
test('missing and incompatible canonical versions refuse without initialization',async()=>{
 const f=await productFixture();await fs.rm(f.root+'/permissions/store.json');await assert.rejects(reader(f.root,'workspaces',query('workspaces')),/NOT_ACTIVATED/);assert.equal(await fs.stat(f.root+'/permissions/store.json').then(()=>true,()=>false),false);
 await f.save();f.c.schemaVersion=4;delete f.c.caller;await fs.writeFile(f.root+'/coding/store.json',JSON.stringify(f.c));await assert.rejects(reader(f.root,'workspaces',query('workspaces')),/NOT_ACTIVATED/);
});
test('artifact await rejects changed execution sources and changed root identity',async()=>{
 const f=await productFixture(true);let changed=false;const r=createProductRead({profiles:async()=>[],io:{identity:rootIdentity,readBytes:async(root,p,max)=>{const b=await readProductBytes(root,p,max);if(p.includes('workspace-artifacts')&&!changed){changed=true;f.c.threads[0].revision++;await f.save();}return b;}}});await assert.rejects(r(f.root,'execution',query('execution',{executionId:f.ids.execution})),/STALE_VIEW/);
 let n=0;const moved=createProductRead({io:{readBytes:readProductBytes,identity:async root=>{const id=await rootIdentity(root);return {...id,ino:id.ino+(n++?1:0)};}}});await assert.rejects(moved(f.root,'workspaces',query('workspaces')),/STALE_VIEW/);
});
test('unacknowledged and tampered public answers never reach product detail',async()=>{
 const f=await productFixture(true);await fs.writeFile(f.root+'/coding/tasks/workspace-artifacts/'+f.execution.publicAnswerRef!.sha256,'tampered');await assert.rejects(reader(f.root,'execution',query('execution',{executionId:f.ids.execution})),/SOURCE_UNAVAILABLE/);
});
test('pause displays only its public summary and preserves stopped outcome',async()=>{const f=await productFixture(true);const {callerHash}=await import('./callerContracts.js'),{callerProposalSha}=await import('./codingCallerForms.js');const summary=await f.artifact('Read the file before proceeding.','caller-text'),checkpoint=await f.artifact(JSON.stringify({reason:'model_requested',summaryRef:summary,completedEvidenceRefs:[],unresolvedRefs:[],nextAction:'continue'}));f.execution.publicAnswerRef=null;f.execution.checkpointRef=checkpoint;f.execution.outcome='stopped';f.execution.publication.proposedOutcome='stopped';f.c.threads[0].turns[0].state='stopped';f.session.generations[0].responseKind='CONTINUATION_NEEDED';f.session.generations[0].responseRef=summary;f.execution.publication.proposalSha=callerProposalSha(f.execution);f.session.terminalResult!.outcome='stopped';f.session.terminalResult!.publicAnswerRef=null;f.session.terminalResult!.checkpointRef=checkpoint;f.session.terminalResult!.codingProposalSha=f.execution.publication.proposalSha;f.execution.publication.runtimeTerminalSha=callerHash(f.session.terminalResult);await f.save();const p:any=await reader(f.root,'execution',query('execution',{executionId:f.ids.execution}));assert.equal(p.answer,null);assert.equal(p.outcome,'stopped');assert.deepEqual(p.pause,{reason:'model_requested',summary:'Read the file before proceeding.',nextAction:'continue'});await fs.writeFile(f.root+'/coding/tasks/workspace-artifacts/'+summary.sha256,'private replacement');await assert.rejects(reader(f.root,'execution',query('execution',{executionId:f.ids.execution})),/SOURCE_UNAVAILABLE/);});
test('Runtime activity keeps its cursor recipe and rejects foreign or oversized positions',async()=>{const f=await productFixture(true);const p:any=await reader(f.root,'activity',query('activity',{executionId:f.ids.execution}));assert.equal(p.activities.at(-1).kind,'final');assert.equal(p.activities[0].id,f.ids.execution+':1');const n:any=await reader(f.root,'activity',query('activity',{executionId:f.ids.execution,cursor:p.cursor}));assert.deepEqual(n.activities,[]);await assert.rejects(reader(f.root,'activity',query('activity',{executionId:f.ids.execution,cursor:p.cursor.replace(/:\d+$/,':99999')})),/INVALID_REQUEST/);assert.doesNotMatch(JSON.stringify(p),/"state"|generations|envelope|authorityRef|incarnation/);});
test('evidence cursor binds hidden canonical source identity as well as displayed fields',async()=>{const f=await productFixture(),a=await f.evidence('first','src/a.ts');await f.evidence('second','src/b.ts');await f.save();const first:any=await reader(f.root,'evidence',query('evidence',{executionId:f.ids.execution,limit:'1'}));a.source.ino++;f.execution.evidenceRefs.find(r=>r.id===a.id)!.sha256=(await import('./callerContracts.js')).callerHash(a);await f.save();await assert.rejects(reader(f.root,'evidence',query('evidence',{executionId:f.ids.execution,cursor:first.nextCursor})),/STALE_VIEW/);});
