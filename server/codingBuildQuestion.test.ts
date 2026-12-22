import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { coding, calls, controls, fixture, fs, home, responses } from './codingBuild.fixture.js';
import { answerBuildQuestion, parseBuildQuestionHistory } from './codingBuildQuestion.js';
import type { CallerSelection } from './callerContracts.js';
import type { ModelProvider } from './modelProvider.js';
const {sourceBuild}=await import('./seedScenario.fixture.js');
const {isConversationBuild}=await import('./codingBuild.js');

after(async () => { await coding.prepareForShutdown(); await fs.rm(home, { recursive:true, force:true }); });

const selection: CallerSelection = { provider:'fixture', model:'fixture', runtime:'mlx-lm', mode:'coding', maxTokens:4096, temperature:0.2 };
function deferred() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

test('a question runs after the first settled step and never becomes a Build instruction', {timeout:90_000}, async () => {
  await fixture();
  const first = deferred(), resumeFirst = deferred(), inQuestion = deferred(), resumeQuestion = deferred();
  controls.hold = async () => {
    if (calls.length === 1) { first.release(); await resumeFirst.ready; }
    else if (calls.length === 2) {
      inQuestion.release();
      await resumeQuestion.ready;
      responses.unshift(JSON.stringify({ answer:'The first file is in the draft.' }));
    }
  };
  const run = sourceBuild('review_ready','between-step-question',false,{'app/extra.txt':'additional\n'});
  try {
    await first.ready;
    const active = (await coding.listStatus()).tasks.find(row => row.status === 'generating')!;
    assert.ok(isConversationBuild(active.build));
    const origin = active.build.origin;
    const request = { id:active.id, access:origin.access, conversationId:origin.conversationId,
      requestId:randomUUID(), text:'What have you done so far?' };
    await assert.rejects(coding.queueCodingBuildQuestion({...request, conversationId:'different'}),/unavailable/);
    await assert.rejects(coding.queueCodingBuildQuestion({...request, access:'admin'}),/unavailable/);
    await assert.rejects(coding.queueCodingBuildQuestion(request,()=>{throw Error('expired caller');}),/access changed/);
    assert.deepEqual(await coding.queueCodingBuildQuestion(request),{id:request.requestId});
    assert.deepEqual(await coding.queueCodingBuildQuestion(request),{id:request.requestId});
    await assert.rejects(coding.queueCodingBuildQuestion({...request, text:'Different text'}),/identity changed/);
    await assert.rejects(coding.queueCodingBuildQuestion({...request, requestId:randomUUID()}),/already waiting/);
    const pending = (await coding.getCodingBuildTaskPage(active.id)).task!.questionInput!.pending!;
    assert.deepEqual(pending,{id:request.requestId,state:'waiting'});
    assert.equal(calls.length,1);
    resumeFirst.release();
    await inQuestion.ready;
    const during = (await coding.getCodingBuildTaskPage(active.id)).task!;
    assert.equal(during.questionInput!.pending!.state,'answering');
    assert.equal(during.stepCount,1);
    assert.equal(calls.length,2);
    assert.equal(JSON.parse(calls[1][1].content).question,request.text);
    const steerText='Make the remaining file brief.';
    await coding.submitCodingBuildSteer(active.id,{text:steerText,forceMode:'steer'});
    resumeQuestion.release();
    const {task} = await run;
    assert.equal(task.id,active.id);
    assert.deepEqual(task.questions,[{id:request.requestId,text:request.text,afterStep:1,state:'answered',answer:'The first file is in the draft.'}]);
    assert.ok(calls.length>=4);
    assert.ok(!JSON.stringify(calls.slice(2)).includes(request.text));
    assert.ok(!JSON.stringify(calls.slice(2)).includes('The first file is in the draft.'));
    assert.ok(JSON.stringify(calls.slice(2)).includes(steerText),'the separate steer still reaches the Build');
    assert.equal(task.deliveryLog?.length,1);
    const reopened = (await coding.getCodingBuildTaskPage(task.id)).task!;
    assert.deepEqual(reopened.questions,task.questions);
    assert.equal(reopened.questionInput,undefined);
    await assert.rejects(coding.queueCodingBuildQuestion(request),/unavailable/);
  } finally {
    resumeFirst.release(); resumeQuestion.release();
    await run.catch(() => {});
    controls.hold = undefined;
  }
});

test('a question queued during the final step is recorded unanswered without another generation', {timeout:90_000}, async () => {
  await fixture();
  const final = deferred(), resume = deferred();
  controls.hold = async () => {
    if (calls.length === 2) { final.release(); await resume.ready; }
  };
  const run = sourceBuild('review_ready','question-after-final',false);
  try {
    await final.ready;
    const task = (await coding.listStatus()).tasks.find(row => row.status === 'generating')!;
    assert.ok(isConversationBuild(task.build));
    const {access,conversationId}=task.build.origin,requestId=randomUUID(),text='Are you finished?';
    await coding.queueCodingBuildQuestion({id:task.id,access,conversationId,requestId,text});
    resume.release();
    const result = (await run).task;
    assert.equal(calls.length,2);
    assert.deepEqual(result.questions,[{id:requestId,text,afterStep:2,state:'unanswered'}]);
  } finally {
    resume.release();
    await run.catch(()=>{});
    controls.hold=undefined;
  }
});

test('Stop aborts an in-flight answer and does not run the next Build step', {timeout:90_000}, async () => {
  await fixture();
  const first = deferred(), resume = deferred(), answering = deferred();
  let stopped=false;
  controls.hold = async signal => {
    if (calls.length===1) { first.release(); await resume.ready; return; }
    if (calls.length!==2) return;
    answering.release();
    if (!signal.aborted) await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
    stopped=true;
    throw Object.assign(new Error('synthetic confirmed cancellation'),{cancelled:true});
  };
  const run=sourceBuild('review_ready','stop-question',false).catch(()=>undefined);
  try {
    await first.ready;
    const task=(await coding.listStatus()).tasks.find(row=>row.status==='generating')!;
    assert.ok(isConversationBuild(task.build));
    const {access,conversationId}=task.build.origin;
    await coding.queueCodingBuildQuestion({id:task.id,access,conversationId,requestId:randomUUID(),text:'What is next?'});
    resume.release();
    await answering.ready;
    const stoppedTask=await coding.cancelTask(task.id);
    assert.equal(stoppedTask.status,'cancelled');
    assert.ok(stopped);
    assert.equal(calls.length,2);
    const page=(await coding.getCodingBuildTaskPage(task.id)).task!;
    assert.equal(page.questionInput,undefined);
    assert.equal(page.questions,undefined);
  } finally {
    resume.release();
    const active=(await coding.listStatus()).tasks.find(row=>row.status==='generating');
    if(active)await coding.cancelTask(active.id).catch(()=>{});
    await run;
    controls.hold=undefined;
  }
});

test('question inference requires budget and a confirmed response identity', async () => {
  let calls=0, unknown=0;
  const provider: Pick<ModelProvider,'countCallerTokens'|'generateCaller'> = {
    countCallerTokens: async () => ({promptTokens:20,contextWindowTokens:4096}),
    generateCaller: async (_messages,selected,_signal,hooks) => {
      calls++;
      assert.equal(selected.mode,'coding','the installed MLX worker admits JSON caller schemas only in Coding mode');
      hooks.inspectWire('{}');
      await hooks.beforeDispatch();
      return {ok:true,...selected, runtime:'mlx-lm', thinkingHidden:true, callerResponseFormat:'json-object', text:'{"answer":"<think>hidden</think>"}'};
    },
  };
  const input = {text:'Question?',task:'Build',actions:[],provider,buildModel:selection,
    contextWindowTokens:4096,
    signal:new AbortController().signal,checkpoint:async()=>{},unconfirmed:()=>{unknown++;}};
  assert.equal(await answerBuildQuestion({...input,charge:async()=>false}),null);
  assert.equal(calls,0);
  assert.equal(await answerBuildQuestion({...input,charge:async tokens=>tokens===276}),null);
  assert.equal(calls,1);
  assert.equal(unknown,0,'a malformed but settled answer is not an unknown model effect');
  provider.generateCaller=async()=>{throw new Error('synthetic uncertain provider');};
  await assert.rejects(answerBuildQuestion({...input,charge:async()=>true}),/did not settle/);
  assert.equal(unknown,1);
});

test('persisted question history is bounded to settled text and existing step numbers', () => {
  const entry={id:randomUUID(),text:'How?',afterStep:1,state:'unanswered'};
  assert.deepEqual(parseBuildQuestionHistory([entry],1),[entry]);
  assert.throws(()=>parseBuildQuestionHistory([{...entry,afterStep:2}],1),/Invalid Coding question/);
  assert.throws(()=>parseBuildQuestionHistory([{...entry,state:'waiting'}],1),/Invalid Coding question/);
  assert.throws(()=>parseBuildQuestionHistory([entry,entry],1),/Invalid Coding question/);
});
