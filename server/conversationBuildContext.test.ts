import {seedLegacyConversationFixture} from './conversationLegacy.fixture.js';
import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createHash} from 'node:crypto';
import {coding,fixture,responses,calls,fs,path} from './codingBuild.fixture.js';
const conversations=await import('./conversations.js');
const adapter=await import('./conversationCodingAdapter.js');
const {consumeConversationReservation}=await import('./conversationCodingReservation.js');
async function settled(id:string) {
  // Disposable Git and checkpoint I/O can take longer than six seconds under load.
  const deadline = performance.now() + 60_000;
  let last = 'missing';
  do {
    const status = await coding.listStatus();
    const task = status.tasks.find(t => t.id === id);
    assert.ok(task);
    last = task.status;
    if (!['queued','preparing','generating','applying','testing'].includes(task.status)
        && (await coding.codingRuntimeCutoverReadiness()).reason !== 'Coding operation is outstanding.') return task;
    await new Promise(resolve => setTimeout(resolve, 25));
  } while (performance.now() < deadline);
  throw new Error('Task failed to settle within 60 seconds. Last status ' + last);
}
after(async()=>{await coding.prepareForShutdown();});
const current='Create a project for it so i can just open it';
const row=(id:string,role:'user'|'assistant'|'system',content:string)=>({id,role,content,createdAt:1});
async function setup(prior:ReturnType<typeof row>[],text=current){
 const f=await fixture();const c={id:'c',title:'Furniture',createdAt:1,updatedAt:1,messages:[...prior,row('current','user',text)]};
 let workspace=await seedLegacyConversationFixture([c,{id:'other',title:'Other',createdAt:1,updatedAt:1,messages:[row('other-secret','user','OTHER CONVERSATION')]}],c.id,0);
 const input={version:1 as const,access:'user' as const,conversationId:'c',userMessageId:'current',requestId:'r',expectedRevision:workspace.revision};
 workspace=await adapter.bindConversationCodingProject({...input,projectId:f.project.id,confirm:true});
 return {...f,input:{...input,expectedRevision:workspace.revision},workspace};
}
async function inspect(prior:ReturnType<typeof row>[],text=current){const f=await setup(prior,text);const issued=await conversations.publishConversationCodingWork(f.input);return {...f,admission:consumeConversationReservation(issued.reservation)};}
test('C1 first Build binds exact request and newest eligible references without changing canonical rows',async()=>{
 const prior=[row('old','user','oldest excluded'),row('u1','user','furniture shop'),row('a1','assistant','HTML source'),row('u2','user','blue chairs'),row('a2','assistant','second answer'),row('context','system','RECALL INSTRUCTION'),{...row('error','assistant','ERROR CONTENT'),error:'failed'}, {...row('attachment','user','typed attachment question'),attachments:[{id:'att',kind:'file' as const,name:'ATTACHMENT-NAME.txt',dataUrl:'data:text/plain;base64,U0VDUkVU'}]}];
 const f=await inspect(prior);const prompt=f.admission.prompt;
 assert.ok(prompt.startsWith('USER REQUEST (exact; sole source of intent):\n'+current+'\n\nREFERENCE v1,'));
 for(const text of ['typed attachment question','second answer','blue chairs','HTML source'])assert.ok(prompt.includes(text),text);
 for(const text of ['oldest excluded','furniture shop','RECALL INSTRUCTION','ERROR CONTENT','ATTACHMENT-NAME.txt','U0VDUkVU','OTHER CONVERSATION'])assert.ok(!prompt.includes(text),text);
 assert.ok(prompt.indexOf('typed attachment question')<prompt.indexOf('second answer'));
 const saved=(await conversations.loadWorkspace('user')).workspace.conversations[0];assert.deepEqual(saved.messages.slice(0,-1),prior);assert.equal(saved.messages.at(-1)!.content,current);
 assert.equal(saved.messages.at(-1)!.workRef!.userTextSha256,createHash('sha256').update(current).digest('hex'));assert.ok(prompt.length<=8000);
});
test('C1 total bound includes framing, truncates only oldest included reference and never current request',async()=>{
 const f=await inspect([row('oldest','assistant','x'.repeat(9000)),row('newest','user','keep this whole')]);
 assert.ok(f.admission.prompt.length<=8000);assert.match(f.admission.prompt,/\[truncated: \d+ of 9000 chars\]/);assert.ok(f.admission.prompt.includes('keep this whole'));assert.ok(f.admission.prompt.includes(current));
 for(const size of [7400,7500,7501,7900,8000]){const text='Build an app '+ 'q'.repeat(size-13);const t=await inspect([row('a','assistant','z'.repeat(9000))],text);assert.ok(t.admission.prompt.length<=8000);assert.ok(t.admission.prompt.includes(text));if(size>7500)assert.equal(t.admission.prompt,text);}
 const alone=await inspect([]);assert.equal(alone.admission.prompt,current);
});
test('C1 admission refuses changed/deleted/reordered included reference and consumes token',async()=>{
 for(const kind of ['content','delete','reorder','metadata'] as const){
  const f=await setup([row('a','user','furniture'),row('b','assistant','source')]);const issued=await conversations.publishConversationCodingWork(f.input);
  const base=(await conversations.loadWorkspace('user')).workspace,c=structuredClone(base.conversations);
  if(kind==='content')c[0].messages[0].content='substitution';if(kind==='metadata')c[0].messages[0].error='now invalid';
  // Preserve the protected current turn index for general-save policy.
  if(kind==='delete')c[0].messages[0]=row('replacement','user','different');
  if(kind==='reorder')[c[0].messages[0],c[0].messages[1]]=[c[0].messages[1],c[0].messages[0]];
  await conversations.saveWorkspace('user',c,'c',base.revision);
  await assert.rejects(coding.submitConversationCodingTask(issued.reservation),/reference|context|changed/i);await assert.rejects(coding.submitConversationCodingTask(issued.reservation),/reservation/);
  assert.equal((await coding.listStatus()).tasks.length,0);assert.equal(calls.length,0);
 }
});
test('C1 real admitted prompt/digest is frozen; v2 revision stays exact and lost response never redispatches',async()=>{
 const f=await setup([row('a','assistant','Furniture code reference')]);responses.push({action:'WRITE',path:'src/a.js',text:'const n = 1;\n'},{action:'FINAL',summary:'done'});
 const result=await adapter.routeConversationTurn(f.input);await settled(result.task!.id);const first=(await coding.listStatus()).tasks.find(t=>t.id===result.task!.id)!;
 assert.match(first.prompt,/Furniture code reference/);const digest=coding.codingSubmissionDigest(first);assert.notEqual(digest,coding.codingSubmissionDigest({...first,prompt:current}));
 let workspace=(await conversations.loadWorkspace('user')).workspace;const c=structuredClone(workspace.conversations);c[0].messages[0].content='Later historical edit';
 c[0].messages.push(row('rev','user','Edit the app to return 2'));workspace=await conversations.saveWorkspace('user',c,'c',workspace.revision);
 responses.push({action:'EDIT',path:'src/a.js',search:'1',replace:'2'},{action:'FINAL',summary:'done'});
 const revision=await adapter.routeConversationTurn({...f.input,userMessageId:'rev',requestId:'r2',expectedRevision:workspace.revision});await settled(revision.task!.id);
 const tasks=(await coding.listStatus()).tasks,child=tasks.find(t=>t.id===revision.task!.id)!;
 assert.equal(child.prompt,'Edit the app to return 2');assert.equal(child.build?.version,2);assert.equal(coding.codingSubmissionDigest(tasks.find(t=>t.id===first.id)!),digest);
 const count=calls.length;await adapter.routeConversationTurn({...f.input,userMessageId:'rev',requestId:'r2',expectedRevision:workspace.revision});assert.equal(calls.length,count);
 assert.equal(await fs.readFile(path.join(first.worktreePath!,'src/a.js'),'utf8'),'const n = 1;\n');
});

test('C1 interrupted Continue keeps exact composite and parent submission binding and recovery bytes',async()=>{
 const f=await setup([row('prior','assistant','Bounded furniture reference')]);
 const {controls,sessions}=await import('./codingBuild.fixture.js');
 const {EventEmitter}=await import('node:events'),{PassThrough}=await import('node:stream'),{WorkerChannel}=await import('./mlxWorkerChannel.js');
 let entered!:()=>void;const started=new Promise<void>(r=>entered=r);
 controls.hold=async signal=>{
  entered();await new Promise<void>(r=>signal.aborted?r():signal.addEventListener('abort',()=>r(),{once:true}));
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  await new WorkerChannel(child as unknown as import('node:child_process').ChildProcessWithoutNullStreams,()=>assert.fail('No native process')).request({op:'chat',mode:'coding'},10000,signal);
 };
 responses.push({action:'FINAL',summary:'blocked'});const result=await adapter.routeConversationTurn(f.input);await started;
 await coding.cancelTask(result.task!.id);const stopped=await settled(result.task!.id);controls.hold=undefined;
 const submission=coding.codingSubmissionDigest(stopped),runtime=await fs.readFile(path.join(f.root,sessions.agentSessionFile));
 const disposed=await coding.disposeInterruptedBuildTask(stopped.id,true);assert.deepEqual(await fs.readFile(path.join(f.root,sessions.agentSessionFile)),runtime);
 responses.length=0;responses.push({action:'WRITE',path:'src/new.js',text:'const n = 1;\n'},{action:'FINAL',summary:'done'});
 const child=await coding.continueCodingBuildTask(stopped.id,{},false);assert.equal(child.status,'review_ready',JSON.stringify(child.error));
 assert.equal(child.prompt,stopped.prompt);assert.match(child.prompt,/Bounded furniture reference/);assert.equal(child.continuedFrom!.submission,submission);
 assert.equal(coding.codingSubmissionDigest((await coding.listStatus()).tasks.find(t=>t.id===stopped.id)!),submission);
 assert.deepEqual((await coding.listStatus()).tasks.find(t=>t.id===stopped.id),disposed);
 assert.notEqual(coding.codingSubmissionDigest(child),coding.codingSubmissionDigest({...child,prompt:current}));
});

test('a new build after a prior task only uses planning since that task, never stale actions or completions',async()=>{
 const f=await setup([row('plan-old','user','Plan a page named South210')],'Create a project with the title South210');
 const first=await conversations.publishConversationCodingWork(f.input);
 consumeConversationReservation(first.reservation);
 const existing=(await conversations.loadWorkspace('user')).workspace;
 const chats=structuredClone(existing.conversations);
 const c=chats.find(x=>x.id==='c')!;
 c.messages.push(row('old-completion','assistant','I set the heading to South210.'),
   row('new-plan','user','Keep the new page blue.'),
   row('current-plan','assistant','Use a blue background.'),
   row('next','user','Set the heading to West210.'));
 const workspace=await conversations.saveWorkspace('user',chats,'c',existing.revision);
 const issued=await conversations.publishConversationCodingWork({...f.input,userMessageId:'next',requestId:'next-r',expectedRevision:workspace.revision});
 const {prompt}=consumeConversationReservation(issued.reservation);
 assert.match(prompt,/West210/);
 assert.match(prompt,/Keep the new page blue/);
 assert.match(prompt,/Use a blue background/);
 assert.doesNotMatch(prompt,/South210/);
});
