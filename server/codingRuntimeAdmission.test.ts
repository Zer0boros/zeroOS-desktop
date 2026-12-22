import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coding, controls, fixture, config, permissions, fs, path, home, barrier, sessions } from './codingRuntime.fixture.js';
for (const loss of ['root','permission'] as const) test(`loss of ${loss} during Runtime admission IO refuses first durable record`,async t=>{
 const f=await fixture(),entered=barrier(),resume=barrier();const stat=fs.lstat.bind(fs);let probes=0;
 t.mock.method(fs,'lstat',async(...args:Parameters<typeof fs.lstat>)=>{
  if(String(args[0])===path.join(f.root,'agent-sessions')&&++probes===2){entered.release();await resume.promise;}
  return stat(...args);
 });
 const pending=coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Refuse changed admission authority'}).then(()=>null,e=>e);
 await entered.promise;
 if(loss==='root') await config.writeConfig({dataRoot:await fs.mkdtemp(path.join(home,'replacement-'))});
 else await permissions.revokeProject(f.project.id);
 resume.release();await pending;
 assert.equal(await sessions.validateAgentSessions(f.root),null,'preflight loss must leave Runtime absent');
 assert.equal(controls.worktreeAdds,0);assert.equal(controls.providerCalls,0);
});
for (const loss of ['root','permission'] as const) test(`loss of ${loss} after Runtime mkdir retains unavailable first generation`,async t=>{
 const f=await fixture(),entered=barrier(),resume=barrier();const mkdir=fs.mkdir.bind(fs);
 t.mock.method(fs,'mkdir',async(...args:Parameters<typeof fs.mkdir>)=>{
  const result=await mkdir(...args);
  if(String(args[0])===path.join(f.root,'agent-sessions')){entered.release();await resume.promise;}
  return result;
 });
 const pending=coding.createCodingRuntimeTask({projectId:f.project.id,prompt:'Retain failed first generation'}).then(()=>null,e=>e);
 await entered.promise;
 if(loss==='root') await config.writeConfig({dataRoot:await fs.mkdtemp(path.join(home,'replacement-'))});
 else await permissions.revokeProject(f.project.id);
 resume.release();await pending;
 assert.ok((await fs.lstat(path.join(f.root,'agent-sessions'))).isDirectory());
 await assert.rejects(fs.lstat(path.join(f.root,'agent-sessions','store.json')),{code:'ENOENT'});
 const owner=await sessions.openCodingAgentSessions(f.root);
 await assert.rejects(owner.flush(),/unavailable/i);
 await assert.rejects(owner.close(),/unavailable/i);
 assert.equal(controls.worktreeAdds,0);assert.equal(controls.providerCalls,0);
});
