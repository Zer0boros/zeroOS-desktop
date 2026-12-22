import assert from 'node:assert/strict';
import {test} from 'node:test';
import {coding,fixture,fs,path,git,responses,calls} from './codingBuild.fixture.js';
test('follow-up Build brief and READ feedback bind EDIT to the existing entrypoint',async()=>{
 const f=await fixture(),before='<html><button>Original action</button></html>\n';
 await fs.writeFile(path.join(f.repo,'src/index.html'),before);await git(f.repo,'add','src/index.html');await git(f.repo,'commit','-m','existing app');
 responses.push({action:'LIST',path:'src'},{action:'READ',path:'src/index.html'},
  {action:'EDIT',path:'src/index.html',search:'Original action',replace:'Improved action'},
  {action:'READ',path:'src/index.html'},{action:'FINAL',summary:'Entrypoint edited; behavior not tested.'});
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Improve the existing application action'});
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 const system=calls[0][0].content;
 assert.match(system,/LIST.*READ.*existing.*entrypoint/i);
 assert.match(system,/disconnected.*file/i);
 assert.match(system,/assertion.free.*command/i);
 assert.equal(JSON.parse(calls[2].at(-1)!.content).result,before);
 assert.match(JSON.parse(calls[4].at(-1)!.content).result,/Improved action/);
 assert.equal(await fs.readFile(path.join(task.worktreePath!,'src/index.html'),'utf8'),before.replace('Original','Improved'));
 assert.equal(await fs.readFile(path.join(f.repo,'src/index.html'),'utf8'),before);
});
