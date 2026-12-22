import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import test, { mock } from 'node:test';
const lane = await fs.mkdtemp(path.join(os.tmpdir(), 'runtime-origin-'));
mock.method(os, 'homedir', () => lane);
const { openAgentSessions, validateAgentSessions, recoverAgentSessions } = await import('./agentSessions.js');
const { validateLifecycleIntegrity } = await import('./lifecycleIntegrity.js');
const { validateDestination, inventory } = await import('./relocationValidation.js');
const { qualifyRestoredRoot } = await import('./restoreQualification.js');
const { captureDataRoot } = await import('./backupCapture.js');
const { reviewProjectLifecycle, commitProjectLifecycle, commitExpiryPurge, reviewProjectArchive, commitProjectArchive } = await import('./projectArchiveTransition.js');
const { PurgeClock } = await import('./purgeClock.js');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const origin = (id: string) => ({ access: 'admin' as const, conversationId: id, messageId: 'u', sha256: hash('synthetic task') });
const envelope = { principal: 'local-owner' as const, approval: 'unenabled' as const, capabilities: [] };
async function fixture() {
 const parent = await fs.mkdtemp(path.join(lane, 'case-')), root = path.join(parent, 'ZeroOS');
 for (const dir of ['assets','biovault','coding','continuity','conversations','deployment','knowledge','library','memory','permissions','projects']) await fs.mkdir(path.join(root,dir), {recursive:true});
 await fs.writeFile(path.join(root,'.zeroos-root'),'');
 await fs.writeFile(path.join(root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:1,createdAt:'2026-10-01T00:00:00Z'}));
 const project = (id: string) => ({id,name:id,note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0,state:'active'});
 await fs.writeFile(path.join(root,'projects/index.json'),JSON.stringify({schemaVersion:3,savedAt:1,projects:[project('p'),project('q')]}));
 const workspace = {schemaVersion:3,access:'admin',revision:1,savedAt:1,currentId:'c',conversations:['c','d'].map((id,i)=>({id,projectId:i?'q':'p',title:'synthetic',createdAt:1,updatedAt:2,messages:[{id:'u',role:'user',content:'synthetic task',createdAt:1},{id:'a',role:'assistant',content:'synthetic answer',createdAt:2}]}))};
 const write = () => fs.writeFile(path.join(root,'conversations/admin.json'),JSON.stringify(workspace));await write();
 const owner=await openAgentSessions(root);
 return {root,parent,workspace,write,owner};
}
for(const terminal of [true,false]) test(`origin lifetime: terminal=${terminal}, legitimate purge and overwritten receipt stay session-local`,async()=>{
 const f=await fixture();const s=await f.owner.admit({origin:origin('c'),envelope,provider:null});await f.owner.start(s.id);
 if(terminal)await f.owner.complete(s.id,{access:'admin',conversationId:'c',messageId:'a',sha256:hash('synthetic answer')});
 const other=await f.owner.admit({origin:origin('d'),envelope,provider:null});await f.owner.start(other.id);
 await validateLifecycleIntegrity(f.root);
 const before=await fs.readFile(path.join(f.root,'agent-sessions/store.json'),'utf8');
 const review=await reviewProjectLifecycle(f.root,'p','project-delete');
 const deleted=await commitProjectLifecycle(f.root,'p','project-delete',review.token,[{access:'admin',id:'c'}]);
 const clock=new PurgeClock(()=>({wall:deleted.purgeAfter!,mono:0,continuous:true}));
 await clock.confirm(f.root,(await clock.review(f.root)).token);await commitExpiryPurge(f.root,clock);
 const next=await reviewProjectArchive(f.root,'q');await commitProjectArchive(f.root,'q',next.token,[{access:'admin',id:'d'}]);
 assert.equal((await validateAgentSessions(f.root))!.sessions.length,2);
 const states=await recoverAgentSessions(f.root);
 assert.deepEqual(states[0].originAvailability,{status:'ORIGIN_UNAVAILABLE',reason:'UNKNOWN'});
 assert.equal(states[0].lifecycle,terminal?'completed':'interrupted');assert.equal(states[0].runnable,false);
 assert.deepEqual(states[0].effectiveCapabilities,[]);assert.equal(states[1].originAvailability.status,'AVAILABLE');
 await validateLifecycleIntegrity(f.root);await validateDestination(f.root,await inventory(f.root));
 const capture=await captureDataRoot(f.root,{temporaryRoot:lane});
 try {
  const report=await qualifyRestoredRoot({root:capture.dataRoot,temporaryPath:capture.stagingRoot,backupName:'synthetic',recoveryPoint:{backupSchemaVersion:'2',createdAt:'2026-10-01T00:00:00Z',includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});
  assert.equal(report.services.find(x=>x.service==='Agent Runtime')?.status,'PASS');
  assert.deepEqual((await recoverAgentSessions(capture.dataRoot))[0].originAvailability,states[0].originAvailability);
 }finally{await capture.cleanup();}
 assert.equal(await fs.readFile(path.join(f.root,'agent-sessions/store.json'),'utf8'),before);
 assert.equal(before.includes('synthetic task'),false);assert.equal(before.includes('synthetic answer'),false);
 await assert.rejects(f.owner.requireRunnable(s.id),/unavailable|runnable/);
});
test('unexplained missing origin is UNKNOWN, not deletion; malformed identities and owning stores still refuse',async()=>{
 const f=await fixture();const s=await f.owner.admit({origin:origin('c'),envelope,provider:null});await f.owner.start(s.id);
 f.workspace.conversations.shift();await f.write();
 assert.equal((await validateAgentSessions(f.root))!.sessions.length,1);
 assert.deepEqual((await recoverAgentSessions(f.root))[0].originAvailability,{status:'ORIGIN_UNAVAILABLE',reason:'UNKNOWN'});
 await assert.rejects(f.owner.requireRunnable(s.id),/unavailable/);
 await assert.rejects(f.owner.admit({origin:origin('missing'),envelope,provider:null}),/reference/);
 const file=path.join(f.root,'agent-sessions/store.json'),original=await fs.readFile(file,'utf8');
 for(const change of [(v: Record<string,unknown>)=>{v.origin=null;},(v: Record<string,unknown>)=>{v.origin={...origin('c'),conversationId:123};},(v: Record<string,unknown>)=>{v.origin={...origin('c'),version:99};}]){
  const value=JSON.parse(original);change(value.sessions[0]);await fs.writeFile(file,JSON.stringify(value));await assert.rejects(validateAgentSessions(f.root));
 }
 await fs.writeFile(file,original);await fs.writeFile(path.join(f.root,'conversations/admin.json'),'{');
 await assert.rejects(validateLifecycleIntegrity(f.root));await assert.rejects(recoverAgentSessions(f.root));
});
