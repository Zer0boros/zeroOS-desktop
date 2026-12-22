/** B16 follow-up re-cut (CR M-1 on bd64e05): the Undo latch bypass is attributed by error identity, never by timing.
 * Only a fault thrown by an Undo's own store/sidecar write or audit, and the only fault since that call began, lets
 * that same task's Undo-resume/abandon reconcile it. Any other writer's fault keeps the global latch until restart.
 * One process per file: the last test leaves the latch set on purpose, so it runs last. Also CR L-1 (record compare
 * sees a changed array value) and L-9 (HTTP-level undo-resume / undo-abandon routes). */
import assert from 'node:assert/strict';
import {test, after, mock} from 'node:test';
import {Readable} from 'node:stream';
import {readFileSync,writeFileSync} from 'node:fs';
import type {RouteContext} from './routes/types.js';
import {coding, fixture, fs, path, responses, permissions, home} from './codingBuild.fixture.js';
after(async()=>{coding.setUndoFaultForTests(null);await coding.prepareForShutdown().catch(()=>undefined);await fs.rm(home,{recursive:true,force:true});});
const originalRename=fs.rename;
const LATCH=/finalization failed/;
const copy=(e:Error)=>e.message===coding.UNDO_FAILED_COPY;
async function applied(created=false){
 const f=await fixture(),p=created?await coding.createCodingBuildProject({destination:home,name:'undo-latch-'+Date.now()+'-'+Math.random().toString(16).slice(2,8)}):f.project;
 const rel=created?'app/index.html':'src/output.txt';
 responses.push({action:'WRITE',path:rel,text:'applied\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:p.id,prompt:'Build synthetic Undo latch fixture'});
 await coding.reviewTask(task.id,'approve','',task.binding!.digest);
 const merged=await coding.mergeTask(task.id,task.binding!.digest);
 return {...f,p,task:merged,file:path.join(f.root,'coding/store.json'),out:path.join(p.realPath,rel)};
}
type Applied=Awaited<ReturnType<typeof applied>>;
const phase=async(f:Applied)=>(await coding.listStatus()).tasks.find(t=>t.id===f.task.id)!.undo?.phase;
const undo=(f:Applied)=>coding.undoApplyTask(f.task.id,f.task.binding!.digest,true);
const resume=(f:Applied)=>coding.resumeUndoTask(f.task.id,f.task.binding!.digest,true);
const abandon=(f:Applied)=>coding.abandonUndoTask(f.task.id,f.task.binding!.digest,true);
async function route(pathname:string,body:unknown){
 const replies:{status:number;body:any}[]=[];const req=Readable.from([JSON.stringify(body)]) as any;req.method='POST';req.headers={'content-type':'application/json'};
 const context={req,res:{setHeader:()=>{}},url:new URL('http://fixture'+pathname),sessionSecret:'synthetic-owner',readJson:async()=>body,sendJson:(_res:unknown,status:number,b:unknown)=>replies.push({status,body:b})} as unknown as RouteContext;
 // Imported late: the route module reads configuration, which must resolve under the fixture's synthetic HOME.
 const {handle}=await import('./routes/coding.js');assert.equal(await handle(context),true,pathname);return replies[0];
}
/** The Undo's own result store publication faults (an Undo-owned latch on task f). */
async function undoOwnedFault(f:Applied){
 let seen=0,fired=false;
 const m=mock.method(fs,'rename',async(from:Parameters<typeof fs.rename>[0],to:Parameters<typeof fs.rename>[1])=>{
  if(!fired&&String(to)===f.file&&++seen===2){fired=true;throw Object.assign(new Error('injected Undo store publication fault'),{code:'EIO'});}
  return originalRename(from,to);
 });
 try{await assert.rejects(undo(f),copy);}finally{m.mock.restore();}
 assert.ok(fired,'the Undo result publication fault fired');assert.equal(coding.workspaceRecoveryOwnerFailed(),true,'latched');
}

test('CR L-1: a changed array value in the task record is a record change (Undo refuses; folder as Apply left it)',async()=>{
 const f=await applied();
 coding.setUndoFaultForTests(step=>{if(step!=='audit-started')return;coding.setUndoFaultForTests(null);
  const raw=JSON.parse(readFileSync(f.file,'utf8'));const t=raw.tasks.find((x:{id:string})=>x.id===f.task.id);
  assert.ok(Array.isArray(t.evidence)&&t.evidence.length>0);t.evidence[0]={...t.evidence[0],detail:t.evidence[0].detail+' (changed)'};
  writeFileSync(f.file,JSON.stringify(raw));});
 try{await assert.rejects(undo(f),copy,'same-length array with a changed value must not compare equal');}finally{coding.setUndoFaultForTests(null);}
 assert.equal(await fs.readFile(f.out,'utf8'),'applied\n','inverse never written');
 assert.notEqual(await phase(f),'undone');
 assert.equal(coding.workspaceRecoveryOwnerFailed(),false,'a CAS conflict is a refusal, not a latch');
});

test('CR L-9: HTTP undo-resume / undo-abandon — 403 for an unknown or revoked project, 400 without confirm (nothing written), 200 when confirmed',async()=>{
 const f=await applied();
 let fired=false;coding.setUndoFaultForTests(s=>{if(s==='checked'&&!fired){fired=true;throw new Error('injected');}});
 try{await assert.rejects(undo(f),copy);}finally{coding.setUndoFaultForTests(null);}
 const before=await fs.readFile(f.file);
 for(const p of ['/coding/tasks/undo-resume','/coding/tasks/undo-abandon']){
  assert.equal((await route(p,{id:'task_missing',confirm:true})).status,403,p+': missing id fails closed');
  const r=await route(p,{id:f.task.id,candidateDigest:f.task.binding!.digest});assert.equal(r.status,400,p);assert.match(r.body.error.message,/explicit confirmation/);
  assert.deepEqual(await fs.readFile(f.file),before,p+': nothing written');
 }
 const r=await route('/coding/tasks/undo-resume',{id:f.task.id,candidateDigest:f.task.binding!.digest,confirm:true});
 assert.equal(r.status,200);assert.equal(r.body.data.undo.phase,'undone');
 const g=await applied();fired=false;coding.setUndoFaultForTests(s=>{if(s==='checked'&&!fired){fired=true;throw new Error('injected');}});
 try{await assert.rejects(undo(g),copy);}finally{coding.setUndoFaultForTests(null);}
 await permissions.revokeProject(g.p.id);
 assert.equal((await route('/coding/tasks/undo-abandon',{id:g.task.id,candidateDigest:g.task.binding!.digest,confirm:true})).status,403,'revoked project');
 const h=await applied();fired=false;coding.setUndoFaultForTests(s=>{if(s==='checked'&&!fired){fired=true;throw new Error('injected');}});
 try{await assert.rejects(undo(h),copy);}finally{coding.setUndoFaultForTests(null);}
 const a=await route('/coding/tasks/undo-abandon',{id:h.task.id,candidateDigest:h.task.binding!.digest,confirm:true});
 assert.equal(a.status,200);assert.equal(a.body.data.undo.phase,'abandoned');
});

test('M-1 (2): after an Undo fault on task A, Undo/resume/abandon of task B and a non-Undo control are refused; only A reconciles it',async()=>{
 // Same store: A is applied on a created project (its Apply is a saved version, so the folder is clean), then B is
 // a second task on that project, left review_ready.
 const a=await applied(true);
 responses.push({action:'WRITE',path:'app/second.txt',text:'b\n'},{action:'FINAL',summary:'done'});
 const b=await coding.createCodingBuildTask({projectId:a.p.id,prompt:'Build second synthetic task B'});assert.equal(b.status,'review_ready');
 const bUndo=()=>coding.undoApplyTask(b.id,b.binding!.digest,true),bResume=()=>coding.resumeUndoTask(b.id,b.binding!.digest,true),bAbandon=()=>coding.abandonUndoTask(b.id,b.binding!.digest,true);
 await undoOwnedFault(a);
 await assert.rejects(bUndo(),LATCH,'Undo of task B');
 await assert.rejects(bResume(),LATCH,'resume of task B');
 await assert.rejects(bAbandon(),LATCH,'abandon of task B');
 await assert.rejects(coding.reviewTask(b.id,'reject','',b.binding!.digest),LATCH,'a non-Undo control (review)');
 await assert.rejects(coding.discardTask(b.id),LATCH,'a non-Undo control (discard)');
 assert.equal(coding.workspaceRecoveryOwnerFailed(),true,'still latched');
 assert.equal((await coding.listStatus()).tasks.find(t=>t.id===b.id)!.status,'review_ready','B untouched');
 assert.equal((await resume(a)).undo?.phase,'undone','the owning task reconciles its own fault');
 assert.equal(coding.workspaceRecoveryOwnerFailed(),false,'cleared only by the owner');
 await assert.rejects(bUndo(),/Only an applied task/,'B controls are admitted again (and gated as usual)');
 assert.equal((await coding.reviewTask(b.id,'reject','',b.binding!.digest)).status,'rejected');
});

test('M-1 (1) CR probe regression: an unrelated workspace publication fault during a failing Undo keeps the global latch (no Undo bypass)',async()=>{
 const g=await applied(),f=await applied();
 const wire=JSON.parse(await fs.readFile(f.file,'utf8'));
 Object.assign(wire,{schemaVersion:2,workspaces:[],threads:[],writes:[],artifacts:[],reservations:[]});await fs.writeFile(f.file,JSON.stringify(wire));
 await coding.readCodingWorkspaceStore(f.root);
 let ws:Promise<unknown>|null=null;
 coding.setUndoFaultForTests(step=>{if(step==='checked'&&!ws){
  ws=coding.mutateCodingWorkspaceStore(f.root,s=>{(s.tasks as unknown[]).push({id:'bad'});}).then(()=>null,e=>e);
  throw new Error('injected undo step fault');}});
 try{await assert.rejects(undo(f),copy);}finally{coding.setUndoFaultForTests(null);}
 assert.ok((await ws as Error|null) instanceof Error,'the unrelated workspace publication faulted');
 assert.equal(coding.workspaceRecoveryOwnerFailed(),true);
 const sideBefore=await fs.readFile(path.join(f.root,'coding/undo',f.task.id+'.json'));
 await assert.rejects(resume(f),LATCH,'resume of the Undo task is refused under a foreign latch');
 await assert.rejects(abandon(f),LATCH,'abandon of the Undo task is refused under a foreign latch');
 await assert.rejects(undo(g),LATCH,'another task\'s Undo');
 assert.equal(coding.workspaceRecoveryOwnerFailed(),true,'the latch stays set');
 await assert.rejects(coding.mutateCodingWorkspaceStore(f.root,()=>{}),/required publication remains unavailable/,'workspace writes stay refused');
 assert.deepEqual(await fs.readFile(path.join(f.root,'coding/undo',f.task.id+'.json')),sideBefore,'nothing written by the refused controls');
 assert.equal(await fs.readFile(f.out,'utf8'),'applied\n');
});
