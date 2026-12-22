import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {fixture,coding,fs,path,home,controls} from './codingBuild.fixture.js';
import {elements,harness,settle,words} from '../client/phase2dUiHarness.ts';
import {ProjectClient} from '../src/zer0/api/projectClient';
const c=await import('./conversations.js'),{projects}=await import('./projects.js'),chat=await import('./chatRequests.js');
const {handle:projectRoute}=await import('./routes/projects.js'),{handle:conversationRoute}=await import('./routes/conversations.js');
const {ProjectControls}=await import('../src/zer0/navigation/ProjectControls.tsx');
after(async()=>coding.prepareForShutdown());
let seq=0;
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>resolve=r);return {promise,resolve};};
async function member(projectId:string,title:string){const w=(await c.loadWorkspace('user')).workspace;const made=await c.createConversation({version:1,operationId:'m'+(++seq),access:'user',experience:'zeroos',projectId,expectedRevision:w.revision});let next=(await c.loadWorkspace('user')).workspace;const row=next.conversations.find(r=>r.id===made.conversationId)!;row.title=title;row.messages=[{id:'q'+seq,role:'user',content:'Hello',createdAt:1}];next=await c.saveWorkspace('user',next.conversations,made.conversationId,next.revision);return next.conversations.find(r=>r.id===made.conversationId)!;}
async function held(row:Awaited<ReturnType<typeof member>>){const entered=deferred(),release=deferred(),requestId='held'+(++seq);let frozen:string|undefined;const work=chat.runChatRequest({id:requestId,access:'user',conversationId:row.id,userMessageId:row.messages[0].id,capability:'chat',mode:'chat'},{requestId,access:'user',conversationId:row.id,userMessageId:row.messages[0].id,projectId:row.projectId,capability:'chat',messages:[{id:row.messages[0].id,role:'user',content:'Hello'}],attachmentSelection:[]},()=>true,async(signal,context)=>{frozen=context.projectId;entered.resolve();await release.promise;signal.throwIfAborted();return {ok:true,text:'Hello'};});await entered.promise;return {work,release,requestId,frozen};}
function transport(afterResponse?:(url:URL,body:Record<string,unknown>,method:string)=>Promise<void>,before?:(url:URL,body:Record<string,unknown>,method:string)=>Response|undefined){const sent:{url:string;method:string;body:Record<string,unknown>}[]=[];const client=new ProjectClient(async(input,init)=>{const url=new URL(String(input)),method=init?.method??'GET',body=init?.body?JSON.parse(String(init.body)):{};sent.push({url:url.pathname,method,body});const replaced=before?.(url,body,method);if(replaced)return replaced;let status=0,response:unknown;const context={sessionSecret:'run39-disposable-session',req:{method} as IncomingMessage,res:{} as ServerResponse,url,readJson:async()=>body,streamUpload:async()=>{throw Error('excluded');},sendJson:(_r:ServerResponse,code:number,value:unknown)=>{status=code;response=value;}};if(!await projectRoute(context))assert.equal(await conversationRoute(context),true);await afterResponse?.(url,body,method);return new Response(JSON.stringify(response),{status});});return {client,sent};}
async function preserved(root:string){return Promise.all(['coding/store.json','permissions/store.json'].map(p=>fs.readFile(path.join(root,p))));}
function chatTransport(...args:Parameters<typeof transport>){
 const endpoint=transport(...args);
 endpoint.client.setExperience('zeroos');
 return endpoint;
}

test('removal rechecks a live reply at queued publication; harmless organization preserves frozen context and exact cancellation',async()=>{
 await fixture();const p=await projects.create({name:'Source'},0),other=await projects.create({name:'Destination'},1),row=await member(p.id,'Live');const live=await held(row);const {client}=chatTransport();
 try{
  const blocked=deferred(),release=deferred();const blocker=c.mutateWorkspace('user',async()=>{blocked.resolve();await release.promise;return undefined;});await blocked.promise;
  const revision=(await c.loadWorkspace('user')).workspace.revision;const queued=client.organize({version:1,operationId:'remove',access:'user',expectedOrganizationRevision:0,op:'remove-member',conversationId:row.id,expectedRevision:revision,expectedProjectId:p.id,projectId:null});const rejected=assert.rejects(queued,/active reply/i);release.resolve();await blocker;await rejected;
  await client.organize({version:1,operationId:'pin',access:'user',expectedOrganizationRevision:0,op:'pin',projectId:p.id,pinned:true});
  await client.organize({version:1,operationId:'section',access:'user',expectedOrganizationRevision:1,op:'create-section',name:'Work'});
  let w=(await c.loadWorkspace('user')).workspace;await client.organize({version:1,operationId:'place',access:'user',expectedOrganizationRevision:2,op:'move',projectId:p.id,sectionId:w.organization!.sections[0].id});
  w=(await c.loadWorkspace('user')).workspace;await client.organize({version:1,operationId:'ordinary',access:'user',expectedOrganizationRevision:3,op:'set-project',conversationId:row.id,expectedRevision:w.revision,expectedProjectId:p.id,projectId:other.id});
  assert.equal(live.frozen,p.id);assert.equal((await c.loadWorkspace('user')).workspace.conversations[0].projectId,other.id);assert.equal(chat.cancelOwnedChatRequest('unrelated').cancelled,true);assert.equal(chat.chatRequestSnapshots(live.requestId)[0].status,'running');assert.equal(chat.chatRequestSnapshots(live.requestId)[0].cancellationRequested,undefined);assert.equal(chat.cancelOwnedChatRequest(live.requestId).cancelled,true);
 }finally{live.release.resolve();await live.work;}
});
test('real-store mixed archive and partial removal report each outcome, retain live work and resume only explicitly',async()=>{
 const f=await fixture(),p=await projects.create({name:'Mixed'},0),idle=await member(p.id,'Idle'),liveRow=await member(p.id,'Live');const live=await held(liveRow),{client}=chatTransport(),before=await preserved(f.root),source=await fs.readFile(path.join(f.repo,'src/base.txt')),results:string[]=[];
 try{
  await client.archiveMembers((await client.members(p.id)).members,t=>results.push(t));assert.ok(results.some(t=>t.startsWith('Idle: archived')));assert.ok(results.some(t=>t.startsWith('Live: refused')));
  await client.removeProjectMembers(p.id,t=>results.push(t));assert.ok(results.includes('Live: not moved — An active reply must finish before removing this chat from its Project.'),results.join('\n'));assert.ok(results.some(t=>t.startsWith('Project kept')));const rows=(await c.loadWorkspace('user')).workspace.conversations;assert.equal(rows.find(r=>r.id===idle.id)!.projectId,undefined);assert.equal(rows.find(r=>r.id===idle.id)!.state,'archived');assert.equal(rows.find(r=>r.id===liveRow.id)!.projectId,p.id);assert.equal((await projects.list()).projects[0].state,'active');
  assert.deepEqual(await preserved(f.root),before);assert.deepEqual(await fs.readFile(path.join(f.repo,'src/base.txt')),source);
 }finally{live.release.resolve();await live.work;}
 await client.removeProjectMembers(p.id,t=>results.push(t));assert.equal((await projects.list()).projects[0].state,'archived');assert.equal((await client.members(p.id)).members.length,0);
});
test('lost removal reply reconciles by GET with no automatic repeated mutation',async()=>{
 await fixture();const p=await projects.create({name:'Lost'},0);await member(p.id,'First');await member(p.id,'Second');let lost=true;
 const {client,sent}=chatTransport(async(url,_body,method)=>{if(lost&&method==='POST'&&url.pathname==='/conversations/organize'){lost=false;throw new TypeError('lost response after committed membership');}});
 await assert.rejects(client.removeProjectMembers(p.id,()=>{}),/lost response/);assert.equal(sent.filter(r=>r.method==='POST').length,1);assert.equal((await client.members(p.id)).members.length,1);await client.list();assert.equal(sent.filter(r=>r.method==='POST').length,1);
 await client.removeProjectMembers(p.id,()=>{});assert.equal(sent.filter(r=>r.url==='/conversations/organize').length,2);assert.equal((await projects.list()).projects[0].state,'archived');
});
test('concurrently added member prevents final archive even with unchanged Projects revision',async()=>{
 await fixture();const p=await projects.create({name:'Concurrent'},0);await member(p.id,'First');let added=false;
 const {client}=chatTransport(async(url,_body,method)=>{if(!added&&method==='GET'&&url.pathname==='/projects'){added=true;await member(p.id,'New concurrent member');}});
 await assert.rejects(client.removeProjectMembers(p.id,()=>{}),/member/i);assert.equal((await projects.list()).projects[0].state,'active');assert.equal((await client.members(p.id)).members.length,1);
});
test('edit, pin and section persist across a fresh process without generic-save erasure',async()=>{
 const f=await fixture(),p=await projects.create({name:'Before'},0),{client}=chatTransport();await client.update(p.id,'After','Note',1);await client.organize({version:1,operationId:'pin',access:'user',expectedOrganizationRevision:0,op:'pin',projectId:p.id,pinned:true});await client.organize({version:1,operationId:'section',access:'user',expectedOrganizationRevision:1,op:'create-section',name:'Work'});let w=(await c.loadWorkspace('user')).workspace;await client.organize({version:1,operationId:'move',access:'user',expectedOrganizationRevision:2,op:'move',projectId:p.id,sectionId:w.organization!.sections[0].id});w=(await c.loadWorkspace('user')).workspace;await c.saveWorkspace('user',w.conversations,w.currentId,w.revision);
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');const result=await promisify(execFile)(process.execPath,['--import','tsx','server/projectOrganization.worker.ts',f.root],{cwd:path.resolve(import.meta.dirname,'..'),env:{...process.env,HOME:home}});assert.match(result.stdout,/After.*Note/);assert.match(result.stdout,/"pinned":true/);assert.match(result.stdout,/Work/);
});

// ZER0-PROJECT-REMOVE-PARTIAL-01: Remove project reports each chat, continues only past exact no-write refusals and keeps the Project.
const CODING_RUNNING='Linked Coding work is active.';
async function codingMember(projectId:string,title:string){const made=await c.createConversation({version:1,operationId:'z'+(++seq),access:'user',experience:'zer0',projectId,expectedRevision:(await c.loadWorkspace('user')).workspace.revision});let w=(await c.loadWorkspace('user')).workspace;const row=w.conversations.find(r=>r.id===made.conversationId)!;row.title=title;row.messages=[{id:'b'+seq,role:'user',content:'Build a clock',createdAt:1}];w=await c.saveWorkspace('user',w.conversations,made.conversationId,w.revision);return made.conversationId;}
async function runningCoding(id:string,codingProjectId:string,end:'interrupted'|'stopped'){
 let w=(await c.loadWorkspace('user')).workspace;const input={access:'user' as const,conversationId:id,userMessageId:w.conversations.find(r=>r.id===id)!.messages[0].id,requestId:'code'+(++seq),expectedRevision:w.revision};
 w=await c.associateConversationCodingProject(input,codingProjectId);const issued=await c.publishConversationCodingWork({...input,expectedRevision:w.revision});
 const entered=deferred(),hold=deferred();controls.hold=async()=>{entered.resolve();await hold.promise;if(end==='interrupted')throw Error('scripted provider connection lost after actual dispatch');};
 const task=await coding.submitConversationCodingTask(issued.reservation);await entered.promise;
 return {task,finish:async()=>{hold.resolve();controls.hold=undefined;for(let i=0;i<500&&(await coding.codingRuntimeCutoverReadiness()).reason==='Coding operation is outstanding.';i++)await new Promise(r=>setTimeout(r,10));}};
}
function removeDialog(project:{id:string;name:string},client:ProjectClient){
 const ui=harness(()=>ProjectControls({project:{id:project.id,name:project.name,note:'',state:'active'},revision:0,client,disabled:false,refresh:async()=>{},select:()=>{},children:null}));
 const find=(label:string)=>elements(ui.render()).find(e=>words(e.props.children)===label);
 const text=()=>words(ui.render()).replace(/\s+/g,' ');
 const quiet=async()=>{for(let i=0;i<300&&text().includes('Waiting for current operation');i++){await settle();await new Promise(r=>setTimeout(r,5));}await settle();assert.doesNotMatch(text(),/Waiting for current operation/);};
 return {ui,text,
  open:async()=>{const item=find('Remove project') as unknown as {props:{onSelect:()=>void}};item.props.onSelect();await quiet();},
  confirm:async()=>{const button=find('Confirm organization-only removal');assert.ok(button&&!button.props.disabled,'Confirm is available');button.props.onClick?.();await quiet();},
  locked:()=>!!find('Read current state — no retry')||!!find('Remove project')?.props.disabled};
}
const membership=async(projectId:string,ids:string[])=>{const rows=(await c.loadWorkspace('user')).workspace.conversations;return ids.map(id=>rows.find(r=>r.id===id)!.projectId===projectId?'in Project':'standalone');};
const projectState=async(client:ProjectClient,id:string)=>(await client.list()).projects.find(p=>p.id===id)!.state;

for(const order of ['idle first','Coding first'] as const)
test(`Remove project, ${order}: running then interrupted Coding work stays, every other chat moves, the Project stays active and unlocked`,async()=>{
 const f=await fixture(),p=await projects.create({name:'Remove '+order},0);
 const a=await codingMember(p.id,order==='idle first'?'Idle':'Coding'),b=await codingMember(p.id,order==='idle first'?'Coding':'Idle');
 const idle=order==='idle first'?a:b,code=order==='idle first'?b:a;const work=await runningCoding(code,f.project.id,'interrupted');
 const {client,sent}=transport(),dialog=removeDialog(p,client);
 try{
  await dialog.open();assert.match(dialog.text(),/Chats with running or unresolved work stay in the Project/);
  sent.length=0;await dialog.confirm();
  assert.deepEqual(await membership(p.id,[idle,code]),['standalone','in Project']);assert.equal(await projectState(client,p.id),'active');
  assert.equal(sent.filter(r=>r.method==='POST'&&r.url==='/conversations/organize').length,2,'the chat after the refused one is still tried');
  assert.ok(!sent.some(r=>r.url.endsWith('/archive-empty')),'a Project with members is never archived');
  const shown=dialog.text();
  assert.match(shown,/Idle: moved to standalone/);assert.ok(shown.includes(`Coding: not moved — ${CODING_RUNNING}`),shown);assert.match(shown,/Project kept: 1 chat could not be moved/);
  assert.equal(dialog.locked(),false,'a definite refusal does not lock the Project');assert.doesNotMatch(shown,/Stopped|Idle · user/);assert.match(shown,/Coding · user · active/);
 }finally{await work.finish();}
 assert.equal((await coding.listStatus()).tasks.find(t=>t.id===work.task.id)!.build?.stopReason,'provider_unconfirmed');
 const before=await preserved(f.root);sent.length=0;await dialog.confirm();
 assert.match(dialog.text(),/Coding: not moved — Coding interruption Runtime work remains live or unconfirmed\./);assert.doesNotMatch(dialog.text(),/Idle: moved/);
 assert.equal(dialog.locked(),false);assert.equal(await projectState(client,p.id),'active');assert.deepEqual(await membership(p.id,[idle,code]),['standalone','in Project']);
 assert.deepEqual(await preserved(f.root),before,'Coding and PE stores unchanged by refused removals');
 dialog.ui.restore();
});

test('Remove project retry after the Coding work stops moves the remaining chat and archives the empty Project',async()=>{
 const f=await fixture(),p=await projects.create({name:'Retry'},0),idle=await codingMember(p.id,'Idle'),code=await codingMember(p.id,'Coding');
 const work=await runningCoding(code,f.project.id,'stopped'),{client,sent}=transport(),dialog=removeDialog(p,client);
 try{await dialog.open();await dialog.confirm();assert.match(dialog.text(),/Project kept/);}finally{await work.finish();}
 sent.length=0;await dialog.confirm();
 assert.deepEqual(await membership(p.id,[idle,code]),['standalone','standalone']);assert.equal(await projectState(client,p.id),'archived');
 assert.deepEqual(sent.filter(r=>r.method==='POST').map(r=>r.url),['/conversations/organize',`/projects/${p.id}/archive-empty`]);
 assert.match(dialog.text(),/Coding: moved to standalone.*Empty Project archived/);assert.equal(dialog.locked(),false);
 dialog.ui.restore();
});

const json=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status});
for(const [name,reply] of [
 ['409 PROJECT_ARCHIVED with another reason (changed Project state)',()=>json(409,{ok:false,error:{code:'PROJECT_ARCHIVED',message:'Archived or deleted Project conversations are read-only. Restore the Project first.'}})],
 ['409 CONVERSATION_CONFLICT (stale revision)',()=>json(409,{ok:false,error:{code:'CONVERSATION_CONFLICT',message:'Organization revision changed. Read current state before another command.'}})],
 ['409 without a code',()=>json(409,{ok:false,error:{message:'Content access changed; response discarded.'}})],
 ['400 (may follow a write)',()=>json(400,{ok:false,error:{code:'CONVERSATION_SAVE_FAILED',message:'Content scope changed.'}})],
 ['500 carrying a refusal code',()=>json(500,{ok:false,error:{code:'CODING_CONTROL_REFUSED',message:CODING_RUNNING}})],
 ['409 CODING_CONTROL_REFUSED for a Coding-wide fault (changed Runtime generation)',()=>json(409,{ok:false,error:{code:'CODING_CONTROL_REFUSED',message:'Runtime generation changed outside its owner.'}})],
 ['409 CODING_CONTROL_REFUSED for an unavailable Coding store',()=>json(409,{ok:false,error:{code:'CODING_CONTROL_REFUSED',message:'Coding store unavailable.'}})],
 ['403 changed authority',()=>json(403,{ok:false,error:{code:'CODING_CONTROL_REFUSED',message:CODING_RUNNING}})],
 ['transport failure',()=>{throw new TypeError('Failed to fetch');}],
] as const)
test(`Remove project stops and requires a current-state read: ${name}`,async()=>{
 await fixture();const p=await projects.create({name:'Stop'},0),first=await codingMember(p.id,'First'),second=await codingMember(p.id,'Second');let once=true;
 const {client,sent}=transport(undefined,(url,_body,method)=>{if(once&&method==='POST'&&url.pathname==='/conversations/organize'){once=false;return reply();}return undefined;}),dialog=removeDialog(p,client);
 await dialog.open();await dialog.confirm();
 assert.equal(sent.filter(r=>r.method==='POST').length,1,'nothing after an ambiguous or changed outcome is sent');
 assert.deepEqual(await membership(p.id,[first,second]),['in Project','in Project']);assert.equal(await projectState(client,p.id),'active');
 assert.equal(dialog.locked(),true);assert.match(dialog.text(),/Stopped\. Remaining actions were not sent/);
 dialog.ui.restore();
});

test('Remove project stops when another window changes a later chat\'s membership mid-batch',async()=>{
 await fixture();const p=await projects.create({name:'Moving'},0),other=await projects.create({name:'Elsewhere'},1),first=await codingMember(p.id,'First'),second=await codingMember(p.id,'Second');await codingMember(other.id,'Already elsewhere');let moved=false;const {client:window2}=transport();
 const {client,sent}=transport(async(url,_body,method)=>{if(!moved&&method==='POST'&&url.pathname==='/conversations/organize'){moved=true;const {workspace:w}=await window2.workspace('user');await window2.organize({version:1,operationId:'elsewhere',access:'user',expectedOrganizationRevision:w.organization?.revision??0,op:'set-project',conversationId:second,expectedRevision:w.revision,expectedProjectId:p.id,projectId:other.id});}});
 await assert.rejects(client.removeProjectMembers(p.id,()=>{}),/Project membership changed/);
 assert.equal(sent.filter(r=>r.method==='POST').length,2);assert.ok(!sent.some(r=>r.url.endsWith('/archive-empty')));
 const rows=(await c.loadWorkspace('user')).workspace.conversations;assert.equal(rows.find(r=>r.id===first)!.projectId,undefined);assert.equal(rows.find(r=>r.id===second)!.projectId,other.id);assert.equal(await projectState(client,p.id),'active');
});


test('Remove project reports a chat whose reply is still running and moves the others',async()=>{
 await fixture();const p=await projects.create({name:'Replying'},0),busy=await codingMember(p.id,'Replying'),idle=await codingMember(p.id,'Idle');
 let w=(await c.loadWorkspace('user')).workspace;w.conversations.find(r=>r.id===busy)!.messages[0].content='Hello';w=await c.saveWorkspace('user',w.conversations,busy,w.revision);
 const live=await held(w.conversations.find(r=>r.id===busy)!);
 const {client,sent}=transport(),results:string[]=[];
 try{
  await client.removeProjectMembers(p.id,t=>results.push(t));
  assert.deepEqual(results,['Replying: not moved — An active reply must finish before removing this chat from its Project.','Idle: moved to standalone; work retained.','Project kept: 1 chat could not be moved. Try again when the work has finished or been resolved.']);
  assert.deepEqual(await membership(p.id,[busy,idle]),['in Project','standalone']);assert.ok(!sent.some(r=>r.url.endsWith('/archive-empty')));assert.equal(await projectState(client,p.id),'active');
 }finally{live.release.resolve();await live.work;}
});

test('Remove project in the ZER0 section: a lost response stops without replay; a member added concurrently blocks the archive',async()=>{
 await fixture();const p=await projects.create({name:'Lost Z'},0),first=await codingMember(p.id,'First'),second=await codingMember(p.id,'Second');let lost=true;
 const {client,sent}=transport(async(url,_body,method)=>{if(lost&&method==='POST'&&url.pathname==='/conversations/organize'){lost=false;throw new TypeError('lost response after committed membership');}});
 await assert.rejects(client.removeProjectMembers(p.id,()=>{}),/lost response/);
 assert.equal(sent.filter(r=>r.method==='POST').length,1,'no automatic retry or continuation');assert.deepEqual(await membership(p.id,[first,second]),['standalone','in Project']);
 let added=false;const late={id:''};
 const {client:again,sent:sent2}=transport(async(url,_body,method)=>{if(!added&&method==='GET'&&url.pathname==='/projects'){added=true;late.id=await codingMember(p.id,'New concurrent member');}});
 await assert.rejects(again.removeProjectMembers(p.id,()=>{}),/member/i);
 assert.equal(sent2.filter(r=>r.url==='/conversations/organize').length,1);assert.equal(await projectState(again,p.id),'active');
 assert.deepEqual(await membership(p.id,[first,second,late.id]),['standalone','standalone','in Project']);
});
