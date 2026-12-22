/** One isolated process per journal fault so required-write latches are real. */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { fixture, coding, fs, path, responses } from './codingBuild.fixture.js';
const phase=process.argv[2];
const f=await fixture();
responses.push({action:'CREATE',path:'src/frontier.txt',text:'retained effect\n'},{action:'FINAL',summary:'done'});
let injected=false, observedUnknown=false;
const open=fs.open, rename=fs.rename;
mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  const handle=await open(...args);
  if(String(args[0]).endsWith('/src/frontier.txt')) {
    const saved=JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8'));
    assert.equal(saved.tasks[0].build.steps.at(-1).outcome,'unknown');observedUnknown=true;
    if(phase==='effect') {
      const write=handle.writeFile.bind(handle);
      mock.method(handle,'writeFile',async(...a:Parameters<typeof handle.writeFile>)=>{await write(...a);injected=true;throw new Error('Synthetic effect completion lost');});
    }
  }
  return handle;
});
mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{
  if(String(args[1])===path.join(f.root,'coding/store.json') && !injected && phase!=='effect') {
    const staged=JSON.parse(await fs.readFile(args[0],'utf8'));const last=staged.tasks[0]?.build?.steps.at(-1);
    if(last && last.action==='CREATE' && last.outcome===(phase==='before'?'unknown':'confirmed')) {
      injected=true;throw new Error('Synthetic journal publication failure');
    }
  }
  return rename(...args);
});
const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Build journal frontier fixture'});
assert.ok(injected);assert.equal(task.status,'failed');
assert.equal(task.binding,undefined);
const exists=await fs.stat(path.join(task.worktreePath!,'src/frontier.txt')).then(()=>true,()=>false);
assert.equal(exists,phase!=='before');
if(phase!=='before')assert.ok(observedUnknown);
const saved=JSON.parse(await fs.readFile(path.join(f.root,'coding/store.json'),'utf8'));
if(phase==='effect')assert.equal(saved.tasks[0].build.steps[0].outcome,'unknown');
assert.equal(await import('./codingBuild.fixture.js').then(m=>m.git(f.repo,'status','--porcelain')),'');
if(phase!=='effect')await assert.rejects(coding.prepareForShutdown(),/finalization failed/);
console.log(JSON.stringify({phase,injected,observedUnknown,status:task.status,exists,last:saved.tasks[0].build.steps.at(-1)?.outcome}));
