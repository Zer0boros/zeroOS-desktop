import {LEGACY_PRIVATE_AUTHORITY,LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {ordinaryOperations} from './ordinaryOperations.js';
import {PRIVATE_COOKIE} from './privateRequestGuard.js';
import {privateListenerFixture as setup} from './privateListener.fixture.js';
test('actual handler: verifier -> approval -> signed Personal Projects/text -> logout',async t=>{
 const f=await setup(t);await f.enroll();
 assert.equal((await f.request('GET','/context')).status,401,'cookie alone refuses (live cookie: 401, ruling R-1)');
 assert.equal((await f.request('GET','/context',{}, {},true)).value.data.label,'Personal');
 let r=await f.request('POST','/projects/create',{id:'one',name:'Private project',expectedRevision:0},{},true);assert.equal(r.status,200,r.text);
 r=await f.request('POST','/conversations/create',{version:1,operationId:'one',access:'user',expectedRevision:0,experience:'zeroos',projectId:'one'},{},true);assert.equal(r.status,200,r.text);
 r=await f.request('GET','/projects',{}, {},true);assert.equal(r.value.data.projects[0].chats,1);
 r=await f.request('GET','/conversations?access=user',{}, {},true);assert.equal(r.value.data.workspace.conversations.length,1);assert.equal(r.text.includes(f.root),false);
 assert.equal((await f.request('POST','/logout',{}, {},true)).status,200);
 assert.equal((await f.request('GET','/context',{}, {},true)).status,401);
});
test('actual handler: blocked routes never touch Identity or assets suppliers',async t=>{
 const f=await setup(t);const spy=t.mock.method(f.identity,'admitRemote',()=>{throw Error('SUPPLIER REACHED');});
 for(const target of ['/identity/personal-preview','/bootstrap','/identity/context','/lifecycle/start','/models','/backup','/coding','/%63ontext','/context/','/projects/sources']){const r=await f.request('GET',target);assert.equal(r.status,403);assert.equal(r.text.includes('SUPPLIER'),false);}
 assert.equal(spy.mock.calls.length,0);
});
test('actual handler refuses replay, body substitution, wrong host/origin, local session, revoked session',async t=>{
 const f=await setup(t),credential=await f.enroll(),proof=f.proof('GET','/context','');
 assert.equal((await f.request('GET','/context',{}, {'x-zeroos-proof':proof})).status,200);
 assert.equal((await f.request('GET','/context',{}, {'x-zeroos-proof':proof})).status,401);
 const p=f.proof('POST','/projects/create',JSON.stringify({name:'intended',expectedRevision:0}));
 assert.equal((await f.request('POST','/projects/create',{name:'substituted',expectedRevision:0},{'x-zeroos-proof':p})).status,401);
 for(const h of [{host:'127.0.0.1:8443'},{origin:'http://127.0.0.1:8080'}] as Record<string,string>[])assert.equal((await f.request('GET','/context',{},h,true)).status,403);
 await f.identity.revokeRemoteCredential(f.admin,credential.id,undefined,f.principal);assert.equal((await f.request('GET','/projects',{}, {},true)).status,401);
 f.setCookie(`${PRIVATE_COOKIE}=${f.host.token}`);assert.equal((await f.request('GET','/context',{}, {},true)).status,401);
});
test('actual handler fences scope loss during content read and returns no path',async t=>{
 const f=await setup(t);await f.enroll();const original=fs.open.bind(fs);let changed=false;
 t.mock.method(fs,'open',async(...args:Parameters<typeof fs.open>)=>{const h=await original(...args);if(!changed&&String(args[0])===path.join(f.personal,'conversations/user.json')){changed=true;await fs.rename(f.personal,f.personal+'-old');}return h;});
 const r=await f.request('GET','/conversations?access=user',{}, {},true);assert.equal(r.status,403);assert.equal(r.text.includes(f.root),false);assert.equal(ordinaryOperations.hasWork(),false);
});

test('actual browser client signatures reach actual handler; text survives a fresh scoped read',async t=>{
 const f=await setup(t);await f.enroll();const {PersonalClient}=await import('../client/personalClient.js');
 const privateKey=await crypto.subtle.importKey('pkcs8',f.keys.privateKey.export({format:'der',type:'pkcs8'}),{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
 const publicKey=await crypto.subtle.importKey('spki',f.keys.publicKey.export({format:'der',type:'spki'}),{name:'ECDSA',namedCurve:'P-256'},true,['verify']);
 const client=new PersonalClient(async(url,options)=>{
  const target=String(url).replace('https://zeroos.home.arpa:8443','');const headers=Object.fromEntries(new Headers(options?.headers));
  const response=await f.request(options?.method??'GET',target,options?.body?JSON.parse(String(options.body)):{},headers);
  return new Response(response.text,{status:response.status});
 },LEGACY_PRIVATE_ORIGIN);
 await client.useBrowserKey({privateKey,publicKey});client.acceptSession(f.getSessionId());
 await client.write('/conversations/create',{version:1,operationId:'browser',access:'user',experience:'zeroos',projectId:null,expectedRevision:0});
 const loaded=await client.read('/conversations?access=user'),workspace=loaded.workspace;workspace.conversations[0].messages=[{id:'text',role:'user',content:'Synthetic Personal text',createdAt:1}];
 await client.write('/conversations/save',{access:'user',conversations:workspace.conversations,currentId:workspace.currentId,expectedRevision:workspace.revision});
 assert.equal((await client.read('/conversations?access=user')).workspace.conversations[0].messages[0].content,'Synthetic Personal text');
 await client.write('/logout',{});client.clear();assert.equal(client.signedIn,false);
});
test('eight anonymous pending bodies refuse the ninth while static assets remain available; capacity releases',async()=>{
 const {Readable}=await import('node:stream'),{EventEmitter}=await import('node:events'),{createPrivateHandler}=await import('./privateListener.js');
 const {PRIVATE_HOST,PRIVATE_ORIGIN}=await import('./privateRequestGuard.js');
 const handler=createPrivateHandler({privateAuthority:LEGACY_PRIVATE_AUTHORITY} as unknown as import('./identity.js').IdentityRuntime,{} as import('./identitySelection.js').RequiredRootBinding,{'/':'Personal','/personal.js':'','/personal.css':''});
 const response=()=>{const value={status:0};return {value,res:Object.assign(new EventEmitter(),{writableEnded:false,writeHead:(s:number)=>{value.status=s;},end(){}}) as unknown as import('node:http').ServerResponse};};
 const request=()=>Object.assign(new Readable({read(){}}),{method:'POST',url:'/login/begin',headers:{'content-length':'2'},rawHeaders:['host',PRIVATE_HOST,'origin',PRIVATE_ORIGIN,'content-type','application/json','content-length','2','x-zeroos-personal','1']}) as import('node:http').IncomingMessage;
 const held:Array<{req:import('node:http').IncomingMessage;done:Promise<void>}>=[];
 try{
  for(let i=0;i<8;i++){const req=request();held.push({req,done:handler(req,response().res)});}
  const denied=response();await handler(request(),denied.res);assert.equal(denied.value.status,403,'ninth anonymous request refuses before reading its body');
  const staticResponse=response();await handler(Object.assign(Readable.from([]),{method:'GET',url:'/',headers:{},rawHeaders:['host',PRIVATE_HOST]}) as import('node:http').IncomingMessage,staticResponse.res);assert.equal(staticResponse.value.status,200);
  for(const h of held){h.req.push('{}');h.req.push(null);}await Promise.all(held.map(h=>h.done));
  const available=response(),req=request(),done=handler(req,available.res);held.push({req,done});assert.equal(available.value.status,0,'completed bodies release capacity for a new body read');req.push('{}');req.push(null);await done;
 }finally{for(const h of held)h.req.destroy();await Promise.all(held.map(h=>h.done));}
});

test('signed own baseline lifecycle routes preserve raw reads and reject stale, forged and expired operations',async t=>{
 const f=await setup(t);await f.enroll();const call=(method:string,target:string,body:unknown={})=>f.request(method,target,body,{},true);
 const row={id:'own',title:'Own',createdAt:1,updatedAt:1,messages:[{id:'q',role:'user',content:'private',createdAt:1}],pinned:true};
 let r=await call('POST','/conversations/save',{access:'user',conversations:[row],currentId:'own',expectedRevision:0});assert.equal(r.status,200,r.text);
 r=await call('POST','/conversations/archive',{access:'user',conversationId:'own',expectedRevision:1});assert.equal(r.status,200,r.text);
 assert.equal((await call('GET','/conversations?access=user')).value.data.workspace.conversations.length,1,'unchanged phone retains hidden raw rows');
 assert.equal((await call('GET','/conversations?access=user&view=active')).value.data.workspace.conversations.length,0);
 assert.equal((await call('GET','/conversations?access=user&view=archived')).value.data.workspace.conversations[0].pinned,true);
 assert.equal((await call('POST','/conversations/delete',{access:'user',conversationId:'own',expectedRevision:1})).status,409);
 r=await call('POST','/conversations/delete',{access:'user',conversationId:'own',expectedRevision:2});assert.equal(r.status,200,r.text);
 const deleted=r.value.data.workspace;assert.equal(deleted.conversations[0].beforeDeleteState,'archived');
 const {purgeClock}=await import('./purgeClock.js');t.mock.method(purgeClock,'authority',async()=>null);
 r=await call('POST','/conversations/restore',{access:'user',conversationId:'own',expectedRevision:3});assert.equal(r.status,409);assert.equal(r.value.error.code,'PERSONAL_CLOCK_REQUIRED');
 assert.equal((await call('GET','/context')).status,200,'clock refusal preserves admission');
 assert.equal((await call('POST','/conversations/restore',{access:'user',conversationId:'own',expectedRevision:3,principal:'studio'})).status,403);
 assert.equal((await f.request('POST','/conversations/restore',{access:'user',conversationId:'own',expectedRevision:3})).status,401,'cookie-only lifecycle refuses');
});

test('signed Personal save refuses combined Project pin state without changing canonical rows',async t=>{
 const f=await setup(t);await f.enroll();const call=(method:string,target:string,body:unknown={})=>f.request(method,target,body,{},true);
 assert.equal((await call('POST','/projects/create',{id:'p',name:'Own Project',expectedRevision:0})).status,200);
 const row={id:'same',title:'Own',createdAt:1,updatedAt:1,messages:[{id:'q',role:'user',content:'own',createdAt:1}]};assert.equal((await call('POST','/conversations/save',{access:'user',conversations:[row],currentId:'same',expectedRevision:0})).status,200);
 const before=(await call('GET','/conversations?access=user')).value.data.workspace;
 for(const pinned of [true,false]){assert.equal((await call('POST','/conversations/save',{access:'user',conversations:[{...before.conversations[0],projectId:'p',pinned}],currentId:'same',expectedRevision:1})).status,403);assert.deepEqual((await call('GET','/conversations?access=user')).value.data.workspace,before);}
 assert.equal((await call('POST','/conversations/save',{access:'user',conversations:[{...before.conversations[0],projectId:'p'}],currentId:'same',expectedRevision:1})).status,200,'ordinary own Project membership without pin metadata remains supported');
});

for (const end of ['revoke Super', 'disconnect'] as const) test(`signed host settings refuse a staged write after ${end}`, async t => {
 const f = await setup(t);
 await f.enroll();
 const person = await f.ensurePerson();
 async function setSuper(enabled: boolean) {
  const row = f.identity.hostUsersView(f.admin, f.binding).people.find(v => v.id === person.id)!;
  await f.identity.hostManage(f.admin, {action:'set-super',targetId:person.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,rolesRevision:row.rolesRevision,super:enabled}, f.binding);
 }
 await setSuper(true);
 await f.enroll();
 const {createOrdinarySettings, ordinarySettings} = await import('./ordinarySettings.js');
 const settings = createOrdinarySettings(async () => f.root);
 t.mock.method(ordinarySettings, 'update', settings.update);
 const setName = (name: string, revision: number, signal?: AbortSignal) => f.request('POST', '/settings/ordinary', {expectedRevision:revision,changes:{workspaceName:name}}, {}, true, signal);
 assert.equal((await setName('Confirmed setting', 0)).status, 200);
 let entered!: () => void, release!: () => void;
 const staged = new Promise<void>(r => { entered = r; }), proceed = new Promise<void>(r => { release = r; });
 const writeFile = fs.writeFile;
 t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof writeFile>) => {
  await writeFile(...args);
  if (typeof args[0] === 'string' && args[0].startsWith(path.join(f.root,'settings','ordinary.json.'))) {
   entered();
   await proceed;
  }
 });
 const connection = new AbortController();
 const pending = setName('Late edit', 1, connection.signal);
 try {
  await staged;
  if (end === 'revoke Super') await setSuper(false);
  else connection.abort();
 } finally { release(); }
 assert.equal((await pending).status, end === 'revoke Super' ? 401 : 0);
 const view = await settings.read();
 assert.equal(view.revision, 1, 'revoked write must not advance the durable settings revision');
 assert.equal(view.settings.workspaceName, 'Confirmed setting', 'earlier authorized publication survives');
 assert.deepEqual(await fs.readdir(path.join(f.root, 'settings')), ['ordinary.json']);
 if (end === 'disconnect') {
  assert.equal((await setName('Authorized retry', 1)).status, 200);
  assert.equal((await settings.read()).revision, 2);
 } else {
  assert.equal((await setName('Stale retry', 1)).status, 401);
  assert.equal((await settings.read()).revision, 1);
 }
});
