import assert from 'node:assert/strict';
import {test, after, mock} from 'node:test';
const preview=await import('./codingBuildPreview.js');
let dispatches=0;
const stopped=preview.createBuildPreviewOpener(async()=>{dispatches++;return {stdout:''};},'darwin');
mock.module(new URL('./codingBuildPreview.ts',import.meta.url).href,{namedExports:{...preview,openBuildPreview:stopped}});
const {coding,fixture,home,fs,path,responses,config}=await import('./codingBuild.fixture.js');
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
test('legacy opener always refuses before reading paths, invoking checkpoints or dispatching',async()=>{
 let checked=0;
 await assert.rejects(stopped({worktree:'/unavailable/generated-app',checkpoint:async()=>{checked++;}}),/Preview.*disabled/i);
 assert.equal(checked,0);assert.equal(dispatches,0);
});
test('valid bound candidate and stale direct/API Preview refuse without store writes or losing Review/Apply',async()=>{
 await fixture();const project=await coding.createCodingBuildProject({destination:home,name:'disabled-preview'});
 responses.push({action:'CREATE',path:'app/index.html',text:'<h1>Retained HTML</h1>'},{action:'FINAL',summary:'Unverified tests passed.'});
 const task=await coding.createCodingBuildTask({projectId:project.id,prompt:'Create retained HTML'});assert.equal(task.status,'review_ready');assert.ok(task.binding);
 const file=path.join((await config.readConfig()).dataRoot,'coding/store.json'),before=await fs.readFile(file);
 await assert.rejects(coding.previewCodingBuildTask(task.id,true),error=>error instanceof coding.CodingControlRefusal&&error.status===409&&/Preview.*disabled/i.test(error.message));
 const {handle}=await import('./routes/coding.js');let status=0,body:unknown;
 await handle({req:{method:'POST'},res:{},url:new URL('http://localhost/coding/tasks/preview'),readJson:async()=>({id:task.id,confirm:true,url:'https://example.invalid',path:task.worktreePath}),sendJson:(_res:unknown,s:number,b:unknown)=>{status=s;body=b;}} as unknown as import('./routes/types.js').RouteContext);
 assert.equal(status,409);assert.match(JSON.stringify(body),/Preview.*disabled/i);assert.equal(dispatches,0);assert.deepEqual(await fs.readFile(file),before);
 const page=await coding.getCodingBuildTaskPage(task.id);assert.equal(page.task!.previewAvailable,false);assert.equal(page.task!.previewSource,undefined);assert.equal(page.task!.runCount,0);assert.ok((await coding.getCodingBuildCandidatePage(task.id)).text.includes('Retained HTML'));
 await coding.reviewTask(task.id,'approve','',task.binding!.digest);const applied=await coding.mergeTask(task.id,task.binding!.digest);assert.equal(applied.status,'merged');assert.equal(dispatches,0);
});
