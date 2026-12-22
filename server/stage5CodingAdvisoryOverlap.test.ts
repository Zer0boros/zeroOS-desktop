import assert from 'node:assert/strict';
import {test,after,mock} from 'node:test';
import {EventEmitter} from 'node:events';
import os from 'node:os';
import path from 'node:path';
import type {RouteContext} from './routes/types.js';
// Eager guard BEFORE fixture/consumer imports or cleanup registration.
assert.match(os.homedir(),/^\/private\/tmp\/zeroos-validate-safe-[^/]+\/home$/,'Run only through the disposable safe runner');
assert.ok(process.env.XDG_CONFIG_HOME?.startsWith(path.dirname(os.homedir())+'/'));
const {coding,fs,home,sessions}=await import('./codingBuild.fixture.js');
const {setup,script}=await import('./scopedSave.fixture.js');
const scanner=await import('./codingSecurity.js');
let beforeScan:((signal:AbortSignal)=>Promise<void>)|undefined;
mock.module(new URL('./codingSecurity.ts',import.meta.url).href,{namedExports:{...scanner,inspectScopedSecuritySnapshot:async(candidate:Parameters<typeof scanner.inspectScopedSecuritySnapshot>[0],signal:AbortSignal)=>{await beforeScan?.(signal);return scanner.inspectScopedSecuritySnapshot(candidate,signal);}}});
const {handle}=await import('./routes/coding.js');
const {dispatchRoutes}=await import('./routes/dispatch.js');
const {ordinaryOperations}=await import('./ordinaryOperations.js');
const {SESSION_HEADER_NAME}=await import('./requestGuard.js');
const {chat,turn}=await import('./managedAutoSave.fixture.js');
const conversations=await import('./conversations.js');
const contracts=await import('./agentSessionContracts.js');
const token='hf_'+'Z'.repeat(25);
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
async function draft(){
 const f=await setup(),conversationId=await chat('stage5-overlap');let w=(await conversations.loadWorkspace('user')).workspace;
 const rows=structuredClone(w.conversations);rows.find(c=>c.id===conversationId)!.messages.push({id:'associate',role:'user',content:'Select project',createdAt:Date.now()});
 w=await conversations.saveWorkspace('user',rows,conversationId,w.revision);
 await conversations.associateConversationCodingProject({access:'user',conversationId,userMessageId:'associate',requestId:'associate',expectedRevision:w.revision},f.project.id);
 const first=await turn(conversationId,'first',f.project);script(`<p>${token}</p>\n`);
 const task=await coding.submitConversationCodingTask(first.issued.reservation,false);assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 const result=await coding.getCodingBuildResult(task.id);ordinaryOperations.open('running');
 const common={id:task.id,access:'user',conversationId,revision:result.revision,candidateDigest:result.candidateDigest};
 return {...f,task,security:{version:2,projectId:f.project.id,...common},review:{version:1,...common}};
}
async function request(pathname:string,body:object){
 const req=Object.assign(new EventEmitter(),{method:'POST',headers:{[SESSION_HEADER_NAME]:'fixture-secret'}}),res=Object.assign(new EventEmitter(),{writableEnded:false});
 let code=0,data:{ok:boolean;data?:{report:{sessionId:string;findings:unknown[]}};error?:{message:string}}|undefined;
 await dispatchRoutes({req,res,url:new URL('http://localhost'+pathname),sessionSecret:'fixture-secret',readJson:async()=>body,sendJson:(_r:unknown,status:number,value:unknown)=>{code=status;data=value as typeof data;res.writableEnded=true;}} as unknown as RouteContext,[handle]);
 return {code,data};
}
test('Stage5: pending Security holds the single Coding reservation against Review and a second Security; repeat succeeds after settlement',async t=>{
 const f=await draft(),provider=(await import('./modelProvider.js')).localMlxProvider;let modelCalls=0;
 for(const method of ['status','countCallerTokens','generateCaller'] as const)t.mock.method(provider as Required<typeof provider>,method,()=>{modelCalls++;throw Error('No model call is expected in this overlap test');});
 let release!:()=>void,entered!:()=>void;const reached=new Promise<void>(resolve=>{entered=resolve;}),held=new Promise<void>(resolve=>{release=resolve;});
 beforeScan=async()=>{entered();await held;};
 const pending=request('/coding/build/security-check',f.security);await reached;
 const review=await request('/coding/build/advisory-review',f.review),second=await request('/coding/build/security-check',f.security);
 assert.notEqual(review.code,200);assert.equal(review.data?.ok,false);assert.notEqual(second.code,200);assert.equal(second.data?.ok,false);
 assert.equal(modelCalls,0,'refused Review must not reach the provider');
 beforeScan=undefined;release();const first=await pending;assert.equal(first.code,200,JSON.stringify(first.data));
 const repeat=await request('/coding/build/security-check',f.security);assert.equal(repeat.code,200,JSON.stringify(repeat.data));
 assert.notEqual(repeat.data!.data!.report.sessionId,first.data!.data!.report.sessionId);assert.equal(modelCalls,0);
 const store=(await (await sessions.openResearchAgentSessions(f.root)).snapshot())!;contracts.parseAgentSessionStore(store);
 const security=store.sessions.filter(s=>contracts.isPhaseSession(s)&&s.roleContract.kind==='security'&&s.roleContract.version===2);
 assert.deepEqual(security.map(s=>s.lifecycle),['completed','completed'],'refused overlap creates no Runtime session');
 assert.ok(!store.sessions.some(s=>contracts.isPhaseSession(s)&&s.roleContract.kind==='review-root'),'refused Review creates no Runtime session');
 assert.ok(!JSON.stringify(store).includes(token));
 const reopened=(await (await sessions.openResearchAgentSessions(f.root)).snapshot())!;assert.deepEqual(reopened.sessions.map(s=>[s.id,s.lifecycle]),store.sessions.map(s=>[s.id,s.lifecycle]),'reopen is inert');
});
