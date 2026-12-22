// Synthetic disposable Identity/partition only; no network, models, native UI or Owner data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {partitionFixture} from './contentPartition.fixture.js';
import {resolveContentPartition} from './contentPartition.js';
import {createConversationOwner,validatePersonalWorkspace} from './conversations.js';
import {purgeClock,PurgeClock} from './purgeClock.js';
const row={id:'same',title:'Own chat',createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'q',role:'user',content:'own question',createdAt:1}]};
async function fixture(t:Parameters<typeof partitionFixture>[0]){const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),owner=createConversationOwner(scope);await owner.saveWorkspace('user',[row],'same',0);return {...f,scope,owner};}
test('own pin survives reopen; lifecycle retains raw rows and exact prior archive state',async t=>{
 const f=await fixture(t),o=f.owner;
 let w=await o.saveWorkspace('user',[{...row,pinned:true}],'same',1);assert.equal(w.conversations[0].pinned,true);validatePersonalWorkspace(w);
 assert.equal((await createConversationOwner(f.scope).loadWorkspace('user')).workspace.conversations[0].pinned,true);
 w=await o.transitionConversation('same','archived',w.revision);const archived=structuredClone(w.conversations[0]);assert.equal(archived.state,'archived');
 w=await o.transitionConversation('same','deleted',w.revision);const deleted=w.conversations[0];assert.equal(deleted.beforeDeleteState,'archived');assert.equal(deleted.purgeAfter!-deleted.deletedAt!,30*86400000);
 assert.deepEqual(w.conversations[0].messages,row.messages);
 t.mock.method(purgeClock,'authority',async()=>({runtime:'test',confirmation:'test',anchor:0,elapsed:deleted.purgeAfter!-1,eligibleAt:deleted.purgeAfter!-1}));t.mock.method(purgeClock,'guardAuthority',()=>()=>0);
 w=await o.transitionConversation('same','active',w.revision);assert.deepEqual(w.conversations[0],archived);
 w=await o.transitionConversation('same','active',w.revision);assert.equal(w.conversations[0].state,'active');assert.equal(w.conversations[0].pinned,true);
});
test('ordinary save cannot forge lifecycle, omit hidden rows, edit inactive rows or admit inactive replies',async t=>{
 const f=await fixture(t),o=f.owner;
 await assert.rejects(o.saveWorkspace('user',[{...row,state:'archived',archivedAt:2,archiveCause:{kind:'individual'}}],'same',1));
 await assert.rejects(o.saveWorkspace('user',[{...row,pinned:'yes'}],'same',1));
 let w=await o.transitionConversation('same','archived',1);const before=await fs.readFile(path.join(f.personal,'conversations/user.json'));
 await assert.rejects(o.saveWorkspace('user',[{...w.conversations[0],title:'changed'}],'same',w.revision));
 await assert.rejects(o.saveWorkspace('user',[],null,w.revision));await assert.rejects(o.reserveTextReply('same','q'));
 assert.deepEqual(await fs.readFile(path.join(f.personal,'conversations/user.json')),before);
 // Unchanged phone retains every raw row, edits only a distinct active row.
 w=await o.saveWorkspace('user',[...w.conversations,{...row,id:'other',pinned:true}],'other',w.revision);
 const raw=JSON.parse(JSON.stringify(w));raw.conversations[1].messages.push({id:'phone',role:'user',content:'phone append',createdAt:2});
 const saved=await o.saveWorkspace('user',raw.conversations,'other',raw.revision);assert.deepEqual(saved.conversations[0],w.conversations[0]);
});
test('reservation protects metadata through release across sessions but not colliding other partitions',async t=>{
 const f=await fixture(t),g=await fixture(t),o=f.owner,turn=await o.reserveTextReply('same','q');t.after(turn.release);
 const session=await f.issue(),ticket=f.runtime.admit(session.token)!;t.after(()=>ticket.release());const other=createConversationOwner(await resolveContentPartition(ticket,f.binding));
 await assert.rejects(other.saveWorkspace('user',[{...row,pinned:true}],'same',1),/finish|active/i);
 await assert.rejects(other.transitionConversation('same','deleted',1),/finish|active/i);
 assert.equal((await g.owner.transitionConversation('same','archived',1)).conversations[0].state,'archived');
 await turn.publish({id:'a',role:'assistant',content:'own answer',createdAt:2});turn.release();
 const w=(await o.loadWorkspace('user')).workspace;assert.equal((await other.transitionConversation('same','archived',w.revision)).conversations[0].messages.length,2);
});
test('restore requires confirmed clock and refuses exact deadline without extending repeated delete',async t=>{
 const f=await fixture(t),o=f.owner,w=await o.transitionConversation('same','deleted',1),bytes=await fs.readFile(path.join(f.personal,'conversations/user.json'));
 t.mock.method(purgeClock,'authority',async()=>null);await assert.rejects(o.transitionConversation('same','active',w.revision),/admin/i);
 t.mock.method(purgeClock,'authority',async()=>({runtime:'test',confirmation:'test',anchor:0,elapsed:w.conversations[0].purgeAfter!,eligibleAt:w.conversations[0].purgeAfter!}));t.mock.method(purgeClock,'guardAuthority',()=>()=>0);await assert.rejects(o.transitionConversation('same','active',w.revision),/deadline/i);
 assert.equal((await o.transitionConversation('same','deleted',w.revision)).revision,w.revision);
 await assert.rejects(o.transitionConversation('same','deleted',1),/revision|changed/i);assert.deepEqual(await fs.readFile(path.join(f.personal,'conversations/user.json')),bytes);
});

async function expiryFixture(t:Parameters<typeof fixture>[0]){
 const f=await fixture(t);await fs.mkdir(path.join(f.root,'projects'));const w=await f.owner.transitionConversation('same','deleted',1),deadline=w.conversations[0].purgeAfter!;
 const sample={wall:deadline,mono:1000,continuous:true},clock=new PurgeClock(()=>({...sample}));
 t.mock.method(purgeClock,'authority',clock.authority.bind(clock));t.mock.method(purgeClock,'guardAuthority',clock.guardAuthority.bind(clock));
 const arm=async()=>{const review=await clock.review(f.root);await clock.confirm(f.root,review.token);};
 const {withPersonalCapture}=await import('./personalContentQueue.js'),{readContentLayout}=await import('./contentLayout.js'),{expirePersonalChats}=await import('./conversations.js');
 const run=()=>withPersonalCapture(f.root,capture=>expirePersonalChats(capture,readContentLayout(f.root)));
 return {...f,run,arm,sample,clock,w};
}
test('scheduled expiry is exact, capture-owned, clock-confirmed and does not need a logged-in person',async t=>{
 const f=await expiryFixture(t);assert.equal((await f.run()).chats,0);await f.arm();f.ticket.release();
 assert.equal((await f.run()).chats,1);const raw=JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8'));assert.equal(raw.conversations.length,0);assert.equal(raw.revision,f.w.revision+1);assert.equal((await f.run()).chats,0);
 const {expirePersonalChats}=await import('./conversations.js'),{withPersonalCapture}=await import('./personalContentQueue.js'),{readContentLayout}=await import('./contentLayout.js');let old:any;
 const session=await f.issue(),ticket=f.runtime.admit(session.token)!;t.after(()=>ticket.release());const liveOwner=createConversationOwner(await resolveContentPartition(ticket,f.binding));
 await withPersonalCapture(f.root,async token=>{old=token;assert.ok(ticket.valid());await assert.rejects(liveOwner.saveWorkspace('user',[row],'same',raw.revision),/capture admission/);await assert.rejects(expirePersonalChats(token,{...readContentLayout(f.root)}),/Unissued/);});await assert.rejects(expirePersonalChats(old,readContentLayout(f.root)));await assert.rejects(expirePersonalChats({check(){}},readContentLayout(f.root)));
});
for(const kind of ['before','backward','forward','interrupted','layout','clock'] as const)test(`expiry ${kind} preserves exact canonical bytes`,async t=>{
 const f=await expiryFixture(t),file=path.join(f.personal,'conversations/user.json'),before=await fs.readFile(file);await f.arm();
 if(kind==='before'){f.clock.beginSession();f.sample.wall--;await f.arm();assert.equal((await f.run()).chats,0);}
 else if(kind==='backward'||kind==='forward'){f.sample.wall+=kind==='backward'?-1:6000;assert.equal((await f.run()).chats,0);}
 else {
  const open=fs.open.bind(fs),hook=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{const h=await open(...args);if(String(args[0]).includes('user.json.tmp')){if(kind==='interrupted')t.mock.method(h,'writeFile',async()=>{throw Error('synthetic first-write interruption');});if(kind==='clock')f.clock.beginSession();if(kind==='layout')await fs.writeFile(path.join(f.root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:2,createdAt:new Date(0).toISOString()}));}return h;});
  await assert.rejects(f.run());hook.mock.restore();
 }
 assert.deepEqual(await fs.readFile(file),before);if(kind!=='layout')assert.deepEqual(await fs.readdir(path.dirname(file)),['user.json'],'clock/effect refusal cleans only its owned temp while binding stays valid');
});

test('an interruption reported after rename cannot resurrect rows on the next maintenance pass',async t=>{
 const f=await expiryFixture(t);await f.arm();const rename=fs.rename.bind(fs),hook=t.mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{await rename(...args);if(String(args[1]).endsWith('/conversations/user.json'))throw Error('synthetic lost completion after rename');});
 await assert.rejects(f.run());hook.mock.restore();const file=path.join(f.personal,'conversations/user.json'),bytes=await fs.readFile(file);assert.equal(JSON.parse(bytes.toString()).conversations.length,0);assert.equal((await f.run()).chats,0);assert.deepEqual(await fs.readFile(file),bytes);
});
test('scope loss at lifecycle publication and Project-member actions refuse without changing data',async t=>{
 const f=await fixture(t),file=path.join(f.personal,'conversations/user.json'),bytes=await fs.readFile(file),open=fs.open.bind(fs);
 const hook=t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{const h=await open(...args);if(String(args[0]).includes('user.json.tmp'))f.ticket.release();return h;});await assert.rejects(f.owner.transitionConversation('same','deleted',1));hook.mock.restore();assert.deepEqual(await fs.readFile(file),bytes);
 const g=await fixture(t);await fs.mkdir(path.join(g.personal,'projects'));await fs.writeFile(path.join(g.personal,'projects/index.json'),JSON.stringify({schemaVersion:4,revision:0,projects:[],savedAt:1}));
 await (await import('./personalProjects.js')).createPersonalProjects(g.scope).create({id:'p',name:'Own project'},0);
 const w=await g.owner.saveWorkspace('user',[{...row,projectId:'p'}],'same',1);await assert.rejects(g.owner.transitionConversation('same','archived',w.revision));await assert.rejects(g.owner.saveWorkspace('user',[{...w.conversations[0],pinned:true}],'same',w.revision));
});

test('one maintenance pass bounds row removal and leaves active and other-partition rows untouched',async t=>{
 const f=await expiryFixture(t),g=await fixture(t),file=path.join(f.personal,'conversations/user.json'),other=path.join(g.personal,'conversations/user.json'),otherBytes=await fs.readFile(other);
 const raw=JSON.parse(await fs.readFile(file,'utf8')),deleted=raw.conversations[0];raw.conversations=[...Array.from({length:105},(_,n)=>({...deleted,id:'due_'+n})),{...row,id:'active'}];raw.currentId='active';validatePersonalWorkspace(raw);await fs.writeFile(file,JSON.stringify(raw));await f.arm();
 assert.equal((await f.run()).chats,100);assert.equal(JSON.parse(await fs.readFile(file,'utf8')).conversations.length,6);assert.equal((await f.run()).chats,5);assert.equal(JSON.parse(await fs.readFile(file,'utf8')).conversations[0].id,'active');assert.deepEqual(await fs.readFile(other),otherBytes);
});

for(const scenario of [
 {name:'existing detached combined move and pin',before:{},patch:{projectId:'p',pinned:true},refuse:true},
 {name:'existing pinned unchanged move',before:{pinned:true},patch:{projectId:'p'},refuse:true},
 {name:'existing false pin unchanged move',before:{pinned:false},patch:{projectId:'p'},refuse:true},
 {name:'new Project true pin',before:{},patch:{id:'new',projectId:'p',pinned:true},refuse:true},
 {name:'new Project false pin',before:{},patch:{id:'new',projectId:'p',pinned:false},refuse:true},
 {name:'existing Project adds true',before:{projectId:'p'},patch:{pinned:true},refuse:true},
 {name:'existing Project adds false',before:{projectId:'p'},patch:{pinned:false},refuse:true},
 {name:'Project detach plus pin retains source restriction',before:{projectId:'p'},patch:{projectId:undefined,pinned:true},refuse:true},
 {name:'explicit caller removes true while moving',before:{pinned:true},patch:{projectId:'p',pinned:undefined},refuse:false},
 {name:'explicit caller removes false while moving',before:{pinned:false},patch:{projectId:'p',pinned:undefined},refuse:false},
 {name:'legacy no-pin Project move',before:{},patch:{projectId:'p'},refuse:false},
 {name:'unknown Project reference',before:{},patch:{projectId:'another_person_project'},refuse:true},
] as const)test('Project pin invariant: '+scenario.name,async t=>{
 const f=await partitionFixture(t),scope=await resolveContentPartition(f.ticket,f.binding),o=createConversationOwner(scope);
 await fs.mkdir(path.join(f.personal,'projects'));await fs.writeFile(path.join(f.personal,'projects/index.json'),JSON.stringify({schemaVersion:4,revision:0,projects:[],savedAt:1}));await (await import('./personalProjects.js')).createPersonalProjects(scope).create({id:'p',name:'Own project'},0);
 const initial=await o.saveWorkspace('user',[{...row,...scenario.before}],'same',0),candidate:any={...initial.conversations[0],...scenario.patch};for(const key of Object.keys(candidate))if(candidate[key]===undefined)delete candidate[key];
 const requested=structuredClone(candidate),file=path.join(f.personal,'conversations/user.json'),bytes=await fs.readFile(file),rows=candidate.id==='new'?[...initial.conversations,candidate]:[candidate];
 if(scenario.refuse){await assert.rejects(o.saveWorkspace('user',rows,candidate.id,initial.revision),scenario.name==='existing detached combined move and pin'?/Project chat pins/:/.*/);assert.deepEqual(await fs.readFile(file),bytes,'refusal preserves exact canonical bytes/revision');}
 else{const result=await o.saveWorkspace('user',rows,candidate.id,initial.revision);assert.equal(result.conversations[0].projectId,'p');assert.equal(Object.hasOwn(result.conversations[0],'pinned'),false);assert.deepEqual(result.conversations[0].messages,row.messages);}
 assert.deepEqual(candidate,requested,'owner never strips or rewrites the caller object');
});
for(const pin of [true,false])test('Project pin invariant: owning reader refuses stored '+pin+' without repair',async t=>{
 const f=await fixture(t),file=path.join(f.personal,'conversations/user.json'),w=JSON.parse(await fs.readFile(file,'utf8'));w.conversations[0]={...w.conversations[0],projectId:'p',pinned:pin};const bytes=JSON.stringify(w);await fs.writeFile(file,bytes);
 assert.throws(()=>validatePersonalWorkspace(w),/Personal lifecycle|Project chat pins/);await assert.rejects(f.owner.loadWorkspace('user'));assert.equal(await fs.readFile(file,'utf8'),bytes);
});
test('Project pin invariant: exact legacy Project rows remain readable and lifecycle combinations still refuse',()=>{
 const legacy={schemaVersion:1,revision:0,access:'user',currentId:'same',savedAt:1,conversations:[{id:row.id,title:row.title,createdAt:row.createdAt,updatedAt:row.updatedAt,messages:row.messages,projectId:'p'}]},bytes=JSON.stringify(legacy);assert.equal(validatePersonalWorkspace(legacy).conversations[0].projectId,'p');assert.equal(JSON.stringify(legacy),bytes);
 for(const fields of [{state:'active'},{state:'archived',archivedAt:2,archiveCause:{kind:'project',projectId:'p'}}])assert.throws(()=>validatePersonalWorkspace({...legacy,conversations:[{...legacy.conversations[0],...fields}]}));
});
