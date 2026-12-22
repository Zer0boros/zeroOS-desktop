/** B16: explicit Undo Apply, scoped to the project, exact before-images, refuses any folder/authority drift. */
import assert from 'node:assert/strict';
import {applyHelperHooks} from './codingApplyHelper.js';
import {test, after} from 'node:test';
import {coding, fixture, fs, path, responses, permissions, home, git} from './codingBuild.fixture.js';
import {assertCodingPrimaryClean} from './codingCandidate.js';
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});

async function applied(created=false) {
 const f=await fixture(),p=created?await coding.createCodingBuildProject({destination:home,name:'undo-'+Date.now()}):f.project;
 const rel=created?'app/index.html':'src/output.txt';
 responses.push({action:'WRITE',path:rel,text:'applied\n'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:p.id,prompt:'Build synthetic Undo fixture'});
 assert.equal(task.status,'review_ready');
 await coding.reviewTask(task.id,'approve','',task.binding!.digest);
 const merged=await coding.mergeTask(task.id,task.binding!.digest);
 const head=await git(p.realPath,'rev-parse','HEAD');
 return {...f,p,rel,task:merged,head,file:path.join(f.root,'coding/store.json')};
}
async function refusal(f:Awaited<ReturnType<typeof applied>>,work:()=>Promise<unknown>,pattern:RegExp){
 const before=await fs.readFile(f.file),head=await git(f.p.realPath,'rev-parse','HEAD'),content=await fs.readFile(path.join(f.p.realPath,f.rel),'utf8');
 await assert.rejects(work,pattern);
 assert.deepEqual(await fs.readFile(f.file),before,'no task was changed by refusal');
 assert.equal(await git(f.p.realPath,'rev-parse','HEAD'),head,'no HEAD change');
 assert.equal(await fs.readFile(path.join(f.p.realPath,f.rel),'utf8'),content,'no output change');
}

async function selectableDraft() {
 const f=await fixture();
 responses.push(
  {action:'WRITE',path:'src/selected.txt',text:'selected\n'},
  {action:'WRITE',path:'src/base.txt',text:'keep this change in the draft\n'},
  {action:'FINAL',summary:'done'},
 );
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build a two-file selection fixture'});
 assert.equal(task.status,'review_ready');
 assert.deepEqual(task.changedFiles,['src/base.txt','src/selected.txt']);
 return {...f,task};
}

test('selective Review rebinds exact files, reopens from the Coding store, applies and undoes only the selection',async()=>{
 const f=await selectableDraft(),sourceDigest=f.task.binding!.digest,selected='src/selected.txt',excluded='src/base.txt';
 const file=path.join(f.root,'coding/store.json'),before=await fs.readFile(file);
 for(const paths of [[],[selected,selected],['src/missing.txt'],['src/../src/selected.txt'],null]){
  await assert.rejects(coding.reviewTask(f.task.id,'approve','',sourceDigest,false,paths),/Select at least|do not match/);
  assert.deepEqual(await fs.readFile(file),before);
 }
 await assert.rejects(coding.reviewTask(f.task.id,'approve','','0'.repeat(64),false,[selected]),/stale or missing/);
 assert.deepEqual(await fs.readFile(file),before);
 const approved=await coding.reviewTask(f.task.id,'approve','',sourceDigest,false,[selected]),digest=approved.binding!.digest;
 assert.notEqual(digest,sourceDigest);
 assert.equal(approved.review!.sourceCandidateDigest,sourceDigest);
 assert.equal(approved.review!.candidateDigest,digest);
 assert.deepEqual(approved.changedFiles,[selected]);
 assert.equal(await fs.readFile(path.join(f.task.worktreePath!,excluded),'utf8'),'keep this change in the draft\n');
 await assert.rejects(coding.mergeTask(f.task.id,sourceDigest),/stale or missing/);
 const reopened=(await coding.listStatus()).tasks.find(task=>task.id===f.task.id)!;
 assert.equal(reopened.binding!.digest,digest);
 assert.deepEqual((await coding.getCodingBuildResult(f.task.id)).files.map(row=>row.path),[selected]);
 const merged=await coding.mergeTask(f.task.id,digest);
 assert.equal(merged.status,'merged');
 assert.equal(await fs.readFile(path.join(f.project.realPath,excluded),'utf8'),'base\n');
 assert.equal(await fs.readFile(path.join(f.project.realPath,selected),'utf8'),'selected\n');
 assert.deepEqual((await coding.getCodingBuildResult(f.task.id)).files.map(row=>row.path),[selected]);
 const undone=await coding.undoApplyTask(f.task.id,digest,true);
 assert.equal(undone.undo?.phase,'undone');
 await assert.rejects(fs.stat(path.join(f.project.realPath,selected)),{code:'ENOENT'});
 assert.equal(await fs.readFile(path.join(f.project.realPath,excluded),'utf8'),'base\n');
});

test('selective Apply refuses when an excluded file changes in the retained draft after approval',async()=>{
 const f=await selectableDraft(),selected='src/selected.txt';
 const approved=await coding.reviewTask(f.task.id,'approve','',f.task.binding!.digest,false,[selected]);
 await fs.writeFile(path.join(f.task.worktreePath!,'src/base.txt'),'changed after review\n');
 await assert.rejects(coding.mergeTask(f.task.id,approved.binding!.digest),/original candidate changed/);
 await assert.rejects(fs.stat(path.join(f.project.realPath,selected)),{code:'ENOENT'});
 assert.equal(await fs.readFile(path.join(f.project.realPath,'src/base.txt'),'utf8'),'base\n');
});

test('Undo is explicit and idempotently refused; imported projects persist a pre-Apply snapshot and undo only their applied paths',async()=>{
 const f=await applied();
 assert.equal(f.task.savedVersion,undefined);
 assert.deepEqual(f.task.preApplySnapshot&&{...f.task.preApplySnapshot,capturedAt:0},{version:1,candidateDigest:f.task.binding!.digest,baseCommit:f.task.baseCommit,capturedAt:0});
 const raw=JSON.parse(await fs.readFile(f.file,'utf8'));assert.notEqual(raw.schemaVersion,7,'R-1: the main store keeps its existing wire');
 assert.equal(raw.tasks.find((t:{id:string})=>t.id===f.task.id).preApplySnapshot,undefined,'the snapshot lives in the Undo sidecar');
 const sidecar=JSON.parse(await fs.readFile(path.join(f.root,'coding/undo',f.task.id+'.json'),'utf8'));assert.equal(sidecar.preApplySnapshot.candidateDigest,f.task.binding!.digest);
 const reopened=(await coding.listStatus()).tasks.find(t=>t.id===f.task.id)!;assert.equal(reopened.preApplySnapshot!.candidateDigest,f.task.binding!.digest);
 await refusal(f,()=>coding.undoApplyTask(f.task.id,f.task.binding!.digest,false),/explicit confirmation/);
 await refusal(f,()=>coding.undoApplyTask(f.task.id,undefined,true),/stale or missing/);
 await refusal(f,()=>coding.undoApplyTask(f.task.id,'0'.repeat(64),true),/stale or missing/);
 const original=await fs.readFile(path.join(f.p.realPath,'src/base.txt'),'utf8');
 const undone=await coding.undoApplyTask(f.task.id,f.task.binding!.digest,true);
 assert.equal(undone.status,'merged');assert.equal(undone.undo?.phase,'undone');assert.equal(undone.undo?.commit,null);
 assert.equal(await git(f.p.realPath,'rev-parse','HEAD'),f.head,'imported project HEAD is unchanged');
 assert.equal(await fs.stat(path.join(f.p.realPath,f.rel)).catch(()=>null),null);
 assert.equal(await fs.readFile(path.join(f.p.realPath,'src/base.txt'),'utf8'),original);
 await assertCodingPrimaryClean(f.p.realPath,f.head);
 const after=await fs.readFile(f.file);
 await assert.rejects(coding.undoApplyTask(f.task.id,f.task.binding!.digest,true),/already undone/);assert.deepEqual(await fs.readFile(f.file),after);
 await assert.rejects(coding.getCodingBuildResult(f.task.id),/undone|differs/,'the applied result is no longer presented after Undo');
 assert.equal(coding.hasUnresolvedApplication(undone),false);
});

test('created projects Undo as a new local version, never a history reset; result tree equals the pre-Apply tree',async()=>{
 const f=await applied(true),saved=f.task.savedVersion!;
 assert.ok(saved);assert.equal(f.task.preApplySnapshot,undefined);
 const count=Number(await git(f.p.realPath,'rev-list','--count','HEAD'));
 const undone=await coding.undoApplyTask(f.task.id,f.task.binding!.digest,true);
 assert.equal(undone.undo?.phase,'undone');assert.match(undone.undo!.commit!,/^[a-f0-9]{40}$/);
 assert.equal(await git(f.p.realPath,'rev-parse','HEAD'),undone.undo!.commit);
 assert.equal(await git(f.p.realPath,'rev-parse','HEAD^'),saved.commit);
 assert.equal(await git(f.p.realPath,'rev-parse','HEAD^{tree}'),await git(f.p.realPath,'rev-parse',saved.parent+'^{tree}'));
 assert.equal(Number(await git(f.p.realPath,'rev-list','--count','HEAD')),count+1);
 await assertCodingPrimaryClean(f.p.realPath,undone.undo!.commit!);
 assert.equal(await fs.stat(path.join(f.p.realPath,f.rel)).catch(()=>null),null);
 assert.equal(undone.savedVersion!.commit,saved.commit,'the Apply evidence is retained');
});

test('Undo refuses folder drift since Apply, including staged, changed/deleted output, mode, symlink and HEAD drift',async()=>{
 const changes:Record<string,(f:Awaited<ReturnType<typeof applied>>)=>Promise<unknown>>={
  'output changed':f=>fs.writeFile(path.join(f.p.realPath,f.rel),'owner edit\n'),
  'output removed':f=>fs.unlink(path.join(f.p.realPath,f.rel)),
  'staged unrelated':async f=>{await fs.writeFile(path.join(f.p.realPath,'src/staged.txt'),'owner\n');await git(f.p.realPath,'add','src/staged.txt');},
  'mode drift':f=>fs.chmod(path.join(f.p.realPath,f.rel),0o755),
  'symlink substitution':async f=>{await fs.unlink(path.join(f.p.realPath,f.rel));await fs.symlink(path.join(f.p.realPath,'src/base.txt'),path.join(f.p.realPath,f.rel));},
  'HEAD changed':async f=>{await git(f.p.realPath,'add','.');await git(f.p.realPath,'commit','-m','owner commit');},
 };
 for(const [label,change] of Object.entries(changes)){
  const f=await applied();await change(f);
  const before=await fs.readFile(f.file),head=await git(f.p.realPath,'rev-parse','HEAD');
  await assert.rejects(coding.undoApplyTask(f.task.id,f.task.binding!.digest,true),/changed since Apply|Undo was refused/,label);
  assert.deepEqual(await fs.readFile(f.file),before,label+': no task write');assert.equal(await git(f.p.realPath,'rev-parse','HEAD'),head,label+': no HEAD write');
 }
 const created=await applied(true);
 const owner=path.join(created.p.realPath,'app/owner.txt'),ignored=path.join(created.p.realPath,'owner-ignored');
 await fs.mkdir(path.join(created.p.realPath,'.git/info'),{recursive:true});
 await fs.writeFile(path.join(created.p.realPath,'.git/info/exclude'),'owner-ignored\n');
 await fs.writeFile(owner,'owner\n');await fs.writeFile(ignored,'keep\n');
 assert.equal((await coding.undoApplyTask(created.task.id,created.task.binding!.digest,true)).undo?.phase,'undone');
 assert.equal(await fs.readFile(owner,'utf8'),'owner\n');
 assert.equal(await fs.readFile(ignored,'utf8'),'keep\n');
});

test('Undo refuses revoked or changed scope, mismatched project evidence, missing snapshot, non-merged task, and repeated/incomplete custody',async()=>{
 const f=await applied();await permissions.revokeProject(f.p.id);
 await refusal(f,()=>coding.undoApplyTask(f.task.id,f.task.binding!.digest,true),/approval changed since Apply/);
 const g=await applied(),side=path.join(g.root,'coding/undo',g.task.id+'.json');
 const raw=JSON.parse(await fs.readFile(g.file,'utf8')),rawSide=JSON.parse(await fs.readFile(side,'utf8'));
 const attempt=async (change:(s:typeof raw,c:typeof rawSide)=>void,pattern:RegExp)=>{const s=structuredClone(raw),c=structuredClone(rawSide);change(s,c);await fs.writeFile(g.file,JSON.stringify(s));if(c)await fs.writeFile(side,JSON.stringify(c));else await fs.rm(side,{force:true});await assert.rejects(coding.undoApplyTask(g.task.id,g.task.binding!.digest,true),pattern);assert.deepEqual(JSON.parse(await fs.readFile(g.file,'utf8')),s);};
 await attempt((_s,c)=>{delete c.preApplySnapshot;c.undo=undefined;},/no pre-Apply snapshot|missing or unreadable/);
 await attempt((s,_c)=>{s.tasks.find((t:{id:string})=>t.id===g.task.id).status='review_ready';},/Only an applied task/);
 await attempt((s,_c)=>{s.tasks.find((t:{id:string})=>t.id===g.task.id).binding.projectId='not-this-project';},/evidence is unavailable/);
 await attempt((s,_c)=>{s.projects.find((p:{id:string})=>p.id===g.p.id).allowedRoots=['elsewhere'];},/project scope|approval changed since Apply/);
 await attempt((_s,c)=>{c.undo={version:1,phase:'undoing',candidateDigest:c.candidateDigest,startedAt:1,finishedAt:null,commit:null,reason:null};},/earlier Undo did not complete/);
 await fs.writeFile(g.file,JSON.stringify(raw));await fs.writeFile(side,JSON.stringify(rawSide));
 const decoded=(await coding.listStatus()).tasks.find(t=>t.id===g.task.id)!;
 for(const phase of ['undoing','failed'] as const){const t=structuredClone(decoded);t.undo={version:1,phase,candidateDigest:t.binding!.digest,startedAt:1,finishedAt:phase==='failed'?2:null,commit:null,reason:phase==='failed'?'unknown':null};assert.equal(coding.hasUnresolvedApplication(t),true);}
 {const t=structuredClone(decoded);t.undo={version:1,phase:'abandoned',candidateDigest:t.binding!.digest,startedAt:1,finishedAt:2,commit:null,reason:null};assert.equal(coding.hasUnresolvedApplication(t),false,'an explicitly abandoned Undo no longer blocks the project');}
 const inline=structuredClone(raw);inline.tasks.find((t:{id:string})=>t.id===g.task.id).preApplySnapshot=rawSide.preApplySnapshot;assert.throws(()=>coding.parseCodingStore(inline),/belongs in the Undo sidecar/);
 const bad=structuredClone(rawSide);bad.preApplySnapshot.candidateDigest='0'.repeat(64);await fs.writeFile(side,JSON.stringify(bad));
 await assert.rejects(coding.undoApplyTask(g.task.id,g.task.binding!.digest,true),/missing or unreadable/);await fs.writeFile(side,JSON.stringify(rawSide));
});

test('imported snapshot is durable before the first Apply write; failed Undo remains consumed and is never blindly retried',async()=>{
 const f=await applied();
 let fired=false;
 const previous=applyHelperHooks.at;
 applyHelperHooks.at=async event=>{
  if(event.op!=='unlink'||event.when!=='before')return;
  const file=path.join(f.p.realPath,...event.dir,event.name);
  if(!fired&&String(file)===path.join(f.p.realPath,f.rel)){
   const t=JSON.parse(await fs.readFile(path.join(f.root,'coding/undo',f.task.id+'.json'),'utf8'));
   assert.equal(t.undo.phase,'undoing');assert.ok(t.preApplySnapshot,'snapshot retained before Undo');
   fired=true;throw new Error('injected Undo write refusal');
  }
 };
 try{await assert.rejects(coding.undoApplyTask(f.task.id,f.task.binding!.digest,true),(e:Error)=>e.message===coding.UNDO_FAILED_COPY);}finally{applyHelperHooks.at=previous;}
 assert.ok(fired);assert.equal(applyHelperHooks.at,previous);
 const task=(await coding.listStatus()).tasks.find(t=>t.id===f.task.id)!;assert.equal(task.undo!.phase,'failed');assert.equal(coding.hasUnresolvedApplication(task),true);
 const before=await fs.readFile(f.file);await assert.rejects(coding.undoApplyTask(f.task.id,f.task.binding!.digest,true),/earlier Undo did not complete/);assert.deepEqual(await fs.readFile(f.file),before);
 await assert.rejects(coding.discardTask(f.task.id),/Partial Apply/);
});

test('Undo requires an explicit version request or confirmed route, and discard does not undo',async()=>{
 const roots=['server','src','client','shared'],callers:string[]=[];
 const walk=async(d:string):Promise<void>=>{for(const e of await fs.readdir(d,{withFileTypes:true})){const p=path.join(d,e.name);if(e.isDirectory()){if(!['node_modules','codingHarness'].includes(e.name))await walk(p);}else if(/\.(ts|tsx|mjs)$/.test(e.name)&&!/\.(test|fixture|worker)\.(ts|tsx)$/.test(e.name)&&(await fs.readFile(p,'utf8')).includes('undoApplyTask('))callers.push(path.relative(process.cwd(),p));}};
 for(const r of roots)await walk(path.join(process.cwd(),r)).catch(()=>{});
 assert.deepEqual(callers.sort(),['server/codingAgent.ts','server/conversationPreviousVersion.ts','server/routes/coding.ts']);
 const request=await fs.readFile(path.join(process.cwd(),'server/conversationPreviousVersion.ts'),'utf8');
 assert.match(request,/turn\.user\.attachments\?\.length\s*\|\|\s*!asksForPreviousVersion\(turn\.user\.content\)\) return UNCONFIRMED/);
 assert.match(request,/undoApplyTask\(task\.id, task\.binding\.digest, true, checkVersion\)/);
 const route=await fs.readFile(path.join(process.cwd(),'server/routes/coding.ts'),'utf8');
 assert.match(route,/undo-apply[\s\S]{0,700}body\.confirm !== true[\s\S]{0,300}undoApplyTask\(id, [^,]+, true\)/);
 const f=await applied();const content=await fs.readFile(path.join(f.p.realPath,f.rel),'utf8');
 const discarded=await coding.discardTask(f.task.id);assert.equal(discarded.status,'discarded');
 assert.equal(await fs.readFile(path.join(f.p.realPath,f.rel),'utf8'),content,'discard leaves the applied folder alone');
 await assert.rejects(coding.undoApplyTask(f.task.id,f.task.binding!.digest,true),/Only an applied task/);
});

test('Undo API on saveBuildProjectVersion: exact inverse, new version on top, refuses a tampered saved identity',async()=>{
 const {createBuildProject,saveBuildProjectVersion,saveBuildProjectUndoVersion,invertCodingCandidate}=await import('./codingBuildProject.js');
 const {captureCodingCandidate}=await import('./codingCandidate.js');
 const dest=await fs.realpath(await fs.mkdtemp(path.join(home,'undo-api-'))),p=await createBuildProject({destination:dest,name:'demo',dataRoot:path.join(dest,'data')});
 await fs.writeFile(path.join(p.path,'app/README.md'),'changed\n');await fs.writeFile(path.join(p.path,'app/new.txt'),'new\n');
 const candidate=await captureCodingCandidate(p.path,p.initialCommit),saved=await saveBuildProjectVersion({root:p.path,baseCommit:p.initialCommit,candidate});
 const inverse=invertCodingCandidate(candidate);
 assert.deepEqual(inverse.entries.map(e=>[e.path,e.before?.text??null,e.after?.text??null]),candidate.entries.map(e=>[e.path,e.after?.text??null,e.before?.text??null]));
 assert.deepEqual(invertCodingCandidate(inverse).entries,candidate.entries,'inverse of inverse is the original');
 await assert.rejects(saveBuildProjectUndoVersion({root:p.path,saved:{...saved,tree:saved.parent},applied:candidate}),/identity changed/);
 await assert.rejects(saveBuildProjectUndoVersion({root:p.path,saved,applied:candidate}),/differs from approved|partial/,'nothing reverted on disk yet: refused');
 assert.equal(await git(p.path,'rev-parse','HEAD'),saved.commit);
 await fs.writeFile(path.join(p.path,'app/README.md'),'# App\n\nCreated by ZER0 Build.\n');await fs.unlink(path.join(p.path,'app/new.txt'));
 const undo=await saveBuildProjectUndoVersion({root:p.path,saved,applied:candidate});
 assert.equal(undo.parent,saved.commit);assert.equal(undo.tree,await git(p.path,'rev-parse',p.initialCommit+'^{tree}'));
});
