import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, controls, fixture, git, sessions } from './codingRuntime.fixture.js';
import { durableWrite } from './lifecycleStoreIO.js';

test('ATTEMPTED write failure cannot invoke the candidate executor',async()=>{
 const f=await fixture();let failed=false;
 await sessions.openCodingAgentSessions(f.root,{write:async(...args)=>{
  const store=JSON.parse(args[2]);if(store.sessions[0]?.events.at(-1)?.kind==='ATTEMPTED'){failed=true;throw new Error('synthetic attempted failure');}
  await durableWrite(...args);
 }});
 await assert.rejects(coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Attempt failure before all effects'}));
 assert.equal(failed,true);assert.equal(controls.worktreeAdds,0);assert.equal(controls.providerCalls,0);
 assert.equal(await git(f.repo,'branch','--list','zeroos/*'),'');
 const s=(await sessions.validateAgentSessions(f.root))!.sessions[0];assert.equal(s.calls[0].outcome,'not_attempted');
});
