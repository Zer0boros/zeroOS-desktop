import assert from 'node:assert/strict';
import {existsSync,readdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {CONTENT_UI_ORIGIN,TRUSTED_UI_ORIGIN} from './requestGuard.js';
import {after,test} from 'node:test';
import {coding,permissions,config,fixture,fs,path,home,responses,controls,proposalReplies} from './codingBuild.fixture.js';
import type {RouteContext} from './routes/types.js';
const c=await import('./conversations.js'),route=await import('./routes/conversations.js'),del=await import('./codingSessionDelete.js'),adapter=await import('./conversationCodingAdapter.js');
const {projects}=await import('./projects.js');
const {personalConversationRoute}=await import('./contentPartition.js');
after(async()=>{del.setCodingSessionTrashForTests(null);del.setCodingSessionDeleteFaultForTests(null);controls.hold=undefined;await coding.prepareForShutdown();await c.flushConversationWrites();});

/** 69202 Coding session Delete: synthetic roots, a private test Trash and injected interruptions only. */
let n=0;
const trash={dir:'',moves:0,failNext:false};
const testTrash={
 async move(location:string){if(trash.failNext){trash.failNext=false;throw new Error('synthetic Trash refusal');}trash.moves++;const target=path.join(trash.dir,path.basename(location)+' '+trash.moves);await fs.rename(location,target);return target;},
 async locate(dev:number,ino:number){for(const name of await fs.readdir(trash.dir)){const s=await fs.lstat(path.join(trash.dir,name));if(s.dev===dev&&s.ino===ino)return path.join(trash.dir,name);}return null;},
 inTrash:(location:string)=>location.startsWith(trash.dir+path.sep),
};
async function chat(projectId:string|null=null,experience:'zer0'|'zeroos'='zer0'){
 let w=(await c.loadWorkspace('user')).workspace;
 const created=await c.createConversation({version:1,operationId:'delete-chat'+(++n),access:'user',expectedRevision:w.revision,experience,projectId});
 w=(await c.loadWorkspace('user')).workspace;const rows=structuredClone(w.conversations);
 rows.find(x=>x.id===created.conversationId)!.messages.push({id:'u'+n,role:'user',content:'Make a Hello World page',createdAt:Date.now()});
 w=await c.saveWorkspace('user',rows,created.conversationId,w.revision);
 return {id:created.conversationId,input:{access:'user' as const,conversationId:created.conversationId,userMessageId:'u'+n,requestId:'delete-request'+n,expectedRevision:w.revision}};
}
async function session(projectId:string|null=null){
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'delete-area-'));
 trash.dir=await fs.mkdtemp(path.join(home,'private-trash-'));trash.moves=0;trash.failNext=false;
 del.resetCodingSessionDeleteForTests();del.setCodingSessionTrashForTests(testTrash);del.setCodingSessionDeleteFaultForTests(null);
 const area=(await coding.managedAreaControl({version:1,op:'allow',operationId:'delete-area'+(++n),expectedPeRevision:0,parent:{path:parent}})).area;
 if(projectId)await projects.create({id:projectId,name:'Delete Project'});
 const {id,input}=await chat(projectId);
 let project!:import('./codingAgent.js').CodingProject;
 await coding.allocateManagedLocation({area,access:'user',conversationId:id},async p=>{project=p;return c.associateConversationCodingProject(input,p.id);});
 return {...f,area,project,id,input};
}
const row=async(id:string)=>(await c.loadWorkspace('user')).workspace.conversations.find(x=>x.id===id);
const journal=async(root:string)=>JSON.parse(await fs.readFile(path.join(root,'conversations/coding-session-deletions.json'),'utf8'));
const identity=async(location:string)=>{const s=await fs.lstat(location);return {dev:s.dev,ino:s.ino};};
const granted=async(projectId:string)=>(await permissions.authorize('coding.task.create',projectId)).allowed;
const preview=(id:string)=>del.previewCodingSessionDelete({version:1,access:'user',conversationId:id});
async function remove(id:string,files:'keep'|'trash',operationId='op-'+(++n)){
 const observed=await preview(id);
 return del.deleteCodingSession({version:1,access:'user',conversationId:id,files,confirmation:observed.confirmation,operationId});
}
async function request(pathname:string,body:object,options:{origin?:string;check?:(()=>void)|null;scope?:RouteContext['contentScope'];read?:()=>void}={}){
 let status=0,data:any;
 const handled=await route.handle({req:{method:'POST',headers:{origin:options.origin??CONTENT_UI_ORIGIN}},res:{},url:new URL('http://fixture'+pathname),
  contentScope:options.scope,checkUploadAdmission:options.check===null?undefined:options.check??(()=>{}),readJson:async()=>{options.read?.();return structuredClone(body);},sendJson:(_r:unknown,s:number,v:unknown)=>{status=s;data=v;}} as unknown as RouteContext);
 assert.equal(handled,true);return {status,data};
}
function gate(){let open!:()=>void;const opened=new Promise<void>(resolve=>{open=resolve;});let reached!:()=>void;const arrived=new Promise<void>(resolve=>{reached=resolve;});return {open,opened,reached,arrived};}

test('Keep removes the session once, keeps the folder and its access, and stays gone after restart',async()=>{
 const s=await session(),before=await identity(s.project.realPath);
 const observed=await preview(s.id);
 assert.equal(observed.trash.available,true);assert.equal(observed.working,false);assert.equal(observed.pending,null);
 assert.equal(observed.folder?.name,path.basename(s.project.realPath));
 const revision=(await c.withConversationSection('zer0',()=>c.loadWorkspace('user'))).workspace.revision;
 const result=await del.deleteCodingSession({version:1,access:'user',conversationId:s.id,files:'keep',confirmation:observed.confirmation,operationId:'keep-once'});
 assert.equal(result.outcome.files,'kept');assert.equal(result.outcome.message,del.codingDeleteOutcomeMessage({files:'kept',folderName:path.basename(s.project.realPath)}));
 assert.equal(result.workspace.revision,revision+1);assert.equal(result.workspace.conversations.some(x=>x.id===s.id),false);
 assert.equal(await row(s.id),undefined);
 assert.deepEqual(await identity(s.project.realPath),before);assert.equal(await granted(s.project.id),true);assert.equal(trash.moves,0);
 assert.equal((await c.servingConversations('user','deleted')).conversations.some(x=>x.id===s.id),false);
 del.resetCodingSessionDeleteForTests();
 assert.equal(await row(s.id),undefined);
 const repeat=await del.deleteCodingSession({version:1,access:'user',conversationId:s.id,files:'keep',confirmation:observed.confirmation,operationId:'keep-once'});
 assert.deepEqual(repeat.outcome,result.outcome);
 const recorded=await journal(s.root);assert.equal(recorded.entries.length,1);assert.equal(recorded.entries[0].phase,'removed');
 assert.equal(JSON.stringify(recorded).includes('Hello World'),false);
 await assert.rejects(preview(s.id),new RegExp(del.CODING_DELETE_MESSAGES.missing));
});

test('Trash moves only that session folder, verifies its identity and retires its access',async()=>{
 const s=await session(),before=await identity(s.project.realPath);
 const result=await remove(s.id,'trash');
 assert.equal(result.outcome.files,'trashed');assert.equal(trash.moves,1);
 await assert.rejects(fs.lstat(s.project.realPath),{code:'ENOENT'});
 assert.equal(path.dirname(result.outcome.location!),trash.dir);assert.deepEqual(await identity(result.outcome.location!),before);
 assert.equal(result.outcome.message,del.codingDeleteOutcomeMessage({files:'trashed'}));
 assert.equal(await granted(s.project.id),false);assert.equal(await row(s.id),undefined);
 const area=await coding.getManagedArea(undefined,s.area.id);assert.equal(area.usage?.locations,0);
});

test('a Project member is deleted in one confirmation and the Project stays',async()=>{
 const s=await session('delete-project');
 assert.equal((await row(s.id))?.projectId,'delete-project');
 const result=await remove(s.id,'keep');
 assert.equal(result.outcome.files,'kept');assert.equal(await row(s.id),undefined);
 assert.ok((await c.servingConversations('user','active')).projects.some(p=>p.id==='delete-project'&&p.state==='active'));
});

test('a member of an archived Project is refused before any file or record changes',async()=>{
 const s=await session('archived-project'),before=await identity(s.project.realPath);
 // Seed the inactive parent directly: this state predates 69202 and cannot be created through Coding.
 const dir=path.join(s.root,'projects'),names=await fs.readdir(dir),file=path.join(dir,names.includes('coding-index.json')?'coding-index.json':'index.json');
 const store=JSON.parse(await fs.readFile(file,'utf8'));const project=store.projects.find((p:{id:string})=>p.id==='archived-project');
 Object.assign(project,{state:'archived',archivedAt:Date.now()});await fs.writeFile(file,JSON.stringify(store,null,2)+'\n');
 const observed=await preview(s.id);assert.equal(observed.projectInactive,true);
 await assert.rejects(del.deleteCodingSession({version:1,access:'user',conversationId:s.id,files:'trash',confirmation:observed.confirmation,operationId:'archived-parent'}),new RegExp(del.CODING_DELETE_MESSAGES.projectInactive));
 assert.ok(await row(s.id));assert.deepEqual(await identity(s.project.realPath),before);assert.equal(trash.moves,0);assert.equal(await granted(s.project.id),true);
 await assert.rejects(fs.readFile(path.join(s.root,'conversations/coding-session-deletions.json')),{code:'ENOENT'});
});

test('a session with no folder is deleted and says so',async()=>{
 await fixture();del.resetCodingSessionDeleteForTests();del.setCodingSessionTrashForTests(testTrash);
 const {id}=await chat();
 const observed=await preview(id);assert.equal(observed.folder,null);assert.equal(observed.trash.available,false);
 assert.equal((observed.trash as {reason:string}).reason,'no-folder');
 const result=await remove(id,'keep');assert.equal(result.outcome.files,'none');assert.equal(await row(id),undefined);
 await assert.rejects(remove((await chat()).id,'trash'),new RegExp(del.CODING_DELETE_MESSAGES['no-folder']));
});

for(const kind of ['shared-chat','shared-source','picked','dirty','replaced'] as const)test(`a ${kind} folder is never offered for the Trash and stays`,async()=>{
 const s=kind==='picked'?null:await session();
 let id:string,folder:string;
 if(kind==='picked'){
  const f=await fixture();del.resetCodingSessionDeleteForTests();del.setCodingSessionTrashForTests(testTrash);trash.moves=0;
  const created=await chat();id=created.id;folder=f.repo;
  await c.associateConversationCodingProject(created.input,f.project.id);
 }else{
  id=s!.id;folder=s!.project.realPath;
  if(kind==='shared-chat'){const other=await chat();await c.associateConversationCodingProject(other.input,s!.project.id);}
  if(kind==='shared-source'){
   await projects.create({id:'source-project',name:'Source Project'});
   const listed=await projects.list() as unknown as {revision?:number};
   await projects.changeSources({version:1,operationId:'attach-source',projectId:'source-project',expectedRevision:listed.revision??0,op:'attach',codingProjectId:s!.project.id},async()=>({label:'Shared folder'}));
  }
  if(kind==='dirty')await fs.writeFile(path.join(folder,'notes.txt'),'mine\n');
  if(kind==='replaced'){await fs.rename(folder,folder+'-moved');await fs.mkdir(folder);}
 }
 const before=await identity(folder),observed=await preview(id);
 const reason={'shared-chat':'shared','shared-source':'shared',picked:'picked',dirty:'dirty',replaced:'changed'}[kind];
 assert.equal(observed.trash.available,false);assert.equal((observed.trash as {reason:string}).reason,reason);
 assert.equal((observed.trash as {message:string}).message,del.CODING_DELETE_MESSAGES[reason as keyof typeof del.CODING_DELETE_MESSAGES]);
 await assert.rejects(del.deleteCodingSession({version:1,access:'user',conversationId:id,files:'trash',confirmation:observed.confirmation,operationId:'refused-'+kind}),new RegExp(del.CODING_DELETE_MESSAGES[reason as keyof typeof del.CODING_DELETE_MESSAGES]));
 assert.ok(await row(id));assert.deepEqual(await identity(folder),before);assert.equal(trash.moves,0);
 const kept=await remove(id,'keep');assert.equal(kept.outcome.files,'kept');assert.deepEqual(await identity(folder),before);
});

test('review fix 1: a copied data root or a restored capture never offers the Trash',async()=>{
 const s=await session(),before=await identity(s.project.realPath);
 // A copied root (relocation or restore leftovers) still names the same folder; Coding's own area check refuses it.
 const copy=await fs.mkdtemp(path.join(home,'copied-root-'));await fs.cp(s.root,copy,{recursive:true});
 await config.writeConfig({dataRoot:copy,layoutVersion:1});
 try{
  const copied=await preview(s.id);assert.equal(copied.trash.available,false);assert.equal((copied.trash as {reason:string}).reason,'unconfirmed');
  await assert.rejects(del.deleteCodingSession({version:1,access:'user',conversationId:s.id,files:'trash',confirmation:copied.confirmation,operationId:'copied-root'}),new RegExp(del.CODING_DELETE_MESSAGES.unconfirmed));
  assert.deepEqual(await identity(s.project.realPath),before);assert.equal(trash.moves,0);
 }finally{await config.writeConfig({dataRoot:s.root,layoutVersion:1});}
 assert.equal((await preview(s.id)).trash.available,true);
 // An unreadable restored-capture manifest fails closed, like Coding's "Restored work — read only".
 await fs.mkdir(path.join(s.root,'coding/managed-capture'),{recursive:true});await fs.writeFile(path.join(s.root,'coding/managed-capture/manifest.json'),'{}');
 const restored=await preview(s.id);assert.equal((restored.trash as {reason:string}).reason,'unconfirmed');
 await fs.rm(path.join(s.root,'coding/managed-capture'),{recursive:true});
 const kept=await remove(s.id,'keep');assert.equal(kept.outcome.files,'kept');assert.deepEqual(await identity(s.project.realPath),before);
});

test('review fix 2: a pending delete whose recorded device number changed is never stuck and never moves twice',async()=>{
 const file=(root:string)=>path.join(root,'conversations/coding-session-deletions.json');
 const bump=async(root:string)=>{const j=JSON.parse(await fs.readFile(file(root),'utf8'));for(const e of j.entries){e.root.dev+=1;if(e.folder)e.folder.dev+=1;}await fs.writeFile(file(root),JSON.stringify(j));};
 // Keep: no file effect remains, so the retry finishes.
 const k=await session();
 del.setCodingSessionDeleteFaultForTests(at=>{if(at==='after-intent')throw new Error('synthetic interruption');});
 await assert.rejects(remove(k.id,'keep'));del.setCodingSessionDeleteFaultForTests(null);del.resetCodingSessionDeleteForTests();await bump(k.root);
 assert.equal((await remove(k.id,'keep')).outcome.files,'kept');assert.equal(await row(k.id),undefined);
 // Trash before the move: either the durable identity still matches (moves once) or the entry ends with nothing moved and a fresh Delete works.
 const t=await session(),before=await identity(t.project.realPath);
 del.setCodingSessionDeleteFaultForTests(at=>{if(at==='after-trash-started')throw new Error('synthetic interruption');});
 await assert.rejects(remove(t.id,'trash'));del.setCodingSessionDeleteFaultForTests(null);del.resetCodingSessionDeleteForTests();await bump(t.root);
 try{const done=await remove(t.id,'trash');assert.equal(done.outcome.files,'trashed');assert.equal(trash.moves,1);}
 catch(error){
  assert.match((error as Error).message,new RegExp(del.CODING_DELETE_MESSAGES.rootChanged));assert.equal(trash.moves,0);assert.deepEqual(await identity(t.project.realPath),before);
  assert.equal((await preview(t.id)).pending,null);assert.equal((await remove(t.id,'trash')).outcome.files,'trashed');assert.equal(trash.moves,1);
 }
 assert.equal(await row(t.id),undefined);
});

test('a failed Trash move deletes nothing; Keep then succeeds',async()=>{
 const s=await session(),before=await identity(s.project.realPath);trash.failNext=true;
 await assert.rejects(remove(s.id,'trash'),new RegExp(del.CODING_DELETE_MESSAGES.trashFailed));
 assert.ok(await row(s.id));assert.deepEqual(await identity(s.project.realPath),before);assert.equal(await granted(s.project.id),true);
 assert.equal((await journal(s.root)).entries.at(-1).phase,'failed');assert.equal((await preview(s.id)).pending,null);
 const kept=await remove(s.id,'keep');assert.equal(kept.outcome.files,'kept');assert.equal(await row(s.id),undefined);
});

for(const [files,step] of [['keep','after-intent'],['keep','after-remove'],['trash','after-intent'],['trash','after-trash-started'],['trash','after-move'],['trash','after-trashed'],['trash','after-revoke'],['trash','after-remove']] as const)
test(`${files}: interruption ${step} finishes exactly once after restart`,async()=>{
 const s=await session(),before=await identity(s.project.realPath);
 del.setCodingSessionDeleteFaultForTests(at=>{if(at===step)throw new Error('synthetic interruption '+at);});
 await assert.rejects(remove(s.id,files),/synthetic interruption/);
 del.setCodingSessionDeleteFaultForTests(null);del.resetCodingSessionDeleteForTests();
 const pending=await preview(s.id);assert.equal(pending.pending?.files,files);
 // A retry finishes the recorded choice, whatever the new request names.
 const result=await remove(s.id,files==='trash'?'keep':'keep');
 assert.equal(await row(s.id),undefined);
 if(files==='keep'){assert.equal(result.outcome.files,'kept');assert.deepEqual(await identity(s.project.realPath),before);assert.equal(await granted(s.project.id),true);}
 else{assert.equal(result.outcome.files,'trashed');assert.deepEqual(await identity(result.outcome.location!),before);assert.equal(await granted(s.project.id),false);await assert.rejects(fs.lstat(s.project.realPath),{code:'ENOENT'});}
 assert.equal(trash.moves,files==='trash'?1:0);
 const recorded=(await journal(s.root)).entries;assert.equal(recorded.length,1);assert.equal(recorded[0].phase,'removed');
 const again=await del.deleteCodingSession({version:1,access:'user',conversationId:s.id,files,confirmation:pending.confirmation,operationId:recorded[0].operationId});
 assert.deepEqual(again.outcome,result.outcome);assert.equal(trash.moves,files==='trash'?1:0);
});

test('a different folder at the original name is never moved, before or after the interrupted move',async()=>{
 for(const step of ['after-move','after-trash-started'] as const){
  const s=await session(),original=await identity(s.project.realPath);
  del.setCodingSessionDeleteFaultForTests(at=>{if(at===step)throw new Error('synthetic interruption');});
  await assert.rejects(remove(s.id,'trash'));del.setCodingSessionDeleteFaultForTests(null);del.resetCodingSessionDeleteForTests();
  if(step==='after-trash-started')await fs.rename(s.project.realPath,s.project.realPath+'-elsewhere');
  await fs.mkdir(s.project.realPath);await fs.writeFile(path.join(s.project.realPath,'mine.txt'),'keep me');
  const newcomer=await identity(s.project.realPath);
  const result=await remove(s.id,'keep');
  assert.deepEqual(await identity(s.project.realPath),newcomer);assert.equal(await fs.readFile(path.join(s.project.realPath,'mine.txt'),'utf8'),'keep me');
  assert.equal(await row(s.id),undefined);
  if(step==='after-move'){assert.equal(result.outcome.files,'trashed');assert.equal(trash.moves,1);assert.deepEqual(await identity(result.outcome.location!),original);}
  else{assert.equal(result.outcome.files,'replaced');assert.equal(trash.moves,0);assert.deepEqual(await identity(s.project.realPath+'-elsewhere'),original);}
 }
});

test('a second delete, a Coding control and a new chat reply are refused while a delete is in progress',async()=>{
 const s=await session(),pause=gate();
 del.setCodingSessionDeleteFaultForTests(async at=>{if(at==='after-trash-started'){pause.reached();await pause.opened;}});
 const first=remove(s.id,'trash');await pause.arrived;
 await assert.rejects(remove(s.id,'keep'),new RegExp(del.CODING_DELETE_MESSAGES.busy));
 await assert.rejects(coding.createCodingBuildProject({destination:home,name:'blocked-during-delete'}),(e:Error)=>e instanceof coding.CodingControlRefusal&&/conversation lifecycle publication/.test(e.message));
 let leaked:{release:()=>void}|undefined;
 try{assert.throws(()=>{leaked=c.protectGenerationTurn({id:'reply-during-delete',access:'user',conversationId:s.id,userMessageId:s.input.userMessageId,capability:'chat',mode:'chat'},{id:s.input.userMessageId,role:'user',content:'x',createdAt:1},0);},new RegExp(c.CODING_SESSION_REMOVAL_FENCE));}
 finally{leaked?.release();}
 pause.open();const result=await first;assert.equal(result.outcome.files,'trashed');assert.equal(trash.moves,1);
 del.setCodingSessionDeleteFaultForTests(null);
});

test('an active chat reply and a changed session refuse Delete without changes',async()=>{
 const s=await session(),before=await identity(s.project.realPath);
 const reply=c.protectGenerationTurn({id:'reply-before-delete',access:'user',conversationId:s.id,userMessageId:s.input.userMessageId,capability:'chat',mode:'chat'},{id:s.input.userMessageId,role:'user',content:'x',createdAt:1},0);
 try{await assert.rejects(remove(s.id,'keep'),/active reply must finish/);}finally{reply.release();}
 const observed=await preview(s.id);
 const w=(await c.loadWorkspace('user')).workspace,rows=structuredClone(w.conversations);rows.find(x=>x.id===s.id)!.messages.push({id:'later',role:'user',content:'one more thing',createdAt:Date.now()});
 await c.saveWorkspace('user',rows,s.id,w.revision);
 await assert.rejects(del.deleteCodingSession({version:1,access:'user',conversationId:s.id,files:'trash',confirmation:observed.confirmation,operationId:'stale-view'}),new RegExp(del.CODING_DELETE_MESSAGES.stale));
 assert.ok(await row(s.id));assert.deepEqual(await identity(s.project.realPath),before);assert.equal(trash.moves,0);
});

test('live linked Coding work refuses Delete; after it settles the session and its draft leave',async()=>{
 await fixture();del.resetCodingSessionDeleteForTests();del.setCodingSessionTrashForTests(testTrash);del.setCodingSessionDeleteFaultForTests(null);
 trash.dir=await fs.mkdtemp(path.join(home,'private-trash-'));trash.moves=0;trash.failNext=false;
 const parent=await fs.mkdtemp(path.join(home,'delete-area-'));
 await coding.managedAreaControl({version:1,op:'allow',operationId:'live-area'+(++n),expectedPeRevision:0,parent:{path:parent}});
 const {id,input}=await chat();
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});controls.hold=async()=>{await held;};
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'scripted build'}));
 responses.push({action:'CREATE',path:'app/index.html',text:'<!doctype html><p>Hello World</p>'},{action:'FINAL',summary:'done'});
 let status=0,body:any;
 await route.handle({req:{method:'POST'},res:{},url:new URL('http://fixture/conversations/route'),readJson:async()=>({...input,version:2}),sendJson:(_r:unknown,s:number,b:unknown)=>{status=s;body=b;}} as unknown as RouteContext);
 const taskId=body?.request?.routeResult?.task?.id;assert.ok(taskId,JSON.stringify({status,body}));
 try{
  const observed=await preview(id);assert.equal(observed.working,true);
  await assert.rejects(del.deleteCodingSession({version:1,access:'user',conversationId:id,files:'keep',confirmation:observed.confirmation,operationId:'during-work'}),/Linked Coding work|live or unresolved|still working/);
  assert.ok(await row(id));
 }finally{controls.hold=undefined;release();}
 for(let i=0;i<1500;i++){const state=await coding.listStatus(),task=state.tasks.find(t=>t.id===taskId)!;if(!state.activeTaskId&&!['queued','preparing','generating','applying','testing'].includes(task.status))break;await new Promise(r=>setTimeout(r,10));}
 const folder=(await row(id))!.codingProjectRef!.codingProjectId,project=(await coding.listStatus()).projects.find(p=>p.id===folder)!;
 const result=await remove(id,'trash');assert.equal(result.outcome.files,'trashed',JSON.stringify(result.outcome));assert.equal(await row(id),undefined);
 await assert.rejects(fs.lstat(project.realPath),{code:'ENOENT'});
 await coding.listStatus();
});

test('the Recently Deleted path refuses Coding sessions; zeroOS chats keep it; phone routes cannot reach Delete',async()=>{
 const s=await session(),zeroos=await chat(null,'zeroos');
 const coded=await request('/conversations/delete?experience=zer0',{access:'user',conversationId:s.id,expectedRevision:(await c.withConversationSection('zer0',()=>c.loadWorkspace('user'))).workspace.revision});
 assert.equal(coded.status,409);assert.equal(coded.data.error.message,c.CODING_SESSION_RECENTLY_DELETED_REFUSAL);assert.equal((await row(s.id))?.state??'active','active');
 const ordinary=await request('/conversations/delete?experience=zeroos',{access:'user',conversationId:zeroos.id,expectedRevision:(await c.withConversationSection('zeroos',()=>c.loadWorkspace('user'))).workspace.revision});
 assert.equal(ordinary.status,200,JSON.stringify(ordinary.data));assert.equal((await row(zeroos.id))?.state,'deleted');
 await assert.rejects(preview(zeroos.id),new RegExp(del.CODING_DELETE_MESSAGES.notCoding));
 for(const pathname of ['/conversations/coding-delete','/conversations/coding-delete/preview'])assert.equal(personalConversationRoute('POST',new URL('http://fixture'+pathname)),false);
});

test('Coding Delete admission checks the paired ZER0 request and explicit section before opening its body',async()=>{
 const s=await session(),body={version:1,access:'user',conversationId:s.id};
 for(const suffix of ['/preview','']){
  const endpoint='/conversations/coding-delete'+suffix;
  for(const [query,options] of [
   ['?experience=zer0',{origin:TRUSTED_UI_ORIGIN}],['?experience=zer0',{origin:''}],
   ['?experience=zer0',{check:null}],['?experience=zer0',{check:()=>{throw Error('ticket ended');}}],
   ['',{}],['?experience=zeroos',{}],['?experience=zer0&experience=zeroos',{}],
  ] as const){
   let reads=0;const response=await request(endpoint+query,body,{...options,read:()=>{reads++;}});
   assert.ok(response.status>=400);assert.equal(reads,0);
  }
 }
 assert.ok(await row(s.id));assert.equal(trash.moves,0);
});

test('Coding Delete admission excludes the runtime-issued Personal principal and unissued Studio scopes',async t=>{
 const {partitionFixture}=await import('./contentPartition.fixture.js');
 const {resolveContentPartition}=await import('./contentPartition.js');
 const personal=await partitionFixture(t),scope=await resolveContentPartition(personal.ticket,personal.binding);
 for(const bound of [scope,{...scope,principal:'studio' as const}]){
  let reads=0;const result=await request('/conversations/coding-delete?experience=zer0',{}, {scope:bound,read:()=>{reads++;}});
  assert.ok(result.status>=400);assert.equal(reads,0);
 }
});

test('Coding Delete admission rechecks the caller at the final Keep row write and resumes from its recorded intent',async()=>{
 const s=await session(),observed=await preview(s.id),directory=path.join(s.root,'conversations');
 const body={version:1,access:'user',conversationId:s.id,files:'keep',confirmation:observed.confirmation,operationId:'expired-at-row'};
 let reached=false;const check=()=>{if(existsSync(path.join(directory,'coding-session-deletions.json'))&&readdirSync(directory).some(name=>name.startsWith('coding-user.json.tmp-'))){
  reached=true;throw Error('session ended before conversation write');
 }};
 const seen=await request('/conversations/coding-delete?experience=zer0',body,{check});
 assert.equal(reached,true);assert.ok(seen.status>=400);assert.ok(await row(s.id));assert.equal(trash.moves,0);
 assert.equal((await request('/conversations/coding-delete?experience=zer0',body)).status,200);assert.equal(await row(s.id),undefined);
});

test('Coding Delete admission refuses an expired caller immediately before its first intent is published',async()=>{
 const s=await session(),observed=await preview(s.id);
 const file='coding-session-deletions.json',directory=path.join(s.root,'conversations');
 let atPublication=false;
 const check=()=>{if(readdirSync(directory).some(name=>name.startsWith(file+'.tmp-'))){
  atPublication=true;throw Error('session expired during publication');
 }};
 const result=await request('/conversations/coding-delete?experience=zer0',{version:1,access:'user',conversationId:s.id,files:'trash',confirmation:observed.confirmation,operationId:'expired-at-intent'},{check});
 assert.equal(atPublication,true);assert.ok(result.status>=400);assert.ok(await row(s.id));
 assert.equal(trash.moves,0);assert.equal(await granted(s.project.id),true);
 assert.equal(readdirSync(directory).some(name=>name===file||name.startsWith(file+'.tmp-')),false);
});

test('Coding Delete admission pauses an accepted Trash operation when the request ends before the move',async()=>{
 const s=await session(),observed=await preview(s.id),body={version:1,access:'user',conversationId:s.id,files:'trash',confirmation:observed.confirmation,operationId:'disconnected-trash'};
 let live=true;del.setCodingSessionDeleteFaultForTests(at=>{if(at==='after-trash-started')live=false;});
 const result=await request('/conversations/coding-delete?experience=zer0',body,{check:()=>{if(!live)throw Error('ticket ended');}});
 assert.ok(result.status>=400);assert.equal(trash.moves,0);assert.ok(await row(s.id));assert.equal(await granted(s.project.id),true);
 del.setCodingSessionDeleteFaultForTests(null);
 assert.equal((await request('/conversations/coding-delete?experience=zer0',body)).status,200);
 assert.equal(trash.moves,1);assert.equal(await row(s.id),undefined);
});

test('routes: preview then one Delete request through the ZER0 section',async()=>{
 const s=await session();
 const observed=await request('/conversations/coding-delete/preview?experience=zer0',{version:1,access:'user',conversationId:s.id});
 assert.equal(observed.status,200,JSON.stringify(observed.data));assert.equal(observed.data.data.trash.available,true);
 const result=await request('/conversations/coding-delete?experience=zer0',{version:1,access:'user',conversationId:s.id,files:'trash',confirmation:observed.data.data.confirmation,operationId:'route-delete'});
 assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.data.outcome.files,'trashed');
 assert.equal(result.data.data.workspace.conversations.some((x:{id:string;experience?:string})=>x.id===s.id||x.experience!=='zer0'),false);
 const malformed=await request('/conversations/coding-delete?experience=zer0',{version:1,access:'user',conversationId:s.id,files:'everything',confirmation:'x',operationId:'bad'});
 assert.equal(malformed.status,400);
});

async function unsavedDraft(label:string){
 const s=await session();
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Create the requested file.'}));
 responses.push({action:'PLAN',items:[{text:'Create the file'},{text:'Check'},{text:'Report'}]},
  {action:'CREATE',path:'app/unsaved.txt',text:label},{action:'FINAL',summary:'Created the file.'});
 const current=await c.withConversationSection('zer0',()=>c.loadWorkspace('user'));
 const turn=await request('/conversations/route?experience=zer0',{...s.input,version:2,expectedRevision:current.workspace.revision});
 assert.equal(turn.status,200,JSON.stringify(turn.data));const id=turn.data.request.routeResult.task?.id;assert.ok(id,JSON.stringify(turn.data.request.routeResult));
 const deadline=Date.now()+55_000;
 while(Date.now()<deadline){
  const state=await coding.listStatus(),task=state.tasks.find(t=>t.id===id);
  if(task&&!state.activeTaskId&&!['queued','preparing','generating','applying','testing'].includes(task.status)){
   assert.equal(task.status,'review_ready',JSON.stringify(task.error));assert.ok(task.worktreePath);
   return {s,task,worktree:task.worktreePath};
  }
  await new Promise(r=>setTimeout(r,40));
 }
 throw Error('The synthetic Coding draft did not settle.');
}


for(const legacyUnconfirmed of [false,true])test('remounted Coding Trash locates the moved draft exactly once'+(legacyUnconfirmed?' after an inconclusive receipt':''),async()=>{
 const {simulateRootDataVolume}=await import('./fsIdentity.fixture.js');
 const sim=simulateRootDataVolume();
 try{
  const {s,worktree}=await unsavedDraft('private draft after remount');
  const movedAt={path:''};let device=0,lookups=0,miss=legacyUnconfirmed;
  del.setCodingSessionTrashForTests({
   async move(folder){movedAt.path=await testTrash.move(folder);throw new Error('synthetic lost native reply');},
   async locate(dev,ino){
    lookups++;
    const present=await fs.lstat(movedAt.path);
    return !miss&&dev===present.dev&&ino===present.ino?movedAt.path:null;
   },
   inTrash:testTrash.inTrash,
  });
  const frontier=legacyUnconfirmed?'after-trashed':'after-move';
  del.setCodingSessionDeleteFaultForTests(at=>{if(at===frontier)throw Error('simulated process exit');});
  await assert.rejects(remove(s.id,'trash'),/simulated process exit/);
  const record=await journal(s.root),entry=record.entries.at(-1);
  assert.equal(entry.folder.volume?.kind,'root-data');
  if(legacyUnconfirmed)assert.deepEqual(entry.trash,{location:null,result:'unconfirmed'});
  device=entry.folder.dev;entry.folder.dev+=23;entry.root.dev+=23;
  await fs.writeFile(path.join(s.root,'conversations/coding-session-deletions.json'),JSON.stringify(record));
  await fs.mkdir(s.project.realPath);await fs.writeFile(path.join(s.project.realPath,'unrelated'),'kept');
  del.resetCodingSessionDeleteForTests();del.setCodingSessionDeleteFaultForTests(null);miss=false;
  const before=lookups;
  const result=await remove(s.id,'keep');
  assert.equal(result.outcome.files,'trashed');assert.equal(result.outcome.location,movedAt.path);
  assert.equal(lookups,before+1);assert.equal(trash.moves,1);assert.equal(await row(s.id),undefined);
  assert.equal((await fs.lstat(movedAt.path)).dev,device);
  assert.equal(await fs.readFile(path.join(s.project.realPath,'unrelated'),'utf8'),'kept');
  await assert.rejects(fs.lstat(worktree),{code:'ENOENT'});
 }finally{sim.reset();del.setCodingSessionDeleteFaultForTests(null);}
});

test('remounted Coding Trash with a different volume UUID never looks up or touches a replacement',async()=>{
 const {simulateRootDataVolume}=await import('./fsIdentity.fixture.js');
 const sim=simulateRootDataVolume();
 try{
  const {s,worktree}=await unsavedDraft('protected draft');
  let lookups=0;
  del.setCodingSessionTrashForTests({...testTrash,async locate(){lookups++;return null;}});
  del.setCodingSessionDeleteFaultForTests(at=>{if(at==='after-move')throw Error('simulated process exit');});
  await assert.rejects(remove(s.id,'trash'),/simulated process exit/);
  await fs.mkdir(s.project.realPath);await fs.writeFile(path.join(s.project.realPath,'keep'),'foreign');
  del.resetCodingSessionDeleteForTests();del.setCodingSessionDeleteFaultForTests(null);
  // Only the moved folder's recorded volume is foreign; the active data root and draft still verify.
  const saved=await journal(s.root);
  saved.entries.at(-1).folder.volume.uuid='AAAAAAAA-2222-4333-8444-555555555555';
  await fs.writeFile(path.join(s.root,'conversations/coding-session-deletions.json'),JSON.stringify(saved));
  await assert.rejects(remove(s.id,'keep'));
  assert.equal(lookups,0);assert.equal(trash.moves,1);
  assert.ok(await row(s.id));assert.equal((await journal(s.root)).entries.at(-1).phase,'trash-started');
  assert.equal(await fs.readFile(path.join(s.project.realPath,'keep'),'utf8'),'foreign');
  assert.equal(await fs.readFile(path.join(worktree,'app/unsaved.txt'),'utf8'),'protected draft');
 }finally{sim.reset();del.setCodingSessionDeleteFaultForTests(null);}
});

test('pending Coding Delete capacity refuses new intents and still resumes an admitted session',async()=>{
 const s=await session();
 del.setCodingSessionDeleteFaultForTests(at=>{if(at==='after-intent')throw Error('simulated pending intent');});
 const ids:string[]=[];
 for(let i=0;i<66;i++){
  const {id}=await chat();ids.push(id);
  await assert.rejects(remove(id,'keep'));
 }
 const pending=await journal(s.root);
 if(pending.entries.length>65)await assert.rejects(preview(ids[0]),/read its record of unfinished deletes/);
 assert.equal(pending.entries.length,64,'66 interrupted requests must never make the journal unreadable');
 for(const id of ids.slice(64))assert.ok(await row(id));
 del.setCodingSessionDeleteFaultForTests(null);del.resetCodingSessionDeleteForTests();
 // Exercise exactly the all-open shape earlier code could leave durably. New admission still refuses.
 const legacy=structuredClone(pending);
 const {createHash}=await import('node:crypto');
 for(const id of ids.slice(64)){
  const entry=structuredClone(pending.entries[0]);
  entry.operationId='legacy-'+id;entry.conversationId=id;entry.drafts.conversationId=id;
  entry.rowDigest=createHash('sha256').update(JSON.stringify(await row(id))).digest('hex');
  legacy.entries.push(entry);
 }
 await fs.writeFile(path.join(s.root,'conversations/coding-session-deletions.json'),JSON.stringify(legacy));
 const extra=await chat();
 await assert.rejects(remove(extra.id,'keep'),/Finish a pending Coding session deletion/);
 for(const [index,total] of [[0,66],[64,65],[65,64]]){
  const pendingEntry=legacy.entries[index],observed=await preview(pendingEntry.conversationId);
  const request={version:1,access:'user',conversationId:pendingEntry.conversationId,files:'keep',
   confirmation:observed.confirmation,operationId:pendingEntry.operationId};
  assert.equal((await del.deleteCodingSession(request)).outcome.files,'none');
  del.resetCodingSessionDeleteForTests();
  assert.equal((await del.deleteCodingSession(request)).outcome.files,'none','repeat the exact lost response');
  assert.equal((await journal(s.root)).entries.length,total);
 }
 assert.equal((await preview(extra.id)).pending,null);
});

for(const choice of ['keep','trash'] as const)test('session-owned draft retirement through Delete '+choice,async()=>{
 const {s,task,worktree}=await unsavedDraft('synthetic-only-'+choice);
 assert.equal(await fs.readFile(path.join(worktree,'app/unsaved.txt'),'utf8'),'synthetic-only-'+choice);
 const primaryBefore=await fs.readFile(path.join(s.project.realPath,'app/README.md'),'utf8');
 let shared:string|undefined;
 if(choice==='keep'){
  const other=await chat();shared=other.id;await c.associateConversationCodingProject(other.input,s.project.id);
  // Earlier releases have the Runtime grant and verified candidate but no private directory stamp.
  const file=path.join(s.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
  delete store.tasks.find((t:{id:string})=>t.id===task.id).privateDraftIdentity;await fs.writeFile(file,JSON.stringify(store));
 }
 assert.ok((await coding.getCodingBuildCatalog()).tasks.some(t=>t.id===task.id));
 const result=await remove(s.id,choice);
 const kept=choice==='keep'?s.project.realPath:result.outcome.location!;
 assert.equal(result.outcome.files,choice==='keep'?'kept':'trashed');
 assert.equal(await fs.readFile(path.join(kept,'app/README.md'),'utf8'),primaryBefore);
 await assert.rejects(fs.stat(path.join(kept,'app/unsaved.txt')),{code:'ENOENT'});
 await assert.rejects(fs.stat(worktree),{code:'ENOENT'});
 assert.equal((await coding.getCodingBuildCatalog()).tasks.some(t=>t.id===task.id),false);
 assert.equal((await coding.listStatus()).tasks.some(t=>t.id===task.id),false);
 await assert.rejects(coding.getCodingBuildTaskPage(task.id),/not found/);
 await assert.rejects(coding.getCodingBuildResult(task.id,'app/unsaved.txt'),/not found|unavailable/i);
 await assert.rejects(coding.reviewTask(task.id,'approve','',task.binding?.digest),/not found|unavailable/i);
 if(shared){assert.equal((await row(shared))?.codingProjectRef?.codingProjectId,s.project.id);assert.equal(await granted(s.project.id),true);}
 const j=await journal(s.root);assert.equal(j.entries.at(-1).drafts,undefined);
});

test('session-owned draft retirement waits until a chosen Trash move succeeds',async()=>{
 const {s,task,worktree}=await unsavedDraft('keep-if-rejected');
 trash.failNext=true;
 await assert.rejects(remove(s.id,'trash'),new RegExp(del.CODING_DELETE_MESSAGES.trashFailed));
 assert.ok(await row(s.id));assert.equal((await coding.listStatus()).tasks.find(t=>t.id===task.id)?.status,'review_ready');
 assert.equal(await fs.readFile(path.join(worktree,'app/unsaved.txt'),'utf8'),'keep-if-rejected');
});

test('session-owned draft retirement after restart finishes only the original private workspace',async()=>{
 const {s,task,worktree}=await unsavedDraft('temporary-retirement');
 del.setCodingSessionDeleteFaultForTests(at=>{if(at==='after-draft-retirement')throw Error('pause after closure');});
 await assert.rejects(remove(s.id,'keep'),/pause after closure/);
 assert.ok(await row(s.id));assert.equal((await coding.listStatus()).tasks.some(t=>t.id===task.id),false);
 const storage=JSON.parse(await fs.readFile(path.join(s.root,'coding/store.json'),'utf8'));
 const marker=storage.tasks.find((t:{id:string})=>t.id==='retiring_'+task.id);
 assert.match(marker.discardingSession,/^[0-9a-f]{64}\.[0-9a-f]{64}$/);assert.equal(JSON.stringify(marker).includes('temporary-retirement'),false);
 del.setCodingSessionDeleteFaultForTests(null);del.resetCodingSessionDeleteForTests();
 const journalFile=path.join(s.root,'conversations/coding-session-deletions.json'),intent=await fs.readFile(journalFile,'utf8');
 const premature=JSON.parse(intent);premature.entries[0].draftsRetired=true;await fs.writeFile(journalFile,JSON.stringify(premature));
 await assert.rejects(remove(s.id,'keep'),/private draft changed/);assert.ok(await row(s.id));
 await fs.writeFile(journalFile,intent);
 await fs.rename(worktree,worktree+'-original');await fs.mkdir(worktree);await fs.writeFile(path.join(worktree,'private.txt'),'preserve');
 await assert.rejects(remove(s.id,'keep'),/private draft|remaining files|realpath/);
 assert.equal(await fs.readFile(path.join(worktree,'private.txt'),'utf8'),'preserve');
 await fs.unlink(path.join(worktree,'private.txt'));await fs.rmdir(worktree);await fs.rename(worktree+'-original',worktree);
 const done=await remove(s.id,'keep');assert.equal(done.outcome.files,'kept');assert.equal(await row(s.id),undefined);
 await assert.rejects(fs.stat(worktree),{code:'ENOENT'});
 const final=JSON.parse(await fs.readFile(path.join(s.root,'coding/store.json'),'utf8'));
 assert.equal(final.tasks.some((t:{id:string})=>t.id===task.id||t.id==='retiring_'+task.id),false);
});

test('session-owned draft retirement keeps a separately saved version and its exact file',async()=>{
 const {s,task}=await unsavedDraft('saved-version-bytes');
 await coding.reviewTask(task.id,'approve','',task.binding?.digest);
 const saved=await coding.mergeTask(task.id,task.binding?.digest);assert.ok(saved.savedVersion);
 await remove(s.id,'keep');
 const retained=(await coding.listStatus()).tasks.find(t=>t.id===task.id);
 assert.equal(await fs.readFile(path.join(s.project.realPath,'app/unsaved.txt'),'utf8'),'saved-version-bytes');
 assert.deepEqual(retained?.savedVersion,saved.savedVersion);assert.equal(retained?.status,'merged');
});

test('session-owned draft retirement refuses a private directory replacement before intent',async()=>{
 const {s,worktree}=await unsavedDraft('old-draft-proof');
 await fs.rename(worktree,worktree+'-held');await fs.mkdir(worktree);
 await fs.copyFile(path.join(worktree+'-held','.git'),path.join(worktree,'.git'));
 await fs.writeFile(path.join(worktree,'personal.txt'),'preserve');
 await assert.rejects(remove(s.id,'keep'),/verify the private draft|remaining files/);
 assert.ok(await row(s.id));assert.equal(await fs.readFile(path.join(worktree,'personal.txt'),'utf8'),'preserve');
 await assert.rejects(fs.readFile(path.join(s.root,'conversations/coding-session-deletions.json')),{code:'ENOENT'});
});

test('session-owned draft retirement honours folder revocation before disk cleanup',async()=>{
 const {s,task,worktree}=await unsavedDraft('keep-during-revocation');
 const {codingGit}=await import('./codingGit.js');
 const refs=async()=>String((await codingGit(s.project.realPath,['for-each-ref','--format=%(refname) %(objectname)','refs/heads/zeroos','refs/zeroos'])).stdout);
 const before=await refs();
 del.setCodingSessionDeleteFaultForTests(async at=>{if(at==='after-draft-retirement')await permissions.revokeProject(s.project.id);});
 await assert.rejects(remove(s.id,'keep'));del.setCodingSessionDeleteFaultForTests(null);
 assert.ok(await row(s.id));assert.equal((await coding.listStatus()).tasks.some(t=>t.id===task.id),false);
 assert.equal(await fs.readFile(path.join(worktree,'app/unsaved.txt'),'utf8'),'keep-during-revocation');
 assert.equal(await refs(),before);await coding.prepareForShutdown();
});

test('session-owned draft retirement preserves a saved second revision after removing its unsaved predecessor',async()=>{
 const {s,task:first,worktree}=await unsavedDraft('revision one');
 const revisionId='revision-user-'+(++n);
 const next=await c.withConversationSection('zer0',async()=>{
  const {workspace}=await c.loadWorkspace('user'),rows=structuredClone(workspace.conversations);
  rows.find(r=>r.id===s.id)!.messages.push({id:revisionId,role:'user',content:'Create app/second.txt as well',createdAt:Date.now()});
  return c.saveWorkspace('user',rows,s.id,workspace.revision);
 });
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Create the second file.'}));
 responses.push({action:'PLAN',items:[{text:'Write the file'},{text:'Check'},{text:'Report'}]},
  {action:'CREATE',path:'app/second.txt',text:'revision two'},{action:'FINAL',summary:'Added the second file.'});
 const req=await request('/conversations/route?experience=zer0',{...s.input,userMessageId:revisionId,requestId:'revision-request-'+n,expectedRevision:next.revision,version:2});
 assert.equal(req.status,200,JSON.stringify(req.data));const id=req.data.request.routeResult.task?.id;assert.ok(id,JSON.stringify(req.data.request.routeResult));
 const until=Date.now()+55_000;let second:typeof first|undefined;
 while(Date.now()<until){
  const state=await coding.listStatus();second=state.tasks.find(t=>t.id===id);
  if(second&&!state.activeTaskId&&second.status==='review_ready')break;
  await new Promise(r=>setTimeout(r,40));
 }
 assert.equal(second?.status,'review_ready');assert.ok(second?.binding);
 await coding.reviewTask(id,'approve','',second.binding.digest);const saved=await coding.mergeTask(id,second.binding.digest);assert.ok(saved.savedVersion);
 await remove(s.id,'keep');del.resetCodingSessionDeleteForTests();
 assert.equal((await coding.listStatus()).tasks.some(t=>t.id===first.id),false);
 assert.deepEqual((await coding.listStatus()).tasks.find(t=>t.id===id)?.savedVersion,saved.savedVersion);
 assert.equal(await fs.readFile(path.join(s.project.realPath,'app/second.txt'),'utf8'),'revision two');
 assert.equal(await fs.readFile(path.join(s.project.realPath,'app/unsaved.txt'),'utf8'),'revision one');
 await assert.rejects(fs.stat(worktree),{code:'ENOENT'});
});

test('session-owned draft retirement holds a folder swapped after the last asynchronous disk check',async()=>{
 const {s,worktree}=await unsavedDraft('original-private');
 let switched=false;
 del.setCodingSessionDeleteFaultForTests(async stage=>{
  if(stage!=='after-draft-disk-check'||switched)return;
  switched=true;
  await fs.rename(worktree,worktree+'-original');await fs.mkdir(worktree);
  await fs.copyFile(path.join(worktree+'-original','.git'),path.join(worktree,'.git'));
  await fs.writeFile(path.join(worktree,'owner-file'),'preserve');
 });
 await assert.rejects(remove(s.id,'keep'),/verify the private draft/);
 assert.equal(switched,true);assert.ok(await row(s.id));
 assert.equal(await fs.readFile(path.join(worktree,'owner-file'),'utf8'),'preserve');
 assert.equal(await fs.readFile(path.join(worktree+'-original','app/unsaved.txt'),'utf8'),'original-private');
});

for(const withDraft of [false,true])test('copied unstarted Keep intent accepts no original filesystem authority, draft='+withDraft,async()=>{
 const prepared=withDraft?await unsavedDraft('original-domain'):undefined,s=prepared?.s??await session(),folder=await identity(s.project.realPath);
 del.setCodingSessionDeleteFaultForTests(at=>{if(at==='after-intent')throw Error('stop before effects');});
 await assert.rejects(remove(s.id,'keep'),/stop before effects/);del.setCodingSessionDeleteFaultForTests(null);
 const copy=await fs.mkdtemp(path.join(home,'foreign-intent-'));await fs.cp(s.root,copy,{recursive:true});
 await config.writeConfig({dataRoot:copy,layoutVersion:1});
 try{
  if(withDraft){
   await assert.rejects(remove(s.id,'keep'),new RegExp(del.CODING_DELETE_MESSAGES.rootChanged));
   assert.ok(await row(s.id));assert.equal((await preview(s.id)).pending,null);
   assert.equal(await fs.readFile(path.join(prepared!.worktree,'app/unsaved.txt'),'utf8'),'original-domain');
  }else{assert.equal((await remove(s.id,'keep')).outcome.files,'kept');assert.equal(await row(s.id),undefined);}
  assert.deepEqual(await identity(s.project.realPath),folder);assert.equal(trash.moves,0);
 }finally{await config.writeConfig({dataRoot:s.root,layoutVersion:1});}
 assert.ok(await row(s.id));assert.equal((await preview(s.id)).pending?.files,'keep');
});

for (const kind of ['chat', 'working-folder', 'project-source'] as const) {
 test('a second window cannot attach the same folder during a native Trash move: '+kind, async()=>{
  const s=await session(),other=await chat();
  await projects.create({id:'cross-writer-project',name:'Shared application'});
  const listed=await projects.list(),move=gate();
  del.setCodingSessionTrashForTests({...testTrash,async move(location){move.reached();await move.opened;return testTrash.move(location);}});
  const deleting=remove(s.id,'trash');
  try{
   await move.arrived;
   const link=kind==='project-source'
    ? projects.changeSources({version:1,operationId:'concurrent-source',projectId:'cross-writer-project',expectedRevision:listed.revision??0,op:'attach',codingProjectId:s.project.id},async()=>({label:'Shared folder'}))
    :kind==='working-folder'
     ?c.setConversationWorkingFolder({access:'user',conversationId:other.id,operationId:'concurrent-folder',expectedRevision:other.input.expectedRevision,codingProjectId:s.project.id},()=>{})
     :c.associateConversationCodingProject(other.input,s.project.id);
   await assert.rejects(link,/folder.*delet|folder.*Trash/i);
   assert.equal((await row(other.id))?.codingProjectRef,undefined);
   assert.equal((await projects.list()).projects.find(p=>p.id==='cross-writer-project')?.sourceLinks?.length??0,0);
  }finally{move.open();await deleting;}
  assert.equal(trash.moves,1);
 });
}

test('a pending Trash intent refuses a new reference after restart and permits an unrelated folder',async()=>{
 const s=await session(),other=await chat();
 del.setCodingSessionDeleteFaultForTests(step=>{if(step==='after-intent')throw Error('synthetic interruption');});
 await assert.rejects(remove(s.id,'trash','link-restart'),/synthetic interruption/);
 del.resetCodingSessionDeleteForTests();del.setCodingSessionDeleteFaultForTests(null);
 await assert.rejects(c.associateConversationCodingProject(other.input,s.project.id),/folder.*delet|folder.*Trash/i);
 const unrelated=await coding.registerProject({path:s.repo,allowedRoots:['src']});
 await c.associateConversationCodingProject(other.input,unrelated.id);
 assert.equal((await row(other.id))?.codingProjectRef?.codingProjectId,unrelated.id);
 assert.equal((await remove(s.id,'trash','link-restart')).outcome.files,'trashed');
});

test('a Project source that starts linking first keeps the shared folder and its session',async()=>{
 const s=await session();await projects.create({id:'first-link-project',name:'Shared application'});
 const listed=await projects.list(),shown=await preview(s.id),link=gate();
 const adding=projects.changeSources({version:1,operationId:'link-first',projectId:'first-link-project',expectedRevision:listed.revision??0,op:'attach',codingProjectId:s.project.id},async()=>{link.reached();await link.opened;return {label:'Shared folder'};});
 await link.arrived;
 const deleting=del.deleteCodingSession({version:1,access:'user',conversationId:s.id,files:'trash',confirmation:shown.confirmation,operationId:'after-attach'});
 // Link's callback owns the canonical Project transaction until its durable write.
 link.open();await adding;
 await assert.rejects(deleting,/changed|shared|another chat or Project/i);
 assert.equal(trash.moves,0);assert.ok(await row(s.id));assert.ok((await fs.lstat(s.project.realPath)).isDirectory());
});

test('a failed Trash move releases the folder for linking and the next preview keeps it as shared',async()=>{
 const s=await session(),other=await chat();trash.failNext=true;
 await assert.rejects(remove(s.id,'trash','link-failed-trash'),/couldn.t move/i);
 await c.associateConversationCodingProject(other.input,s.project.id);
 assert.equal((await row(other.id))?.codingProjectRef?.codingProjectId,s.project.id);
 const next=await preview(s.id);assert.equal(next.trash.available,false);
 assert.equal((next.trash as {reason:string}).reason,'shared');assert.equal(trash.moves,0);
});

test('a late chat association cannot publish a revoked folder after Trash has completed',async()=>{
 const s=await session(),other=await chat();assert.equal((await remove(s.id,'trash')).outcome.files,'trashed');
 other.input.expectedRevision=(await c.loadWorkspace('user')).workspace.revision;
 await assert.rejects(c.associateConversationCodingProject(other.input,s.project.id),/no longer available after Delete/);
 assert.equal((await row(other.id))?.codingProjectRef,undefined);
});

async function ownerStoppedFirstCall(context:import('node:test').TestContext,afterDispatch=false,observation?:'LIST'|'READ'){
 const s=await session(),entered=gate();
 const provider=(await import('./modelProvider.js')).localMlxProvider;
 const original=provider.countCallerTokens;
 assert.ok(original);
 const pause=async()=>{entered.reached();await entered.opened;};
 if(afterDispatch)controls.hold=pause;
 else{
  let calls=0;
  provider.countCallerTokens=async(...args)=>{if(++calls===(observation?2:1))await pause();return original.apply(provider,args);};
  if(observation)responses.push({action:observation,path:observation==='LIST'?'app':'app/README.md'});
 }
 context.after(()=>{entered.open();controls.hold=undefined;provider.countCallerTokens=original;});
 const current=await c.withConversationSection('zer0',()=>c.loadWorkspace('user'));
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Create the requested file.'}));
 const routed=await request('/conversations/route?experience=zer0',{...s.input,version:2,expectedRevision:current.workspace.revision});
 assert.equal(routed.status,200);const id=routed.data.request.routeResult.task.id as string;
 await entered.arrived;
 assert.equal((await preview(s.id)).working,true);
 const stopping=coding.cancelTask(id);
 const runtime=await import('./agentSessions.js');
 const deadline=Date.now()+15_000;
 while(!(await runtime.validateCallerAgentSessions(s.root))?.sessions.some(s=>'taskId'in s.origin&&s.origin.taskId===id&&s.cancelFence)){
  assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,8));
 }
 entered.open();
 if(afterDispatch)await assert.rejects(stopping,/unconfirmed/);
 else await stopping;
 while(coding.codingActualOperationPending()){assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,10));}
 const task=(await coding.listStatus()).tasks.find(t=>t.id===id)!;
 assert.equal(task.status,'cancelled');assert.equal(task.build!.stopReason,'cancelled');assert.deepEqual(task.build!.steps.map(step=>[step.action,step.outcome]),observation?[[observation,'confirmed']]:[]);
 const sessionRecord=(await runtime.validateCallerAgentSessions(s.root))!.sessions.find(s=>'taskId'in s.origin&&s.origin.taskId===id)!;
 assert.equal(sessionRecord.lifecycle,afterDispatch?'interrupted':'cancelled');assert.equal(sessionRecord.cancelFence,true);
 assert.deepEqual(sessionRecord.calls.map(call=>'outcome'in call?call.outcome:null),['unknown']);
 assert.equal(sessionRecord.events.at(-1)?.kind,afterDispatch?'INTERRUPTED':'CANCEL_SETTLED');
 return {s,task};
}
async function removeAtRoute(id:string,files:'keep'|'trash'){
 const read=await request('/conversations/coding-delete/preview?experience=zer0',{access:'user',version:1,conversationId:id});
 assert.equal(read.status,200);assert.equal(read.data.data.working,false);
 return request('/conversations/coding-delete?experience=zer0',{access:'user',version:1,conversationId:id,files,operationId:'stopped-delete-'+(++n),confirmation:read.data.data.confirmation});
}
for(const files of ['keep','trash']as const)test('owner-stopped first request deletes an empty managed session with '+files,async context=>{
 const {s,task}=await ownerStoppedFirstCall(context);
 const result=await removeAtRoute(s.id,files);
 assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.data.outcome.files,files==='keep'?'kept':'trashed');
 assert.equal(trash.moves,files==='keep'?0:1);assert.equal(await row(s.id),undefined);
 await assert.rejects(fs.stat(task.worktreePath!),{code:'ENOENT'});
});
test('owner-stopped first request retains unexplained private bytes',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context);await fs.writeFile(path.join(task.worktreePath!,'unexpected.txt'),'retain');
 const result=await removeAtRoute(s.id,'trash');assert.equal(result.status,409);assert.ok(await row(s.id));assert.equal(trash.moves,0);
 assert.equal(await fs.readFile(path.join(task.worktreePath!,'unexpected.txt'),'utf8'),'retain');
});
test('owner-stopped first request checks the supported explicit interruption disposition',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context);
 const b=await coding.getCodingBuildTaskPage(task.id);assert.equal(b.task?.dispositionAvailable,true);
 const result=await coding.disposeInterruptedBuildTask(task.id,true);assert.equal(result.status,'failed');assert.ok(result.interruption);
 const after=await removeAtRoute(s.id,'keep');
 assert.equal(after.status,200,JSON.stringify(after.data));
});

test('owner-stopped first request keeps an unconfirmed dispatched worker and its session',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context,true),observed=await preview(s.id);
 const result=await request('/conversations/coding-delete?experience=zer0',{version:1,access:'user',conversationId:s.id,files:'trash',operationId:'worker-unconfirmed',confirmation:observed.confirmation});
 assert.equal(result.status,409);assert.equal(trash.moves,0);assert.ok(await row(s.id));assert.ok(await fs.stat(task.worktreePath!));
});

test('owner-stopped first request retry keeps newly written ordinary bytes in its private folder',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context);
 del.setCodingSessionDeleteFaultForTests(at=>{if(at==='after-intent')throw Error('stop after intent');});
 await assert.rejects(remove(s.id,'keep'),/stop after intent/);
 del.setCodingSessionDeleteFaultForTests(null);del.resetCodingSessionDeleteForTests();
 const later=path.join(task.worktreePath!,'later.txt');await fs.writeFile(later,'keep this');
 await assert.rejects(remove(s.id,'keep'));assert.ok(await row(s.id));assert.equal(trash.moves,0);
 assert.equal(await fs.readFile(later,'utf8'),'keep this');
 await fs.unlink(later);assert.equal((await remove(s.id,'keep')).outcome.files,'kept');
});

test('owner-stopped first request final Trash retirement keeps ignored bytes after its main folder moved',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context);
 await fs.mkdir(path.join(s.project.realPath,'.git','info'),{recursive:true});
 await fs.appendFile(path.join(s.project.realPath,'.git','info','exclude'),'\n*.localtest\n');
 const later=path.join(task.worktreePath!,'late.localtest');
 let checks=0;
 del.setCodingSessionDeleteFaultForTests(async at=>{
  if(at==='after-draft-disk-check'&&++checks===2)await fs.writeFile(later,'still here');
 });
 await assert.rejects(remove(s.id,'trash'));
 assert.equal(checks,2);assert.ok(await row(s.id));assert.equal(trash.moves,1);
 assert.equal(await fs.readFile(later,'utf8'),'still here');
 del.setCodingSessionDeleteFaultForTests(null);del.resetCodingSessionDeleteForTests();
 await fs.unlink(later);assert.equal((await remove(s.id,'trash')).outcome.files,'trashed');assert.equal(trash.moves,1);
});

test('owner-stopped first request retry requires its original grant after a genuine revoke and regrant',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context);
 del.setCodingSessionDeleteFaultForTests(at=>{if(at==='after-intent')throw Error('stop after intent');});
 await assert.rejects(remove(s.id,'keep'),/stop after intent/);
 del.setCodingSessionDeleteFaultForTests(null);del.resetCodingSessionDeleteForTests();
 const original=(await permissions.status()).grants.find(g=>g.projectId===s.project.id)!;
 await permissions.revokeProject(s.project.id);
 const fresh=await permissions.grantProject({projectId:s.project.id,path:s.project.realPath,allowedRoots:s.project.allowedRoots},s.area);
 assert.notEqual(fresh.grantedAt,original.grantedAt);assert.equal(await granted(s.project.id),true);
 await assert.rejects(remove(s.id,'keep'));assert.ok(await row(s.id));assert.equal(trash.moves,0);
 assert.ok(await fs.stat(task.worktreePath!));
});


for(const files of ['keep','trash'] as const)test('stopped observation accepts exactly one confirmed LIST with '+files,async context=>{
 const {s,task}=await ownerStoppedFirstCall(context,false,'LIST'),state=await preview(s.id);
 assert.equal(state.blockedReason,undefined);assert.equal(state.trash.available,true);
 const result=await removeAtRoute(s.id,files);
 assert.equal(result.status,200,JSON.stringify(result.data));
 assert.equal(result.data.data.outcome.files,files==='keep'?'kept':'trashed');
 assert.equal(trash.moves,files==='keep'?0:1);assert.equal(await row(s.id),undefined);
 await assert.rejects(fs.stat(task.worktreePath!),{code:'ENOENT'});
});

test('stopped observation holds a settled READ outside the narrow LIST case at preview and confirmation',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context,false,'READ'),state=await preview(s.id);
 assert.match(state.blockedReason??'',/stopped draft/);
 for(const files of ['keep','trash'] as const){
  const result=await removeAtRoute(s.id,files);
  assert.equal(result.status,409,JSON.stringify(result.data));
 }
 assert.ok(await row(s.id));assert.equal(trash.moves,0);
 assert.ok(await fs.stat(task.worktreePath!));assert.ok(await granted(s.project.id));
});

test('stopped observation explains an externally edited primary and preserves all files',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context);
 const file=path.join(s.project.realPath,'owner-note.txt');await fs.writeFile(file,'outside change');
 const state=await preview(s.id);assert.match(state.blockedReason??'',/project folder/);
 assert.equal(state.trash.available,false);
 const keep=await removeAtRoute(s.id,'keep');assert.equal(keep.status,409);
 assert.equal(keep.data.error.message,state.blockedReason);
 assert.ok(await row(s.id));assert.equal(await fs.readFile(file,'utf8'),'outside change');
 assert.ok(await fs.stat(task.worktreePath!));assert.equal(trash.moves,0);
});

test('stopped observation keeps a historical INTERRUPTED session after a Runtime restart',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context,true);
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');
 await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--import','tsx',path.join(import.meta.dirname,'codingStoppedDelete.worker.ts'),s.id,task.id],
  {env:{...process.env,ZEROOS_BUILD_FIXTURE_HOME:home},timeout:30_000});
 assert.ok(await row(s.id));assert.ok(await fs.stat(task.worktreePath!));assert.equal(trash.moves,0);
});

test('stopped observation preserves new private bytes when the confirmed LIST deletion resumes',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context,false,'LIST');
 del.setCodingSessionDeleteFaultForTests(at=>{if(at==='after-intent')throw Error('synthetic interruption');});
 await assert.rejects(remove(s.id,'keep'),/synthetic interruption/);
 del.setCodingSessionDeleteFaultForTests(null);
 const added=path.join(task.worktreePath!,'unexpected.txt');await fs.writeFile(added,'kept');
 const observed=await preview(s.id);assert.equal(observed.pending?.files,'keep');assert.equal(observed.blockedReason,undefined);
 await assert.rejects(remove(s.id,'keep'));assert.equal(await fs.readFile(added,'utf8'),'kept');assert.ok(await row(s.id));
});

// Watch only these two disposable directories. Cut native admission when the actual
// pointer is staged, irrespective of which directory the implementation selected.
function newlyStagedPointer(work:string){
 const locations=()=>[work,path.dirname(work)].flatMap(dir=>readdirSync(dir)
  .filter(name=>name.startsWith('.git.retire-')).map(name=>path.join(dir,name)));
 const before=new Set(locations());
 return ()=>locations().find(file=>!before.has(file));
}
async function stoppedTrashInput(s:{id:string}){
 return {version:1 as const,access:'user' as const,conversationId:s.id,files:'trash' as const,
  operationId:'interrupted-pointer-'+(++n),confirmation:(await preview(s.id)).confirmation};
}

test('stopped Trash pointer retry finishes once after caller loss and keeps foreign lookalikes',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context),work=task.worktreePath!;
 const staged=newlyStagedPointer(work),input=await stoppedTrashInput(s);
 let abandoned:string|undefined;
 const loseCaller=()=>{abandoned??=staged();if(abandoned)throw Error('native caller lost');};
 await assert.rejects(del.deleteCodingSession(input,loseCaller),/native caller lost/);
 assert.ok(abandoned);assert.equal(trash.moves,1);assert.ok(await row(s.id));
 const initial=await fs.readFile(abandoned);
 del.resetCodingSessionDeleteForTests();
 const before=await fs.readFile(path.join(work,'.git'),'utf8');
 const foreign=path.join(work,'.git.retire-00000000-0000-4000-8000-000000000000');
 await fs.writeFile(foreign,before);
 await assert.rejects(del.deleteCodingSession(input));
 assert.equal(await fs.readFile(foreign,'utf8'),before);assert.ok(await row(s.id));assert.equal(trash.moves,1);
 await fs.unlink(foreign); // The fixture owner removes only its own file.
 del.resetCodingSessionDeleteForTests();
 const completed=await del.deleteCodingSession(input);
 assert.equal(completed.outcome.files,'trashed');assert.equal(trash.moves,1);assert.equal(await row(s.id),undefined);
 assert.deepEqual((await del.deleteCodingSession(input)).outcome,completed.outcome);
 assert.deepEqual(await fs.readFile(abandoned),initial);
 assert.equal((await coding.listStatus()).tasks.some(t=>t.id===task.id),false);
 await assert.rejects(fs.stat(work),{code:'ENOENT'});
});

for(const change of ['edited','replaced'] as const)test('stopped Trash pointer keeps '+change+' staging bytes and retries without using them',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context),work=task.worktreePath!,staged=newlyStagedPointer(work),input=await stoppedTrashInput(s);
 let altered:string|undefined;
 const interfere=()=>{
  if(altered)return;
  const file=staged();if(!file)return;
  const bytes=readFileSync(file);if(!bytes.length)return;
  altered=file;
  if(change==='replaced'){renameSync(file,file+'.held');writeFileSync(file,bytes);}
  else writeFileSync(file,'foreign pointer edit');
 };
 await assert.rejects(del.deleteCodingSession(input,interfere));
 assert.ok(altered);const remaining=await fs.readFile(altered);
 if(change==='edited')assert.equal(remaining.toString(),'foreign pointer edit');
 assert.ok(await row(s.id));assert.equal(trash.moves,1);
 del.resetCodingSessionDeleteForTests();
 assert.equal((await del.deleteCodingSession(input)).outcome.files,'trashed');
 assert.deepEqual(await fs.readFile(altered),remaining);assert.equal(trash.moves,1);
});

test('stopped Trash pointer retry refuses revoked authority after caller loss',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context),work=task.worktreePath!,staged=newlyStagedPointer(work),input=await stoppedTrashInput(s);
 let lost=false;
 await assert.rejects(del.deleteCodingSession(input,()=>{lost||=!!staged();if(lost)throw Error('native caller lost');}),/native caller lost/);
 const prior=await fs.readFile(path.join(work,'.git'));await permissions.revokeProject(s.project.id);
 del.resetCodingSessionDeleteForTests();
 await assert.rejects(del.deleteCodingSession(input));assert.deepEqual(await fs.readFile(path.join(work,'.git')),prior);
 assert.ok(await row(s.id));assert.equal(trash.moves,1);
});

test('stopped Trash pointer retry after publication settles once',async context=>{
 const {s,task}=await ownerStoppedFirstCall(context),work=task.worktreePath!,input=await stoppedTrashInput(s);
 const control=path.join(work,'.git'),initial=await fs.readFile(control,'utf8');
 const stopAfterRename=()=>{if(readFileSync(control,'utf8')!==initial)throw Error('lost after publish');};
 await assert.rejects(del.deleteCodingSession(input,stopAfterRename),/lost after publish/);
 assert.ok(await row(s.id));assert.equal(trash.moves,1);
 assert.ok((await fs.readFile(control,'utf8')).startsWith('gitdir: '+trash.dir+path.sep));
 del.resetCodingSessionDeleteForTests();const result=await del.deleteCodingSession(input);
 assert.equal(result.outcome.files,'trashed');assert.equal(trash.moves,1);
 assert.deepEqual((await del.deleteCodingSession(input)).outcome,result.outcome);
});
