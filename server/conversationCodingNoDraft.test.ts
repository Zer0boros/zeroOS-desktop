import assert from 'node:assert/strict';
import {after, test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {calls, coding, config, controls, fixture, fs, home, path, proposalReplies, ramSample, responses, sessions} from './codingBuild.fixture.js';
import {codingInferenceProvider} from './omlx/codingProvider.js';
import {failureView} from '../src/zer0/gates/failureModel.js';
import type {TurnRequest} from '../src/zer0/api/conversationClient.js';
import type {RouteContext} from './routes/types.js';

const conversations = await import('./conversations.js');
const {handle} = await import('./routes/conversations.js');
const {withConversationSection} = await import('./conversationSection.js');
const load = () => withConversationSection('zer0', async () => (await conversations.loadWorkspace('user')).workspace);
after(async () => { await coding.prepareForShutdown(); await fs.rm(home, {recursive:true, force:true}); });

async function send(conversationId: string, content: string, id: string): Promise<TurnRequest> {
  const before = await load(), rows = structuredClone(before.conversations);
  rows.find(chat => chat.id === conversationId)!.messages.push({role:'user', id, content, createdAt:Date.now()});
  const workspace = await withConversationSection('zer0', () => conversations.saveWorkspace('user', rows, conversationId, before.revision));
  return {version:2, access:'user', conversationId, userMessageId:id, requestId:'request-' + id, expectedRevision:workspace.revision};
}

async function routeRequest(input: TurnRequest) {
  const result = await withConversationSection('zer0', async () => {
    let snapshot: import('../shared/contracts/chatRequest.js').ChatRequestSnapshot | undefined;
    const ok = await handle({req:{method:'POST'}, res:{}, url:new URL('http://fixture/conversations/route?experience=zer0'),
      readJson:async () => input, sendJson:(_res:unknown,status:number,reply:{request?:typeof snapshot}) => {
        assert.equal(status, 200, JSON.stringify(reply)); snapshot = reply.request;
      }} as unknown as RouteContext);
    assert.equal(ok, true);
    return snapshot;
  });
  return result;
}

async function route(input: TurnRequest) {
  const result = await routeRequest(input);
  assert.ok(result?.routeResult);
  return result.routeResult;
}

async function settle(id: string) {
  const deadline = Date.now() + 55_000;
  while (Date.now() < deadline) {
    const state = await coding.listStatus(), task = state.tasks.find(t => t.id === id);
    if (!state.activeTaskId && task && !['queued','preparing','generating','applying','testing'].includes(task.status)) return task;
    await new Promise(r => setTimeout(r, 40));
  }
  const state=await coding.listStatus(), task=state.tasks.find(t => t.id===id);
  throw Error('Fixture did not settle: ' + JSON.stringify({status:task?.status,steps:task?.build?.steps,error:task?.error,lastCall:calls.at(-1)?.at(-1)}));
}

async function newSession(suffix:string) {
  await fixture();
  const initial = await load();
  const created = await withConversationSection('zer0', () => conversations.createConversation({
    version:1, operationId:'no-draft-' + suffix, access:'user', expectedRevision:initial.revision, experience:'zer0', projectId:null
  }));
  const area = await coding.getManagedArea();
  await coding.managedAreaControl({version:1, operationId:'no-draft-location-' + suffix, expectedPeRevision:area.peRevision, op:'allow', parent:{path:await fs.mkdtemp(path.join(home,'area-'))}});
  return created;
}
const proposeBuild = () => proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Create the requested file.'}));
const refusedSteps = () => responses.push(...Array.from({length:2}, () => ({action:'CREATE',path:'hello.txt',text:'refused'})));
const successfulSteps = () => responses.push({action:'PLAN',items:[{text:'Create the requested text'},{text:'Check the file'},{text:'Report the result'}]},
    {action:'CREATE',path:'app/hello.txt',text:'new request'},{action:'FINAL',summary:'Created the file.'});

for (const confirmed of [true, false]) test((confirmed ? 'a confirmed worker cancellation' : 'a missing worker acknowledgement')
  + ' at the fallback deadline preserves the failure after one READ', async () => {
  const session = await newSession('fallback-deadline-' + confirmed);
  const submit = async (text:string, suffix:string) => {
    const request = await send(session.conversationId,text,'deadline-' + confirmed + '-' + suffix);
    proposeBuild();
    return route(request);
  };
  successfulSteps();
  const first = await submit('Create app/hello.txt.','create');
  assert.equal(first.status,'admitted',JSON.stringify(first));
  const created = await settle(first.task!.id);
  const digest = created.binding!.digest;
  await coding.reviewTask(created.id,'approve','',digest);
  const saved = await coding.mergeTask(created.id,digest);
  assert.ok(saved.savedVersion);
  const project = (await coding.listStatus()).projects.find(p => p.id === saved.projectId)!;
  const callsBeforeEdit = calls.length;
  const {localMlxProvider: direct} = await import('./modelProvider.js');
  const fallbacks: string[] = [];
  const provider = codingInferenceProvider(direct, {
    settings:{engine:'omlx',requestTimeoutMs:200},
    modelIdentity:() => ({...direct.status(),modelPath:'/synthetic/model',modelSnapshot:'a'.repeat(40)}),
    acquire:async (_model, _signal, refuse) => { refuse?.('memory-pressure'); return undefined; },
    onEngine:() => {}, logInference:event => { if ('reason' in event) fallbacks.push(event.reason); },
  });
  const previous = direct.generateCaller;
  assert.ok(previous && provider.generateCaller);
  direct.generateCaller = provider.generateCaller;
  try {
    responses.push({action:'READ',path:'app/hello.txt'});
    controls.hold = async signal => {
      if (calls.length !== callsBeforeEdit + 2) return;
      await assert.rejects(delay(2000, undefined, {signal}), {name:'AbortError'});
      assert.equal(signal.reason?.name,'TimeoutError');
      if (confirmed) throw Object.assign(new Error('Generation cancelled'), {cancelled:true});
      throw new Error('Generation cancelled without a worker acknowledgement');
    };
    const edit = await submit('Change the text in app/hello.txt to Bonjour.','edit');
    assert.equal(edit.status,'admitted',JSON.stringify(edit));
    const task = await settle(edit.task!.id);
    assert.deepEqual(task.build?.steps.map(({action,outcome}) => [action,outcome]),[['READ','confirmed']]);
    assert.deepEqual(fallbacks,['memory-pressure','memory-pressure']);
    assert.equal(task.status,'failed',JSON.stringify({status:task.status,stop:task.build?.stopReason,why:task.error?.why}));
    assert.equal(task.cancelledAt,undefined);
    const projected = (await coding.getCodingBuildTaskPage(task.id)).task!;
    assert.equal(projected.candidateRecorded,false);
    assert.equal(projected.runCount,0);
    const reason = failureView(projected,{canContinue:false});
    if (confirmed) {
      assert.equal(reason?.reason,'The model step reached its time limit.');
    } else {
      assert.equal(reason?.reasonKey,'provider_unconfirmed');
      const ownership = await sessions.validateAgentSessions((await config.readConfig()).dataRoot);
      assert.ok(ownership!.sessions.some(s => s.lifecycle === 'interrupted'));
    }
    assert.equal(calls.length,callsBeforeEdit + 2);
    assert.equal(await fs.readFile(path.join(project.realPath,'app/hello.txt'),'utf8'),'new request');
    assert.equal(await fs.readFile(path.join(task.worktreePath!,'app/hello.txt'),'utf8'),'new request');
    if (confirmed) {
      controls.hold = undefined;
      responses.push({action:'PLAN',items:[{text:'Read the file'},{text:'Edit the greeting'},{text:'Check the result'}]},
        {action:'READ',path:'app/hello.txt'},{action:'EDIT',path:'app/hello.txt',search:'new request',replace:'Bonjour'},
        {action:'FINAL',summary:'Changed the greeting.'});
      const next = await submit('Change the text in app/hello.txt to Bonjour.','try-again');
      assert.equal(next.status,'admitted',JSON.stringify(next));
      const replacement = await settle(next.task!.id);
      assert.notEqual(replacement.id,task.id);
      assert.equal(replacement.status,'review_ready',JSON.stringify(replacement.error));
      assert.equal(await fs.readFile(path.join(replacement.worktreePath!,'app/hello.txt'),'utf8'),'Bonjour');
    } else {
      const next = await submit('Change the text in app/hello.txt to Bonjour.','try-again');
      assert.equal(next.status,'refused',JSON.stringify(next));
      assert.equal(calls.length,callsBeforeEdit + 2);
    }
  } finally {
    controls.hold = undefined;
    direct.generateCaller = previous;
  }
});

for (const changed of [false, true]) test('a new request after a no-draft folder refusal ' +
  (changed ? 'refuses undisclosed edits' : 'continues the same Coding session'), async () => {
  const suffix = changed ? 'changed' : 'empty', created = await newSession(suffix);
  const first = await send(created.conversationId, 'Create a file named hello.txt', 'first-' + suffix);
  proposeBuild();
  refusedSteps();
  const denied = await route(first); assert.equal(denied.status,'admitted',JSON.stringify(denied));
  const old = await settle(denied.task!.id);
  assert.equal(old.status,'failed'); assert.equal(old.diff,undefined); assert.match(old.error!.why,/^BUILD_OUT_OF_FOLDER:/);
  if (changed) await fs.writeFile(path.join(old.worktreePath!, 'app/unrecorded.txt'), 'unrecorded');

  const next = await send(created.conversationId, 'Create app/hello.txt saying hello', 'second-' + suffix);
  proposeBuild();
  successfulSteps();
  const previousCalls = calls.length, successor = await route(next);
  if (changed) {
    assert.equal(successor.status,'refused',JSON.stringify(successor));
    assert.match(String(successor.reason),/unrecorded draft bytes/); assert.equal(calls.length,previousCalls);
    assert.equal((await coding.listStatus()).tasks.length,1);
    return;
  }
  assert.equal(successor.status,'admitted',JSON.stringify(successor));
  const child = await settle(successor.task!.id);
  assert.notEqual(child.id,old.id); assert.equal(child.status,'review_ready',JSON.stringify({error:child.error, steps:child.build?.steps}));
  assert.equal(await fs.readFile(path.join(child.worktreePath!,'app/hello.txt'),'utf8'),'new request');
  const project=(await coding.listStatus()).projects.find(p=>p.id===child.projectId)!;
  await assert.rejects(fs.stat(path.join(project.realPath,'app/hello.txt')),{code:'ENOENT'});
  assert.deepEqual((await coding.listStatus()).tasks.find(t=>t.id===old.id),old);
  const messages=(await load()).conversations.find(c=>c.id===created.conversationId)!.messages;
  assert.equal(messages.find(m=>m.id===first.userMessageId)?.workRef?.taskId,old.id);
  assert.equal(messages.find(m=>m.id===next.userMessageId)?.workRef?.taskId,child.id);
  const firstPage=(await coding.getCodingBuildTaskPage(old.id)).task!.draft!;
  const secondPage=(await coding.getCodingBuildTaskPage(child.id)).task!.draft!;
  assert.equal(firstPage.id,secondPage.id);
  assert.equal(firstPage.headId,child.id);
  assert.equal(Object.hasOwn(firstPage,'headRequestId'),false,'a later explicit request never appears on the first task');
  assert.equal(secondPage.headRequestId,next.requestId);
  await assert.rejects(coding.getCodingBuildResult(old.id),/superseded|head/);
  const count=calls.length;
  assert.equal((await route(next)).task?.id,child.id); assert.equal(calls.length,count);
});

for (const kind of ['before-first-step','consecutive-empty'] as const) test('fresh explicit user turn after '+kind, async () => {
  const session=await newSession(kind);
  const failures=kind==='before-first-step'?1:2;
  const seen:string[]=[];
  for (let i=1;i<=failures;i++) {
    const req=await send(session.conversationId,'Create a file named hello.txt',kind+'-failed-'+i);
    proposeBuild();
    if (kind==='before-first-step') ramSample.pressureLevel='high'; else refusedSteps();
    const admitted=await route(req);
    assert.equal(admitted.status,'admitted',JSON.stringify(admitted));
    const task=await settle(admitted.task!.id);
    assert.equal(task.status,'failed',JSON.stringify(task.error));
    assert.equal(task.diff,undefined);
    if (kind==='before-first-step') {assert.equal(task.build?.steps.length,0); assert.match(task.error!.why,/memory pressure/i);}
    seen.push(task.id);
    ramSample.pressureLevel='normal';
  }
  const req=await send(session.conversationId,'Create app/hello.txt saying hello',kind+'-valid');
  proposeBuild(); successfulSteps();
  const successor=await route(req);
  assert.equal(successor.status,'admitted',JSON.stringify(successor));
  const child=await settle(successor.task!.id);
  assert.equal(child.status,'review_ready',JSON.stringify(child.error));
  assert.ok(!seen.includes(child.id));
  assert.equal(await fs.readFile(path.join(child.worktreePath!,'app/hello.txt'),'utf8'),'new request');
  const count=calls.length;
  assert.equal((await route(req)).task?.id,child.id);
  assert.equal(calls.length,count);
  const records=await coding.listStatus();
  for (const id of seen) assert.equal(records.tasks.find(t=>t.id===id)?.status,'failed');
});

test('removing inherited draft bytes from a failed successor cannot turn it into an empty predecessor',async()=>{
  const session=await newSession('inherited');
  const first=await send(session.conversationId,'Create app/hello.txt','inherited-one');
  proposeBuild(); successfulSteps();
  const created=await route(first);
  assert.equal(created.status,'admitted',JSON.stringify(created));
  const initial=await settle(created.task!.id);
  assert.equal(initial.status,'review_ready',JSON.stringify(initial.error));

  const next=await send(session.conversationId,'Create a file named hello.txt','inherited-two');
  proposeBuild(); refusedSteps();
  const admitted=await route(next);
  assert.equal(admitted.status,'admitted',JSON.stringify(admitted));
  const failed=await settle(admitted.task!.id);
  assert.equal(failed.status,'failed');
  assert.equal(failed.diff,undefined);
  const file=path.join(failed.worktreePath!,'app/hello.txt');
  assert.equal(await fs.readFile(file,'utf8'),'new request');
  await fs.unlink(file);
  const third=await send(session.conversationId,'Create app/hello.txt again','inherited-three');
  proposeBuild();
  const count=calls.length, result=await route(third);
  assert.equal(result.status,'refused',JSON.stringify(result));
  assert.match(String(result.reason),/inherited a nonempty draft/);
  const messages=(await load()).conversations.find(c=>c.id===session.conversationId)!.messages;
  assert.deepEqual(messages.flatMap(m=>m.workRef?[m.workRef.taskId]:[]),[initial.id,failed.id]);
  assert.equal(calls.length,count);
  assert.equal((await coding.listStatus()).tasks.length,2);
});

test('a stopped managed draft still permits questions but a refused follow-up must not publish a phantom task', async () => {
  const {conversationId} = await newSession('stop-followup');
  const first = await send(conversationId, 'Create app/index.html with a blue background.', 'start-page');
  let entered!: () => void;
  const writing = new Promise<void>(resolve => { entered = resolve; });
  controls.hold = async signal => {
    entered();
    await assert.rejects(delay(30_000, undefined, {signal}), {name:'AbortError'});
    throw Object.assign(new Error('Generation cancelled'), {cancelled:true});
  };
  proposeBuild();
  let stoppedId: string;
  try {
    const started = await route(first);
    assert.equal(started.status, 'admitted', JSON.stringify(started));
    stoppedId = started.task!.id;
    await writing;
    await coding.cancelTask(stoppedId);
    assert.equal((await settle(stoppedId)).status, 'cancelled');
  } finally { controls.hold = undefined; }

  const count = calls.length;
  proposalReplies.push(JSON.stringify({version:2,route:'chat',reason:'Programming question.'}), '8');
  const question = await send(conversationId, 'What does len("Aster214") return in Python? No file changes.', 'question');
  const reply = await routeRequest(question);
  assert.equal(reply?.status, 'completed', JSON.stringify(reply));
  assert.equal(reply?.routeResult, undefined);
  assert.equal(reply?.assistant?.content, '8');
  const next = await send(conversationId, 'Create app/index.html with a blue background.', 'retry-page');
  proposeBuild();
  const refused = await route(next);
  assert.equal(refused.status, 'refused', JSON.stringify(refused));
  assert.match(refused.reason ?? '', /request was stopped/);
  assert.equal(calls.length, count);
  const messages = (await load()).conversations.find(c => c.id === conversationId)!.messages;
  assert.equal(messages.find(m => m.id === next.userMessageId)?.content, 'Create app/index.html with a blue background.');
  assert.deepEqual(messages.flatMap(m => m.workRef ? [m.workRef.taskId] : []), [stoppedId]);
  assert.equal((await coding.getCodingBuildTaskPage(stoppedId)).task?.status, 'cancelled');

  const closed = await coding.disposeInterruptedBuildTask(stoppedId, true);
  assert.ok(closed.interruption);
  assert.equal(closed.status, 'failed');
  assert.equal((await coding.conversationCodingDraftHead(closed.projectId,'user',conversationId))?.taskId, stoppedId);
  const afterClose = await send(conversationId, 'Create app/index.html with a blue background.', 'after-close');
  proposeBuild();
  const blocked = await route(afterClose);
  assert.equal(blocked.status, 'refused', JSON.stringify(blocked));
  assert.match(blocked.reason ?? '', /Continue/);
  assert.equal(calls.length, count);
  const reopened = (await load()).conversations.find(c => c.id === conversationId)!;
  assert.deepEqual(reopened.messages.flatMap(m => m.workRef ? [m.workRef.taskId] : []), [stoppedId]);
  assert.equal((await coding.listStatus()).tasks.length, 1);

  responses.push({action:'PLAN',items:[{text:'Create the page'},{text:'Check the page'},{text:'Report the result'}]},
    {action:'CREATE',path:'app/index.html',text:'<body style="background:blue">Page</body>'},
    {action:'FINAL',summary:'Created the page.'});
  const child = await coding.continueCodingBuildTask(stoppedId, {}, false);
  assert.equal(child.continuedFrom?.taskId, stoppedId);
  assert.equal(child.status, 'review_ready', JSON.stringify(child.error));
  assert.equal((await coding.listStatus()).tasks.length, 2);
});
