import assert from 'node:assert/strict';
import {after,mock,test} from 'node:test';
const actual=await import('./codingBuildPreview.js');let attempts=0;
mock.module(new URL('./codingBuildPreview.ts',import.meta.url).href,{namedExports:{...actual,openBuildPreview:actual.createBuildPreviewOpener(async()=>{attempts++;throw new Error('Synthetic native dispatch outcome unknown');},'darwin')}});
const {coding,fixture,fs,path,home,responses,config}=await import('./codingBuild.fixture.js');
const {handle}=await import('./routes/coding.js');
assert.ok(config.configFilePath().startsWith(home+path.sep));
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
test('Preview API is a definite pre-effect refusal for valid, missing, unconfirmed and rejected requests',async()=>{
 await fixture();const project=await coding.createCodingBuildProject({destination:home,name:'refusal-preview'});
 responses.push({action:'CREATE',path:'app/index.html',text:'<h1>Preview</h1>'},{action:'FINAL',summary:'done'});
 const task=await coding.createCodingBuildTask({projectId:project.id,prompt:'Build synthetic preview'});assert.equal(task.status,'review_ready');
 async function route(id:string,confirm:boolean){let status=500;try{await handle({req:{method:'POST'},res:{},url:new URL('http://localhost/coding/tasks/preview'),readJson:async()=>({id,confirm}),sendJson:(_res:unknown,code:number)=>status=code} as unknown as import('./routes/types.js').RouteContext);}catch{/* same ordinary untyped-error 500 frontier as server/index */}return status;}
 const before=await fs.readFile(path.join((await config.readConfig()).dataRoot,'coding/store.json'));
 assert.equal(await route(task.id,false),409);assert.equal(await route('task_missing',true),409);assert.equal(attempts,0);
 assert.equal(await route(task.id,true),409);assert.equal(attempts,0);assert.deepEqual(await fs.readFile(path.join((await config.readConfig()).dataRoot,'coding/store.json')),before);
 await coding.reviewTask(task.id,'reject');assert.equal(await route(task.id,true),409);assert.equal(attempts,0);
});
