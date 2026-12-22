import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {RouteContext} from './routes/types.js';
const home=await fs.mkdtemp(path.join(os.tmpdir(),'run32-experience-'));process.env.HOME=home;
const c=await import('./conversations.js');const {handle}=await import('./routes/conversations.js');
const {projects}=await import('./projects.js');
const row=(id='browser')=>({id,title:'Owner title',createdAt:1,updatedAt:1,messages:[]});
async function route(body:object){let status=0,result:any;await handle({req:{method:'POST'},res:{},url:new URL('http://fixture/conversations/create'),readJson:async()=>body,sendJson:(_r:number,s:number,b:unknown)=>{status=s;result=b;}} as unknown as RouteContext);return {status,result};}
const input={version:1,operationId:'new-chat',access:'user',expectedRevision:0,experience:'zer0',projectId:null};
test.beforeEach(async()=>{await c.flushConversationWrites();await projects.flush();await fs.rm(path.join(home,'ZeroOS'),{recursive:true,force:true});});
test.after(async()=>{await c.flushConversationWrites();await fs.rm(home,{recursive:true,force:true});});
test('generic browser creation is zeroos; protected experience cannot be forged, removed or changed',async()=>{
 const saved=await c.saveWorkspace('user',[row()],'browser',0);assert.equal(saved.schemaVersion,5);assert.equal((saved.conversations[0] as any).experience,'zeroos');
 const bytes=await fs.readFile(await c.workspacePath('user'));
 for(const experience of [undefined,'zer0']){const rows=structuredClone(saved.conversations) as any[];if(experience===undefined)delete rows[0].experience;else rows[0].experience=experience;await assert.rejects(c.saveWorkspace('user',rows,'browser',saved.revision),c.WorkspaceConflict);}
 await assert.rejects(c.saveWorkspace('user',[...saved.conversations,{...row('forged'),experience:'zer0'}],'browser',saved.revision),c.WorkspaceConflict);
 assert.deepEqual(await fs.readFile(await c.workspacePath('user')),bytes);
});
test('create is scoped, idempotent across reload, and rejects changed inputs for same operation',async()=>{
 const a=await route(input);assert.equal(a.status,200);const id=a.result.data.conversationId;const before=await fs.readFile(await c.workspacePath('user'));
 assert.equal((await route(input)).result.data.conversationId,id);assert.deepEqual(await fs.readFile(await c.workspacePath('user')),before);
 assert.equal((await route({...input,experience:'zeroos'})).status,409);assert.equal((await route({...input,expectedRevision:1})).status,409);
 const current=(await c.loadWorkspace('user')).workspace;assert.equal(current.conversations.length,1);assert.equal((current.conversations[0] as any).experience,'zer0');
 assert.equal((await route({...input,operationId:'other',expectedRevision:0})).status,409);
 assert.equal((await route({...input,operationId:'project',expectedRevision:current.revision,projectId:'missing'})).status,409);
});
test('v1-v4 legacy rows remain untagged and unchanged while v5 fields are protected on both save paths',async()=>{
 const file=await c.workspacePath('user');await fs.mkdir(path.dirname(file),{recursive:true});
 for(const schemaVersion of [1,2,3,4]){await fs.writeFile(file,JSON.stringify({schemaVersion,revision:0,access:'user',conversations:[row('legacy')],currentId:'legacy',savedAt:1}));
  const saved=await c.saveWorkspace('user',[row('legacy'),row('new')],'new',0);assert.deepEqual(saved.conversations[0],row('legacy'));assert.equal((saved.conversations[1] as any).experience,'zeroos');
  for(const fields of [{sectionId:null},{sortOrder:0},{readState:{throughMessageId:null,forcedUnread:true}},{forkRef:{version:1}}]){const rows=structuredClone(saved.conversations);Object.assign(rows[0],fields);await assert.rejects(c.saveWorkspace('user',rows,'new',saved.revision));}
 }
});
test('zeroos explicit Build text routes only to ordinary canonical Chat, never consent or Coding',async()=>{
 const saved=await c.saveWorkspace('user',[{...row(),messages:[{id:'m',role:'user',content:'Build a furniture website',createdAt:1}]}],'browser',0);
 const {routeConversationTurn,bindConversationCodingProject}=await import('./conversationCodingAdapter.js');const request={version:1 as const,access:'user' as const,conversationId:'browser',userMessageId:'m',requestId:'request',expectedRevision:saved.revision};
 const result=await routeConversationTurn(request);assert.equal(result.proposal.route,'chat');assert.ok(result.chatBody);assert.equal(result.needsProject,undefined);assert.equal(result.task,undefined);
 await assert.rejects(bindConversationCodingProject({...request,confirm:true,projectId:'fake'}));
});
test('existing continuation owner preserves recorded experience without cloning Coding association',async()=>{
 const saved=await c.saveWorkspace('user',[{...row(),messages:[{id:'m',role:'user',content:'Hello',createdAt:1}]}],'browser',0);
 const next=await c.continueConversation('user','browser',saved.revision);assert.equal(next.conversation.experience,'zeroos');assert.equal(next.conversation.codingProjectRef,undefined);
});
test('closed dormant v5 forms round-trip; generic writers preserve but cannot publish or remove them',async()=>{
 const future={...row('future'),experience:'zer0',sectionId:'section',sortOrder:1,readState:{throughMessageId:'m',forcedUnread:false},forkRef:{version:1,kind:'history',operationId:'fork',source:{access:'user',conversationId:'old',revision:1,throughMessageId:'old-m'},messageMap:[{sourceId:'old-m',newId:'m',sha256:'a'.repeat(64)}],omitted:{attachments:0,systemRows:0},seedOperationId:null,createdAt:1},messages:[{id:'m',role:'user',content:'Bound input',createdAt:1,inputRef:{version:1,projectContext:null,references:[]}}]};
 const organization={version:1,revision:1,sort:'manual',sections:[{id:'section',name:'Work',order:0}],projectPlacements:[]};
 const value={schemaVersion:5,access:'user',revision:1,currentId:'future',savedAt:1,organization,conversations:[future]};
 assert.deepEqual(c.parseStoredWorkspace('user',value),value);
 for(const mutation of [{...value,schemaVersion:8},{...value,organization:{...organization,extra:true}},{...value,conversations:[{...future,readState:{...future.readState,extra:true}}]}])assert.throws(()=>c.parseStoredWorkspace('user',mutation));
 const file=await c.workspacePath('user');await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(value));
 const saved=await c.saveWorkspace('user',[{...future,title:'Rename only'}],'future',1);assert.deepEqual(saved.organization,organization);assert.deepEqual(saved.conversations[0].messages,future.messages);
 for(const key of ['sectionId','sortOrder','readState','forkRef'] as const){const changed:any=structuredClone(saved.conversations);delete changed[0][key];await assert.rejects(c.saveWorkspace('user',changed,'future',saved.revision),c.WorkspaceConflict);}
 const changed=structuredClone(saved.conversations);delete changed[0].messages[0].inputRef;await assert.rejects(c.saveWorkspace('user',changed,'future',saved.revision),c.WorkspaceConflict);
 await assert.rejects(c.saveWorkspace('user',[...saved.conversations,{...row('forge'),messages:future.messages}],'future',saved.revision),c.WorkspaceConflict);
 assert.deepEqual((await c.loadWorkspace('user')).workspace,saved);
});

test('both experiences survive a fresh server process; concurrent scoped duplicates create one chat',async()=>{
 const project=await projects.create({id:'organization',name:'Organization'});
 const request={...input,projectId:project.id};
 const results=await Promise.all([c.createConversation(request),c.createConversation(request)]);assert.deepEqual(results[0],results[1]);
 const admin=await c.createConversation({...input,access:'admin',experience:'zeroos'});assert.notEqual(admin.conversationId,results[0].conversationId);
 const before=await fs.readFile(await c.workspacePath('user'));
 const code=`const c=await import(${JSON.stringify(new URL('./conversations.ts',import.meta.url).href)});const request=${JSON.stringify(request)};console.log(JSON.stringify({duplicate:await c.createConversation(request),user:(await c.loadWorkspace('user')).workspace.conversations.map(c=>c.experience),admin:(await c.loadWorkspace('admin')).workspace.conversations.map(c=>c.experience)}));`;
 const result=await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',code],{cwd:process.cwd(),env:{...process.env,HOME:home}});
 assert.deepEqual(JSON.parse(result.stdout),{duplicate:results[0],user:['zer0'],admin:['zeroos']});assert.deepEqual(await fs.readFile(await c.workspacePath('user')),before);
});
