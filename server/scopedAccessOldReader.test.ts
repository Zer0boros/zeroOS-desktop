import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseCodingCandidateGrant} from './agentSessionContracts.js';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {coding,permissions,fixture,fs,path,home,git,config} from './codingBuild.fixture.js';
const exec=promisify(execFile),base='fd7aee8d19f1770cc750ed3346cf6305c46f7961';
test('exact old source reads populated legacy stores but refuses PE6/project v2 before writes, even without tasks',async()=>{
 const f=await fixture(),old=await fs.mkdtemp(path.join(home,'old-reader-')),archive=path.join(old,'source.tar');
 await exec('/usr/bin/git',['archive','--format=tar','-o',archive,base],{cwd:process.cwd()});await exec('/usr/bin/tar',['-xf',archive,'-C',old]);await fs.symlink(await fs.realpath('node_modules'),path.join(old,'node_modules'));
 const files=['permissions/store.json','coding/store.json'];const legacy=await Promise.all(files.map(p=>fs.readFile(path.join(f.root,p))));
 const parent=await fs.mkdtemp(path.join(home,'parent-')),repo=path.join(parent,'app');await fs.mkdir(repo);await fs.writeFile(path.join(repo,'index.html'),'<p>fixture</p>');await git(repo,'init','-b','main');await git(repo,'add','index.html');await git(repo,'commit','-m','fixture');
 const l=await coding.scopedAccessControl({version:1,op:'allow',operationId:'old-reader',expectedPeRevision:(await coding.scopedAccessStatus()).peRevision,path:parent,kind:'recursive-parent',confirm:true});
 await coding.enrollScopedProject({version:1,path:repo,locationId:l.id,expectedPeRevision:(await coding.scopedAccessStatus()).peRevision});
 const forward=await Promise.all(files.map(p=>fs.readFile(path.join(f.root,p))));
 const enrolled=(await coding.scopedAccessStatus()).bindings[0],taskId='task_00000000-0000-4000-8000-000000000001';
 const grant=parseCodingCandidateGrant({version:2,capability:'coding.task.candidate',operation:'generate',policyRef:'coding.task.create',taskId,projectId:enrolled.projectId,submission:{version:1,sha256:'a'.repeat(64)},repository:enrolled.repository,projectPath:repo,roots:[],approvalScope:'b'.repeat(64),grantedAt:enrolled.grantedAt,worktreePath:path.join(f.root,'.zeroos/coding-worktrees',taskId),scopedBinding:enrolled});
 const legacyGrant={...grant,version:1,roots:['index.html']} as Record<string,unknown>;delete legacyGrant.scopedBinding;parseCodingCandidateGrant(legacyGrant);
 const child=path.join(old,'check.mjs');await fs.writeFile(child,`
 import assert from 'node:assert/strict';import fs from 'node:fs/promises';import {mock} from 'node:test';
 mock.module(new URL('./server/supervisor.ts',import.meta.url).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})}});
 const pe=await import('./server/permissions.ts'),coding=await import('./server/codingAgent.ts'),runtime=await import('./server/agentSessionContracts.ts');
 runtime.parseCodingCandidateGrant(JSON.parse(process.env.SCOPED_LEGACY_GRANT));assert.throws(()=>runtime.parseCodingCandidateGrant(JSON.parse(process.env.SCOPED_GRANT)),/unknown|unsupported/);
 const paths=JSON.parse(process.env.SCOPED_FILES),before=await Promise.all(paths.map(p=>fs.readFile(p)));const forward=process.env.SCOPED_FORWARD==='1';
 if(forward){assert.throws(()=>pe.parsePermissionStore(JSON.parse(before[0])),/unsupported/);assert.throws(()=>coding.parseCodingStore(JSON.parse(before[1])),/allowedRoots/);await assert.rejects(pe.grantProject({projectId:'unused',path:process.env.SCOPED_REPO,allowedRoots:['app']}),/unsupported/);await assert.rejects(coding.listStatus(),/allowedRoots/);await assert.rejects(coding.registerProject({path:process.env.SCOPED_REPO,allowedRoots:['index.html']}),/allowedRoots/);}
 else{pe.parsePermissionStore(JSON.parse(before[0]));coding.parseCodingStore(JSON.parse(before[1]));await pe.status();await coding.listStatus();}
 for(let i=0;i<paths.length;i++)assert.deepEqual(await fs.readFile(paths[i]),before[i]);console.log(forward?'forward refused unchanged':'legacy read unchanged');
 `);
 for(const [values,isForward] of [[legacy,false],[forward,true]] as const){for(let i=0;i<files.length;i++)await fs.writeFile(path.join(f.root,files[i]),values[i]);const result=await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx',child],{cwd:old,env:{...process.env,HOME:home,SCOPED_FILES:JSON.stringify(files.map(p=>path.join(f.root,p))),SCOPED_FORWARD:isForward?'1':'0',SCOPED_REPO:repo,SCOPED_GRANT:JSON.stringify(grant),SCOPED_LEGACY_GRANT:JSON.stringify(legacyGrant)}});assert.match(result.stdout,isForward?/forward refused unchanged/:/legacy read unchanged/);}
 // Fresh same-source process reads the same grant; no dispatch or mutation.
 const read=path.join(old,'restart.mjs');await fs.writeFile(read,`import assert from 'node:assert/strict';import fs from 'node:fs/promises';const pe=await import(${JSON.stringify(new URL('./permissions.ts',import.meta.url).href)});const files=JSON.parse(process.env.SCOPED_FILES),before=await Promise.all(files.map(p=>fs.readFile(p)));assert.equal((await pe.authorize('coding.task.create',process.env.SCOPED_ID)).allowed,true);for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(files[i]),before[i]);`);
 const binding=(await coding.scopedAccessStatus()).bindings[0];await exec(process.execPath,['--import','tsx',read],{cwd:process.cwd(),env:{...process.env,HOME:home,SCOPED_ID:binding.projectId,SCOPED_FILES:JSON.stringify(files.map(p=>path.join(f.root,p)))}});
 assert.equal((await config.readConfig()).dataRoot,f.root);assert.equal((await permissions.authorize('coding.task.create',binding.projectId)).allowed,true);
});
