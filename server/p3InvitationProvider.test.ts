import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ClientRequest} from 'node:http';
import {createInvitationProvider,decodeInvitationKey,type ProviderRequest} from './p3InvitationProvider.js';
const now=Date.now(),tag='tag:zeroos-phone-srvabcdefghijklmnop';
const binding={storeId:'synthetic-store',serverId:'srvabcdefghijklmnop',origin:'https://zeroos.home.arpa',tailnetId:'synthetic-tailnet',caPin:'a'.repeat(64),configurationSha256:'b'.repeat(64),custodySha256:'c'.repeat(64),providerSha256:'d'.repeat(64)};
const credentials={clientId:'synthetic-client',clientSecret:'tskey-client-synthetic-only',tag};
const reply=(value:unknown,status=200)=>({status,body:Buffer.from(JSON.stringify(value))});
const key=()=>({id:'synthetic-key-id',key:'tskey-auth-synthetic-only',expires:new Date(now+86400000).toISOString(),capabilities:{devices:{create:{reusable:false,ephemeral:false,preauthorized:true,tags:[tag]}}}});
const token=()=>reply({access_token:'synthetic-token',token_type:'Bearer',expires_in:3600});
test('provider selection remains the captured binding if its constructor argument changes',async()=>{
 const selected={...binding},paths:string[]=[],p=createInvitationProvider(selected,credentials,()=>{},async r=>{paths.push(r.path);return r.path==='/api/v2/oauth/token'?token():r.method==='DELETE'?reply({}):reply(key());});
 selected.tailnetId='different-network';await p.issue(()=>{});await p.revoke('synthetic-key-id');
 assert.equal(p.binding.tailnetId,'synthetic-tailnet');assert.deepEqual(paths.filter(p=>p!=='/api/v2/oauth/token'),['/api/v2/tailnet/synthetic-tailnet/keys','/api/v2/tailnet/synthetic-tailnet/keys/synthetic-key-id']);
});
test('unknown key identity carries no expiry and non-success responses cannot choose cleanup resources',()=>{
 assert.deepEqual(decodeInvitationKey(reply({...key(),id:null}),tag,now),{state:'unknown',keyId:null,keyUntil:null});
 for(const status of [302,400,403,500])assert.deepEqual(decodeInvitationKey(reply(key(),status),tag,now),{state:'unknown',keyId:null,keyUntil:null});
});
test('actual HTTPS exchange retains completed evidence through cancellation but owns the request until close',async t=>{
 const requests:{req:EventEmitter;res:EventEmitter&{statusCode:number;complete:boolean};destroyed:boolean;input:Record<string,unknown>}[]=[];
 t.mock.method(https,'request',(input:Record<string,unknown>,callback:(res:IncomingMessage)=>void)=>{
  const res=Object.assign(new EventEmitter(),{statusCode:200,complete:false}),req=new EventEmitter(),item={req,res,destroyed:false,input};requests.push(item);
  const abort=()=>{item.destroyed=true;req.emit('error',Error('synthetic abort'));};(input.signal as AbortSignal).addEventListener('abort',abort,{once:true});req.once('close',()=>{(input.signal as AbortSignal).removeEventListener('abort',abort);});
  Object.assign(req,{end(){callback(res as IncomingMessage);},destroy(){item.destroyed=true;return req;}});return req as ClientRequest;
 });
 const finish=(index:number,value:unknown,complete=true)=>{const x=requests[index];x.res.emit('data',Buffer.from(JSON.stringify(value)));x.res.complete=complete;x.res.emit('end');};
 const p=createInvitationProvider(binding,credentials,()=>{}),controller=new AbortController();let settled=false;
 const pending=p.issue(()=>{},controller.signal).then(v=>{settled=true;return v;});finish(0,{access_token:'synthetic-token',token_type:'Bearer',expires_in:3600});requests[0].req.emit('close');
 await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(requests.length,2);assert.equal(requests[1].input.hostname,'api.tailscale.com');assert.equal(requests[1].input.agent,false);
 finish(1,key());controller.abort();await Promise.resolve();assert.equal(settled,false);assert.equal(requests[1].destroyed,true);assert.deepEqual(await p.issue(()=>{}),{state:'not-issued'});
 requests[1].req.emit('close');assert.equal((await pending).state,'issued');
});
test('actual HTTPS exchange refuses truncated, oversized and errored responses after owned close',async t=>{
 for(const mode of ['truncated','oversize','error'] as const)await t.test(mode,async t=>{
  let calls=0,createRequest:EventEmitter|undefined,destroyed=false;
  t.mock.method(https,'request',(_input:unknown,callback:(res:IncomingMessage)=>void)=>{
   const isToken=++calls===1,res=Object.assign(new EventEmitter(),{statusCode:200,complete:isToken}),req=new EventEmitter();
   Object.assign(req,{end(){callback(res as IncomingMessage);queueMicrotask(()=>{res.emit('data',isToken?token().body:mode==='oversize'?Buffer.alloc(65537):reply(key()).body);if(!isToken&&mode==='error')res.emit('error',Error('synthetic'));res.emit('end');if(isToken)req.emit('close');});},destroy(){destroyed=true;return req;}});
   if(!isToken)createRequest=req;return req as ClientRequest;
  });
  let settled=false;const p=createInvitationProvider(binding,credentials,()=>{}),running=p.issue(()=>{}).then(v=>{settled=true;return v;});await new Promise<void>(r=>setImmediate(r));
  assert.ok(createRequest);assert.equal(settled,false);if(mode!=='truncated')assert.equal(destroyed,true);createRequest.emit('close');assert.deepEqual(await running,{state:'unknown',keyId:null,keyUntil:null});
 });
});
test('provider validates exact issued-key properties and retains known ID on malformed properties',()=>{
 assert.equal(decodeInvitationKey(reply(key()),tag,now).state,'issued');
 for(const bad of [{...key(),key:'bad'},{...key(),expires:'bad'},{...key(),expires:new Date(now).toISOString()},{...key(),capabilities:{}}])assert.deepEqual(decodeInvitationKey(reply(bad),tag,now),{state:'unknown',keyId:'synthetic-key-id',keyUntil:bad.expires==='bad'?null:Date.parse(bad.expires)});
 assert.deepEqual(decodeInvitationKey({status:200,body:Buffer.from('{')},tag,now),{state:'unknown',keyId:null,keyUntil:null});
});
test('fixed token/create paths, service tag, single-use key, no response secrets in binding',async()=>{
 const calls:{path:string;body:string;method:string}[]=[],p=createInvitationProvider(binding,credentials,()=>{},async r=>{calls.push({path:r.path,body:r.body.toString(),method:r.method});return calls.length===1?token():reply(key());});
 assert.equal((await p.issue(()=>{})).state,'issued');assert.deepEqual(calls.map(c=>c.path),['/api/v2/oauth/token','/api/v2/tailnet/synthetic-tailnet/keys']);
 assert.deepEqual(JSON.parse(calls[1].body),{capabilities:{devices:{create:{reusable:false,ephemeral:false,preauthorized:true,tags:[tag]}}},expirySeconds:86400});
 assert.equal(new URLSearchParams(calls[0].body).get('scope'),'auth_keys');assert.deepEqual(p.binding,binding);
});
test('token failure is not-issued; create failure is unknown; neither retries',async()=>{
 for(const failAt of [1,2]){let calls=0;const p=createInvitationProvider(binding,credentials,()=>{},async()=>{if(++calls===failAt)throw Error('synthetic secret must not escape');return token();});assert.deepEqual(await p.issue(()=>{}),failAt===1?{state:'not-issued'}:{state:'unknown',keyId:null,keyUntil:null});assert.equal(calls,failAt);}
});
test('permission loss between token and create prevents issuance; non-200 never follows a redirect',async()=>{
 let valid=true,calls=0;const p=createInvitationProvider(binding,credentials,()=>{},async()=>{calls++;valid=false;return token();});assert.equal((await p.issue(()=>{if(!valid)throw Error('revoked');})).state,'not-issued');assert.equal(calls,1);
 let redirects=0;const redirect=createInvitationProvider(binding,credentials,()=>{},async()=>{redirects++;return reply({},302);});assert.equal((await redirect.issue(()=>{})).state,'not-issued');assert.equal(redirects,1);
});
test('cancel during create remains unknown and keeps issuance slot until owned exchange settles',async()=>{
 let calls=0,entered!:()=>void,finish!:(v:ReturnType<typeof reply>)=>void;const reached=new Promise<void>(r=>{entered=r;});
 const p=createInvitationProvider(binding,credentials,()=>{},async r=>{if(++calls===1)return token();entered();return new Promise(resolve=>{finish=resolve;r.signal.addEventListener('abort',()=>{}, {once:true});});});
 const c=new AbortController(),running=p.issue(()=>{},c.signal);await reached;c.abort();assert.deepEqual(await p.issue(()=>{}),{state:'not-issued'});assert.equal(calls,2);finish(reply(key()));const result=await running;
 // A secure known key received at cancellation is still returned for exact-ID accounting/compensation.
 assert.equal(result.state,'issued');assert.equal(calls,2);
});
test('known-ID revoke uses only exact bound path; credential loss prevents cleanup, never switches provider',async()=>{
 const paths:string[]=[],p=createInvitationProvider(binding,credentials,()=>{},async r=>{paths.push(r.path);return r.method==='DELETE'?reply({}):token();});assert.equal(await p.revoke('synthetic-key-id'),true);assert.deepEqual(paths,['/api/v2/oauth/token','/api/v2/tailnet/synthetic-tailnet/keys/synthetic-key-id']);assert.equal(await p.revoke('../bad'),false);assert.equal(paths.length,2);
 let calls=0;const stale=createInvitationProvider(binding,credentials,()=>{throw Error('custody changed');},async()=>{calls++;return token();});assert.equal(await stale.revoke('synthetic-key-id'),false);assert.equal(calls,0);
});
test('only successful or API-confirmed absent exact keys settle revocation',async()=>{
 for(const [status,body,settled] of [
  [200,Buffer.alloc(0),true],
  [404,Buffer.from('{"message":"key not found"}'),true],
  [404,Buffer.from('{"message":"tailnet unavailable"}'),false],
  [404,Buffer.from('<html>not found</html>'),false],
  [404,Buffer.alloc(65537),false],
  [401,Buffer.from('{"message":"Unauthorized"}'),false],
  [403,Buffer.from('{"message":"Forbidden"}'),false],
  [500,Buffer.from('{"message":"Unavailable"}'),false],
 ] as const){
  const calls:string[]=[],p=createInvitationProvider(binding,credentials,()=>{},async r=>{
   calls.push(r.method+' '+r.path);
   return r.method==='DELETE'?{status,body}:token();
  });
  let confirmed=false;
  assert.equal(await p.revoke('synthetic-key-id',()=>{confirmed=true;}),settled,`HTTP ${status}, ${body.length} bytes`);
  assert.equal(confirmed,status===200);
  assert.deepEqual(calls,['POST /api/v2/oauth/token','DELETE /api/v2/tailnet/synthetic-tailnet/keys/synthetic-key-id']);
 }
});

test('whole operation deadline aborts the request signal and late errors contain no provider detail',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let active:ProviderRequest|undefined;
 const p=createInvitationProvider(binding,credentials,()=>{},r=>{active=r;return new Promise((_,reject)=>r.signal.addEventListener('abort',()=>reject(Error('synthetic provider detail')),{once:true}));});
 const pending=p.issue(()=>{});assert.ok(active);t.mock.timers.tick(10000);assert.deepEqual(await pending,{state:'not-issued'});assert.equal(active.signal.aborted,true);
});

test('account node removal rechecks authority after OAuth and accepts only API-confirmed absence', async () => {
 const paths:string[]=[];
 let valid=true, missing=Buffer.from('<html>missing</html>');
 const p=createInvitationProvider(binding,credentials,()=>{},async r=>{
  paths.push(r.path);
  if(r.method==='POST') {
   assert.equal(new URLSearchParams(r.body.toString()).get('scope'),'devices:core');
   valid=false;
   return token();
  }
  return {status:404,body:missing};
 });
 assert.equal(await p.removeDevice!('synthetic-device',()=>{if(!valid)throw Error('custody ended');}),'failed');
 assert.deepEqual(paths,['/api/v2/oauth/token']);
 assert.equal(await p.removeDevice!('synthetic-device',()=>{}),'failed');
 missing=Buffer.from('{"message":"device not found"}');
 assert.equal(await p.removeDevice!('synthetic-device',()=>{}),'not-found');
 assert.deepEqual(paths.slice(1),['/api/v2/oauth/token','/api/v2/device/synthetic-device','/api/v2/oauth/token','/api/v2/device/synthetic-device']);
});

const revokedKey=(id:string)=>({
 id,keyType:'auth',invalid:true,created:new Date(now-60000).toISOString(),expires:key().expires,
 revoked:new Date(now-1000).toISOString(),capabilities:key().capabilities
});
test('verifyRevoked reads exact IDs in order with one scoped token, shared deadline and cleared buffers',async()=>{
 const calls:string[]=[],buffers:Buffer[]=[],signals:AbortSignal[]=[],reads:ProviderRequest[]=[];
 const ids=['one','two'],saved={...credentials},original={...binding};
 const provider=createInvitationProvider(original,saved,()=>{},async request=>{
  const {method,path,body,headers,signal}=request;
  signals.push(signal);calls.push(method+' '+path);
  if(method==='POST'){
   assert.deepEqual(Object.fromEntries(new URLSearchParams(body.toString())),{
    grant_type:'client_credentials',client_id:credentials.clientId,client_secret:credentials.clientSecret,scope:'auth_keys',tags:tag
   });
   ids[1]='different';
   const response=token();buffers.push(body,response.body);return response;
  }
  reads.push(request);assert.equal(method,'GET');assert.equal(body.length,0);assert.deepEqual(headers,{authorization:'Bearer synthetic-token'});
  const response=reply(revokedKey(calls.length===2?'one':'two'));buffers.push(response.body);return response;
 });
 original.tailnetId='other';saved.clientId='other';
 assert.equal(await provider.verifyRevoked!(ids,()=>{}),true);
 assert.deepEqual(calls,['POST /api/v2/oauth/token','GET /api/v2/tailnet/synthetic-tailnet/keys/one','GET /api/v2/tailnet/synthetic-tailnet/keys/two']);
 assert.ok(reads.every(r=>!r.headers.authorization));
 assert.ok(signals.every(s=>s===signals[0]));assert.ok(buffers.every(b=>b.every(byte=>byte===0)));
 assert.equal(JSON.stringify(provider),JSON.stringify({binding}));
});

test('verifyRevoked requires exact positive revocation and stops on the first uncertain response',async()=>{
 const record=revokedKey('one'),caps=record.capabilities.devices.create;
 const changed=(properties:Record<string,unknown>)=>({...record,capabilities:{devices:{create:{...caps,...properties}}}});
 const cases=[
  reply({message:'key not found'},404),reply(record,404),reply(record,401),reply(record,403),reply(record,500),
  {status:200,body:Buffer.from('<html>not found</html>')},{status:200,body:Buffer.alloc(65537)},
  {status:200,body:Buffer.from(JSON.stringify(record).replace('{"id"','{"id":"other","id"'))},
  ...[...Object.keys(record).map(field=>({...record,[field]:undefined})),{...record,id:'other'},{...record,invalid:false},
   {...record,revoked:true},{...record,revoked:'0001-01-01T00:00:00Z'},{...record,revoked:'2026-02-31T00:00:00Z'},
   {...record,revoked:new Date(now+86400000).toISOString()},{...record,revoked:new Date(now-90000).toISOString()},
   {...record,keyType:'client'},{...record,key:'secret'},{...record,tailnetId:'other'},{...record,clientId:'other'},
   {...record,oauthClientId:'other'},{...record,capabilities:{}},changed({tags:['other']}),changed({tags:[tag,'other']}),
   changed({reusable:true}),changed({ephemeral:true}),changed({preauthorized:false}),changed({reusable:undefined}),
   changed({extra:true}),{...record,invalid:'true'}, {...record,expires:record.created}
  ].map(item=>reply(item))
 ];
 for(const [i,response] of cases.entries()){
  const calls:string[]=[];
  const p=createInvitationProvider(binding,credentials,()=>{},async r=>{
   calls.push(r.method);return r.method==='POST'?token():response;
  });
  assert.equal(await p.verifyRevoked!(['one','two'],()=>{}),false,'case '+i);
  assert.deepEqual(calls,['POST','GET']);assert.ok(response.body.every(byte=>byte===0));
 }
});
test('verifyRevoked refuses malformed or duplicate IDs before OAuth, and stale authority before or after a read',async()=>{
 let count=0;
 const p=createInvitationProvider(binding,credentials,()=>{},async()=>{count++;return token();});
 for(const ids of [[],['a','a'],['a',''],['../other'],['a/b'],['a?query'],['a'.repeat(129)],Array.from({length:4385},(_,i)=>String(i))]){
  assert.equal(await p.verifyRevoked!(ids,()=>{}),false);
 }
 assert.equal(await p.verifyRevoked!(['a'],()=>{},AbortSignal.abort()),false);assert.equal(count,0);
 for(const phase of [0,1,2,3])for(const fault of ['authority','custody','abort'] as const){
  const controller=new AbortController(),responses:Buffer[]=[];let calls=0;
  const guard=()=>{if(calls===phase)throw Error('synthetic sensitive detail');};
  const q=createInvitationProvider(binding,credentials,fault==='custody'?guard:()=>{},async r=>{
   calls++;
   const response=r.method==='POST'?token():reply(revokedKey(calls===2?'one':'two'));responses.push(response.body);
   if(fault==='abort'&&calls===phase)controller.abort();
   return response;
  });
  if(fault==='abort'&&!phase)controller.abort();
  assert.equal(await q.verifyRevoked!(['one','two'],fault==='authority'?guard:()=>{},controller.signal),false);
  assert.equal(calls,phase);assert.ok(responses.every(b=>b.every(byte=>byte===0)));
 }
});
test('verifyRevoked deadline is shared by OAuth and every read, including late replies',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let count=0;
 const p=createInvitationProvider(binding,credentials,()=>{},async r=>{
  count++;t.mock.timers.tick(count===1?6000:4000);
  return r.method==='POST'?token():reply(revokedKey('one'));
 });
 assert.equal(await p.verifyRevoked!(['one','two'],()=>{}),false);assert.equal(count,2);
});
test('verifyRevoked never accepts failed OAuth, a contradictory client or a partial batch',async()=>{
 for(const response of [reply({message:'denied'},401),reply({access_token:'synthetic-token',expires_in:60,token_type:'Bearer',client_id:'other'}),reply({access_token:'synthetic-token',expires_in:0,token_type:'Bearer'})]){
  const calls:string[]=[];
  const p=createInvitationProvider(binding,credentials,()=>{},async r=>{
   calls.push(r.method);return r.method==='POST'?response:reply(revokedKey('one'));
  });
  assert.equal(await p.verifyRevoked!(['one'],()=>{}),false);
  assert.deepEqual(calls,['POST']);assert.ok(response.body.every(b=>b===0));
 }
 const calls:string[]=[];
 const p=createInvitationProvider(binding,credentials,()=>{},async r=>{
  calls.push(r.method);if(r.method==='POST')return token();if(calls.length===2)return reply(revokedKey('one'));
  throw Error('synthetic private response');
 });
 assert.equal(await p.verifyRevoked!(['one','two','three'],()=>{}),false);
 assert.deepEqual(calls,['POST','GET','GET']);
});
