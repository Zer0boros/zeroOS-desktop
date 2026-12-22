import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { coding, fixture, fs, path, git, responses, calls, controls, sessions } from './codingBuild.fixture.js';
import { WorkerChannel } from './mlxWorkerChannel.js';

// Synthetic transport, real correlation/parser/settlement owner. No process or model.
function cancellation(signal: AbortSignal, entered: () => void) {
  const stdout = new PassThrough();
  let generation: Record<string, unknown>;
  const stdin = new Writable({write(bytes, _encoding, done) {
    const request = JSON.parse(String(bytes));
    if (request.op === 'chat') { generation = request; queueMicrotask(entered); }
    else if (request.op === 'cancel') {
      stdout.write(JSON.stringify({...request, ok:true, cancelled:true})+'\n');
      stdout.write(JSON.stringify({...generation, ok:false, cancelled:true, error:'Generation cancelled'})+'\n');
    }
    done();
  }});
  const child = Object.assign(new EventEmitter(), {stdin, stdout, stderr:new PassThrough()});
  const channel = new WorkerChannel(child as unknown as ChildProcessWithoutNullStreams, () => assert.fail('valid response retired channel'));
  return channel.request({op:'chat',mode:'coding'}, 10000, signal).finally(() => assert.equal(channel.pendingCount,0));
}

for (const check of ['Stop', 'disposition', 'clean drain']) test(`Run13 correlated cancellation permits ${check}`, async () => {
  const f = await fixture(); let entered!: () => void;
  const waiting = new Promise<void>(resolve => {entered=resolve;});
  responses.push({action:'CREATE',path:'src/retained.txt',text:'retained\n'});
  controls.hold = async signal => { if(calls.length===2) await cancellation(signal, entered); };
  const queued = await coding.submitCodingBuildTask({projectId:f.project.id,prompt:'Build and confirm cancellation'});
  await waiting;
  let failure: unknown;
  let status=500;
  try {
    if(check==='Stop') {
      const {handle}=await import('./routes/coding.js');
      await handle({req:{method:'POST'},res:{},url:new URL('http://localhost/coding/tasks/cancel'),
        readJson:async()=>({id:queued.id}),sendJson:(_res:unknown,code:number)=>{status=code;}
      } as unknown as import('./routes/types.js').RouteContext);
    } else await coding.cancelTask(queued.id);
  } catch(error) { failure=error; }
  const deadline=Date.now()+10000;
  while(coding.codingActualOperationPending()) {assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,10));}
  const stopped=(await coding.listStatus()).tasks.find(t=>t.id===queued.id)!;
  assert.equal(stopped.status,'cancelled');
  assert.equal(await fs.readFile(path.join(stopped.worktreePath!,'src/retained.txt'),'utf8'),'retained\n');
  assert.equal(await git(f.repo,'status','--porcelain'),'');
  if(check==='Stop') {assert.equal(failure,undefined);assert.equal(status,200);}
  if(check==='disposition') {
    const before=await fs.readFile(path.join(f.root,sessions.agentSessionFile),'utf8');
    const disposed=await coding.disposeInterruptedBuildTask(queued.id,true);
    assert.ok(disposed.interruption);
    assert.equal(await fs.readFile(path.join(f.root,sessions.agentSessionFile),'utf8'),before);
  }
  if(check==='clean drain') await sessions.closeAgentSessionAdmission(f.root);
});

test('Run13 failed final checks honestly describe retained draft bytes',async()=>{
  const f=await fixture();
  // Trailing whitespace is stripped and advisory now; a syntax error still blocks.
  responses.push({action:'CREATE',path:'src/draft.js',text:'const retained = ;\n'},
    ...Array.from({length:3},()=>({action:'FINAL',summary:'draft'})));
  const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build failing syntax draft'});
  assert.equal(task.status,'failed');
  assert.equal(await fs.readFile(path.join(task.worktreePath!,'src/draft.js'),'utf8'),'const retained = ;\n');
  assert.match(task.error!.change,/retained/);
  assert.doesNotMatch(task.error!.change,/cleared/);
  assert.equal(await git(f.repo,'status','--porcelain'),'');
  await assert.rejects(coding.reviewTask(task.id,'approve','',task.binding?.digest),/review|candidate|validation|failed/i);
});

test('Run13 invalid RUN feedback retains code and supplies bounded actionable diagnostics',async()=>{
  const f=await fixture();
  const {runBuildLoop,newBuildProgress,newBuildProgressWithPlan}=await import('./codingBuild.js');
  const {parseRunArgv}=await import('./codingBuildRun.js');
  const {localMlxProvider}=await import('./modelProvider.js');
  const progress=newBuildProgressWithPlan();
  responses.push({action:'CREATE',path:'src/test.js',text:'console.log("ok");\n'},
    {action:'RUN',argv:['node','src/test.js']},{action:'FINAL',summary:'refused'});
  let durable=progress;
  await runBuildLoop({progress,worktree:f.repo,roots:['src'],prompt:'Run parser feedback',allowed:p=>p.startsWith('src/'),
    checkpoint:async()=>{},signal:new AbortController().signal,persist:async p=>{durable=p;},provider:localMlxProvider,
    unconfirmed:()=>assert.fail('no generation failure'),modelSeen:async()=>{},run:async argv=>{
      parseRunArgv(argv,p=>p.startsWith('src/')); throw new Error('invalid argv must never launch');
    }});
  const result=JSON.parse(calls[2].at(-1)!.content).result;
  assert.equal(result.code,'BUILD_RUN_PATH');
  assert.match(result.detail,/argument 0/);
  assert.match(result.detail,/--test/);
  assert.match(result.detail,/src\/test.js/);
  assert.match(durable.steps[1].summary,/argument 0/);
  assert.ok([...durable.steps[1].summary].length<=500);
});

for (const [name, proof] of [
  ['plain provider error',{}],['transport loss',{workerRetired:true}],['timeout',{}],
  ['non-boolean cancellation',{cancelled:'true'}],['negative acknowledgement',{cancelled:false}],
] as const) test(`Run13 ${name} without settlement stays UNKNOWN after Stop`,async()=>{
  const f=await fixture(); let entered!:()=>void;
  const waiting=new Promise<void>(resolve=>{entered=resolve;});
  controls.hold=async signal=>{
    entered(); await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
    throw Object.assign(new Error(name),proof);
  };
  const task=await coding.submitCodingBuildTask({projectId:f.project.id,prompt:'Build unknown cancellation'});
  await waiting;
  await assert.rejects(coding.cancelTask(task.id),/unconfirmed/);
  const deadline=Date.now()+10000;
  while(coding.codingActualOperationPending()) {assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,10));}
  await assert.rejects(coding.disposeInterruptedBuildTask(task.id,true),/live or unconfirmed/);
  await assert.rejects(sessions.closeAgentSessionAdmission(f.root),/unconfirmed/);
});

test('Run13 trusted channel pre-dispatch notStarted permits Stop and drain',async()=>{
  const f=await fixture();let entered!:()=>void;
  const waiting=new Promise<void>(r=>{entered=r;});
  controls.hold=async signal=>{
    entered();await new Promise<void>(r=>signal.addEventListener('abort',()=>r(),{once:true}));
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
    const channel=new WorkerChannel(child as unknown as ChildProcessWithoutNullStreams,()=>assert.fail('no dispatch'));
    await channel.request({op:'chat',mode:'coding'},10000,signal);
  };
  const task=await coding.submitCodingBuildTask({projectId:f.project.id,prompt:'Build no-start cancellation'});
  await waiting;await coding.cancelTask(task.id);
  await coding.disposeInterruptedBuildTask(task.id,true);
  await sessions.closeAgentSessionAdmission(f.root);
});

test('Run13 parser keeps restrictions and reports only established argument positions',async()=>{
  const {parseRunArgv,BuildRunRefusal}=await import('./codingBuildRun.js');
  for(const [argv,index,code] of [
    [['node','src/a.js'],0,'BUILD_RUN_PATH'],[['--test','src/a.js','/private/secret.js'],2,'BUILD_RUN_PATH'],
    [['--test','src/../secret.js'],1,'BUILD_RUN_PATH'],[['-e','secret'],0,'BUILD_RUN_PATH'],
    [['--test','outside/a.js'],1,'BUILD_RUN_PATH'],[['src/a.js','\nsecret'],1,'BUILD_RUN_ARGV'],
    [[],undefined,'BUILD_RUN_ARGV'],[['--test'],undefined,'BUILD_RUN_ARGV'],
  ] as const) assert.throws(()=>parseRunArgv([...argv],p=>p.startsWith('src/')),e=>{
    assert.ok(e instanceof BuildRunRefusal);assert.equal(e.message,code);
    assert.equal(e.argumentIndex,index);assert.doesNotMatch(e.message,/secret/);return true;
  });
  assert.deepEqual(parseRunArgv(['--test','src/a.js'],p=>p.startsWith('src/')),['--test','src/a.js']);
});

test('Run13 refusal hints are bounded, omit rejected values and stay readable by the existing store parser',async()=>{
  const f=await fixture();
  const {runBuildLoop,newBuildProgress,newBuildProgressWithPlan,parseBuildProgress}=await import('./codingBuild.js');
  const {parseRunArgv}=await import('./codingBuildRun.js');
  const {localMlxProvider}=await import('./modelProvider.js');
  const names=['a','b','c'].map(c=>`src/${c.repeat(75)}.js`);
  responses.push(...names.map(p=>({action:'CREATE',path:p,text:'0\n'})),
    {action:'RUN',argv:['--test','/private/DO_NOT_ECHO.js']},{action:'FINAL',summary:'refused'});
  let durable=newBuildProgressWithPlan();
  await runBuildLoop({progress:durable,worktree:f.repo,roots:['src'],prompt:'Bounded feedback',allowed:p=>p.startsWith('src/'),
    checkpoint:async()=>{},signal:new AbortController().signal,persist:async p=>{durable=p;},provider:localMlxProvider,
    unconfirmed:()=>assert.fail('no generation failure'),modelSeen:async()=>{},run:async argv=>{
      parseRunArgv(argv,p=>p.startsWith('src/'));throw new Error('must refuse before launch');
    }});
  const result=JSON.parse(calls[4].at(-1)!.content).result;
  assert.match(result.detail,/argument 1/);assert.doesNotMatch(result.detail,/DO_NOT_ECHO|\/private\//);
  assert.ok([...durable.steps[3].summary].length<=500);
  assert.deepEqual(parseBuildProgress(durable),durable);
  assert.ok(result.detail.includes(names[1])&&result.detail.includes(names[2]));
  assert.ok(!result.detail.includes(names[0]));
});
