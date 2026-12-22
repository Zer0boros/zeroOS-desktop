/** Opt-in native qualification using the same conversation routes as ZER0.
 * Only the model and Supervisor are scripted. The native child, permission routes and Git are real. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import os from 'node:os';
import type { RouteContext } from './routes/types.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { BuildRun } from './codingBuild.js';
import type { CodingStore, CodingTask } from './codingAgent.js';

const requested = Boolean(process.env.ZEROOS_CHECK_TEST_NODE);

test('M1 live scoped-project revocation during the real React child', {
  skip: requested ? false : 'Supply ZEROOS_CHECK_TEST_NODE to run native qualification',
  timeout: 240_000,
}, async () => {
  assert.deepEqual([process.platform, os.arch(), os.release()], ['darwin','arm64','27.2.0'],
    'Native React qualification requires Darwin 27.2.0 arm64');
  const { coding, fixture, fs, path, git, home, responses, proposalReplies } = await import('./codingBuild.fixture.js');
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
      "import {writeFile} from 'node:fs/promises';",
      "test('greets the requested person', async () => {",
      "  await writeFile(new URL('../scratch/react-child-started.json', import.meta.url), JSON.stringify({pid:process.pid, at:Date.now()}));",
      "  await new Promise(resolve => setTimeout(resolve, 6000));",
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
    responses.push(
      {action:'READ',path:'Greeting.ts'},
      {action:'EDIT',path:'Greeting.ts',search:'name.length;',replace:"'Hello, ' + name;"},
      {action:'FINAL',summary:'Verify the greeting.'},
    );
    const admitted = await post('/conversations/route',{...request,expectedRevision:bound.data.workspace.revision});
    assert.equal(admitted.request.routeResult.status,'admitted');
    const id = admitted.request.routeResult.task.id;
    const wait = (ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
    const until = Date.now()+180000;
    let activeRun: BuildRun | undefined;
    let child: {pid:number;at:number} | undefined;
    let task:CodingTask|undefined;
    while(Date.now()<until && !child) {
      task=(await coding.listStatus()).tasks.find(t=>t.id===id);
      for(const run of task?.build?.runs??[]) {
        if(!run.argv.includes('--test') || !run.bundle.startsWith(home+'/'))continue;
        try {
          const row=JSON.parse(await fs.readFile(path.join(run.bundle,'job/scratch/react-child-started.json'),'utf8'));
          assert.ok(Number.isSafeInteger(row.pid) && row.pid>1 && Number.isSafeInteger(row.at));
          process.kill(row.pid,0);
          activeRun=run;child=row;break;
        } catch {
          // Poll until the fixture has written a complete marker for a live child.
        }
      }
      if(!child && task && ['failed','review_ready','cancelled','needs_you'].includes(task.status)) {
        throw Error('Terminal before child '+JSON.stringify({status:task.status,error:task.error,evidence:task.evidence,runs:task.build?.runs?.map(r=>[r.argv,r.state,r.result?.status,r.result?.stderr])}));
      }
      if(!child)await wait(75);
    }
    assert.ok(child,'real React test child did not reach its callback');
    assert.ok(activeRun);
    const runId=activeRun.id, childPid=child.pid;
    assert.equal(activeRun.state,'running');
    const codingRoutes=await import('./routes/coding.js');
    async function codingPost(endpoint:string,input:object) {
      let status=0,body:unknown;
      const handled=await codingRoutes.handle({req:{method:'POST',headers:{}},res:{},url:new URL(endpoint,'http://fixture'),
        readJson:async()=>input,sendJson:(_res:unknown,value:number,reply:unknown)=>{status=value;body=reply},
      } as unknown as RouteContext);
      assert.equal(handled,true);
      return {status,body};
    }
    const revokedAt=Date.now();
    const before=await coding.scopedAccessStatus();
    const revoke=await codingPost('/coding/scoped-access',{version:1,op:'revoke',locationId:location.id,expectedPeRevision:before.peRevision});
    assert.equal(revoke.status,200,JSON.stringify(revoke.body));
    const after=await coding.scopedAccessStatus();
    assert.ok(after.peRevision>before.peRevision);
    const revokedLocation=after.locations.find(l=>l.id===location.id);
    assert.ok(revokedLocation?.revokedAt);
    let alive=true;
    let active=true;
    while(Date.now()<until && (alive || active)) {
      const state=await coding.listStatus();
      active=state.activeTaskId === id;task=state.tasks.find(t=>t.id===id);
      try{process.kill(child.pid,0);}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')alive=false;else throw error;}
      if(active||alive) await wait(100);
    }
    assert.ok(task);assert.equal(active,false);assert.equal(alive,false);
    await wait(Math.max(0,child.at+8000-Date.now()));
    task=(await coding.listStatus()).tasks.find(t=>t.id===id)!;
    assert.equal(task.status,'cancelled');
    const denied=await codingPost('/coding/tasks/merge',{id,confirm:true});
    assert.equal(denied.status,403,JSON.stringify(denied.body));
    assert.ok(!task.evidence.some(e=>e.ok && e.label==='React tests'));
    assert.ok(!task.build?.runs?.some(r=>r.result?.tests?.status==='passed'));
    const storePath=path.join(root,'coding/store.json'), pePath=path.join(root,'permissions/store.json');
    const store:CodingStore=JSON.parse(await fs.readFile(storePath,'utf8'));
    const historicalPe=await fs.readFile(pePath);
    const persisted=store.tasks.find(t=>t.id===id)!;
    assert.equal(persisted.status,task.status);
    assert.ok(!persisted.evidence.some(e=>e.ok && e.label==='React tests'));
    assert.equal(await git(repo,'rev-parse','HEAD'),base);
    assert.equal(await git(repo,'rev-parse','HEAD^{tree}'),baseTree);
    assert.equal(await git(repo,'status','--porcelain'),'');
    const linked=(await conversations.loadWorkspace('user')).workspace.conversations.find(row=>row.id===conversationId);
    assert.equal(linked?.messages.find(row=>row.id===userMessageId)?.workRef?.taskId,id);
    const finished=task.build?.runs?.find(row=>row.id===runId);
    assert.equal(finished?.state,'settled','The cancelled task must durably release its exact native run.');
    assert.equal(finished.result?.settlement,'confirmed_foreground');
    assert.equal(finished.result?.status,'cancelled');
    assert.equal(finished.result?.stdout,'');
    assert.equal(finished.result?.stderr,'');
    assert.equal(finished.result?.tests,undefined);
    const receipt=JSON.parse(await fs.readFile(path.join(activeRun.bundle,'control/receipt.json'),'utf8'));
    assert.equal(receipt.status,'cancelled');
    assert.ok(receipt.durationMs<6000 && receipt.signals.some((s: {pid:number,signal:number})=>s.pid===childPid&&s.signal===15));
    await assert.rejects(coding.getCodingBuildTaskPage(id),/authority unavailable/);
    const restored=await coding.scopedAccessControl({version:1,op:'allow',operationId:'reallow-react',expectedPeRevision:after.peRevision,path:repo,kind:'exact-project',confirm:true});
    const reEnrolled=await coding.enrollScopedProject({version:1,path:repo,locationId:restored.id,expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,reallow:true});
    assert.equal(reEnrolled.id,project.id);
    const rendered=await coding.getCodingBuildTaskPage(id);
    assert.equal(rendered.task?.status,'cancelled');
    assert.equal(rendered.runs.find(row=>row.id===runId)?.state,'settled');
    assert.ok(!rendered.task?.evidence.some(e=>e.ok&&e.label==='React tests'));
    assert.equal((await git(repo,'status','--porcelain')),'');
    console.info('M1 native grant revocation',JSON.stringify({task:id,child:child.pid,revokedAt,receipt:receipt.status,nativeMs:receipt.durationMs,taskStatus:task.status,runState:finished.state,mergeStatus:denied.status,reEnrolled:true}));
    // Repeat the old writer's one omitted transition in this synthetic home.
    // Restore the exact old PE epoch and actual pre-revocation RUN record, then
    // let an independent process exercise reallow without the in-memory receipt.
    await coding.prepareForShutdown();
    await conversations.flushConversationWrites();
    const index=persisted.build!.runs!.findIndex(run=>run.id===runId);
    assert.ok(index>=0);
    persisted.build!.runs![index]=activeRun;
    await fs.writeFile(storePath,JSON.stringify(store));
    await fs.writeFile(pePath,historicalPe);
    const reload=await promisify(execFile)(process.execPath,[
      '--experimental-test-module-mocks','--import','./scripts/offline-build-preload.mjs','--import','tsx',
      'server/codingBuildRevokedReload.fixture.ts',id,
    ],{cwd:process.cwd(),env:{...process.env,ZEROOS_BUILD_FIXTURE_HOME:home},timeout:45_000});
    assert.match(reload.stdout,/Historical revoked command released with outcome unknown/);
    console.info(reload.stdout.trim());
  } finally {
    await coding.prepareForShutdown();
    await conversations.flushConversationWrites();
    console.info('M1 retained disposable evidence home',home);
  }
});
