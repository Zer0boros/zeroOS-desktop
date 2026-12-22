import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { coding, fixture, fs, path, git, responses, calls, controls, sessions } from './codingBuild.fixture.js';

const build = (projectId: string) => coding.createCodingBuildTask({ projectId, prompt: 'Build a synthetic candidate and check it.' });
const invalid = 'const answer = ;\n';

test('syntax executable launch failure remains terminal instead of granting correction turns', async () => {
  const result = await promisify(execFile)(process.execPath, ['--experimental-test-module-mocks', '--import', 'tsx',
    path.join(import.meta.dirname, 'codingBuildFinalCheckFailure.worker.ts')], { timeout: 20000 });
  assert.match(result.stdout, /no correction generation/);
});

test('FINAL checks receive the Build deadline signal and abort their child before publishing confirmation', async () => {
  const f = await fixture();
  const { runBuildLoop, newBuildProgress, newBuildProgressWithPlan } = await import('./codingBuild.js');
  const { localMlxProvider } = await import('./modelProvider.js');
  const progress = newBuildProgressWithPlan(); Object.assign(progress.limits, { wallMs: 1000 });
  responses.push({ action: 'FINAL', summary: 'Unreachable.' });
  let durable = progress, reached = false, aborted = false;
  await assert.rejects(runBuildLoop({ progress, worktree: f.repo, roots: ['src'], prompt: 'Synthetic deadline',
    allowed: p => p.startsWith('src/'), checkpoint: async () => {}, signal: new AbortController().signal,
    persist: async p => { durable = p; }, provider: localMlxProvider, unconfirmed: () => assert.fail('no provider loss'),
    modelSeen: async () => {}, checkFinal: async signal => {
      reached = true;
      try { await promisify(execFile)(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], { signal }); }
      catch (error) { aborted = signal?.aborted === true; throw error; }
      return { failures: [], repairable: true };
    } }));
  assert.ok(reached); assert.ok(aborted, 'The loop deadline must interrupt active FINAL checks.');
  assert.equal(durable.stopReason, 'time_budget'); assert.equal(durable.finalSummary, undefined);
  assert.equal(durable.steps[0].outcome, 'unknown');
});

test('invalid syntax FINAL feeds checks to the same loop, EDIT repairs bytes and valid FINAL binds review', async () => {
  const f = await fixture();
  responses.push({ action: 'CREATE', path: 'src/answer.js', text: invalid },
    { action: 'FINAL', summary: 'Invalid candidate is ready.' },
    { action: 'EDIT', path: 'src/answer.js', search: '= ;', replace: '= 42;' },
    { action: 'FINAL', summary: 'Repaired candidate; tests not run.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.deepEqual(task.build!.steps.map(s => [s.action, s.outcome]),
    [['CREATE', 'confirmed'], ['FINAL', 'refused'], ['EDIT', 'confirmed'], ['FINAL', 'confirmed']]);
  const feedback = JSON.parse(calls[2].at(-1)!.content);
  assert.equal(feedback.action, 'FINAL');
  assert.equal(feedback.outcome, 'refused');
  assert.match(JSON.stringify(feedback.result), /Node syntax.*src\/answer.js/);
  assert.equal(feedback.result.correctionOpportunitiesRemaining, 2);
  assert.ok(feedback.result.failures.every((e: { label: string; detail: string }) => [...e.label].length <= 200 && [...e.detail].length <= 800));
  assert.equal(task.build!.finalSummary, 'Repaired candidate; tests not run.');
  assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/answer.js'), 'utf8'), 'const answer = 42;\n');
  assert.ok(task.binding); assert.ok(task.evidence.every(e => e.ok));
  assert.equal((await sessions.validateAgentSessions(f.root))!.sessions.length, 1);
  assert.equal(await git(f.repo, 'status', '--porcelain'), '');
});

test('correction opportunities cannot extend existing step or token budgets', async () => {
  const { runBuildLoop, newBuildProgress, newBuildProgressWithPlan } = await import('./codingBuild.js');
  const { localMlxProvider } = await import('./modelProvider.js');
  for (const [limits, reason] of [[{ steps: 1 }, 'step_budget'], [{ tokens: 5000 }, 'token_budget']] as const) {
    const f = await fixture(), progress = newBuildProgressWithPlan(); Object.assign(progress.limits, limits);
    responses.push({ action: 'FINAL', summary: 'Ready.' }, { action: 'FINAL', summary: 'Unreachable.' });
    let durable = progress;
    await assert.rejects(runBuildLoop({ progress, worktree: f.repo, roots: ['src'], prompt: 'Synthetic bounded checks',
      allowed: p => p.startsWith('src/'), checkpoint: async () => {}, signal: new AbortController().signal,
      persist: async p => { durable = p; }, provider: localMlxProvider, unconfirmed: () => assert.fail('no provider loss'),
      modelSeen: async () => {}, checkFinal: async () => ({ failures: [{ label: 'Node syntax · src/answer.js', detail: 'Invalid syntax.' }], repairable: true }) }));
    assert.equal(durable.stopReason, reason); assert.equal(calls.length, 1);
    assert.equal(durable.steps[0].outcome, 'refused'); assert.equal(durable.finalSummary, undefined);
    assert.ok(durable.chargedTokens <= durable.limits.tokens);
  }
});

test('two correction opportunities exhaust on third invalid FINAL, retaining failed candidate without binding or final-summary latch', async () => {
  const f = await fixture();
  responses.push({ action: 'CREATE', path: 'src/answer.js', text: invalid },
    ...Array.from({ length: 4 }, () => ({ action: 'FINAL', summary: 'Fictional success.' })));
  const task = await build(f.project.id);
  assert.equal(task.status, 'failed');
  assert.equal(calls.length, 4, 'CREATE plus three checked FINALs; no fourth FINAL generation');
  assert.deepEqual(task.build!.steps.slice(1).map(s => s.outcome), ['refused', 'refused', 'refused']);
  assert.equal(task.build!.stopReason, 'execution_failed');
  assert.equal(task.build!.finalSummary, undefined); assert.equal(task.binding, undefined);
  assert.ok(task.evidence.some(e => !e.ok && e.label.includes('Node syntax')));
  assert.match(task.error!.change, /retained/);
  assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/answer.js'), 'utf8'), invalid);
  await assert.rejects(coding.reviewTask(task.id, 'approve', '', undefined));
  assert.equal(await git(f.repo, 'status', '--porcelain'), '');
});

test('whitespace-only blank lines are advisory and do not reject a valid candidate', async () => {
  const f = await fixture(), text = 'const answer = 42;\n  \t \n\t\n';
  responses.push({ action: 'CREATE', path: 'src/answer.js', text }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.equal(calls.length, 2);
  assert.match(task.evidence.find(e => e.label === 'Candidate whitespace')!.detail, /advisory/i);
  // Writes strip trailing whitespace only after visible text; whitespace-only lines stay.
  assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/answer.js'), 'utf8'), text);
});

test('nonblank trailing whitespace is stripped on write and never refuses FINAL', async () => {
  const f = await fixture();
  responses.push({ action: 'CREATE', path: 'src/draft.txt', text: 'draft  \n' }, { action: 'FINAL', summary: 'Ready.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready', JSON.stringify(task.error));
  assert.equal(calls.length, 2);
  assert.equal(task.build!.steps[1].outcome, 'confirmed');
  assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/draft.txt'), 'utf8'), 'draft\n');
  assert.equal(JSON.parse(calls[1].at(-1)!.content).result.trailingWhitespaceRemovedLines, 1);
});

test('fictional model test PASS with zero RUN receipts never becomes verified test PASS', async () => {
  const f = await fixture();
  responses.push({ action: 'CREATE', path: 'src/answer.js', text: 'const answer = 42;\n' },
    { action: 'FINAL', summary: 'All tests passed. Verified PASS.' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'review_ready');
  assert.equal(task.build!.finalSummary, 'All tests passed. Verified PASS.');
  assert.equal(task.build!.runs, undefined);
  const page = await coding.getCodingBuildTaskPage(task.id);
  assert.equal(page.task!.runCount, 0); assert.equal(page.task!.latestRun, null); assert.deepEqual(page.runs, []);
  assert.ok(task.evidence.every(e => !/test.*pass/i.test(e.label)), 'Only static checks passed; no test receipt was invented.');
});

test('secret validation remains terminal with retained bytes and no repair generation', async () => {
  const f = await fixture(), text = 'const secret = "syntheticblocked";\n';
  responses.push({ action: 'CREATE', path: 'src/answer.js', text }, { action: 'FINAL', summary: 'Ready.' },
    { action: 'WRITE', path: 'src/answer.js', text: 'const answer = 42;\n' });
  const task = await build(f.project.id);
  assert.equal(task.status, 'failed'); assert.equal(calls.length, 2); assert.equal(task.binding, undefined);
  assert.equal(task.build!.finalSummary, undefined);
  assert.ok(task.evidence.some(e => e.label === 'Secret scan' && !e.ok));
  assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/answer.js'), 'utf8'), text);
});

test('provider loss during correction keeps refused FINAL and UNKNOWN, with no replay or success', async () => {
  const f = await fixture();
  responses.push({ action: 'CREATE', path: 'src/answer.js', text: invalid }, { action: 'FINAL', summary: 'Ready.' });
  controls.hold = async () => { if (calls.length === 3) throw new Error('synthetic correction transport loss'); };
  const task = await build(f.project.id);
  assert.equal(task.status, 'failed'); assert.equal(task.build!.stopReason, 'provider_unconfirmed');
  assert.equal(task.build!.steps.at(-1)!.outcome, 'refused'); assert.equal(task.build!.finalSummary, undefined);
  assert.equal(task.binding, undefined);
  assert.equal((await sessions.validateAgentSessions(f.root))!.sessions[0].lifecycle, 'interrupted');
  const before = calls.length; await sessions.recoverAgentSessions(f.root); assert.equal(calls.length, before);
  assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/answer.js'), 'utf8'), invalid);
});

test('cancellation during FINAL candidate checks preserves unknown frontier and retained bytes', async () => {
  const f = await fixture();
  responses.push({ action: 'CREATE', path: 'src/answer.js', text: invalid }, { action: 'FINAL', summary: 'Ready.' });
  const owner = await sessions.openCodingAgentSessions(f.root), open = fs.open;
  let cancelled = false;
  const intercept = mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    if (!cancelled && calls.length === 2 && String(args[0]).endsWith('/src/answer.js')) {
      cancelled = true;
      const state = await owner.snapshot(); await owner.cancel(state!.sessions[0].id);
    }
    return open(...args);
  });
  try {
    const task = await build(f.project.id);
    assert.ok(cancelled, 'FINAL actually reached candidate capture/checks');
    assert.equal(task.status, 'cancelled'); assert.equal(task.binding, undefined);
    assert.equal(task.build!.steps.at(-1)!.outcome, 'unknown'); assert.equal(task.build!.finalSummary, undefined);
    assert.equal(calls.length, 2);
    assert.equal(await fs.readFile(path.join(task.worktreePath!, 'src/answer.js'), 'utf8'), invalid);
    assert.equal(await git(f.repo, 'status', '--porcelain'), '');
  } finally { intercept.mock.restore(); }
});

test('a heading-only change cannot alter the tab title even if the new HTML is valid', async () => {
  const f = await fixture();
  const page = '<!doctype html>\n<title>Garden</title>\n<h1>Garden</h1>\n';
  const file = 'src/index.html';
  await fs.writeFile(path.join(f.repo, file), page);
  await git(f.repo,'add','--',file);
  await git(f.repo,'commit','-m','same heading and title');
  responses.push({action:'WRITE',path:file,text:page.replaceAll('Garden','Clouds')},
    {action:'FINAL',summary:'Changed both.'},
    {action:'EDIT',path:file,search:'<title>Clouds</title>',replace:'<title>Garden</title>'},
    {action:'FINAL',summary:'Changed just the heading.'});
  const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Change only the page heading to Clouds. Keep everything else the same.'});
  assert.equal(task.status,'review_ready',JSON.stringify(task.error));
  assert.deepEqual(task.build!.steps.map(s=>s.outcome),['confirmed','refused','confirmed','confirmed']);
  assert.equal(await fs.readFile(path.join(f.repo,file),'utf8'), page);
  assert.equal(await fs.readFile(path.join(task.worktreePath!,file),'utf8'),page.replace('<h1>Garden','<h1>Clouds'));
});

test('scope check distinguishes a simple heading, whole page instructions and complex markup',()=>{
  const prompt='Please change only the heading to Friday';
  const old='<title>Monday</title><h1 id="day">Monday</h1>';
  const check=(before:string,after:string,p=prompt)=>coding.headingEditFailure(p,[{path:'page.html',before:{text:before},after:{text:after}}]);
  assert.equal(check(old,old.replace('>Monday</h1>', '>Friday</h1>')),undefined);
  assert.equal(check(old,old.replaceAll('Monday','Friday'))?.ok,false);
  assert.equal(check(old,old.replaceAll('Monday','Friday'),'Change the title and heading to Friday'),undefined);
  assert.equal(check(old,'other',prompt+' and change the footer'),undefined);
  assert.equal(check('<h1><em>Mon</em></h1>','other'),undefined);
  assert.equal(check('<h1>Monday</h1><h1>Tuesday</h1>','other'),undefined);
  assert.equal(check(old, old.replace('id="day"','id="date"'))?.ok,false);
  assert.equal(check(old, '<h1>Friday</h1>')?.ok,false);
  for (const container of ['script','textarea','template','style','title']) {
    assert.equal(check('<'+container+'>"<h1>Monday</h1>"</'+container+'>','other'),undefined);
  }
  assert.equal(check('<!-- <h1>Monday</h1> -->','other'),undefined);
});

test('unrepaired collateral HTML changes retain a failed scope check and no approval binding',async()=>{
  const f=await fixture();
  const file='src/index.html';
  await fs.writeFile(path.join(f.repo,file),'<title>A</title><h1>A</h1>\n');
  await git(f.repo,'add','--',file);
  await git(f.repo,'commit','-m','one heading');
  responses.push({action:'WRITE',path:file,text:'<title>B</title><h1>B</h1>\n'},
    ...Array.from({length:3},()=>({action:'FINAL',summary:'Changed heading'})));
  const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Change only the heading to B.'});
  assert.equal(task.status,'failed');
  assert.equal(task.binding,undefined);
  assert.ok(task.evidence.some(row=>row.label==='Page heading scope' && !row.ok));
  assert.equal(await fs.readFile(path.join(f.repo,file),'utf8'),'<title>A</title><h1>A</h1>\n');
});

test('heading-only checks compare with the verified draft and defer to later instructions',()=>{
  const base='<title>A</title><h1>A</h1>';
  const draft='<title>B</title><h1>A</h1>';
  const page=(body:string)=>({path:'index.html',before:{text:base},after:{text:body}});
  const other={path:'extra.css',before:null,after:{text:'h1 {color:green}'}};
  const seed=[page(draft),other];
  const prompt='Change only the heading to Sky.';
  const edited=page('<title>B</title><h1>Sky</h1>');
  assert.equal(coding.headingEditFailure(prompt,[edited,other],seed),undefined);
  const wrong=page('<title>B</title><h1>Cloud</h1>');
  assert.match(coding.headingEditFailure(prompt,[wrong,other],seed)?.detail??'',/requested.*text/i);
  assert.equal(coding.headingEditFailure(prompt,[wrong,other],seed,true),undefined);
  assert.equal(coding.headingEditFailure(prompt,[edited],seed)?.ok,false);
  assert.equal(coding.headingEditFailure(prompt,[edited],seed,true),undefined);
  assert.equal(coding.headingEditFailure(prompt,[page('<title>A</title><h1>Sky</h1>'),other],seed)?.ok,false);
});

test('a direct Build preserves a mid-generation instruction until the following boundary', async () => {
  const f=await fixture();
  let release!:()=>void, signal!:()=>void;
  const gate = new Promise<void>(r=>{release=r;});
  const started = new Promise<void>(r=>{signal=r;});
  controls.hold=async()=>{signal();await gate;};
  responses.push({action:'READ',path:'src/base.txt'},{action:'WRITE',path:'src/base.txt',text:'second\n'},{action:'FINAL',summary:'Revised.'});
  const request=build(f.project.id);
  const instruction='Use second instead of first.';
  try {
    await Promise.race([started,request.then(()=>{throw new Error('Expected pending generation');})]);
    const task=(await coding.listStatus()).tasks.find(t=>t.projectId===f.project.id && t.status==='generating');
    assert.ok(task);
    await coding.submitCodingBuildSteer(task.id,{text:instruction,forceMode:'steer'});
  } finally {release();}
  const result=await request;
  assert.equal(result.status,'review_ready',JSON.stringify(result.error));
  assert.equal(result.deliveryLog?.length,1);
  assert.equal(result.pendingDelivery,undefined);
  assert.ok(JSON.stringify(calls[1]).includes(instruction));
  assert.equal(await fs.readFile(path.join(f.repo,'src/base.txt'),'utf8'),'base\n');
});

test('a Build instruction accepted during workspace preparation reaches the first generation once', async () => {
  const f = await fixture();
  let release!: () => void, signal!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const preparing = new Promise<void>(resolve => { signal = resolve; });
  const mkdir = fs.mkdir;
  const hook = mock.method(fs, 'mkdir', async (name: string, options?: Parameters<typeof fs.mkdir>[1]) => {
    if (typeof name === 'string' && path.basename(name) === 'coding-worktrees') {
      signal();
      await gate;
    }
    return mkdir(name, options);
  });
  responses.push({action:'READ',path:'src/base.txt'},{action:'WRITE',path:'src/base.txt',text:'third\n'},{action:'FINAL',summary:'Revised.'});
  const request = build(f.project.id);
  const instruction = 'Use third instead of first.';
  try {
    await Promise.race([preparing, request.then(() => { throw new Error('Missed the preparation step'); })]);
    const task = (await coding.listStatus()).tasks.find(t => t.projectId === f.project.id && t.status === 'preparing');
    assert.ok(task);
    const queued = await coding.submitCodingBuildSteer(task.id, {text:instruction, forceMode:'steer'});
    assert.equal(queued.pendingDelivery?.mode, 'steer');
  } finally {
    hook.mock.restore();
    release();
  }
  const result = await request;
  assert.equal(result.status, 'review_ready', JSON.stringify(result.error));
  assert.equal(result.deliveryLog?.length, 1);
  assert.equal(result.pendingDelivery, undefined);
  assert.ok(JSON.stringify(calls[0]).includes(instruction));
  assert.equal(await fs.readFile(path.join(f.repo, 'src/base.txt'), 'utf8'), 'base\n');
});

test('a verified heading change guides the first diff and a collateral title change gets repair feedback until proved fixed', async () => {
  const f = await fixture();
  const file = 'src/news.html';
  const page = '<!doctype html>\n<title>Yesterday</title>\n<h1 id="day">Yesterday</h1>\n';
  const expected = page.replace('>Yesterday</h1>', '>Sunday Edition</h1>');
  await fs.writeFile(path.join(f.repo, file), page);
  await git(f.repo, 'add', '--', file);
  await git(f.repo, 'commit', '-m', 'heading and title');
  const diff = {action:'DRAFT_DIFF'};
  const final = {action:'FINAL', summary:'Finished.'};
  responses.push(
    {action:'READ', path:file}, {action:'WRITE', path:file, text:expected}, diff,
    {action:'EDIT', path:file, search:'Yesterday', replace:'Sunday Edition'}, diff, diff, final,
    {action:'EDIT', path:file, search:'<title>Sunday Edition</title>', replace:'<title>Yesterday</title>'}, final);
  const task = await coding.createCodingBuildTask({projectId:f.project.id,
    prompt:'Please update only the main heading to "Sunday Edition". Leave all other content unchanged.'});
  assert.equal(task.status,'review_ready',JSON.stringify(task.error));
  const result = (i:number) => JSON.parse(calls[i].at(-1)!.content);
  assert.equal(result(3).example?.action,'FINAL');
  assert.match(result(3).next,/heading/i);
  assert.match(result(3).result.diff,/<h1 id="day">Sunday Edition/);
  for (const n of [4,5,6]) assert.doesNotMatch(result(n).next ?? '',/FINAL/);
  for (const n of [5,6]) {
    assert.equal(result(n).example,undefined);
    assert.match(result(n).next,/restore.*title/i);
    assert.match(result(n).result.diff,/<title>Sunday Edition/);
  }
  assert.equal(result(7).outcome,'refused');
  assert.equal(task.build!.steps.length,9);
  assert.equal(await fs.readFile(path.join(task.worktreePath!,file),'utf8'),expected);
  assert.equal(await fs.readFile(path.join(f.repo,file),'utf8'),page);
});

test('literal heading target requires exact wording on the same verified static page',()=>{
  const original='<title>Morning</title><h1 class="main">Morning</h1>';
  const check=(target:string,value:string,source=original,steered=false)=>{
    const entry={path:'index.html',before:{text:source},after:{text:source.replace('Morning</h1>',value+'</h1>')}};
    return coding.headingEditFailure('Please change only the page heading to '+target,[entry],[],steered);
  };
  for (const [target,expected] of [
    ['Tomorrow.','Tomorrow'],['North221. Keep everything else the same.','North221'],
    ['"Summer Schedule". Leave all other content unchanged.','Summer Schedule'],["'rain'","rain"],
  ]) {
    assert.equal(check(target,expected),undefined);
    const wrong=check(target,'Evening');
    assert.equal(wrong?.label,'Page heading scope',target);
    assert.equal(wrong?.ok,false);
    assert.match(wrong!.detail,/requested.*text/i);
    assert.doesNotMatch(wrong!.detail,/Evening|Tomorrow|North221|Summer Schedule|rain/);
  }
  assert.equal(check('Tomorrow','tomorrow')?.ok,false);
  assert.equal(check('Tomorrow','Evening',original,true),undefined);
});

test('ambiguous heading targets and complex or unrelated pages keep existing collateral checks only',()=>{
  const original='<title>Morning</title><h1>Morning</h1>';
  const check=(target:string,source=original)=>{
    const after=source.replace('Morning</h1>','Evening</h1>');
    return coding.headingEditFailure('Change only the heading to '+target,[{path:'news.html',before:{text:source},after:{text:after}}]);
  };
  for(const request of ['Tomorrow or Tonight','a shorter title','a more descriptive phrase','uppercase','UPPERCASE','TitleCase','"Evening" or "Tonight"','Tomorrow, please','Tomorrow!','Tomorrow and also update the footer','"Tomorrow']) {
    assert.equal(check(request),undefined,request);
  }
  assert.equal(coding.headingEditFailure('Change only the heading to Tomorrow.',
    [{path:'news.html',before:{text:original},after:{text:original.replace('Morning</h1>','Tomorrow.</h1>')}}]),undefined);
  const distinctTitle=original.replace('<title>Morning','<title>Different');
  assert.equal(check('a shorter title',distinctTitle),undefined);
  assert.match(check('Tomorrow',distinctTitle)?.detail??'',/requested.*text/i);
  for(const page of [original+'<script>void 0</script>',original+'<h1>Two</h1>','<h1>Morning</h1>']) {
    assert.equal(check('Tomorrow',page),undefined,page);
  }
  assert.equal(coding.headingEditFailure('Change only the heading to a shorter title',
    [{path:'news.html',before:{text:original},after:{text:original.replaceAll('Morning','Evening')}}])?.ok,false);
});

test('wrong literal heading fails feedback and FINAL until the requested text is verified',async()=>{
  const f=await fixture();
  const file='src/index.html';
  const before='<title>Afternoon</title>\n<h1>Afternoon</h1>\n';
  const wrong=before.replace('Afternoon</h1>','Evening</h1>');
  await fs.writeFile(path.join(f.repo,file),before);
  await git(f.repo,'add','--',file);
  await git(f.repo,'commit','-m','literal request');
  const final={action:'FINAL',summary:'Heading changed.'};
  responses.push({action:'READ',path:file},{action:'WRITE',path:file,text:wrong},{action:'DRAFT_DIFF'},final,
    {action:'EDIT',path:file,search:'Evening',replace:'Tomorrow'},final);
  const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Change only the page heading to Tomorrow.'});
  assert.equal(task.status,'review_ready');
  const feedback=(index:number)=>JSON.parse(calls[index].at(-1)!.content);
  assert.equal(feedback(2).result.checks.code,'BUILD_EDIT_CHECKS_FAILED');
  assert.equal(feedback(3).example,undefined);
  assert.doesNotMatch(feedback(3).next??'',/FINAL/);
  assert.equal(feedback(4).outcome,'refused');
  assert.equal(feedback(5).result.finalChecks.passed,true);
  assert.equal(await fs.readFile(path.join(task.worktreePath!,file),'utf8'),wrong.replace('Evening','Tomorrow'));
  assert.equal(await fs.readFile(path.join(f.repo,file),'utf8'),before);
});

test('wrong literal heading without repair never binds a draft for approval',async()=>{
  const f=await fixture();
  const file='src/news.htm';
  const before='<title>Today</title><h1>Today</h1>\n';
  await fs.writeFile(path.join(f.repo,file),before);
  await git(f.repo,'add','--',file);
  await git(f.repo,'commit','-m','literal request');
  responses.push({action:'WRITE',path:file,text:before.replace('Today</h1>','Different</h1>')},
    ...Array.from({length:3},()=>({action:'FINAL',summary:'Changed heading'})));
  const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Set only the heading to "This Week".'});
  assert.equal(task.status,'failed');
  assert.equal(task.binding,undefined);
  assert.ok(task.evidence.some(row=>row.label==='Page heading scope' && !row.ok && /requested.*text/i.test(row.detail)));
  assert.equal(await fs.readFile(path.join(f.repo,file),'utf8'),before);
});

test('exact heading repair identifies a missing final newline and preserves all other checks', async () => {
  const {headingEditFailure} = await import('./codingAgent.js');
  const before='<title>Morning</title><h1>Morning</h1>\n';
  const page=before.replace('<h1>Morning','<h1>Afternoon');
  const check=(text:string)=>headingEditFailure('Change only the heading to Afternoon',
    [{path:'src/index.html',before:{text:before},after:{text}}]);
  assert.match(check(page.trimEnd())?.detail??'',/final newline/);
  assert.doesNotMatch(check(page.replace('Morning','Afternoon').trimEnd())?.detail??'',/final newline/);
  assert.equal(check(page),undefined);
});

test('a literal heading revision compares against the verified seed, including a newly created file',()=>{
  const initial='<title>Elm</title><h1>Elm</h1>\n';
  const page=(heading:string)=>({path:'src/index.html',before:null,after:{text:initial.replace('Elm</h1>',heading+'</h1>')}});
  const check=(old:string,value:string)=>coding.headingEditFailure('Change only the heading to "Pine Park".',[page(value)],[page(old)]);
  for(const old of ['Elm','Maple']){
    assert.equal(check(old,'Pine Park'),undefined);
    assert.match(check(old,'Cedar')?.detail??'',/requested.*text/i);
  }
});

test('after heading Apply and exact Undo, a stale name cannot become an approvable draft',async()=>{
  const f=await fixture();
  const file='src/index.html',primary=path.join(f.repo,file);
  const page=(heading:string)=>'<!doctype html>\n<title>Elm</title>\n<h1>'+heading+'</h1>\n';
  await fs.writeFile(primary,page('Pine'));
  await git(f.repo,'add','--',file);
  await git(f.repo,'commit','-m','distinct title and heading');
  const final={action:'FINAL',summary:'Heading changed.'};
  const edit={action:'EDIT',path:file,search:'<h1>Pine</h1>',replace:'<h1>Cedar</h1>'};
  responses.push({action:'READ',path:file},edit,{action:'DRAFT_DIFF'},final);
  const first=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Change only the heading to Cedar.'});
  assert.equal(first.status,'review_ready');
  assert.doesNotMatch(JSON.parse(calls[3].at(-1)!.content).next??'',/old wording is still required/i);
  assert.equal(await fs.readFile(primary,'utf8'),page('Pine'));
  const digest=first.binding!.digest;
  await coding.reviewTask(first.id,'approve','',digest);
  await coding.mergeTask(first.id,digest);
  assert.equal(await fs.readFile(primary,'utf8'),page('Cedar'));
  const undone=await coding.undoApplyTask(first.id,digest,true);
  assert.equal(undone.undo?.phase,'undone');
  assert.equal(await fs.readFile(primary,'utf8'),page('Pine'));

  responses.push({action:'READ',path:file},edit,final,final,final);
  const second=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Change only the heading to Juniper.'});
  assert.equal(second.status,'failed');
  assert.equal(second.binding,undefined);
  assert.ok(second.evidence.some(row=>row.label==='Page heading scope' && !row.ok && /requested.*text/i.test(row.detail)));
  assert.equal(await fs.readFile(primary,'utf8'),page('Pine'));
  assert.equal(await git(f.repo,'status','--porcelain'),'');
});

test('an already satisfied literal heading stays protected on both original and seeded pages',()=>{
  for(const title of ['Elm','Pine']){
    const page=(heading:string)=>({text:'<title>'+title+'</title><h1>'+heading+'</h1>'});
    const entry=(heading:string)=>({path:'src/index.html',before:page('Pine'),after:page(heading)});
    for(const prompt of ['Change only the heading to "Pine".','Set only the heading to Pine.']){
      assert.equal(coding.headingEditFailure(prompt,[entry('Pine')]),undefined);
      assert.match(coding.headingEditFailure(prompt,[entry('Cedar')])?.detail??'',/requested.*text/i);
      const draft=(heading:string)=>({...entry(heading),before:page('Oak')});
      assert.match(coding.headingEditFailure(prompt,[draft('Cedar')],[draft('Pine')])?.detail??'',/requested.*text/i);
      assert.equal(coding.headingEditFailure(prompt,[draft('Pine')],[draft('Pine')]),undefined);
    }
  }
});

test('an already satisfied literal request cannot bind an unrelated replacement for approval',async()=>{
  const f=await fixture();
  const file='src/index.html',primary=path.join(f.repo,file);
  const before='<!doctype html>\n<title>Elm</title>\n<h1>Pine</h1>\n';
  await fs.writeFile(primary,before);
  await git(f.repo,'add','--',file);
  await git(f.repo,'commit','-m','already correct heading');
  responses.push({action:'READ',path:file},{action:'EDIT',path:file,search:'<h1>Pine</h1>',replace:'<h1>Cedar</h1>'},
    {action:'DRAFT_DIFF'},...Array.from({length:3},()=>({action:'FINAL',summary:'Heading changed.'})));
  const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Change only the heading to "Pine".'});
  assert.equal(task.status,'failed');
  assert.equal(task.binding,undefined);
  assert.ok(task.evidence.some(row=>row.label==='Page heading scope' && !row.ok && /requested.*text/i.test(row.detail)));
  assert.equal(await fs.readFile(primary,'utf8'),before);
  assert.equal(await git(f.repo,'status','--porcelain'),'');
});
