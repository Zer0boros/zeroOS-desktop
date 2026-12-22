import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
const fixtureHome = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-phase2b-'));
process.env.HOME = fixtureHome;
const { handle } = await import('./routes/projects.js');
const { projects } = await import('./projects.js');
const conversations = await import('./conversations.js');
const transition = await import('./projectArchiveTransition.js');
const { dispatchRoutes } = await import('./routes/dispatch.js');
const { ordinaryOperations } = await import('./ordinaryOperations.js');
const { handle: conversationRoute } = await import('./routes/conversations.js');
const { runChatRequest } = await import('./chatRequests.js');
const { spawnSync } = await import('node:child_process');
const { captureDataRoot } = await import('./backupCapture.js');
const { validateLifecycleIntegrity } = await import('./lifecycleIntegrity.js');
const root = path.join(fixtureHome,'ZeroOS');
const accesses = ['user','advanced','admin'] as const;
const chat = (id:string, projectId?:string) => ({id,title:id,createdAt:1,updatedAt:2,...(projectId?{projectId}:{}),
 messages:[{id:`m_${id}`,role:'user' as const,content:'heliotrope synthetic',createdAt:1}]});
async function request(routePath:string, body:Record<string,unknown>={}, method='POST') {
 let status=0; let response: any;
 await dispatchRoutes({req:{method} as IncomingMessage,res:{} as ServerResponse,url:new URL(`http://fixture.invalid${routePath}`),
 sessionSecret:'fixture',readJson:async()=>body,streamUpload:async()=>0,sendJson:(_r,c,b)=>{status=c;response=b;}},[handle,conversationRoute]);
 return {status,response};
}
async function seed() {
 await projects.create({id:'p',name:'Atlas'});
 await projects.create({id:'other',name:'Other'});
 for (const access of accesses) await conversations.saveWorkspace(access,[chat('A','p'),chat('B','p'),chat('outside','other')],'A',0);
}
async function readStores() {return Promise.all(['projects/index.json',...accesses.map(a=>`conversations/${a}.json`)].map(f=>fs.readFile(path.join(root,f),'utf8')));}
test.beforeEach(async()=>{
 await conversations.flushConversationWrites(); await projects.flush(); ordinaryOperations.open('off');
 await fs.rm(root,{recursive:true,force:true});
});

// Register tests and cleanup together after all asynchronous imports.
test('authoritative Project archive review route exists', async () => {
  let code = 0;
  const handled = await handle({ req: { method: 'POST' } as IncomingMessage, res: {} as ServerResponse,
    url: new URL('http://fixture.invalid/projects/p/archive-review'), sessionSecret: 'fixture',
    readJson: async () => ({}), streamUpload: async () => 0, sendJson: (_r,c) => {code=c;} });
  assert.equal(handled, true);
  assert.ok(code >= 400, 'unowned/missing Project is refused');
});
test.after(async () => { await fs.rm(fixtureHome,{recursive:true,force:true}); });

test('selective archive across all three stores preserves legacy/content/Assets and Restore never reattaches excluded chats',async()=>{
 await seed();
 // References are unchanged by the transition; no Asset lifecycle API is invoked.
 const userFile=path.join(root,'conversations/user.json'); const raw=JSON.parse(await fs.readFile(userFile,'utf8'));
 raw.conversations[0].messages[0].assetId='asset_img_fixture'; raw.conversations[1].messages[0].imageUrl='data:image/png;base64,fixture';
 await fs.writeFile(userFile,JSON.stringify(raw));
 const before=await readStores();
 const review=await request('/projects/p/archive-review'); assert.equal(review.status,200);
 assert.equal(review.response.data.members.length,6); assert.deepEqual(Object.keys(review.response.data.revisions),accesses);
 const selected=accesses.map(access=>({access,id:'A'}));
 const result=await request('/projects/p/archive',{token:review.response.data.token,selected}); assert.equal(result.status,200);
 assert.equal(result.response.data.id,'p'); assert.equal(result.response.data.state,'archived');
 for (const [i,access] of accesses.entries()) {
  const current=(await conversations.loadWorkspace(access)).workspace;
  const original=JSON.parse(before[i+1]).conversations;
  assert.deepEqual(current.conversations.map(c=>c.id),original.map((c:{id:string})=>c.id));
  assert.deepEqual(current.conversations[0],original[0]);
  assert.deepEqual(current.conversations[1],(({projectId: _p,...rest})=>rest)(original[1]));
  assert.equal('state' in current.conversations[1],false);
  assert.deepEqual((await conversations.servingConversations(access,'active')).conversations.map(c=>c.id),['B','outside']);
  assert.deepEqual((await conversations.servingConversations(access,'archived')).conversations.map(c=>c.id),['A']);
 }
 const search=await request('/conversations/recall/search',{access:'user',query:'heliotrope',scope:'all'});
 assert.equal(search.status,200); assert.ok(search.response.data.results.every((r:{conversationId:string})=>r.conversationId!=='A'));
 const archived=await request('/conversations?access=user&view=archived',{},'GET'); assert.equal(archived.response.data.workspace.conversations[0].projectName,'Atlas');
 const fetch=await request('/conversations/recall/fetch',{access:'user',conversationId:'A',messageIds:['m_A']}); assert.deepEqual(fetch.response.data.passages,[]);
 const restore=await request('/projects/p/restore'); assert.equal(restore.status,200);
 for(const access of accesses){ const ws=(await conversations.loadWorkspace(access)).workspace; assert.equal(ws.conversations[0].projectId,'p');assert.equal(ws.conversations[1].projectId,undefined); }
});

for (const policy of ['all','none','empty'] as const) test(`Archive ${policy} and completed replay are valid`,async()=>{
 if(policy==='empty')await projects.create({id:'p',name:'Empty'});else await seed();
 const review=await transition.reviewProjectArchive(root,'p');
 const selected=policy==='all'?review.members.map(({access,id})=>({access,id})):[];
 await transition.commitProjectArchive(root,'p',review.token,selected);
 const after=await readStores().catch(()=>[]);
 await transition.commitProjectArchive(root,'p',review.token,selected);
 if(after.length)assert.deepEqual(await readStores(),after);
 assert.equal((await projects.list()).projects.find(p=>p.id==='p')?.state,'archived');
 if(policy==='none')for(const access of accesses)assert.ok((await conversations.loadWorkspace(access)).workspace.conversations.every(c=>c.projectId!=='p'));
});

test('Backup capture accepts a settled Phase-2D Archive and rejects its incomplete predecessor',async()=>{
 await seed();
 const review=await transition.reviewProjectArchive(root,'p');
 await assert.rejects(transition.commitProjectArchive(root,'p',review.token,[],async step=>{
  if(step==='write:0')throw new Error('synthetic interruption');
 }),/synthetic interruption/);
 await assert.rejects(captureDataRoot(root),/Project archive is incomplete/);
 await transition.recoverProjectArchive(root);
 assert.equal((await projects.list()).projects.find(project=>project.id==='p')?.state,'archived');
 const capture=await captureDataRoot(root);
 try {
  assert.equal(await fs.readFile(path.join(capture.dataRoot,transition.projectArchiveIntentFile),'utf8'),
   await fs.readFile(path.join(root,transition.projectArchiveIntentFile),'utf8'));
 } finally {await capture.cleanup();}
});

for(const mutation of ['rename','join','leave','revision','archive','delete'] as const)test(`stale ${mutation} review rejects with zero mutation`,async()=>{
 await seed(); const review=await transition.reviewProjectArchive(root,'p');
 if(mutation==='rename')await projects.update('p',{name:'Changed'});
 else if(mutation==='archive')await projects.archive('p');
 else if(mutation==='delete'){
  const deletion=await transition.reviewProjectLifecycle(root,'p','project-delete');
  await transition.commitProjectLifecycle(root,'p','project-delete',deletion.token,[]);
 }
 else await conversations.mutateWorkspace('user',ws=>({currentId:ws.currentId,conversations:mutation==='join'?[...ws.conversations,chat('new','p')]:ws.conversations.map(c=>c.id==='A'?{...c,...(mutation==='leave'?{projectId:undefined}:{title:'new title'})}:c)}));
 const before=await readStores(); await assert.rejects(transition.commitProjectArchive(root,'p',review.token,[])); assert.deepEqual(await readStores(),before);
});
for(const [name,selection] of [['foreign',[{access:'user',id:'outside'}]],['duplicate',[{access:'user',id:'A'},{access:'user',id:'A'}]],['bad access',[{access:'root',id:'A'}]],['malformed',{}]] as const)test(`direct API rejects ${name} selection`,async()=>{
 await seed();const review=await transition.reviewProjectArchive(root,'p');const before=await readStores();
 const result=await request('/projects/p/archive',{token:review.token,selected:selection});assert.ok(result.status>=400);assert.deepEqual(await readStores(),before);
});
test('wrong Project ID / token and missing Project refuse without writes',async()=>{
 await seed();const review=await transition.reviewProjectArchive(root,'p');const before=await readStores();
 for(const [id,token] of [['other',review.token],['missing',review.token],['p','wrong']])assert.ok((await request(`/projects/${id}/archive`,{token,selected:[]})).status>=400);
 assert.deepEqual(await readStores(),before);
});
test('missing token with no prior intent is rejected as a stale review without writes',async()=>{
 await seed();const before=await readStores();
 await assert.rejects(transition.commitProjectArchive(root,'p',undefined,[]),transition.ProjectArchiveConflict);
 assert.deepEqual(await readStores(),before);
 await assert.rejects(fs.access(path.join(root,transition.projectArchiveIntentFile)));
});
test('malformed store and incompatible explicit member lifecycle fail before intent',async()=>{
 await seed();const file=path.join(root,'conversations/admin.json');const before=await fs.readFile(file,'utf8');
 await fs.writeFile(file,'{broken');await assert.rejects(transition.reviewProjectArchive(root,'p'));
 const raw=JSON.parse(before);raw.schemaVersion=2;for(const c of raw.conversations)delete c.experience;raw.conversations[0].state='active';await fs.writeFile(file,JSON.stringify(raw));
 assert.equal((await transition.reviewProjectArchive(root,'p')).members.length,6);
 raw.conversations[0].state='archived';await fs.writeFile(file,JSON.stringify(raw));
 await assert.rejects(transition.reviewProjectArchive(root,'p'),/archivedAt/);
 await assert.rejects(fs.access(path.join(root,transition.projectArchiveIntentFile)));
});

const steps=['intent','write:0','progress:0','write:1','progress:1','write:2','progress:2','write:3','progress:3','completed'];
for(const step of steps)test(`process interruption at ${step}; fresh process resumes exact intent`,async()=>{
 await seed(); const review=await transition.reviewProjectArchive(root,'p');
 const moduleUrl=new URL('./projectArchiveTransition.ts',import.meta.url).href;
 const code=`const m=await import(${JSON.stringify(moduleUrl)}); await m.commitProjectArchive(${JSON.stringify(root)},'p',${JSON.stringify(review.token)},[],async s=>{if(s===${JSON.stringify(step)})process.exit(77)});`;
 const stopped=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',code],{cwd:process.cwd(),encoding:'utf8'});
 assert.equal(stopped.status,77,stopped.stderr);
 if(step!=='completed'){
  await assert.rejects(transition.assertProjectArchiveSettled(root),/incomplete/);
  await assert.rejects(captureDataRoot(root),/incomplete/);
  await assert.rejects(validateLifecycleIntegrity(root),/incomplete/);
  assert.equal((await request('/conversations?access=user',{},'GET')).status,409);
 }
 const resumed=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',`const m=await import(${JSON.stringify(moduleUrl)});await m.recoverProjectArchive(${JSON.stringify(root)});`],{cwd:process.cwd(),encoding:'utf8'});
 assert.equal(resumed.status,0,resumed.stderr);await transition.assertProjectArchiveSettled(root);
 const after=await readStores();await transition.recoverProjectArchive(root);assert.deepEqual(await readStores(),after);
 assert.equal((await projects.list()).projects.find(p=>p.id==='p')?.state,'archived');
 for(const access of accesses){const ws=(await conversations.loadWorkspace(access)).workspace;assert.ok(ws.conversations.every(c=>c.projectId!=='p'));assert.equal(ws.conversations.length,3);}
});
test('malformed or unprovable intent fails closed without subsequent mutation',async()=>{
 await seed(); const review=await transition.reviewProjectArchive(root,'p');
 await assert.rejects(transition.commitProjectArchive(root,'p',review.token,[],async step=>{if(step==='intent')throw new Error('stop');}));
 const intentFile=path.join(root,transition.projectArchiveIntentFile);const valid=await fs.readFile(intentFile,'utf8');const before=await readStores();
 for(const body of ['{broken',JSON.stringify({...JSON.parse(valid),progress:7}),JSON.stringify({...JSON.parse(valid),selected:[{access:'root',id:'A'}]})]){
  await fs.writeFile(intentFile,body);await assert.rejects(transition.recoverProjectArchive(root));await assert.rejects(transition.assertProjectArchiveSettled(root));assert.deepEqual(await readStores(),before);
 }
 await fs.writeFile(intentFile,valid);await fs.appendFile(path.join(root,'conversations/user.json'),' ');
 const changed=await readStores();await assert.rejects(transition.recoverProjectArchive(root),/authority/);assert.deepEqual(await readStores(),changed);
});
test('pending recovery is wired before Supervisor integrity/READY and Restore qualification refuses pending state',async()=>{
 const source=await fs.readFile(new URL('./supervisor.ts',import.meta.url),'utf8');
 const recovery = 'await recoverProjectArchive(archiveRoot);';
 const adoption = "await (await import('./conversations.js')).adoptCodingWorkspace('user',undefined,{resumeOnly:true,expectedRoot:archiveRoot});";
 const lines = source.split('\n').map(line=>line.trim());
 const positions = lines.flatMap((line,i)=>line===recovery?[i]:[]);
 assert.equal(positions.length,2);
 assert.deepEqual(lines.slice(positions[0]+1,positions[0]+4),[adoption,
  "integrityRun = await integrityCache.prepareIntegrityCache(archiveRoot, 'start');",
  'knowledgeCheck = await validateLifecycleIntegrity(archiveRoot, integrityRun.digest);']);
 assert.deepEqual(lines.slice(positions[1]+1,positions[1]+3),[adoption,'const check = await validateLifecycleIntegrity(archiveRoot);']);
 const restore=await fs.readFile(new URL('./restoreQualification.ts',import.meta.url),'utf8');assert.match(restore,/await assertProjectArchiveSettled\(root\)/);
});

test('selected context is refused; detached context is ordinary and writable',async()=>{
 await seed();const review=await transition.reviewProjectArchive(root,'p');
 await transition.commitProjectArchive(root,'p',review.token,[{access:'user',id:'A'}]);
 for(const id of ['A','B']){
  let generated=0;let projectContext: string|undefined='unexpected';
  const origin={id:`phase2b_${id}`,access:'user' as const,conversationId:id,userMessageId:`m_${id}`,capability:'chat' as const,mode:'chat' as const};
  const result=await runChatRequest(origin,{requestId:origin.id,access:'user',conversationId:id,userMessageId:`m_${id}`,capability:'chat',
    ...(id==='A'?{projectId:'p'}:{}),messages:[{id:`m_${id}`,role:'user',content:'heliotrope synthetic'}]},()=>true,async(_signal,context)=>{
     generated++;projectContext=context.projectId;return {ok:true,text:'synthetic reply'};
    });
  assert.equal(generated,id==='A'?0:1);
  if(id==='B'){assert.equal(projectContext,undefined);assert.equal(result.status,'completed');}
 }
 const journal=await fs.readFile(path.join(root,transition.projectArchiveIntentFile),'utf8');
 assert.ok(!journal.includes('heliotrope')&&!journal.includes('synthetic reply'));
});

test('review refuses active Project work and capture drains an already owned operation',async()=>{
 await seed();const current=(await conversations.loadWorkspace('user')).workspace.conversations[0];
 const protection=conversations.protectGenerationTurn({id:'held',access:'user',conversationId:'A',userMessageId:'m_A',capability:'chat',mode:'chat'},current.messages[0],0,'p');
 assert.equal((await request('/projects/p/archive-review')).status,409);protection.release();
 const other=ordinaryOperations.acquire()!;
 let done=false;const reviewing=request('/projects/p/archive-review').then(r=>{done=true;return r;});
 await new Promise(resolve=>setTimeout(resolve,20));assert.equal(done,false);
 assert.equal(ordinaryOperations.acquire(),null);other.release();assert.equal((await reviewing).status,200);
});

test('independent overlapping reviews retain server BUSY and release ownership for a later review', async t => {
 await seed();
 const aEntered = latch(), bEntered = latch(), releaseA = latch(), releaseB = latch(), captured = latch();
 const begin = ordinaryOperations.beginCapture.bind(ordinaryOperations);
 t.mock.method(ordinaryOperations, 'beginCapture', (owner: Parameters<typeof ordinaryOperations.beginCapture>[0]) => {
  const gate = begin(owner); if (gate) captured.resolve(); return gate;
 });
 const held = (entered: ReturnType<typeof latch>, release: ReturnType<typeof latch>) => {
  let status = 0; let response: {data?: {token?:string};error?: {message?:string};code?:string} = {};
  const done = dispatchRoutes({req:{method:'POST'} as IncomingMessage,res:{} as ServerResponse,
   url:new URL('http://fixture.invalid/projects/p/archive-review'),sessionSecret:'fixture',
   readJson:async()=>{entered.resolve();await release.promise;return {};},streamUpload:async()=>0,
   sendJson:(_r,c,b)=>{status=c;response=b as typeof response;}},[handle,conversationRoute]).then(()=>({status,response}));
  return done;
 };
 const first = held(aEntered, releaseA), second = held(bEntered, releaseB);
 await Promise.all([aEntered.promise,bEntered.promise]);
 releaseA.resolve(); await captured.promise;
 releaseB.resolve();
 const current = await second; const earlier = await first;
  assert.equal(current.status,409);
  assert.equal(current.response.error?.message,'Project Archive is busy. Reopen the review.');
  assert.equal(current.response.code,undefined);
 assert.equal(earlier.status,200); assert.ok(earlier.response.data?.token);
 assert.equal(ordinaryOperations.hasWork(),false);
 assert.equal((await request('/projects/p/archive-review')).status,200);
});

test('same-byte Project store replacement invalidates the reviewed version',async()=>{
 await seed();const review=await transition.reviewProjectArchive(root,'p');const file=path.join(root,'projects/index.json');
 const bytes=await fs.readFile(file);await fs.writeFile(file+'.replacement',bytes);await fs.rename(file+'.replacement',file);
 const before=await readStores();await assert.rejects(transition.commitProjectArchive(root,'p',review.token,[]));assert.deepEqual(await readStores(),before);
});
test('malformed intent cannot omit a reviewed member or add unknown fields',async()=>{
 await seed();const review=await transition.reviewProjectArchive(root,'p');
 await assert.rejects(transition.commitProjectArchive(root,'p',review.token,review.members.map(({access,id})=>({access,id})),async step=>{if(step==='intent')throw new Error('stop');}));
 const file=path.join(root,transition.projectArchiveIntentFile);const original=JSON.parse(await fs.readFile(file,'utf8'));const before=await readStores();
 await fs.writeFile(file,JSON.stringify({...original,unexpected:true}));await assert.rejects(transition.recoverProjectArchive(root),/malformed/);
 await fs.writeFile(file,JSON.stringify({...original,selected:[]}));await assert.rejects(transition.recoverProjectArchive(root),/membership/);assert.deepEqual(await readStores(),before);
});

// Canonical observation is not new work, but it shares the archive transaction boundary.
const { withProjectArchiveBoundary } = await import('./projectArchiveBoundary.js');
const { beginDataRootTransition } = await import('./dataRoot.js');
function latch() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
const turn = () => new Promise<void>(resolve => setImmediate(resolve));

test('canonical workspace observation survives closed admission without allowing new work or view bypasses', async () => {
 await seed(); const before = await readStores(); ordinaryOperations.close();
 for (const access of accesses) {
  const result = await request(`/conversations?access=${access}`, {}, 'GET');
  assert.equal(result.status, 200); assert.equal(result.response.data.workspace.access, access);
  assert.deepEqual(result.response.data.workspace.conversations.map((c: {id:string}) => c.id), ['A','B','outside']);
 }
 for (const route of ['/conversations', '/conversations?access=root', '/conversations?access=user&access=admin',
  '/conversations?access=user&view=active', '/conversations?access=user&view=archived', '/conversations?access=user&view=',
  '/conversations?access=user&unknown=1', '/conversations/recall/status?access=user', '/conversations/?access=user']) {
  const result = await request(route, {}, 'GET'); assert.equal(result.status, 409, route);
  assert.equal(result.response.code, 'ZEROOS-ORDINARY-ADMISSION-CLOSED', route);
 }
 for (const method of ['POST','PUT','PATCH','DELETE']) assert.equal((await request('/conversations?access=user', {}, method)).status, 409);
 assert.equal((await request('/ai-runtime/chat')).status, 409);
 assert.equal(ordinaryOperations.acquire(), null); assert.equal(ordinaryOperations.hasWork(), false);
 assert.deepEqual(await readStores(), before);
});

test('canonical observation keeps the data-root lease and does not initialize missing owner stores', async () => {
 ordinaryOperations.close();
 const result = await request('/conversations?access=user', {}, 'GET');
 assert.equal(result.status, 200); assert.equal(result.response.data.exists, false);
 await assert.rejects(fs.access(path.join(root, 'conversations/user.json')));
 await assert.rejects(fs.access(path.join(root, 'projects')));
 const release = beginDataRootTransition(); assert.ok(release);
 try {
  const blocked = await request('/conversations?access=user', {}, 'GET');
  assert.equal(blocked.status, 409); assert.equal(blocked.response.code, 'ZEROOS-DATA-ROOT-MOVE-CONFLICT');
 } finally { release(); }
 assert.equal((await request('/conversations?access=user', {}, 'GET')).status, 200);
});

test('reader owns boundary first: Archive waits and canonical reader sees pre-transition bytes', async t => {
 await seed(); const review = await transition.reviewProjectArchive(root, 'p');
 const entered = latch(), release = latch(); const read = fs.readFile.bind(fs); let held = false;
 t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
  const bytes = await read(...args);
  if (!held && String(args[0]) === path.join(root, 'conversations/user.json')) { held = true; entered.resolve(); await release.promise; }
  return bytes;
 });
 const reading = request('/conversations?access=user', {}, 'GET'); await entered.promise;
 assert.equal(beginDataRootTransition(), null, 'in-flight canonical observation pins the root');
 let boundaryPassed = false;
 const probe = withProjectArchiveBoundary(async () => { boundaryPassed = true; });
 const archiving = transition.commitProjectArchive(root, 'p', review.token, []);
 try { await turn(); assert.equal(boundaryPassed, false, 'reader must own the boundary through its awaited read'); }
 finally { release.resolve(); }
 const observed = await reading; await probe; await archiving;
 assert.equal(observed.status, 200); assert.equal(observed.response.data.workspace.conversations[0].projectId, 'p');
 assert.equal((await projects.list()).projects.find(p => p.id === 'p')?.state, 'archived');
 assert.equal((await request('/conversations?access=user', {}, 'GET')).response.data.workspace.conversations[0].projectId, undefined);
});

test('Archive after a durable workspace write blocks canonical observation and authoritative review until completed', async () => {
 await seed(); const review = await transition.reviewProjectArchive(root, 'p'); const entered = latch(), release = latch();
 const archiving = transition.commitProjectArchive(root, 'p', review.token, [], async step => {
  if (step === 'write:0') { entered.resolve(); await release.promise; }
 });
 await entered.promise;
 let observed = false, reviewed = false;
 const reading = request('/conversations?access=user', {}, 'GET').then(r => { observed = true; return r; });
 const reviewing = transition.reviewProjectArchive(root, 'other').then(r => { reviewed = true; return r; });
 let boundaryPassed = false; const probe = withProjectArchiveBoundary(async () => { boundaryPassed = true; });
 try { await turn(); assert.equal(observed, false); assert.equal(reviewed, false); assert.equal(boundaryPassed, false); }
 finally { release.resolve(); }
 await archiving; const result = await reading; await reviewing; await probe;
 assert.equal(result.status, 200); assert.equal(result.response.data.workspace.conversations[0].projectId, undefined);
 assert.equal((await projects.list()).projects.find(p => p.id === 'p')?.state, 'archived');
 await transition.assertProjectArchiveSettled(root);
});

for (const kind of ['pending','malformed'] as const) test(`canonical observation refuses ${kind} intent after boundary error release`, async () => {
 await seed(); const review = await transition.reviewProjectArchive(root, 'p');
 await assert.rejects(transition.commitProjectArchive(root, 'p', review.token, [], async step => { if (step === 'write:0') throw new Error('synthetic interruption'); }), /synthetic interruption/);
 const intentFile = path.join(root, transition.projectArchiveIntentFile);
 assert.equal(JSON.parse(await fs.readFile(intentFile, 'utf8')).state, 'in_progress');
 if (kind === 'malformed') await fs.writeFile(intentFile, '{malformed');
 const before = await readStores(); ordinaryOperations.close();
 const result = await request('/conversations?access=user', {}, 'GET');
 assert.equal(result.status, 409); assert.equal(result.response.data, undefined);
 assert.match(result.response.error.message, kind === 'pending' ? /incomplete/ : /JSON/);
 assert.deepEqual(await readStores(), before);
});

test('interrupted replay keeps readers fenced until deterministic recovery completes', async () => {
 await seed(); const review = await transition.reviewProjectArchive(root, 'p');
 await assert.rejects(transition.commitProjectArchive(root, 'p', review.token, [], async step => { if (step === 'write:0') throw new Error('first interruption'); }));
 await assert.rejects(transition.recoverProjectArchive(root, async step => { if (step === 'write:1') throw new Error('replay interruption'); }), /replay interruption/);
 assert.equal((await request('/conversations?access=user', {}, 'GET')).status, 409);
 const entered = latch(), release = latch();
 const recovering = transition.recoverProjectArchive(root, async step => { if (step === 'progress:1') { entered.resolve(); await release.promise; } });
 await entered.promise;
 let readDone = false, boundaryPassed = false;
 const reading = request('/conversations?access=admin', {}, 'GET').then(r => { readDone = true; return r; });
 const probe = withProjectArchiveBoundary(async () => { boundaryPassed = true; });
 try { await turn(); assert.equal(readDone, false); assert.equal(boundaryPassed, false); }
 finally { release.resolve(); }
 await recovering; await probe; const result = await reading;
 assert.equal(result.status, 200); assert.ok(result.response.data.workspace.conversations.every((c: {projectId?:string}) => c.projectId !== 'p'));
 await transition.assertProjectArchiveSettled(root); const after = await readStores();
 await transition.recoverProjectArchive(root); assert.deepEqual(await readStores(), after);
});

test('Archive drains accepted publication before entering Project boundary without a deadlock', async t => {
 await seed(); const review = await transition.reviewProjectArchive(root, 'p');
 const accepted = latch(), provider = latch(), captureStarted = latch();
 const begin = ordinaryOperations.beginCapture.bind(ordinaryOperations);
 t.mock.method(ordinaryOperations, 'beginCapture', (owner: Parameters<typeof ordinaryOperations.beginCapture>[0]) => { const gate = begin(owner); captureStarted.resolve(); return gate; });
 let published = false;
 const owned = dispatchRoutes({req:{method:'POST'} as IncomingMessage,res:{} as ServerResponse,url:new URL('http://fixture.invalid/synthetic-accepted'),
  sessionSecret:'fixture',readJson:async()=>({}),streamUpload:async()=>0,sendJson:()=>{}}, [async () => {
   accepted.resolve(); await provider.promise;
   await conversations.mutateWorkspace('admin', ws => ({currentId:ws.currentId,conversations:ws.conversations.map(c => c.id === 'outside' ? {...c,title:'accepted publication'} : c)}));
   published = true; return true;
  }]);
 await accepted.promise;
 // Review, rather than commit with a deliberately stale token, tests the route's identical drain/flush ordering.
 const reviewing = request('/projects/p/archive-review'); await captureStarted.promise;
 assert.equal(published, false); assert.equal(ordinaryOperations.acquire(), null);
 provider.resolve(); await owned; const result = await reviewing;
 assert.equal(result.status, 200); assert.equal(published, true); assert.notEqual(result.response.data.token, review.token);
 assert.equal((await conversations.loadWorkspace('admin')).workspace.conversations.find(c => c.id === 'outside')?.title, 'accepted publication');
});

test('canonical observation retains configuration fault handling and releases root ownership', async () => {
 const { configFilePath } = await import('./config.js'); const file = configFilePath();
 const original = await fs.readFile(file).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return undefined; });
 await fs.mkdir(path.dirname(file), {recursive:true}); await fs.writeFile(file, '{malformed'); ordinaryOperations.close();
 try {
  const result = await request('/conversations?access=user', {}, 'GET');
  assert.equal(result.status, 500); assert.equal(result.response.code, 'ZEROOS-CONFIG-FAULT');
  assert.equal(result.response.error.kind, 'invalid_json'); assert.equal(ordinaryOperations.hasWork(), false);
  const release = beginDataRootTransition(); assert.ok(release); release();
 } finally { if (original === undefined) await fs.rm(file); else await fs.writeFile(file, original); }
});
