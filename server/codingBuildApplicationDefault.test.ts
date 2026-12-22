import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createHash} from 'node:crypto';
import {coding,fixture,fs,path,home,responses,calls,proposalReplies,proposalCalls,permissions,git,roleObservations} from './codingBuild.fixture.js';
const conversations=await import('./conversations.js');
const {handle}=await import('./routes/conversations.js');
const {studioModelScope}=await import('./roleModels.js');
const {rootIdentity}=await import('./lifecycleStoreIO.js');
import type {RouteContext} from './routes/types.js';
let sequence=0;
const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
after(async()=>{await coding.prepareForShutdown();await conversations.flushConversationWrites();});
async function turn(text:string,chatId?:string,experience:'zer0'|'zeroos'='zer0'){
 let workspace=(await conversations.loadWorkspace('user')).workspace;
 if(!chatId){chatId=(await conversations.createConversation({version:1,operationId:`app-chat-${++sequence}`,access:'user',expectedRevision:workspace.revision,experience,projectId:null})).conversationId;workspace=(await conversations.loadWorkspace('user')).workspace;}
 const id=`app-turn-${++sequence}`,rows=structuredClone(workspace.conversations);
 rows.find(c=>c.id===chatId)!.messages.push({id,role:'user',content:text,createdAt:Date.now()});
 workspace=await conversations.saveWorkspace('user',rows,chatId,workspace.revision);
 return {version:2 as const,access:'user' as const,conversationId:chatId,userMessageId:id,requestId:`app-request-${++sequence}`,expectedRevision:workspace.revision};
}
async function route(input:object){let status=0,result:any;await handle({req:{method:'POST'},res:{},url:new URL('http://fixture/conversations/route'),readJson:async()=>input,sendJson:(_r:unknown,s:number,value:unknown)=>{status=s;result=value;}} as unknown as RouteContext);assert.equal(status,200,JSON.stringify(result));return result.request;}
async function settle(id:string){const deadline=Date.now()+20000;while(Date.now()<deadline){const state=await coding.listStatus(),task=state.tasks.find(t=>t.id===id);if(task&&!state.activeTaskId&&!['queued','preparing','generating','applying','testing'].includes(task.status))return task;await new Promise(r=>setTimeout(r,20));}throw new Error('Build did not settle');}
async function admit(text:string,file:string,content:string,chatId?:string){
 const input=await turn(text,chatId);proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Scripted proposal, not model qualification.'}));
 responses.push({action:'WRITE',path:file,text:content},{action:'FINAL',summary:'Scripted candidate; tests not run.'});
 const start=calls.length;const request=await route(input);assert.equal(request.routeResult.status,'admitted',JSON.stringify(request));
 const task=await settle(request.routeResult.task.id);assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 const messages=calls[start],payload=JSON.parse(messages[1].content);
 assert.equal(payload.task,text);assert.equal(task.prompt,text);assert.deepEqual(payload.approvedRoots,['app','index.html']);
 const stored=(await conversations.loadWorkspace('user')).workspace.conversations.find(c=>c.id===input.conversationId)!;
 const owner=stored.messages.find(m=>m.id===input.userMessageId)!;assert.equal(owner.content,text);assert.equal(owner.workRef!.taskId,task.id);assert.equal(owner.workRef!.userTextSha256,hash(text));
 assert.ok(task.build&&task.build.version===2);assert.equal(task.build.origin.userTextSha256,hash(text));
 const projection=['coding-submission',1,task.id,task.projectId,task.createdAt,text,[],['build',2,'build',task.build.limits],['conversation',task.build.origin,task.build.draft]];
 assert.equal(coding.codingSubmissionDigest(task),hash(JSON.stringify(projection)));
 assert.equal(Object.hasOwn(task.build,'freshScaffold'),false);assert.equal(Object.hasOwn(task,'freshScaffold'),false);
 assert.equal(await fs.readFile(path.join(task.worktreePath!,file),'utf8'),content);assert.equal(task.binding!.candidate.entries[0].path,file);
 const project=(await coding.listStatus()).projects.find(p=>p.id===task.projectId)!;
 assert.equal(await git(project.realPath,'status','--porcelain'),'');await assert.rejects(fs.stat(path.join(project.realPath,file)));
 assert.equal(task.build.runs?.length??0,0);const observed=await coding.getCodingBuildTaskPage(task.id);assert.ok(observed.task);
 assert.equal(observed.task.runCount,0);assert.deepEqual(observed.runs,[]);assert.equal(observed.task.previewAvailable,false);
 return {input,task,system:messages[0].content,project};
}
async function area(){const f=await fixture();const parent=await fs.mkdtemp(path.join(home,'app-area-'));await coding.managedAreaControl({version:1,operationId:`app-area-${++sequence}`,expectedPeRevision:0,op:'allow',parent:{path:parent}});return f;}
for(const text of ['Build a tiny calculator.','Build a simple to-do list.','Build a stopwatch.'])test(`fresh application receives the usable offline brief through canonical admission: ${text}`,async t=>{
 const f=await area(),{input,task,system}=await admit(text,'app/index.html','<!doctype html><button onclick="this.textContent=\'Clicked\'">Click</button>\n');
 assert.match(system,/usable.*offline browser app/i);assert.match(system,/app\/index\.html/);assert.match(system,/Finder.*Safari.*Chrome/);assert.match(system,/self-contained HTML, CSS and JavaScript/);if(text.includes('calculator')){
  assert.match(system,/display.*keypad.*clear.*backspace/i);assert.match(system,/divide.by.zero/i);
 }else assert.doesNotMatch(system,/calculator|keypad|divide.by.zero/i);
 assert.equal(/To-do: add, complete and delete/.test(system),text.includes('to-do'));
 assert.equal(/Stopwatch: start, pause and reset/.test(system),text.includes('stopwatch'));assert.match(system,/only.*approved tools/i);
 assert.deepEqual(JSON.parse(proposalCalls.at(-1)!.messages[1].content),{text,hasWorkingFolder:false,hasDraftHead:false});
 t.diagnostic(JSON.stringify({root:f.root,requestId:input.requestId,taskId:task.id,submission:coding.codingSubmissionDigest(task),effectiveSystem:system,scripted:true}));
});
test('single file splash page gets no unrelated applications or module instructions',async()=>{
 await area();
 const {system}=await admit('Build a new single-file web page named index.html in a new project called Iris214Lab. Use a heading that says Iris214Lab and a blue background. No dependencies.','app/index.html','<!doctype html><title>Iris214Lab</title><body style="background:blue"><h1>Iris214Lab</h1></body>\n');
 assert.doesNotMatch(system,/calculator|stopwatch|to-do|keypad|factory functions/i);
 assert.match(system,/only the requested file/i);
});
test('a new managed chat admits the explicitly requested project-root index.html and its exact result',async t=>{
 const f=await area();
 responses.push({action:'CREATE',path:'app/index.html',text:'<!doctype html><p>Wrong layout</p>\n'},
  {action:'FINAL',summary:'Premature completion'});
 const content='<!doctype html><title>Tasks</title><h1>Tasks</h1>\n';
 const {task,system,project}=await admit('Build a small offline to-do webpage. Create index.html in the project root.','index.html',content);
 assert.match(system,/at index\.html in the project root, as requested/);
 assert.deepEqual(task.build?.steps.filter(s=>s.outcome==='refused').map(s=>s.action),['CREATE','FINAL']);
 assert.deepEqual(task.binding?.roots,['app','index.html']);
 assert.equal(project.buildCreated?.managed?.rootEntry,'index.html');
 const result=await coding.getCodingBuildResult(task.id,'index.html');
 assert.deepEqual(result.files,[{path:'index.html',change:'created'}]);
 assert.equal(result.file?.text,content);
 assert.equal(result.website?.path,'index.html');
 await assert.rejects(coding.getCodingBuildResult(task.id,'app/index.html'),/existing changed draft file/);
 await assert.rejects(coding.getCodingBuildResult(task.id,'index.html/child'),/existing changed draft file/);
 const signal=new AbortController().signal;
 await assert.rejects(coding.withCodingProjectSource(project.id,['index.html/child'],signal,async()=>{}),/outside approved scope/);
 await assert.rejects(coding.withCodingProjectSource(project.id,['other.html'],signal,async()=>{}),/outside approved scope/);
 assert.deepEqual((await coding.listProjectTree({projectId:project.id})).entries,[{path:'app',name:'app',kind:'directory'}]);
 await coding.reviewTask(task.id,'approve','',task.binding!.digest);
 await coding.mergeTask(task.id,task.binding!.digest);
 assert.equal(await fs.readFile(path.join(project.realPath,'index.html'),'utf8'),content);
 assert.equal((await coding.getCodingBuildResult(task.id,'index.html')).state,'applied');
 assert.deepEqual((await coding.listProjectTree({projectId:project.id})).entries,[{path:'app',name:'app',kind:'directory'},{path:'index.html',name:'index.html',kind:'file'}]);
 const scratch=await fs.mkdtemp(path.join(home,'root-leaf-types-'));
 const entry=path.join(project.realPath,'index.html'),saved=path.join(scratch,'original.html');
 await fs.rename(entry,saved);
 await fs.symlink(saved,entry);
 await assert.rejects(coding.listProjectTree({projectId:project.id}),/private regular file/);
 await fs.rename(entry,path.join(scratch,'symlink'));
 await fs.mkdir(entry);
 await fs.writeFile(path.join(entry,'child'),'A directory cannot be treated as the entry.');
 await assert.rejects(coding.getCodingBuildResult(task.id,'index.html'),/private regular file/);
 await fs.rename(entry,path.join(scratch,'directory'));
 await fs.rename(saved,entry);
 const {captureDataRoot}=await import('./backupCapture.js'),capture=await import('./managedCapture.js');
 const staged=await captureDataRoot(f.root,{temporaryRoot:home}),manifest=await capture.validateManagedCapture(staged.dataRoot);
 assert.ok(manifest);
 const managedParent=path.dirname(project.realPath);
 await fs.rename(managedParent,managedParent+'-retained');
 const restored=await coding.prepareCapturedCodingSeed(staged.dataRoot,manifest.captureId,project.id,'managed-root-entry-restore');
 assert.equal(restored.files.find(file=>file.path==='index.html')?.text,content);
 await restored.verify();
 const before=await fs.readFile(path.join(staged.dataRoot,'coding/store.json'));
 const {backup}=await import('./backup.js'),adapter=await import('./conversationCodingAdapter.js');
 t.mock.method(backup,'status',async()=>({restore:{state:'succeeded',verification:'passed',temporaryPath:staged.stagingRoot}} as Awaited<ReturnType<typeof backup.status>>));
 await area();
 const proposal=await adapter.proposeRestoredCodingAdoption('user',manifest.captureId,project.id);
 const adoption=await adapter.adoptRestoredCodingCapture({version:1,...proposal,access:'user',captureId:manifest.captureId,codingProjectId:project.id});
 const adopted=(await coding.listStatus()).tasks.find(task=>task.id===adoption.taskId);
 assert.equal(adopted?.status,'review_ready',JSON.stringify(adopted?.error));
 assert.equal(await fs.readFile(path.join(adopted!.worktreePath!,'index.html'),'utf8'),content);
 assert.deepEqual(await fs.readFile(path.join(staged.dataRoot,'coding/store.json')),before);
});
test('a negated root-entry mention preserves the explicit app path',async()=>{
 await area();
 const {task,system}=await admit('Build a small website. Do not create index.html in the project root. Use app/index.html instead.',
  'app/index.html','<!doctype html><title>Tasks</title><h1>Tasks</h1>\n');
 assert.match(system,/at app\/index\.html/);
 assert.doesNotMatch(system,/at index\.html in the project root/);
 assert.deepEqual(task.changedFiles,['app/index.html']);
});
test('a new managed chat saves index.html when asked for the top of this project',async()=>{
 await area();
 const request='Build a one-file Hello World web page in index.html at the top of this project. Set the page title and visible heading to Hello from 69195. Use no external resources.';
 const content='<!doctype html><title>Hello from 69195</title><h1>Hello from 69195</h1>\n';
 const {task,system,project}=await admit(request,'index.html',content);
 assert.match(system,/at index\.html in the project root, as requested/);
 await coding.reviewTask(task.id,'approve','',task.binding!.digest);
 await coding.mergeTask(task.id,task.binding!.digest);
 assert.equal(await fs.readFile(path.join(project.realPath,'index.html'),'utf8'),content);
 await assert.rejects(fs.stat(path.join(project.realPath,'app/index.html')),{code:'ENOENT'});
 const result=await coding.getCodingBuildResult(task.id,'index.html');
 assert.equal(result.state,'applied');
 assert.equal(result.website?.path,'index.html');
 assert.equal(result.file?.text,content);
});
for(const [text,file,content] of [
 ['Build a JavaScript-only add(a,b) function in app/add.js. No HTML.','app/add.js','function add(a,b){return a+b;}\n'],
 ['Build a Python CLI in app/calc.py.','app/calc.py','print(2 + 3)\n'],
 ['Build a React project with app/App.jsx.','app/App.jsx','export default function App(){return null;}\n'],
] as const)test(`explicit technology remains the exact bound request: ${text}`,async()=>{
 await area();const {system,task}=await admit(text,file,content);
 assert.match(system,/explicit.*language.*file.*platform.*framework.*take precedence/i);
 assert.match(system,/function.*library.*CLI.*Python.*native.*React/i);
 assert.doesNotMatch(system,/Use classic-script dependency-free files\./);
 assert.deepEqual(task.changedFiles,[file]);assert.equal(task.binding!.candidate.entries.some(e=>e.path==='app/index.html'),false);
 // Scripted bytes prove custody/format compatibility, not the real model obeying the exception.
});
test('revision keeps the retained non-browser draft and receives no fresh-app default',async()=>{
 await area();const first=await admit('Build a JavaScript-only function in app/add.js.','app/add.js','function add(a,b){return a+b;}\n');
 const before=await fs.readFile(path.join(first.task.worktreePath!,'app/add.js'));
 const child=await admit('Add subtraction to the existing JavaScript calculator.','app/add.js','function add(a,b){return a+b;}\nfunction subtract(a,b){return a-b;}\n',first.input.conversationId);
 assert.doesNotMatch(child.system,/usable.*offline browser app/i);assert.ok(child.task.build?.version===2&&first.task.build?.version===2);assert.equal(child.task.build.draft.id,first.task.build.draft.id);assert.equal(child.task.build.draft.revision,2);assert.equal(child.task.build.draft.revisionFrom!.taskId,first.task.id);assert.equal(child.task.baseCommit,first.task.baseCommit);assert.deepEqual(await fs.readFile(path.join(first.task.worktreePath!,'app/add.js')),before);
 await assert.rejects(coding.reviewTask(first.task.id,'approve','',first.task.binding!.digest),/superseded|head/);
});
test('an imported existing Python project receives no new-app default',async()=>{
 const f=await fixture();await fs.writeFile(path.join(f.repo,'src/calc.py'),'print(2 + 3)\n');await git(f.repo,'add','src/calc.py');await git(f.repo,'commit','-m','Existing Python technology');
 responses.push({action:'READ',path:'src/calc.py'},{action:'WRITE',path:'src/calc.py',text:'print(3 + 4)\n'},{action:'FINAL',summary:'Scripted existing-project edit.'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Edit the existing calculator to use 3 and 4.'});assert.equal(task.status,'review_ready',JSON.stringify(task.error));assert.doesNotMatch(calls[0][0].content,/usable.*offline browser app/i);assert.deepEqual(task.changedFiles,['src/calc.py']);assert.equal(task.prompt,'Edit the existing calculator to use 3 and 4.');
});
test('normal non-Build conversation persists Chat and causes zero Coding effects',async()=>{
 const {root}=await fixture();
 const start=roleObservations.length;
 const input=await turn('Please explain how calculators work.');
 proposalReplies.push(JSON.stringify({version:2,route:'chat',reason:'Scripted text reply.'}),'A calculator evaluates arithmetic.');
 const result=await route(input);
 assert.equal(result.status,'completed');
 assert.equal(result.assistant.content,'A calculator evaluates arithmetic.');
 assert.deepEqual(roleObservations.slice(start), [['coding',{
  access:input.access,conversationId:input.conversationId,scopeKey:studioModelScope(await rootIdentity(root)),
 }]]);
 assert.equal(calls.length,0);
 assert.equal((await coding.listStatus()).tasks.length,0);
 assert.equal((await permissions.readManagedArea()).area,null);
 const stored=(await conversations.loadWorkspace('user')).workspace.conversations.find(c=>c.id===input.conversationId)!;assert.equal(stored.messages.at(-1)!.content,'A calculator evaluates arithmetic.');assert.equal(stored.messages[0].workRef,undefined);
});

test('ordinary zeroOS conversation retains the Chat role without Coding scope',async()=>{
 await fixture();
 const start=roleObservations.length;
 const input=await turn('Please explain arithmetic.',undefined,'zeroos');
 proposalReplies.push('Arithmetic is the study of numbers.');
 const result=await route({...input,version:1});
 assert.equal(result.status,'completed');
 assert.deepEqual(roleObservations.slice(start), [['chat',undefined]]);
});
