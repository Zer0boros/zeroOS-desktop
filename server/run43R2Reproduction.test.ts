/** Run43 disposable product-path reproductions. Preserve failures and fixture HOME. */
import assert from 'node:assert/strict';
import {test,after,mock} from 'node:test';
import {coding,permissions,fixture,fs,path,home,responses,proposalReplies} from './codingBuild.fixture.js';
import type {RouteContext} from './routes/types.js';
const c=await import('./conversations.js'),{handle}=await import('./routes/conversations.js');
let serial=0;
async function turn(text:string,id?:string){let w=(await c.loadWorkspace('user')).workspace;if(!id){id=(await c.createConversation({version:1,operationId:'r43-chat-'+(++serial),access:'user',expectedRevision:w.revision,experience:'zer0',projectId:null})).conversationId;w=(await c.loadWorkspace('user')).workspace;}const messageId='r43-msg-'+(++serial),rows=structuredClone(w.conversations);rows.find(x=>x.id===id)!.messages.push({id:messageId,role:'user',content:text,createdAt:Date.now()});w=await c.saveWorkspace('user',rows,id,w.revision);return {version:2 as const,access:'user' as const,conversationId:id,userMessageId:messageId,requestId:'r43-request-'+(++serial),expectedRevision:w.revision};}
async function route(input:object){let status=0,result:any;await handle({req:{method:'POST'},res:{},url:new URL('http://fixture/conversations/route'),readJson:async()=>input,sendJson:(_r:unknown,s:number,b:unknown)=>{status=s;result=b;}} as unknown as RouteContext);return {status,result};}
async function settle(id:string){for(let n=0;n<500;n++){const s=await coding.listStatus(),t=s.tasks.find(t=>t.id===id);if(!s.activeTaskId&&t&&!['queued','preparing','generating','applying','testing'].includes(t.status))return t;await new Promise(r=>setTimeout(r,10));}throw Error('task did not settle');}
async function allow(parent:string){const current=await permissions.readManagedArea();return (await coding.managedAreaControl({version:1,operationId:'r43-allow-'+(++serial),op:'allow',expectedPeRevision:current.peRevision,parent:{path:parent}})).area;}
async function revoke(){const current=await permissions.readManagedArea(),area=current.area!;return coding.managedAreaControl({version:1,operationId:'r43-revoke-'+(++serial),op:'revoke',expectedPeRevision:current.peRevision,areaId:area.id,expectedRevision:area.revision});}
after(async()=>{await coding.prepareForShutdown();await c.flushConversationWrites();console.log('RETAINED_RUN43_HOME='+home);});
test('Run44 amendment: same-area re-allow requires explicit folder consent for a new Build',async t=>{
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'f1-parent-')),area=await allow(parent),input=await turn('Build a clock');
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'scripted'}));responses.push({action:'CREATE',path:'app/index.html',text:'<p>clock</p>'},{action:'FINAL',summary:'done'});
 const first=await route(input);assert.equal(first.result.request?.routeResult?.status,'admitted',JSON.stringify(first));const original=await settle(first.result.request.routeResult.task.id);assert.equal(original.status,'review_ready');
 await revoke();const reallowed=await allow(parent);assert.equal(reallowed.id,area.id);const before=await fs.readdir(area.path),next=await turn('Edit the clock to be blue',input.conversationId);
 proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'scripted'}));responses.push({action:'FINAL',summary:'done'});const result=await route(next);
 t.diagnostic(JSON.stringify({root:f.root,original:original.id,projectId:original.projectId,result,unchangedFolders:JSON.stringify(before)===JSON.stringify(await fs.readdir(area.path))}));
 assert.equal(result.result.request?.routeResult?.status,'needs-folder-consent','Run44 supersedes automatic regrant; new Send is not folder consent');
 assert.equal((await permissions.authorize('coding.task.create',original.projectId)).allowed,false);
});
test('F1 authority proof: distinct individual/cascade histories produce identical canonical PE after re-allow',async t=>{
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'f1-authority-')),area=await allow(parent),input={area,access:'user',conversationId:'r43-authority'};
 const project=await coding.allocateManagedLocation(input,async p=>p),file=path.join(f.root,'permissions/store.json'),baseline=await fs.readFile(file),codingBefore=await fs.readFile(path.join(f.root,'coding/store.json'));
 // Each branch starts from the same inventoried disposable baseline. All transitions use real owner methods.
 let clock=Date.now()+1000;const start=clock,now=mock.method(Date,'now',()=>clock);
 let cascade:Buffer,individual:Buffer;
 try{
  const current=await permissions.readManagedArea();await coding.managedAreaControl({version:1,operationId:'same-limits',op:'set-limits',expectedPeRevision:current.peRevision,areaId:area.id,expectedRevision:area.revision,limits:area.limits});
  clock=start+1000;await revoke();clock=start+3000;await allow(parent);cascade=await fs.readFile(file);
  await fs.writeFile(file,baseline); // disposable branch reset only, no Runtime/recovery mutation
  clock=start+1000;await permissions.revokeProject(project.id);clock=start+2000;await revoke();clock=start+3000;await allow(parent);individual=await fs.readFile(file);
 }finally{now.mock.restore();}
 assert.deepEqual(individual!,cascade!,'PE no longer retains whether this grant was individually revoked');
 assert.deepEqual(await fs.readFile(path.join(f.root,'coding/store.json')),codingBefore);
 const state=await permissions.readManagedArea();assert.equal((await permissions.authorize('coding.task.create',project.id)).allowed,false);
 // The identical-history proof is unchanged; Run44 deliberately replaces the unsafe automatic-regrant outcome.
 await assert.rejects(coding.allocateManagedLocation({...input,area:state.area!},async p=>p),/revoked/);
 assert.equal((await permissions.authorize('coding.task.create',project.id)).allowed,false);
 await fs.writeFile(path.join(home,'r43-identical-pe-cascade.json'),cascade!);await fs.writeFile(path.join(home,'r43-identical-pe-individual.json'),individual!);
 t.diagnostic(JSON.stringify({root:f.root,projectId:project.id,identicalCanonicalBytes:true,allocatorRefusedIndividualRevocation:true,areaRevision:state.area!.revision}));
});
for(const scenario of ['missing-location','missing-revoked-area','unregistered-entry'] as const)test('Run44 approved named exclusion '+scenario,async t=>{
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'f3-'+scenario+'-')),area=await allow(parent),project=await coding.allocateManagedLocation({area,access:'user',conversationId:'r43-'+scenario},async p=>p);
 if(scenario==='missing-location')await fs.rename(project.realPath,path.join(parent,'retained-absent-location'));
 if(scenario==='missing-revoked-area'){await revoke();await fs.rename(area.path,path.join(parent,'retained-absent-area'));}
 if(scenario==='unregistered-entry')await fs.writeFile(path.join(area.path,'retained-unregistered.txt'),'never claim these bytes');
 t.diagnostic(JSON.stringify({root:f.root,parent,area:area.path,projectId:project.id,project:project.realPath,scenario}));
 await assert.doesNotReject((await import('./backupCapture.js')).captureDataRoot(f.root,{temporaryRoot:home}),'approved exclusion must not block otherwise valid canonical backup');
});
