/** Hidden acceptance checks are independent of the scripted model replies.
 * Actual owner routes/records/Runtime/controller, no HTTP listener or GUI.
 * RUN uses real native tools, not synthetic execution receipts. */
import assert from 'node:assert/strict';
import {test,after,mock} from 'node:test';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {notesPrompt,notesActions,financeActions,counterActions} from './codingBuildAcceptanceScript.fixture.js';
const actualPreview=await import('./codingBuildPreview.js');const opened:string[]=[];
mock.module(new URL('./codingBuildPreview.ts',import.meta.url).href,{namedExports:{...actualPreview,openBuildPreview:actualPreview.createBuildPreviewOpener(async(image,args)=>{assert.equal(image,'/usr/bin/open');opened.push(fileURLToPath(args[0]));return {stdout:''};},'darwin')}});
const {coding,fixture,fs,path,home,responses,calls,controls,git,sessions,config,permissions}=await import('./codingBuild.fixture.js');
assert.ok(config.configFilePath().startsWith(home+path.sep));
await import('./codingBuildRun.fixture.js');
const {BuildClient}=await import('../src/zer0/api/buildClient.js');const {BuildController,buildRunLabel}=await import('../src/zer0/state/buildController.js');
const {handle}=await import('./routes/coding.js');
import type {NavigationController} from '../src/zer0/state/presentation.js';
import type {RouteContext} from './routes/types.js';
let online=true;const posts:string[]=[];
const navigation={getSnapshot:()=>({connection:{status:online?'online':'offline',observation:{serviceAdmissionOpen:true,acceptingAIRequests:false}},screen:'build'}),subscribe:()=>()=>{}} as unknown as NavigationController;
const fetcher:typeof fetch=async(url,options)=>{let code=500,data:unknown;const requestUrl=new URL(String(url));if(options?.method==='POST')posts.push(requestUrl.pathname);
 try{assert.equal(await handle({req:{method:options?.method??'GET'},res:{},url:requestUrl,readJson:async()=>options?.body?JSON.parse(String(options.body)):{},sendJson:(_res:unknown,status:number,value:unknown)=>{code=status;data=value;}} as unknown as RouteContext),true);}catch(error){data={ok:false,error:{message:error instanceof Error?error.message:String(error)}};}
 return new Response(JSON.stringify(data),{status:code,headers:{'Content-Type':'application/json'}});
};
function controller(){return new BuildController(navigation,new BuildClient(fetcher));}
async function drain(){const until=Date.now()+120000;while(coding.codingActualOperationPending()){assert.ok(Date.now()<until,'actual Coding operation must finish');await new Promise(r=>setTimeout(r,20));}}
async function save(build:InstanceType<typeof BuildController>){build.prepareAction('review');await build.confirmAction();assert.equal(build.getSnapshot().task?.status,'approved');build.prepareAction('apply');await build.confirmAction();assert.equal(build.getSnapshot().task?.status,'merged');}
async function hiddenNotes(root:string){
 const html=await fs.readFile(path.join(root,'app/index.html'),'utf8');assert.match(html,/src="assets\/notes\.js"/);assert.match(html,/href="assets\/style\.css"/);assert.doesNotMatch(html,/type=["']module|https?:\/\//);
 const sandbox=vm.createContext({});vm.runInContext(await fs.readFile(path.join(root,'app/assets/notes.js'),'utf8'),sandbox,{timeout:1000});
 // Neither these values nor these assertions are supplied to the provider.
 assert.equal(vm.runInContext("NoteApp.add([], '  hidden second note  ')[0].text",sandbox),'hidden second note');
 assert.equal(vm.runInContext("NoteApp.toggle([{text:'held',done:false}])[0].done",sandbox),true);
 assert.equal(vm.runInContext("NoteApp.toggle([{text:'held',done:true}])[0].done",sandbox),false);
}
after(async()=>{await coding.prepareForShutdown();assert.equal(coding.codingActualOperationPending(),false);await fs.rm(home,{recursive:true,force:true});});
test('independent acceptance: notes multi-file/nested app real Seatbelt FAIL→repair→PASS, live controller, Preview refusal/Review/save/follow-up', {timeout:180000}, async()=>{
 const f=await fixture();posts.length=0;const build=controller();let release!:()=>void;
 try{
  await build.open();assert.equal(posts.length,0);build.setDestination(home);build.setName('AcceptanceNotes');build.prepareCreate();await build.confirmAction();
  const project=(await coding.listStatus()).projects.find(p=>p.id===build.getSnapshot().projectId)!;assert.deepEqual(project.allowedRoots,['app']);const originalHead=await git(project.realPath,'rev-parse','HEAD');
  const held=new Promise<void>(r=>release=r);let entered!:()=>void;const first=new Promise<void>(r=>entered=r);controls.hold=async signal=>{entered();await held;signal.throwIfAborted();};responses.push(...notesActions);build.setDraft(notesPrompt);await build.submit();await first;
  await build.refresh();assert.equal(build.getSnapshot().task?.active,true);assert.notEqual(build.getSnapshot().task?.status,'review_ready');const count=calls.length;
  online=false;await build.refresh();online=true;await build.refresh();assert.equal(calls.length,count,'reconnect reads do not replay model work');
  const id=build.getSnapshot().taskId!;build.selectProject(project.id);await build.selectTask(id);assert.equal(calls.length,count,'selection does not replay');release();controls.hold=undefined;await drain();await build.refresh();
  const task=(await coding.listStatus()).tasks.find(t=>t.id===id)!;assert.equal(task.status,'review_ready',JSON.stringify(task.error));assert.equal(task.build!.runs!.length,2);
  assert.deepEqual(task.build!.runs!.map(r=>[r.state,r.result!.status,r.result!.settlement]),[['settled','failed','confirmed_foreground'],['settled','passed','confirmed_foreground']]);
  assert.notEqual(task.build!.runs![0].result!.exitCode,0);assert.equal(task.build!.runs![1].result!.exitCode,0);assert.match(task.build!.runs![0].result!.stdout,/tests 1[\s\S]*fail 1/);assert.equal(JSON.parse(calls[5].at(-1)!.content).result.status,'failed');
  assert.equal(buildRunLabel({...task.build!.runs![1],state:'released'}),'Released · historical result passed');assert.equal(buildRunLabel({...task.build!.runs![1],state:'unknown'}),'UNKNOWN · unresolved');
  await hiddenNotes(task.worktreePath!);assert.equal(await git(project.realPath,'rev-parse','HEAD'),originalHead);assert.equal(await git(project.realPath,'status','--porcelain'),'');
  const runtime=JSON.parse(await fs.readFile(path.join(f.root,sessions.agentSessionFile),'utf8'));assert.ok(runtime.sessions.length);const acceptedRuntime=await sessions.validateAgentSessions(f.root);assert.ok(acceptedRuntime!.sessions.some(s=>'taskId' in s.origin&&s.origin.taskId===id),'exact Runtime admission binding persisted');assert.equal(task.build!.version,1);
  const begin=opened.length;build.prepareAction('preview');await build.confirmAction();assert.equal(opened.length,begin);assert.match(build.getSnapshot().error??'',/Preview.*disabled/i);await save(build);assert.equal(opened.length,begin,'Apply never previews');
  const saved=build.getSnapshot().task!.savedVersion!;assert.ok(saved);assert.equal(await git(project.realPath,'rev-parse','HEAD'),saved.commit);assert.equal(await git(project.realPath,'rev-parse','HEAD^{tree}'),saved.tree);await hiddenNotes(project.realPath);
  build.prepareAction('preview');await build.confirmAction();assert.equal(opened.length,begin);assert.match(build.getSnapshot().error??'',/Preview.*disabled/i);
  // EDIT of a saved file needs current evidence from this turn.
  build.followUp();responses.push({action:'READ',path:'app/index.html'},{version:2,action:'EDIT',path:'app/index.html',search:'<h1>Notes</h1>',replace:'<h1>My Notes</h1>',note:'Updating the title.'},{action:'FINAL',summary:'Follow-up ready.'});build.setDraft('Change the title to My Notes');await build.submit();await drain();await build.refresh();assert.equal(build.getSnapshot().task?.status,'review_ready',JSON.stringify(build.getSnapshot().steps));await save(build);assert.equal(await git(project.realPath,'rev-list','--count','HEAD'),'3');assert.equal(await git(project.realPath,'status','--porcelain'),'');
  await hiddenNotes(project.realPath);assert.match(await fs.readFile(path.join(project.realPath,'app/index.html'),'utf8'),/<h1>My Notes<\/h1>/);assert.equal(posts.filter(p=>p==='/coding/tasks/build').length,2);
  const bundles=await fs.readdir(path.join(home,'.zeroos/coding-build-runs')).catch(()=>[]);assert.equal(bundles.length,0,'owned native execution settled and bundle cleanup completed before fixture cleanup');
  console.log('native acceptance: two genuine settled RUN receipts, failed then passed; candidate+primary hidden checks; two saved versions');
 }finally{release?.();controls.hold=undefined;await drain();build.dispose();online=true;}
});

test('independent acceptance: v1 finance app in imported project keeps accepted no-commit Apply and exact app grant', {timeout:60000}, async()=>{
 const f=await fixture();await fs.mkdir(path.join(f.repo,'app'));await fs.writeFile(path.join(f.repo,'app/seed.txt'),'seed');await git(f.repo,'add','app');await git(f.repo,'commit','-m','fixture app');
 const project=await coding.registerProject({path:f.repo,allowedRoots:['app']});await permissions.grantProject({projectId:project.id,path:f.repo,allowedRoots:['app']});const head=await git(f.repo,'rev-parse','HEAD');const build=controller();
 try{await build.open();build.selectProject(project.id);responses.push(...financeActions);build.setDraft('Build a small offline budget page');await build.submit();await drain();await build.refresh();assert.equal(build.getSnapshot().task?.status,'review_ready');const id=build.getSnapshot().taskId!;await save(build);assert.equal(build.getSnapshot().task?.savedVersion,undefined);assert.equal(await git(f.repo,'rev-parse','HEAD'),head);
  const box=vm.createContext({});vm.runInContext(await fs.readFile(path.join(f.repo,'app/logic/budget.js'),'utf8'),box);assert.equal(vm.runInContext('BudgetApp.balance([{amount:47},{amount:-19},{amount:5}])',box),33);assert.equal(vm.runInContext('BudgetApp.balance([])',box),0);
  assert.equal((await coding.listStatus()).tasks.find(t=>t.id===id)?.build!.version,1);const grant=(await permissions.status()).grants.find(g=>g.projectId===project.id&&!g.revokedAt)!;assert.deepEqual(grant.allowedRoots,['app']);assert.equal(build.getSnapshot().task?.previewAvailable,false,'merged imported preview is not eligible');
 }finally{build.dispose();}
});

test('independent acceptance: optional-note v2 counter app creates nested files, saved version and disabled Preview', {timeout:60000}, async()=>{
 await fixture();const build=controller();try{await build.open();build.setDestination(home);build.setName('AcceptanceCounter');build.prepareCreate();await build.confirmAction();responses.push(...counterActions);build.setDraft('Build a dependency-free counter page');await build.submit();await drain();await build.refresh();assert.equal(build.getSnapshot().task?.status,'review_ready');assert.ok(build.getSnapshot().steps.every(s=>s.modelNote===undefined));await save(build);
  const project=(await coding.listStatus()).projects.find(p=>p.id===build.getSnapshot().projectId)!;const box=vm.createContext({});vm.runInContext(await fs.readFile(path.join(project.realPath,'app/logic/counter.js'),'utf8'),box);assert.equal(vm.runInContext('CounterApp.next(41)',box),42);assert.equal(vm.runInContext('CounterApp.reset()',box),0);
  await fs.writeFile(path.join(project.realPath,'app/index.html'),'<h1>Owner current edit</h1>');build.prepareAction('preview');await build.confirmAction();assert.equal(opened.length,0);assert.match(build.getSnapshot().error??'',/Preview.*disabled/i);assert.notEqual(await git(project.realPath,'status','--porcelain'),'');
 }finally{build.dispose();}
});

test('independent acceptance: real route/controller disabled Preview is definite and active Build Stop keeps its exact target', {timeout:60000}, async()=>{
 await fixture();const build=controller();let release!:()=>void;try{
  await build.open();build.setDestination(home);build.setName('AcceptanceStop');build.prepareCreate();await build.confirmAction();responses.push({action:'CREATE',path:'app/index.html',text:'<h1>Task A</h1>'},{action:'FINAL',summary:'A'});build.setDraft('Build A');await build.submit();await drain();await build.refresh();const a=build.getSnapshot().taskId!;
  build.selectProject(build.getSnapshot().projectId!);let entered!:()=>void;const first=new Promise<void>(r=>entered=r);controls.hold=async signal=>{entered();await new Promise<void>(r=>{release=r;signal.addEventListener('abort',()=>r(),{once:true});});signal.throwIfAborted();};responses.push({action:'FINAL',summary:'B'});build.setDraft('Build B running');await build.submit();await first;const b=build.getSnapshot().taskId!;
  await build.selectTask(a);build.prepareAction('preview');const previewBefore=opened.length;await build.confirmAction();assert.equal(build.getSnapshot().uncertain,null);assert.match(build.getSnapshot().error??'',/Preview.*disabled/i);assert.equal(opened.length,previewBefore);
  await build.selectTask(b);assert.equal(build.canStop(),true);build.prepareAction('stop');await build.confirmAction();await drain();const stopped=(await coding.listStatus()).tasks.find(t=>t.id===b)!;assert.equal(stopped.status,'cancelled');if(build.getSnapshot().uncertain)assert.equal(build.getSnapshot().uncertain?.action,'stop');await build.refresh();assert.equal(build.getSnapshot().task?.status,'cancelled');assert.equal(build.getSnapshot().task?.bindingDigest,null);assert.equal((await coding.listStatus()).tasks.find(t=>t.id===a)?.status,'review_ready');assert.equal(posts.at(-1),'/coding/tasks/cancel');
 }finally{release?.();controls.hold=undefined;await drain();build.dispose();}
});
