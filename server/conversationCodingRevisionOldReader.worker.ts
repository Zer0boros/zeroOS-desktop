/** Actual Run18 reader, never an emulated old parser. Disposable forward root. */
import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {coding,config,fs,path} from './codingBuild.fixture.js';
const [base,root,taskId]=process.argv.slice(2);assert.equal((await config.readConfig()).dataRoot,root);
assert.equal((await promisify(execFile)('/usr/bin/git',['-C',base,'rev-parse','HEAD'])).stdout.trim(),'7e9058aea07491a397e703ba775fc6b5128ef239');
const status=(await promisify(execFile)('/usr/bin/git',['-C',base,'status','--porcelain=v1'])).stdout;assert.ok(status===''||status==='?? node_modules\n','Old reader checkout has unrelated changes.');
assert.equal(await fs.realpath(path.join(base,'node_modules')),await fs.realpath(path.join(import.meta.dirname,'../node_modules')),'Old reader must use the same verified dependency closure as this test.');
const url=(n:string)=>pathToFileURL(path.join(base,'server',n+'.ts')).href;
mock.module(url('supervisor'),{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})}});
mock.module(url('modelProvider'),{namedExports:{localMlxProvider:{chat:()=>{throw new Error('Old reader cannot dispatch');}}}});
mock.module(url('ramPolice'),{namedExports:{sample:async()=>({pressureLevel:'normal'})}});
const oldConversations=await import(url('conversations')) as typeof import('./conversations.js');
const oldCoding=await import(url('codingAgent')) as typeof import('./codingAgent.js');
const oldBuild=await import(url('codingBuild')) as typeof import('./codingBuild.js');
const legacy={id:'task_legacy',projectId:'project_legacy',createdAt:1,prompt:'Build legacy',targetPaths:[],build:oldBuild.newBuildProgress()};
assert.equal(coding.codingSubmissionDigest(legacy),oldCoding.codingSubmissionDigest(legacy));
const files=[path.join(root,'coding/store.json'),path.join(root,'conversations/user.json')],before=await Promise.all(files.map(f=>fs.readFile(f)));
await assert.rejects(oldConversations.loadWorkspace('user'),/Coding contract|work reference/);
await assert.rejects(oldConversations.saveWorkspace('user',[],'',0),/Coding contract|work reference/);
// Modern builds contain extra fields, refused before Run18 reaches the draft.
const store=JSON.parse(before[0].toString());
const child=store.tasks.find((task:{id:string})=>task.id===taskId);
assert.equal(child.build.draft.revision,2);
assert.ok(child.build.draft.revisionFrom);
assert.throws(()=>oldCoding.parseCodingStore(store),/^Error: CALLER_INVALID_KEYS$/);
await assert.rejects(oldCoding.discardTask(taskId),/^Error: CALLER_INVALID_KEYS$/);
// Also isolate the revision check with a genuine Run18 control that parses
// successfully. Change only the draft to the actual second revision.
const control=oldBuild.newConversationBuildProgress(child.build.origin,child.build.draft.id);
assert.deepEqual(oldBuild.parseBuildProgress(control),control);
assert.throws(()=>oldBuild.parseBuildProgress({...control,draft:child.build.draft}),/BUILD_DRAFT_RUN_A/);
for(let i=0;i<files.length;i++)assert.deepEqual(await fs.readFile(files[i]),before[i]);
console.log('Real-history Run18 refuses WorkRef2 and draft revision2 before mutation; v1 digest unchanged.');
