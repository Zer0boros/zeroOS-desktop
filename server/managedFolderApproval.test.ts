import assert from 'node:assert/strict';import {test,after} from 'node:test';
import {coding,permissions,fixture,fs,path,home} from './codingBuild.fixture.js';
const c=await import('./conversations.js'),route=await import('./routes/conversations.js');
let n=0;
async function setup(){const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'r44-folder-'));const area=(await coding.managedAreaControl({version:1,op:'allow',operationId:'area'+(++n),expectedPeRevision:0,parent:{path:parent}})).area;
 let w=(await c.loadWorkspace('user')).workspace;const created=await c.createConversation({version:1,operationId:'chat'+(++n),access:'user',expectedRevision:w.revision,experience:'zer0',projectId:null});w=(await c.loadWorkspace('user')).workspace;const rows=structuredClone(w.conversations);rows.find(x=>x.id===created.conversationId)!.messages.push({id:'user',role:'user',content:'Build a clock',createdAt:Date.now()});w=await c.saveWorkspace('user',rows,created.conversationId,w.revision);
 const input={access:'user' as const,conversationId:created.conversationId,userMessageId:'user',requestId:'request'+n,expectedRevision:w.revision};
 let project!:import('./codingAgent.js').CodingProject;await coding.allocateManagedLocation({area,access:'user',conversationId:created.conversationId},async p=>{project=p;return c.associateConversationCodingProject(input,p.id);});await permissions.revokeProject(project.id);return {...f,parent,area,project,conversationId:created.conversationId};}
async function request(id:string,body?:object,section:'zer0'|'zeroos'='zer0'){let status=0,data:any;await route.handle({req:{method:body?'POST':'GET'},res:{},url:new URL('http://fixture/conversations/coding-project/approval?access=user&conversationId='+id+'&experience='+section),readJson:async()=>body,sendJson:(_r:unknown,s:number,v:any)=>{status=s;data=v;}} as unknown as import('./routes/types.js').RouteContext);return {status,data};}
const post=(view:any)=>({...view,access:'user',confirm:true});
after(async()=>{await coding.prepareForShutdown();await c.flushConversationWrites();console.log('RETAINED_MANAGED_FOLDER_HOME='+home);});
test('Coding folder approval stays outside ordinary Chat for both reads and writes',async()=>{
 const f=await setup();
 const read=await request(f.conversationId);
 assert.equal(read.status,200);
 for(const body of [undefined,post(read.data.data)]){
  const refused=await request(f.conversationId,body,'zeroos');
  assert.equal(refused.status,400);
  assert.equal(refused.data.error.message,'Conversation belongs to another section.');
  assert.equal(refused.data.data,undefined);
 }
 assert.equal((await permissions.authorize('coding.task.create',f.project.id)).allowed,false);
});
for(const fault of ['cancel','stale-pe','changed-folder','changed-parent','wrong-allocation','scope','conversation-change','concurrent-revoke'] as const)test('folder consent refuses '+fault+' without regrant',async()=>{
 const f=await setup(),read=await request(f.conversationId);assert.equal(read.status,200,JSON.stringify(read));const view=read.data.data;
 if(fault==='cancel'){assert.equal((await permissions.authorize('coding.task.create',f.project.id)).allowed,false);return;}
 if(fault==='stale-pe'||fault==='concurrent-revoke'){const action=permissions.revokeProject(f.project.id);if(fault==='stale-pe')await action;const result=await request(f.conversationId,post(view));await action;assert.notEqual(result.status,200);}
 else{
  if(fault==='changed-folder'){await fs.rename(f.project.realPath,f.project.realPath+'-kept');await fs.mkdir(f.project.realPath);}
  if(fault==='changed-parent'){await fs.rename(f.area.path,f.area.path+'-kept');await fs.symlink(f.area.path+'-kept',f.area.path);}
  if(fault==='wrong-allocation')view.folder.codingProjectId='other';
  if(fault==='scope')view.folder.allowedRoots=['.'];
  if(fault==='conversation-change'){const w=(await c.loadWorkspace('user')).workspace;await c.saveWorkspace('user',w.conversations,f.conversationId,w.revision);}
  assert.notEqual((await request(f.conversationId,post(view))).status,200);
 }
 assert.equal((await permissions.authorize('coding.task.create',f.project.id)).allowed,false);
});
test('folder consent duplicate refuses; GET reconciles; task, folder and conversation bytes unchanged',async()=>{
 const f=await setup(),view=(await request(f.conversationId)).data.data;const files=['coding/store.json','conversations/user.json'],before=await Promise.all(files.map(file=>fs.readFile(path.join(f.root,file))));
 assert.equal((await request(f.conversationId,post(view))).status,200);assert.notEqual((await request(f.conversationId,post(view))).status,200);assert.equal((await request(f.conversationId)).data.data.folder.authorized,true);
 for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(path.join(f.root,files[i])),before[i]);
 assert.equal((await coding.listStatus()).tasks.length,0);
});
test('registered never-granted partial provisioning remains eligible; revoked grants cannot use it',async()=>{
 const f=await setup(),file=path.join(f.root,'permissions/store.json'),pe=JSON.parse(await fs.readFile(file,'utf8'));pe.grants=pe.grants.filter((g:any)=>g.projectId!==f.project.id);await fs.writeFile(file,JSON.stringify(pe));
 assert.equal((await coding.allocateManagedLocation({area:f.area,access:'user',conversationId:f.conversationId},async p=>p)).id,f.project.id);assert.equal((await permissions.authorize('coding.task.create',f.project.id)).allowed,true);
 await permissions.revokeProject(f.project.id);await assert.rejects(coding.allocateManagedLocation({area:f.area,access:'user',conversationId:f.conversationId},async p=>p),/revoked/);
});
