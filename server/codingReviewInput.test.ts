import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { coding, fs, path, home, git, responses, permissions, sessions, config, calls } from './codingBuild.fixture.js';
import { setup, script } from './scopedSave.fixture.js';
import type { CodingTask } from './codingAgent.js';
import { codingRepositoryIdentity } from './codingCandidate.js';
import { rootIdentity } from './lifecycleStoreIO.js';

after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
async function draft() {
  const f=await setup();script('<p>Verified projection</p>\n');
  const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Update synthetic page'});
  assert.equal(task.status,'review_ready',JSON.stringify(task.error));assert.equal(task.binding!.version,2);
  return {...f,task,file:path.join(f.root,'coding/store.json')};
}
async function persistent(f:Awaited<ReturnType<typeof draft>>) {
  const files=[f.file,path.join(f.root,'coding/audit.log'),path.join(f.root,'permissions/store.json'),path.join(f.root,sessions.agentSessionFile),config.configFilePath()];
  return Promise.all(files.map(file=>fs.readFile(file)));
}
async function bothRefuse(id:string, pattern:RegExp) {
  await assert.rejects(coding.getCodingBuildResult(id),pattern);
  await assert.rejects(coding.buildCodingReviewInput(id),pattern);
}

test('real v2 owner draft shares verified result identity and exact immutable in-memory projection without writes',async t=>{
  assert.equal(typeof coding.buildCodingReviewInput,'function');
  const f=await draft(),before=await persistent(f),modelCalls=calls.length;
  for(const name of ['mkdir','writeFile','rename','unlink','rm'] as const)t.mock.method(fs,name,async()=>{throw new Error('Review reader attempted a persistent mutation');});
  const open=fs.open.bind(fs);t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
    if(typeof args[1]==='string'&&/[wa+]/.test(args[1]) || typeof args[1]==='number'&&(args[1]&3)!==0)throw new Error('Review reader opened a writer');
    return open(...args);
  });
  const result=await coding.getCodingBuildResult(f.task.id,'index.html');
  const input=await coding.buildCodingReviewInput(f.task.id);
  assert.equal(input.version,1);assert.equal(input.identity.taskId,f.task.id);assert.equal(input.identity.projectId,f.project.id);
  assert.equal(input.identity.submission.sha256,coding.codingSubmissionDigest(f.task));
  assert.deepEqual(input.identity.binding,f.task.binding);
  assert.equal(input.identity.binding.digest,result.candidateDigest);
  assert.deepEqual(input.candidate,f.task.binding!.candidate);
  assert.equal(input.candidate.entries[0].after!.text,result.file!.text);
  assert.deepEqual(input.evidence.checks.records.map(e=>e.record),f.task.evidence);
  assert.equal(input.evidence.checks.digest,coding.codingEvidenceDigest(f.task.evidence));
  assert.equal(input.evidence.runs.availability,'no_run');assert.equal(input.risk.level,'MEDIUM');
  assert.equal(input.evidence.sufficiency.finalCandidateApplicability,'unverified');
  assert.ok(Object.isFrozen(input));assert.ok(Object.isFrozen(input.identity.binding.scopedBinding));
  assert.ok(Object.isFrozen(input.evidence.checks.records[0].record));
  assert.deepEqual(await persistent(f),before);assert.equal(calls.length,modelCalls);
  assert.equal(await fs.readFile(path.join(f.repo,'index.html'),'utf8'),'<p>before</p>\n');
  assert.deepEqual(await coding.buildCodingReviewInput(f.task.id),input);
  await assert.rejects(coding.prepareCandidateInspection(await rootIdentity(f.root),{taskId:f.task.id,projectId:f.project.id,bindingDigest:f.task.binding!.digest},async()=>{}),/does not support scoped grant v2/);
});

test('binding, primary HEAD and exact candidate source drift refuse both readers without writes',async()=>{
  const f=await draft(),original=await fs.readFile(f.file),store=JSON.parse(original.toString());
  store.tasks.find((t:CodingTask)=>t.id===f.task.id).binding.digest='0'.repeat(64);await fs.writeFile(f.file,JSON.stringify(store));
  let before=await persistent(f);await bothRefuse(f.task.id,/binding|identity/i);assert.deepEqual(await persistent(f),before);
  const changed=JSON.parse(original.toString());changed.tasks.find((t:CodingTask)=>t.id===f.task.id).build.scopedBinding.revision++;
  await fs.writeFile(f.file,JSON.stringify(changed));before=await persistent(f);await bothRefuse(f.task.id,/binding|identity/i);assert.deepEqual(await persistent(f),before);
  await fs.writeFile(f.file,original);await git(f.repo,'commit','--allow-empty','-m','synthetic head drift');
  before=await persistent(f);await bothRefuse(f.task.id,/HEAD|identity|scope/i);assert.deepEqual(await persistent(f),before);
  const g=await draft();await fs.writeFile(path.join(g.task.worktreePath!,'index.html'),'<p>Substitution</p>\n');
  before=await persistent(g);await bothRefuse(g.task.id,/changed|differs/i);assert.deepEqual(await persistent(g),before);
});

test('revoked and replaced scoped binding never revives an old draft',async()=>{
  const f=await draft();await permissions.revokeProject(f.project.id);
  let before=await persistent(f);await bothRefuse(f.task.id,/authority|grant|approval|scope/i);assert.deepEqual(await persistent(f),before);
  await assert.rejects(coding.enrollScopedProject({version:1,path:f.repo,locationId:f.location.id,expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,reallow:true}),/Settle existing project work/);
  // Fault fixture: PE replaces its binding while Coding still retains the old
  // project/task. Ordinary Coding enrollment correctly refused above.
  const replacement=await permissions.enrollScopedBinding({projectId:f.project.id,repository:await codingRepositoryIdentity(f.repo),branch:'main',locationId:f.location.id,expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,reallow:true});
  assert.notEqual(replacement.id,f.task.binding!.scopedBinding!.id);
  assert.equal((await permissions.authorize('coding.task.create',f.project.id)).allowed,true);
  before=await persistent(f);await bothRefuse(f.task.id,/authority|binding|scope|identity/i);assert.deepEqual(await persistent(f),before);
});

test('HIGH authority risk survives missing/static unavailable evidence and successful RUN never proves final assertions',async()=>{
  const f=await setup();responses.push({action:'CREATE',path:'server/permissions.js',text:'export const enabled = false;\n'},{action:'FINAL',summary:'tests passed (model prose)'});
  const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Create synthetic authority fixture'});
  assert.equal(task.status,'review_ready');const file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
  const recorded=store.tasks.find((t:CodingTask)=>t.id===task.id);
  for(const evidence of [[],[{label:'Static tool',ok:false,detail:'Unavailable: synthetic missing tool.'}]]){
    recorded.evidence=evidence;await fs.writeFile(file,JSON.stringify(store));const before=await fs.readFile(file);
    const view=await coding.buildCodingReviewInput(task.id);assert.equal(view.risk.level,'HIGH');
    assert.equal(view.evidence.checks.availability,evidence.length?'recorded':'none_recorded');
    assert.equal(view.evidence.sufficiency.meaningfulTests,'unverified');assert.equal(view.evidence.runs.availability,'no_run');
    assert.deepEqual(view.evidence.checks.records.map(e=>e.record),evidence);assert.deepEqual(await fs.readFile(file),before);
  }
  recorded.build.runs=[{id:'br_00000000-0000-0000-0000-000000000000',argv:['server/permissions.js'],state:'settled',at:1,settledAt:2,
    producer:{pid:1,sec:1,usec:0,pgid:1,incarnation:'synthetic'},bundle:path.join(home,'unused-settled-run'),
    result:{status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:1,stdout:'',stderr:'',receiptSha:'a'.repeat(64)}}];
  await fs.writeFile(file,JSON.stringify(store));const view=await coding.buildCodingReviewInput(task.id);
  assert.equal(view.evidence.runs.records[0].outcome,'successful_command_exit');
  assert.equal(view.evidence.sufficiency.finalCandidateApplicability,'unverified');assert.equal(view.risk.level,'HIGH');
  await coding.reviewTask(task.id,'approve','',task.binding!.digest,true);
  await assert.rejects(coding.buildCodingReviewInput(task.id),/review_ready/);
  assert.equal((await coding.getCodingBuildResult(task.id)).state,'draft');
});

test('real scoped conversation successor supersedes the old review input and preserves its persistent bytes',async()=>{
  const f=await setup(),{chat,turn}=await import('./managedAutoSave.fixture.js'),conversations=await import('./conversations.js');
  const id=await chat('review-projection');let w=(await conversations.loadWorkspace('user')).workspace;
  const rows=structuredClone(w.conversations);rows.find(c=>c.id===id)!.messages.push({id:'associate',role:'user',content:'Select project',createdAt:Date.now()});
  w=await conversations.saveWorkspace('user',rows,id,w.revision);
  await conversations.associateConversationCodingProject({access:'user',conversationId:id,userMessageId:'associate',requestId:'associate',expectedRevision:w.revision},f.project.id);
  const first=await turn(id,'projection-first',f.project);script('<p>First</p>\n');
  const old=await coding.submitConversationCodingTask(first.issued.reservation,false);assert.equal(old.status,'review_ready',JSON.stringify(old.error));
  await coding.buildCodingReviewInput(old.id);
  const next=await turn(id,'projection-next',f.project);script('<p>Second</p>\n');
  const current=await coding.submitConversationCodingTask(next.issued.reservation,false);assert.equal(current.status,'review_ready',JSON.stringify(current.error));
  const file=path.join(f.root,'coding/store.json'),before=await fs.readFile(file);
  await bothRefuse(old.id,/superseded|head/);assert.equal((await coding.buildCodingReviewInput(current.id)).identity.taskId,current.id);
  assert.deepEqual(await fs.readFile(file),before);
});

test('unresolved RUN refuses and released historical success remains unknown; missing RUN evidence is explicit',async()=>{
  const f=await draft(),original=JSON.parse(await fs.readFile(f.file,'utf8'));
  const record={id:'br_00000000-0000-0000-0000-000000000000',argv:['index.js'],state:'claimed',at:1,
    producer:{pid:1,sec:1,usec:0,pgid:1,incarnation:'synthetic'},bundle:path.join(home,'unused-run')};
  const write=async(runs:unknown[],extraStep=false)=>{const store=structuredClone(original),t=store.tasks.find((t:CodingTask)=>t.id===f.task.id);t.build.runs=runs;if(extraStep)t.build.steps.push({n:t.build.steps.length+1,action:'RUN',outcome:'unknown',summary:'unresolved record absent'});await fs.writeFile(f.file,JSON.stringify(store));};
  await write([record]);let before=await persistent(f);await bothRefuse(f.task.id,/RUN|settled/i);assert.deepEqual(await persistent(f),before);
  await write([{...record,state:'released',releasedAt:2,result:{status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:1,stdout:'exact\n',stderr:''}}]);
  before=await persistent(f);const input=await coding.buildCodingReviewInput(f.task.id);assert.equal(input.evidence.runs.records[0].outcome,'unknown');assert.deepEqual(await persistent(f),before);
  await write([],true);assert.equal((await coding.buildCodingReviewInput(f.task.id)).evidence.runs.availability,'unavailable');
});

test('root and revocation changes during source read refuse the projection without writes by the reader',async t=>{
  for(const mutation of ['root','revoke'] as const){
    const f=await draft(),open=fs.open.bind(fs);let hit=false,expected:Buffer[]=[];
    const other=await fs.mkdtemp(path.join(home,'other-root-'));
    const hook=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
      if(!hit&&String(args[0])===path.join(f.task.worktreePath!,'index.html')){hit=true;
        if(mutation==='root')await config.writeConfig({dataRoot:other,layoutVersion:1});else await permissions.revokeProject(f.project.id);
        expected=await persistent(f);
      }return open(...args);
    });
    try{await assert.rejects(coding.buildCodingReviewInput(f.task.id),/root|authority|abort|revok|grant|changed/i);assert.ok(hit);assert.deepEqual(await persistent(f),expected);}
    finally{hook.mock.restore();await config.writeConfig({dataRoot:f.root,layoutVersion:1});}
  }
});
