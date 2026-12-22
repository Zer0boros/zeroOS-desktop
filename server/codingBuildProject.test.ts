import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {codingGit} from './codingGit.js';
import {captureCodingCandidate,assertCodingClean} from './codingCandidate.js';
import {createBuildProject,saveBuildProjectVersion} from './codingBuildProject.js';
const git=async(root:string,args:string[])=>(await codingGit(root,args)).stdout.toString().trim();
async function fixture(){const destination=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'build-project-')));return {destination,dataRoot:path.join(destination,'data')};}
test('creates exclusively, trusted scaffold and clean main; refuses blocked/existing destinations',async()=>{
 const f=await fixture();const p=await createBuildProject({...f,name:'demo'});
 assert.equal(await git(p.path,['branch','--show-current']),'main');await assertCodingClean(p.path,p.initialCommit);
 assert.equal(await git(p.path,['ls-tree','--name-only','-r','HEAD']),'app/README.md');
 await assert.rejects(createBuildProject({...f,name:'demo'}),/exist|EEXIST/);
 await assert.rejects(createBuildProject({...f,name:'../bad'}));
 await fs.mkdir(f.dataRoot);await assert.rejects(createBuildProject({...f,destination:f.dataRoot,name:'bad'}));
 await fs.mkdir(path.join(f.destination,'.ssh'));await assert.rejects(createBuildProject({...f,destination:path.join(f.destination,'.ssh'),name:'bad'}));
});
test('saved version commits exact applied bytes once without hooks, filters or unrelated staging',async()=>{
 const f=await fixture(),p=await createBuildProject({...f,name:'demo'});
 await fs.mkdir(path.join(p.path,'.git/hooks'));
 await fs.writeFile(path.join(p.path,'.git/hooks/pre-commit'),'#!/bin/sh\nexit 99\n',{mode:0o755});
 await git(p.path,['config','commit.gpgSign','true']);
 await fs.writeFile(path.join(p.path,'app/notes.txt'),'hello\n');
 const candidate=await captureCodingCandidate(p.path,p.initialCommit);
 const saved=await saveBuildProjectVersion({root:p.path,baseCommit:p.initialCommit,candidate});
 assert.equal(saved.parent,p.initialCommit);assert.equal(await git(p.path,['rev-list','--count','HEAD']),'2');await assertCodingClean(p.path,saved.commit);
 assert.equal(await git(p.path,['show','HEAD:app/notes.txt']),'hello');
 await assert.rejects(saveBuildProjectVersion({root:p.path,baseCommit:p.initialCommit,candidate}));
 assert.equal(await git(p.path,['rev-list','--count','HEAD']),'2');
});
test('unrelated content or staged changes refuse saving, and creation failure reports partial phase',async()=>{
 const f=await fixture(),p=await createBuildProject({...f,name:'demo'});
 await fs.writeFile(path.join(p.path,'app/notes.txt'),'hello\n');const candidate=await captureCodingCandidate(p.path,p.initialCommit);
 await fs.writeFile(path.join(p.path,'unrelated.txt'),'owner\n');
 await assert.rejects(saveBuildProjectVersion({root:p.path,baseCommit:p.initialCommit,candidate}));assert.equal(await git(p.path,['rev-parse','HEAD']),p.initialCommit);
 await git(p.path,['add','--','unrelated.txt']);const staged=await git(p.path,['ls-files','--stage']);
 await assert.rejects(saveBuildProjectVersion({root:p.path,baseCommit:p.initialCommit,candidate}),/staged/);assert.equal(await git(p.path,['ls-files','--stage']),staged);
 let calls=0;await assert.rejects(createBuildProject({...f,name:'partial',checkpoint:async()=>{if(++calls===3)throw new Error('injected');}}),/partial|injected/);
});
test('raw saving bypasses configured clean filter and commits deletion/executable mode',async()=>{
 const f=await fixture(),p=await createBuildProject({...f,name:'demo'});
 await fs.mkdir(path.join(p.path,'.git/info'));await fs.writeFile(path.join(p.path,'.git/info/attributes'),'*.txt filter=forbidden\n');
 await git(p.path,['config','filter.forbidden.clean','/usr/bin/false']);await git(p.path,['config','filter.forbidden.required','true']);
 await fs.unlink(path.join(p.path,'app/README.md'));await fs.writeFile(path.join(p.path,'app/run.txt'),'raw\n',{mode:0o755});
 const candidate=await captureCodingCandidate(p.path,p.initialCommit);
 const saved=await saveBuildProjectVersion({root:p.path,baseCommit:p.initialCommit,candidate});
 assert.equal(await git(p.path,['ls-tree','-r','HEAD']),`100755 blob ${await git(p.path,['rev-parse','HEAD:app/run.txt'])}\tapp/run.txt`);
 await assertCodingClean(p.path,saved.commit);
});
test('failed ref publication reports commit phase and does not advance HEAD',async()=>{
 const f=await fixture(),p=await createBuildProject({...f,name:'demo'});
 await fs.writeFile(path.join(p.path,'app/notes.txt'),'hello\n');const candidate=await captureCodingCandidate(p.path,p.initialCommit);
 let checks=0;
 await assert.rejects(saveBuildProjectVersion({root:p.path,baseCommit:p.initialCommit,candidate,checkpoint:async()=>{
   if(++checks===4)await fs.writeFile(path.join(p.path,'.git/refs/heads/main.lock'),'synthetic lock');
 }}),(error:unknown)=>{assert.equal((error as {phase:string}).phase,'commit-created');assert.match((error as {commit:string}).commit,/^[a-f0-9]{40}$/);return true;});
 assert.equal(await git(p.path,['rev-parse','HEAD']),p.initialCommit);
});
