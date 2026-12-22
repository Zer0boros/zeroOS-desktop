import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const minute=60_000;
async function clocked(t:test.TestContext){let now=Date.now();t.mock.method(Date,'now',()=>now);const f=await privateListenerFixture(t,{now:()=>now});await f.enroll();return {f,advance:(n:number)=>{now+=n;}};}
test('remote Personal stays valid after40 idle minutes but expires after61; host policy unchanged',async t=>{
 const {f,advance}=await clocked(t);advance(40*minute);assert.equal((await f.request('GET','/context',{}, {},true)).status,200);advance(21*minute);assert.equal((await f.request('GET','/context',{}, {},true)).status,401);assert.ok(f.identity.admit(f.host.token,'admin'),'host lifetime unchanged');
});
test('background content and request polls cannot keep an unattended Personal session alive',async t=>{
 const {f,advance}=await clocked(t);
 for(let n=0;n<3;n++){advance(20*minute);const r=await f.request('GET','/conversations?access=user',{}, {},true);assert.equal(r.status,n<2?200:401);}
});
test('meaningful signed mutations extend idle only; twelve-hour absolute ceiling remains',async t=>{
 const {f,advance}=await clocked(t);let revision=0;
 for(let n=0;n<14;n++){advance(50*minute);const r=await f.request('POST','/projects/create',{name:'synthetic '+n,expectedRevision:revision},{},true);assert.equal(r.status,200,r.text);revision++;}
 advance(20*minute);assert.equal((await f.request('GET','/context',{}, {},true)).status,401,'exact original12h boundary refuses despite recent activity');
});

test('login sets a finite original-deadline cookie and discovers an enrolled passkey without browser credential cache',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const f=await privateListenerFixture(t,{now:()=>now}),auth=await f.enroll();
 const begin=await f.request('POST','/login/begin',{browserKey:f.browserKey});assert.equal(begin.status,200,'lost public credential cache must use passkey discovery');
 const result=await f.request('POST','/login/finish',{id:begin.value.data.id,response:auth.authentication(begin.value.data.challenge,{},5,2)});assert.equal(result.status,200,result.text);
 assert.equal(result.value.data.expiresAt,now+12*60*minute);const cookie=result.headers['Set-Cookie'];assert.match(cookie,/Secure; HttpOnly; SameSite=Strict; Path=\//);assert.match(cookie,/Expires=/);const expiry=Date.parse(cookie.split('Expires=')[1]);assert.ok(expiry<=result.value.data.expiresAt&&expiry>result.value.data.expiresAt-1000);
 now+=10*minute;assert.equal((await f.request('GET','/context',{}, {},true)).headers['Set-Cookie'],undefined,'passive revalidation cannot renew cookie');
});
for(const mode of ['revoked','blocked','held','restart'] as const)test(`current authority refuses remembered session after ${mode}`,async t=>{
 const {f}=await clocked(t);
 if(mode==='revoked')await f.identity.revokeRemoteCredential(f.admin,f.remote().credentials[0].id,undefined,f.principal);
 if(mode==='blocked')await f.identity.setRemoteBlocked(f.admin,true,undefined,f.principal);
 if(mode==='held')await f.identity.applyRestoreHold('Synthetic source test hold');
 if(mode==='restart')await f.restart();
 assert.equal((await f.request('GET','/context',{}, {},true)).status,401);
});
test('rejected proof never extends idle and cookie-only requests remain refused',async t=>{
 const {f,advance}=await clocked(t);advance(50*minute);assert.equal((await f.request('POST','/projects/create',{name:'rejected',expectedRevision:0},{'x-zeroos-proof':'invalid'})).status,401);assert.equal((await f.request('GET','/context')).status,401);advance(11*minute);assert.equal((await f.request('GET','/context',{}, {},true)).status,401);
});
test('explicit read intent is signature-bound and cannot be added to a passive proof',async t=>{
 const {f,advance}=await clocked(t);advance(50*minute);const passive=f.proof('GET','/context','');assert.equal((await f.request('GET','/context?activity=user',{}, {'x-zeroos-proof':passive})).status,401);
 assert.equal((await f.request('GET','/context?activity=user',{}, {},true)).status,200);advance(50*minute);assert.equal((await f.request('GET','/context',{}, {},true)).status,200);advance(11*minute);assert.equal((await f.request('GET','/context',{}, {},true)).status,401);
});
test('actual completed request polling never extends idle',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const f=await privateListenerFixture(t,{now:()=>now},async()=>({ok:true,text:'scripted'}));await f.enroll();
 const created=await f.request('POST','/conversations/create',{version:1,operationId:'poll',access:'user',expectedRevision:0,experience:'zeroos',projectId:null},{},true);assert.equal(created.status,200);const id=created.value.data.conversationId;
 const read=await f.request('GET','/conversations?access=user',{}, {},true),w=read.value.data.workspace;w.conversations[0].messages=[{id:'question',role:'user',content:'synthetic',createdAt:1}];assert.equal((await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:id,expectedRevision:w.revision},{},true)).status,200);
 assert.equal((await f.request('POST','/chat',{requestId:'poll',conversationId:id,userMessageId:'question'},{},true)).status,200);
 for(let n=0;n<3;n++){now+=20*minute;assert.equal((await f.request('GET','/chat/requests?requestId=poll',{}, {},true)).status,n<2?200:401);}
});
