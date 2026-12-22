import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import sync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { StoredConversation } from './conversations.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RouteContext } from './routes/types.js';
const home = await fs.mkdtemp(path.join(os.tmpdir(), 'r04-service-'));
process.env.HOME = home;
const service = await import('./conversations.js');
const { projects: canonicalProjects } = await import('./projects.js');
const { handle } = await import('./routes/conversations.js');
const dir = path.join(home, 'ZeroOS', 'conversations');
const file = path.join(dir, 'user.json');
const chat = (id: string, projectId?: string): StoredConversation => ({ experience:'zeroos', id, title: id, createdAt: 1, updatedAt: 2, pinned: true, ...(projectId ? {projectId} : {}), messages: [{ id: `m-${id}`, role: 'user', content: `retain ${id}`, createdAt: 1, attachments: [{id:'a',name:'file.txt',kind:'file',dataUrl:'data:text/plain;base64,YQ=='}] }] });
async function route(body: Record<string, unknown>, pathname = '/conversations/save') {
  let status = 0; let result: any;
  await handle({req: {method:'POST'} as IncomingMessage,res:{} as ServerResponse,url:new URL(`http://fixture.invalid${pathname}`),sendJson: (_res, code, value) => {status=code;result=value;},readJson:async()=>body,streamUpload:async()=>0,sessionSecret:'fixture'} as RouteContext);
  return {status, result};
}
function deferred() { let resolve!:()=>void; const promise = new Promise<void>(r=>resolve=r); return {promise,resolve}; }
test.beforeEach(async()=>{await service.flushConversationWrites();await canonicalProjects.flush();await fs.rm(path.join(home,'ZeroOS'),{recursive:true,force:true});await canonicalProjects.create({id:'p',name:'P'});await canonicalProjects.create({id:'q',name:'Q'});});
test.after(async()=>{await service.flushConversationWrites();await fs.rm(home,{recursive:true,force:true});});

test('same baseline stale replacement now returns structured 409 and keeps newer bytes; deletion and resurrection rejected', async()=>{
  const base = await service.saveWorkspace('user',[chat('original')],'original',0);
  const newer = await service.saveWorkspace('user',[...base.conversations,chat('newer')],'newer',base.revision);
  const bytes = await fs.readFile(file,'utf8');
  const stale = await route({access:'user',conversations:base.conversations,currentId:'original',expectedRevision:base.revision});
  assert.equal(stale.status,409); assert.equal(stale.result.error.code,'CONVERSATION_CONFLICT');
  assert.equal(stale.result.error.currentRevision,newer.revision); assert.equal(await fs.readFile(file,'utf8'),bytes);
  await assert.rejects(service.saveWorkspace('user',[],'',base.revision),service.WorkspaceConflict);
  await assert.rejects(service.saveWorkspace('user',[chat('newer')],'newer',newer.revision),/Recently Deleted/);
  const deleted = await service.transitionConversation('user','original','deleted',newer.revision);
  await assert.rejects(service.saveWorkspace('user',newer.conversations,'original',newer.revision),service.WorkspaceConflict);
  assert.deepEqual((await service.loadWorkspace('user')).workspace,deleted);
});

test('comparison is inside serialization: simultaneous first migration and existing revision writes commit exactly once',async()=>{
  for(const revision of [0,1]) {
    const existing=(await service.loadWorkspace('user')).workspace.conversations;const rows=(id:string)=>[...existing.filter(c=>c.id!==id),chat(id)];const results=await Promise.allSettled([service.saveWorkspace('user',rows('a'),'a',revision),service.saveWorkspace('user',rows('b'),'b',revision)]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(results.filter(r=>r.status==='rejected' && r.reason instanceof service.WorkspaceConflict).length,1);
    assert.equal((await service.loadWorkspace('user')).workspace.revision,revision+1);
  }
});

test('revisionless files load without rewrite; missing and malformed preconditions/schema/revisions take distinct paths',async()=>{
  assert.equal((await service.loadWorkspace('user')).workspace.revision,0);
  await fs.mkdir(dir,{recursive:true});
  const legacy={schemaVersion:1,access:'user',conversations:[{...chat('old'),experience:undefined}],currentId:'old',savedAt:123};
  await fs.writeFile(file,JSON.stringify(legacy)); const bytes=await fs.readFile(file,'utf8');
  assert.equal((await service.loadWorkspace('user')).workspace.revision,0);assert.equal(await fs.readFile(file,'utf8'),bytes);
  for(const expectedRevision of [undefined,null,-1,0.1,'0',Number.MAX_SAFE_INTEGER+1]) {
    assert.equal((await route({access:'user',conversations:[],currentId:'',expectedRevision})).status,400);
    assert.equal(await fs.readFile(file,'utf8'),bytes);
  }
  assert.equal((await service.saveWorkspace('user',[((({experience:_,...legacy})=>legacy)(chat('old')))],'old',0)).revision,1);
  for(const patch of [{revision:null},{revision:-1},{revision:'1'},{schemaVersion:999},{access:'admin'},{conversations:null}]) {
    await fs.writeFile(file,JSON.stringify({...legacy,...patch}));
    await assert.rejects(service.loadWorkspace('user'));
    await assert.rejects(service.saveWorkspace('user',[],'',0));
  }
});

for (const serverFirst of [true,false]) {
  test(`continuation races browser in ${serverFirst?'server':'browser'} commit order`,async(t)=>{
    const base=await service.saveWorkspace('user',[chat('source','p'),chat('unrelated')],'source',0);
    await service.flushConversationWrites();
    const entered=deferred(),release=deferred(); const rename=fs.rename.bind(fs); let held=false;
    t.mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{
      if(String(args[1])===file&&!held){held=true;entered.resolve();await release.promise;}return rename(...args);
    });
    const browser=()=>service.saveWorkspace('user',[...base.conversations,chat('browser')],'browser',base.revision);
    const server=()=>service.continueConversation('user','source',base.revision);
    const first=serverFirst?server():browser(); await entered.promise;
    const second=serverFirst?browser():server(); release.resolve();
    const results=await Promise.allSettled([first,second]);
    assert.equal(results[0].status,'fulfilled');
    assert.equal(results[1].status,'rejected');
    const current=(await service.loadWorkspace('user')).workspace;
    assert.deepEqual(current.conversations.find(c=>c.id==='unrelated'),chat('unrelated'));
    if(!serverFirst) assert.deepEqual(current.conversations.find(c=>c.id==='browser'),chat('browser'));
    if(serverFirst) {
      const continuation=current.conversations.find(c=>c.continuation)!;
      assert.equal(continuation.continuation?.sourceConversationId,'source');
      assert.ok(JSON.stringify(continuation.continuation).includes('retain source'));
      assert.equal(current.revision,base.revision+1);
    }
  });
}

test('server-to-server project transformations preserve unrelated records',async()=>{
  await service.saveWorkspace('user',[chat('source','p'),chat('other','q'),chat('unrelated')],'source',0);
  await Promise.all([
    service.mutateWorkspace('user',current=>({conversations:current.conversations.map(c=>c.id==='source'?{...c,title:'renamed'}:c),currentId:current.currentId})),
    service.mutateWorkspace('user',current=>({conversations:current.conversations.map(c=>c.projectId==='q'?{...c,projectId:undefined}:c),currentId:current.currentId})),
  ]);
  assert.deepEqual((await service.loadWorkspace('user')).workspace.conversations,[{...chat('source','p'),title:'renamed'},chat('other'),chat('unrelated')]);
});

for(const failure of ['open','rename'] as const) test(`${failure} failure preserves canonical bytes/revision, excludes rejected Recall, and queue recovers`,async(t)=>{
  await service.saveWorkspace('user',[chat('old')],'old',0);await service.flushConversationWrites();const bytes=await fs.readFile(file,'utf8');
  const original=fs[failure].bind(fs); const mock=t.mock.method(fs,failure,(...args: any[])=>{
    if(String(args[0]).includes('user.json.tmp-')) return Promise.reject(new Error('injected write failure'));
    return (original as (...args:any[])=>unknown)(...args);
  });
  await assert.rejects(service.saveWorkspace('user',[chat('old'),chat('rejected')],'rejected',1),/injected/);
  assert.equal(await fs.readFile(file,'utf8'),bytes);await service.flushConversationWrites();
  assert.ok(!(await fs.readFile(path.join(dir,'recall-index-user.json'),'utf8')).includes('rejected'));
  mock.mock.restore();assert.equal((await service.saveWorkspace('user',[chat('old'),chat('recovered')],'recovered',1)).revision,2);
});

test('unavailable derived index does not turn committed canonical save into failure',async()=>{
  await fs.mkdir(path.join(dir,'recall-index-user.json'),{recursive:true});
  const saved=await service.saveWorkspace('user',[chat('committed')],'committed',0);await service.flushConversationWrites();
  assert.equal(saved.revision,1);assert.deepEqual((await service.loadWorkspace('user')).workspace,saved);
});

test('continuation route returns committed revision and rejects a stale source packet version',async()=>{
  const base=await service.saveWorkspace('user',[chat('source')],'source',0);
  assert.equal((await route({access:'user',sourceConversationId:'source'},'/conversations/continue')).status,400);
  const result=await route({access:'user',sourceConversationId:'source',expectedRevision:base.revision},'/conversations/continue');
  assert.equal(result.status,200);assert.equal(result.result.data.workspace.revision,2);
  assert.equal((await route({access:'user',sourceConversationId:'source',expectedRevision:base.revision},'/conversations/continue')).status,409);
});

test('unreviewed hard removal is rejected without changing canonical chats or Project metadata',async()=>{
  const before=await service.saveWorkspace('user',[chat('remove','p'),chat('keep')],'remove',0);
  await assert.rejects(service.saveWorkspace('user',[chat('keep')],'keep',before.revision),/Recently Deleted/);
  assert.deepEqual((await service.loadWorkspace('user')).workspace,before);
  assert.equal((await canonicalProjects.list()).projects.find(item=>item.id==='p')?.state,'active');
});

test('exclusive staging refuses a filename occupied by another writer and preserves both files', async t => {
  const original = await service.saveWorkspace('user',[chat('original')],'original',0);
  const open = fs.open.bind(fs);
  let occupied = '';
  t.mock.method(fs,'open',async (...args:Parameters<typeof fs.open>) => {
    if (String(args[0]).startsWith(file+'.tmp-') && !occupied) {
      occupied = String(args[0]);
      const other = await open(occupied,'wx',0o600);
      try { await other.writeFile('other writer'); } finally { await other.close(); }
    }
    return open(...args);
  });
  await assert.rejects(service.saveWorkspace('user',[...original.conversations,chat('new')],'new',original.revision),{code:'EEXIST'});
  assert.equal(await fs.readFile(occupied,'utf8'),'other writer');
  assert.deepEqual((await service.loadWorkspace('user')).workspace,original);
});

test('partial temporary-file write failure leaves old bytes intact, removes the temporary file and allows a subsequent commit',async(t)=>{
  await service.saveWorkspace('user',[chat('old')],'old',0);await service.flushConversationWrites();const bytes=await fs.readFile(file,'utf8');
  const open=fs.open.bind(fs);
  const failure=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
    const handle=await open(...args);
    if(String(args[0]).includes('user.json.tmp-')) {
      const write=handle.writeFile.bind(handle);
      t.mock.method(handle,'writeFile',async()=>{await write('partial temporary bytes');throw new Error('partial write failed');});
    }
    return handle;
  });
  await assert.rejects(service.saveWorkspace('user',[chat('old'),chat('partial')],'partial',1),/partial write failed/);
  assert.equal(await fs.readFile(file,'utf8'),bytes);assert.equal((await fs.readdir(dir)).some(name=>name.startsWith('user.json.tmp-')),false);
  failure.mock.restore();assert.equal((await service.saveWorkspace('user',[chat('old'),chat('after')],'after',1)).revision,2);
});

for (const when of ['renamed', 'failed-before-cleanup', 'during-cleanup-claim'] as const) {
  test(`a different writer's reused stage survives ${when}`, async t => {
    const original = await service.saveWorkspace('user',[chat('original')],'original',0);
    const rename = fs.rename.bind(fs);
    const claim = sync.renameSync;
    let stage = '';
    t.mock.method(fs,'rename',async (...args: Parameters<typeof fs.rename>) => {
      if (String(args[1]) !== file) return rename(...args);
      stage = String(args[0]);
      if (when === 'renamed') {
        await rename(...args);
        await fs.writeFile(stage,'other writer',{flag:'wx'});
        return;
      }
      if (when === 'failed-before-cleanup') {
        await rename(stage,stage+'.moved');
        await fs.writeFile(stage,'other writer',{flag:'wx'});
      }
      throw Error('injected failed publication');
    });
    if (when === 'during-cleanup-claim') {
      t.mock.method(sync,'renameSync',(...args: Parameters<typeof sync.renameSync>)=>{
        if (String(args[0])===stage && path.basename(String(args[1]))==='stage') {
          claim(stage,stage+'.moved');
          sync.writeFileSync(stage,'other writer',{flag:'wx'});
        }
        return claim(...args);
      });
    }
    const result=service.saveWorkspace('user',[...original.conversations,chat('new')],'new',original.revision);
    if (when==='renamed') {
      assert.equal((await result).revision,original.revision+1);
    } else {
      await assert.rejects(result,/injected failed publication/);
      assert.deepEqual((await service.loadWorkspace('user')).workspace,original);
    }
    assert.equal(await fs.readFile(stage,'utf8'),'other writer');
  });
}
