import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {partitionFixture} from './contentPartition.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import {createConversationOwner} from './conversations.js';
const create=(id:string,revision=0)=>({version:1,operationId:id,access:'user',expectedRevision:revision,experience:'zeroos',projectId:null});

test('Personal is empty and persists through fresh owner; duplicate IDs in another root stay separate',async t=>{
 const a=await partitionFixture(t),b=await partitionFixture(t);
 const ao=createConversationOwner(await resolveContentPartition(a.ticket,a.binding)),bo=createConversationOwner(await resolveContentPartition(b.ticket,b.binding));
 assert.deepEqual((await ao.loadWorkspace('user')).workspace.conversations,[]);
 const ca=await ao.createConversation(create('same')),cb=await bo.createConversation(create('same'));assert.equal(ca.conversationId,cb.conversationId);
 const state=(await ao.loadWorkspace('user')).workspace;state.conversations[0].title='A only';
 await ao.saveWorkspace('user',state.conversations,state.currentId,state.revision);
 assert.equal((await bo.loadWorkspace('user')).workspace.conversations[0].title,'New Chat');
 const fresh=createConversationOwner(await resolveContentPartition(a.ticket,a.binding));assert.equal((await fresh.loadWorkspace('user')).workspace.conversations[0].title,'A only');
 await assert.rejects(ao.loadWorkspace('admin'));
 await assert.rejects(ao.saveWorkspace('user',[{...state.conversations[0],projectId:'studio-project'}],state.currentId,2));
});

test('two sessions of one partition serialize and cannot both publish the same revision',async t=>{
 const f=await partitionFixture(t),s=await f.issue(),ticket=f.runtime.admit(s.token)!;t.after(()=>ticket.release());
 const a=createConversationOwner(await resolveContentPartition(f.ticket,f.binding)),b=createConversationOwner(await resolveContentPartition(ticket,f.binding));
 const outcomes=await Promise.allSettled([a.createConversation(create('a')),b.createConversation(create('b'))]);
 assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);assert.equal((await a.loadWorkspace('user')).workspace.revision,1);
});

test('revocation while queued and before publication blocks writes and never poisons another session',async t=>{
 const f=await partitionFixture(t);const a=createConversationOwner(await resolveContentPartition(f.ticket,f.binding));
 await a.createConversation(create('base'));const loaded=(await a.loadWorkspace('user')).workspace;
 const s=await f.issue(),ticket=f.runtime.admit(s.token)!;t.after(()=>ticket.release());const b=createConversationOwner(await resolveContentPartition(ticket,f.binding));
 let entered!:()=>void,release!:()=>void;const reached=new Promise<void>(r=>entered=r),hold=new Promise<void>(r=>release=r);
 const original=fs.open;let once=true;
 mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{const h=await original(...args);if(once&&String(args[0]).includes(f.personal)&&String(args[0]).includes('.tmp-')){once=false;entered();await hold;}return h;});t.after(()=>mock.restoreAll());
 const first=a.saveWorkspace('user',loaded.conversations.map(c=>({...c,title:'first'})),loaded.currentId,1);await reached;
 const queued=b.saveWorkspace('user',loaded.conversations.map(c=>({...c,title:'queued'})),loaded.currentId,1);
 f.ticket.release();ticket.release();release();await assert.rejects(first);await assert.rejects(queued);
 const bytes=JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8'));assert.equal(bytes.revision,1);assert.equal(bytes.conversations[0].title,'New Chat');
 const next=await f.issue(),nextTicket=f.runtime.admit(next.token)!;t.after(()=>nextTicket.release());
 const fresh=createConversationOwner(await resolveContentPartition(nextTicket,f.binding));await fresh.saveWorkspace('user',loaded.conversations,loaded.currentId,1);assert.equal((await fresh.loadWorkspace('user')).workspace.revision,2);
});

test('Studio scope cannot delegate to a different process-selected root',async t=>{
 const f=await partitionFixture(t,'host-local');
 const owner=createConversationOwner(await resolveContentPartition(f.ticket,f.binding));
 await assert.rejects(owner.loadWorkspace('user'),/data root/);
 await assert.rejects(owner.createConversation(create('wrong-root')),/data root/);
});

test('disconnect during file close suppresses the read result',async t=>{
 const f=await partitionFixture(t),abort=new AbortController();
 const owner=createConversationOwner(await resolveContentPartition(f.ticket,f.binding,abort.signal));
 await owner.createConversation(create('read'));
 const original=fs.open;
 mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  const h=await original(...args);
  if(String(args[0])===path.join(f.personal,'conversations/user.json')){
   const close=h.close.bind(h);h.close=async()=>{await close();abort.abort();};
  }return h;
 });t.after(()=>mock.restoreAll());
 await assert.rejects(owner.loadWorkspace('user'));
});

test('partition replacement during a queued write cannot publish into its replacement',async t=>{
 const f=await partitionFixture(t),owner=createConversationOwner(await resolveContentPartition(f.ticket,f.binding));
 await owner.createConversation(create('root'));const loaded=(await owner.loadWorkspace('user')).workspace;
 const original=fs.open;let replaced=false;
 mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  const h=await original(...args);
  if(!replaced&&String(args[0]).includes(f.personal)&&String(args[0]).includes('.tmp-')){
   replaced=true;await fs.rename(f.personal,f.personal+'-retained');await fs.mkdir(f.personal);await fs.writeFile(path.join(f.personal,'partition.json'),JSON.stringify(f.manifest));
  }return h;
 });t.after(()=>mock.restoreAll());
 await assert.rejects(owner.saveWorkspace('user',loaded.conversations,loaded.currentId,1));
 assert.deepEqual(await fs.readdir(f.personal),['partition.json']);
 const prior=JSON.parse(await fs.readFile(path.join(f.personal+'-retained','conversations/user.json'),'utf8'));assert.equal(prior.revision,1);
});

test('a clean Identity restart reopens text only with a freshly issued session',async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),owner=createConversationOwner(scope);
 const made=await owner.createConversation(create('restart'));
 f.ticket.release();assert.equal(await f.runtime.close({timeoutMs:2000}),'clean');
 const {createIdentityRuntime}=await import('./identity.js');
 const next=createIdentityRuntime({directory:path.join(f.root,'identity'),listenerAudience:'private-personal',lifetimes:{admin:{idleMs:60000,absoluteMs:600000},personal:{idleMs:60000,absoluteMs:600000}}});await next.open();
 t.after(()=>next.close({timeoutMs:2000}));assert.equal(next.admit(f.session.token),null);assert.throws(()=>scope.check());
 const session=await (next as unknown as {issue(d:string,a:string,admin:boolean,v:()=>boolean):Promise<{token:string}>}).issue('restart fixture',f.person!.id,false,()=>true); // ruling 16: fixture-internal issue, see contentPartition.fixture
 const ticket=next.admit(session.token)!;t.after(()=>ticket.release());
 const reopened=createConversationOwner(await resolveContentPartition(ticket,f.binding));
 assert.equal((await reopened.loadWorkspace('user')).workspace.conversations[0].id,made.conversationId);
 ticket.release();assert.equal(await next.close({timeoutMs:2000}),'clean');
});

test('same-root Studio content is neither hydrated nor overwritten by Personal',async t=>{
 const f=await partitionFixture(t),owner=createConversationOwner(await resolveContentPartition(f.ticket,f.binding));
 const studio=path.join(f.root,'conversations');await fs.mkdir(studio);
 const file=path.join(studio,'user.json');
 const bytes=JSON.stringify({schemaVersion:5,revision:37,access:'user',currentId:'studio',savedAt:1,conversations:[{id:'studio',title:'Studio secret',createdAt:1,updatedAt:1,messages:[],experience:'zeroos'}]});
 await fs.writeFile(file,bytes);
 assert.deepEqual((await owner.loadWorkspace('user')).workspace.conversations,[]);
 await owner.createConversation(create('separate'));
 assert.equal(await fs.readFile(file,'utf8'),bytes);
 assert.equal((await owner.loadWorkspace('user')).workspace.revision,1);
});

test('F2 missing file or folder refuses reads and writes without reset, including a fresh owner',async t=>{
 for(const remove of ['file','folder']) {
  const f=await partitionFixture(t),owner=createConversationOwner(await resolveContentPartition(f.ticket,f.binding));
  await owner.createConversation(create('before-delete'));
  const target=path.join(f.personal,remove==='file'?'conversations/user.json':'conversations');await fs.rm(target,{recursive:true});
  await assert.rejects(owner.loadWorkspace('user'));
  await assert.rejects(owner.createConversation(create('must-not-reset')));
  await assert.rejects(owner.saveWorkspace('user',[],'',0));
  await assert.rejects(fs.stat(target));
  const fresh=createConversationOwner(await resolveContentPartition(f.ticket,f.binding));await assert.rejects(fresh.loadWorkspace('user'));
 }
});

test('F4 Personal never invokes global Studio config on empty, existing or missing workspace',async t=>{
 const f=await partitionFixture(t),owner=createConversationOwner(await resolveContentPartition(f.ticket,f.binding));
 const {configFilePath}=await import('./config.js');let studioReads=0;const original=fs.readFile;
 t.mock.method(fs,'readFile',async(...args:Parameters<typeof fs.readFile>)=>{
  if(String(args[0])===configFilePath()){studioReads++;throw Error('Studio supplier reached');}
  return original(...args);
 });
 const first=await owner.loadWorkspace('user');assert.equal(studioReads,0);assert.equal(first.workspace.revision,0);
 await owner.createConversation(create('guard'));const current=(await owner.loadWorkspace('user')).workspace;
 await owner.saveWorkspace('user',current.conversations,current.currentId,current.revision);assert.equal(studioReads,0);
 await fs.rm(path.join(f.personal,'conversations'),{recursive:true});
 for(const action of [()=>owner.loadWorkspace('user'),()=>owner.createConversation(create('missing')),()=>owner.saveWorkspace('user',[],'',0)]){
  await action().catch(()=>undefined);assert.equal(studioReads,0,'missing Personal data must not invoke a Studio supplier');
 }
});

test('F5 leaf conversations directory replacement cannot publish into the replacement',async t=>{
 const f=await partitionFixture(t),owner=createConversationOwner(await resolveContentPartition(f.ticket,f.binding));
 await owner.createConversation(create('leaf'));const current=(await owner.loadWorkspace('user')).workspace;
 const dir=path.join(f.personal,'conversations'),original=fs.open;let swapped=false;
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  const h=await original(...args);
  if(!swapped&&String(args[0]).startsWith(dir+'/user.json.tmp-')){
   swapped=true;await fs.rename(dir,dir+'-retained');await fs.mkdir(dir);
   // Keep the staged bytes reachable: only the directory stamp guard can reject.
   await fs.link(path.join(dir+'-retained',path.basename(String(args[0]))),String(args[0]));
  }return h;
 });
 await assert.rejects(owner.saveWorkspace('user',current.conversations,current.currentId,current.revision));
 await assert.rejects(fs.stat(path.join(dir,'user.json')));
 assert.equal(JSON.parse(await fs.readFile(path.join(dir+'-retained','user.json'),'utf8')).revision,1);
});


test('N1 Personal directory removed or replaced after load refuses without recreation',async t=>{
 for(const replacement of [false,true]){
  const f=await partitionFixture(t),owner=createConversationOwner(await resolveContentPartition(f.ticket,f.binding));
  await owner.createConversation(create('before-race'));
  const dir=path.join(f.personal,'conversations'),file=path.join(dir,'user.json'),original=fs.open;let changed=false;
  const hook=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
   const h=await original(...args);
   if(!changed&&String(args[0])===file){const close=h.close.bind(h);h.close=async()=>{
    await close();changed=true;await fs.rename(dir,dir+'-retained');if(replacement)await fs.mkdir(dir);
   };}return h;
  });
  await assert.rejects(owner.createConversation(create('after-race',1)));
  assert.equal(changed,true);await assert.rejects(fs.stat(file));
  if(replacement)assert.deepEqual(await fs.readdir(dir),[]);else await assert.rejects(fs.stat(dir));
  assert.equal(JSON.parse(await fs.readFile(path.join(dir+'-retained','user.json'),'utf8')).revision,1);
  hook.mock.restore();
 }
});
