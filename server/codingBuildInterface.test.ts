/** Real Coding routes + new client/controller with scripted model/receipts.
 * No listener, GUI, model or native sandbox operation. */
import assert from 'node:assert/strict';
import {test,after,mock} from 'node:test';
import {randomUUID} from 'node:crypto';
import type {NavigationController} from '../src/zer0/state/presentation.js';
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
const actualRun=await import('./codingBuildRun.js');let runCount=0,controlHeavy=false;
mock.module(new URL('./codingBuildRun.ts',import.meta.url).href,{namedExports:{...actualRun,resolveBuildRunTools:async()=>({}),executeBuildRun:async(input:{argv:string[];record:(value:unknown)=>Promise<void>})=>{
 const result={id:'br_'+randomUUID(),argv:input.argv,state:'settled',at:Date.now(),producer:{pid:1,sec:1,usec:1,pgid:1,incarnation:'fixture'},bundle:'/synthetic/owned',settledAt:Date.now(),result:{status:++runCount===1?'failed':'passed',settlement:'confirmed_foreground',exitCode:runCount===1?1:0,exitSignal:null,durationMs:1,stdout:controlHeavy?'\u0001'.repeat(2048):runCount===1?'failed assertion':'all tests passed',stderr:controlHeavy?'\u0001'.repeat(2048):''}};
 await input.record(result);return result;
}}});
const {coding,fixture,fs,path,home,responses,git}=await import('./codingBuild.fixture.js');
const preview=await import('./codingBuildPreview.js');let previews=0;
mock.module(new URL('./codingBuildPreview.ts',import.meta.url).href,{namedExports:{...preview,openBuildPreview:preview.createBuildPreviewOpener(async()=>{previews++;return {stdout:''};},'darwin')}});
const {BuildClient}=await import('../src/zer0/api/buildClient.js');const {BuildController}=await import('../src/zer0/state/buildController.js');
const {handle}=await import('./routes/coding.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
// Hang guard for the scripted Build (not a performance bar): ~6-8 s idle, 18.7 s at box load ~30. A real hang still fails here, well before --test-timeout=240000.
const BUILD_SETTLE_MS=90_000;
test('source UI controller crosses real owner routes create→Build→failed/repair/passed RUN→Preview refusal→Review/Apply→saved→follow-up',async()=>{
 await fixture();const posts:string[]=[];
 const fetcher:typeof fetch=async(url,options)=>{let code=500,data:unknown;const pathname=new URL(String(url)).pathname;if(options?.method==='POST')posts.push(pathname);
  const context={req:{method:options?.method??'GET'},res:{},url:new URL(String(url)),readJson:async()=>options?.body?JSON.parse(String(options.body)):{},sendJson:(_res:unknown,status:number,value:unknown)=>{code=status;data=value;}};
  try{assert.equal(await handle(context as unknown as import('./routes/types.js').RouteContext),true);}catch(error){data={ok:false,error:{message:error instanceof Error?error.message:String(error)}};code=500;}
  return new Response(JSON.stringify(data),{status:code,headers:{'Content-Type':'application/json'}});
 };
 const navigation={getSnapshot:()=>({connection:{status:'online',observation:{serviceAdmissionOpen:true,acceptingAIRequests:false}},screen:'build'}),subscribe:()=>()=>{}} as unknown as NavigationController;
 const build=new BuildController(navigation,new BuildClient(fetcher));
 try{
  await build.open();assert.equal(posts.length,0);build.setDestination(home);build.setName('FullFlow');build.prepareCreate();await build.confirmAction();
  const project=build.getSnapshot().projects.find(p=>p.id===build.getSnapshot().projectId)!;assert.equal(project.createdByBuild,true);assert.deepEqual(project.allowedRoots,['app']);
  responses.push({version:2,action:'CREATE',path:'app/index.html',text:'<!doctype html><html><body>Preview</body></html>\n',note:'Creating your interface.'},
   {action:'CREATE',path:'app/math.test.js',text:'console.log("fixture test")\n'}, {action:'RUN',argv:['--test','app/math.test.js']},
   {version:2,action:'EDIT',path:'app/math.test.js',search:'fixture test',replace:'repaired fixture',note:'Correcting the test.'},
   {action:'RUN',argv:['--test','app/math.test.js']},{version:2,action:'FINAL',summary:'Your synthetic app is ready for review.',note:'Finished the changes.'});
  build.setDraft('Build a synthetic offline page');await build.submit();
  const deadline=Date.now()+BUILD_SETTLE_MS;while(coding.codingActualOperationPending()){assert.ok(Date.now()<deadline,'scripted Build did not settle within BUILD_SETTLE_MS (hang guard)');await new Promise(r=>setTimeout(r,10));}
  await build.refresh();assert.equal(build.getSnapshot().task?.status,'review_ready');assert.deepEqual(build.getSnapshot().runs.map(r=>r.result!.status),['failed','passed']);assert.equal(build.getSnapshot().steps[0].modelNote,'Creating your interface.');assert.equal(build.getSnapshot().task?.finalSummary,'Prepared changes in 2 files.');
  await build.loadDiff();assert.match(build.getSnapshot().diff,/app\/index.html/);build.prepareAction('preview');await build.confirmAction();assert.equal(previews,0);assert.match(build.getSnapshot().error??'',/Preview.*disabled/i);assert.ok(!posts.includes('/coding/tasks/preview'));
  build.prepareAction('review');await build.confirmAction();assert.equal(build.getSnapshot().task?.status,'approved');
  build.prepareAction('apply');await build.confirmAction();assert.equal(build.getSnapshot().task?.status,'merged');assert.ok(build.getSnapshot().task?.savedVersion);assert.equal(await git(project.path,'status','--porcelain'),'');assert.equal(await git(project.path,'rev-list','--count','HEAD'),'2');
  build.followUp();responses.push({action:'WRITE',path:'app/index.html',text:'<!doctype html><html><body>Follow-up</body></html>\n'},{action:'FINAL',summary:'Follow-up ready.'});build.setDraft('Improve the synthetic page');await build.submit();
  const followDeadline=Date.now()+BUILD_SETTLE_MS;while(coding.codingActualOperationPending()){assert.ok(Date.now()<followDeadline,'scripted Build did not settle within BUILD_SETTLE_MS (hang guard)');await new Promise(r=>setTimeout(r,10));}await build.refresh();assert.equal(build.getSnapshot().task?.status,'review_ready');assert.equal(posts.filter(p=>p==='/coding/tasks/build').length,2);assert.equal(await git(project.path,'status','--porcelain'),'');
 }finally{build.dispose();}
});

test('source route/controller pages all80 during progress and dense active-task output remains readable with exact Stop',async()=>{
 const {controls,config,calls}=await import('./codingBuild.fixture.js');assert.ok(config.configFilePath().startsWith(home+path.sep));const f=await fixture();
 responses.push({action:'CREATE',path:'src/readable.txt',text:'fixture\n'},{action:'FINAL',summary:'done'});const old=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build paging seed'});
 const file=path.join(f.root,'coding/store.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 store.tasks=Array.from({length:80},(_,i)=>({...old,id:i===0?old.id:'task_page_'+i,status:'failed',updatedAt:i}));coding.parseCodingStore(store);await fs.writeFile(file,JSON.stringify(store));
 let code=500,data:unknown;
 const fetcher:typeof fetch=async(url,options)=>{try{await handle({req:{method:options?.method??'GET'},res:{},url:new URL(String(url)),readJson:async()=>options?.body?JSON.parse(String(options.body)):{},sendJson:(_res:unknown,status:number,value:unknown)=>{code=status;data=value;}} as unknown as import('./routes/types.js').RouteContext);}catch(error){code=500;data={ok:false,error:{message:String(error)}};}return new Response(JSON.stringify(data),{status:code});};
 const navigation={getSnapshot:()=>({connection:{status:'online',observation:{serviceAdmissionOpen:true,acceptingAIRequests:false}},screen:'build'}),subscribe:()=>()=>{}} as unknown as NavigationController;const build=new BuildController(navigation,new BuildClient(fetcher));let release!:()=>void;
 try{
  await build.open();while(build.getSnapshot().catalogCursor){store.tasks[0].updatedAt++;store.tasks[0].status=store.tasks[0].status==='failed'?'cancelled':'failed';coding.parseCodingStore(store);await fs.writeFile(file,JSON.stringify(store));await build.loadCatalog(true);}
  assert.equal(build.getSnapshot().tasks.length,80);assert.equal(build.getSnapshot().tasks.at(-1)?.id,'task_page_79');
  let entered!:()=>void;const held=new Promise<void>(r=>entered=r),holdAfter=calls.length+8;controls.hold=async signal=>{if(calls.length!==holdAfter)return;entered();await new Promise<void>(r=>{release=r;signal.addEventListener('abort',()=>r(),{once:true});});signal.throwIfAborted();};controlHeavy=true;responses.push({action:'CREATE',path:'src/readable.js',text:'console.log(1)\n'},...Array.from({length:6},()=>({action:'RUN',argv:['src/readable.js']})),{action:'FINAL',summary:'held'});
  build.selectProject(f.project.id);build.setDraft('Q'.repeat(8000));await build.submit();await held;const id=build.getSnapshot().taskId!;
  const before=await fs.readFile(file);
  await build.refresh();assert.equal(build.getSnapshot().runs.length,6);assert.equal(build.getSnapshot().task?.active,true);assert.equal(build.canStop(),true);assert.equal(build.getSnapshot().stale,false);assert.equal(code,200);assert.deepEqual(await fs.readFile(file),before);
  build.prepareAction('stop');await build.confirmAction();const deadline=Date.now()+15000;while(coding.codingActualOperationPending()){assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,10));}await build.refresh();assert.equal(build.getSnapshot().task?.status,'cancelled');
 }finally{release?.();controls.hold=undefined;controlHeavy=false;build.dispose();}
});
