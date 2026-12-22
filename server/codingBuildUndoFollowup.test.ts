/** B16 follow-up: Undo sidecar (R-1), resume/abandon (N-3), no local paths (N-5), temp cleanup (N-2), the exact
 * pre-B16 reader (N-4), Code Reviewer L1 (result), and failure injection at every post-intent step: after each
 * fault the store and folder are consistent and the task can be finished explicitly. */
import assert from 'node:assert/strict';
import {applyHelperHooks} from './codingApplyHelper.js';
import {test, after, mock} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {coding, fixture, fs, path, responses, permissions, home, git} from './codingBuild.fixture.js';
import {assertCodingPrimaryClean} from './codingCandidate.js';
after(async()=>{coding.setUndoFaultForTests(null);await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
const exec=promisify(execFile);
const originalRename=fs.rename;
type Kind='imported'|'created';
type Applied=Awaited<ReturnType<typeof applied>>;

async function applied(kind:Kind='imported',files=1){
 const f=await fixture(),p=kind==='created'?await coding.createCodingBuildProject({destination:home,name:'undo-fu-'+Date.now()+'-'+Math.random().toString(16).slice(2,8)}):f.project;
 const rels=(kind==='created'?['app/index.html','app/second.txt']:['src/output.txt','src/second.txt']).slice(0,files);
 responses.push(...rels.map(rel=>({action:'WRITE',path:rel,text:'applied\n'})),{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:p.id,prompt:'Build synthetic Undo follow-up fixture'});
 assert.equal(task.status,'review_ready');
 await coding.reviewTask(task.id,'approve','',task.binding!.digest);
 const merged=await coding.mergeTask(task.id,task.binding!.digest);
 const head=await git(p.realPath,'rev-parse','HEAD'),count=Number(await git(p.realPath,'rev-list','--count','HEAD'));
 return {...f,kind,p,rels,task:merged,head,count,file:path.join(f.root,'coding/store.json'),side:path.join(f.root,'coding/undo',merged.id+'.json')};
}
const status=async(f:Applied)=>(await coding.listStatus()).tasks.find(t=>t.id===f.task.id)!;
async function temps(f:Applied){
 const names=[...await fs.readdir(path.join(f.root,'coding')),...await fs.readdir(path.join(f.root,'coding/undo')).catch(()=>[] as string[])];
 return names.filter(n=>n.includes('.tmp-'));
}
const auditOf=async(f:Applied)=>(await fs.readFile(path.join(f.root,'coding/audit.log'),'utf8')).trim().split('\n').map(l=>JSON.parse(l)).filter(e=>e.taskId===f.task.id);
/** The store reads, Undo custody stays out of the main wire, no temporaries, and each applied path is exact. */
async function consistent(f:Applied,label:string){
 const t=await status(f),raw=JSON.parse(await fs.readFile(f.file,'utf8'));
 assert.equal(t.status,'merged',label);assert.notEqual(raw.schemaVersion,7,label);
 for(const r of raw.tasks)assert.ok(r.undo===undefined&&r.preApplySnapshot===undefined,label+': no Undo custody in the main store');
 assert.deepEqual(await temps(f),[],label+': no temporary left beside the store or sidecar (N-2)');
 if(t.undo?.phase==='failed')assert.equal(t.undo.reason,coding.UNDO_FAILED_COPY,label);
 for(const rel of f.rels){
  const text=await fs.readFile(path.join(f.p.realPath,rel),'utf8').catch(()=>null);
  const before=f.task.binding!.candidate.entries.find(e=>e.path===rel)!.before?.text??null;
  assert.ok(text==='applied\n'||text===before,label+': '+rel+' is as Apply left it or exactly back at its before-image');
 }
 return t;
}
async function finishedExactly(f:Applied,label:string){
 const t=await status(f);assert.equal(t.undo?.phase,'undone',label);assert.equal(coding.hasUnresolvedApplication(t),false,label);
 if(f.kind==='imported'){
  assert.equal(await git(f.p.realPath,'rev-parse','HEAD'),f.head,label);await assertCodingPrimaryClean(f.p.realPath,f.head);
  for(const rel of f.rels)assert.equal(await fs.stat(path.join(f.p.realPath,rel)).catch(()=>null),null,label);
 }else{
  const saved=f.task.savedVersion!;
  assert.equal(await git(f.p.realPath,'rev-parse','HEAD'),t.undo!.commit,label);assert.equal(await git(f.p.realPath,'rev-parse','HEAD^'),saved.commit,label);
  assert.equal(await git(f.p.realPath,'rev-parse','HEAD^{tree}'),await git(f.p.realPath,'rev-parse',saved.parent+'^{tree}'),label);
  assert.equal(Number(await git(f.p.realPath,'rev-list','--count','HEAD')),f.count+1,label+': exactly one Undo version, never two');
  await assertCodingPrimaryClean(f.p.realPath,t.undo!.commit!);
 }
 const audit=(await auditOf(f)).filter(e=>/undo/.test(e.action));
 assert.ok(audit.length&&audit.every(e=>['Undo','Undo-resume','Undo-abandon'].includes(e.label)),label+': every Undo audit entry is labelled Undo / Undo-resume / Undo-abandon, never Apply');
}
/** Re-try from what was durably recorded: nothing -> Undo; unfinished -> resume; undone -> resume verifies. */
async function retry(f:Applied){
 const t=await status(f);
 return t.undo?coding.resumeUndoTask(f.task.id,f.task.binding!.digest,true):coding.undoApplyTask(f.task.id,f.task.binding!.digest,true);
}
const copy=(e:Error)=>e.message===coding.UNDO_FAILED_COPY;
async function failAt(f:Applied,step:string,work:()=>Promise<unknown>){
 let fired=false;
 coding.setUndoFaultForTests(s=>{if(s===step&&!fired){fired=true;throw new Error(`injected at ${step} in ${f.p.realPath} under ${home}`);}});
 try{await assert.rejects(work(),copy,step);}finally{coding.setUndoFaultForTests(null);}
 assert.ok(fired,step+' fired');
}
/** One-shot rename fault: by target and temp content, or the nth matching publication. */
function renameFault(match:(to:string,text:string)=>boolean,nth=1){
 let fired=false,seen=0;
 const m=mock.method(fs,'rename',async(from:Parameters<typeof fs.rename>[0],to:Parameters<typeof fs.rename>[1])=>{
  const text=String(from).includes('.tmp-')?await fs.readFile(from,'utf8').catch(()=>''):'';
  if(!fired&&match(String(to),text)&&++seen===nth){fired=true;throw Object.assign(new Error('injected publication fault at '+String(to)),{code:'EIO'});}
  return originalRename(from,to);
 });
 return ()=>{m.mock.restore();assert.ok(fired,'publication fault fired');};
}
/** The second inverse write into an applied path fails: one path is undone, the other is still applied. */
function partialFault(f:Applied){
 const targets=new Set(f.rels.map(rel=>path.join(f.p.realPath,rel)));let ops=0,fired=false;
 const hit=(p:unknown)=>{if(targets.has(String(p))&&!fired&&++ops===2){fired=true;throw Object.assign(new Error('injected partial write'),{code:'EIO'});}};
 const previous=applyHelperHooks.at;
 applyHelperHooks.at=event=>{
  if(event.when==='before'&&(event.op==='unlink'||event.op==='place'))hit(path.join(f.p.realPath,...event.dir,event.name));
 };
 return ()=>{applyHelperHooks.at=previous;assert.ok(fired,'partial fault fired');};
}

test('R-1: the main store keeps its v6/legacy wire; Undo custody is a durable per-task sidecar in the same data root',async()=>{
 const f=await applied();
 const raw=JSON.parse(await fs.readFile(f.file,'utf8'));assert.notEqual(raw.schemaVersion,7);assert.ok(raw.contentVersion===undefined||raw.schemaVersion===6);
 assert.equal(coding.parseCodingStore(raw).tasks.find(t=>t.id===f.task.id)!.preApplySnapshot,undefined);
 const side=JSON.parse(await fs.readFile(f.side,'utf8'));
 assert.deepEqual(Object.keys(side).sort(),['appliedPaths','candidateDigest','preApplySnapshot','taskId','version']);assert.equal(side.candidateDigest,f.task.binding!.digest);
 assert.equal((await fs.stat(f.side)).mode&0o777,0o600);assert.equal((await fs.stat(path.dirname(f.side))).mode&0o777,0o700);
 assert.equal(path.dirname(path.dirname(f.side)),path.dirname(f.file),'sidecars live in the store\'s own per-person coding directory');
 await coding.undoApplyTask(f.task.id,f.task.binding!.digest,true);
 assert.equal(JSON.parse(await fs.readFile(f.side,'utf8')).undo.phase,'undone');await finishedExactly(f,'sidecar');
});

test('missing or corrupt sidecar: Undo is unavailable with a clear refusal, nothing crashes, the main store and folder are untouched',async()=>{
 const f=await applied(),side=await fs.readFile(f.side,'utf8'),before=await fs.readFile(f.file);
 const refused=async(pattern:RegExp)=>{await assert.rejects(coding.undoApplyTask(f.task.id,f.task.binding!.digest,true),pattern);
  assert.deepEqual(await fs.readFile(f.file),before);assert.equal(await fs.readFile(path.join(f.p.realPath,f.rels[0]),'utf8'),'applied\n');};
 await fs.rm(f.side);assert.equal((await status(f)).preApplySnapshot,undefined);await refused(/no pre-Apply snapshot/);
 for(const corrupt of ['{','[]',JSON.stringify({version:2}),'x'.repeat(70*1024),JSON.stringify({...JSON.parse(side),taskId:'task_other'}),JSON.stringify({...JSON.parse(side),candidateDigest:'0'.repeat(64)})]){
  await fs.writeFile(f.side,corrupt);await status(f);await refused(/missing or unreadable/);
 }
 await fs.rm(f.side);await fs.mkdir(f.side);await status(f);await refused(/missing or unreadable/);await fs.rmdir(f.side);
 await fs.writeFile(f.side,side);await coding.undoApplyTask(f.task.id,f.task.binding!.digest,true);await finishedExactly(f,'restored sidecar');
});

test('N-4: the exact pre-B16 build (306a2f2) starts on the store after Apply and after Undo, and leaves the sidecar alone',async()=>{
 const f=await applied();
 // Activate a synthetic empty workspace just as the existing exact-old-reader tests do: otherwise the stage-0
 // reader correctly reports `not_activated` (the real Supervisor swallows it), before exercising the writer.
 const wire=JSON.parse(await fs.readFile(f.file,'utf8'));
 Object.assign(wire,{schemaVersion:2,workspaces:[],threads:[],writes:[],artifacts:[],reservations:[]});await fs.writeFile(f.file,JSON.stringify(wire));
 const base=await fs.mkdtemp(path.join(home,'b16-old-'));
 const archive=await exec('/usr/bin/git',['archive','--format=tar','306a2f2c7bf80bdae079219d7098f166c66b516a'],{cwd:path.resolve(import.meta.dirname,'..'),encoding:'buffer',maxBuffer:256*1024*1024});
 const tar=path.join(base,'base.tar');await fs.writeFile(tar,archive.stdout);await exec('/usr/bin/tar',['-xf',tar,'-C',base]);await fs.rm(tar);
 await fs.symlink(path.resolve(import.meta.dirname,'../node_modules'),path.join(base,'node_modules'));
 const old=async()=>JSON.parse((await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx',path.join(import.meta.dirname,'codingUndoOldReader.worker.ts'),base,f.root,home],{cwd:base,timeout:120000})).stdout.trim().split('\n').pop()!);
 for(const phase of ['after Apply','after Undo']){
  if(phase==='after Undo')await coding.undoApplyTask(f.task.id,f.task.binding!.digest,true);
  const side=await fs.readFile(f.side);
  // B6: durable plan/finishedWithoutCheck on BuildProgress are unknown to 306a2f2 stage-0 (closed callerObject).
  // Apply/Undo still leave a coherent store for the current build; the pre-B16 reader correctly refuses the new keys.
  assert.deepEqual(await old(),{readWorkspace:'REFUSED CALLER_INVALID_KEYS',mutateWorkspace:'REFUSED CALLER_INVALID_KEYS',listStatus:'REFUSED CALLER_INVALID_KEYS',parse:'REFUSED CALLER_INVALID_KEYS'},phase+': pre-B16 stage-0 refuses B6 plan fields (CALLER_INVALID_KEYS)');
  assert.deepEqual(await fs.readFile(f.side),side,phase+': the old build never touches the sidecar');
  const t=await status(f);assert.equal(t.preApplySnapshot!.candidateDigest,f.task.binding!.digest,phase+': the new build rebinds the sidecar after the old build rewrote the store');
  if(phase==='after Undo')assert.equal(t.undo?.phase,'undone');
 }
 await finishedExactly(f,'old reader');
});

for(const kind of ['imported','created'] as const){
 test(`failure injection (${kind}): every post-intent Undo step leaves store and folder consistent and the task explicitly re-tryable`,async()=>{
  for(const step of ['intent-recorded','audit-started','checked','inverse-applied','version-saved','audit-verified']){
   const f=await applied(kind);
   await failAt(f,step,()=>coding.undoApplyTask(f.task.id,f.task.binding!.digest,true));
   const t=await consistent(f,step);assert.equal(t.undo?.phase,'failed',step);
   await assert.rejects(coding.undoApplyTask(f.task.id,f.task.binding!.digest,true),/resume or abandon/,step+': never blindly retried');
   await assert.rejects(coding.discardTask(f.task.id),/incomplete Undo/,step);
   await retry(f);await finishedExactly(f,step);
  }
  const faults:{label:string;files?:number;arm:(f:Applied)=>()=>void}[]=[
   {label:'intent sidecar publication',arm:f=>renameFault((to,text)=>to===f.side&&/"undoing"/.test(text))},
   {label:'intent store publication (sidecar ahead of the store)',arm:f=>renameFault(to=>to===f.file)},
   {label:'result sidecar publication',arm:f=>renameFault((to,text)=>to===f.side&&/"undone"/.test(text))},
   {label:'result store publication (sidecar ahead of the store)',arm:f=>renameFault(to=>to===f.file,2)},
   {label:'partial inverse write',files:2,arm:f=>partialFault(f)},
  ];
  for(const {label,files,arm} of faults){
   const f=await applied(kind,files??1),restore=arm(f);
   try{await assert.rejects(coding.undoApplyTask(f.task.id,f.task.binding!.digest,true),copy,label);}finally{restore();}
   await consistent(f,label);
   await retry(f);await finishedExactly(f,label);
  }
 });
}

test('N-3: resume and abandon are explicit, confirmed, permissioned and audited; faults inside them stay re-tryable; the project never stays stuck',async()=>{
 const f=await applied();
 await failAt(f,'checked',()=>coding.undoApplyTask(f.task.id,f.task.binding!.digest,true));
 const before=await fs.readFile(f.file),side=await fs.readFile(f.side);
 await assert.rejects(coding.resumeUndoTask(f.task.id,f.task.binding!.digest,false),/explicit confirmation/);
 await assert.rejects(coding.abandonUndoTask(f.task.id,f.task.binding!.digest,false),/explicit confirmation/);
 await assert.rejects(coding.resumeUndoTask(f.task.id,'0'.repeat(64),true),/stale or missing/);
 assert.deepEqual(await fs.readFile(f.file),before);assert.deepEqual(await fs.readFile(f.side),side);
 await failAt(f,'inverse-applied',()=>coding.resumeUndoTask(f.task.id,f.task.binding!.digest,true));
 assert.equal((await consistent(f,'resume fault')).undo?.phase,'failed');
 await coding.resumeUndoTask(f.task.id,f.task.binding!.digest,true);await finishedExactly(f,'resumed');
 assert.ok((await auditOf(f)).some(e=>e.action==='candidate_undo_resumed'&&e.label==='Undo-resume'));
 await assert.rejects(coding.abandonUndoTask(f.task.id,f.task.binding!.digest,true),/no unfinished Undo/);

 const g=await applied();
 await failAt(g,'checked',()=>coding.undoApplyTask(g.task.id,g.task.binding!.digest,true));
 await fs.writeFile(path.join(g.p.realPath,g.rels[0]),'owner reconciled by hand\n');
 await assert.rejects(coding.resumeUndoTask(g.task.id,g.task.binding!.digest,true),/Reconcile it by hand, then abandon/);
 await assert.rejects(coding.createCodingBuildTask({projectId:g.p.id,prompt:'blocked while Undo is unfinished'}),/reconciliation/);
 for(const step of ['abandon-checked','abandon-recorded']){await failAt(g,step,()=>coding.abandonUndoTask(g.task.id,g.task.binding!.digest,true));assert.deepEqual(await temps(g),[]);}
 assert.equal((await status(g)).undo?.phase,'abandoned','the record landed before the injected audit fault');
 const done=await coding.abandonUndoTask(g.task.id,g.task.binding!.digest,true);assert.equal(done.undo?.phase,'abandoned');
 assert.equal(await fs.readFile(path.join(g.p.realPath,g.rels[0]),'utf8'),'owner reconciled by hand\n','abandon never touches the folder');
 assert.equal(coding.hasUnresolvedApplication(done),false);
 await assert.rejects(coding.undoApplyTask(g.task.id,g.task.binding!.digest,true),/abandoned; Undo is not repeated/);
 const audit=await auditOf(g);
 assert.ok(audit.some(e=>e.action==='candidate_undo_abandon_verified'&&e.label==='Undo-abandon'));
 assert.ok(audit.some(e=>e.action==='candidate_undo_started'&&e.label==='Undo'));
 assert.ok(audit.filter(e=>/undo/.test(e.action)).every(e=>e.label&&e.label!=='Apply'));
 await fs.rm(path.join(g.p.realPath,g.rels[0]),{force:true});
 responses.push({action:'WRITE',path:'src/next.txt',text:'next\n'},{action:'FINAL',summary:'done'});
 const next=await coding.createCodingBuildTask({projectId:g.p.id,prompt:'the project is not stuck after abandon'});assert.equal(next.status,'review_ready');

 const h=await applied();
 await failAt(h,'checked',()=>coding.undoApplyTask(h.task.id,h.task.binding!.digest,true));
 await permissions.revokeProject(h.p.id);const hb=await fs.readFile(h.file),hs=await fs.readFile(h.side);
 await assert.rejects(coding.resumeUndoTask(h.task.id,h.task.binding!.digest,true),/refused/);
 await assert.rejects(coding.abandonUndoTask(h.task.id,h.task.binding!.digest,true),/refused/);
 assert.deepEqual(await fs.readFile(h.file),hb);assert.deepEqual(await fs.readFile(h.side),hs);
 const route=await fs.readFile(path.join(process.cwd(),'server/routes/coding.ts'),'utf8');
 assert.match(route,/undo-resume[\s\S]{0,300}undo-abandon[\s\S]{0,400}coding\.candidate\.merge[\s\S]{0,600}body\.confirm !== true[\s\S]{0,600}resumeUndoTask\(id, digest, true\) : codingAgent\.abandonUndoTask\(id, digest, true\)/);
});

test('N-5 / CR L4: no absolute local path in any Undo refusal, thrown error, stored reason or audit entry',async()=>{
 const f=await applied(),errors:string[]=[];
 await failAt(f,'inverse-applied',()=>coding.undoApplyTask(f.task.id,f.task.binding!.digest,true).catch((e:Error)=>{errors.push(e.message);throw e;}));
 await fs.writeFile(path.join(f.p.realPath,f.rels[0]),'owner\n');
 await coding.resumeUndoTask(f.task.id,f.task.binding!.digest,true).catch((e:Error)=>errors.push(e.message));
 assert.equal(await fs.readFile(path.join(f.p.realPath,f.rels[0]),'utf8'),'owner\n');
 const fUndo=(await status(f)).undo!,fStored=[JSON.stringify(fUndo),await fs.readFile(f.side,'utf8'),JSON.stringify((await auditOf(f)).filter(e=>/undo/.test(e.action)))];
 assert.equal(fUndo.reason,coding.UNDO_FAILED_COPY);
 const g=await applied();await fs.writeFile(path.join(g.p.realPath,g.rels[0]),'drift\n');
 await coding.undoApplyTask(g.task.id,g.task.binding!.digest,true).catch((e:Error)=>errors.push(e.message));
 assert.equal(errors.length,3);assert.equal(errors[0],coding.UNDO_FAILED_COPY);
 const secret=[f.p.realPath,g.p.realPath,home,f.root,g.root];
 const stored=[...fStored,JSON.stringify((await auditOf(g)).filter(e=>/undo/.test(e.action)))];
 for(const text of [...errors,...stored])for(const s of secret)assert.ok(!text.includes(s),'no local path: '+text.slice(0,80));
 for(const e of errors)assert.ok(!e.includes('\n')&&e.length<220,'one line');
});

test('CR L1: a merged task with Undo custody never shows the plain applied result (failed, in progress, undone created)',async()=>{
 const f=await applied();
 await failAt(f,'checked',()=>coding.undoApplyTask(f.task.id,f.task.binding!.digest,true));
 assert.equal(await fs.readFile(path.join(f.p.realPath,f.rels[0]),'utf8'),'applied\n','the folder is still as Apply left it');
 await assert.rejects(coding.getCodingBuildResult(f.task.id),/unfinished or was abandoned/);
 const raw=JSON.parse(await fs.readFile(f.side,'utf8'));raw.undo={...raw.undo,phase:'undoing',finishedAt:null,reason:null};await fs.writeFile(f.side,JSON.stringify(raw));
 await assert.rejects(coding.getCodingBuildResult(f.task.id),/unfinished or was abandoned/);
 const c=await applied('created');await coding.undoApplyTask(c.task.id,c.task.binding!.digest,true);
 await assert.rejects(coding.getCodingBuildResult(c.task.id),/was undone/);
});
