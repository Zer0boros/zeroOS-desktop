import assert from 'node:assert/strict';
import {test,after,mock} from 'node:test';
import {createHash} from 'node:crypto';
import type {RouteContext} from './routes/types.js';
import type {WebsiteSnapshot} from './codingWebsiteSnapshot.js';
import {BuildClient} from '../src/zer0/api/buildClient.js';
import {BuildController} from '../src/zer0/state/buildController.js';
import type {NavigationController} from '../src/zer0/state/presentation.js';
import {fileTarget,fileTabReadTarget} from '../src/zer0/filePanel/filePanelState.js';

const opened:string[]=[];
let beforeDispatch:(()=>Promise<void>)|undefined;
mock.module(new URL('./codingTextEditor.ts',import.meta.url).href,{namedExports:{
 dispatchCodingTextEditor:async(text:string,check:()=>void)=>{
  await beforeDispatch?.();
  check();
  opened.push(text);
 },
}});
const browserCopies:WebsiteSnapshot[]=[];
let beforeBrowserVerify:(()=>Promise<void>)|undefined;
mock.module(new URL('./codingBrowserOpen.ts',import.meta.url).href,{namedExports:{
 dispatchCodingBrowser:async(snapshot:WebsiteSnapshot,verify:()=>Promise<void>,check:()=>void)=>{
  check();
  await beforeBrowserVerify?.();
  await verify();
  await beforeDispatch?.();
  check();
  browserCopies.push(snapshot);
 },
}});
const {coding,fixture,home,responses,fs,permissions,git,path:paths}=await import('./codingBuild.fixture.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});

test('TextEdit receives only verified source for the exact allowed result and no file URL or command',async()=>{
 await fixture();
 const project=await coding.createCodingBuildProject({destination:home,name:'source-editor'});
 const html='<title>Safe &amp; Local</title>\n<p>Hello</p>\n';
 const path='app/index.html';
 responses.push({action:'WRITE',path,text:html},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:project.id,prompt:'Build synthetic website'});
 const result=await coding.getCodingBuildResult(task.id);
 assert.deepEqual(result.website,{path,title:'Safe & Local'});
 const source=await coding.getCodingBuildResult(task.id,path,true);
 assert.equal(Object.hasOwn(source.file??{},'before'),true);
 assert.equal(source.file?.text,html);
 assert.equal(source.file?.sha256,createHash('sha256').update(html).digest('hex'));
 const input={version:1,id:task.id,revision:result.revision,path,confirm:true};
 const allow=()=>{};
 await assert.rejects(coding.openCodingResultSource({...input,revision:'stale'},allow),/Read the current source/);
 await assert.rejects(coding.openCodingResultSource({...input,path:'/synthetic/other.html'},allow),/Select an existing changed/);
 await assert.rejects(coding.openCodingResultSource({...input,text:'client bytes'},allow),/Select the exact/);
 await assert.rejects(coding.openCodingResultSource(input,()=>{throw Error('caller changed');}),/caller changed/);
 assert.deepEqual(opened,[]);
 const receipt=await coding.openCodingResultSource(input,allow);
 assert.deepEqual(receipt,{opened:true,taskId:task.id,revision:result.revision,path});
 assert.deepEqual(opened,[html]);
 const {handle}=await import('./routes/coding.js');
 let routeChecks=0;
 const request={
  req:{method:'POST',headers:{origin:'http://127.0.0.1:8090'}},
  res:{destroyed:false},
  url:new URL('http://127.0.0.1:8787/coding/build/open-source'),
  readJson:async()=>input,
  sendJson:()=>{throw Error('An expired request must not report an open.');},
  checkUploadAdmission:()=>{if(++routeChecks===3)throw Error('ticket retired at dispatch');},
 } as unknown as RouteContext;
 await assert.rejects(handle(request),/ticket retired at dispatch/);
 assert.equal(routeChecks,3);
 assert.deepEqual(opened,[html]);
 let callerChecks=0;
 await assert.rejects(coding.openCodingResultSource(input,()=>{
  if(++callerChecks===2)throw Error('caller ended at dispatch');
 }),/caller ended at dispatch/);
 let shutdown:ReturnType<typeof coding.prepareForShutdown>|undefined;
 beforeDispatch=async()=>{shutdown=coding.prepareForShutdown();};
 try{
  await assert.rejects(coding.openCodingResultSource(input,allow),/Source authority changed/);
  assert.ok(shutdown);
  await shutdown;
  assert.equal(coding.codingActualOperationPending(),false);
 }finally{beforeDispatch=undefined;}
 beforeDispatch=()=>permissions.revokeProject(project.id).then(()=>{});
 await assert.rejects(coding.openCodingResultSource(input,allow),/revoked|abort/i);
 beforeDispatch=undefined;
 assert.deepEqual(opened,[html]);
});

test('revoking the scoped parent at the dispatch boundary never opens a source copy',{timeout:120_000},async()=>{
 await fixture();
 const parent=await fs.mkdtemp(paths.join(home,'editor-scope-'));
 const repo=paths.join(parent,'repo'),file='app/index.html';
 const before='<title>Before</title>\n',after='<title>After</title>\n';
 await fs.mkdir(paths.join(repo,'app'),{recursive:true});
 await fs.writeFile(paths.join(repo,file),before);
 await git(repo,'init','-b','main');await git(repo,'add',file);await git(repo,'commit','-m','Synthetic editor fixture');
 const revision=async()=> (await coding.scopedAccessStatus()).peRevision;
 const scope=await coding.scopedAccessControl({version:1,op:'allow',operationId:'editor-allow',
  expectedPeRevision:await revision(),path:parent,kind:'recursive-parent',confirm:true});
 const project=await coding.enrollScopedProject({version:1,path:repo,locationId:scope.id,expectedPeRevision:await revision()});
 responses.push({action:'WRITE',path:file,text:after},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:project.id,prompt:'Update synthetic page'});
 assert.equal(task.status,'review_ready');
 const result=await coding.getCodingBuildResult(task.id,file,true);
 assert.equal(result.file?.before,before);
 assert.equal(result.file?.text,after);
 assert.equal((await coding.getCodingBuildResult(task.id,file)).file?.before,undefined);
 const currentOpens=opened.length;
 beforeDispatch=async()=>{
  await coding.scopedAccessControl({version:1,op:'revoke',locationId:scope.id,expectedPeRevision:await revision()});
 };
 try{
  await assert.rejects(coding.openCodingResultSource({version:1,id:task.id,revision:result.revision,path:file,confirm:true},()=>{}),/revoke|abort/i);
  assert.equal(opened.length,currentOpens);
 }finally{beforeDispatch=undefined;}
});

test('shared open-source route admits only the exact website entry to the browser destination',async()=>{
 await fixture();
 const project=await coding.createCodingBuildProject({destination:home,name:'browser-source'});
 const html='<!doctype html><title>Multi-file website</title><link rel="stylesheet" href="style.css"><script defer src="page.js"></script><img src="mark.svg" alt="Mark">';
 const files={
  'index.html':html,'extra.html':'<p>Separate result file</p>','style.css':'body { color: teal; }',
  'page.js':'document.body.dataset.ready="yes";','mark.svg':'<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>',
 };
 for(const [name,text] of Object.entries(files))responses.push({action:'WRITE',path:'app/'+name,text});
 responses.push({action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:project.id,prompt:'Build synthetic website'});
 const result=await coding.getCodingBuildResult(task.id);
 const body={version:1,id:task.id,revision:result.revision,path:'app/index.html',confirm:true,destination:'browser'};
 await assert.rejects(coding.openCodingResultSource({...body,destination:'unknown'},()=>{}),/exact verified source/);
 await assert.rejects(coding.openCodingResultSource({...body,revision:'stale'},()=>{}),/Read the current source/);
 await assert.rejects(coding.openCodingResultSource({...body,path:'app/extra.html'},()=>{}),/website entry/);
 assert.equal(browserCopies.length,0);
 const response=await coding.openCodingResultSource(body,()=>{});
 assert.deepEqual(response,{opened:true,taskId:task.id,revision:result.revision,path:body.path});
 assert.equal(browserCopies.length,1);
 assert.equal(browserCopies[0].entry,'index.html');
 assert.deepEqual(Object.fromEntries(browserCopies[0].files.map(file=>[file.path,file.bytes.toString('utf8')])),files);
 for(const file of browserCopies[0].files)assert.equal(file.sha256,createHash('sha256').update(file.bytes).digest('hex'));
 const style=paths.join(task.worktreePath!,'app/style.css');
 beforeBrowserVerify=()=>fs.writeFile(style,'body { color: red; }');
 try{await assert.rejects(coding.openCodingResultSource(body,()=>{}),/Could not verify the files/);}
 finally{beforeBrowserVerify=undefined;await fs.writeFile(style,files['style.css']);}
 beforeDispatch=()=>permissions.revokeProject(project.id).then(()=>{});
 try{await assert.rejects(coding.openCodingResultSource(body,()=>{}),/revoked|abort/i);}
 finally{beforeDispatch=undefined;}
 assert.equal(browserCopies.length,1);
});

test('a verified browser open keeps the saved Build and Code tab current while retaining exclusive custody',async()=>{
 const {sourceBuild}=await import('./seedScenario.fixture.js');
 const {handle}=await import('./routes/coding.js');
 await fixture();
 const path='app/index.html',html='<title>Still saved</title>\n<h1>Still saved</h1>\n';
 const {task}=await sourceBuild('approved','open-saved-result',false,{[path]:html});
 const saved=await coding.mergeTask(task.id,task.binding!.digest);
 assert.equal(saved.status,'merged');
 const navigation={getSnapshot:()=>({connection:{status:'online',observation:{serviceAdmissionOpen:true,acceptingAIRequests:false}},screen:'build'})} as unknown as NavigationController;
 const fetcher:typeof fetch=async(input,init)=>{
  let response:Response|undefined;
  const handled=await handle({
   req:{method:init?.method??'GET',headers:{origin:'http://127.0.0.1:8090'}},
   res:{destroyed:false},url:new URL(String(input)),
   readJson:async()=>JSON.parse(String(init?.body)),
   sendJson:(_res:unknown,status:number,value:unknown)=>{response=new Response(JSON.stringify(value),{status});},
  } as unknown as RouteContext);
  assert.ok(handled&&response);
  return response;
 };
 const build=new BuildController(navigation,new BuildClient(fetcher));
 let entered!:()=>void,release!:()=>void;
 const dispatchEntered=new Promise<void>(resolve=>{entered=resolve;});
 const held=new Promise<void>(resolve=>{release=resolve;});
 let opening:Promise<void>|undefined;
 const copies=browserCopies.length;
 try{
  await build.selectTask(saved.id);
  await build.loadResult();
  const before=build.getSnapshot(),target=fileTarget(before,path);
  assert.ok(target?.resultRevision);
  assert.equal(before.task?.status,'merged');
  assert.equal(before.task?.active,false);
  assert.equal(before.result?.state,'applied');
  beforeDispatch=async()=>{entered();await held;};
  opening=build.openPanelSource(target,target.resultRevision,'browser');
  await Promise.race([dispatchEntered,opening.then(()=>{throw Error('Browser dispatch did not reach its test pause.');})]);
  assert.equal(coding.codingActualOperationPending(),true);
  await build.refresh();
  const during=build.getSnapshot();
  assert.equal(during.task?.status,'merged');
  assert.equal(during.task?.active,false);
  assert.equal(build.canStop(),false);
  assert.equal(during.revision,before.revision);
  assert.equal(during.result?.revision,before.result?.revision);
  assert.deepEqual(fileTabReadTarget(during,target),target);
  const verified=await build.readPanelSource(target,new AbortController().signal);
  assert.equal(verified.file.text,html);
  assert.equal(verified.revision,target.resultRevision);
  await assert.rejects(coding.discardTask(saved.id),/Coding operation is outstanding/);
  release();
  await opening;
  assert.equal(browserCopies.length,copies+1);
  assert.equal(coding.codingActualOperationPending(),false);
 }finally{
  release();
  beforeDispatch=undefined;
  await opening?.catch(()=>{});
  build.dispose();
 }
});
