import assert from 'node:assert/strict';import {test} from 'node:test';
// SKIPPED: zer0a-gates (Coordinator ruling 17 Nov): live scoped automatic saving removed; stored scoped consents are inert (see zer0aAutoSaveRemoved.test.ts (c)). Port legacy-record cases before A-int.
import {coding,fs,path,git} from './codingBuild.fixture.js';import {setup,enable,script} from './scopedSave.fixture.js';
test.skip('revocation while Saved receipt temporary bytes are read refuses canonical publication and retains UNKNOWN custody',async t=>{
 const f=await setup();await enable(f);const before=await git(f.repo,'rev-parse','HEAD'),read=fs.readFile.bind(fs);let hit=false;
 t.mock.method(fs,'readFile',async(...args:Parameters<typeof fs.readFile>)=>{const bytes=await read(...args);if(!hit&&String(args[0]).startsWith(path.join(f.root,'coding/store.json.tmp-'))&&String(bytes).includes('"phase": "saved"')){hit=true;await coding.scopedSaveControl({version:1,op:'disable',locationId:f.location.id,expectedPeRevision:(await coding.scopedSaveStatus()).peRevision});}return bytes;});
 script('<p>committed but receipt refused</p>\n');const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Update'});
 assert.equal(hit,true);assert.equal(task.status,'failed');assert.equal(task.build?.version===5&&task.build.saveAttempt?.phase,'unknown');assert.equal(task.savedVersion,undefined);assert.notEqual(await git(f.repo,'rev-parse','HEAD'),before);assert.equal(await git(f.repo,'status','--porcelain'),'');assert.equal(coding.hasUnresolvedApplication(task),true);assert.ok(await fs.readFile(path.join(task.worktreePath!,'index.html')));
 const raw=await fs.readFile(path.join(f.root,'coding/store.json'),'utf8');assert.equal(JSON.parse(raw).tasks[0].savedVersion,undefined);await assert.rejects(coding.createCodingBuildTask({projectId:f.project.id,prompt:'No retry'}));assert.equal(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8'),raw);
});
