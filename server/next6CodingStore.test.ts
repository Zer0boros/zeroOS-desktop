import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const home=await fs.mkdtemp(path.join(os.tmpdir(),'next6-coding-'));process.env.HOME=home;
const c=await import('./conversations.js');
const row=(id:string,experience:'zeroos'|'zer0')=>({id,title:id,createdAt:1,updatedAt:1,experience,messages:[]});
async function seed(){const file=await c.workspacePath('user');await fs.mkdir(path.dirname(file),{recursive:true});const raw=JSON.stringify({schemaVersion:5,revision:4,access:'user',currentId:'code',savedAt:1,conversations:[row('chat','zeroos'),row('code','zer0')]})+'\n';await fs.writeFile(file,raw);return {file,raw};}
test.beforeEach(async()=>{await c.flushConversationWrites();await fs.rm(path.join(home,'ZeroOS'),{recursive:true,force:true});});
test.after(async()=>{await c.flushConversationWrites();await fs.rm(home,{recursive:true,force:true});});
test('copy-once Coding adoption preserves exact original bytes and publishes an old-reader-refusing selection',async()=>{
 const {file,raw}=await seed();assert.equal(typeof c.adoptCodingWorkspace,'function');
 await c.adoptCodingWorkspace('user');
 assert.equal(await fs.readFile(path.join(path.dirname(file),'legacy-user.json'),'utf8'),raw);
 const primary=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(primary.schemaVersion,8);assert.equal(primary.codingSplitVersion,1);
 const coding=JSON.parse(await fs.readFile(path.join(path.dirname(file),'coding-user.json'),'utf8'));assert.deepEqual(coding.conversations.map((x:any)=>x.id),['code']);
 const before=await fs.readFile(file);await c.adoptCodingWorkspace('user');assert.deepEqual(await fs.readFile(file),before);
 assert.deepEqual((await c.loadWorkspace('user')).workspace.conversations.map(x=>x.id).sort(),['chat','code']);
 assert.throws(()=>c.parseStoredWorkspace('user',{...primary,schemaVersion:9}));
});
test('scoped saves use independent revisions, retain hidden rows and reject forged section or stale own revisions',async()=>{
 await seed();await c.adoptCodingWorkspace('user');
 const normal=await c.loadSectionWorkspace('user','zeroos'),coding=await c.loadSectionWorkspace('user','zer0');
 assert.deepEqual(normal.workspace.conversations.map(x=>x.id),['chat']);assert.deepEqual(coding.workspace.conversations.map(x=>x.id),['code']);
 const changed=normal.workspace.conversations.map(x=>({...x,title:'changed'}));
 await c.saveSectionWorkspace('user','zeroos',changed,'chat',normal.workspace.revision);
 await c.saveSectionWorkspace('user','zer0',coding.workspace.conversations,'code',coding.workspace.revision);
 await assert.rejects(c.saveSectionWorkspace('user','zer0',coding.workspace.conversations,'code',coding.workspace.revision),c.WorkspaceConflict);
 const fresh=await c.loadSectionWorkspace('user','zer0');await c.saveSectionWorkspace('user','zer0',fresh.workspace.conversations.map(x=>({...x,title:'code changed'})),'code',fresh.workspace.revision);
 assert.equal((await c.loadSectionWorkspace('user','zeroos')).workspace.conversations[0].title,'changed');
 await assert.rejects(c.saveSectionWorkspace('user','zeroos',fresh.workspace.conversations,'code',(await c.loadWorkspace('user')).workspace.revision));
});
test('failed adoption keeps original canonical bytes and refuses changed staged input',async()=>{
 const {file,raw}=await seed();await fs.writeFile(path.join(path.dirname(file),'coding-user.json'),'incompatible staged bytes');
 await assert.rejects(c.adoptCodingWorkspace('user'));
 assert.equal(await fs.readFile(file,'utf8'),raw);
 assert.equal(await fs.readFile(path.join(path.dirname(file),'coding-user.json'),'utf8'),'incompatible staged bytes');
});
test('published adoption never treats a missing selected file as an empty new workspace',async()=>{
 const {file}=await seed();await c.adoptCodingWorkspace('user');await fs.unlink(path.join(path.dirname(file),'coding-user.json'));
 await assert.rejects(c.loadWorkspace('user'));await assert.rejects(c.adoptCodingWorkspace('user'));
});
test('mixed Projects become independent mode-owned copies with exact original preservation',async()=>{
 const {projects}=await import('./projects.js');await projects.create({id:'p',name:'Synthetic mixed'});
 const {file}=await seed();const raw=JSON.parse(await fs.readFile(file,'utf8'));raw.conversations.forEach((r:any)=>r.projectId='p');await fs.writeFile(file,JSON.stringify(raw));
 const projectFile=path.join(path.dirname(path.dirname(file)),'projects/index.json'),original=await fs.readFile(projectFile,'utf8');await c.adoptCodingWorkspace('user');
 const ordinary=await c.withConversationSection('zeroos',()=>projects.list()),coding=await c.withConversationSection('zer0',()=>projects.list());assert.equal(ordinary.projects[0].name,'Synthetic mixed');assert.equal(coding.projects[0].name,'Synthetic mixed');
 await c.withConversationSection('zer0',()=>projects.update('p',{name:'Coding only'},coding.revision));assert.equal((await c.withConversationSection('zeroos',()=>projects.list())).projects[0].name,'Synthetic mixed');
 assert.equal(await fs.readFile(path.join(path.dirname(projectFile),'legacy-index.json'),'utf8'),original);
});
test('Project lifecycle review and interrupted recovery operate only on the selected mode',async()=>{
 const {projects}=await import('./projects.js'),journal=await import('./projectArchiveTransition.js');await projects.create({id:'p',name:'Mixed'});
 const {file}=await seed(),raw=JSON.parse(await fs.readFile(file,'utf8'));raw.conversations.forEach((r:any)=>r.projectId='p');await fs.writeFile(file,JSON.stringify(raw));await c.adoptCodingWorkspace('user');const root=path.dirname(path.dirname(file));
 const ordinary=await journal.reviewProjectArchive(root,'p');assert.deepEqual(ordinary.members.map(x=>x.id),['chat']);
 const code=await c.withConversationSection('zer0',()=>journal.reviewProjectArchive(root,'p'));assert.deepEqual(code.members.map(x=>x.id),['code']);
 await assert.rejects(journal.commitProjectArchive(root,'p',ordinary.token,[{access:'user',id:'code'}]));
 await assert.rejects(c.withConversationSection('zer0',()=>journal.commitProjectArchive(root,'p',code.token,[{access:'user',id:'code'}],async step=>{if(step==='write:3')throw Error('injected');})),/injected/);
 await journal.recoverProjectArchive(root);await journal.recoverProjectArchive(root);
 assert.equal((await c.withConversationSection('zeroos',()=>projects.list())).projects[0].state,'active');assert.equal((await c.withConversationSection('zer0',()=>projects.list())).projects[0].state,'archived');
 assert.deepEqual((await c.servingConversations('user','active')).conversations.map(x=>x.id),['chat']);
});
test('actual Studio routes scope reads and saves, and reject explicit cross-mode row substitution',async()=>{
 await seed();const {handle}=await import('./routes/conversations.js');
 const request=async(pathname:string,body?:Record<string,unknown>)=>{let status=0,value:any;await handle({req:{method:body?'POST':'GET'},res:{},url:new URL('http://synthetic'+pathname),sessionSecret:'synthetic',readJson:async()=>body??{},streamUpload:async()=>0,sendJson:(_r:any,s:number,b:any)=>{status=s;value=b;}} as any);return {status,value};};
 const normal=await request('/conversations?access=user&experience=zeroos'),code=await request('/conversations?access=user&experience=zer0');assert.deepEqual(normal.value.data.workspace.conversations.map((x:any)=>x.id),['chat']);assert.deepEqual(code.value.data.workspace.conversations.map((x:any)=>x.id),['code']);
 const wrong=await request('/conversations/delete?experience=zeroos',{access:'user',conversationId:'code',expectedRevision:normal.value.data.workspace.revision});assert.equal(wrong.status,400);
 const saved=await request('/conversations/save?experience=zeroos',{access:'user',conversations:normal.value.data.workspace.conversations,currentId:'chat',expectedRevision:normal.value.data.workspace.revision});assert.equal(saved.status,200,JSON.stringify(saved));assert.deepEqual((await c.loadSectionWorkspace('user','zer0')).workspace.conversations.map(x=>x.id),['code']);
});
test('interrupted copy-once publication refuses partial selection and resumes without replacing originals',async()=>{
 const {file,raw}=await seed(),{readFileSync}=await import('node:fs');
 await assert.rejects(c.adoptCodingWorkspace('user',()=>{if(JSON.parse(readFileSync(file,'utf8')).schemaVersion===8)throw Error('injected publication interruption');}),/injected/);
 await assert.rejects(c.loadWorkspace('user'),/incomplete/);const original=await fs.readFile(path.join(path.dirname(file),'legacy-user.json'),'utf8');assert.equal(original,raw);
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',"const c=await import('./server/conversations.ts');await c.adoptCodingWorkspace('user');await c.flushConversationWrites();"],{cwd:process.cwd(),env:{...process.env,HOME:home},timeout:15000});
 await c.validateCodingOriginalsAt(path.dirname(path.dirname(file)));assert.equal(await fs.readFile(path.join(path.dirname(file),'legacy-user.json'),'utf8'),raw);assert.deepEqual((await c.loadSectionWorkspace('user','zer0')).workspace.conversations.map(x=>x.id),['code']);
});
test('Coding Project delete/restore is independent of an identically named zeroOS Project',async()=>{
 const {projects}=await import('./projects.js'),journal=await import('./projectArchiveTransition.js');await projects.create({id:'p',name:'Mixed'});const {file}=await seed(),raw=JSON.parse(await fs.readFile(file,'utf8'));raw.conversations.forEach((r:any)=>r.projectId='p');await fs.writeFile(file,JSON.stringify(raw));await c.adoptCodingWorkspace('user');const root=path.dirname(path.dirname(file));
 const before=await fs.readFile(file);await c.withConversationSection('zer0',async()=>{const review=await journal.reviewProjectLifecycle(root,'p','project-delete');await journal.commitProjectLifecycle(root,'p','project-delete',review.token,[{access:'user',id:'code'}]);});
 assert.deepEqual(await fs.readFile(file),before);assert.equal((await c.withConversationSection('zeroos',()=>projects.list())).projects[0].state,'active');assert.equal((await c.withConversationSection('zer0',()=>projects.list())).projects[0].state,'deleted');
 const {purgeClock}=await import('./purgeClock.js');const clockReview=await purgeClock.review(root);await purgeClock.confirm(root,clockReview.token);
 await c.withConversationSection('zer0',async()=>{const review=await journal.reviewProjectLifecycle(root,'p','project-restore');await journal.commitProjectLifecycle(root,'p','project-restore',review.token,[{access:'user',id:'code'}]);});assert.deepEqual(await fs.readFile(file),before);assert.equal((await c.withConversationSection('zer0',()=>projects.list())).projects[0].state,'active');
});
test('Coding expiry purge never revives original records on reopening the adopted store',async()=>{
 const {file,raw}=await seed();await c.adoptCodingWorkspace('user');const coding=await c.loadSectionWorkspace('user','zer0');assert.equal(coding.workspace.conversations[0].id,'code');await (await import('./codingSessionDeleteLegacy.fixture.js')).seedRecentlyDeletedCodingSession(path.dirname(path.dirname(file)),'user','code');
 const deleted=(await c.loadSectionWorkspace('user','zer0')).workspace.conversations[0],root=path.dirname(path.dirname(file));const {PurgeClock}=await import('./purgeClock.js'),{commitExpiryPurge}=await import('./projectArchiveTransition.js');const clock=new PurgeClock(()=>({wall:deleted.purgeAfter!,mono:0,continuous:true}));const review=await clock.review(root);await clock.confirm(root,review.token);assert.equal((await commitExpiryPurge(root,clock)).chats,1);
 await c.adoptCodingWorkspace('user');assert.equal((await c.loadSectionWorkspace('user','zer0')).workspace.conversations.length,0);assert.equal(await fs.readFile(path.join(path.dirname(file),'legacy-user.json'),'utf8'),raw);assert.deepEqual((await c.loadSectionWorkspace('user','zeroos')).workspace.conversations.map(x=>x.id),['chat']);
});

for(const journalName of ['archive-transition.json','coding-archive-transition.json'])test('copy-once refuses unsettled '+journalName+' before publishing any selected store',async()=>{
 const {file,raw}=await seed(),root=path.dirname(path.dirname(file));await fs.mkdir(path.join(root,'projects'),{recursive:true});const journal=path.join(root,'projects',journalName);await fs.writeFile(journal,'{interrupted');
 await assert.rejects(c.adoptCodingWorkspace('user'));assert.equal(await fs.readFile(file,'utf8'),raw);assert.equal(await fs.readFile(journal,'utf8'),'{interrupted');assert.deepEqual((await fs.readdir(path.dirname(file))).sort(),['user.json']);assert.deepEqual((await fs.readdir(path.dirname(journal))).sort(),[journalName]);
});
test('a completed legacy Project journal permits adoption and idempotent restart',async()=>{
 const {projects}=await import('./projects.js'),journal=await import('./projectArchiveTransition.js');await projects.create({id:'p',name:'Mixed'});const {file}=await seed(),raw=JSON.parse(await fs.readFile(file,'utf8'));raw.conversations.forEach((r:any)=>r.projectId='p');await fs.writeFile(file,JSON.stringify(raw));const root=path.dirname(path.dirname(file));
 const review=await journal.reviewProjectArchive(root,'p');await journal.commitProjectArchive(root,'p',review.token,review.members.map(({access,id})=>({access,id})));const original=await fs.readFile(file);
 await c.adoptCodingWorkspace('user');await c.adoptCodingWorkspace('user');await c.validateCodingOriginalsAt(root);assert.deepEqual(await fs.readFile(path.join(path.dirname(file),'legacy-user.json')),original);assert.equal((await c.withConversationSection('zer0',()=>projects.list())).projects[0].state,'archived');
});


test('selected Coding schema 8 and its originals survive completion-preserving ordinary edits', async () => {
  const {file} = await seed();
  let current = (await c.loadWorkspace('user')).workspace;
  const rows = structuredClone(current.conversations);
  const ordinary = rows.find(row => row.id === 'chat')!;
  ordinary.messages.push({id: 'completion-question', role: 'user', content: 'Synthetic question', createdAt: 2});
  await c.saveWorkspace('user', rows, 'chat', current.revision);
  const origin = {
    id: 'coding-selection-completion', access: 'user' as const,
    conversationId: 'chat', userMessageId: 'completion-question',
    capability: 'chat' as const, mode: 'chat' as const
  };
  const reservation = c.protectGenerationTurn(origin, ordinary.messages[0], 0);
  try {
    await reservation.publish({id: 'completion-answer', role: 'assistant', content: 'Synthetic answer', createdAt: 3, completionReason: 'eos'});
  } finally {
    reservation.release();
  }
  current = (await c.loadWorkspace('user')).workspace;
  assert.equal(current.schemaVersion, 7, 'canonical publication still promotes legacy completion to schema 7');
  await c.adoptCodingWorkspace('user');
  const directory = path.dirname(file);
  const originalBytes = await fs.readFile(path.join(directory, 'legacy-user.json'));
  const codingBytes = await fs.readFile(path.join(directory, 'coding-user.json'));
  const selectedBefore = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(selectedBefore.schemaVersion, 8);
  const view = (await c.loadSectionWorkspace('user', 'zeroos')).workspace;
  const renamed = structuredClone(view.conversations);
  renamed[0].title = 'Ordinary renamed after completion';
  delete renamed[0].messages[1].completionReason;
  await c.saveSectionWorkspace('user', 'zeroos', renamed, 'chat', view.revision);
  const selectedAfter = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(selectedAfter.schemaVersion, 8);
  assert.equal(selectedAfter.codingSplitVersion, 1);
  assert.equal(selectedAfter.codingLegacySha256, selectedBefore.codingLegacySha256);
  assert.deepEqual(selectedAfter.conversations[0].messages, selectedBefore.conversations[0].messages);
  assert.deepEqual(await fs.readFile(path.join(directory, 'legacy-user.json')), originalBytes);
  assert.deepEqual(await fs.readFile(path.join(directory, 'coding-user.json')), codingBytes);
  assert.equal((await c.loadSectionWorkspace('user', 'zeroos')).workspace.conversations[0].title, renamed[0].title);
});

async function publishedCodingAnswer(withMetadata=true) {
  const {file} = await seed();
  const current = (await c.loadWorkspace('user')).workspace;
  const code = current.conversations.find(row => row.id === 'code')!;
  code.messages.push({id:'question', role:'user', content:'Synthetic question', createdAt:2});
  await c.saveWorkspace('user', current.conversations, 'code', current.revision);
  const owner = c.protectGenerationTurn({id:'coding-label',access:'user',conversationId:'code',
    userMessageId:'question',capability:'chat',mode:'chat'},code.messages[0],0);
  try {
    await owner.publish({id:'answer',role:'assistant',content:'Synthetic reply',createdAt:3,completionReason:'eos',
      ...(withMetadata ? {model:'Coder 14B',capability:'chat'} : {})});
  } finally { owner.release(); }
  await c.adoptCodingWorkspace('user');
  const directory = path.dirname(file);
  const originals = () => Promise.all([file,path.join(directory,'legacy-user.json')].map(f => fs.readFile(f)));
  return { originals, codingFile:path.join(directory,'coding-user.json') };
}

test('a Coding rename by an older editor retains the recorded reply model and capability',async()=>{
  const {originals} = await publishedCodingAnswer();
  const untouched = await originals();
  const current = (await c.loadSectionWorkspace('user','zer0')).workspace;
  const rows = structuredClone(current.conversations);
  const reply = rows[0].messages[1];
  assert.equal(reply.model,'Coder 14B');
  assert.equal(reply.capability,'chat');
  rows[0].title = 'Renamed';
  delete reply.model;
  delete reply.capability;
  delete reply.provenanceOrigin;
  delete reply.completionReason;
  await c.saveSectionWorkspace('user','zer0',rows,'code',current.revision);
  const saved = (await c.loadSectionWorkspace('user','zer0')).workspace;
  assert.equal(saved.conversations[0].title,'Renamed');
  assert.deepEqual(saved.conversations[0].messages,current.conversations[0].messages);
  assert.deepEqual(await originals(),untouched);
});

for(const withMetadata of [true,false])test('ordinary Coding save cannot '+(withMetadata?'replace':'invent')+' a finished reply model or capability',async()=>{
  const {originals,codingFile} = await publishedCodingAnswer(withMetadata);
  const untouched = await originals();
  const bytes = await fs.readFile(codingFile);
  const current = (await c.loadSectionWorkspace('user','zer0')).workspace;
  for(const change of [{model:'Other model'},{capability:'search'}]){
    const rows = structuredClone(current.conversations);
    const reply = rows[0].messages[1];
    delete reply.provenanceOrigin;
    delete reply.completionReason;
    Object.assign(reply,change);
    await assert.rejects(c.saveSectionWorkspace('user','zer0',rows,'code',current.revision), c.WorkspaceConflict);
    assert.deepEqual(await fs.readFile(codingFile),bytes);
    assert.deepEqual(await originals(),untouched);
  }
});

test('finished Coding replies with duplicate old IDs retain their ordered model bindings',async()=>{
  const {file} = await seed();
  const old = JSON.parse(await fs.readFile(file,'utf8'));
  old.schemaVersion = 7;
  old.conversations[1].messages = ['Model A','Model B'].map(model=>({
    id:'dup',role:'assistant',content:'Same text',createdAt:2,model,capability:'chat',
    provenanceOrigin:'server-recorded',completionReason:'length'
  }));
  await fs.writeFile(file,JSON.stringify(old));
  await c.adoptCodingWorkspace('user');
  const current = (await c.loadSectionWorkspace('user','zer0')).workspace;
  const rows = structuredClone(current.conversations);
  rows[0].messages.reverse();
  await assert.rejects(c.saveSectionWorkspace('user','zer0',rows,'code',current.revision),c.WorkspaceConflict);
  for(const reply of rows[0].messages) delete reply.model;
  rows[0].title = 'Unrelated rename';
  await c.saveSectionWorkspace('user','zer0',rows,'code',current.revision);
  const saved = (await c.loadSectionWorkspace('user','zer0')).workspace;
  assert.deepEqual(saved.conversations[0].messages,current.conversations[0].messages);
});
