import test from 'node:test';
import assert from 'node:assert/strict';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {partitionFixture} from './contentPartition.fixture.js';
import {resolveContentPartition,type ContentScope} from './contentPartition.js';
import {dispatchRoutes} from './routes/dispatch.js';
import {handle} from './routes/conversations.js';
import {CONTENT_UI_ORIGIN} from './requestGuard.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import type {RouteContext} from './routes/types.js';

async function request(scope:ContentScope,method:string,url:string,body:Record<string,unknown>={},beforeBody?:()=>void) {
 let status=0,value:Record<string,any>={};let unrelated=0;
 const native=url.startsWith('/conversations/coding-delete');
 const context={contentScope:scope,...(native?{checkUploadAdmission:scope.check}:{}),req:{method,...(native?{headers:{origin:CONTENT_UI_ORIGIN}}:{})} as IncomingMessage,res:{} as ServerResponse,url:new URL(url,'http://127.0.0.1'),sessionSecret:'fixture',
  readJson:async()=>{beforeBody?.();return body;},sendJson:(_res:ServerResponse,code:number,data:unknown)=>{status=code;value=data as Record<string,any>;},streamUpload:async()=>{throw Error('Upload supplier reached');}} as RouteContext;
 await dispatchRoutes(context,[async()=>{unrelated++;return false;},handle]);
 return {status,value,unrelated};
}
const create={version:1,operationId:'router',access:'user',expectedRevision:0,experience:'zeroos',projectId:null};

test('real dispatch creates, saves and reopens Personal text without Studio joins',async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
 ordinaryOperations.open('running');t.after(()=>ordinaryOperations.open('off'));
 const empty=await request(scope,'GET','/conversations?access=user');assert.equal(empty.status,200);assert.deepEqual(empty.value.data.workspace.conversations,[]);
 const made=await request(scope,'POST','/conversations/create',create);assert.equal(made.status,200);
 const read=await request(scope,'GET','/conversations?access=user'),w=read.value.data.workspace;
 assert.deepEqual(Object.keys(read.value.data).sort(),['exists','workspace'],'P6: the Personal read shape carries no host path');
 w.conversations[0].messages=[{id:'text',role:'user',content:'Personal only',createdAt:1}];
 const saved=await request(scope,'POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:w.currentId,expectedRevision:w.revision});assert.equal(saved.status,200);
 assert.deepEqual(Object.keys(saved.value.data),['workspace'],'P6: the Personal save shape carries no host path');
 const again=await request(await resolveContentPartition(f.ticket,f.binding),'GET','/conversations?access=user');assert.equal(again.value.data.workspace.conversations[0].messages[0].content,'Personal only');assert.equal(again.value.data.path,undefined);
});

test('unsupported Personal routes and fields refuse before any unrelated supplier',async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
 ordinaryOperations.open('running');t.after(()=>ordinaryOperations.open('off'));
 for(const [method,url] of [['GET','/conversations?access=admin'],['GET','/conversations?access=user&view=unsupported'],['GET','/conversations?access=user&access=user'],['GET','/conversations?access=user&experience=zer0&refresh=scheduled'],['POST','/conversations/recall/search'],['POST','/ai-runtime/chat'],['GET','/projects/unsupported'],['GET','/unknown']]) {
  const response=await request(scope,method,url);assert.equal(response.status,403,url);assert.equal(response.unrelated,0,url);
 }
 const forged=await request({...scope},'GET','/conversations?access=user');assert.equal(forged.status,403);assert.equal(forged.unrelated,0);
 const bad=await request(scope,'POST','/conversations/create',{...create,projectId:'Studio'});assert.equal(bad.status,400);
 const extra=await request(scope,'POST','/conversations/save',{access:'user',conversations:[],currentId:'',expectedRevision:0,principal:'studio'});assert.equal(extra.status,400);
 assert.deepEqual(extra.value,{ok:false,error:{message:'Personal conversation request refused.'}},'P6: a non-conflict failure body is opaque');
});

test('P6: the admin (host-local) ticket gets no content scope, so the host shape with path stays on the unscoped host route only',async t=>{
 // The host shape (data.path) is served only without a content scope (legacy host route, not driven here: it reads the
 // configured host data root). A phone can never reach it: every issuable content scope is a registered person.
 const f=await partitionFixture(t,'host-local'),admin=f.runtime.admit(f.session.token,'admin')!;t.after(()=>admin.release());
 await assert.rejects(resolveContentPartition(admin,f.binding),/provenance unavailable/,'an admin ticket cannot obtain a content scope');
});

test('disconnect during request body prevents publication',async t=>{
 const f=await partitionFixture(t),abort=new AbortController(),scope=await resolveContentPartition(f.ticket,f.binding,abort.signal);
 ordinaryOperations.open('running');t.after(()=>ordinaryOperations.open('off'));
 const response=await request(scope,'POST','/conversations/create',create,()=>abort.abort());assert.notEqual(response.status,200);
 const fresh=await request(await resolveContentPartition(f.ticket,f.binding),'GET','/conversations?access=user');assert.deepEqual(fresh.value.data.workspace.conversations,[]);
});

test('Personal failures never reveal filesystem paths from the owner',async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
 const fs=await import('node:fs/promises'),path=await import('node:path');
 await fs.mkdir(path.join(f.personal,'conversations'),{recursive:true});await fs.writeFile(path.join(f.personal,'conversations/user.json'),'not JSON');
 const result=await request(scope,'GET','/conversations?access=user');assert.equal(result.status,400);
 assert.equal(result.value.error.message,'Personal conversation request refused.');
});

test('F3 HTTP partition admission maps missing directories to a generic 403',async t=>{
 const f=await partitionFixture(t);const fs=await import('node:fs/promises');
 await fs.rename(f.personal,f.personal+'-retained');
 const {resolveContentPartitionHttp}=await import('./contentPartitionHttp.js');
 const result=await resolveContentPartitionHttp(f.ticket,f.binding);
 assert.equal(result.ok,false);
 if(result.ok)throw Error('Missing partition admitted');
 assert.equal(result.status,403);assert.equal(result.body.code,'ZEROOS-CONTENT-PARTITION');
 assert.equal(JSON.stringify(result.body).includes(f.root),false);
 assert.deepEqual(result.body,{ok:false,code:'ZEROOS-CONTENT-PARTITION',error:{message:'Content partition unavailable.'}});
});

test('F6 the named legacy Studio adapter refuses scoped content',async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
 const {handleLegacyStudio}=await import('./routes/conversations.js');let status=0;
 await handleLegacyStudio({contentScope:scope,sendJson:(_res:ServerResponse,code:number)=>{status=code;},res:{} as ServerResponse} as unknown as RouteContext);
 assert.equal(status,403);
});


test('N2 partition drift before or after ordinary preparation returns generic403 and releases leases',async t=>{
 const fs=await import('node:fs/promises');
 const sync=await import('node:fs');
 for(const when of ['acquire','prepare']){
  const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);
  ordinaryOperations.open('running');
  const acquire=ordinaryOperations.acquire.bind(ordinaryOperations);let prepared=false;
  const hook=t.mock.method(ordinaryOperations,'acquire',()=>{
   const lease=acquire();assert.ok(lease);
   if(when==='acquire')sync.renameSync(f.personal,f.personal+'-retained');
   const prepare=lease.prepare;
   lease.prepare=async()=>{prepared=true;await prepare();if(when==='prepare')await fs.rename(f.personal,f.personal+'-retained');};
   return lease;
  });
  const result=await request(scope,'POST','/conversations/create',create);
  assert.equal(result.status,403);assert.equal(result.value.code,'ZEROOS-CONTENT-PARTITION');
  assert.equal(JSON.stringify(result.value).includes(f.root),false);assert.equal(result.unrelated,0);
  assert.equal(prepared,when==='prepare');assert.equal(ordinaryOperations.hasWork(),false);
  hook.mock.restore();ordinaryOperations.open('off');
 }
});

test('N3 server composition uses only the sanitizing partition HTTP boundary',async()=>{
 const fs=await import('node:fs/promises');
 const source=await fs.readFile(new URL('./index.ts',import.meta.url),'utf8');
 assert.doesNotMatch(source,/\bresolveContentPartition\b/,'raw resolver must not bypass the HTTP boundary');
 assert.match(source,/await resolveContentPartitionHttp\(admission\.ticket,requiredIdentity,effectAbort\.signal\)/);
 assert.match(source,/if\(!resolved\.ok\)\{sendJson\(res,resolved\.status,resolved\.body\);return;\}/);
});

test('host Personal path routes lifecycle only to its admitted owner and filtered reads remain closed',async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding);ordinaryOperations.open('running');t.after(()=>ordinaryOperations.open('off'));
 const row={id:'same',title:'Own host scope',createdAt:1,updatedAt:1,messages:[]};
 assert.equal((await request(scope,'POST','/conversations/save',{access:'user',conversations:[row],currentId:'same',expectedRevision:0})).status,200);
 assert.equal((await request(scope,'POST','/conversations/archive',{access:'user',conversationId:'same',expectedRevision:1})).status,200);
 const hidden=await request(scope,'GET','/conversations?access=user&view=active');assert.equal(hidden.status,200);assert.equal(hidden.value.data.workspace.conversations.length,0);assert.equal(hidden.value.data.path,undefined);
 assert.equal((await request(scope,'GET','/conversations?access=user&view=archived')).value.data.workspace.conversations[0].title,row.title);
 assert.equal((await request(scope,'POST','/conversations/restore',{access:'user',conversationId:'same',expectedRevision:2})).status,200);
});

test('only a bound Studio Coding workspace carries its opaque continuity hint',async t=>{
 const f=await partitionFixture(t,'host-local');
 const {default:fs}=await import('node:fs/promises');
 const {default:path}=await import('node:path');
 const oldHome=process.env.HOME;
 process.env.HOME=f.top;
 t.after(()=>{if(oldHome===undefined)delete process.env.HOME;else process.env.HOME=oldHome;});
 await fs.cp(f.config,path.join(f.top,'.zeroos'),{recursive:true});
 ordinaryOperations.open('running');t.after(()=>ordinaryOperations.open('off'));
 const scope=await resolveContentPartition(f.ticket,f.binding);
 const pathCoding='/conversations?access=user&experience=zer0';
 const load=async(s:ContentScope,path=pathCoding)=>{
  const r=await request(s,'GET',path);
  assert.equal(r.status,200,JSON.stringify(r.value.error));
  assert.ok(r.value.data.workspace);
  assert.ok(!('draftScope' in r.value.data.workspace));
  return r.value.data.draftScope;
 };
 const first=await load(scope);
 assert.match(first,/^[a-f0-9]{64}$/);
 assert.equal(await load(await resolveContentPartition(f.ticket,f.binding),pathCoding+'&refresh=scheduled'),first);
 assert.equal(await load(scope,'/conversations?access=user&experience=zeroos'),undefined);
 assert.equal(await load(scope,pathCoding+'&view=deleted'),undefined);
 const made=await request(scope,'POST','/conversations/create?experience=zer0',{...create,experience:'zer0'});
 assert.equal(made.status,200,JSON.stringify(made.value.error));
 const initial=(await request(scope,'GET',pathCoding)).value.data.workspace;
 const save=await request(scope,'POST','/conversations/organize?experience=zer0',{
  version:1,operationId:'rename',op:'rename-chat',access:'user',conversationId:made.value.data.conversationId,
  expectedOrganizationRevision:initial.organization?.revision??0,expectedTitle:initial.conversations[0].title,title:'Birch',
 });
 assert.equal(save.status,200,JSON.stringify(save.value.error));
 assert.equal(save.value.data.draftScope,first,'a successful rename should not orphan unsent text');
 const second=await request(scope,'POST','/conversations/create?experience=zer0',{
  ...create,operationId:'second',expectedRevision:save.value.data.workspace.revision,experience:'zer0',
 });
 assert.equal(second.status,200,JSON.stringify(second.value.error));
 const remove={version:1,access:'user',conversationId:second.value.data.conversationId};
 const preview=await request(scope,'POST','/conversations/coding-delete/preview?experience=zer0',remove);
 assert.equal(preview.status,200,JSON.stringify(preview.value.error));
 assert.equal(preview.value.data.draftScope,undefined);
 const removed=await request(scope,'POST','/conversations/coding-delete?experience=zer0',{
  ...remove,files:'keep',operationId:'remove-second',confirmation:preview.value.data.confirmation,
 });
 assert.equal(removed.status,200,JSON.stringify(removed.value.error));
 assert.deepEqual(removed.value.data.workspace.conversations.map((c:{id:string})=>c.id),[made.value.data.conversationId]);
 assert.equal(removed.value.data.draftScope,first,'deleting a different chat should not orphan unsent text');
 const session=await f.issue(),next=f.runtime.admit(session.token)!;
 try{assert.notEqual(await load(await resolveContentPartition(next,f.binding)),first);}
 finally{next.release();}
});
