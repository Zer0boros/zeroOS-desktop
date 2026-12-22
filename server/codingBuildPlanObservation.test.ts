/** B6 plan-obs (BE): durable ARE progress.plan adapter + engine counts. No agent-set ticks. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {newBuildProgress, type BuildRun} from './codingBuild.js';
import {parseBuildTestReport} from './codingBuildRun.js';
import type {CodingProject,CodingTask} from './codingAgent.js';
import {
  BUILD_PLAN_LIMITS,
  projectBuildPlan,
  projectBuildTask,
  readBuildPlanSource,
  planNamedCheckPassed,
  type BuildPlanSource,
} from './codingBuildObservation.js';

const PLAN: BuildPlanSource = {
  revisions: 0,
  items: [
    {text: 'Read the entrypoint'},
    {text: 'Edit the handler', check: 'Node syntax'},
    {text: 'Run the tests', check: 'Candidate paths'},
    {text: 'Summarize the change'},
  ],
};

function attachPlan(build: ReturnType<typeof newBuildProgress>, plan: BuildPlanSource = PLAN) {
  (build as {plan?: BuildPlanSource}).plan = structuredClone(plan);
  return build;
}

test('readBuildPlanSource accepts durable ARE shape and rejects invalid plans', () => {
  assert.equal(readBuildPlanSource({}), null);
  assert.equal(readBuildPlanSource({plan: {revisions: 0, items: [{text: 'a'}]}}), null, 'fewer than 3 items');
  assert.equal(readBuildPlanSource({plan: {...PLAN, revisions: 3}}), null, 'revisions > 2');
  assert.equal(readBuildPlanSource({plan: {...PLAN, items: [...PLAN.items, {text: 'x'.repeat(81)}]}}), null, 'text > 80 chars');
  assert.equal(readBuildPlanSource({plan: {...PLAN, items: [...PLAN.items.slice(0, 3), {text: 'ok', check: 'c'.repeat(81)}]}}), null, 'check > 80 chars');
  const ok = readBuildPlanSource({plan: PLAN});
  assert.ok(ok);
  assert.equal(ok!.revisions, 0);
  assert.equal(ok!.items.length, 4);
  assert.equal(ok!.items[1].check, 'Node syntax');
  // Transition: legacy provisional `revision` still maps.
  const legacy = readBuildPlanSource({plan: {revision: 1, items: PLAN.items, createdAt: 9}});
  assert.ok(legacy);
  assert.equal(legacy!.revisions, 1);
  assert.equal(BUILD_PLAN_LIMITS.itemsMin, 3);
  assert.equal(BUILD_PLAN_LIMITS.itemNumberMax, 7);
});

test('planNamedCheckPassed matches evidence labels without agent-set ticks', () => {
  assert.equal(planNamedCheckPassed(undefined, [{label: 'Node syntax', ok: true}]), false);
  assert.equal(planNamedCheckPassed('Node syntax', [{label: 'Node syntax', ok: false}]), false);
  assert.equal(planNamedCheckPassed('Node syntax', [{label: 'Node syntax', ok: true}]), true);
  assert.equal(planNamedCheckPassed('Node syntax', [{label: 'Node syntax · src/a.ts', ok: true}]), true);
  assert.equal(planNamedCheckPassed('Node syntax', [{label: 'TypeScript', ok: true}]), false);
});

test('projectBuildPlan counts confirmed edits/runs via itemNumber (and legacy item)', () => {
  const build = attachPlan(newBuildProgress());
  build.stopReason = 'final';
  build.steps = [
    {n: 1, action: 'READ', outcome: 'confirmed', summary: 'Read.', itemNumber: 1} as never,
    {n: 2, action: 'EDIT', outcome: 'confirmed', summary: 'Edit.', itemNumber: 2} as never,
    {n: 3, action: 'EDIT', outcome: 'refused', summary: 'Miss.', itemNumber: 2} as never,
    {n: 4, action: 'EDIT', outcome: 'confirmed', summary: 'Edit2.', item: 2} as never, // legacy pointer
    {n: 5, action: 'RUN', outcome: 'confirmed', summary: 'Run.', itemNumber: 3} as never,
    {n: 6, action: 'FINAL', outcome: 'confirmed', summary: 'Done.'} as never,
  ];
  const evidence = [
    {label: 'Node syntax · src/a.ts', ok: true},
    {label: 'Candidate paths', ok: false},
  ];
  const plan = projectBuildPlan(build, evidence)!;
  assert.equal(plan.items[0].engineSummary, 'No actions recorded');
  assert.equal(plan.items[0].skipped, true, 'READ alone does not clear skipped');
  assert.equal(plan.items[1].engineSummary, '2 edits');
  assert.equal(plan.items[1].engine.edits, 2);
  assert.equal(plan.items[1].checkPassed, true);
  assert.equal(plan.items[1].skipped, false);
  assert.equal(plan.items[2].engineSummary, '1 run');
  assert.equal(plan.items[2].checkPassed, false, 'failed evidence is not a tick');
  assert.equal(plan.items[3].skipped, true);
  assert.equal(plan.skippedCount, 2);
  assert.equal(plan.finishedWithoutCheck, false, 'named checks exist on items');
  assert.equal(plan.finishedSummary, undefined);
  assert.equal(plan.revisions, 0);
});

test('FINAL without any item check exposes Finished without a check; prefers durable flag', () => {
  const bare: BuildPlanSource = {
    revisions: 1,
    items: [
      {text: 'Look around'},
      {text: 'Change a file'},
      {text: 'Stop'},
    ],
  };
  const build = attachPlan(newBuildProgress(), bare);
  build.stopReason = 'final';
  build.steps = [
    {n: 1, action: 'WRITE', outcome: 'confirmed', summary: 'Write.', itemNumber: 2} as never,
    {n: 2, action: 'FINAL', outcome: 'confirmed', summary: 'FINAL confirmed (finished without a check).'} as never,
  ];
  const plan = projectBuildPlan(build, [])!;
  assert.equal(plan.finishedWithoutCheck, true);
  assert.equal(plan.finishedSummary, 'Finished without a check');
  assert.equal(plan.revisions, 1);
  assert.equal(plan.skippedCount, 2);
  assert.equal(plan.items[1].engineSummary, '1 edit');

  // Durable flag wins over derive: named checks present but flag true still reports finishedWithoutCheck.
  const withChecks = attachPlan(newBuildProgress(), PLAN);
  withChecks.stopReason = 'final';
  (withChecks as {finishedWithoutCheck?: boolean}).finishedWithoutCheck = true;
  const flagged = projectBuildPlan(withChecks, [])!;
  assert.equal(flagged.finishedWithoutCheck, true);
  assert.equal(flagged.finishedSummary, 'Finished without a check');

  // Durable false suppresses derive even when FINAL and no named checks.
  const bare2 = attachPlan(newBuildProgress(), bare);
  bare2.stopReason = 'final';
  (bare2 as {finishedWithoutCheck?: boolean}).finishedWithoutCheck = false;
  const suppressed = projectBuildPlan(bare2, [])!;
  assert.equal(suppressed.finishedWithoutCheck, false);
  assert.equal(suppressed.finishedSummary, undefined);
});

test('Run tests needs a settled reporter result for the last draft, even with a passing named check', () => {
  const argv = ['--test', 'app/check.test.js'];
  const counts = {tests:3,passed:3,failed:0,skipped:0,todo:0,cancelled:0};
  const result = {status:'passed',settlement:'confirmed_foreground',exitCode:0,exitSignal:null,durationMs:1,
    stdout:'',stderr:'',tests:parseBuildTestReport(JSON.stringify({k:'end',success:true,counts}),{argv,runStatus:'passed'})} as const;
  const run: BuildRun = {id:'br_fixture',argv,state:'settled',at:1,bundle:'/tmp/fixture',
    producer:{pid:1,sec:1,usec:0,pgid:1,incarnation:'fixture'},result};
  const step = {action:'RUN',outcome:'confirmed',itemNumber:3};
  const build = {plan:PLAN,steps:[step],runs:[run],stopReason:'final'};
  const evidence = [{label:'Candidate paths',ok:true}];
  const testPlan = (input: Parameters<typeof projectBuildPlan>[0]) => projectBuildPlan(input,evidence)!.items[2];
  assert.equal(testPlan(build)?.testStatus,'passed');
  assert.equal(testPlan(build)?.checkPassed,true);
  assert.equal(testPlan({...build,steps:[step,{action:'EDIT',outcome:'confirmed'}]})?.testStatus,'did-not-run');
  for (const action of ['CREATE','WRITE','EDIT']) {
    assert.equal(testPlan({...build,steps:[step,{action,outcome:'unknown'}]})?.testStatus,'did-not-run');
    assert.equal(testPlan({...build,steps:[step,{action,outcome:'refused'}]})?.testStatus,'passed');
  }
  assert.equal(testPlan({...build,runs:[]})?.checkPassed,false);
  const notStarted: BuildRun = {...run,result:{status:'not_started',settlement:'not_started',exitCode:null,exitSignal:null,durationMs:0,stdout:'',stderr:'Pipe EOF'}};
  const refused = {...step,outcome:'refused'};
  assert.equal(testPlan({...build,runs:[notStarted],steps:[refused]})?.testStatus,'did-not-run');
  assert.equal(testPlan({...build,runs:[run,notStarted],steps:[step,refused]})?.checkPassed,false);
});

test('projectBuildTask surfaces plan on the task page and bumps revision with plan', () => {
  const build = attachPlan(newBuildProgress());
  build.startedAt = 1_000;
  build.stoppedAt = 2_000;
  build.stopReason = 'final';
  build.finalSummary = 'done';
  (build as {finishedWithoutCheck?: boolean}).finishedWithoutCheck = false;
  build.steps = [
    {n: 1, action: 'CREATE', outcome: 'confirmed', summary: 'Create.', itemNumber: 2} as never,
    {n: 2, action: 'RUN', outcome: 'confirmed', summary: 'Run.', itemNumber: 2} as never,
    {n: 3, action: 'FINAL', outcome: 'confirmed', summary: 'FINAL confirmed.'} as never,
  ];
  const project = {
    id: 'proj_plan',
    name: 'Plan',
    path: '/tmp/plan',
    realPath: '/tmp/plan',
    allowedRoots: ['src'],
    createdAt: 1,
    updatedAt: 1,
  } as unknown as CodingProject;
  const task = {
    id: 'task_plan',
    projectId: project.id,
    prompt: 'B6 plan observation',
    targetPaths: [],
    status: 'review_ready',
    createdAt: 1,
    updatedAt: 2,
    evidence: [{label: 'Node syntax · src/a.ts', ok: true, detail: 'ok'}],
    build,
  } as CodingTask;
  const options = {active: false, dispositionAvailable: false, interruptionReason: null, approvalScope: 'app'};
  const page = projectBuildTask(task, project, [task], options);
  assert.ok(page.task?.plan, 'plan must be on the task view when progress.plan is present');
  assert.equal(page.task!.plan!.items[1].engineSummary, '1 edit · 1 run');
  assert.equal(page.task!.plan!.items[1].checkPassed, true);
  assert.equal(page.task!.plan!.finishedWithoutCheck, false);
  assert.equal(page.task!.plan!.revisions, 0);
  const unchanged = projectBuildTask(task, project, [task], {...options, revision: page.revision});
  assert.equal(unchanged.unchanged, true);
  // Mutating plan observation inputs must change the page revision.
  (build as unknown as {plan: BuildPlanSource}).plan = {...PLAN, revisions: 1};
  const next = projectBuildTask(task, project, [task], {...options, revision: page.revision});
  assert.equal(next.unchanged, false);
  assert.notEqual(next.revision, page.revision);
  assert.equal(next.task!.plan!.revisions, 1);
});

test('projectBuildTask omits plan when progress.plan is absent', () => {
  const build = newBuildProgress();
  build.steps = [{n: 1, action: 'FINAL', outcome: 'confirmed', summary: 'Done.'}];
  build.stopReason = 'final';
  const project = {id: 'proj_none', name: 'None', path: '/tmp/n', realPath: '/tmp/n', allowedRoots: ['src'], createdAt: 1, updatedAt: 1} as unknown as CodingProject;
  const task = {
    id: 'task_none', projectId: project.id, prompt: 'no plan', targetPaths: [], status: 'review_ready',
    createdAt: 1, updatedAt: 1, evidence: [], build,
  } as CodingTask;
  const page = projectBuildTask(task, project, [task], {active: false, dispositionAvailable: false, interruptionReason: null, approvalScope: null});
  assert.equal(page.task!.plan, undefined);
});
