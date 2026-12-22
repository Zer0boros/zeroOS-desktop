import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFileSync,readdirSync} from 'node:fs';
import {after,mock,test} from 'node:test';
import {promisify} from 'node:util';
import type {RouteContext} from './routes/types.js';

const chooser=await import('./storageFolderChooser.js');
let selection:string|null=null;
let beforePick:(()=>Promise<void>)|undefined;
let nativePicker:ReturnType<typeof chooser.createStorageFolderChooser>|undefined;
let picks=0;
mock.module(new URL('./storageFolderChooser.ts',import.meta.url).href,{namedExports:{...chooser,browseZER0Folder:async()=>{
 picks++;
 await beforePick?.();
 if(nativePicker)return nativePicker();
 return selection?{cancelled:false,path:selection}:{cancelled:true};
}}});
const {coding,fixture,home,responses,proposalReplies,controls,fs,permissions,git,path}=await import('./codingBuild.fixture.js');
const conversations=await import('./conversations.js');
const {withConversationSection}=await import('./conversationSection.js');
const {handle}=await import('./routes/coding.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});

function workspace(section:'zeroos'|'zer0'){
 return withConversationSection(section,async()=>(await conversations.loadWorkspace('user')).workspace);
}
async function chat(section:'zeroos'|'zer0',operationId:string){
 const before=await workspace(section);
 return withConversationSection(section,()=>conversations.createConversation({
  version:1,operationId,access:'user',expectedRevision:before.revision,experience:section,projectId:null,
 }));
}
async function route(name:string,body:object,options:{method?:string;origin?:string;check?:(()=>void)|null}={}){
 let reply:{status:number;body:any}|undefined;
 const accepted=await handle({
  req:{method:options.method??'POST',headers:{origin:options.origin??'http://127.0.0.1:8090'}},
  res:{destroyed:false},url:new URL(name.startsWith('/')?name:'/coding/working-folder/'+name,'http://127.0.0.1:8787'),
  readJson:async()=>body,checkUploadAdmission:options.check===null?undefined:options.check??(()=>{}),
  sendJson:(_res:unknown,status:number,result:unknown)=>{reply={status,body:result};},
 } as unknown as RouteContext);
 assert.ok(accepted&&reply);
 return reply;
}
const request=(conversationId:string|null,expectedRevision:number,operationId:string)=>({version:1,access:'user',conversationId,expectedRevision,operationId});
async function repo(name:string){
 const root=path.join(home,name);
 await fs.mkdir(root);await fs.writeFile(path.join(root,'index.html'),'<h1>Fixture</h1>');
 await git(root,'init','-b','main');await git(root,'add','.');await git(root,'commit','-m','fixture');
 return root;
}

test('working folder admission requires current native authority for session save settings',async()=>{
 const denied=await route('location?setting=session-saving',{}, {method:'GET',check:null});
 assert.ok(denied.status>=400);assert.equal(denied.body.data,undefined);
 const stale=await route('location?setting=session-saving',{}, {method:'GET',check:()=>{throw Error('ticket ended');}});
 assert.ok(stale.status>=400);assert.equal(stale.body.data,undefined);
});

test('native working-folder routes preserve section revisions, exact authority and the original chat', {timeout:120_000},async()=>{
 await fixture();
 const legacy=await chat('zeroos','ordinary-chat');
 const current=await chat('zer0','initial-coding-chat');
 const first=await repo('first-working-folder'),second=await repo('second-working-folder');
 const original=await workspace('zer0');
 const input=request(current.conversationId,current.revision,'first-selection');
 const before=await permissions.scopedAccessStatus();
 const cancelled=await route('choose',input);
 assert.deepEqual(cancelled.body.data,{cancelled:true});
 assert.deepEqual(await workspace('zer0'),original);
 assert.deepEqual(await permissions.scopedAccessStatus(),before);
 selection=first;
 const denied=await route('choose',{...input,path:second});
 assert.equal(denied.status,409);
 const wrongOrigin=await route('choose',input,{origin:'http://127.0.0.1:8080'});
 assert.equal(wrongOrigin.status,409);
 assert.equal(picks,1);
 const nested=path.join(first,'child');await fs.mkdir(nested);selection=nested;
 assert.equal((await route('choose',input)).status,409);
 assert.deepEqual(await permissions.scopedAccessStatus(),before);
 selection=first;
 const chosen=await route('choose',input);
 assert.equal(chosen.status,200,JSON.stringify(chosen.body));
 assert.equal(chosen.body.data.conversationId,current.conversationId);
 assert.doesNotMatch(JSON.stringify(chosen.body),/private\/tmp|working-folder/);
 const bound=await workspace('zer0');
 const originalChat=bound.conversations.find(row=>row.id===current.conversationId)!;
 const firstProject=originalChat.codingProjectRef!.codingProjectId;
 assert.deepEqual((await route('current?access=user&conversationId='+current.conversationId,{}, {method:'GET'})).body.data,{name:'first-working-folder'});
 assert.ok((await permissions.authorize('coding.task.create',firstProject)).allowed);
 selection=second;
 const changed=await route('choose',request(current.conversationId,bound.revision,'change-selection'));
 assert.equal(changed.status,200,JSON.stringify(changed.body));
 assert.notEqual(changed.body.data.conversationId,current.conversationId);
 const next=await workspace('zer0');
 assert.deepEqual(next.conversations.find(row=>row.id===current.conversationId),originalChat);
 assert.notEqual(next.conversations.find(row=>row.id===changed.body.data.conversationId)?.codingProjectRef?.codingProjectId,firstProject);
 assert.ok((await workspace('zeroos')).conversations.some(row=>row.id===legacy.conversationId&&row.experience==='zeroos'&&!row.codingProjectRef));
 await permissions.revokeProject(firstProject);
 selection=first;
 const revoked=await route('choose',request(changed.body.data.conversationId,next.revision,'revoked-selection'));
 assert.equal(revoked.status,409);
 assert.equal((await permissions.authorize('coding.task.create',firstProject)).allowed,false);
 assert.deepEqual(await workspace('zer0'),next);
 assert.equal(responses.length,0);
});

async function firstFileRequest(key:string,content='Make a hello world HTML page',conversationId?:string) {
 const row=conversationId?{conversationId}:await chat('zer0','location-'+key);
 const before=await workspace('zer0'), chats=structuredClone(before.conversations);
 const userMessageId='message-'+key;
 chats.find(c=>c.id===row.conversationId)!.messages.push({role:'user',id:userMessageId,content,createdAt:Date.now()});
 const saved=await withConversationSection('zer0',()=>conversations.saveWorkspace('user',chats,row.conversationId,before.revision));
 return {version:2 as const,access:'user' as const,conversationId:row.conversationId,userMessageId,requestId:'request-'+key,expectedRevision:saved.revision};
}
async function firstFileSnapshot(input:Awaited<ReturnType<typeof firstFileRequest>>){
 const {handle:routeChat}=await import('./routes/conversations.js');
 let status=0, result:import('../shared/contracts/chatRequest.js').ChatRequestSnapshot|undefined;
 const handled=await routeChat({req:{method:'POST'},res:{},url:new URL('http://fixture/conversations/route?experience=zer0'),
  readJson:async()=>input,sendJson:(_res:unknown,code:number,body:{request?:typeof result})=>{status=code;result=body.request;}
 } as unknown as RouteContext);
 assert.ok(handled);assert.equal(status,200);assert.ok(result);return result;
}
async function sendFirstFile(input:Awaited<ReturnType<typeof firstFileRequest>>){
 const result=await firstFileSnapshot(input);assert.ok(result.routeResult);return result.routeResult;
}
for(const remember of [false,true])test('a first-file choice '+(remember?'remembers a native parent':'uses the suggested location for this session only'),async()=>{
 await fixture();
 const key=remember?'remember':'once', request=await firstFileRequest(key);
 // The lightweight router independently recognises this unambiguous file request even when the classifier asks.
 proposalReplies.push(JSON.stringify({version:2,route:'ask',reason:'Choose a folder'}));
 const waiting=await sendFirstFile(request);assert.equal(waiting.status,'needs-area-consent',JSON.stringify(waiting));
 const parent=remember?await fs.mkdtemp(path.join(home,'picked-parent-')):path.dirname(waiting.defaults!.parentPath);
 const neighbor=path.join(parent,'owner-file-'+key+'.txt');await fs.writeFile(neighbor,'existing');
 selection=parent;const nativeCalls=picks;
 const choice={...request,source:remember?'pick':'suggested',remember};
 assert.equal((await route('location',{...choice,path:parent})).status,409);
 const accepted=await route('location',choice);assert.equal(accepted.status,200,JSON.stringify(accepted.body));
 assert.equal(accepted.body.data.cancelled,false);assert.equal(picks,nativeCalls+(remember?1:0));
 assert.equal((await route('location',choice)).status,409);
 assert.equal(!!(await permissions.readManagedArea()).area,remember);
 responses.push({action:'PLAN',items:[{text:'Write the page'},{text:'Check the page'},{text:'Finish'}]},
  {action:'CREATE',path:'index.html',text:'<!doctype html><title>Hi</title><h1>Hello</h1>'},{action:'FINAL',summary:'Created a page.'});
 const run=await sendFirstFile(request);assert.equal(run.status,'admitted',JSON.stringify(run));
 const until=Date.now()+60_000;
 while(Date.now()<until&&(await coding.listStatus()).activeTaskId)await new Promise(r=>setTimeout(r,40));
 const state=await coding.listStatus(),task=state.tasks.find(t=>t.id===run.task!.id)!;assert.ok(task);
 const project=state.projects.find(p=>p.id===task.projectId)!;
 assert.equal(task.status,'merged',JSON.stringify({status:task.status,error:task.error,steps:task.build?.steps}));
 assert.ok(task.build?.version===4&&task.build.saveAttempt?.phase==='saved');
 assert.equal(await git(project.realPath,'rev-parse','HEAD'),task.savedVersion?.commit);
 assert.match(await fs.readFile(path.join(project.realPath,'index.html'),'utf8'),/<h1>Hello<\/h1>/);

 assert.equal(path.dirname(project.realPath),path.join(parent,'zeroOS Workspaces'));assert.deepEqual(project.allowedRoots,['app','index.html']);
 assert.equal(await fs.readFile(neighbor,'utf8'),'existing');
 assert.equal((await workspace('zer0')).conversations.find(c=>c.id===request.conversationId)?.codingProjectRef?.codingProjectId,project.id);
 const next=await chat('zer0','next-'+key);
 const nextLocation=await route('default',{version:1,access:'user',conversationId:next.conversationId,expectedRevision:next.revision,operationId:'allocate-'+key});
 assert.equal(nextLocation.status,200);assert.equal(nextLocation.body.data.available,remember);
 assert.equal(picks,nativeCalls+(remember?1:0));
});
test('a status read rechecks a second change and stops retrying under constant churn',async t=>{
 const {repo,project}=await fixture();
 const read=fs.readFile.bind(fs);
 let nested=false,changes=0,limit=2;
 t.mock.method(fs,'readFile',async(...args:Parameters<typeof fs.readFile>)=>{
  const bytes=await read(...args);
  if(!nested&&changes<limit&&String(args[0]).endsWith('/coding/store.json')){
   nested=true;
   try {await coding.registerProject({path:repo,allowedRoots:['src'],name:'Rename '+(++changes)});}
   finally {nested=false;}
  }
  return bytes;
 });
 const fresh=await coding.listStatus();
 assert.equal(changes,2);
 assert.equal(fresh.projects.find(p=>p.id===project.id)?.name,'Rename 2');
 limit=10;
 await assert.rejects(coding.listStatus(),(e:unknown)=>e instanceof coding.CodingControlRefusal&&e.status===409);
 assert.ok(changes<limit);
 limit=0;
 assert.equal((await coding.listStatus()).projects.find(p=>p.id===project.id)?.name,'Rename '+changes);
});

test('a save finishes during a status read without showing an idle task still in progress', {timeout:120_000}, async t => {
 await fixture();
 const input=await firstFileRequest('status-during-save');
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Create the requested page'}));
 assert.equal((await sendFirstFile(input)).status,'needs-area-consent');
 selection=await fs.mkdtemp(path.join(home,'status-race-'));
 assert.equal((await route('location',{...input,source:'pick',remember:true})).status,200);
 let start!:()=>void, resume!:()=>void;
 const started=new Promise<void>(resolve=>{start=resolve;});
 const release=new Promise<void>(resolve=>{resume=resolve;});
 controls.hold=async()=>{start();await release;};
 responses.push({action:'CREATE',path:'index.html',text:'<p>Hello</p>'},{action:'FINAL',summary:'Created the page.'});
 try {
  const run=await sendFirstFile(input);
  assert.equal(run.status,'admitted');
  await started;
  const current=await coding.listStatus();
  assert.equal(current.activeTaskId,run.task!.id);
  // Hold one response after reading the old store. The writer and all other readers continue.
  const read=fs.readFile.bind(fs);
  let held=false;
  t.mock.method(fs,'readFile',async(...args:Parameters<typeof fs.readFile>)=>{
   const bytes=await read(...args);
   if(!held&&String(args[0]).endsWith('/coding/store.json')){
    held=true;
    resume();
    const deadline=Date.now()+45_000;
    let latest=await coding.listStatus();
    while(latest.activeTaskId&&Date.now()<deadline){
     await new Promise(r=>setTimeout(r,40));
     latest=await coding.listStatus();
    }
    assert.equal(latest.activeTaskId,null);
    assert.equal(latest.tasks.find(task=>task.id===run.task!.id)?.status,'merged');
   }
   return bytes;
  });
  const observed=await coding.listStatus();
  assert.ok(held);
  assert.equal(observed.activeTaskId,null);
  assert.equal(observed.tasks.find(task=>task.id===run.task!.id)?.status,'merged');
 } finally {resume();controls.hold=undefined;}
});

test('a saved Hello World can be revised in the same session and only the last edit reversed after a process restart',{timeout:120_000},async()=>{
 await fixture();const first=await firstFileRequest('everyday-hello');
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Create the page'}));
 assert.equal((await sendFirstFile(first)).status,'needs-area-consent');
 selection=await fs.mkdtemp(path.join(home,'everyday-location-'));
 assert.equal((await route('location',{...first,source:'pick',remember:true})).status,200);
 async function saved(input:typeof first){
  const admitted=await sendFirstFile(input);
  assert.equal(admitted.status,'admitted',JSON.stringify(admitted));
  const deadline=Date.now()+45_000;
  let state=await coding.listStatus();
  while(state.activeTaskId&&Date.now()<deadline){await new Promise(r=>setTimeout(r,40));state=await coding.listStatus();}
  const t=state.tasks.find(task=>task.id===admitted.task!.id)!;
  assert.equal(t.status,'merged',JSON.stringify({error:t.error,build:t.build}));
  assert.ok(t.build?.version===4&&t.build.saveAttempt?.phase==='saved'&&t.savedVersion);
  return {task:t,commit:t.savedVersion.commit,project:state.projects.find(row=>row.id===t.projectId)!};
 }
 const hello='<h1>Hello World</h1>',bonjour='<h1>Bonjour World</h1>';
 responses.push({action:'CREATE',path:'index.html',text:hello},{action:'FINAL',summary:'Created the page.'});
 const created=await saved(first);const page=path.join(created.project.realPath,'index.html');
 assert.equal(await fs.readFile(page,'utf8'),hello);assert.equal(await git(created.project.realPath,'rev-parse','HEAD'),created.commit);
 const second=await firstFileRequest('everyday-bonjour','Change Hello to Bonjour in the page.',first.conversationId);
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Edit the existing page'}));
 responses.push({action:'READ',path:'index.html'},{action:'WRITE',path:'index.html',text:bonjour},{action:'FINAL',summary:'Changed the greeting.'});
 const edited=await saved(second);assert.equal(edited.project.id,created.project.id);assert.notEqual(edited.task.id,created.task.id);
 assert.equal(await fs.readFile(page,'utf8'),bonjour);assert.equal(await git(edited.project.realPath,'rev-parse','HEAD^'),created.commit);
 assert.equal(await git(edited.project.realPath,'rev-parse','HEAD'),edited.commit);
 await coding.prepareForShutdown();
 const worker=new URL('./codingSessionRevisionRestart.worker.ts',import.meta.url);
 const result=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--import','tsx',worker.pathname,
  first.conversationId,created.task.id,edited.task.id],{env:{...process.env,ZEROOS_BUILD_FIXTURE_HOME:home},timeout:30_000});
 assert.match(result.stdout,/RESTORED_ONLY_LATEST/);assert.equal(await fs.readFile(page,'utf8'),hello);
 assert.equal(await git(edited.project.realPath,'rev-parse','HEAD^'),edited.commit);
 assert.equal(await git(edited.project.realPath,'rev-parse','HEAD^{tree}'),await git(created.project.realPath,'rev-parse',created.commit+'^{tree}'));
 assert.equal(await git(edited.project.realPath,'status','--porcelain'),'');
});

type SaveRow=import('../shared/contracts/managedAutoSave.js').SessionSaveSetting;
async function catalog(){
 const result=await route('location?setting=session-saving',{}, {method:'GET'});assert.equal(result.status,200);
 return result.body.data as import('../shared/contracts/managedAutoSave.js').SessionSaveCatalog;
}
const changeSaving=(s:SaveRow,enabled:boolean)=>route('location',{version:3,areaId:s.areaId,areaRevision:s.areaRevision,peRevision:s.peRevision,enabled});
async function allocateChat(key:string){
 const row=await chat('zer0',key);
 const result=await route('default',request(row.conversationId,row.revision,'allocate-'+key));
 assert.equal(result.status,200);assert.equal(result.body.data.available,true);
 const id=(await workspace('zer0')).conversations.find(c=>c.id===row.conversationId)!.codingProjectRef!.codingProjectId;
 const project=(await coding.listStatus()).projects.find(p=>p.id===id)!;
 const managed=project.buildCreated!.managed!;
 return {project,authority:()=>permissions.authorizeManagedAutoSave(id,{path:project.realPath,areaId:managed.areaId,allocationKey:managed.allocationKey})};
}
test('working folder admission withholds the returned save catalog if the caller ends during its final read',async()=>{
 const {root}=await fixture();selection=await fs.mkdtemp(path.join(home,'settings-delivery-'));
 assert.equal((await route('location',{version:1})).status,200);
 const selected=(await catalog()).defaultSetting!;assert.equal(selected.enabled,false);
 const target=path.join(root,'permissions','store.json'),read=fs.readFile.bind(fs);
 let ended=false;
 const intercept=mock.method(fs,'readFile',async(...args:Parameters<typeof fs.readFile>)=>{
  const result=await read(...args);
  if(args[0]===target&&JSON.parse(result.toString()).autoSaveConsents?.some((c:{sessionTarget?:string})=>c.sessionTarget==='future'))ended=true;
  return result;
 });
 try{
  const answer=await route('location',{version:3,areaId:selected.areaId,areaRevision:selected.areaRevision,peRevision:selected.peRevision,enabled:true},
   {check:()=>{if(ended)throw Error('session ended during the returned catalog read');}});
  assert.equal(ended,true);assert.ok(answer.status>=400);assert.equal(answer.body.data,undefined);
 }finally{intercept.mock.restore();}
 assert.equal((await catalog()).defaultSetting?.enabled,true);
});

test('prospective Settings consent excludes old folders and revoking a former default keeps file access',async()=>{
 await fixture();
 selection=await fs.mkdtemp(path.join(home,'legacy-location-'));assert.equal((await route('location',{version:1})).status,200);
 const old=await allocateChat('already-allocated');await assert.rejects(old.authority,/not currently allowed/);
 const before=(await catalog()).defaultSetting!;assert.equal(before.enabled,false);
 assert.equal((await changeSaving(before,true)).status,200);
 assert.equal((await changeSaving(before,true)).status,409);
 await assert.rejects(old.authority,/not currently allowed/);
 const fresh=await allocateChat('future-allocation');const positive=await fresh.authority();positive.fence();
 selection=await fs.mkdtemp(path.join(home,'new-location-'));assert.equal((await route('location',{version:1})).status,200);
 const changed=await catalog();assert.equal(changed.defaultSetting?.enabled,false);
 const previous=changed.other.find(row=>row.areaId===before.areaId)!;assert.ok(previous.canDisable);
 assert.equal((await changeSaving(previous,true)).status,409);
 assert.equal((await changeSaving(previous,false)).status,200);
 assert.throws(positive.fence);await assert.rejects(fresh.authority,/not currently allowed/);
 assert.ok((await permissions.authorize('coding.task.create',fresh.project.id)).allowed);
 assert.equal((await catalog()).other.length,0);
});
test('disabling a one-time area during generation prevents auto-save without revoking folder access',async()=>{
 await fixture();
 const input=await firstFileRequest('revoke-during-generation');
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Create the requested page'}));
 assert.equal((await sendFirstFile(input)).status,'needs-area-consent');
 selection=await fs.mkdtemp(path.join(home,'one-time-revocation-'));
 assert.equal((await route('location',{...input,source:'pick',remember:false})).status,200);
 let unblock!:()=>void,started!:()=>void;
 const release=new Promise<void>(resolve=>{unblock=resolve;}), running=new Promise<void>(resolve=>{started=resolve;});
 controls.hold=async()=>{started();await release;};
 responses.push({action:'CREATE',path:'index.html',text:'<p>Hello world</p>'},{action:'FINAL',summary:'Done.'});
 const run=await sendFirstFile(input);assert.equal(run.status,'admitted');
 try{
  await running;const current=await catalog();assert.equal(current.defaultSetting,null);assert.equal(current.other.length,1);
  assert.equal((await changeSaving(current.other[0],false)).status,200);
  assert.equal((await changeSaving(current.other[0],false)).status,409);
 }finally{unblock();}
 const until=Date.now()+45_000;
 while(Date.now()<until&&(await coding.listStatus()).activeTaskId)await new Promise(resolve=>setTimeout(resolve,40));
 const state=await coding.listStatus(),task=state.tasks.find(t=>t.id===run.task!.id)!;
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));assert.ok(task.build?.version===4);
 assert.equal(task.build.saveAttempt?.phase,'refused');assert.equal(task.build.saveAttempt?.effects,'none');
 assert.equal(task.savedVersion??null,null);const p=state.projects.find(row=>row.id===task.projectId)!;
 const initial=await git(p.realPath,'show','HEAD:index.html').catch(()=>null);
 assert.equal(await fs.readFile(path.join(p.realPath,'index.html'),'utf8').catch(()=>null),initial);
 assert.ok((await permissions.authorize('coding.task.create',p.id)).allowed);assert.equal((await catalog()).other.length,0);
});
test('a replacement session directory at the first file effect keeps its files untouched and has no Saved receipt',async t=>{
 await fixture();const input=await firstFileRequest('swap-session-directory');
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Create the page'}));
 assert.equal((await sendFirstFile(input)).status,'needs-area-consent');
 selection=await fs.mkdtemp(path.join(home,'swap-area-'));
 assert.equal((await route('location',{...input,source:'pick',remember:true})).status,200);
 const area=path.join(selection,'zeroOS Workspaces');
 const {applyHelperHooks}=await import('./codingApplyHelper.js');
 const previous=applyHelperHooks.at;
 t.after(()=>{applyHelperHooks.at=previous;});
 let replaced:string|undefined;
 applyHelperHooks.at=async event=>{
  if(replaced||event.when!=='before'||event.op!=='place'||event.name!=='index.html'||event.dir.length)return;
  // Swap the disposable session after the helper has opened it, immediately before publication.
  const entries=await fs.readdir(area);
  assert.equal(entries.length,1);
  const directory=path.join(area,entries[0]);
  await fs.rename(directory,directory+'-held');
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory,'sentinel.txt'),'owner content');
  replaced=directory;
 };
 responses.push({action:'CREATE',path:'index.html',text:'<p>Requested page</p>'},{action:'FINAL',summary:'Done.'});
 const run=await sendFirstFile(input);assert.equal(run.status,'admitted');
 const until=Date.now()+50_000;
 while(Date.now()<until&&(await coding.listStatus()).activeTaskId)await new Promise(resolve=>setTimeout(resolve,40));
 assert.ok(replaced,'reached the actual primary file writer');
 const task=(await coding.listStatus()).tasks.find(task=>task.id===run.task!.id)!;
 assert.notEqual(task.status,'merged');assert.equal(task.savedVersion??null,null);
 await assert.rejects(fs.stat(path.join(replaced+'-held','index.html')),{code:'ENOENT'});
 assert.deepEqual(await fs.readdir(replaced),['sentinel.txt']);assert.equal(await fs.readFile(path.join(replaced,'sentinel.txt'),'utf8'),'owner content');
});

const standaloneHeadingRequest = 'Create a simple standalone index.html with one heading that says Hello World.';

test('an explicit standalone deliverable reaches first-file consent without starting work',async()=>{
 await fixture();
 const before=await permissions.readManagedArea();
 const tasksBefore=(await coding.listStatus()).tasks.length;
 for(const [key,text] of [['file',standaloneHeadingRequest],['software','Build a small standalone website for my bakery.']]){
  const input=await firstFileRequest('explicit-standalone-'+key,text);
  proposalReplies.push(JSON.stringify({version:2,route:'ask',reason:'Do you want a file?'}));
  const reply=await firstFileSnapshot(input);
  assert.equal(reply.routeResult?.status,'needs-area-consent',JSON.stringify({route:reply.routeResult?.status,answer:reply.assistant?.content}));
  assert.equal((await workspace('zer0')).conversations.find(c=>c.id===input.conversationId)?.codingProjectRef,undefined);
 }
 const after=await permissions.readManagedArea();
 assert.equal(after.peRevision,before.peRevision);assert.equal(after.area,null);
 assert.equal((await coding.listStatus()).tasks.length,tasksBefore);
});

test('an explicit standalone file uses the remembered parent and its existing save policy',async()=>{
 await fixture();
 selection=await fs.mkdtemp(path.join(home,'remembered-standalone-'));
 assert.equal((await route('location',{version:1})).status,200);
 const nativeCalls=picks;
 assert.equal((await catalog()).defaultSetting?.enabled,false);
 const input=await firstFileRequest('remembered-standalone',standaloneHeadingRequest);
 proposalReplies.push(JSON.stringify({version:2,route:'ask',reason:'Do you want a file?'}));
 responses.push({action:'CREATE',path:'index.html',text:'<h1>Hello World</h1>'},{action:'FINAL',summary:'Created the page.'});
 const result=await firstFileSnapshot(input);
 assert.equal(result.routeResult?.status,'admitted',JSON.stringify({route:result.routeResult?.status,answer:result.assistant?.content}));
 const deadline=Date.now()+45_000;
 let state=await coding.listStatus();
 while(state.activeTaskId&&Date.now()<deadline){await new Promise(r=>setTimeout(r,40));state=await coding.listStatus();}
 const task=state.tasks.find(t=>t.id===result.routeResult?.task?.id);
 assert.equal(task?.status,'review_ready');assert.equal(task.savedVersion,undefined);
 const project=state.projects.find(p=>p.id===task.projectId)!;
 assert.equal(path.dirname(project.realPath),path.join(selection,'zeroOS Workspaces'));
 await assert.rejects(fs.stat(path.join(project.realPath,'index.html')),{code:'ENOENT'});
 assert.equal(picks,nativeCalls);assert.equal((await catalog()).defaultSetting?.enabled,false);
});

test('standalone in an ambiguous, conditional, quoted or prose request preserves clarification',async()=>{
 await fixture();const tasksBefore=(await coding.listStatus()).tasks.length;
 const questions=['What is a standalone index.html?', 'Create a standalone guide to making websites.',
  'If we later approve the example, create a standalone index.html.', '“Create a standalone index.html” is sample text.',
  'Create a standalone file.', 'Create a standalone index.html if we decide to publish.',
  'Create a standalone index.html with a heading only if I approve it later.',
  'Build a standalone website for my bakery, but do not start yet.',
  'Create a standalone index.html with one heading that says Hello World only after my approval.',
  'Create a standalone index.html with a heading.\rOnly proceed if I approve.',
  'Build a standalone website for my bakery.\u2028But do not start yet.'];
 for(const remember of [false,true]){
  if(remember){
   selection=await fs.mkdtemp(path.join(home,'held-standalone-'));
   assert.equal((await route('location',{version:1})).status,200);
  }
  const before=await permissions.readManagedArea(),nativeCalls=picks;
  for(const [index,text] of questions.entries()){
   const input=await firstFileRequest('standalone-non-build-'+remember+'-'+index,text);
   proposalReplies.push(JSON.stringify({version:2,route:'ask',reason:'Could you clarify?'}));
   const reply=await firstFileSnapshot(input);
   assert.equal(reply.routeResult,undefined);assert.equal(reply.assistant?.content,'Could you clarify?');
  }
  assert.equal((await coding.listStatus()).tasks.length,tasksBefore);
  assert.equal((await permissions.readManagedArea()).peRevision,before.peRevision);
  assert.equal(picks,nativeCalls);
 }
});

test('a request for prose about websites keeps the router clarification without allocating files',async()=>{
 await fixture();
 const current=await firstFileRequest('prose','Write a guide to making websites');
 proposalReplies.push(JSON.stringify({version:2,route:'ask',reason:'What should the guide cover?'}));
 const result=await firstFileSnapshot(current);
 assert.equal(result.routeResult,undefined);assert.equal(result.assistant?.content,'What should the guide cover?');
 assert.equal((await permissions.readManagedArea()).area,null);
});
test('a later workspace write waits until the selected folder decision is published',async t=>{
 await fixture();
 const current=await firstFileRequest('late-race');
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Create the file'}));
 assert.equal((await sendFirstFile(current)).status,'needs-area-consent');
 selection=await fs.mkdtemp(path.join(home,'late-parent-'));
 const rename=fs.rename;
 let pendingWrite:Promise<void>|undefined,changed=false,sawRace=false;
 t.mock.method(fs,'rename',async(src:Parameters<typeof rename>[0],dest:Parameters<typeof rename>[1])=>{
  if(!pendingWrite&&String(dest).endsWith('/permissions/store.json')){
   const workspaceWrite=conversations.mutateWorkspace('user',workspace=>{changed=true;return {currentId:workspace.currentId,
    conversations:workspace.conversations.map(row=>row.id===current.conversationId?{...row,title:'Changed during selection'}:row)};});
   pendingWrite=workspaceWrite.then(()=>{});
   // The queued mutation starts immediately on the old implementation. On the corrected
   // owner queue it cannot cross this PE publication until this callback returns.
   await Promise.race([pendingWrite,new Promise<void>(done=>setTimeout(done,250))]);
   sawRace=true;assert.equal(changed,false,'a different workspace revision crossed folder publication');
  }
  return rename(src,dest);
 });
 const chosen=await route('location',{...current,source:'pick',remember:false});
 await pendingWrite;
 assert.ok(sawRace&&changed);assert.equal(chosen.status,200,JSON.stringify(chosen.body));
 assert.equal((await workspace('zer0')).conversations.find(row=>row.id===current.conversationId)?.title,'Changed during selection');
});
test('cancelled first-file selection and a newer chat revision grant no folder',async()=>{
 await fixture();
 const current=await firstFileRequest('donotgrant');
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Write the requested file'}));
 assert.equal((await sendFirstFile(current)).status,'needs-area-consent');
 const choice={...current,source:'pick',remember:true};
 selection=null;
 assert.deepEqual((await route('location',choice)).body.data,{cancelled:true});
 const before=await permissions.readManagedArea();assert.equal(before.area,null);
 selection=await fs.mkdtemp(path.join(home,'stale-parent-'));
 beforePick=async()=>{await chat('zer0','newer-selection');};
 try{assert.equal((await route('location',choice)).status,409);}finally{beforePick=undefined;}
 assert.equal((await permissions.readManagedArea()).peRevision,before.peRevision);
 await assert.rejects(fs.stat(path.join(selection,'zeroOS Workspaces')),{code:'ENOENT'});
});

test('first-file collision keeps existing data and permissions and accepts a fresh native location on the same turn',async()=>{
 const {root}=await fixture();const first=await firstFileRequest('occupied-first');
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Write the requested file'}));
 assert.equal((await sendFirstFile(first)).status,'needs-area-consent');
 selection=await fs.mkdtemp(path.join(home,'occupied-first-'));
 const occupied=path.join(selection,'zeroOS Workspaces');await fs.mkdir(occupied);await fs.writeFile(path.join(occupied,'existing.txt'),'original');
 const before=await permissions.readManagedArea(),choice={...first,source:'pick',remember:false};
 // End only this synthetic request as the permission owner finishes inspecting the occupied directory.
 const read=fs.readdir.bind(fs);let ended=false;
 const intercept=mock.method(fs,'readdir',async(...args:Parameters<typeof fs.readdir>)=>{
  const result=await read(...args);if(args[0]===occupied)ended=true;return result;
 });
 try{
  const expired=await route('location',choice,{check:()=>{if(ended)throw Error('caller ended before collision delivery');}});
  assert.equal(ended,true);assert.equal(expired.status,409);assert.equal(expired.body.error.code,undefined);
 }finally{intercept.mock.restore();}
 const rejection=await route('location',choice);
 assert.equal(rejection.status,409);assert.equal(rejection.body.error.code,'ZEROOS-MANAGED-AREA-COLLISION');
 assert.equal(JSON.stringify(rejection.body).includes(root),false);assert.equal(JSON.stringify(rejection.body).includes(selection),false);
 assert.equal(await fs.readFile(path.join(occupied,'existing.txt'),'utf8'),'original');assert.deepEqual(await fs.readdir(occupied),['existing.txt']);
 assert.equal((await permissions.readManagedArea()).peRevision,before.peRevision);
 selection=await fs.mkdtemp(path.join(home,'fresh-first-'));assert.equal((await route('location',choice)).status,200);
 assert.equal((await permissions.readManagedArea()).area,null);
});

test('the server picks the default and allocates separate folders without a second picker', {timeout:120_000},async()=>{
 const parent=path.join(home,'picked-default');
 await fs.mkdir(parent);selection=parent;
 const chosen=await route('location',{version:1});
 assert.equal(chosen.status,200,JSON.stringify(chosen.body));
 assert.deepEqual(chosen.body.data,{cancelled:false,name:'picked-default'});
 const read=await route('location',{}, {method:'GET'});
 assert.deepEqual(read.body.data,{name:'picked-default'});
 const before=picks;
 const projects=[];
 for(const id of ['default-chat-a','default-chat-b']){
  const row=await chat('zer0',id);
  const bound=await route('default',request(row.conversationId,row.revision,id+'-bind'));
  assert.equal(bound.status,200,JSON.stringify(bound.body));
  assert.equal(bound.body.data.available,true);
  const ref=(await workspace('zer0')).conversations.find(chat=>chat.id===row.conversationId)?.codingProjectRef;
  assert.ok(ref);
  const project=(await coding.listStatus()).projects.find(project=>project.id===ref.codingProjectId);
  assert.ok(project);
  assert.equal(path.dirname(project.realPath),path.join(parent,'zeroOS Workspaces'));
  assert.deepEqual(project.allowedRoots,['app','index.html']);
  projects.push(project.id);
 }
 assert.notEqual(projects[0],projects[1]);
 assert.equal(picks,before);
});

test('header chooser distinguishes a plain folder, timeout, cancellation and refusal without changing access',async()=>{
 await fixture();
 const row=await chat('zer0','header-feedback');
 const body=request(row.conversationId,row.revision,'header-selection');
 const before=await permissions.scopedAccessStatus(),original=await workspace('zer0');
 const plain=await fs.mkdtemp(path.join(home,'private-parent-'));
 const run=async(stdout:string)=>{
  nativePicker=chooser.createStorageFolderChooser(async()=>({stdout}),'darwin','zer0');
  try{return await route('choose',body);}
  finally{nativePicker=undefined;}
 };
 const cancel=await run('__ZEROOS_CANCELLED__\n');
 assert.deepEqual(cancel.body.data,{cancelled:true});
 const timeout=await run('__ZEROOS_PICKER_TIMED_OUT__\n');
 const missing=await run(plain+'\n');
 const gone=await run(path.join(plain,'missing')+'\n');
 for(const result of [timeout,missing,gone]){
  assert.equal(result.status,409);
  assert.doesNotMatch(JSON.stringify(result.body),/private-parent|\.git|ENOENT|tmp\//);
 }
 assert.deepEqual(await permissions.scopedAccessStatus(),before);
 assert.deepEqual(await workspace('zer0'),original);
 assert.match(timeout.body.error.message,/timed out.*Choose folder/);
 assert.match(missing.body.error.message,/Git project.*new files.*chat/i);
 assert.doesNotMatch(gone.body.error.message,/timed out|Git project/);
});

test('only a confirmed native picker timeout returns a timeout outcome before any default changes',async()=>{
 const {root}=await fixture();
 const store=path.join(root,'permissions','store.json');
 const before=await fs.readFile(store);
 const exec=promisify(execFile);
 type Runner=NonNullable<Parameters<typeof chooser.createStorageFolderChooser>[0]>;
 const run=async(runner:Runner)=>{
  nativePicker=chooser.createStorageFolderChooser(runner,'darwin','zer0');
  try{return await route('location',{version:1});}
  finally{nativePicker=undefined;}
 };
 const timeout={status:200,body:{ok:true,data:{cancelled:true,reason:'timeout'}}};
 assert.deepEqual(await run((_file,_args,options)=>{
  assert.equal(options.timeout,120_000);
  return exec('/bin/sleep',['1'],{...options,timeout:20});
 }),timeout);
 assert.deepEqual(await run(async(_file,args)=>{
  assert.match(args[1],/on error number -1712\nreturn "__ZEROOS_PICKER_TIMED_OUT__"/);
  return {stdout:'__ZEROOS_PICKER_TIMED_OUT__\n'};
 }),timeout);
 assert.equal((await run((_file,_args,options)=>exec(process.execPath,['-e','process.kill(process.pid,"SIGTERM")'],options))).status,409);
 assert.equal((await run((_file,_args,options)=>exec(process.execPath,['-e','process.stdout.write("x".repeat(9000))'],options))).status,409);
 assert.equal((await run(async()=>({stdout:path.join(home,'missing-selection')+'\n'}))).status,409);
 assert.deepEqual(await fs.readFile(store),before);
});

test('a changed chat revision during the chooser does not grant the selected project',async()=>{
 selection=await repo('raced-working-folder');
 const canonical=await chat('zer0','raced-chat');
 const before=await permissions.scopedAccessStatus();
 beforePick=async()=>{await chat('zer0','another-chat-during-pick');};
 try{
  assert.equal((await route('choose',request(canonical.conversationId,canonical.revision,'raced-selection'))).status,409);
  assert.deepEqual(await permissions.scopedAccessStatus(),before);
 }finally{beforePick=undefined;}
});

test('the ZER0 origin cannot grant an existing folder through a legacy HTTP path',async()=>{
 const before=await permissions.scopedAccessStatus();
 for(const [endpoint,body] of [
  ['/coding/scoped-access',{op:'allow'}],
  ['/coding/projects/enroll',{path:home}],
  ['/coding/projects/register',{path:home}],
  ['/coding/managed-area',{op:'allow'}],
 ] as const){
  const result=await route(endpoint,body);
  assert.equal(result.status,403,endpoint);
  assert.equal(result.body.error.message,'Choose a working folder in ZER0.');
 }
 assert.equal((await route('/coding/scoped-access',{}, {method:'GET'})).status,200);
 assert.deepEqual(await permissions.scopedAccessStatus(),before);
});

test('the picker refuses Git configuration redirects and helper options before enrollment',async()=>{
 const row=await chat('zer0','preflight-config');
 const input=request(row.conversationId,row.revision,'preflight-picker');
 const selected=await repo('picked-with-custom-config');
 selection=selected;
 const config=path.join(selected,'.git','config');
 const original=await fs.readFile(config,'utf8');
 const before=await permissions.scopedAccessStatus();
 for(const custom of [
  '[filter "external"]\n clean = false\n',
  '[diff "document"]\n textconv = false\n',
  '[diff "document"]\n command = false\n',
  '[merge "document"]\n driver = false\n',
  '[include]\n path = fixture-missing\n',
  '[includeIf "gitdir:never/"]\n path = fixture-missing\n',
 ]){
  await fs.writeFile(config,original+'\n'+custom);
  assert.equal((await route('choose',input)).status,409);
  assert.deepEqual(await permissions.scopedAccessStatus(),before);
 }
 await fs.writeFile(config,original);
 const alternate=path.join(selected,'.git','objects','info','alternates');
 await fs.writeFile(alternate,'fixture-missing\n');
 assert.equal((await route('choose',input)).status,409);
 assert.deepEqual(await permissions.scopedAccessStatus(),before);
 await fs.unlink(alternate);
 assert.equal((await route('choose',input)).status,200);
});

test('a rejected dirty or detached picker selection leaves no location or project binding',async()=>{
 await fixture();
 const selected=await repo('dirty-picker-repository');
 selection=selected;
 const row=await chat('zer0','dirty-picker-chat');
 const before=await permissions.scopedAccessStatus();
 const projects=(await coding.listStatus()).projects;
 await fs.writeFile(path.join(selected,'index.html'),'<p>Locally edited</p>');
 assert.equal((await route('choose',request(row.conversationId,row.revision,'dirty-picker'))).status,409);
 assert.deepEqual(await permissions.scopedAccessStatus(),before);
 await git(selected,'restore','index.html');
 await git(selected,'checkout','--detach');
 assert.equal((await route('choose',request(row.conversationId,row.revision,'detached-picker'))).status,409);
 assert.deepEqual(await permissions.scopedAccessStatus(),before);
 assert.deepEqual((await coding.listStatus()).projects,projects);
});

test('late picker refusal retires its own grant and keeps existing overlapping authority',async()=>{
 const {root}=await fixture();
 const parent=path.join(home,'picker-shared-scope');
 await fs.mkdir(parent);
 const selected=await repo('picker-late-repo');
 const underScope=path.join(parent,'selected');
 await fs.rename(selected,underScope);
 const initial=await permissions.scopedAccessStatus();
 await permissions.mutateScopedLocation({version:1,op:'allow',path:parent,kind:'recursive-parent',confirm:true,operationId:'existing-picker-scope',expectedPeRevision:initial.peRevision});
 const storeFile=path.join(root,'permissions','store.json');
 const before=await permissions.scopedAccessStatus();
 const projects=(await coding.listStatus()).projects;
 for(const candidate of [underScope,await repo('picker-late-new-scope')]){
  selection=candidate;
  const row=await chat('zer0','late-'+path.basename(candidate));
  let denied=false;
  const result=await route('choose',request(row.conversationId,row.revision,'refuse-'+path.basename(candidate)),{check:()=>{
   const pe=permissions.parsePermissionStore(JSON.parse(readFileSync(storeFile,'utf8')));
   if(pe.scopedBindings?.some(binding=>binding.repository.path===candidate)){
    denied=true;
    throw Error('Fixture caller changed before publication.');
   }
  }});
  assert.equal(result.status,409);
  assert.ok(denied,'fixture reached the late grant frontier');
  const after=await permissions.scopedAccessStatus();
  assert.deepEqual(after.locations,before.locations);
  assert.deepEqual(after.bindings,before.bindings);
  assert.deepEqual((await coding.listStatus()).projects,projects);
 }
});

test('working folder rechecks local config before using an existing selected project',async()=>{
 await fixture();
 const selected=await repo('picker-recheck-repo');
 selection=selected;
 const row=await chat('zer0','picker-recheck-chat');
 assert.equal((await route('choose',request(row.conversationId,row.revision,'picker-recheck'))).status,200);
 const project=(await coding.listStatus()).projects.find(project=>project.realPath===selected);
 assert.ok(project);
 assert.equal(await coding.withWorkingFolderAuthority(project,()=>{},async()=>true),true);
 const config=path.join(selected,'.git','config');
 await fs.appendFile(config,'\n[merge "later"]\n driver = false\n');
 await assert.rejects(coding.withWorkingFolderAuthority(project,()=>{},async()=>true),/custom configuration helpers/);
});

test('int-b69190 P1-N1: a Build task start re-runs the picked folder config check before any task git',async()=>{
 await fixture();
 const selected=await repo('task-start-recheck-repo');
 selection=selected;
 const row=await chat('zer0','task-start-recheck-chat');
 assert.equal((await route('choose',request(row.conversationId,row.revision,'task-start-recheck'))).status,200);
 const project=(await coding.listStatus()).projects.find(project=>project.realPath===selected);
 assert.ok(project);assert.equal(project.version,2);
 const before=(await coding.listStatus()).tasks.length;
 await fs.appendFile(path.join(selected,'.git','config'),'\n[filter "late"]\n clean = false\n');
 await assert.rejects(coding.createCodingBuildTask({projectId:project.id,prompt:'Build after a late filter'}),/custom configuration helpers/);
 assert.equal((await coding.listStatus()).tasks.length,before,'no task is created');
});

test('picker rollback restores the exact earlier revoked-location tenure',async()=>{
 const {root}=await fixture();
 selection=await repo('picker-old-revocation');
 const beforeAllow=await permissions.scopedAccessStatus();
 const granted=await permissions.mutateScopedLocation({version:1,op:'allow',path:selection,kind:'exact-project',confirm:true,operationId:'former-tenure',expectedPeRevision:beforeAllow.peRevision});
 const allowed=await permissions.scopedAccessStatus();
 const revoked=await permissions.mutateScopedLocation({version:1,op:'revoke',locationId:granted.id,expectedPeRevision:allowed.peRevision});
 const row=await chat('zer0','picker-old-revocation-chat');
 const result=await route('choose',request(row.conversationId,row.revision,'picker-old-revocation-selection'),{check:()=>{
  const store=permissions.parsePermissionStore(JSON.parse(readFileSync(path.join(root,'permissions','store.json'),'utf8')));
  if(store.scopedBindings?.length)throw Error('Fixture caller changed before publication.');
 }});
 assert.equal(result.status,409);
 const after=await permissions.scopedAccessStatus();
 assert.deepEqual(after.locations,[revoked]);
 assert.deepEqual(after.bindings,[]);
});

test('caller loss after the exact chat binding commits preserves its authority',async()=>{
 await fixture();
 selection=await repo('picker-committed-repo');
 const row=await chat('zer0','picker-committed-chat');
 const file=await conversations.workspacePath('user');
 const result=await route('choose',request(row.conversationId,row.revision,'picker-committed-selection'),{check:()=>{
  const stored=JSON.parse(readFileSync(file,'utf8')) as import('./conversations.js').ConversationWorkspace;
  if(stored.conversations.find(chat=>chat.id===row.conversationId)?.codingProjectRef)throw Error('Fixture caller changed after publication.');
 }});
 assert.equal(result.status,409);
 const bound=(await workspace('zer0')).conversations.find(chat=>chat.id===row.conversationId)?.codingProjectRef;
 assert.ok(bound);
 assert.equal((await permissions.authorize('coding.task.create',bound.codingProjectId)).allowed,true);
 assert.ok((await coding.listStatus()).projects.some(project=>project.id===bound.codingProjectId));
});

test('a pre-rename caller disconnect rolls back and leaves the next picker usable',async()=>{
 const {root}=await fixture();
 selection=await repo('picker-before-rename');
 const row=await chat('zer0','picker-before-rename-chat');
 const before=await permissions.scopedAccessStatus();
 let stoppedBeforeRename=false;
 const result=await route('choose',request(row.conversationId,row.revision,'picker-before-rename-drop'),{check:()=>{
  const store=permissions.parsePermissionStore(JSON.parse(readFileSync(path.join(root,'permissions','store.json'),'utf8')));
  if(store.scopedBindings?.length&&readdirSync(path.join(root,'coding')).some(file=>file.startsWith('store.json.tmp-'))){
   stoppedBeforeRename=true;
   throw Error('Fixture caller disconnected before Coding project rename.');
  }
 }});
 assert.equal(result.status,409);
 assert.ok(stoppedBeforeRename);
 const after=await permissions.scopedAccessStatus();
 assert.deepEqual(after.locations,before.locations);
 assert.deepEqual(after.bindings,before.bindings);
 selection=await repo('picker-after-disconnect');
 assert.equal((await route('choose',request(row.conversationId,row.revision,'picker-after-disconnect'))).status,200);
});

test('session folder never saves a fresh page whose duplicated script path survives both retries',async t=>{
 await fixture();
 const request=await firstFileRequest('bad-script','Build a simple HTML page in app/index.html with a button.');
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Build the requested page'}));
 const waiting=await sendFirstFile(request);
 assert.equal(waiting.status,'needs-area-consent',JSON.stringify(waiting));
 const previous=selection;
 t.after(()=>{selection=previous;});
 selection=await fs.mkdtemp(path.join(home,'bad-script-parent-'));
 const accepted=await route('location',{...request,source:'pick',remember:false});
 assert.equal(accepted.status,200,JSON.stringify(accepted.body));
 const html='<button>Bloom</button><script src="app/script.js"></script>';
 responses.push({action:'PLAN',items:[{text:'Write the page'},{text:'Check the page'},{text:'Finish'}]},
  {action:'CREATE',path:'app/index.html',text:html},
  {action:'CREATE',path:'app/script.js',text:'document.title = "Clover";'},
  ...Array.from({length:3},()=>({action:'FINAL',summary:'Still incorrect'})));
 const run=await sendFirstFile(request);assert.equal(run.status,'admitted',JSON.stringify(run));
 const until=Date.now()+60_000;
 while(Date.now()<until&&(await coding.listStatus()).activeTaskId)await new Promise(r=>setTimeout(r,40));
 const state=await coding.listStatus(),task=state.tasks.find(t=>t.id===run.task!.id)!;
 const project=state.projects.find(p=>p.id===task.projectId)!;
 assert.equal(task.status,'failed',JSON.stringify(task.build?.steps));
 assert.deepEqual(task.build?.steps.filter(s=>s.action==='FINAL').map(s=>s.outcome),['refused','refused','refused']);
 assert.ok(task.evidence.some(e=>!e.ok&&e.label==='HTML script path · app/index.html'));
 assert.equal(task.savedVersion,undefined);
 assert.equal(await git(project.realPath,'rev-parse','HEAD'),project.buildCreated?.initialCommit);
 assert.deepEqual(await fs.readdir(path.join(project.realPath,'app')),['README.md']);
 assert.equal(await fs.readFile(path.join(task.worktreePath!,'app/index.html'),'utf8'),html);
});
