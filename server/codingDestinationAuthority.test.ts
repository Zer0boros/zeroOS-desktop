import assert from 'node:assert/strict';
import {after,mock,test} from 'node:test';
import type {RouteHandler,RouteContext} from './routes/types.js';

const macPicker=await import('./storageFolderChooser.js');
let selectedParent:string|null=null,picks=0;
let whilePicking:(()=>void)|undefined;
mock.module(new URL('./storageFolderChooser.ts',import.meta.url).href,{namedExports:{...macPicker,browseZER0Folder:async()=>{
 picks++;
 whilePicking?.();
 return selectedParent?{cancelled:false,path:selectedParent}:{cancelled:true};
}}});
const {fixture,coding,permissions,home,fs,path,proposalReplies}=await import('./codingBuild.fixture.js');
const {sourceBuild}=await import('./seedScenario.fixture.js');
const {handle:codingRoute}=await import('./routes/coding.js');
const {handle:conversationRoute}=await import('./routes/conversations.js');
const c=await import('./conversations.js');
const {withConversationSection}=await import('./conversationSection.js');
const {proposeSaveCodingElsewhere}=await import('./conversationCodingAdapter.js');

after(async()=>{await coding.prepareForShutdown();await c.flushConversationWrites();await fs.rm(home,{recursive:true,force:true});});
const zer0='http://127.0.0.1:8090',legacy='http://127.0.0.1:8080';
async function post(handler:RouteHandler,route:string,body:object,origin=zer0,check?:()=>void){
 let response:{status:number;value:any}|undefined;
 const handled=await handler({
  req:{method:'POST',headers:{origin}},res:{destroyed:false},url:new URL(route,'http://127.0.0.1:8787'),
  readJson:async()=>body,checkUploadAdmission:check,sendJson:(_res:unknown,status:number,value:unknown)=>{response={status,value};},
 } as unknown as RouteContext);
 assert.ok(handled&&response);
 return response;
}
async function disabledDestination(dst:string,project:string){
 assert.deepEqual(await fs.readdir(dst),[]);
 assert.equal((await permissions.status()).grants.some(g=>g.path===path.join(dst,project)),false);
 assert.equal((await coding.listStatus()).projects.some(p=>p.realPath===path.join(dst,project)),false);
}
async function unboundTurn(){
 let w=(await c.loadWorkspace('user')).workspace;
 const row=await c.createConversation({version:1,operationId:'unbound-destination',access:'user',expectedRevision:w.revision,experience:'zer0',projectId:null});
 w=(await c.loadWorkspace('user')).workspace;
 const rows=structuredClone(w.conversations);
 rows.find(x=>x.id===row.conversationId)!.messages.push({id:'first-message',role:'user',content:'Build a little website',createdAt:Date.now()});
 w=await c.saveWorkspace('user',rows,row.conversationId,w.revision);
 return {version:2,access:'user',conversationId:row.conversationId,userMessageId:'first-message',requestId:'pending-folder',expectedRevision:w.revision};
}

test('ZER0 Build and live proposal refuse renderer-selected folders, while legacy direct Build keeps its existing owner',async()=>{
 await fixture();
 const target=await fs.mkdtemp(path.join(home,'untrusted-destination-'));
 const build={confirm:true,destination:target,name:'raw-build'};
 assert.equal((await post(codingRoute,'/coding/projects/build',build)).status,403);
 await disabledDestination(target,build.name);

 const input=await unboundTurn();
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Scripted source fixture'}));
 const proposal=await post(conversationRoute,'/conversations/route',input);
 assert.equal(proposal.status,200,JSON.stringify(proposal.value));
 assert.equal(proposal.value.request.routeResult.status,'needs-area-consent');
 const choice={...input,confirm:true,destination:target,name:'raw-turn'};
 for(const origin of [zer0,legacy]){
  const refused=await post(conversationRoute,'/conversations/coding-project',choice,origin);
  assert.equal(refused.status,409,JSON.stringify(refused.value));
  assert.match(refused.value.error.message,/Choose a working folder/);
 }
 assert.equal(picks,0);
 await disabledDestination(target,choice.name);
 const legacyBuild=await post(codingRoute,'/coding/projects/build',{...build,name:'legacy-build'},legacy);
 assert.equal(legacyBuild.status,201,JSON.stringify(legacyBuild.value));
 assert.ok((await permissions.status()).grants.some(g=>g.path===path.join(target,'legacy-build')));
});

test('Save a copy uses only the exact picked directory, and refusal or cancellation leaves no grant',async()=>{
 await fixture();
 const initial=await sourceBuild('review_ready','save-destination-authority');
 const target=await fs.mkdtemp(path.join(home,'untrusted-seed-')),owner=await fs.mkdtemp(path.join(home,'authoritative-seed-'));
 const proposal=()=>proposeSaveCodingElsewhere('user',initial.chatId,initial.task.id);
 const request=async(name:string)=>({version:2,access:'user',conversationId:initial.chatId,name,...await proposal()});
 const control=()=>withConversationSection('zer0',async()=>(await c.loadWorkspace('user')).workspace);
 const before=await control(),pickCount=picks;
 selectedParent=owner;
 const forged={...(await request('forged-copy')),version:1,destination:target};
 const rejected=await post(codingRoute,'/coding/save-elsewhere',forged);
 assert.equal(rejected.status,409,JSON.stringify(rejected.value));
 assert.match(rejected.value.error.message,/Save elsewhere/);
 assert.equal((await post(codingRoute,'/coding/save-elsewhere',forged,legacy)).status,403);
 assert.equal(picks,pickCount);
 await disabledDestination(target,'forged-copy');

 selectedParent=null;
 const cancelled=await post(codingRoute,'/coding/save-elsewhere',await request('cancelled-copy'));
 assert.equal(cancelled.status,200,JSON.stringify(cancelled.value));
 assert.deepEqual(cancelled.value.data,{cancelled:true});
 assert.deepEqual(await control(),before);
 await disabledDestination(owner,'cancelled-copy');

 selectedParent=owner;
 let current=true;
 whilePicking=()=>{current=false;};
 try{
  const denied=await post(codingRoute,'/coding/save-elsewhere',await request('stale-copy'),zer0,()=>{if(!current)throw Error('Caller changed.');});
  assert.equal(denied.status,409);
  assert.deepEqual(await control(),before);
  await disabledDestination(owner,'stale-copy');
 }finally{whilePicking=undefined;}

 const native=await request('picked-copy'),saved=await post(codingRoute,'/coding/save-elsewhere',native);
 assert.equal(saved.status,200,JSON.stringify(saved.value));
 const project=(await coding.listStatus()).projects.find(p=>p.id===saved.value.data.codingProjectId)!;
 assert.equal(project.realPath,path.join(owner,'picked-copy'));
 assert.ok((await permissions.authorize('coding.task.create',project.id)).allowed);
 assert.deepEqual(await fs.readdir(target),[]);
 assert.doesNotMatch(JSON.stringify(saved.value),/authoritative-seed|untrusted-seed/);
 const picked=picks;
 assert.equal((await post(codingRoute,'/coding/save-elsewhere',native)).value.data.taskId,saved.value.data.taskId);
 assert.equal(picks,picked,'a replay reads the existing receipt without reopening the native picker');
});
