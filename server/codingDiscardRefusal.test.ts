import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {EventEmitter} from 'node:events';
import {PassThrough,Writable} from 'node:stream';
import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import type {RouteContext} from './routes/types.js';
import type {NavigationController} from '../src/zer0/state/presentation.js';
// Guard before side-effectful fixture/consumer imports. No live-store cleanup.
assert.match(os.homedir(),/^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/);
assert.ok(process.env.XDG_CONFIG_HOME?.startsWith(path.dirname(os.homedir())+'/'));
const {coding,config,fs,controls,sessions,permissions,git}=await import('./codingBuild.fixture.js');
assert.match(config.configFilePath(),/^\/private\/tmp\/zeroos-validate-safe-[^/]+\/tmp\/coding-build-[^/]+\/\.zeroos\/config.json$/);
const {setup,script}=await import('./scopedSave.fixture.js');
const {WorkerChannel}=await import('./mlxWorkerChannel.js');
const {handle}=await import('./routes/coding.js');
const {BuildClient}=await import('../src/zer0/api/buildClient.js');
const {BuildController}=await import('../src/zer0/state/buildController.js');
const refusal='Discard was not performed. The Build remains unresolved because Runtime work is live or unconfirmed.';
type Receipt={posts:number;code?:number;error?:string};
// In-memory route transport. The outer catch matches index.ts; no network/listener.
function client(record:Receipt,lose=false){return new BuildClient((async(input,init)=>{
 const url=new URL(String(input));let code=0,body:unknown;
 if(url.pathname==='/coding/tasks/discard')record.posts++;
 try{await handle({req:{method:init?.method??'GET'},res:{},url,readJson:async()=>JSON.parse(String(init?.body??'{}')) as Record<string,unknown>,sendJson:(_r:Parameters<RouteContext['sendJson']>[0],status:number,value:unknown)=>{code=status;body=value;}} as unknown as RouteContext);}
 catch(error){code=500;body={ok:false,error:{message:error instanceof Error?error.message:'Internal server error'}};}
 if(url.pathname==='/coding/tasks/discard'){
  record.code=code;record.error=(body as {error?:{message?:string}})?.error?.message;
  if(lose)throw new TypeError('Synthetic lost response');
 }
 return new Response(JSON.stringify(body),{status:code||500});
}) as typeof fetch);}
async function controller(id:string,record:Receipt,lose=false){
 const navigation={getSnapshot:()=>({connection:{status:'online',observation:{serviceAdmissionOpen:true,acceptingAIRequests:false}},screen:'task'}),subscribe:()=>()=>{}} as unknown as NavigationController;
 const build=new BuildController(navigation,client(record,lose),{set:()=>0 as never,clear:()=>{}});build.setConversationMode(true);await build.selectTask(id);assert.equal(build.getSnapshot().task?.id,id);return build;
}
async function ready(){const f=await setup();script('<p>candidate</p>\n');const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Synthetic retained candidate'});assert.equal(task.status,'review_ready');return {...f,task};}

test('P3-S5-03 unresolved pre-effect Discard returns409 with unchanged bytes and no uncertain latch',async()=>{
 const f=await setup();controls.hold=async()=>{throw Error('MLX worker timed out');};
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Synthetic timeout before changes'});controls.hold=undefined;
 assert.equal(task.status,'failed');assert.equal(task.build?.stopReason,'provider_unconfirmed');
 const paths=[path.join(f.root,'coding/store.json'),path.join(f.root,'agent-sessions/store.json'),path.join(f.repo,'index.html'),path.join(task.worktreePath!,'index.html')];
 const before=await Promise.all(paths.map(p=>fs.readFile(p)));const record:Receipt={posts:0},build=await controller(task.id,record);
 try{build.prepareAction('discard');await build.confirmAction();assert.equal(record.code,409);assert.equal(record.error,refusal);assert.equal(build.getSnapshot().uncertain,null);assert.equal(build.getSnapshot().error,refusal);await build.refresh();assert.equal(build.getSnapshot().uncertain,null);assert.equal(record.posts,1);
 const after=await Promise.all(paths.map(p=>fs.readFile(p)));after.forEach((v,i)=>assert.deepEqual(v,before[i]));assert.equal(coding.codingActualOperationPending(),false);
 }finally{build.dispose();}
 await assert.rejects(sessions.closeAgentSessionAdmission(f.root),/unconfirmed/);
});
test('P3-S5-03 a plain error with the same wording remains500 and uncertain',async t=>{
 const f=await ready(),read=fs.readFile.bind(fs),record:Receipt={posts:0},build=await controller(f.task.id,record);
 t.mock.method(fs,'readFile',async(...args:Parameters<typeof fs.readFile>)=>{if(String(args[0])===path.join(f.root,'agent-sessions/store.json'))throw Error('Coding interruption Runtime work remains live or unconfirmed.');return read(...args);});
 try{build.prepareAction('discard');await build.confirmAction();assert.equal(record.code,500);assert.equal(build.getSnapshot().uncertain?.action,'discard');assert.equal(await read(path.join(f.task.worktreePath!,'index.html'),'utf8'),'<p>candidate</p>\n');assert.equal(record.posts,1);}finally{build.dispose();}
});
test('P3-S5-03 settled successful candidate retains permitted Discard behavior',async()=>{
 const f=await ready(),runtimeFile=path.join(f.root,'agent-sessions/store.json'),before=await fs.readFile(runtimeFile),record:Receipt={posts:0},build=await controller(f.task.id,record);
 try{build.prepareAction('discard');await build.confirmAction();assert.equal(record.code,200);assert.equal(build.getSnapshot().task?.status,'discarded');assert.equal(build.getSnapshot().uncertain,null);assert.equal(await fs.stat(f.task.worktreePath!).then(()=>true,()=>false),false);assert.deepEqual(await fs.readFile(runtimeFile),before);assert.equal(await fs.readFile(path.join(f.repo,'index.html'),'utf8'),'<p>before</p>\n');assert.equal(await git(f.repo,'status','--porcelain'),'');}finally{build.dispose();}
});
test('P3-S5-03 correlated settled cancellation still permits Discard',async()=>{
 const f=await setup();let entered!:()=>void;const waiting=new Promise<void>(r=>{entered=r;});
 controls.hold=async signal=>{
  const stdout=new PassThrough();let generation:Record<string,unknown>;
  const stdin=new Writable({write(bytes,_encoding,done){const wire=JSON.parse(String(bytes));if(wire.op==='chat'){generation=wire;queueMicrotask(entered);}else if(wire.op==='cancel'){stdout.write(JSON.stringify({...wire,ok:true,cancelled:true})+'\n');stdout.write(JSON.stringify({...generation,ok:false,cancelled:true,error:'Generation cancelled'})+'\n');}done();}});
  const child=Object.assign(new EventEmitter(),{stdin,stdout,stderr:new PassThrough()});const channel=new WorkerChannel(child as unknown as ChildProcessWithoutNullStreams,()=>assert.fail('Valid cancellation must not retire channel'));
  await channel.request({op:'chat',mode:'coding'},10000,signal);
 };
 const queued=await coding.submitCodingBuildTask({projectId:f.project.id,prompt:'Synthetic correlated cancellation'});await waiting;await coding.cancelTask(queued.id);controls.hold=undefined;
 const runtimeFile=path.join(f.root,'agent-sessions/store.json'),before=await fs.readFile(runtimeFile);const record:Receipt={posts:0},build=await controller(queued.id,record);
 try{build.prepareAction('discard');await build.confirmAction();assert.equal(record.code,200);assert.equal(build.getSnapshot().uncertain,null);assert.equal(build.getSnapshot().task?.status,'discarded');assert.deepEqual(await fs.readFile(runtimeFile),before);assert.equal(await git(f.repo,'status','--porcelain'),'');}finally{build.dispose();}
});
test('P3-S5-03 lost successful Discard response stays uncertain across refresh without retry',async()=>{
 const f=await ready(),record:Receipt={posts:0},build=await controller(f.task.id,record,true);
 try{build.prepareAction('discard');await build.confirmAction();assert.equal(record.code,200);assert.equal(build.getSnapshot().uncertain?.action,'discard');await build.refresh();assert.equal(build.getSnapshot().task?.status,'discarded');assert.equal(build.getSnapshot().uncertain?.action,'discard');build.prepareAction('discard');await build.confirmAction();assert.equal(record.posts,1);}finally{build.dispose();}
});
test('P3-S5-03 partial filesystem effect still returns500 and retains uncertainty',async t=>{
 const f=await ready(),rm=fs.rm.bind(fs),record:Receipt={posts:0},build=await controller(f.task.id,record);let effect=false;
 t.mock.method(fs,'rm',async(...args:Parameters<typeof fs.rm>)=>{const result=await rm(...args);if(String(args[0])===path.join(f.task.worktreePath!,'index.html')){effect=true;throw Error('Synthetic failure after candidate-file removal');}return result;});
 try{build.prepareAction('discard');await build.confirmAction();assert.equal(effect,true);assert.equal(record.code,500);assert.equal(build.getSnapshot().uncertain?.action,'discard');assert.equal(await fs.stat(path.join(f.task.worktreePath!,'index.html')).then(()=>true,()=>false),false);assert.equal(await fs.readFile(path.join(f.repo,'index.html'),'utf8'),'<p>before</p>\n');}finally{build.dispose();}
});
test('P3-S5-03 revoked authority still denies reads/re-enrollment and preserves source',async()=>{
 const f=await ready();await permissions.revokeProject(f.project.id);const state=await coding.scopedAccessStatus(),file=path.join(f.root,'coding/store.json'),before=await fs.readFile(file);
 await assert.rejects(coding.getCodingBuildTaskPage(f.task.id),/authority unavailable/);await assert.rejects(coding.enrollScopedProject({version:1,path:f.repo,locationId:f.location.id,expectedPeRevision:state.peRevision,reallow:true}),/Settle existing project work/);
 assert.equal((await permissions.authorize('coding.task.create',f.project.id)).allowed,false);assert.deepEqual(await fs.readFile(file),before);assert.equal(await fs.readFile(path.join(f.task.worktreePath!,'index.html'),'utf8'),'<p>candidate</p>\n');assert.equal(await git(f.repo,'status','--porcelain'),'');
});
test('P3-S5-03 publication failure after worktree removal stays500 and uncertain',async t=>{
 const f=await ready(),rename=fs.rename.bind(fs),record:Receipt={posts:0},build=await controller(f.task.id,record);let failed=false;
 t.mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{if(String(args[1])===path.join(f.root,'coding/store.json')){failed=true;throw Error('Synthetic discard publication failure');}return rename(...args);});
 try{build.prepareAction('discard');await build.confirmAction();assert.equal(failed,true);assert.equal(record.code,500);assert.equal(build.getSnapshot().uncertain?.action,'discard');assert.equal(await fs.stat(f.task.worktreePath!).then(()=>true,()=>false),false);assert.equal(await fs.readFile(path.join(f.repo,'index.html'),'utf8'),'<p>before</p>\n');}finally{build.dispose();}
});
