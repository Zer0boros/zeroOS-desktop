import assert from 'node:assert/strict';
import actualFs from 'node:fs/promises';
import {mock,test} from 'node:test';
import type {RouteContext} from './routes/types.js';
let scaffoldFailure=false,refFailure=false;
const writeFile:typeof actualFs.writeFile=async(file,...args)=>{
 if(scaffoldFailure&&String(file).endsWith('/app/README.md'))throw new Error('injected scaffold write failure');
 return actualFs.writeFile(file,...args);
};
mock.module('node:fs/promises',{defaultExport:{...actualFs,writeFile},namedExports:{...actualFs,writeFile}});
const actualGit=await import('./codingGit.js');
mock.module(new URL('./codingGit.ts',import.meta.url).href,{namedExports:{...actualGit,runCodingGit:async(...args:Parameters<typeof actualGit.runCodingGit>)=>{
 if(refFailure&&args[1][0]==='update-ref')throw new Error('injected saved ref publication failure');
 return actualGit.runCodingGit(...args);
}}});
const {coding,fixture,fs,path,git,responses,home,permissions}=await import('./codingBuild.fixture.js');
async function projectFixture(){const f=await fixture();const project=await coding.createCodingBuildProject({destination:home,name:'created-'+Math.random().toString(16).slice(2)});return {...f,project,repo:project.realPath};}
async function reviewed(){const f=await projectFixture();responses.push({action:'CREATE',path:'app/new.txt',text:'approved\n'},{action:'FINAL',summary:'ready'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Create a text file'});assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 await coding.reviewTask(task.id,'approve','',task.binding!.digest);return {...f,task};}
test('scaffold write failure leaves explicit partial directory but publishes no registration or grant',async()=>{
 const f=await fixture(),name='partial-'+Math.random().toString(16).slice(2),destination=path.join(home,name);
 const before=(await coding.listStatus()).projects.map(p=>p.id);const grants=(await permissions.status()).grants;
 scaffoldFailure=true;try{await assert.rejects(coding.createCodingBuildProject({destination:home,name}),/partial state.*scaffold write failure/);}finally{scaffoldFailure=false;}
 assert.deepEqual((await coding.listStatus()).projects.map(p=>p.id),before);assert.deepEqual((await permissions.status()).grants,grants);
 assert.ok((await fs.stat(path.join(destination,'.git'))).isDirectory());await assert.rejects(fs.stat(path.join(destination,'app/README.md')),{code:'ENOENT'});
 assert.ok(f.root);
});
test('same-HEAD branch switch refuses created-project Apply before any candidate effect',async()=>{
 const f=await reviewed(),base=await git(f.repo,'rev-parse','HEAD');await git(f.repo,'switch','-c','owner-branch');
 await assert.rejects(coding.mergeTask(f.task.id,f.task.binding!.digest),/provenance|scope|branch/);
 assert.equal(await git(f.repo,'rev-parse','HEAD'),base);assert.equal(await git(f.repo,'status','--porcelain'),'');
 await assert.rejects(fs.stat(path.join(f.repo,'app/new.txt')),{code:'ENOENT'});
 assert.equal((await coding.listStatus()).tasks.find(t=>t.id===f.task.id)!.status,'failed');
});
test('saved-version failure preserves applied files, consumes approval and never retries commit or stages unrelated content',async()=>{
 const f=await reviewed(),base=await git(f.repo,'rev-parse','HEAD');refFailure=true;
 try{await assert.rejects(coding.mergeTask(f.task.id,f.task.binding!.digest),/saved ref publication failure/);}finally{refFailure=false;}
 const failed=(await coding.listStatus()).tasks.find(t=>t.id===f.task.id)!;
 assert.equal(failed.status,'failed');assert.equal(failed.savedVersion,undefined);assert.match(failed.error!.why,/commit-created/);
 assert.equal(await fs.readFile(path.join(f.repo,'app/new.txt'),'utf8'),'approved\n');assert.equal(await git(f.repo,'rev-parse','HEAD'),base);
 assert.equal(await git(f.repo,'diff','--cached','--name-only'),'');
 await fs.writeFile(path.join(f.repo,'owner.txt'),'unrelated\n');await git(f.repo,'add','--','owner.txt');const index=await git(f.repo,'ls-files','--stage');
 await assert.rejects(coding.mergeTask(f.task.id,f.task.binding!.digest),/approval|repeated/);
 assert.equal(await git(f.repo,'rev-list','--count','HEAD'),'1');assert.equal(await git(f.repo,'ls-files','--stage'),index);
});
test('Build project route requires explicit confirmation and PE authorization before creation',async()=>{
 let permit=true;
 mock.module(new URL('./permissions.ts',import.meta.url).href,{namedExports:{...permissions,authorize:async(...args:Parameters<typeof permissions.authorize>)=>permit?permissions.authorize(...args):{allowed:false,reason:'fixture denied'}}});
 const {handle}=await import('./routes/coding.js');await fixture();const name='route-'+Math.random().toString(16).slice(2);
 async function request(confirm:boolean){let code=0;const context={req:{method:'POST'},res:{},url:new URL('http://localhost/coding/projects/build'),sessionSecret:'fixture',readJson:async()=>({destination:home,name,confirm}),sendJson:(_res:unknown,status:number)=>{code=status;},streamUpload:async()=>0} as unknown as RouteContext;assert.equal(await handle(context),true);return code;}
 assert.equal(await request(false),400);await assert.rejects(fs.stat(path.join(home,name)),{code:'ENOENT'});
 permit=false;assert.equal(await request(true),403);await assert.rejects(fs.stat(path.join(home,name)),{code:'ENOENT'});
});
