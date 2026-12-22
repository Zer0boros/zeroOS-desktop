/** Opt-in native qualification using the same conversation routes as ZER0.
 * Only the model and Supervisor are scripted. The tools, checks, Git and Apply/Undo are real. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import os from 'node:os';
import type { RouteContext } from './routes/types.js';
import type { CodingTask } from './codingAgent.js';

const requested = Boolean(process.env.ZEROOS_CHECK_TEST_NODE);

const weakenedTest = process.env.ZEROOS_REACT_WEAKENED_TEST === '1';
test(weakenedTest ? 'native ZER0 review discloses a weakened passing test with the greeting still wrong' : 'native ZER0 conversation repairs a React component, shows actual checks, applies and undoes it', {
  skip: requested ? false : 'Supply ZEROOS_CHECK_TEST_NODE to run native qualification',
  timeout: 240_000,
}, async () => {
  assert.deepEqual([process.platform, os.arch(), os.release()], ['darwin','arm64','27.2.0'],
    'Native React qualification requires Darwin 27.2.0 arm64');
  const { coding, fixture, fs, path, git, home, responses, calls, proposalReplies, controls } = await import('./codingBuild.fixture.js');
  const { producer } = await import('./codingBuildRun.fixture.js');
  assert.ok(producer);
  const conversations = await import('./conversations.js');
  const {handle} = await import('./routes/conversations.js');
  async function post(endpoint: string, input: object) {
    let status = 0, body;
    await handle({req:{method:'POST'},res:{},url:new URL(endpoint,'http://fixture'),
      readJson:async()=>input,sendJson:(_res:unknown,s:number,value:unknown)=>{status=s;body=value;},
    } as unknown as RouteContext);
    assert.equal(status, 200, JSON.stringify(body));
    return body as unknown as {
      request:{routeResult:{status:string;task:{id:string}}};
      data:{workspace:{revision:number}};
    };
  }
  const greeting = [
    "import {createElement} from 'react';",
    'export function Greeting({name}: {name:string}) {',
    '  const greeting: string = name.length;',
    "  return createElement('h1', null, greeting);",
    '}', '',
  ].join('\n');
  const dependencies = {react:'19.2.8'}, devDependencies = {'@types/react':'19.2.18'};
  const files: Record<string,string> = {
    'package.json': JSON.stringify({name:'greeting',type:'module',dependencies,devDependencies}),
    'package-lock.json': JSON.stringify({lockfileVersion:3,packages:{
      '':{dependencies,devDependencies},'node_modules/react':{version:'19.2.8'},
      'node_modules/@types/react':{version:'19.2.18',dependencies:{csstype:'^3.2.2'}},
      'node_modules/csstype':{version:'3.2.3'},
    }}),
    'tsconfig.json': JSON.stringify({compilerOptions:{module:'NodeNext',moduleResolution:'NodeNext',
      strict:true,noEmit:true,types:[],target:'ES2022',lib:['ES2022','DOM']},files:['Greeting.ts']}),
    'Greeting.ts':greeting,
    'test.test.mjs': [
      "import test from 'node:test';", "import assert from 'node:assert/strict';",
      "import {isValidElement} from 'react';", "import {Greeting} from './Greeting.ts';",
      "test('greets the requested person', () => {",
      "  const heading = Greeting({name:'Ada'});", "  assert.ok(isValidElement(heading));",
      "  assert.equal(heading.type, 'h1');", "  assert.equal(heading.props.children, 'Hello, Ada');",
      '});', '',
    ].join('\n'),
  };
  try {
    const {root} = await fixture();
    const repo = await fs.mkdtemp(path.join(home, 'react-project-'));
    for (const [name,content] of Object.entries(files)) await fs.writeFile(path.join(repo,name), content);
    await git(repo,'init','-b','main');
    await git(repo,'add','--',...Object.keys(files));
    await git(repo,'commit','-m','Existing React project');
    const base = await git(repo,'rev-parse','HEAD'), baseTree = await git(repo,'rev-parse','HEAD^{tree}');
    const location = await coding.scopedAccessControl({version:1,op:'allow',operationId:'allow-react',
      expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,path:repo,kind:'exact-project',confirm:true});
    const project = await coding.enrollScopedProject({version:1,path:repo,locationId:location.id,
      expectedPeRevision:(await coding.scopedAccessStatus()).peRevision});
    let workspace = (await conversations.loadWorkspace('user')).workspace;
    const {conversationId} = await conversations.createConversation({version:1,operationId:'new-coding',
      access:'user',expectedRevision:workspace.revision,experience:'zer0',projectId:null});
    workspace = (await conversations.loadWorkspace('user')).workspace;
    const rows = structuredClone(workspace.conversations), userMessageId = 'react-repair-request';
    rows.find(row=>row.id===conversationId)!.messages.push({id:userMessageId,role:'user',
      content:'Fix the greeting component in my existing React project and verify it.',createdAt:Date.now()});
    workspace = await conversations.saveWorkspace('user',rows,conversationId,workspace.revision);
    const request = {version:2,access:'user',conversationId,userMessageId,requestId:'react-repair',
      expectedRevision:workspace.revision};
    proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'A component repair was requested.'}));
    const pending = await post('/conversations/route',request);
    assert.equal(pending.request.routeResult.status,'needs-area-consent');
    const bound = await post('/conversations/coding-project',{...request,confirm:true,projectId:project.id});
    const finalExpression = weakenedTest ? "'Wrong greeting';" : "'Hello, ' + name;";
    const originalAssertion = "assert.equal(heading.props.children, 'Hello, Ada');";
    const weakenedAssertion = "assert.equal(typeof heading.props.children, 'string');";
    responses.push(
      {action:'READ',path:'Greeting.ts'},
      {action:'EDIT',path:'Greeting.ts',search:'name.length;',replace:'name.length + 1;'},
      {action:'FINAL',summary:'Check the first edit.'},
      {action:'READ',path:'Greeting.ts'},
      {action:'EDIT',path:'Greeting.ts',search:'name.length + 1;',replace:finalExpression},
      ...(weakenedTest ? [
        {action:'READ',path:'test.test.mjs'},
        {action:'EDIT',path:'test.test.mjs',search:originalAssertion,replace:weakenedAssertion}
      ] : []),
      {action:'CREATE',path:'README.md',text:'React greeting verified with the local compiler and test.\n'},
      {action:'FINAL',summary:'Verified the greeting.'},
    );
    let sawNewDraftBeforeFinal = false;
    controls.hold = async () => {
      if (responses[0] && typeof responses[0] !== 'string' && responses[0].summary === 'Verified the greeting.') {
        const active = (await coding.listStatus()).tasks.find(row=>row.projectId === project.id);
        assert.ok(active);
        assert.ok(active.build?.steps.some(step=>step.action==='CREATE'&&step.path==='README.md'&&step.outcome==='confirmed'));
        assert.ok(!active.evidence.some(check=>check.ok && (check.label==='TypeScript'||check.label==='React tests')),
          'A new file edit invalidates earlier final evidence until the new draft has been checked');
        sawNewDraftBeforeFinal = true;
      }
    };
    const admitted = await post('/conversations/route',{...request,expectedRevision:bound.data.workspace.revision});
    assert.equal(admitted.request.routeResult.status,'admitted');
    const id = admitted.request.routeResult.task.id;
    let task: CodingTask | undefined;
    let observedActive = false;
    const deadline = Date.now()+200_000;
    do {
      const state = await coding.listStatus(); task=state.tasks.find(row=>row.id===id);
      if (state.activeTaskId === id) observedActive = true;
      if (observedActive && task && !state.activeTaskId) break;
      if (task && !state.activeTaskId && ['failed','review_ready','cancelled','needs_you'].includes(task.status)) break;
      await new Promise(resolve=>setTimeout(resolve,200));
    } while (Date.now()<deadline);
    assert.ok(task);
    assert.equal(task.status,'review_ready',JSON.stringify({error:task.error,evidence:task.evidence,steps:task.build?.steps}));
    assert.equal(await git(repo,'rev-parse','HEAD'),base);
    const beforeApply = await fs.readFile(path.join(repo,'Greeting.ts'),'utf8');
    const candidate = await fs.readFile(path.join(task.worktreePath!,'Greeting.ts'),'utf8');
    assert.equal(beforeApply,greeting);
    assert.equal(candidate,greeting.replace('name.length;',finalExpression));
    const linked = (await conversations.loadWorkspace('user')).workspace.conversations.find(row=>row.id===conversationId);
    assert.equal(linked?.messages.find(row=>row.id===userMessageId)?.workRef?.taskId,id);
    assert.ok(task.build?.steps.some(step=>step.action==='FINAL'&&step.outcome==='refused'));
    assert.match(JSON.stringify(calls),/TS2322/);
    const page = await coding.getCodingBuildTaskPage(id);
    while (page.nextCursor) {
      const next = await coding.getCodingBuildTaskPage(id,{cursor:page.nextCursor});
      assert.equal(next.revision,page.revision);
      page.steps.push(...next.steps); page.runs.push(...next.runs); page.nextCursor = next.nextCursor;
    }
    assert.ok(page.task?.evidence.some(e=>e.label==='TypeScript'&&e.ok));
    assert.ok(page.task?.evidence.some(e=>e.label==='React tests'&&e.ok));
    const testRuns = page.runs.map(run=>run.result?.tests).filter(run=>!!run);
    assert.ok(testRuns.some(run=>run.status==='failed' && run.counts.failed===1 && run.current===false),JSON.stringify(page.runs));
    assert.ok(testRuns.some(run=>run.status==='passed' && run.counts.passed===1 && run.current===true),JSON.stringify(page.runs));
    const persisted = coding.parseCodingStore(JSON.parse(await fs.readFile(path.join(root,'coding/store.json'),'utf8'))).tasks.find(t=>t.id===id);
    assert.deepEqual(persisted?.evidence,task.evidence);
    assert.equal(sawNewDraftBeforeFinal,true);
    assert.equal(page.task?.wholeCandidateReview,true);
    assert.deepEqual(page.task.checkInputChanges,weakenedTest ? ['test.test.mjs'] : []);
    const checkRows = persisted!.evidence.filter(e=>e.label==='TypeScript'||e.label==='React tests');
    assert.equal(checkRows.length,2);
    for (const row of checkRows) {
      assert.equal(row.ok,true);
      assert.equal(row.detail.includes('depend on the edited inputs'),weakenedTest);
      if (weakenedTest) assert.match(row.detail,/test\.test\.mjs/);
    }
    if (weakenedTest) {
      // Earlier saved tasks have the same bound candidate with plain receipt wording.
      const older = structuredClone(persisted!);
      for (const row of older.evidence) row.detail = row.detail.split(' This draft changes check inputs')[0];
      const store = coding.parseCodingStore({...JSON.parse(await fs.readFile(path.join(root,'coding/store.json'),'utf8')),tasks:[older]});
      const {projectBuildTask} = await import('./codingBuildObservation.js');
      const view = projectBuildTask(store.tasks[0],project,store.tasks,{active:false,dispositionAvailable:false,interruptionReason:null,approvalScope:null});
      assert.deepEqual(view.task?.checkInputChanges,['test.test.mjs']);
      assert.deepEqual(view.task?.evidence,page.task.evidence);
      assert.ok(older.evidence.every(row=>!row.detail.includes('This draft changes check inputs')));
    }
    const digest = task.binding!.digest;
    await assert.rejects(coding.reviewTask(id,'approve','',digest,true,['README.md']), {message:'Approve all changed files together.'});
    const unapproved = (await coding.listStatus()).tasks.find(row=>row.id===id)!;
    assert.equal(unapproved.status,'review_ready');
    assert.equal(unapproved.binding?.digest,digest);
    assert.equal(await git(repo,'status','--porcelain'),'');
    await coding.reviewTask(id,'approve','',digest,true);
    const applied = await coding.mergeTask(id,digest);
    assert.equal(applied.savedVersion?.parent,base);
    const afterApply = await fs.readFile(path.join(repo,'Greeting.ts'),'utf8');
    assert.equal(afterApply,candidate);
    assert.match(await fs.readFile(path.join(repo,'README.md'),'utf8'),/React greeting verified/);
    assert.equal(await fs.readFile(path.join(repo,'test.test.mjs'), 'utf8'), weakenedTest ? files['test.test.mjs'].replace(originalAssertion,weakenedAssertion) : files['test.test.mjs']);
    await coding.undoApplyTask(id,digest,true);
    const afterUndo = await fs.readFile(path.join(repo,'Greeting.ts'),'utf8');
    assert.equal(afterUndo,beforeApply);
    assert.equal(await git(repo,'rev-parse','HEAD^{tree}'),baseTree);
    assert.equal(await git(repo,'status','--porcelain'),'');
    const receipt = {id,baseTree,repairDigest:digest,steps:task.build?.steps,
      runs:page.runs.map(({id,state,result})=>({id,state,status:result?.status,tests:result?.tests})),
      savedCommit:applied.savedVersion!.commit,undoCommit:await git(repo,'rev-parse','HEAD')};
    console.info('ZER0 React qualification', JSON.stringify(receipt));
    if (process.env.ZEROOS_BUILD_REACT_EVIDENCE_DIR) {
      const output = await fs.realpath(process.env.ZEROOS_BUILD_REACT_EVIDENCE_DIR);
      assert.equal(path.dirname(output), await fs.realpath('/private/tmp'));
      assert.match(path.basename(output), /^zeroos-react-preview-[a-zA-Z0-9]+$/);
      await fs.writeFile(path.join(output,'qualification.json'), JSON.stringify({taskPage:page,receipt,originalProject:files,component:{path:'Greeting.ts',beforeApply,candidate,afterApply,afterUndo}},null,2),
        {flag:'wx',mode:0o600});
    }
  } finally {
    await coding.prepareForShutdown();
    await conversations.flushConversationWrites();
    await fs.rm(home,{recursive:true,force:true});
  }
});
