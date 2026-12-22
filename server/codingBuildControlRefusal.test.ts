import assert from 'node:assert/strict';
import {test,after} from 'node:test';
import {coding,fixture,fs,home,responses,controls} from './codingBuild.fixture.js';
const {handle}=await import('./routes/coding.js');
import type {RouteContext} from './routes/types.js';
after(async()=>{await coding.prepareForShutdown();await fs.rm(home,{recursive:true,force:true});});
async function route(action:string,body:object){let status=500,data:unknown;try{await handle({req:{method:'POST'},res:{},url:new URL('http://localhost/coding/tasks/'+action),readJson:async()=>body,sendJson:(_res:unknown,code:number,value:unknown)=>{status=code;data=value;}} as unknown as RouteContext);}catch(error){data={ok:false,error:{message:error instanceof Error?error.message:String(error)}};}return {status,data};}
test('R4-1 real busy Owner controls are definite pre-effect conflicts and exact active task can still Stop',async()=>{
 assert.ok((await import('./config.js')).configFilePath().startsWith(home+'/'));
 const f=await fixture();responses.push({action:'CREATE',path:'src/a.txt',text:'a\n'},{action:'FINAL',summary:'A ready'});
 const a=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build A'});
 assert.equal(a.status,'review_ready');
 let entered!:()=>void,release!:()=>void;const held=new Promise<void>(r=>release=r),started=new Promise<void>(r=>entered=r);
 controls.hold=async signal=>{entered();await held;signal.throwIfAborted();};responses.push({action:'FINAL',summary:'B'});
 const b=await coding.submitCodingBuildTask({projectId:f.project.id,prompt:'Build B running'});await started;
 try{
  const file=(await import('node:path')).join(f.root,'coding/store.json');const before=await fs.readFile(file);
  for(const action of ['preview','review','merge','discard','build']){
   const result=await route(action,{id:a.id,projectId:f.project.id,prompt:'Build busy request',confirm:true,decision:'approve',candidateDigest:a.binding!.digest});
   assert.equal(result.status,409,action+' must be a definite busy refusal');
   assert.deepEqual(await fs.readFile(file),before,'busy control has no durable effect');
  }
 }finally{release();await coding.cancelTask(b.id);controls.hold=undefined;}
 const status=await coding.listStatus();assert.equal(status.tasks.find(t=>t.id===b.id)?.status,'cancelled');assert.equal(status.tasks.find(t=>t.id===a.id)?.status,'review_ready');
});
