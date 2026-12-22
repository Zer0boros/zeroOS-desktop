import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import os from 'node:os';
import nodePath from 'node:path';
assert.match(os.homedir(),/^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/);
assert.ok(process.env.XDG_CONFIG_HOME?.startsWith(nodePath.dirname(os.homedir())+'/'));
const { coding, fixture, fs, path, git, responses, calls, controls, sessions, home } = await import('./codingBuild.fixture.js');
import type { BuildProgress, BuildLimits } from './codingBuild.js';
import { execFile } from 'node:child_process';
import { spawn } from 'node:child_process';
import { promisify } from 'node:util';

const { decodeBuildAction, newBuildProgress, newBuildProgressWithPlan, parseBuildProgress, runBuildLoop, BUILD_LIMITS } = await import('./codingBuild.js');
const { localMlxProvider } = await import('./modelProvider.js');

const buildTask = (input: Parameters<typeof coding.createCodingRuntimeTask>[0]) => coding.createCodingBuildTask(input);

test('explicit Build executes LIST READ CREATE EDIT FINAL, durable steps, one Runtime call and clean primary', async () => {
  const f = await fixture();
  const base = await git(f.repo, 'rev-parse', 'HEAD');
  responses.push(
    { action: 'LIST', path: 'src' },
    { action: 'READ', path: 'src/base.txt' },
    { action: 'CREATE', path: 'src/new.txt', text: 'hello\n' },
    { action: 'EDIT', path: 'src/new.txt', search: 'hello', replace: 'built' },
    { action: 'FINAL', summary: 'Candidate ready for existing validation.' },
  );
  const task = await buildTask({ projectId: f.project.id, prompt: 'Build a synthetic text candidate' });
  assert.equal(task.status, 'review_ready');
  assert.deepEqual(task.build!.steps.map(s => [s.action, s.outcome]), ['LIST','READ','CREATE','EDIT','FINAL'].map(a => [a,'confirmed']));
  assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/new.txt'), 'utf8'), 'built\n');
  assert.equal(await git(f.repo, 'status', '--porcelain'), '');
  assert.equal(await git(f.repo, 'rev-parse', 'HEAD'), base);
  assert.equal(calls.length, 5);
  const store = JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8'));
  assert.deepEqual(store.tasks[0].build, task.build);
  const state = await sessions.validateAgentSessions(f.root);
  assert.equal(state!.sessions[0].calls.length, 1);
  assert.equal(state!.sessions[0].lifecycle, 'completed');
  assert.deepEqual((await coding.listStatus()).tasks[0].build, task.build);
  assert.ok(task.evidence.every(e => e.ok));
});

async function loop(actions: (Record<string,unknown>|string)[], lower: Partial<BuildLimits> = {}, setup?: (worktree:string)=>Promise<void>) {
  responses.length=0;responses.push(...actions);calls.length=0;controls.hold=undefined;controls.count=20;
  const worktree=await fs.mkdtemp(path.join(home,'loop-'));await fs.mkdir(path.join(worktree,'src'));await fs.writeFile(path.join(worktree,'src/base.txt'),'one one\n');
  await setup?.(worktree);
  const durable: BuildProgress[]=[];
  const progress=newBuildProgressWithPlan();Object.assign(progress.limits,lower);
  const pending=runBuildLoop({progress,worktree,roots:['src'],prompt:'Synthetic bounded Build',allowed:rel=>rel.startsWith('src/')||rel==='src',
    checkpoint:async()=>{},signal:new AbortController().signal,persist:async b=>{durable.push(structuredClone(b));},provider:localMlxProvider,
    unconfirmed:()=>{},modelSeen:async()=>{}});
  return {worktree,durable,pending};
}

test('exact unique edit refuses ambiguous match then accepts a correction; failures stay out of final evidence', async()=>{
  const f=await fixture();
  responses.push({action:'CREATE',path:'src/new.txt',text:'same same\n'},
    {action:'EDIT',path:'src/new.txt',search:'same',replace:'bad'},
    {action:'EDIT',path:'src/new.txt',search:'same same',replace:'unique'},
    {action:'WRITE',path:'src/new.txt',text:'finished\n'}, {action:'FINAL',summary:'done'});
  const task=await buildTask({projectId:f.project.id,prompt:'Build unique edit candidate'});
  assert.equal(task.status,'review_ready');assert.equal(task.build!.steps[1].outcome,'refused');
  assert.equal(task.build!.steps[1].summary,
    'BUILD_EDIT_MATCH_NOT_UNIQUE: search matches 2 places (lines 1, 1). Include surrounding text to match exactly once.');
  assert.equal(await fs.readFile(path.join(task.worktreePath!,'src/new.txt'),'utf8'),'finished\n');
  assert.ok(task.evidence.every(e=>e.ok));assert.ok(calls[2].at(-1)!.content.includes('BUILD_EDIT_MATCH_NOT_UNIQUE'));
  assert.equal(await git(f.repo,'status','--porcelain'),'');
});

test('closed protocol rejects malformed duplicate unknown oversized and authority-bearing replies', async()=>{
  for(const raw of ['not json','{"kind":"zeroos.build-action","version":1,"action":"FINAL","action":"FINAL","summary":"x"}',
    JSON.stringify({kind:'zeroos.build-action',version:1,action:'SHELL',command:'x'}),
    JSON.stringify({kind:'zeroos.build-action',version:1,action:'READ',path:'../escape'}),
    JSON.stringify({kind:'zeroos.build-action',version:1,action:'FINAL',summary:'x',token:'model-authority'})]) {
    assert.throws(()=>decodeBuildAction(raw));
    // B11 refuses an invalid action without effects, then permits a valid correction.
    const f=await loop([raw,{action:'FINAL',summary:'No changes.'}]);
    await f.pending;
    const last=f.durable.at(-1)!;
    assert.equal(last.stopReason,'final');
    assert.equal(calls.length,2);
    assert.deepEqual(last.steps.map(s=>[s.action,s.outcome,s.refusalKind]),
      [['INVALID','refused','invalid'],['FINAL','confirmed',undefined]]);
    assert.deepEqual(await fs.readdir(f.worktree),['src']);
    assert.deepEqual(await fs.readdir(path.join(f.worktree,'src')),['base.txt']);
    assert.equal(await fs.readFile(path.join(f.worktree,'src/base.txt'),'utf8'),'one one\n');
  }
  // A response over the byte limit still terminates immediately.
  const oversize=' '.repeat(65537);
  assert.throws(()=>decodeBuildAction(oversize));
  const f=await loop([oversize,{action:'FINAL',summary:'Must not run.'}]);
  await assert.rejects(f.pending,/BUILD_RESPONSE_BYTES/);
  assert.equal(calls.length,1);
  assert.equal(f.durable.at(-1)!.stopReason,'protocol_invalid');
  assert.deepEqual(f.durable.at(-1)!.steps.map(s=>s.outcome),['refused']);
  assert.deepEqual(await fs.readdir(f.worktree),['src']);
  assert.deepEqual(await fs.readdir(path.join(f.worktree,'src')),['base.txt']);
  assert.equal(await fs.readFile(path.join(f.worktree,'src/base.txt'),'utf8'),'one one\n');
});

test('out-of-scope action performs no write; Build keeps backend blocked-root authority', async()=>{
  // Two blocked attempts must stop before another correction can run.
  const f=await fixture();responses.push({action:'CREATE',path:'outside.txt',text:'denied'},
    {action:'CREATE',path:'outside.txt',text:'denied'},{action:'FINAL',summary:'Must not run.'});
  const task=await buildTask({projectId:f.project.id,prompt:'Build denied path candidate'});
  assert.equal(task.status,'failed');assert.equal(task.build!.stopReason,'protocol_invalid');
  assert.equal(calls.length,2);
  assert.deepEqual(task.build!.steps.map(s=>[s.action,s.outcome,s.refusalKind]),
    [['INVALID','refused','out_of_folder'],['INVALID','refused','out_of_folder']]);
  await assert.rejects(fs.stat(path.join(task.worktreePath!,'outside.txt')),{code:'ENOENT'});
  assert.equal(await git(f.repo,'status','--porcelain'),'');
  assert.equal((await coding.listStatus()).tasks[0].status,'failed');
});

test('step token time and context budgets terminate without another action or truncation', async()=>{
  for(const [limits,wanted] of [
    [{steps:1},'step_budget'],[{tokens:1},'token_budget'],[{wallMs:1},'time_budget'],[{contextBytes:1},'context_limit'],
  ] as const) {
    const f=await loop([{action:'READ',path:'src/base.txt'},{action:'FINAL',summary:'no extra turn'}],limits,
      wanted==='time_budget' ? async()=>{controls.hold=async()=>{await new Promise(r=>setTimeout(r,10));};} : undefined);
    await assert.rejects(f.pending);assert.equal(f.durable.at(-1)!.stopReason,wanted);
    assert.equal(await fs.readFile(path.join(f.worktree,'src/base.txt'),'utf8'),'one one\n');
    assert.ok(calls.length<=1);
  }
  const invalid=newBuildProgress();invalid.steps=Array.from({length:BUILD_LIMITS.steps+1},(_,i)=>({n:i+1,action:'READ',outcome:'confirmed',summary:'read'}));
  assert.throws(()=>parseBuildProgress(invalid));
  assert.throws(()=>parseBuildProgress({...newBuildProgress(),limits:{...BUILD_LIMITS,steps:301}}));
});

test('no substituted symlink or hardlink effects and no silent oversized READ',async()=>{
  for(const kind of ['symlink','hardlink','oversized']) {
    const outside=path.join(await fs.mkdtemp(path.join(home,'outside-')),'private.txt');await fs.writeFile(outside,'private\n');
    const f=await loop([{action:kind==='oversized'?'READ':'WRITE',path:'src/base.txt',text:'forbidden'}, {action:'FINAL',summary:'refusal'}].map(a=>kind==='oversized'&&a.action==='READ'?{action:a.action,path:a.path}:a),{},async root=>{
      const target=path.join(root,'src/base.txt');await fs.unlink(target);
      if(kind==='symlink')await fs.symlink(outside,target);
      else if(kind==='hardlink')await fs.link(outside,target);
      else await fs.writeFile(target,'x'.repeat(BUILD_LIMITS.fileBytes+1));
    });
    await f.pending;
    assert.equal(f.durable.at(-1)!.stopReason,'final');
    assert.equal(f.durable.at(-1)!.steps[0].outcome,'refused');
    assert.equal(await fs.readFile(outside,'utf8'),'private\n');
  }
});

test('short filesystem reads never confirm a prefix or truncate EDIT source tail',async()=>{
  const open=fs.open;
  const wrapped=mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
    const handle=await open(...args);
    if(String(args[0]).endsWith('/src/base.txt')) {
      const read=handle.read.bind(handle);
      mock.method(handle,'read',(buffer:Buffer,offset:number,length:number,position:number)=>read(buffer,offset,Math.min(2,length),position));
    }
    return handle;
  });
  try {
    const f=await loop([{action:'READ',path:'src/base.txt'},
      {action:'EDIT',path:'src/base.txt',search:'on',replace:'X'}, {action:'FINAL',summary:'done'}]);
    await f.pending;
    assert.equal(JSON.parse(calls[1].at(-1)!.content).result,'one one\n');
    assert.equal(await fs.readFile(path.join(f.worktree,'src/base.txt'),'utf8'),'one one\n', 'Ambiguous full-file match must refuse instead of truncating a prefix.');
    assert.equal(f.durable.at(-1)!.steps[1].outcome,'refused');
  } finally { wrapped.mock.restore(); }
});

test('overlapping exact search matches are ambiguous and leave candidate bytes unchanged',async()=>{
  const f=await loop([{action:'EDIT',path:'src/base.txt',search:'aa',replace:'X'},{action:'FINAL',summary:'done'}],{},
    root=>fs.writeFile(path.join(root,'src/base.txt'),'aaa'));
  await f.pending;
  assert.equal(f.durable.at(-1)!.steps[0].outcome,'refused');
  assert.equal(await fs.readFile(path.join(f.worktree,'src/base.txt'),'utf8'),'aaa');
});

test('cancel after confirmed CREATE retains steps and primary; no automatic replay after recovery',async()=>{
  const f=await fixture();let entered!:()=>void;
  const waiting=new Promise<void>(r=>{entered=r;});
  responses.push({action:'CREATE',path:'src/retained.txt',text:'retained\n'},{action:'FINAL',summary:'unreached'});
  controls.hold=async signal=>{if(calls.length===2){entered();await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));}};
  const queued=await coding.submitCodingBuildTask({projectId:f.project.id,prompt:'Build and cancel synthetic task'});
  await waiting;await assert.rejects(coding.cancelTask(queued.id),/unconfirmed/);
  const deadline=Date.now()+10000;
  while(coding.codingActualOperationPending()) { assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,10)); }
  const stopped=(await coding.listStatus()).tasks.find(t=>t.id===queued.id)!;
  assert.equal(stopped.status,'cancelled');assert.equal(stopped.build!.stopReason,'cancelled');
  assert.equal(stopped.build!.steps[0].outcome,'confirmed');
  assert.equal(await fs.readFile(path.join(stopped.worktreePath!,'src/retained.txt'),'utf8'),'retained\n');
  const priorCalls=calls.length;await sessions.recoverAgentSessions(f.root);
  assert.equal(calls.length,priorCalls);assert.equal(await git(f.repo,'status','--porcelain'),'');
});

test('provider interruption retains confirmed work and Runtime uncertainty without replay',async()=>{
  const f=await fixture();responses.push({action:'CREATE',path:'src/retained.txt',text:'retained\n'});
  controls.hold=async()=>{if(calls.length===2)throw new Error('synthetic interrupted provider');};
  const task=await buildTask({projectId:f.project.id,prompt:'Build provider interruption'});
  assert.equal(task.status,'failed');assert.equal(task.build!.stopReason,'provider_unconfirmed');
  assert.equal(task.build!.steps[0].outcome,'confirmed');
  assert.equal((await sessions.validateAgentSessions(f.root))!.sessions[0].lifecycle,'interrupted');
  const previous=calls.length;await sessions.recoverAgentSessions(f.root);assert.equal(calls.length,previous);
  assert.equal(await git(f.repo,'status','--porcelain'),'');
});

test('legacy one-shot submission cannot acquire Build through client fields and retains digest',async()=>{
  const f=await fixture(),before=controls.legacyCalls;
  const task=await coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Legacy one shot patch',build:{mode:'build'}} as Parameters<typeof coding.createCodingRuntimeTask>[0]);
  assert.equal(task.status,'review_ready');assert.equal(task.build,undefined);assert.equal(controls.legacyCalls,before+1);
  assert.equal(await git(f.repo,'status','--porcelain'),'');
  const crypto=await import('node:crypto');
  const expected=crypto.createHash('sha256').update(JSON.stringify(['coding-submission',1,task.id,task.projectId,task.createdAt,task.prompt,task.targetPaths])).digest('hex');
  assert.equal(coding.codingSubmissionDigest(task),expected);
});

test('exact Run56/main old reader reopens and canonically rewrites forward Build fields',async()=>{
  const f=await fixture();responses.push({action:'CREATE',path:'src/old.txt',text:'old reader\n'},{action:'FINAL',summary:'done'});
  const task=await buildTask({projectId:f.project.id,prompt:'Build old reader fixture'});
  const base=await fs.mkdtemp(path.join(home,'baseline-')),exec=promisify(execFile);
  const archive=await exec('/usr/bin/git',['archive','--format=tar','9a15dc0398f62a5f40c92671c291d8d294dfcbbe'],{cwd:path.resolve(import.meta.dirname,'..'),encoding:'buffer',maxBuffer:64*1024*1024});
  const tar=path.join(base,'base.tar');await fs.writeFile(tar,archive.stdout);await exec('/usr/bin/tar',['-xf',tar,'-C',base]);
  await fs.symlink(path.resolve(import.meta.dirname,'../node_modules'),path.join(base,'node_modules'));
  const file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
  Object.assign(store,{schemaVersion:2,workspaces:[],threads:[],writes:[],artifacts:[],reservations:[]});await fs.writeFile(file,JSON.stringify(store));
  await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx',path.join(import.meta.dirname,'codingBuildOldReader.worker.ts'),base,f.root,home],{cwd:base,timeout:15000});
  const reopened=JSON.parse(await fs.readFile(file,'utf8'));
  assert.deepEqual(reopened.tasks[0].build,task.build);assert.equal(reopened.tasks[0].status,'review_ready');assert.equal(reopened.schemaVersion,2);
});

test('abrupt source-worker exit preserves confirmed history; fresh Runtime recovery never dispatches',async()=>{
  const child=spawn(process.execPath,['--experimental-test-module-mocks','--import','tsx',path.join(import.meta.dirname,'codingBuildCrash.worker.ts')],{stdio:['ignore','pipe','pipe']});
  let bytes='';let errors='';child.stderr.on('data',b=>{errors+=String(b);});
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  try {
    const info=await new Promise<{root:string;repo:string;id:string}>( (resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Crash fixture did not publish '+errors)),15000);
      child.stdout.on('data',b=>{bytes+=String(b);const line=bytes.split('\n').find(s=>s.startsWith('{'));if(line){clearTimeout(timer);resolve(JSON.parse(line));}});
      child.once('error',reject);
    });
    child.kill('SIGKILL');await closed;
    const before=await fs.readFile(path.join(info.root,'coding/store.json'),'utf8');
    const task=coding.parseCodingStore(JSON.parse(before)).tasks.find(t=>t.id===info.id)!;
    assert.equal(task.status,'generating');assert.equal(task.build!.steps[0].outcome,'confirmed');
    const prior=calls.length;
    const history=await sessions.recoverAgentSessions(info.root);
    assert.equal(history[0].lifecycle,'interrupted');assert.equal(history[0].runnable,false);
    const owner=await sessions.openCodingAgentSessions(info.root);
    await assert.rejects(owner.requireCodingRunnable(history[0].sessionId),/historical/);
    assert.equal(calls.length,prior);assert.equal(await fs.readFile(path.join(info.root,'coding/store.json'),'utf8'),before);
    assert.equal(await git(info.repo,'status','--porcelain'),'');
  } finally { if(child.exitCode===null)child.kill('SIGKILL');await closed; }
});

test('trusted Build route uses existing PE admission; ordinary create ignores Build fields',async()=>{
  const f=await fixture();responses.push({action:'CREATE',path:'src/route.txt',text:'route\n'},{action:'FINAL',summary:'done'});
  const route=await import('./routes/coding.js');
  let response!: {data: import('./codingAgent.js').CodingTask};let code=0;
  const handle=async(projectId:string)=>route.handle({req:{method:'POST'},res:{},url:new URL('http://localhost/coding/tasks/build'),
    readJson:async()=>({projectId,prompt:'Build explicit route fixture'}),sendJson:(_res:unknown,status:number,result:typeof response)=>{code=status;response=result;},
  } as unknown as import('./routes/types.js').RouteContext);
  await handle('missing');assert.equal(code,403);assert.equal(calls.length,0);
  await handle(f.project.id);assert.equal(code,202);assert.equal(response.data.status,'queued');assert.equal(response.data.build!.mode,'build');
  const deadline=Date.now()+10000;while(coding.codingActualOperationPending()){assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,10));}
  assert.equal((await coding.listStatus()).tasks[0].status,'review_ready');assert.equal(await git(f.repo,'status','--porcelain'),'');
});

test('journal publication and effect-completion faults preserve unknown frontier and required-write latch',async()=>{
  const exec=promisify(execFile);
  for(const phase of ['before','effect','confirmation']) {
    const result=await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx',path.join(import.meta.dirname,'codingBuildJournalFault.worker.ts'),phase],
      {cwd:path.resolve(import.meta.dirname,'..'),timeout:20000});
    assert.ok(result.stdout.includes('"status":"failed"'));
  }
});

// Fixed literal expectations, including deterministic precedence; never echo the input.
test('path refusal diagnostics preserve strict decoding, safe feedback and the next valid action',async t=>{
 const cases=[['absolute','/synthetic-never-log'],['backslash','src\\never-log'],['whitespace-or-quote','src/private name'],['whitespace-or-quote',"src/private'name"],['control','src/private\u0001name'],['control','src/private\u0085name'],['empty-segment','src//private-name'],['dot-segment','src/./private-name'],['dotdot-segment','src/../private-name'],['depth',Array.from({length:17},(_,i)=>'part'+i).join('/')],['dot-target','.'],['absolute','/a\\ b'],['backslash','src/\\../a b'],['whitespace-or-quote','src/é name'],['dot-target','.']] as const;
 for(const [kind,rejected] of cases)await t.test(kind,async()=>{
  const raw=JSON.stringify({kind:'zeroos.build-action',version:1,action:'WRITE',path:rejected,text:'NEVER_DISPATCH'});
  assert.throws(()=>decodeBuildAction(raw),{message:'BUILD_PATH_INVALID'});
  const f=await loop([raw,{action:'FINAL',summary:'Finish without writing files.'}]);
  await f.pending;
  const progress=f.durable.at(-1)!;
  assert.equal(progress.stopReason,'final');
  assert.equal(calls.length,2);
  assert.deepEqual(progress.steps.map(step=>[step.action,step.outcome]),[['INVALID','refused'],['FINAL','confirmed']]);
  const {signature,...refused}=progress.steps[0];
  assert.match(signature??'',/^[0-9a-f]{32}$/);
  assert.deepEqual(refused,{
   n:1,action:'INVALID',outcome:'refused',refusalKind:'invalid',
   summary:`Invalid model action (BUILD_PATH_INVALID: ${kind}, ${Buffer.byteLength(rejected)} bytes); no effect dispatched.`,
  });
  assert.deepEqual(parseBuildProgress(progress),progress);
  if(rejected!=='.')assert.ok(!JSON.stringify(f.durable).includes(rejected));assert.ok(!JSON.stringify(f.durable).includes('NEVER_DISPATCH'));
  assert.equal(await fs.readFile(path.join(f.worktree,'src/base.txt'),'utf8'),'one one\n');assert.deepEqual(await fs.readdir(f.worktree),['src']);
  assert.deepEqual(await fs.readdir(path.join(f.worktree,'src')),['base.txt']);
 });
});
test('path diagnostic classification keeps prior valid/text/scope and generic INVALID summaries',async()=>{
 for(const path of ['src/base.txt','src/é.txt','.env','...','a..b','a/'.repeat(15)+'b'])assert.doesNotThrow(()=>decodeBuildAction(JSON.stringify({kind:'zeroos.build-action',version:1,action:'READ',path})));
 assert.doesNotThrow(()=>decodeBuildAction(JSON.stringify({kind:'zeroos.build-action',version:1,action:'LIST',path:'.'})));
 assert.throws(()=>decodeBuildAction(JSON.stringify({kind:'zeroos.build-action',version:1,action:'READ',path:'.'})),{message:'BUILD_PATH_INVALID'});
 for(const path of ['',null,42,'a\0b','x'.repeat(513),'\ud800'])assert.throws(()=>decodeBuildAction(JSON.stringify({kind:'zeroos.build-action',version:1,action:'READ',path})),{message:'BUILD_TEXT_INVALID'});
 const outside=JSON.stringify({kind:'zeroos.build-action',version:1,action:'WRITE',path:'outside.txt',text:'never'});
 for(const [raw,kind,summary] of [
  ['not json','invalid','Invalid model action; refused, no effect.'],
  [outside,'out_of_folder','Invalid model action (BUILD_SCOPE); refused, no effect.'],
 ] as const){
  const f=await loop([raw,{action:'FINAL',summary:'Finish without writing files.'}]);
  await f.pending;
  const progress=f.durable.at(-1)!;
  assert.deepEqual(progress.steps.map(s=>[s.action,s.outcome]),[['INVALID','refused'],['FINAL','confirmed']]);
  assert.equal(progress.steps[0].refusalKind,kind);
  assert.equal(progress.steps[0].summary,summary);
  assert.equal(progress.stopReason,'final');
  assert.equal(calls.length,2);
  assert.deepEqual(await fs.readdir(f.worktree),['src']);
  assert.deepEqual(await fs.readdir(path.join(f.worktree,'src')),['base.txt']);
  assert.equal(await fs.readFile(path.join(f.worktree,'src/base.txt'),'utf8'),'one one\n');
 }
});
