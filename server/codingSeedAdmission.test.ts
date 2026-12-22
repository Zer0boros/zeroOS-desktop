import assert from 'node:assert/strict';import {test} from 'node:test';
import {coding,fixture,fs,path,home,responses,calls} from './codingBuild.fixture.js';
const c=await import('./conversations.js');
test('Save elsewhere creates one separately approved seed in a new chat without model dispatch or source mutation',async()=>{
 await fixture();const project=await coding.createCodingBuildProject({destination:home,name:'source'});let w=(await c.loadWorkspace('user')).workspace;
 const created=await c.createConversation({version:1,operationId:'source-chat',access:'user',expectedRevision:w.revision,experience:'zer0',projectId:null});w=(await c.loadWorkspace('user')).workspace;const rows=structuredClone(w.conversations);rows.find(x=>x.id===created.conversationId)!.messages.push({id:'source-turn',role:'user',content:'Build a furniture page',createdAt:Date.now()});w=await c.saveWorkspace('user',rows,created.conversationId,w.revision);
 const input={access:'user' as const,conversationId:created.conversationId,userMessageId:'source-turn',requestId:'source-request',expectedRevision:w.revision};w=await c.associateConversationCodingProject(input,project.id);input.expectedRevision=w.revision;
 const issued=await c.publishConversationCodingWork(input);responses.push({action:'CREATE',path:'app/index.html',text:'<!doctype html><p>Furniture</p>'},{action:'FINAL',summary:'done'});const source=await coding.submitConversationCodingTask(issued.reservation,false);assert.equal(source.status,'review_ready');
 const sourceBytes=await fs.readFile(path.join(source.worktreePath!,'app/index.html'),'utf8'),before=JSON.stringify(source),modelCalls=calls.length;
 const adapter=await import('./conversationCodingAdapter.js') as unknown as {saveCodingElsewhere?:(r:object)=>Promise<any>};assert.equal(typeof adapter.saveCodingElsewhere,'function');
 const proposal=await (await import('./conversationCodingAdapter.js')).proposeSaveCodingElsewhere('user',created.conversationId,source.id);
 const request={version:1,...proposal,access:'user',conversationId:created.conversationId,destination:home,name:'saved'};
 const result=await adapter.saveCodingElsewhere!(request);assert.notEqual(result.newConversationId,created.conversationId);const task=(await coding.listStatus()).tasks.find(t=>t.id===result.taskId)!;assert.equal(task.status,'review_ready');assert.equal(task.build?.version,3);assert.equal((task.build as any).draft.revision,1);assert.equal(task.review,undefined);assert.equal(calls.length,modelCalls);assert.equal(await fs.readFile(path.join(task.worktreePath!,'app/index.html'),'utf8'),sourceBytes);assert.equal(JSON.stringify((await coding.listStatus()).tasks.find(t=>t.id===source.id)),before);
 const duplicate=await adapter.saveCodingElsewhere!(request);assert.equal(duplicate.taskId,task.id);assert.equal((await coding.listStatus()).tasks.length,2);assert.equal(calls.length,modelCalls);
 await assert.rejects(adapter.saveCodingElsewhere!({...request,name:'changed'}),/identity|conflict/i);
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');
 for(const [name,commit]of [['run34','62223bde6927be3a07f791d7fd9fd105e1568f24'],['run30','b5032d518a6c633442cba6bf7e18e6792f1fd228'],['run16','f1fb2c5f350fda0b24706506bac0d7792ab42d35']]){const result=await promisify(execFile)(process.execPath,['--experimental-test-module-mocks','--import','tsx','server/codingSeedOldReader.worker.ts',(process.env.ZEROOS_QUALIFICATION_READERS ? path.join(process.env.ZEROOS_QUALIFICATION_READERS,name) : '/private/tmp/zer0-run35-old-'+name+'-20261013'),commit,project.realPath],{env:{...process.env,HOME:home},timeout:30000});console.log(result.stdout.trim());}

});
