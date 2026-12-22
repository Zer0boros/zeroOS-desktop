import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {renameSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {partitionFixture} from './contentPartition.fixture.js';
import {resolveContentPartition,type ContentScope} from './contentPartition.js';
import {dispatchRoutes} from './routes/dispatch.js';
import {handle as conversations} from './routes/conversations.js';
import {handle as projects} from './routes/projects.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import type {RouteContext} from './routes/types.js';
async function request(scope:ContentScope,method:string,url:string,body:Record<string,unknown>={},afterRead?:()=>void,handlers=[conversations,projects]) {
 let status=0,value:any;
 const context={contentScope:scope,req:{method} as IncomingMessage,res:{} as ServerResponse,url:new URL(url,'http://localhost'),sessionSecret:'fixture',readJson:async()=>{afterRead?.();return body;},sendJson:(_r:unknown,c:number,v:unknown)=>{status=c;value=v;},streamUpload:async()=>{throw Error('Upload reached');}} as RouteContext;
 if(handlers.length===1)await handlers[0](context);else await dispatchRoutes(context,handlers);return {status,value};
}
async function fixture(t:Parameters<typeof partitionFixture>[0]){
 const f=await partitionFixture(t);await fs.mkdir(path.join(f.personal,'projects'));
 await fs.writeFile(path.join(f.personal,'projects/index.json'),JSON.stringify({schemaVersion:4,revision:0,savedAt:0,projects:[]}));
 ordinaryOperations.open('running');t.after(()=>ordinaryOperations.open('off'));
 return {...f,scope:await resolveContentPartition(f.ticket,f.binding)};
}
test('Personal actual router creates Project, links text, derives membership and reopens',async t=>{
 const f=await fixture(t);let r=await request(f.scope,'POST','/projects/create',{id:'same',name:'Personal',note:'note',expectedRevision:0});assert.equal(r.status,201,JSON.stringify(r));
 r=await request(f.scope,'POST','/conversations/create',{version:1,operationId:'linked',access:'user',expectedRevision:0,experience:'zeroos',projectId:'same'});assert.equal(r.status,200,JSON.stringify(r));
 const scope=await resolveContentPartition(f.ticket,f.binding);
 r=await request(scope,'GET','/projects');assert.equal(r.status,200);assert.equal(r.value.data.projects[0].chats,1);assert.equal(r.value.data.path,undefined);
 r=await request(scope,'GET','/projects/members?projectId=same');assert.equal(r.status,200);assert.equal(r.value.data.members.length,1);
 r=await request(scope,'PATCH','/projects/same',{name:'Renamed',expectedRevision:1});assert.equal(r.status,200);
 r=await request(scope,'GET','/conversations?access=user');assert.equal(r.value.data.workspace.conversations[0].projectId,'same');
});
test('Personal missing Project storage refuses without initialization or path disclosure',async t=>{
 const f=await fixture(t);await fs.rm(path.join(f.personal,'projects'),{recursive:true});
 for(const [method,url,body] of [['GET','/projects',{}],['POST','/projects/create',{name:'No',expectedRevision:0}]] as const){const r=await request(f.scope,method,url,body);assert.equal(r.status,403);assert.equal(JSON.stringify(r.value).includes(f.personal),false);}
 await assert.rejects(fs.stat(path.join(f.personal,'projects')));
});
test('Personal refuses client counters and unsupported sources, and unknown Project references',async t=>{
 const f=await fixture(t);
 for(const body of [{name:'Bad',expectedRevision:0,chats:1},{name:'Bad',expectedRevision:0,sourceLinks:[]}])assert.equal((await request(f.scope,'POST','/projects/create',body)).status,403);
 assert.equal((await request(f.scope,'POST','/projects/sources',{})).status,403);
 assert.equal((await request(f.scope,'POST','/conversations/create',{version:1,operationId:'missing',access:'user',expectedRevision:0,experience:'zeroos',projectId:'missing'})).status,400);
});

test('same Project id across partitions stays isolated and same-partition sessions serialize revisions',async t=>{
 const a=await fixture(t),b=await fixture(t);
 for(const [f,name] of [[a,'A'],[b,'B']] as const)assert.equal((await request(f.scope,'POST','/projects/create',{id:'same',name,expectedRevision:0})).status,201);
 const second=await a.issue(),ticket=a.runtime.admit(second.token)!;t.after(()=>ticket.release());const peer=await resolveContentPartition(ticket,a.binding);
 const results=await Promise.all([request(a.scope,'PATCH','/projects/same',{name:'one',expectedRevision:1}),request(peer,'PATCH','/projects/same',{name:'two',expectedRevision:1})]);
 assert.deepEqual(results.map(r=>r.status).sort(),[200,403]);assert.equal((await request(b.scope,'GET','/projects')).value.data.projects[0].name,'B');
 assert.equal((await request(a.scope,'GET','/projects')).value.data.revision,2);
});

test('Project directory replacement after temp close refuses and leaves replacement empty',async t=>{
 const f=await fixture(t),original=fs.open.bind(fs),dir=path.join(f.personal,'projects');let swapped=false;
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  const h=await original(...args);if(String(args[0]).includes('index.json.tmp-')){const close=h.close.bind(h);h.close=async()=>{await close();if(!swapped){swapped=true;await fs.rename(dir,dir+'-retained');await fs.mkdir(dir);}};}return h;
 });
 const result=await request(f.scope,'POST','/projects/create',{name:'No publication',expectedRevision:0});assert.equal(result.status,403);assert.equal(swapped,true);assert.deepEqual(await fs.readdir(dir),[]);
});

test('revoked scope and forged scope refuse Project reads and writes',async t=>{
 const f=await fixture(t);
 assert.equal((await request({...f.scope},'GET','/projects')).status,403);
 f.ticket.release();assert.equal((await request(f.scope,'POST','/projects/create',{name:'No',expectedRevision:0})).status,403);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.personal,'projects/index.json'),'utf8')).projects,[]);
});

test('conversation reference is revalidated at publication after Projects disappear',async t=>{
 const f=await fixture(t);assert.equal((await request(f.scope,'POST','/projects/create',{id:'linked',name:'Link',expectedRevision:0})).status,201);
 const original=fs.open.bind(fs);let removed=false;
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  const h=await original(...args);if(String(args[0]).includes('user.json.tmp-')){const close=h.close.bind(h);h.close=async()=>{await close();if(!removed){removed=true;await fs.rename(path.join(f.personal,'projects'),path.join(f.personal,'projects-retained'));}};}return h;
 });
 const result=await request(f.scope,'POST','/conversations/create',{version:1,operationId:'reference-race',access:'user',expectedRevision:0,experience:'zeroos',projectId:'linked'});assert.equal(result.status,400);assert.equal(removed,true);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8')).conversations,[]);
});

test('missing index, malformed envelope and linked index are never initialized',async t=>{
 const f=await fixture(t),file=path.join(f.personal,'projects/index.json'),original=await fs.readFile(file);
 await fs.unlink(file);assert.equal((await request(f.scope,'GET','/projects')).status,403);await assert.rejects(fs.stat(file));
 await fs.writeFile(file,'{}');assert.equal((await request(f.scope,'GET','/projects')).status,403);assert.equal(await fs.readFile(file,'utf8'),'{}');
 await fs.unlink(file);await fs.writeFile(file+'.target',original);await fs.symlink(file+'.target',file);assert.equal((await request(f.scope,'GET','/projects')).status,403);
});

test('same-root Studio Project bytes and conversation bytes remain untouched',async t=>{
 const f=await fixture(t);await fs.mkdir(path.join(f.root,'projects'));await fs.mkdir(path.join(f.root,'conversations'));
 const studioProject=Buffer.from('Studio Project sentinel'),studioChat=Buffer.from('Studio Chat sentinel');
 await fs.writeFile(path.join(f.root,'projects/index.json'),studioProject);await fs.writeFile(path.join(f.root,'conversations/user.json'),studioChat);
 assert.equal((await request(f.scope,'POST','/projects/create',{id:'same',name:'Personal',expectedRevision:0})).status,201);
 assert.equal((await request(f.scope,'POST','/conversations/create',{version:1,operationId:'same-root',access:'user',expectedRevision:0,experience:'zeroos',projectId:'same'})).status,200);
 assert.deepEqual(await fs.readFile(path.join(f.root,'projects/index.json')),studioProject);assert.deepEqual(await fs.readFile(path.join(f.root,'conversations/user.json')),studioChat);
});

test('Project index removed after temp close refuses rather than recreating it',async t=>{
 const f=await fixture(t),original=fs.open.bind(fs),file=path.join(f.personal,'projects/index.json');let removed=false;
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{const h=await original(...args);if(String(args[0]).includes('index.json.tmp-')){const close=h.close.bind(h);h.close=async()=>{await close();if(!removed){removed=true;await fs.unlink(file);}};}return h;});
 const result=await request(f.scope,'POST','/projects/create',{name:'No resurrection',expectedRevision:0});assert.equal(result.status,403);assert.equal(removed,true);await assert.rejects(fs.stat(file));
});

test('a queued Project writer cannot read canonical state while another session owns publication',async t=>{
 const f=await fixture(t),second=await f.issue(),ticket=f.runtime.admit(second.token)!;t.after(()=>ticket.release());const peer=await resolveContentPartition(ticket,f.binding);
 const original=fs.open.bind(fs);let entered!:()=>void,release!:()=>void;const atClose=new Promise<void>(r=>entered=r),hold=new Promise<void>(r=>release=r);let reads=0,paused=false;
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  if(String(args[0]).endsWith('/projects/index.json'))reads++;
  const h=await original(...args);if(String(args[0]).includes('index.json.tmp-')&&!paused){paused=true;const close=h.close.bind(h);h.close=async()=>{await close();entered();await hold;};}return h;
 });
 const first=request(f.scope,'POST','/projects/create',{id:'first',name:'First',expectedRevision:0});await atClose;
 const next=request(peer,'POST','/projects/create',{id:'second',name:'Second',expectedRevision:0});
 await new Promise(r=>setTimeout(r,30));const readsWhileOwned=reads;release();const results=await Promise.all([first,next]);
 assert.equal(readsWhileOwned,1,'Second session must not read until the first publication settles');assert.deepEqual(results.map(r=>r.status),[201,403]);
});

test('Personal temp symlink refuses without outside writes or index corruption',async t=>{
 const f=await fixture(t),original=fs.open.bind(fs),file=path.join(f.personal,'projects/index.json'),victim=path.join(f.top,'victim.json');
 await fs.writeFile(victim,'outside sentinel');let planted=false;
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  if(String(args[0]).includes('index.json.tmp-')&&!planted){planted=true;await fs.symlink(victim,String(args[0]));}
  return original(...args);
 });
 const r=await request(f.scope,'POST','/projects/create',{id:'secret',name:'Personal secret',expectedRevision:0});
 assert.equal(r.status,403,'Planted temp link must refuse');assert.equal(JSON.stringify(r.value).includes(f.top),false);
 assert.equal(await fs.readFile(victim,'utf8'),'outside sentinel','Outside bytes must not change');
 assert.equal((await fs.lstat(file)).isFile(),true);assert.equal((await request(f.scope,'GET','/projects')).status,200);assert.equal(planted,true);
});

test('Personal failed temp open after parent swap never cleans the replacement',async t=>{
 const f=await fixture(t),original=fs.open.bind(fs),dir=path.join(f.personal,'projects');let swapped=false,temp='';
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  if(String(args[0]).includes('index.json.tmp-')&&!swapped){swapped=true;temp=String(args[0]);await fs.rename(dir,dir+'-old');await fs.mkdir(dir);await fs.writeFile(temp,'replacement sentinel');throw Error('synthetic open failure');}
  return original(...args);
 });
 const r=await request(f.scope,'POST','/projects/create',{name:'No',expectedRevision:0});assert.equal(r.status,403);
 assert.equal(await fs.readFile(temp,'utf8'),'replacement sentinel','Do not clean through a replaced parent');
});

test('Personal tampered unsupported Project state refuses list create and members',async t=>{
 const f=await fixture(t);assert.equal((await request(f.scope,'POST','/projects/create',{id:'p',name:'P',expectedRevision:0})).status,201);
 const file=path.join(f.personal,'projects/index.json'),store=JSON.parse(await fs.readFile(file,'utf8'));
 for(const patch of [{state:'archived',archivedAt:1},{files:1},{sourceLinks:[{id:'s',codingProjectId:'c',label:'Link'}],primarySourceId:'s'}]){
  await fs.writeFile(file,JSON.stringify({...store,projects:[{...store.projects[0],...patch}]}));
  for(const [method,url,body] of [['GET','/projects',{}],['GET','/projects/members?projectId=p',{}],['POST','/projects/create',{name:'No',expectedRevision:1}]] as const)
   assert.equal((await request(f.scope,method,url,body)).status,403,'Unsupported stored state must refuse');
 }
});

test('Personal list refuses index replacement during conversation load',async t=>{
 const f=await fixture(t),original=fs.open.bind(fs),file=path.join(f.personal,'projects/index.json');let swapped=false;
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  const h=await original(...args);if(String(args[0]).endsWith('/conversations/user.json')&&!swapped){swapped=true;await fs.rename(file,file+'.old');await fs.copyFile(file+'.old',file);}return h;
 });
 const r=await request(f.scope,'GET','/projects');assert.equal(swapped,true);assert.equal(r.status,403,'List must revalidate Project index before delivery');assert.equal(JSON.stringify(r.value).includes(f.personal),false);
});

test('Personal PATCH revoked while parsing refuses without publication',async t=>{
 const f=await fixture(t);await request(f.scope,'POST','/projects/create',{id:'p',name:'Before',expectedRevision:0});
 const file=path.join(f.personal,'projects/index.json'),before=await fs.readFile(file);
 const r=await request(f.scope,'PATCH','/projects/p',{name:'After',expectedRevision:1},()=>f.ticket.release());
 assert.equal(r.status,403);assert.equal(JSON.stringify(r.value).includes(f.personal),false);assert.deepEqual(await fs.readFile(file),before);
});

test('Personal GET revoked during conversation load refuses result delivery',async t=>{
 const f=await fixture(t),original=fs.open.bind(fs);let revoked=false;
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{const h=await original(...args);if(String(args[0]).endsWith('/conversations/user.json')){const close=h.close.bind(h);h.close=async()=>{await close();revoked=true;f.ticket.release();};}return h;});
 const r=await request(f.scope,'GET','/projects');assert.equal(revoked,true);assert.equal(r.status,403);assert.equal(r.value.data,undefined);
});

test('Personal PATCH revoked after rename refuses delivery but preserves published uncertainty',async t=>{
 const f=await fixture(t);await request(f.scope,'POST','/projects/create',{id:'p',name:'Before',expectedRevision:0});
 const original=fs.rename.bind(fs);t.mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{await original(...args);f.ticket.release();});
 const r=await request(f.scope,'PATCH','/projects/p',{name:'After',expectedRevision:1});assert.equal(r.status,403);assert.equal(r.value.data,undefined);
 assert.equal(JSON.parse(await fs.readFile(path.join(f.personal,'projects/index.json'),'utf8')).projects[0].name,'After');
});

test('Studio Project scope refuses different configured root before reading Studio Projects',async t=>{
 const f=await partitionFixture(t,'host-local'),scope=await resolveContentPartition(f.ticket,f.binding),original=fs.readFile.bind(fs);let projectReads=0,configReads=0;
 t.mock.method(fs,'readFile',async(...args:Parameters<typeof fs.readFile>)=>{
  if(String(args[0]).endsWith('/config.json')){configReads++;return JSON.stringify({dataRoot:path.join(f.top,'other'),layoutVersion:1});}
  if(String(args[0]).includes('/projects/'))projectReads++;
  return original(...args);
 });
 ordinaryOperations.open('running');t.after(()=>ordinaryOperations.open('off'));
 const r=await request(scope,'GET','/projects',{},undefined,[projects]);assert.equal(configReads,1);assert.equal(r.status,403,'Studio root mismatch must refuse');assert.equal(projectReads,0);assert.equal(JSON.stringify(r.value).includes(f.top),false);
});

test('Personal validates binding before attempting temp open',async t=>{
 const f=await fixture(t),dir=path.join(f.personal,'projects'),now=Date.now.bind(Date),open=fs.open.bind(fs);let swapped=false,tempOpens=0;
 t.mock.method(Date,'now',()=>{
  if(!swapped&&new Error().stack?.includes('atomicWrite')){swapped=true;renameSync(dir,dir+'-retained');mkdirSync(dir);}
  return now();
 });
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{if(String(args[0]).includes('index.json.tmp-'))tempOpens++;return open(...args);});
 const r=await request(f.scope,'POST','/projects/create',{name:'No',expectedRevision:0});assert.equal(swapped,true);assert.equal(r.status,403);assert.equal(tempOpens,0,'Lost binding must refuse before temp open');assert.deepEqual(await fs.readdir(dir),[]);
});

test('Personal temp cleanup rechecks binding after a successful open',async t=>{
 const f=await fixture(t),dir=path.join(f.personal,'projects'),open=fs.open.bind(fs);let temp='';
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  const h=await open(...args);if(String(args[0]).includes('index.json.tmp-')){temp=String(args[0]);const close=h.close.bind(h);h.close=async()=>{await close();await fs.rename(dir,dir+'-retained');await fs.mkdir(dir);await fs.writeFile(temp,'replacement sentinel');throw Error('synthetic close failure');};}return h;
 });
 const r=await request(f.scope,'POST','/projects/create',{name:'No',expectedRevision:0});assert.equal(r.status,403);assert.equal(await fs.stat(temp).then(()=>true,()=>false),true,'Cleanup must not remove replacement file');assert.equal(await fs.readFile(temp,'utf8'),'replacement sentinel','Cleanup must retain replacement bytes');
});

test('Personal leaves a preexisting unowned temp file untouched on EEXIST',async t=>{
 const f=await fixture(t),open=fs.open.bind(fs);let temp='';
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  if(String(args[0]).includes('index.json.tmp-')&&!temp){temp=String(args[0]);await fs.writeFile(temp,'unowned sentinel');}
  return open(...args);
 });
 const r=await request(f.scope,'POST','/projects/create',{name:'No',expectedRevision:0});assert.equal(r.status,403);
 assert.equal(await fs.stat(temp).then(()=>true,()=>false),true,'Unowned temp must remain');assert.equal(await fs.readFile(temp,'utf8'),'unowned sentinel');
 assert.equal((await request(f.scope,'GET','/projects')).status,200);
});

test('Personal removes its own temp after write failure while binding remains valid',async t=>{
 const f=await fixture(t),open=fs.open.bind(fs),dir=path.join(f.personal,'projects');let failed=false;
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{
  const h=await open(...args);if(String(args[0]).includes('index.json.tmp-'))h.writeFile=async()=>{failed=true;throw Error('synthetic write failure');};return h;
 });
 const r=await request(f.scope,'POST','/projects/create',{name:'No',expectedRevision:0});assert.equal(failed,true);assert.equal(r.status,403);
 assert.deepEqual((await fs.readdir(dir)).filter(n=>n.startsWith('index.json.tmp-')),[],'Owned temp must be cleaned after write failure');
 assert.equal((await request(f.scope,'GET','/projects')).status,200);
});
