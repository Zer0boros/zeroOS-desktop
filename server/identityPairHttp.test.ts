import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {generateKeyPairSync,sign,createHash,randomBytes} from 'node:crypto';
import {hostFixture} from './testSupport/identityHost.js';
import {browserRegistrationMessage,browserProofMessage} from '../shared/contracts/identityProof.js';
const UI='http://127.0.0.1:8080';
function raw(url:string,method='GET',headers:Record<string,string>={},body?:unknown):Promise<{status:number,cookie:string,json:any}>{return new Promise((resolve,reject)=>{const data=body===undefined?'':JSON.stringify(body);const r=http.request(url,{method,headers:{...headers,...(body===undefined?{}:{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(data))})}},res=>{let bytes='';res.on('data',d=>bytes+=d);res.on('end',()=>{try{resolve({status:res.statusCode!,cookie:(res.headers['set-cookie']??[]).map(s=>s.split(';')[0]).join('; '),json:res.statusCode===204&&!bytes?null:JSON.parse(bytes)});}catch(error){reject(error);}});});r.on('error',reject);r.end(data);});}
function pair(){const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const j=keys.publicKey.export({format:'jwk'});return {...keys,publicKeyText:Buffer.concat([Buffer.from([4]),Buffer.from(j.x!,'base64url'),Buffer.from(j.y!,'base64url')]).toString('base64url')};}
async function complete(f:any,reservation:string,cookie:string,k:ReturnType<typeof pair>){return raw(f.origin+'/identity/entry/complete','POST',{Origin:UI,Cookie:cookie},{reservation,publicKey:k.publicKeyText,signature:sign('sha256',Buffer.from(browserRegistrationMessage(reservation,k.publicKeyText)),{key:k.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')});}
async function signed(f:any,path:string,cookie:string,sessionId:string,k:ReturnType<typeof pair>,extra={}){const p={sessionId,at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:createHash('sha256').update('').digest('hex')};const signature=sign('sha256',Buffer.from(browserProofMessage(p,{method:'GET',url:f.origin+path,contentType:'',filename:''})),{key:k.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');return raw(f.origin+path,'GET',{Cookie:cookie,Origin:UI,'x-zeroos-proof':Buffer.from(JSON.stringify({...p,signature})).toString('base64url'),...extra});}
test('Run24 original F7 attack is blocked before issuance; competing original entry cancels approval',async t=>{const f=await hostFixture();t.after(f.close);const entry=f.host.mint({'x-zeroos-host-key':f.key})!;const boot=await raw(f.origin+'/session','GET',{Origin:UI});const claim=await raw(f.origin+'/identity/entry','POST',{Origin:UI,Cookie:boot.cookie},{entry});const k=pair();const result=await complete(f,claim.json.reservation,boot.cookie,k);assert.equal(result.status,202);assert.equal(result.cookie,'');assert.equal(result.json.sessionId,undefined);for(const path of ['/conversations','/config'])assert.equal((await raw(f.origin+path,'GET',{Origin:UI,Cookie:boot.cookie})).status,401);const pending=f.host.poll({'x-zeroos-host-key':f.key})!;assert.equal(pending.kind,'identity.pair');assert.equal((await raw(f.origin+'/identity/entry','POST',{Origin:UI,Cookie:boot.cookie},{entry})).status,403);assert.equal(f.host.poll({'x-zeroos-host-key':f.key}),null);assert.equal(f.host.respond({'x-zeroos-host-key':f.key},{id:pending.id,digest:pending.digest,decision:'approve-fresh'}),false);assert.equal((await complete(f,claim.json.reservation,boot.cookie,k)).status,403);});
test('Run24 intended key requires exact approval, issues once, and cookie alone remains insufficient',async t=>{const f=await hostFixture();t.after(f.close);const boot=await raw(f.origin+'/session','GET',{Origin:UI});const entry=f.host.mint({'x-zeroos-host-key':f.key})!;const claim=await raw(f.origin+'/identity/entry','POST',{Origin:UI,Cookie:boot.cookie},{entry});const k=pair();assert.equal((await complete(f,claim.json.reservation,boot.cookie,k)).status,202);const pending=f.host.poll({'x-zeroos-host-key':f.key})!;assert.equal(f.host.respond({'x-zeroos-host-key':f.key},{id:pending.id,digest:pending.digest,decision:'approve-fresh'}),true);const result=await complete(f,claim.json.reservation,boot.cookie,k);assert.equal(result.status,200);const cookie=boot.cookie+'; '+result.cookie;assert.equal((await signed(f,'/config',cookie,result.json.sessionId,k)).status,200);assert.equal((await signed(f,'/conversations',cookie,result.json.sessionId,k)).status,200);assert.equal((await complete(f,claim.json.reservation,boot.cookie,k)).status,403);assert.equal((await raw(f.origin+'/config','GET',{Origin:UI,Cookie:cookie})).status,401);});
test('Run24 content pairing selects distinct cookie and ceiling regardless of forged Origin or cookie renaming',async t=>{const f=await hostFixture();t.after(f.close);const origin='http://127.0.0.1:8090',boot=await raw(f.origin+'/session','GET',{Origin:origin}),k=pair();const r=await raw(f.origin+'/identity/content/entry','POST',{Origin:origin,Cookie:boot.cookie},{});const body={reservation:r.json.reservation,publicKey:k.publicKeyText,signature:sign('sha256',Buffer.from(browserRegistrationMessage(r.json.reservation,k.publicKeyText)),{key:k.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};const claim=()=>raw(f.origin+'/identity/entry/complete','POST',{Origin:origin,Cookie:boot.cookie},body);assert.equal((await claim()).status,202);const q=f.host.poll({'x-zeroos-host-key':f.key})!;assert.equal(q.kind,'identity.pair');if(q.kind!=='identity.pair')throw Error('pair expected');assert.equal(q.ceiling,'content');f.host.respond({'x-zeroos-host-key':f.key},{id:q.id,digest:q.digest,decision:'approve-fresh'});const result=await claim();assert.equal(result.status,200);assert.match(result.cookie,/^zeroos_identity_zer0=/);const cookie=boot.cookie+'; '+result.cookie;for(const path of ['/conversations','/coding/projects'])assert.equal((await signed(f,path,cookie,result.json.sessionId,k,{Origin:origin})).status,200);for(const path of ['/config','/lifecycle/status'])assert.equal((await signed(f,path,cookie,result.json.sessionId,k,{Origin:origin})).status,403);assert.equal((await signed(f,'/config',cookie.replace('zeroos_identity_zer0=','zeroos_identity='),result.json.sessionId,k)).status,401);});
test('Run24 disabled surface opens through the launcher and retains the ZER0 Admin ceiling',async t=>{
 const f=await hostFixture(0,true);t.after(f.close);
 const content='http://127.0.0.1:8090';
 assert.equal((await raw(f.origin+'/session','GET',{Origin:UI})).status,401);
 const minted=await raw(f.origin+'/session/entry','POST',{'x-zeroos-session':f.launcher});
 assert.equal(minted.status,200);
 const exchange=await raw(f.origin+'/session','GET',{Origin:UI,'x-zeroos-launcher-entry':minted.json.entry});
 assert.equal(exchange.status,204);
 assert.equal(exchange.cookie.startsWith('zeroos_session='),true);
 assert.equal((await raw(f.origin+'/session','GET',{Origin:content,Cookie:exchange.cookie})).status,204);
 assert.equal((await raw(f.origin+'/conversations','GET',{Origin:content,Cookie:exchange.cookie})).status,200);
 for(const path of ['/config','/lifecycle/status'])assert.equal((await raw(f.origin+path,'GET',{Origin:content,Cookie:exchange.cookie})).status,403);
 assert.deepEqual((await raw(f.origin+'/identity/content/entry','POST',{Origin:content,Cookie:exchange.cookie},{})).json,{status:'unavailable',state:'disabled'});
});

test('Run24 controller Forget revokes issued host session and cancels pending material',async t=>{const f=await hostFixture();t.after(f.close);const headers={'x-zeroos-host-key':f.key};const boot=await raw(f.origin+'/session','GET',{Origin:UI}),k=pair();const entry=f.host.mint(headers)!;const r=f.host.prepare(entry)!;assert.equal((await complete(f,r,boot.cookie,k)).status,202);const p=f.host.poll(headers)!;f.host.respond(headers,{id:p.id,digest:p.digest,decision:'approve-fresh'});const issued=await complete(f,r,boot.cookie,k);assert.equal(issued.status,200);const cookie=boot.cookie+'; '+issued.cookie;assert.equal((await signed(f,'/conversations',cookie,issued.json.sessionId,k)).status,200);const pending=f.host.prepareContent()!;assert.equal((await raw(f.origin+'/identity/host/forget','POST',headers,{})).status,200);assert.equal(f.host.beginPair({entry:pending,description:'stale',browserKey:k.publicKeyText,signature:'bad'},'content'),null);assert.equal((await signed(f,'/conversations',cookie,issued.json.sessionId,k)).status,401);assert.equal((await signed(f,'/config',cookie,issued.json.sessionId,k)).status,401);});

test('Run26 F1 raw forged content flood cannot deny K-backed mint',async t=>{const f=await hostFixture();t.after(f.close);const Origin='http://127.0.0.1:8090',boot=await raw(f.origin+'/session','GET',{Origin});let granted=0;for(let i=0;i<128;i++){const r=await raw(f.origin+'/identity/content/entry','POST',{Origin,Cookie:boot.cookie},{});if(r.status===200)granted++;}assert.ok(granted<=64);const mint=await raw(f.origin+'/identity/host/entry','POST',{'x-zeroos-host-key':f.key},{});assert.equal(mint.status,200,'SECURITY: forged Origin/public launcher cookie cannot exhaust Admin');});
test('Run26 Pair ZER0 intent endpoint is closed to browser/forged native calls and disabled production',async t=>{const f=await hostFixture();t.after(f.close);const Origin='http://127.0.0.1:8090',boot=await raw(f.origin+'/session','GET',{Origin});const path=f.origin+'/identity/host/pair-content';assert.equal((await raw(path,'POST',{Origin,Cookie:boot.cookie},{})).status,403);assert.equal((await raw(path,'POST',{},{})).status,403);assert.equal((await raw(path,'POST',{'x-zeroos-host-key':f.key,Origin},{})).status,403);assert.equal((await raw(path,'POST',{'x-zeroos-host-key':f.key},{extra:true})).status,403);assert.equal((await raw(path,'GET',{'x-zeroos-host-key':f.key})).status,404);const consent=await raw(path,'POST',{'x-zeroos-host-key':f.key},{});assert.equal(consent.status,200);assert.match(consent.json.nonce,/^[A-Za-z0-9_-]{43}$/);const off=await hostFixture(0,true);t.after(off.close);assert.deepEqual((await raw(off.origin+'/identity/host/pair-content','POST',{'x-zeroos-host-key':off.key},{})).json,{status:'unavailable',state:'disabled'});});

test('Run32 Chat Shutdown observation is K-only, closed, available without Identity admission',async t=>{
 const f=await hostFixture();t.after(f.close);const path=f.origin+'/identity/host/chat-shutdown';
 for(const headers of ([{},{Origin:UI},{'X-ZeroOS-Session':f.launcher},{'x-zeroos-host-key':f.key,Origin:UI}] as Record<string,string>[]))assert.equal((await raw(path,'GET',headers)).status,403);
 const headers={'x-zeroos-host-key':f.key};assert.deepEqual((await raw(path,'GET',headers)).json,{target:null});
 assert.equal((await raw(path+'?extra=1','GET',headers)).status,400);assert.equal((await raw(path,'POST',headers,{})).status,404);
 await f.runtime.close({timeoutMs:200});assert.deepEqual((await raw(path,'GET',headers)).json,{target:null},'closed Identity cannot prevent trusted safety observation');
 f.host.close();assert.equal((await raw(path,'GET',headers)).status,403);
 const off=await hostFixture(0,true);t.after(off.close);assert.deepEqual((await raw(off.origin+'/identity/host/chat-shutdown','GET',{'x-zeroos-host-key':off.key})).json,{status:'unavailable',state:'disabled'});
});

for(const state of ['uninitialized','unreadable'] as const)test(`Run32 ${state} Identity permits closed metadata and K safety observation, denies content and Admin`,async t=>{
 const f=await hostFixture(0,false,()=>null,state);t.after(f.close);assert.equal(f.runtime.state,state);
 assert.deepEqual((await raw(f.origin+'/identity/host/entry','POST',{'x-zeroos-host-key':f.key},{})).json,{status:'unavailable',state},'native Open must reach existing recovery without minting');
 const boot=await raw(f.origin+'/session','GET',{Origin:UI});const headers={Origin:UI,Cookie:boot.cookie};
 assert.deepEqual((await raw(f.origin+'/identity/entry','POST',headers,{entry:'e'.repeat(43)})).json,{status:'unavailable',state});
 const metadata=await raw(f.origin+'/identity/context','GET',headers);assert.equal(metadata.status,200);assert.equal(metadata.json.data.state,state);
 for(const path of ['/conversations','/config','/coding/projects'])assert.equal((await raw(f.origin+path,'GET',headers)).status,401);
 assert.deepEqual((await raw(f.origin+'/identity/host/chat-shutdown','GET',{'x-zeroos-host-key':f.key})).json,{target:null});
 assert.equal((await raw(f.origin+'/lifecycle/start','POST',headers,{})).status,401);
});

test('Mac browser keeps explicit known entry after a normal restart and needs fresh approval after Forget',async t=>{
 const f=await hostFixture();t.after(f.close);const key=pair();
 const open=async(decision:'approve-known'|'approve-fresh')=>{
  const headers={'x-zeroos-host-key':f.key};
  const cookie=(await raw(f.origin+'/session','GET',{Origin:UI})).cookie;
  const entry=f.host.mint(headers)!;
  const reservation=f.host.prepare(entry)!;
  assert.equal((await complete(f,reservation,cookie,key)).status,202);
  const request=f.host.poll(headers)!;
  assert.equal(request.kind,'identity.pair');
  assert.equal(f.host.respond(headers,{id:request.id,digest:request.digest,decision}),true);
  return complete(f,reservation,cookie,key);
 };
 assert.equal((await open('approve-known')).status,403,'an old 205 store with no entry starts without remembered eligibility');
 assert.equal((await open('approve-fresh')).status,200);
 await f.restart();
 assert.equal((await open('approve-known')).status,200);
 assert.equal((await raw(f.origin+'/identity/host/forget','POST',{'x-zeroos-host-key':f.key},{})).status,200);
 await f.restart();
 assert.equal((await open('approve-known')).status,403,'native approval survives local cleanup failure but grants no access');
 assert.equal((await open('approve-fresh')).status,200);
});
