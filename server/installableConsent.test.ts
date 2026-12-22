import assert from 'node:assert/strict';
import {test,after,mock} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
const chooser=await import('./storageFolderChooser.js');
let selected:string|undefined;
mock.module(new URL('./storageFolderChooser.ts',import.meta.url).href,{namedExports:{...chooser,browseZER0Folder:async()=>
 selected?{cancelled:false,path:selected}:{cancelled:true},
}});
const {coding,permissions,fixture,fs,path,home,proposalReplies,responses}=await import('./codingBuild.fixture.js');
import type {RouteContext} from './routes/types.js';
const conversations=await import('./conversations.js');
const conversationRoutes=await import('./routes/conversations.js');
const codingRoutes=await import('./routes/coding.js');
let sequence=0;
async function request(handler:typeof codingRoutes.handle,url:string,body:object){let status=0;let result:any;await handler({req:{method:'POST',headers:{origin:url==='/conversations/coding-project'?'http://127.0.0.1:8090':'http://127.0.0.1:8080'}},res:{},url:new URL('http://fixture'+url),readJson:async()=>body,sendJson:(_r:unknown,s:number,v:unknown)=>{status=s;result=v;}} as unknown as RouteContext);return {status,result};}
async function turn(){let w=(await conversations.loadWorkspace('user')).workspace;const id=(await conversations.createConversation({version:1,operationId:'create-'+(++sequence),access:'user',expectedRevision:w.revision,experience:'zer0',projectId:null})).conversationId;w=(await conversations.loadWorkspace('user')).workspace;const message='message-'+sequence;const rows=structuredClone(w.conversations);rows.find(c=>c.id===id)!.messages.push({id:message,role:'user',content:'Build a colored hello world HTML page',createdAt:Date.now()});w=await conversations.saveWorkspace('user',rows,id,w.revision);return {version:2,access:'user',conversationId:id,userMessageId:message,requestId:'request-'+sequence,expectedRevision:w.revision};}
after(async()=>{await coding.prepareForShutdown();await conversations.flushConversationWrites();await fs.rm(home,{recursive:true,force:true});});

test('real collision is typed pre-effect; explicit alternative creates only new app-scoped project and one Build',{timeout:120_000},async t=>{
 t.after(async()=>{await coding.prepareForShutdown();});
 const f=await fixture(),peFile=path.join(f.root,'permissions/store.json');
 // A fresh qualification profile with no grants; fixture repository remains unrelated.
 await fs.writeFile(peFile,JSON.stringify({schemaVersion:1,principal:'local-owner',grants:[],savedAt:1}));
 const parent=await fs.mkdtemp(path.join(home,'occupied-')),area=path.join(parent,'zeroOS Workspaces');await fs.mkdir(area);await fs.writeFile(path.join(area,'keep.txt'),'owner content');
 const pe=await fs.readFile(peFile),code=await fs.readFile(path.join(f.root,'coding/store.json'));
 const collision=await request(codingRoutes.handle,'/coding/managed-area',{version:1,operationId:'collision',expectedPeRevision:0,op:'allow',parent:{path:parent}});
 assert.equal(collision.status,409);assert.equal(collision.result.code,'ZEROOS-MANAGED-AREA-COLLISION');
 assert.match(collision.result.error.message,/Choose|choose/);assert.equal(await fs.readFile(path.join(area,'keep.txt'),'utf8'),'owner content');assert.deepEqual(await fs.readdir(area),['keep.txt']);assert.deepEqual(await fs.readFile(peFile),pe);assert.deepEqual(await fs.readFile(path.join(f.root,'coding/store.json')),code);
 const input=await turn();proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Explicit build'}));const proposed=await request(conversationRoutes.handle,'/conversations/route',input);assert.equal(proposed.result.request.routeResult.status,'needs-area-consent');
 const destination=await fs.mkdtemp(path.join(home,'external-'));selected=destination;const approved=await request(conversationRoutes.handle,'/conversations/coding-project',{...input,confirm:true,name:'Hello'});assert.equal(approved.status,200,JSON.stringify(approved));
 const grant=JSON.parse(await fs.readFile(peFile,'utf8')).grants;assert.equal(grant.length,1);assert.equal(grant[0].path,path.join(destination,'Hello'));assert.deepEqual(grant[0].allowedRoots,['app']);assert.deepEqual(await fs.readdir(destination),['Hello']);
 responses.push({action:'CREATE',path:'app/index.html',text:'<!doctype html><p style="color:blue">Hello world</p>'},{action:'FINAL',summary:'Done'});
 const admitted=await request(conversationRoutes.handle,'/conversations/route',{...input,expectedRevision:approved.result.data.workspace.revision});assert.equal(admitted.result.request.routeResult.status,'admitted',JSON.stringify(admitted));
 // Admission returns before the owned Build settles. Use the test's existing
 // deadline, not an arbitrary poll count, and cancel waiting if the test ends.
 while(coding.codingActualOperationPending())await delay(10,undefined,{signal:t.signal});
 assert.equal((await coding.listStatus()).tasks.length,1);assert.equal((await coding.listStatus()).tasks[0].status,'review_ready');
});

test('existing child, blocked path and data-root overlap refuse without new grants or adoption',async()=>{
 const f=await fixture(),peFile=path.join(f.root,'permissions/store.json'),before=await fs.readFile(peFile);const parent=await fs.mkdtemp(path.join(home,'refuse-'));await fs.mkdir(path.join(parent,'Existing'));await fs.mkdir(path.join(parent,'Library'));
 for(const input of [{destination:parent,name:'Existing'},{destination:path.join(parent,'Library'),name:'Child'},{destination:f.root,name:'Child'}])await assert.rejects(coding.createCodingBuildProject(input));
 assert.deepEqual(await fs.readdir(path.join(parent,'Existing')),[]);assert.deepEqual(await fs.readFile(peFile),before);assert.deepEqual(await fs.readdir(path.join(parent,'Library')),[]);
});
