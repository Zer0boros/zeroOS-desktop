import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {coding,fixture,fs,path,git,responses,calls} from './codingBuild.fixture.js';
// JSON escaping preserves the exact evidence bytes, including a whitespace-only line.
const entrypoints = JSON.parse(await fs.readFile(new URL('./fixtures/generated-html-run3/entrypoints.json',import.meta.url),'utf8')) as {first:string;followup:string};
const invalid = entrypoints.followup, first = entrypoints.first;
const syntaxFixed = invalid.replace('function clearHistoryBtn()', 'function clearHistoryAction()').replace('clearHistoryBtn.onclick = clearHistoryBtn;', 'clearHistoryBtn.onclick = clearHistoryAction;');
const corrected = syntaxFixed.replace('// Initialize', 'Object.assign(window, {clearDisplay, backspace, appendNumber, appendOperator, calculateResult});\n        // Initialize');
const build=(id:string)=>coding.createCodingBuildTask({projectId:id,prompt:'Improve this existing HTML application; static checks only.'});

test('exact Run3 HTML fails FINAL before binding; feedback repairs syntax and module handler wiring in the same task',async()=>{
 assert.equal(createHash('sha256').update(invalid).digest('hex'),'bc2331e8b054abd6d3f092453150f248cd72e74a34387c603bd2c69ee0dfd01f');
 const f=await fixture();
 responses.push({action:'CREATE',path:'src/index.html',text:invalid},{action:'FINAL',summary:'Invalid app'},
  {action:'WRITE',path:'src/index.html',text:syntaxFixed},{action:'FINAL',summary:'Syntax fixed, wiring still broken'},
  {action:'WRITE',path:'src/index.html',text:corrected},{action:'FINAL',summary:'Static checks only; behavior not tested.'});
 const task=await build(f.project.id);
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 assert.deepEqual(task.build!.steps.filter(s=>s.action==='FINAL').map(s=>s.outcome),['refused','refused','confirmed']);
 const syntax=JSON.parse(calls[2].at(-1)!.content).result;
 assert.match(JSON.stringify(syntax),/HTML.*syntax.*clearHistoryBtn/s);assert.equal(syntax.correctionOpportunitiesRemaining,2);
 const wiring=JSON.parse(calls[4].at(-1)!.content).result;
 assert.match(JSON.stringify(wiring),/module.*inline handler|inline handler.*module/i);assert.equal(wiring.correctionOpportunitiesRemaining,1);
 assert.ok(task.binding);assert.equal(await fs.readFile(path.join(task.worktreePath!,'src/index.html'),'utf8'),corrected);
 assert.equal(await git(f.repo,'status','--porcelain'),'');assert.equal(task.build!.runs?.length??0,0);
 assert.match(task.evidence.find(e=>e.label.startsWith('HTML'))!.detail,/not.*functional|behavior.*not|not.*behavior/i);
});

test('exhausted HTML correction keeps exact failed draft, no successful binding or replay',async()=>{
 const f=await fixture();responses.push({action:'CREATE',path:'src/index.html',text:invalid},...Array.from({length:3},()=>({action:'FINAL',summary:'Still invalid'})));
 const task=await build(f.project.id);assert.equal(task.status,'failed');assert.equal(task.binding,undefined);assert.equal(task.build!.finalSummary,undefined);
 assert.equal(calls.length,4);assert.equal(await fs.readFile(path.join(task.worktreePath!,'src/index.html'),'utf8'),invalid);
 assert.ok(task.evidence.some(e=>!e.ok&&/HTML.*syntax/.test(e.label)));assert.equal(task.build!.runs?.length??0,0);
 await assert.rejects(coding.reviewTask(task.id, 'approve', '', undefined));assert.equal(await git(f.repo,'status','--porcelain'),'');
});

test('existing valid classic Run3 app remains compatible without any execution or functional receipt',async()=>{
 const f=await fixture();responses.push({action:'CREATE',path:'src/index.html',text:first},{action:'FINAL',summary:'Syntax valid, behavior not tested'});
 const task=await build(f.project.id);assert.equal(task.status,'review_ready',JSON.stringify(task.error));assert.ok(task.evidence.every(e=>e.ok));
 assert.ok(task.evidence.some(e=>/HTML.*syntax/.test(e.label)));assert.equal(task.build!.runs?.length??0,0);
});

test('unchanged approved entrypoint is checked when a follow-up only edits another file',async()=>{
 const f=await fixture();await fs.writeFile(path.join(f.repo,'src/index.html'),invalid);await git(f.repo,'add','src/index.html');await git(f.repo,'commit','-m','Existing invalid HTML');
 responses.push({action:'CREATE',path:'src/change.txt',text:'Follow-up change\n'},...Array.from({length:3},()=>({action:'FINAL',summary:'Still invalid entrypoint'})));
 const task=await build(f.project.id);assert.equal(task.status,'failed');assert.equal(task.binding,undefined);
 assert.ok(task.evidence.some(e=>!e.ok&&/HTML.*syntax/.test(e.label)));assert.equal(await fs.readFile(path.join(f.repo,'src/index.html'),'utf8'),invalid);
});

test('old automatic-save folder: invalid HTML fails with no save intent; failed draft and original primary remain intact (zer0a-gates)',async()=>{
 await fixture();const {enable,chat,turn}=await import('./managedAutoSave.fixture.js');
 await enable('html-invalid');const id=await chat('html-invalid-chat');const {project,issued}=await turn(id,'html-invalid');
 const primary=()=>fs.readFile(path.join(project.realPath,'app/index.html'),'utf8').catch(error=>{if(error.code==='ENOENT')return null;throw error;});
 const before=await git(project.realPath,'rev-parse','HEAD'),original=await primary();
 responses.push({action:'WRITE',path:'app/index.html',text:invalid},...Array.from({length:3},()=>({action:'FINAL',summary:'Invalid HTML must not save'})));
 const task=await coding.submitConversationCodingTask(issued.reservation,false);
 assert.equal(task.status,'failed');assert.equal(task.binding,undefined);assert.equal(task.savedVersion,undefined);assert.equal(task.review,undefined);
 assert.notEqual(task.build?.version,4,'no managed save intent is recorded any more');
 assert.equal(await git(project.realPath,'rev-parse','HEAD'),before);assert.equal(await primary(),original);
 assert.equal(await fs.readFile(path.join(task.worktreePath!,'app/index.html'),'utf8'),invalid);
});

test('fresh managed page corrects a duplicated script folder before FINAL can bind it',async()=>{
 await fixture();const {area,chat,turn}=await import('./managedAutoSave.fixture.js');
 await area('relative-link');const id=await chat('relative-link-chat');
 const {project,issued}=await turn(id,'relative-link');
 const broken="<h1>Clover</h1><script src='app/script.js'></script>";
 const fixed=broken.replace('app/script.js','script.js');
 const start=calls.length;
 responses.push({action:'CREATE',path:'app/index.html',text:broken},
  {action:'CREATE',path:'app/script.js',text:'document.title = "Clover";'},
  {action:'FINAL',summary:'First attempt'},
  {action:'WRITE',path:'app/index.html',text:fixed},{action:'FINAL',summary:'Corrected script path'});
 const task=await coding.submitConversationCodingTask(issued.reservation,false);
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 assert.equal(task.baseCommit,project.buildCreated?.initialCommit);
 assert.deepEqual(task.build!.steps.filter(s=>s.action==='FINAL').map(s=>s.outcome),['refused','confirmed']);
 const edit=JSON.parse(calls[start+2].at(-1)!.content).result.checks;
 assert.equal(edit.code,'BUILD_EDIT_CHECKS_FAILED');
 assert.equal(edit.failures[0].label,'HTML script path · app/index.html');
 assert.match(edit.failures[0].detail,/Use script\.js relative to the page/);
 assert.match(calls[start+3].at(-1)!.content,/app\/app\/script\.js/);
 assert.ok(task.binding);
 assert.equal(await fs.readFile(path.join(task.worktreePath!,'app/index.html'),'utf8'),fixed);
 assert.equal(await git(project.realPath,'status','--porcelain'),'');
});

test('fresh managed page gets actionable wrong-folder feedback and confirms only the repaired link',async()=>{
 await fixture();const {area,chat,turn}=await import('./managedAutoSave.fixture.js');
 await area('misplaced-link');const id=await chat('misplaced-link-chat');
 const {project,issued}=await turn(id,'misplaced-link');
 const broken='<button>Bloom</button><script src="scripts/rain.js?rev=3"></script>';
 const fixed=broken.replace('scripts/rain.js','rain.js');
 const start=calls.length;
 responses.push({action:'CREATE',path:'app/index.html',text:broken},
  {action:'CREATE',path:'app/rain.js',text:'document.title = "Rain";'},
  {action:'FINAL',summary:'Initial draft'},
  {action:'WRITE',path:'app/index.html',text:fixed},{action:'FINAL',summary:'Repaired link'});
 const task=await coding.submitConversationCodingTask(issued.reservation,false);
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 assert.deepEqual(task.build!.steps.filter(s=>s.action==='FINAL').map(s=>s.outcome),['refused','confirmed']);
 const edit=JSON.parse(calls[start+2].at(-1)!.content).result.checks;
 assert.equal(edit.code,'BUILD_EDIT_CHECKS_FAILED');
 assert.match(edit.failures[0].detail,/missing app\/scripts\/rain\.js.*Use rain\.js relative to the page/);
 assert.ok(task.binding);
 assert.equal(await fs.readFile(path.join(task.worktreePath!,'app/index.html'),'utf8'),fixed);
 assert.equal(await git(project.realPath,'status','--porcelain'),'');
});
