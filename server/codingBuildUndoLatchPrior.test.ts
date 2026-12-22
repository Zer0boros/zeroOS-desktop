/** B16 follow-up re-cut (CR M-1): an Undo's own publication fault that lands on top of a foreign latch (another
 * writer faulted first, during the same Undo) never takes ownership of the latch: the earlier foreign fault must
 * still hold the global latch with no Undo bypass. Own process: it leaves the latch set on purpose. */
import assert from 'node:assert/strict';
import {test, after, mock} from 'node:test';
import {coding, fixture, fs, path, responses, home} from './codingBuild.fixture.js';
after(async()=>{coding.setUndoFaultForTests(null);await coding.prepareForShutdown().catch(()=>undefined);await fs.rm(home,{recursive:true,force:true});});
const originalRename=fs.rename;
test('M-1 (3): a foreign fault first, then the Undo\'s own publication fault: the Undo does not own the latch',async()=>{
 const f=await fixture(),p=f.project,file=path.join(f.root,'coding/store.json');
 responses.push({action:'WRITE',path:'src/output.txt',text:'applied\n'},{action:'FINAL',summary:'done'});
 const created=await coding.createCodingBuildTask({projectId:p.id,prompt:'Build synthetic Undo latch prior fixture'});
 await coding.reviewTask(created.id,'approve','',created.binding!.digest);
 const task=await coding.mergeTask(created.id,created.binding!.digest);
 const wire=JSON.parse(await fs.readFile(file,'utf8'));
 Object.assign(wire,{schemaVersion:2,workspaces:[],threads:[],writes:[],artifacts:[],reservations:[]});await fs.writeFile(file,JSON.stringify(wire));
 await coding.readCodingWorkspaceStore(f.root);
 let foreign:Promise<unknown>|null=null,own=false;const trace:string[]=[];
 const m=mock.method(fs,'rename',async(from:Parameters<typeof fs.rename>[0],to:Parameters<typeof fs.rename>[1])=>{
  if(foreign&&!own&&String(to)===file){await foreign;own=true;trace.push('own fault');throw Object.assign(new Error('injected Undo store publication fault'),{code:'EIO'});}
  return originalRename(from,to);
 });
 coding.setUndoFaultForTests(step=>{trace.push(step);if(step==='audit-verified'&&!foreign){
  foreign=coding.mutateCodingWorkspaceStore(f.root,s=>{(s.tasks as unknown[]).push({id:'bad'});}).then(()=>null,e=>{trace.push('foreign fault');return e;});}});
 try{await assert.rejects(coding.undoApplyTask(task.id,task.binding!.digest,true));}finally{coding.setUndoFaultForTests(null);m.mock.restore();}
 console.log('TRACE',trace.join(' > '));
 assert.ok(own,'the Undo\'s own publication fault fired after the foreign one');assert.ok((await foreign as Error|null) instanceof Error);
 assert.equal(coding.workspaceRecoveryOwnerFailed(),true);
 await assert.rejects(coding.resumeUndoTask(task.id,task.binding!.digest,true),/finalization failed/,'no Undo bypass over a foreign fault');
 await assert.rejects(coding.abandonUndoTask(task.id,task.binding!.digest,true),/finalization failed/);
 assert.equal(coding.workspaceRecoveryOwnerFailed(),true,'the latch stays set');
});
