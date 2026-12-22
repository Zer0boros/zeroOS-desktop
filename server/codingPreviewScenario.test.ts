import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { coding, fixture, fs, git, home, path, permissions, responses } from './codingBuild.fixture.js';
import { buildCodingPreviewSnapshot, codingPreviewPipeRenderer, parseCodingPreviewScenario, runCodingPreviewSteps, type CodingPreviewRenderer } from './codingPreviewScenario.js';

const steps = [{ action:'click', elementId:'increment' }, { action:'expect-text', elementId:'count', text:'1' }];
const request = { version:1, id:'task_01234567', candidateDigest:'a'.repeat(64), name:'Counter increases', confirm:true, steps };
const asset = { path:'app/index.html', mode:'100644' as const, text:'<output id="count">0</output>' };

function previewGate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return {promise,resolve};
}

after(async () => { await coding.prepareForShutdown(); await fs.rm(home, { recursive:true, force:true }); });

test('preview accepts a confirmed draft and a bounded sequence with an exact text assertion', () => {
  assert.deepEqual(parseCodingPreviewScenario(request).steps, steps);
  assert.throws(() => parseCodingPreviewScenario({ ...request, confirm:false }), /preview scenario/);
  assert.throws(() => parseCodingPreviewScenario({ ...request, path:'/private/outside' }), /preview scenario/);
  assert.throws(() => parseCodingPreviewScenario({ ...request, steps:[{ action:'click', elementId:'a, body' }] }), /element ID/);
  assert.throws(() => parseCodingPreviewScenario({ ...request, steps:[{ action:'evaluate', code:'bad' }] }), /element ID/);
  assert.throws(() => parseCodingPreviewScenario({ ...request, steps:[steps[0]] }), /text check/);
  assert.throws(() => parseCodingPreviewScenario({ ...request, steps:new Array(13).fill(steps[0]) }), /preview scenario/);
});

test('preview snapshot is deterministic and rejects unapproved asset shapes and ambiguous paths', () => {
  const script = { path:'app/scripts/app.mjs', mode:'100644' as const, text:'export const step = 1;' };
  const a = buildCodingPreviewSnapshot([asset, script]);
  assert.deepEqual(a, buildCodingPreviewSnapshot([script, asset]));
  assert.notEqual(a.digest, buildCodingPreviewSnapshot([asset, { ...script, text:'export const step = 2;' }]).digest);
  assert.ok(Object.isFrozen(a.assets[0]));
  for (const name of ['app/../outside.js', 'app/.hidden/file.js', 'app/query?.js', 'app/photo.png', 'private/sibling.js']) {
    assert.throws(() => buildCodingPreviewSnapshot([asset, { ...script, path:name }]), /does not support/);
  }
  assert.throws(() => buildCodingPreviewSnapshot([asset, { ...asset, path:'app/Index.html' }]), /does not support/);
  assert.throws(() => buildCodingPreviewSnapshot([script]), /index.html/);
});

test('preview encodes bounded RGB as metadata-free PNG and withholds results on invalid frames or cleanup', async () => {
  const prepared = parseCodingPreviewScenario(request);
  const snapshot = buildCodingPreviewSnapshot([asset]);
  const signal = new AbortController().signal;
  let closed = 0;
  const page = {
    click:async()=>true, text:async()=>'1',
    capture:async()=>({width:2,height:1,rgb:Buffer.from([1,2,3,4,5,6])}),
    close:async()=>{closed++;},
  };
  const run = (renderer:CodingPreviewRenderer) => runCodingPreviewSteps(snapshot,prepared.steps,renderer,signal,async()=>{});
  const result = await run(async()=>page);
  assert.equal(result.outcome,'passed');
  const png = result.screenshot!;
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[2,1]);
  assert.equal(png.subarray(-8,-4).toString('ascii'),'IEND');
  await assert.rejects(run(async()=>({...page,capture:async()=>({width:641,height:1,rgb:Buffer.alloc(1923)})})),/invalid preview frame/);
  assert.equal(closed,2);
  await assert.rejects(run(async()=>({...page,close:async()=>{throw new Error('Unconfirmed renderer exit');}})),/Unconfirmed renderer exit/);
});

test('an abort arriving at the dispatch boundary prevents opening the renderer', async () => {
  const controller = new AbortController();
  const snapshot = buildCodingPreviewSnapshot([asset]);
  let opened = false;
  await assert.rejects(runCodingPreviewSteps(snapshot,parseCodingPreviewScenario(request).steps,async()=>{
    opened = true;
    throw new Error('Renderer must not open.');
  },controller.signal,async()=>{queueMicrotask(()=>controller.abort(new Error('Preview stopped.')));}),/Preview stopped/);
  assert.equal(opened,false);
});

test('the preview pipe sends only closed operations and waits for verified retirement', async t => {
  const snapshot = buildCodingPreviewSnapshot([asset]);
  const scenario = parseCodingPreviewScenario(request);
  const signal = new AbortController().signal;
  let retired = 0;
  const commands: object[] = [];
  const replies = [{ok:true},{ok:true,clicked:true},{ok:true,text:'1'},{ok:true,width:1,height:1,rgb:'AQID'},{ok:true}];
  const renderer = codingPreviewPipeRenderer(async()=>({
    exchange:async command=>{commands.push(command);return replies.shift();},
    retire:async()=>{retired++;},
  }));
  const run = (withRenderer:CodingPreviewRenderer) => runCodingPreviewSteps(snapshot,scenario.steps,withRenderer,signal,async()=>{});
  const result = await run(renderer);
  assert.deepEqual(commands,[
    {operation:'open',assets:snapshot.assets}, {operation:'click',elementId:'increment'},
    {operation:'text',elementId:'count'}, {operation:'frame'}, {operation:'close'},
  ]);
  assert.equal(result.outcome,'passed');
  assert.equal(retired,1);
  assert.equal(result.screenshot?.readUInt32BE(16),1);
  await assert.rejects(run(codingPreviewPipeRenderer(async()=>({
    exchange:async()=>({ok:true,unexpected:true}),retire:async()=>{retired++;},
  }))),/did not settle/);
  assert.equal(retired,2);

  const bounded = codingPreviewPipeRenderer(async()=>({
    exchange:async command=>{
      const op=(command as {operation:string}).operation;
      return op==='click'?{ok:true,clicked:true}:op==='frame'?{ok:true,width:1,height:1,rgb:'AQID'}:{ok:true};
    },
    retire:async()=>{retired++;},
  }));
  const page = await bounded(snapshot,signal);
  try {
    await assert.rejects(page.capture!(signal),/completed steps/);
    for(let i=0;i<12;i++) assert.equal(await page.click('increment',signal),true);
    await assert.rejects(page.click('increment',signal),/step limit/);
    await page.capture!(signal);
    await assert.rejects(page.capture!(signal),/only be taken once/);
  } finally { await page.close(); }
  assert.equal(retired,3);

  const deadline = new AbortController();
  t.mock.method(AbortSignal,'timeout',()=>deadline.signal);
  const timed = await codingPreviewPipeRenderer(async()=>({
    exchange:async()=>({ok:true}),
    retire:async()=>{retired++;deadline.abort(new Error('Preview deadline expired.'));},
  }))(snapshot,signal);
  await assert.rejects(timed.close(),/deadline expired/);
  assert.equal(retired,4);
});

test('verified draft previews exact base plus draft assets, reports assertions and withholds stale or stopped results', { timeout:120_000 }, async () => {
  const {root} = await fixture();
  const repo = await fs.mkdtemp(path.join(home, 'preview-repo-'));
  await fs.mkdir(path.join(repo,'app'));
  await fs.writeFile(path.join(repo,'app/index.html'),asset.text);
  await fs.writeFile(path.join(repo,'app/counter.mjs'),'export const step = 0;\n');
  await fs.writeFile(path.join(repo,'outside.txt'),'outside this app\n');
  await git(repo,'init','-b','main'); await git(repo,'add','.'); await git(repo,'commit','-m','Preview fixture');
  const project = await coding.registerProject({path:repo,allowedRoots:['app']});
  await permissions.grantProject({projectId:project.id,path:repo,allowedRoots:['app']});
  responses.push(
    {action:'READ',path:'app/counter.mjs'},
    {action:'EDIT',path:'app/counter.mjs',search:'step = 0',replace:'step = 1'},
    {action:'FINAL',summary:'Counter step updated.'},
  );
  const task = await coding.createCodingBuildTask({projectId:project.id,prompt:'Update the fixture counter step.'});
  assert.equal(task.status,'review_ready',JSON.stringify(task.error));
  const body = {...request,id:task.id,candidateDigest:task.binding!.digest};
  const signal = new AbortController().signal;
  const store = path.join(root,'coding/store.json');
  const before = await fs.readFile(store);
  let opens=0, closes=0, displayed='0';
  const renderer: CodingPreviewRenderer = async snapshot => {
    opens++;
    assert.equal(snapshot.entry,'app/index.html');
    assert.deepEqual(snapshot.assets,[{path:'app/counter.mjs',text:'export const step = 1;\n'},{path:asset.path,text:asset.text}]);
    return {
      click:async id=>{assert.equal(id,'increment');return true;},
      text:async id=>{assert.equal(id,'count');return displayed;},
      close:async()=>{closes++;},
    };
  };
  await assert.rejects(coding.runCodingPreviewScenario({...body,candidateDigest:'0'.repeat(64)},renderer,signal),/draft changed/i);
  assert.equal(opens,0);
  const failed = await coding.runCodingPreviewScenario(body,renderer,signal);
  assert.deepEqual([failed.outcome,failed.completedSteps],['failed',1]);
  displayed='1';
  const passed = await coding.runCodingPreviewScenario(body,renderer,signal);
  assert.deepEqual([passed.outcome,passed.completedSteps],['passed',2]);
  assert.equal(passed.taskId,task.id);
  assert.equal(passed.candidateDigest,task.binding!.digest);
  assert.equal(passed.snapshotDigest,failed.snapshotDigest);
  assert.equal(passed.scenarioDigest,failed.scenarioDigest);

  const immediate = assert.rejects(coding.runCodingPreviewScenario(body,renderer,signal),/stopped/i);
  await coding.cancelTask(task.id);
  await immediate;
  assert.equal(opens,2);

  const opened = previewGate<AbortSignal>(), release = previewGate<void>();
  const preview = coding.runCodingPreviewScenario(body,async (_snapshot,controlledSignal)=>({
    click:async()=>{opened.resolve(controlledSignal);await release.promise;return true;},
    text:async()=>{throw new Error('Must not reach the next step.');},
    close:async()=>{closes++;},
  }),signal);
  const guarded = assert.rejects(preview,/stopped|cancelled/i);
  const controlled = await Promise.race([opened.promise,preview.then(()=>{throw new Error('Preview ended before click.');})]);
  await coding.cancelTask(task.id);
  assert.ok(controlled.aborted);
  release.resolve();
  await guarded;
  assert.equal(closes,3);
  assert.deepEqual(await fs.readFile(store),before);
  assert.equal((await coding.getCodingBuildTaskPage(task.id)).task!.previewAvailable,false);

  const reading = previewGate<AbortSignal>(), finish = previewGate<void>();
  const revoked = coding.runCodingPreviewScenario(body,async (_snapshot,controlledSignal)=>({
    click:async()=>true,
    text:async()=>{reading.resolve(controlledSignal);await finish.promise;return '1';},
    close:async()=>{closes++;},
  }),signal);
  const rejected = assert.rejects(revoked,/revok|cancel|approval|abort/i);
  const readingSignal = await Promise.race([reading.promise,revoked.then(()=>{throw new Error('Preview ended before assertion.');})]);
  try { await permissions.revokeProject(project.id);assert.ok(readingSignal.aborted); }
  finally { finish.resolve(); }
  await rejected;
  assert.equal(closes,4);
});

test('revoking the parent folder aborts the current scoped preview step', { timeout:120_000 }, async () => {
  await fixture();
  const parent = await fs.mkdtemp(path.join(home,'preview-scope-'));
  const repo = path.join(parent,'repo');
  await fs.mkdir(path.join(repo,'app'),{recursive:true});
  await fs.writeFile(path.join(repo,'app/index.html'),asset.text);
  await git(repo,'init','-b','main'); await git(repo,'add','.'); await git(repo,'commit','-m','Preview fixture');
  const location = await coding.scopedAccessControl({version:1,op:'allow',operationId:'preview-allow',
    expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,path:parent,kind:'recursive-parent',confirm:true});
  const project = await coding.enrollScopedProject({version:1,path:repo,locationId:location.id,
    expectedPeRevision:(await coding.scopedAccessStatus()).peRevision});
  responses.push({action:'WRITE',path:asset.path,text:'<button id="increment">+</button><output id="count">0</output>'},
    {action:'FINAL',summary:'Update scope fixture.'});
  const task = await coding.createCodingBuildTask({projectId:project.id,prompt:'Update the scope fixture.'});
  assert.equal(task.status,'review_ready',JSON.stringify(task.error));
  assert.equal(task.binding!.version,2);
  const opened = previewGate<AbortSignal>(), release = previewGate<void>();
  let closed = false;
  const run = coding.runCodingPreviewScenario({...request,id:task.id,candidateDigest:task.binding!.digest},
    async (_snapshot,signal)=>({
      click:async()=>{opened.resolve(signal);await release.promise;return true;},
      text:async()=>{throw new Error('Must not reach the next step.');},
      close:async()=>{closed=true;},
    }),new AbortController().signal);
  const failure = assert.rejects(run,/revok|cancel|approval|abort/i);
  const signal = await Promise.race([opened.promise,run.then(()=>{throw new Error('Preview ended before click.');})]);
  try {
    await coding.scopedAccessControl({version:1,op:'revoke',locationId:location.id,expectedPeRevision:(await coding.scopedAccessStatus()).peRevision});
    assert.equal(signal.aborted,true);
  } finally { release.resolve(); }
  await failure;
  assert.equal(closed,true);
});
