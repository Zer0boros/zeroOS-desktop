import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, controls, fixture, git, fs, path, sessions } from './codingRuntime.fixture.js';

test('preparation persistence failure admits zero Git branch/worktree effects',async t=>{
 const f=await fixture();const rename=fs.rename.bind(fs);let failed=false;
 t.mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{
  if(String(args[1])===path.join(f.root,'coding/store.json')){
   const task=JSON.parse(await fs.readFile(args[0],'utf8')).tasks[0];
   if(task?.baseCommit&&task.status==='preparing'&&!failed){failed=true;throw new Error('synthetic plan write failure');}
  }return rename(...args);
 });
 await coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Plan failure before Git effects'});
 assert.equal(failed,true);assert.equal(controls.worktreeAdds,0);assert.equal(controls.providerCalls,0);
 assert.equal(await git(f.repo,'branch','--list','zeroos/*'),'');assert.equal(await git(f.repo,'status','--porcelain'),'');
 assert.equal((await sessions.validateAgentSessions(f.root))!.sessions[0].terminalResult,null);
 await assert.rejects(coding.prepareForShutdown(),/finalization/);
});
