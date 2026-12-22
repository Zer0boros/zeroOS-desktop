import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {fixture,coding,fs,path} from './codingBuild.fixture.js';
const c=await import('./conversations.js'),{projects}=await import('./projects.js'),{effectiveConversationState}=await import('./conversationLifecycle.js');
after(async()=>coding.prepareForShutdown());
async function setup(){const f=await fixture(),p=await projects.create({name:'Members'},0);const created=await c.createConversation({version:1,operationId:'member',access:'user',experience:'zer0',projectId:p.id,expectedRevision:0});return {...f,p,id:created.conversationId};}
const current=async()=>(await c.loadWorkspace('user')).workspace;
test('eligible Project chat archives/restores retaining membership, Project, Coding and PE bytes',async()=>{
 const f=await setup(),files=['projects/index.json','coding/store.json','permissions/store.json'],before=await Promise.all(files.map(x=>fs.readFile(path.join(f.root,x))));
 const archived=await c.transitionConversation('user',f.id,'archived',(await current()).revision);
 assert.deepEqual(archived.conversations[0].archiveCause,{kind:'member',version:1,projectId:f.p.id});assert.equal(archived.conversations[0].projectId,f.p.id);
 assert.equal(effectiveConversationState(archived.conversations[0],[f.p]),'archived');
 const restored=await c.transitionConversation('user',f.id,'active',archived.revision);assert.equal(restored.conversations[0].projectId,f.p.id);assert.equal(restored.conversations[0].state,'active');
 for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(path.join(f.root,files[i])),before[i]);
});
test('new member cause is closed and legacy workspace cannot claim it',async()=>{
 const f=await setup(),w=await current(),row={...w.conversations[0],state:'archived',archivedAt:1,archiveCause:{kind:'member',version:1,projectId:f.p.id}};
 assert.equal(c.parseStoredWorkspace('user',{...w,conversations:[row]}).schemaVersion,5);
 for(const cause of [{...row.archiveCause,version:2},{...row.archiveCause,extra:true},{...row.archiveCause,projectId:'other'}])assert.throws(()=>c.parseStoredWorkspace('user',{...w,conversations:[{...row,archiveCause:cause}]}));
 assert.throws(()=>c.parseStoredWorkspace('user',{...w,schemaVersion:4,conversations:[row]}));
});
test('whole Project archive/restore preserves independent member archive; inactive parent refuses chat restore',async()=>{
 const f=await setup();await c.transitionConversation('user',f.id,'archived',(await current()).revision);const row=(await current()).conversations[0];
 const a=await import('./projectArchiveTransition.js');const review=await a.reviewProjectArchive(f.root,f.p.id);await a.commitProjectArchive(f.root,f.p.id,review.token,review.members);
 await assert.rejects(c.transitionConversation('user',f.id,'active',(await current()).revision),/Project|parent/i);
 const restore=await a.reviewProjectLifecycle(f.root,f.p.id,'project-unarchive');await a.commitProjectLifecycle(f.root,f.p.id,'project-unarchive',restore.token,restore.members);
 assert.deepEqual((await current()).conversations[0],row);assert.equal((await projects.list()).projects[0].state,'active');
});
test('active Chat owner refuses archive and queued membership change causes stale refusal',async()=>{
 const f=await setup();let w=await current();w.conversations[0].messages.push({id:'q',role:'user',content:'Hello',createdAt:1});w=await c.saveWorkspace('user',w.conversations,f.id,w.revision);
 const {runChatRequest}=await import('./chatRequests.js');let entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>entered=r),held=new Promise<void>(r=>release=r);
 const origin={id:'live-chat',access:'user' as const,conversationId:f.id,userMessageId:'q',capability:'chat' as const,mode:'chat' as const};
 const work=runChatRequest(origin,{requestId:origin.id,access:'user',conversationId:f.id,userMessageId:'q',projectId:f.p.id,capability:'chat',messages:[{id:'q',role:'user',content:'Hello'}],attachmentSelection:[]},()=>true,async()=>{entered();await held;return {ok:true,text:'Final'};});
 try{await Promise.race([started,work.then(()=>{throw Error('Generation did not enter');})]);await assert.rejects(c.transitionConversation('user',f.id,'archived',(await current()).revision),/active reply/i);await assert.rejects(c.organizeConversationWorkspace({version:1,operationId:'live-detach',access:'user',expectedOrganizationRevision:0,op:'remove-member',conversationId:f.id,expectedRevision:(await current()).revision,expectedProjectId:f.p.id,projectId:null}),/active reply/i);assert.equal((await current()).conversations[0].state,undefined);}finally{release();await work;}
 const stale=(await current()).revision;await c.saveWorkspace('user',(await current()).conversations,f.id,stale);await assert.rejects(c.transitionConversation('user',f.id,'archived',stale),/revision|changed/i);
});
test('real running Coding member refuses while unrelated eligible member archives; provider UNKNOWN remains refused',async()=>{
 const {controls,home}=await import('./codingBuild.fixture.js');const f=await setup();let w=await current();w.conversations[0].messages.push({id:'build',role:'user',content:'Build a clock',createdAt:1});w=await c.saveWorkspace('user',w.conversations,f.id,w.revision);
 const input={access:'user' as const,conversationId:f.id,userMessageId:'build',requestId:'active-code',expectedRevision:w.revision};w=await c.associateConversationCodingProject(input,f.project.id);const issued=await c.publishConversationCodingWork({...input,expectedRevision:w.revision});
 let entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>entered=r),held=new Promise<void>(r=>release=r);controls.hold=async()=>{entered();await held;throw Error('scripted provider connection lost after actual dispatch');};
 const task=await coding.submitConversationCodingTask(issued.reservation);await started;
 const other=await c.createConversation({version:1,operationId:'other',access:'user',experience:'zeroos',projectId:f.p.id,expectedRevision:(await current()).revision});
 const adapter=await import('./conversationCodingAdapter.js');
 try{
  assert.equal((await coding.listStatus()).tasks.find(t=>t.id===task.id)!.status,'generating');
  await assert.rejects(adapter.transitionCodingConversation('user',f.id,'archived',(await current()).revision,f.p.id),/active|live/i);
  await adapter.transitionCodingConversation('user',other.conversationId,'archived',(await current()).revision,f.p.id);
  assert.equal((await current()).conversations.find(r=>r.id===f.id)!.state,undefined);
 }finally{release();controls.hold=undefined;}
 for(let i=0;i<400&&(await coding.codingRuntimeCutoverReadiness()).reason==='Coding operation is outstanding.';i++)await new Promise(r=>setTimeout(r,10));
 const failed=(await coding.listStatus()).tasks.find(t=>t.id===task.id)!;assert.equal(failed.build?.stopReason,'provider_unconfirmed');
 const files=['coding/store.json','permissions/store.json','agent-sessions/store.json'];const before=await Promise.all(files.map(x=>fs.readFile(path.join(f.root,x))));
 await assert.rejects(adapter.transitionCodingConversation('user',f.id,'archived',(await current()).revision,f.p.id),/unconfirmed|unresolved|interrupted/i);
 for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(path.join(f.root,files[i])),before[i]);assert.ok(home.includes('coding-build-'));
});
test('publication barrier refuses new Coding admission but releases after failed publication',async()=>{
 const f=await fixture();await coding.withConversationLifecycleAdmission([],async()=>{await assert.rejects(coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build rejected during archive'}),/lifecycle publication/);});
 await assert.rejects(coding.withConversationLifecycleAdmission([],async()=>{throw Error('publication failure');}),/publication failure/);
 assert.equal(coding.codingActualOperationPending(),false);
});
test('actual Run36 reader refuses present member marker before otherwise-valid save; main serializer/recovery preserves it',async()=>{
 const f=await setup();const w=await c.transitionConversation('user',f.id,'archived',(await current()).revision);
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');const result=await promisify(execFile)(process.execPath,['--import','tsx','server/projectMemberOldReader.worker.ts',(process.env.ZEROOS_QUALIFICATION_READERS ? path.join(process.env.ZEROOS_QUALIFICATION_READERS,'run36') : '/private/tmp/zer0-run38-old-run36-20261013'),f.root],{cwd:path.resolve(import.meta.dirname,'..')});assert.match(result.stdout,/forward member refused/);
 const {saveConversationWorkspace}=await import('../src/lib/zeroos/conversationApi'),{sparseRecovery,materializeRecovery}=await import('../src/lib/zeroos/recoveryDelta');const original=globalThis.fetch;
 globalThis.fetch=async(_u,init)=>{const body=JSON.parse(String(init?.body));const workspace=await c.saveWorkspace(body.access,body.conversations,body.currentId,body.expectedRevision);return new Response(JSON.stringify({ok:true,data:{workspace}}));};
 try{const payload=w as unknown as import('../src/lib/zeroos/conversationDurability').WorkspacePayload;const saved=await saveConversationWorkspace('user',payload.conversations,f.id,w.revision);assert.deepEqual(saved.conversations[0].archiveCause,w.conversations[0].archiveCause);const delta=sparseRecovery('user',saved.conversations,saved.conversations,saved.revision,1,f.id);const rebuilt=materializeRecovery(delta,'user',saved.revision,saved.conversations);assert.ok(rebuilt);assert.deepEqual(rebuilt[0].archiveCause,w.conversations[0].archiveCause);}finally{globalThis.fetch=original;}
});
test('member archive prevents Project deletion and deleted before-image restores archived membership only under active parent',async()=>{
 const f=await setup();let w=await c.transitionConversation('user',f.id,'archived',(await current()).revision);const archived=w.conversations[0];const a=await import('./projectArchiveTransition.js');
 let review=await a.reviewProjectArchive(f.root,f.p.id);await a.commitProjectArchive(f.root,f.p.id,review.token,review.members);await assert.rejects(a.reviewProjectLifecycle(f.root,f.p.id,'project-delete'),/member|restore|detach/i);
 const restore=await a.reviewProjectLifecycle(f.root,f.p.id,'project-unarchive');await a.commitProjectLifecycle(f.root,f.p.id,'project-unarchive',restore.token,restore.members);
 const {archivedAt,archiveCause,...stable}=archived,at=Date.now();w=(await current());const deleted={...stable,state:'deleted' as const,deletedAt:at,purgeAfter:at+30*24*60*60*1000,beforeDeleteState:'archived' as const,beforeDeleteArchivedAt:archivedAt!,beforeDeleteArchiveCause:archiveCause!};
 const file=await c.workspacePath('user');await fs.writeFile(file,JSON.stringify({...w,conversations:[deleted]}));
 const {purgeClock}=await import('./purgeClock.js'),{mock}=await import('node:test');const clock=mock.method(purgeClock,'requireTime',async()=>at);
 try{
  const restored=await c.transitionConversation('user',f.id,'active',w.revision);assert.deepEqual(restored.conversations[0],archived);
  review=await a.reviewProjectArchive(f.root,f.p.id);await a.commitProjectArchive(f.root,f.p.id,review.token,review.members);await fs.writeFile(file,JSON.stringify({...restored,conversations:[deleted]}));const before=await fs.readFile(file);await assert.rejects(c.transitionConversation('user',f.id,'active',restored.revision),/parent|Project/i);assert.deepEqual(await fs.readFile(file),before);
 }finally{clock.mock.restore();}
});
test('generic main/browser saves cannot erase, forge or alter member lifecycle bytes',async()=>{
 const f=await setup(),w=await c.transitionConversation('user',f.id,'archived',(await current()).revision),file=await c.workspacePath('user'),before=await fs.readFile(file);
 for(const changed of [{...w.conversations[0],state:'active',archiveCause:undefined,archivedAt:undefined},{...w.conversations[0],archivedAt:w.conversations[0].archivedAt!+1},{...w.conversations[0],projectId:undefined,archiveCause:{kind:'individual'}}])await assert.rejects(c.saveWorkspace('user',[changed],f.id,w.revision));
 assert.deepEqual(await fs.readFile(file),before);
});
