import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fixture,coding,fs,path} from './codingBuild.fixture.js';
import {home} from './codingBuild.fixture.js';
const conversations=await import('./conversations.js');
const {projects}=await import('./projects.js');

after(async()=>coding.prepareForShutdown());
const op=conversations.organizeConversationWorkspace;
const command=(revision:number,operationId:string,args:Record<string,unknown>)=>op({version:1,access:'user',operationId,expectedOrganizationRevision:revision,...args});
const exec=promisify(execFile);

test('chat metadata and read state use one organization writer and survive a fresh read',async()=>{
 await fixture();const created=await conversations.createConversation({version:1,operationId:'chat',access:'user',expectedRevision:0,experience:'zer0',projectId:null});
 const id=created.conversationId;
 const initial=(await conversations.loadWorkspace('user')).workspace.conversations[0];
 let w=await command(0,'rename',{op:'rename-chat',conversationId:id,expectedTitle:initial.title,title:'Duplicate title'});
 w=await command(1,'pin',{op:'pin',conversationId:id,expectedPinned:false,pinned:true});
 w=await command(2,'unread',{op:'mark-unread',conversationId:id,expectedReadState:null});
 assert.equal(w.conversations[0].title,'Duplicate title');assert.equal(w.conversations[0].pinned,true);
 assert.deepEqual(w.conversations[0].readState,{throughMessageId:null,forcedUnread:true});
 w=await command(3,'read',{op:'mark-read',conversationId:id,expectedReadState:{throughMessageId:null,forcedUnread:true},throughMessageId:null});
 assert.deepEqual(w.conversations[0].readState,{throughMessageId:null,forcedUnread:false});
 assert.deepEqual((await conversations.loadWorkspace('user')).workspace,w);
 const saved=await conversations.saveWorkspace('user',[{...w.conversations[0],title:'Main UI title',pinned:false}],id,w.revision);
 assert.equal(saved.conversations[0].title,'Main UI title');assert.equal(saved.conversations[0].pinned,false);
 assert.deepEqual(saved.conversations[0].readState,w.conversations[0].readState);
 const forged=structuredClone(saved.conversations);delete forged[0].readState;
 await assert.rejects(conversations.saveWorkspace('user',forged,id,saved.revision),conversations.WorkspaceConflict);
});

test('sections and manual ordering change sidebar only, with stale commands refused',async()=>{
 await fixture();let w=await conversations.saveWorkspace('user',[
  {id:'a',title:'Same',createdAt:1,updatedAt:1,messages:[]},
  {id:'b',title:'Same',createdAt:2,updatedAt:2,messages:[]},
 ],'a',0);
 w=await command(0,'section',{op:'create-section',name:'Work'});const sectionId=w.organization!.sections[0].id;
 w=await command(1,'rename-section',{op:'rename-section',sectionId,expectedName:'Work',name:'Current'});
 w=await command(2,'move-a',{op:'move',conversationId:'a',expectedSectionId:null,sectionId,beforeId:null});
 w=await command(3,'move-b',{op:'move',conversationId:'b',expectedSectionId:null,sectionId,beforeId:'a'});
 assert.equal(w.organization?.sort,'manual');assert.equal(w.conversations.find(c=>c.id==='b')?.sectionId,sectionId);
 assert.ok((w.conversations.find(c=>c.id==='b')?.sortOrder??999)<(w.conversations.find(c=>c.id==='a')?.sortOrder??-1));
 assert.deepEqual(w.conversations.map(c=>c.id),['a','b']);
 await assert.rejects(command(3,'stale',{op:'move',conversationId:'b',expectedSectionId:sectionId,sectionId:null,beforeId:null}),conversations.WorkspaceConflict);
 w=await command(4,'remove',{op:'remove-section',sectionId,expectedName:'Current'});
 assert.equal(w.organization?.sections.length,0);assert.equal(w.conversations.find(c=>c.id==='a')?.sectionId,null);
 assert.equal(w.conversations.find(c=>c.id==='b')?.sectionId,null);
});

test('ordinary Project movement survives unrelated reply revision and preserves canonical turn',async()=>{
 const f=await fixture();const p=await projects.create({name:'Organize'},0);
 let w=await conversations.saveWorkspace('user',[{id:'chat',title:'Chat',createdAt:1,updatedAt:1,messages:[{id:'owner',role:'user',content:'Hello',createdAt:1}]}],'chat',0);
 const heldPaths=['coding/store.json','permissions/store.json'].map(name=>path.join(f.root,name));
 const heldBytes=await Promise.all([...heldPaths,path.join(f.repo,'src/base.txt')].map(name=>fs.readFile(name)));
 const observedRevision=w.revision;
 w=await conversations.saveWorkspace('user',[{...w.conversations[0],messages:[...w.conversations[0].messages,{id:'answer',role:'assistant',content:'Hi',createdAt:2}]}],'chat',w.revision);
 const before=structuredClone(w.conversations[0].messages);
 w=await command(0,'project',{op:'set-project',conversationId:'chat',expectedRevision:observedRevision,expectedProjectId:null,projectId:p.id});
 assert.equal(w.conversations[0].projectId,p.id);assert.deepEqual(w.conversations[0].messages,before);
 await assert.rejects(command(1,'stale-target',{op:'set-project',conversationId:'chat',expectedRevision:w.revision,expectedProjectId:null,projectId:null}));
 w=await command(1,'standalone',{op:'set-project',conversationId:'chat',expectedRevision:w.revision,expectedProjectId:p.id,projectId:null});
 assert.equal(w.conversations[0].projectId,undefined);assert.deepEqual(w.conversations[0].messages,before);
 assert.deepEqual(await Promise.all([...heldPaths,path.join(f.repo,'src/base.txt')].map(name=>fs.readFile(name))),heldBytes);
});

test('mark-read refuses a newer canonical reply without hiding it',async()=>{
 await fixture();let w=await conversations.saveWorkspace('user',[{id:'chat',title:'Chat',createdAt:1,updatedAt:1,messages:[{id:'owner',role:'user',content:'Hello',createdAt:1}]}],'chat',0);
 w=await conversations.saveWorkspace('user',[{...w.conversations[0],messages:[...w.conversations[0].messages,{id:'answer',role:'assistant',content:'New',createdAt:2}]}],'chat',w.revision);
 await assert.rejects(command(0,'read-stale',{op:'mark-read',conversationId:'chat',expectedReadState:null,throughMessageId:'owner'}),conversations.WorkspaceConflict);
 assert.equal((await conversations.loadWorkspace('user')).workspace.conversations[0].readState,undefined);
});

test('name, pin, unread, section and manual order survive a fresh process',async()=>{
 await fixture();let w=await conversations.saveWorkspace('user',[
  {id:'a',title:'First',createdAt:1,updatedAt:1,messages:[]},
  {id:'b',title:'Second',createdAt:2,updatedAt:2,messages:[]},
 ],'a',0);
 w=await command(0,'fresh-name',{op:'rename-chat',conversationId:'a',expectedTitle:'First',title:'Fresh title'});
 w=await command(1,'fresh-pin',{op:'pin',conversationId:'a',expectedPinned:false,pinned:true});
 w=await command(2,'fresh-unread',{op:'mark-unread',conversationId:'a',expectedReadState:null});
 w=await command(3,'fresh-section',{op:'create-section',name:'Fresh section'});
 const sectionId=w.organization!.sections[0].id;
 w=await command(4,'fresh-move',{op:'move',conversationId:'a',expectedSectionId:null,sectionId,beforeId:null});
 const child="import './server/codingBuild.fixture.ts'; const c=await import('./server/conversations.ts');const w=(await c.loadWorkspace('user')).workspace;process.stdout.write(JSON.stringify({organization:w.organization,conversations:w.conversations.map(x=>({id:x.id,title:x.title,pinned:x.pinned,sectionId:x.sectionId,readState:x.readState,sortOrder:x.sortOrder}))}));";
 const {stdout}=await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx','--input-type=module','-e',child],{cwd:process.cwd(),env:{...process.env,ZEROOS_BUILD_FIXTURE_HOME:home}});
 const observed=JSON.parse(stdout);
 assert.equal(observed.organization.sort,'manual');assert.equal(observed.organization.sections[0].id,sectionId);
 assert.deepEqual(observed.conversations.find((c:{id:string})=>c.id==='a'),{id:'a',title:'Fresh title',pinned:true,sectionId,readState:{throughMessageId:null,forcedUnread:true},sortOrder:0});
});
