/** Existing native pinned-Node/Seatbelt path, disposable data only. No app/model. */
import assert from 'node:assert/strict';import {test} from 'node:test';import fs from 'node:fs/promises';import path from 'node:path';
import {run,journal,worktree,home} from './codingBuildRun.fixture.js';
test('typed repository scope snapshots root-level code for the existing offline RUN and excludes protected paths',async()=>{
 const tree=await worktree({'visible.txt':'visible'});
 await fs.writeFile(path.join(tree,'math.js'),'exports.add=(a,b)=>a+b;\n');
 await fs.writeFile(path.join(tree,'math.test.js'),`const assert=require('node:assert/strict'),fs=require('node:fs');assert.equal(require('./math').add(2,3),5);assert.equal(fs.readFileSync('src/visible.txt','utf8'),'visible');for(const name of ['.git','node_modules','Library','secrets.txt','.env'])assert.equal(fs.existsSync(name),false,name);\n`);
 for(const name of ['.git','node_modules','Library']){await fs.mkdir(path.join(tree,name));await fs.writeFile(path.join(tree,name,'private.txt'),'excluded');}for(const name of ['secrets.txt','.env'])await fs.writeFile(path.join(tree,name),'excluded');
 const tools=await run.resolveBuildRunTools();assert.ok(tools,'existing pinned tools required');const j=journal(path.join(home,'scoped-run.json'));
 const result=await run.executeBuildRun({taskId:'task_scoped',worktree:tree,roots:[],scope:{version:1,kind:'repository-tree'},argv:['math.test.js'],tools,signal:new AbortController().signal,record:j.record});
 assert.equal(result.state,'settled',JSON.stringify(result));assert.equal(result.result?.exitCode,0,JSON.stringify(result));assert.equal(result.result?.status,'passed');
 assert.equal(await fs.readFile(path.join(tree,'secrets.txt'),'utf8'),'excluded');
 assert.throws(()=>run.parseRunArgv(['--eval','1'],()=>true));assert.throws(()=>run.parseRunArgv(['../outside.js'],()=>true));
});
