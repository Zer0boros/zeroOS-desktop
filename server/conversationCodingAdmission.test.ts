import {seedLegacyConversationFixture} from './conversationLegacy.fixture.js';
import assert from 'node:assert/strict';
import { after, test, mock } from 'node:test';
import os from 'node:os';
import fsPromises from 'node:fs/promises';
import pathMod from 'node:path';
// Mock the synthetic HOME before any Coding module loads, so config.ts resolves
// configDir under it (same pattern as codingBuildContinue.test.ts / codingBuild.fixture).
const fixtureHome = process.env.ZEROOS_BUILD_FIXTURE_HOME ?? await fsPromises.realpath(await fsPromises.mkdtemp(pathMod.join(os.tmpdir(), 'coding-build-')));
if (!pathMod.isAbsolute(fixtureHome) || !pathMod.basename(fixtureHome).startsWith('coding-build-')
  || pathMod.dirname(fixtureHome) !== await fsPromises.realpath(os.tmpdir())) throw new Error('Invalid shared synthetic HOME');
process.env.ZEROOS_BUILD_FIXTURE_HOME = fixtureHome;
mock.module('node:os', { namedExports: { ...os, homedir: () => fixtureHome }, defaultExport: { ...os, homedir: () => fixtureHome } });
const { coding, fixture, fs, path, responses, calls, controls, permissions, home } = await import('./codingBuild.fixture.js');
const conversations=await import('./conversations.js');
const { parseBuildProgress, newBuildProgress } = await import('./codingBuild.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
test('proposal and admission variants are closed; non-coding transformations cannot propose Build',async()=>{
 const {parseCodingProposal,proposeCodingRoute}=await import('../shared/contracts/conversationCoding.js');
 for(const value of [{kind:'zeroos.conversation-proposal',version:2,route:'build'},{kind:'zeroos.conversation-proposal',version:1,route:'transform'},{kind:'zeroos.conversation-proposal',version:1,route:'chat',permission:true}])assert.throws(()=>parseCodingProposal(value));
 for(const text of ['Create a poem','Change this sentence to French','Make a dinner plan','Can you edit the attached file?'])assert.notEqual(proposeCodingRoute(text).route,'build');
 const f=await setup(),a=await adapter();
 await assert.rejects(a.routeConversationTurn({...request,expectedRevision:f.workspace.revision,permission:true} as unknown as Parameters<typeof a.routeConversationTurn>[0]),/contract|fields/);
 assert.equal((await coding.listStatus()).tasks.length,0);
});
const message={id:'typed',role:'user' as const,content:'Build a small counter app',createdAt:1};
const chat={id:'conversation',title:'Conversation',createdAt:1,updatedAt:1,messages:[message]};
const request={version:1 as const,access:'user' as const,conversationId:chat.id,userMessageId:message.id,requestId:'request'};
async function setup(){const f=await fixture();const workspace=await seedLegacyConversationFixture([chat],chat.id,0);return {...f,workspace};}
async function adapter(){return await import('./conversationCodingAdapter.js');}
async function bind(f:Awaited<ReturnType<typeof setup>>){const a=await adapter();return a.bindConversationCodingProject({...request,expectedRevision:f.workspace.revision,confirm:true,projectId:f.project.id});}
async function settle(id:string) {
 // Use the same wall-time budget as codingBuildApplicationDefault.test.ts.
 // This fixture performs real file work between mocked model replies.
 const deadline = Date.now() + 20_000;
 let lastStatus = 'unknown';
 while (Date.now() < deadline) {
  const task = (await coding.listStatus()).tasks.find(t => t.id === id);
  assert.ok(task, 'Fixture task disappeared');
  lastStatus = task.status;
  if (!['queued','preparing','generating','applying','testing'].includes(task.status)) return task;
  await new Promise<void>(resolve => setTimeout(resolve, 10));
 }
 throw new Error('Fixture task did not settle in 20 seconds, last status ' + lastStatus);
}

test('Conversations4 and BuildProgress2 retain closed server-issued identities',()=>{
 const ref={version:1,requestId:'request',taskId:'task_00000000-0000-4000-8000-000000000000',draftId:'draft_00000000-0000-4000-8000-000000000000',expectedDraftRevision:0,userTextSha256:'a'.repeat(64)};
 const c={...chat,codingProjectRef:{version:1,codingProjectId:'project'},messages:[{...message,workRef:ref}]};
 const parsed=conversations.parseStoredWorkspace('user',{schemaVersion:4,access:'user',revision:1,currentId:c.id,conversations:[c],savedAt:1});
 assert.deepEqual(parsed.conversations[0],c);
 const origin={access:'user',conversationId:chat.id,userMessageId:message.id,requestId:'request',userTextSha256:'a'.repeat(64)};
 const progress={...newBuildProgress(),version:2,origin,draft:{id:ref.draftId,revision:1,revisionFrom:null}};
 assert.deepEqual(parseBuildProgress(progress),progress);
 assert.throws(()=>parseBuildProgress({...progress,ignored:true}));
});

test('general saves reject forged, erased, edited, omitted and reordered linked messages while unrelated edits remain valid',async()=>{
 const f=await setup();const a=await adapter();const bound=await bind(f);responses.push({action:'FINAL',summary:'fixture'});
 const result=await a.routeConversationTurn({...request,expectedRevision:bound.revision});assert.equal(result.proposal.route,'build');assert.ok(result.task);await settle(result.task!.id);
 const base=(await conversations.loadWorkspace('user')).workspace;const file=await conversations.workspacePath('user');const bytes=await fs.readFile(file);
 for(const kind of ['erase','content','remove','reorder','rebind']){
  const altered=structuredClone(base.conversations);const m=altered[0].messages[0];
  if(kind==='erase')delete m.workRef;else if(kind==='content')m.content='Changed request';else if(kind==='remove')altered[0].messages=[];else if(kind==='reorder')altered[0].messages.unshift({...message,id:'before'});else m.workRef!.taskId='task_11111111-1111-4111-8111-111111111111';
  await assert.rejects(conversations.saveWorkspace('user',altered,chat.id,base.revision),conversations.WorkspaceConflict);assert.deepEqual(await fs.readFile(file),bytes);
 }
 const changed=structuredClone(base.conversations);changed[0].messages.push({...message,id:'unrelated',content:'Normal question'});const saved=await conversations.saveWorkspace('user',changed,chat.id,base.revision);assert.equal(saved.schemaVersion,4);
 const forged=structuredClone(saved.conversations);forged[0].messages[1].workRef={...forged[0].messages[0].workRef!};await assert.rejects(conversations.saveWorkspace('user',forged,chat.id,saved.revision),conversations.WorkspaceConflict);
 await assert.rejects(conversations.saveWorkspace('user',base.conversations,chat.id,base.revision),conversations.WorkspaceConflict);
});

test('fresh canonical consent and grant admit once; lost-response duplicate has no second dispatch',async()=>{
 const f=await setup();const a=await adapter();assert.equal((await a.routeConversationTurn({...request,expectedRevision:f.workspace.revision})).needsProject,true);assert.equal((await coding.listStatus()).tasks.length,0);
 await assert.rejects(a.bindConversationCodingProject({...request,expectedRevision:f.workspace.revision,projectId:f.project.id,confirm:false}));const bound=await bind(f);
 responses.push({action:'CREATE',path:'src/new.txt',text:'fresh\n'},{action:'FINAL',summary:'fixture'});
 const result=await a.routeConversationTurn({...request,expectedRevision:bound.revision});const task=await settle(result.task!.id);assert.equal(task.build!.version,2);assert.ok(task.build!.version===2&&task.build!.origin);assert.equal(calls.length,2);
 const originalDuplicate=await a.routeConversationTurn({...request,expectedRevision:bound.revision});assert.equal(originalDuplicate.task!.id,task.id);
 const now=(await conversations.loadWorkspace('user')).workspace;const duplicate=await a.routeConversationTurn({...request,expectedRevision:now.revision});assert.equal(duplicate.task!.id,task.id);assert.equal(calls.length,2);assert.equal((await coding.listStatus()).tasks.length,1);
 assert.deepEqual(Object.keys(duplicate.task!).sort(),['id','projectId','status']);assert.deepEqual(Object.keys(result.task!).sort(),['id','projectId','status']);
 assert.equal((task as unknown as Record<string,unknown>).origin,undefined);assert.equal((task as unknown as Record<string,unknown>).draft,undefined);
 await assert.rejects(coding.continueCodingBuildTask(task.id,{}),/disposed|interrupted|outstanding/);
 await permissions.revokeProject(f.project.id);await assert.rejects(a.routeConversationTurn({...request,expectedRevision:now.revision}));
});

test('busy refusal consumes the canonical reference; identical replay after slot release never creates a task',async()=>{
 const f=await setup();const a=await adapter();const bound=await bind(f);let release!:()=>void;let entered!:()=>void;const waiting=new Promise<void>(r=>release=r);const started=new Promise<void>(r=>entered=r);
 controls.hold=async()=>{entered();await waiting;};responses.push({action:'FINAL',summary:'fixture'});const active=coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build independent fixture'});await started;
 await assert.rejects(a.routeConversationTurn({...request,expectedRevision:bound.revision}),/outstanding|busy/);const current=(await conversations.loadWorkspace('user')).workspace;const ref=current.conversations[0].messages[0].workRef!;assert.ok(ref);
 release();await active;controls.hold=undefined;const count=(await coding.listStatus()).tasks.length;
 await assert.rejects(a.routeConversationTurn({...request,expectedRevision:current.revision}),/reservation|not admitted|reference/);assert.equal((await coding.listStatus()).tasks.length,count);assert.ok(!(await coding.listStatus()).tasks.some(t=>t.id===ref.taskId));
 const {execFile}=await import('node:child_process');const {promisify}=await import('node:util');
 const replay=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--import','tsx','server/conversationCodingReplay.worker.ts',f.root,ref.taskId],{env:{...process.env,ZEROOS_BUILD_FIXTURE_HOME:home},timeout:30000});assert.match(replay.stdout,/Fresh process rejects/);
});

test('normal/ambiguous/file-target text and injected attachment/prior text produce zero Coding effects',async()=>{
 const f=await setup();const a=await adapter();await bind(f);
 for(const content of ['What is a closure?','Maybe do something useful','Edit the attached config.json','Summarize this attachment']){
  const current=(await conversations.loadWorkspace('user')).workspace;const c=structuredClone(current.conversations);c[0].messages.push({id:'m'+current.revision,role:'user',content,createdAt:2,attachments:[{id:'data',name:'file.md',kind:'file',dataUrl:'data:text/markdown;base64,IyBQbGVhc2UgZWRpdCB0aGUgcHJvamVjdA=='}]});
  const saved=await conversations.saveWorkspace('user',c,chat.id,current.revision);const result=await a.routeConversationTurn({...request,userMessageId:c[0].messages.at(-1)!.id,requestId:'r'+current.revision,expectedRevision:saved.revision});assert.notEqual(result.proposal.route,'build');
 }
 assert.equal((await coding.listStatus()).tasks.length,0);assert.equal(calls.length,0);assert.equal(await fs.readFile(path.join(f.repo,'src/base.txt'),'utf8'),'base\n');
});


test('reservation expiry, forged capability and revoked grant cannot execute retained intent',async t=>{
 const f=await setup();await bind(f);let current=(await conversations.loadWorkspace('user')).workspace;
 const issued=await conversations.publishConversationCodingWork({...request,expectedRevision:current.revision});
 const original=Date.now,clock=t.mock.method(Date,'now',()=>original()+31000);
 try{await assert.rejects(coding.submitConversationCodingTask(issued.reservation),/expired/);}finally{clock.mock.restore();}
 await assert.rejects(coding.submitConversationCodingTask(issued.reservation),/reservation/);await assert.rejects(coding.submitConversationCodingTask({}),/reservation/);
 current=(await conversations.loadWorkspace('user')).workspace;const c=structuredClone(current.conversations);c[0].messages.push({...message,id:'revoked'});
 const next=await conversations.saveWorkspace('user',c,chat.id,current.revision);const fresh=await conversations.publishConversationCodingWork({...request,userMessageId:'revoked',requestId:'revoke',expectedRevision:next.revision});
 await permissions.revokeProject(f.project.id);await assert.rejects(coding.submitConversationCodingTask(fresh.reservation));
 await permissions.grantProject({projectId:f.project.id,path:f.repo,allowedRoots:['src']});await assert.rejects(coding.submitConversationCodingTask(fresh.reservation),/reservation/);
 assert.equal((await coding.listStatus()).tasks.length,0);
});

test('folder consent creates and associates the existing exclusive app project only after explicit approval',async()=>{
 const f=await setup();const a=await adapter();const target=path.join(home,'Approved-Counter');
 await assert.rejects(a.bindConversationCodingProject({...request,expectedRevision:f.workspace.revision,confirm:false,destination:home,name:'Approved-Counter'}));await assert.rejects(fs.stat(target));
 const workspace=await a.bindConversationCodingProject({...request,expectedRevision:f.workspace.revision,confirm:true,destination:home,name:'Approved-Counter'});
 assert.ok(workspace.conversations[0].codingProjectRef);const project=(await coding.listStatus()).projects.find(p=>p.id===workspace.conversations[0].codingProjectRef!.codingProjectId)!;
 assert.equal(project.path,target);assert.deepEqual(project.allowedRoots,['app']);assert.equal((await coding.listStatus()).tasks.length,0);assert.equal(calls.length,0);
});

test('shipped browser save serializer and recovery paths preserve or refuse protected work references',async t=>{
 const f=await setup();const a=await adapter();const bound=await bind(f);responses.push({action:'FINAL',summary:'fixture'});const task=(await a.routeConversationTurn({...request,expectedRevision:bound.revision})).task!;await settle(task.id);
 const {handle}=await import('./routes/conversations.js');const {saveConversationWorkspace}=await import('../src/lib/zeroos/conversationApi');const {ConversationDurability}=await import('../src/lib/zeroos/conversationDurability');const recovery=await import('../src/lib/zeroos/recoveryDelta');
 t.mock.method(globalThis,'fetch',async(_url:RequestInfo|URL,init?:RequestInit)=>{let status=0,result:unknown;await handle({req:{method:'POST'},res:{},url:new URL('http://fixture/conversations/save'),sendJson:(_res:unknown,code:number,value:unknown)=>{status=code;result=value;},readJson:async()=>JSON.parse(String(init?.body))} as unknown as import('./routes/types.js').RouteContext);return new Response(JSON.stringify(result),{status});});
 const base=(await conversations.loadWorkspace('user')).workspace;const client=base as unknown as import('../src/lib/zeroos/conversationDurability').WorkspacePayload;
 const valid=structuredClone(client.conversations);valid[0].title='Rename unrelated metadata';const saved=await saveConversationWorkspace('user',valid,chat.id,base.revision);assert.equal(saved.schemaVersion,4);assert.deepEqual(saved.conversations[0].messages[0].workRef,base.conversations[0].messages[0].workRef);
 const removed=structuredClone(saved.conversations);removed[0].messages=[];await assert.rejects(saveConversationWorkspace('user',removed,chat.id,saved.revision),(e:unknown)=>e instanceof Error&&(e as Error&{status?:number}).status===409);
 const delta=recovery.sparseRecovery('user',saved.conversations,removed,saved.revision,1,chat.id);assert.equal(recovery.materializeRecovery(delta,'user',saved.revision,saved.conversations),null);
 const durability=new ConversationDurability(saveConversationWorkspace);durability.accept('user',saved,0);await durability.save('user',removed,chat.id);assert.equal(durability.get('user').status,'conflict');assert.equal((await conversations.loadWorkspace('user')).workspace.conversations[0].messages[0].workRef!.taskId,task.id);
});


test('real Git-history Run16 refuses forward Conversations and Coding stores before any writer effect',async()=>{
 const f=await setup();const a=await adapter();const bound=await bind(f);responses.push({action:'FINAL',summary:'fixture'});const task=(await a.routeConversationTurn({...request,expectedRevision:bound.revision})).task!;await settle(task.id);
 const {execFile}=await import('node:child_process');const {promisify}=await import('node:util');
 const checked=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--import','tsx','server/conversationCodingOldReader.worker.ts',(process.env.ZEROOS_QUALIFICATION_READERS ? pathMod.join(process.env.ZEROOS_QUALIFICATION_READERS,'run16') : '/private/tmp/zer0-run18-old-reader-20261011'),f.root,task.id],{env:{...process.env,ZEROOS_BUILD_FIXTURE_HOME:home},timeout:30000});assert.match(checked.stdout,/Real-history Run16 refuses/);
});

test('unadapted ordinary Project lifecycle refuses Coding-linked members before intent or state mutation',async()=>{
 const f=await setup(),a=await adapter(),{projects}=await import('./projects.js'),lifecycle=await import('./projectArchiveTransition.js');
 const ordinary=await projects.create({name:'Ordinary member'}),base=(await conversations.loadWorkspace('user')).workspace;
 const records=structuredClone(base.conversations);records[0].projectId=ordinary.id;
 const saved=await conversations.saveWorkspace('user',records,chat.id,base.revision);
 const bound=await a.bindConversationCodingProject({...request,expectedRevision:saved.revision,confirm:true,projectId:f.project.id});
 let release!:()=>void,entered!:()=>void;const waiting=new Promise<void>(r=>release=r),started=new Promise<void>(r=>entered=r);
 controls.hold=async signal=>{entered();await waiting;signal.throwIfAborted();};responses.push({action:'FINAL',summary:'fixture'});
 const task=(await a.routeConversationTurn({...request,expectedRevision:bound.revision})).task!;await started;
 const files=[path.join(f.root,'projects/index.json'),await conversations.workspacePath('user')],before=await Promise.all(files.map(p=>fs.readFile(p)));
 try{
  await assert.rejects(lifecycle.reviewProjectArchive(f.root,ordinary.id),/Coding|coordinated/);
  await assert.rejects(lifecycle.reviewProjectLifecycle(f.root,ordinary.id,'project-delete'),/Coding|coordinated/);
  await assert.rejects(projects.archive(ordinary.id),/Coding|coordinated/);
  for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(files[i]),before[i]);
  await assert.rejects(fs.stat(path.join(f.root,lifecycle.projectArchiveIntentFile)),{code:'ENOENT'});
 }finally{release();await coding.cancelTask(task.id);controls.hold=undefined;}
});

test('canonical turn/root drift consumes admission without publishing a task',async()=>{
 const f=await setup();await bind(f);let base=(await conversations.loadWorkspace('user')).workspace;
 const issued=await conversations.publishConversationCodingWork({...request,expectedRevision:base.revision});
 base=(await conversations.loadWorkspace('user')).workspace;const records=structuredClone(base.conversations);records[0].messages.push({...message,id:'newer'});
 const saved=await conversations.saveWorkspace('user',records,chat.id,base.revision);
 await assert.rejects(coding.submitConversationCodingTask(issued.reservation),/changed/);await assert.rejects(coding.submitConversationCodingTask(issued.reservation),/reservation/);
 const fresh=await conversations.publishConversationCodingWork({...request,userMessageId:'newer',requestId:'root-drift',expectedRevision:saved.revision});
 const {config}=await import('./codingBuild.fixture.js'),other=await fs.mkdtemp(path.join(home,'other-root-'));await config.writeConfig({dataRoot:other,layoutVersion:1});
 try{await assert.rejects(coding.submitConversationCodingTask(fresh.reservation));}finally{await config.writeConfig({dataRoot:f.root,layoutVersion:1});}
 await assert.rejects(coding.submitConversationCodingTask(fresh.reservation),/reservation/);assert.equal((await coding.listStatus()).tasks.length,0);assert.equal(calls.length,0);
});

test('unrelated Project lifecycle preserves v5 and the detached linked canonical turn',async()=>{
 const f=await setup(),a=await adapter(),bound=await bind(f);responses.push({action:'FINAL',summary:'fixture'});await settle((await a.routeConversationTurn({...request,expectedRevision:bound.revision})).task!.id);
 const {projects}=await import('./projects.js'),lifecycle=await import('./projectArchiveTransition.js');const project=await projects.create({name:'Unrelated ordinary Project'}),base=(await conversations.loadWorkspace('user')).workspace;
 const saved=await conversations.saveWorkspace('user',[...base.conversations,{...chat,id:'ordinary',projectId:project.id,messages:[{...message,id:'ordinary-user',content:'Normal question'}]}],chat.id,base.revision);
 const review=await lifecycle.reviewProjectLifecycle(f.root,project.id,'project-delete');await lifecycle.commitProjectLifecycle(f.root,project.id,'project-delete',review.token,[{access:'user',id:'ordinary'}]);
 const after=(await conversations.loadWorkspace('user')).workspace;assert.equal(after.schemaVersion,5);assert.deepEqual(after.conversations.find(c=>c.id===chat.id),saved.conversations[0]);assert.equal(after.conversations.find(c=>c.id==='ordinary')!.state,'deleted');
});

test('individual linked lifecycle is refused while live and normal archive/restore works after exact Stop settles',async()=>{
 const f=await setup(),a=await adapter(),bound=await bind(f);let release!:()=>void,entered!:()=>void;
 const waiting=new Promise<void>(r=>release=r),started=new Promise<void>(r=>entered=r);controls.hold=async signal=>{entered();await waiting;signal.throwIfAborted();};responses.push({action:'FINAL',summary:'fixture'});
 const task=(await a.routeConversationTurn({...request,expectedRevision:bound.revision})).task!;await started;
 const {handle}=await import('./routes/conversations.js');
 async function transition(action:string){const current=(await conversations.loadWorkspace('user')).workspace;let status=0;await handle({req:{method:'POST'},res:{},url:new URL('http://fixture/conversations/'+action),readJson:async()=>({access:'user',conversationId:chat.id,expectedRevision:current.revision}),sendJson:(_res:unknown,code:number)=>{status=code;}} as unknown as import('./routes/types.js').RouteContext);return status;}
 try{assert.notEqual(await transition('archive'),200);}finally{release();await coding.cancelTask(task.id);controls.hold=undefined;}
 assert.equal((await coding.listStatus()).tasks.find(t=>t.id===task.id)!.status,'cancelled');
 assert.equal(await transition('archive'),200);assert.equal(await transition('restore'),200);
 const canonical=(await conversations.loadWorkspace('user')).workspace;assert.equal(canonical.schemaVersion,4);assert.equal(canonical.conversations[0].messages[0].workRef!.taskId,task.id);assert.equal(calls.length,1);
});
