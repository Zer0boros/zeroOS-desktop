import assert from 'node:assert/strict';import {test,mock,after} from 'node:test';import * as child from 'node:child_process';import {promisify} from 'node:util';
const real=promisify(child.execFile),launches:string[][]=[];
const fake=Object.assign((...args:Parameters<typeof child.execFile>)=>child.execFile(...args),{[promisify.custom]:(file:string,args:string[],options:object)=>{if(file!=='/usr/bin/open')return real(file,args,options);launches.push(args);return Promise.resolve({stdout:'',stderr:''});}});
mock.module('node:child_process',{namedExports:{...child,execFile:fake},defaultExport:{...child,execFile:fake}});
const {fixture,coding,permissions}=await import('./codingBuild.fixture.js');const {projects}=await import('./projects.js');after(async()=>coding.prepareForShutdown());
test('Reveal accepts only exact linked registered directory and explicit gesture; stale, forged and revoked calls do not dispatch',async()=>{
 const f=await fixture(),p=await projects.create({name:'Reveal'},0),source=await import('./projectSources.js');await source.changeProjectSources({version:1,operationId:'link',projectId:p.id,expectedRevision:1,op:'attach',codingProjectId:f.project.id});const current=await projects.list(),input={version:1,projectId:p.id,sourceId:current.projects[0].sourceLinks![0].id,expectedRevision:current.revision,confirm:true};
 const reveal=(source as any).revealProjectDirectory;assert.equal(typeof reveal,'function');
 for(const raw of [{...input,confirm:false},{...input,path:'/tmp/evil.html'},{...input,expectedRevision:0},{...input,sourceId:'missing'}])await assert.rejects(reveal(raw));assert.equal(launches.length,0);
 await reveal(input);assert.deepEqual(launches,[['-R','--',f.repo]]);
 await permissions.revokeProject(f.project.id);await assert.rejects(reveal(input),/grant|permission/i);assert.equal(launches.length,1);
});
test('Reveal must refuse source detachment completed during its final repository observation',async()=>{
 const f=await fixture(),p=await projects.create({name:'Concurrent reveal'},0),source=await import('./projectSources.js');
 await source.changeProjectSources({version:1,operationId:'link-race',projectId:p.id,expectedRevision:1,op:'attach',codingProjectId:f.project.id});
 const current=await projects.list(),sourceId=current.projects[0].sourceLinks![0].id;
 const candidate=await import('./codingCandidate.js');let observations=0,detached=false;
 const replacement=mock.module(new URL('./codingCandidate.ts',import.meta.url).href,{namedExports:{...candidate,codingRepositoryIdentity:async(...args:Parameters<typeof candidate.codingRepositoryIdentity>)=>{
  const result=await candidate.codingRepositoryIdentity(...args);
  if(++observations===2){await source.changeProjectSources({version:1,operationId:'detach-race',projectId:p.id,expectedRevision:current.revision,op:'detach',sourceId});detached=true;}
  return result;
 }}});
 const before=launches.length;let refused=false;
 try{await source.revealProjectDirectory({version:1,projectId:p.id,sourceId,expectedRevision:current.revision,confirm:true});}catch{refused=true;}finally{replacement.restore();}
 assert.equal(detached,true,'the real Projects owner committed the detach before opener dispatch');
 assert.equal((await projects.list()).projects[0].sourceLinks?.length,0);
 assert.equal(refused,true,`Expected refusal after committed detach; intercepted launches=${launches.length-before}`);
 assert.equal(launches.length,before,'detached source must never dispatch');
});
test('dirty approved directory remains Reveal-eligible without changing files or grant',async()=>{
 const {fs,path}=await import('./codingBuild.fixture.js');const f=await fixture(),p=await projects.create({name:'Dirty'},0),source=await import('./projectSources.js');
 await source.changeProjectSources({version:1,operationId:'dirty-link',projectId:p.id,expectedRevision:1,op:'attach',codingProjectId:f.project.id});
 await fs.writeFile(path.join(f.repo,'src/base.txt'),'Owner uncommitted edit\n');const grant=await fs.readFile(path.join(f.root,'permissions/store.json'));const listed=await projects.list();
 await source.revealProjectDirectory({version:1,projectId:p.id,sourceId:listed.projects[0].sourceLinks![0].id,expectedRevision:listed.revision,confirm:true});
 assert.equal(await fs.readFile(path.join(f.repo,'src/base.txt'),'utf8'),'Owner uncommitted edit\n');assert.deepEqual(await fs.readFile(path.join(f.root,'permissions/store.json')),grant);
});
test('PE revoke or changed grant during final Project read prevents opener dispatch',async()=>{
 for(const action of ['revoke','change'] as const){
 const f=await fixture(),p=await projects.create({name:action},0),source=await import('./projectSources.js');await source.changeProjectSources({version:1,operationId:action,projectId:p.id,expectedRevision:1,op:'attach',codingProjectId:f.project.id});const listed=await projects.list();
 const original=projects.list;let count=0;
 projects.list=async()=>{const result=await original();if(++count===2){if(action==='revoke')await permissions.revokeProject(f.project.id);else await permissions.grantProject({projectId:f.project.id,path:f.repo,allowedRoots:['src']});}return result;};
 const before=launches.length;
 try{await assert.rejects(source.revealProjectDirectory({version:1,projectId:p.id,sourceId:listed.projects[0].sourceLinks![0].id,expectedRevision:listed.revision,confirm:true}));}finally{projects.list=original;}
 assert.equal(count,2);assert.equal(launches.length,before);
 }
});
test('Project boundary orders concurrent detachment after valid dispatch, never inside validation-dispatch gap',async()=>{
 const f=await fixture(),p=await projects.create({name:'Ordered'},0),source=await import('./projectSources.js');await source.changeProjectSources({version:1,operationId:'ordered',projectId:p.id,expectedRevision:1,op:'attach',codingProjectId:f.project.id});const listed=await projects.list(),sourceId=listed.projects[0].sourceLinks![0].id;
 const original=projects.list;let count=0,detach:Promise<unknown>|undefined,detached=false;const before=launches.length;
 projects.list=async()=>{const result=await original();if(++count===2){detach=source.changeProjectSources({version:1,operationId:'detach',projectId:p.id,expectedRevision:listed.revision,op:'detach',sourceId}).then(()=>{detached=true;});assert.equal(detached,false);}return result;};
 try{await source.revealProjectDirectory({version:1,projectId:p.id,sourceId,expectedRevision:listed.revision,confirm:true});assert.equal(launches.length,before+1);await detach;}finally{projects.list=original;}
 assert.equal(detached,true);assert.equal((await projects.list()).projects[0].sourceLinks?.length,0);assert.equal((await permissions.authorize('coding.task.create',f.project.id)).allowed,true,'detach is not grant revocation');
});
test('directory substitution during final owner observation refuses without dispatch',async()=>{
 const {fs}=await import('./codingBuild.fixture.js');const f=await fixture(),p=await projects.create({name:'Substitution'},0),source=await import('./projectSources.js');
 await source.changeProjectSources({version:1,operationId:'substitution',projectId:p.id,expectedRevision:1,op:'attach',codingProjectId:f.project.id});const listed=await projects.list();
 const original=projects.list;let count=0;const before=launches.length;
 projects.list=async()=>{const result=await original();if(++count===2){await fs.rename(f.repo,f.repo+'-preserved');await fs.mkdir(f.repo);}return result;};
 try{await assert.rejects(source.revealProjectDirectory({version:1,projectId:p.id,sourceId:listed.projects[0].sourceLinks![0].id,expectedRevision:listed.revision,confirm:true}),/identity|changed|ENOENT/i);}finally{projects.list=original;}
 assert.equal(count,2);assert.equal(launches.length,before);
});
