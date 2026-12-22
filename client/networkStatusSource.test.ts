// Network A5.1-1 step 3: the real N1 read (GET /identity/p3-network-status, c902e146). Type = shared/contracts/p3NetworkStatus.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {networkStatusSource,createNetworkStatusSource,stubNetworkStatus,NetworkStatusError,networkStatusFailureText,type NetworkStatus,type NetworkStatusFailureKind} from '../src/lib/zeroos/networkStatusSource';
import {assertP3NetworkStatus,type P3NetworkStatus} from '../shared/contracts/p3NetworkStatus';

test('fixture status passes the closed N1 schema in every state',()=>{
 for(const st of ['not-set-up','off','starting','ready','not-working'] as const){const v=stubNetworkStatus(st);assert.doesNotThrow(()=>assertP3NetworkStatus(v),st);assert.equal(v.phoneConnection.state,st);}
 const same:P3NetworkStatus=stubNetworkStatus() satisfies NetworkStatus;assert.ok(same);
});
test('the page source is the real N1 read, not the stub',()=>{assert.equal(networkStatusSource.kind,'n1');});
test('N1 read: one GET to the exact endpoint with the session cookie, no query, no body; returns the checked status',async()=>{
 const calls:{url:string;init?:RequestInit}[]=[];const data=stubNetworkStatus('ready');
 const source=createNetworkStatusSource('http://127.0.0.1:8787',async(url,init)=>{calls.push({url:String(url),init});return Response.json({ok:true,data});});
 assert.deepEqual(await source.load(new AbortController().signal),data);
 assert.equal(calls.length,1);assert.equal(calls[0].url,'http://127.0.0.1:8787/identity/p3-network-status');
 assert.equal(calls[0].init?.method,undefined);assert.equal(calls[0].init?.body,undefined);assert.equal(calls[0].init?.credentials,'include');assert.equal(calls[0].init?.cache,'no-store');assert.ok(calls[0].init?.signal);
});
test('N1 read tells apart sign-in ended, not allowed, unavailable, malformed and transport, never with raw text',async()=>{
 const good=stubNetworkStatus('ready');
 const cases:[number,unknown,NetworkStatusFailureKind,string][]=[
  [503,{ok:false,error:{message:"Network status isn't working. Contact your Admin."}},'unavailable','N1-503'],[500,{ok:true,data:good},'unavailable','N1-500'],
  [401,{ok:false},'signed-out','N1-401'],[403,{ok:true,data:good},'not-allowed','N1-403'],
  [200,{ok:false,data:good},'malformed','N1-BAD'],[200,{ok:true},'malformed','N1-BAD'],[200,{ok:true,data:{...good,extra:1}},'malformed','N1-BAD'],
  [200,{ok:true,data:{...good,identity:{...good.identity,hostname:'my-node'}}},'malformed','N1-BAD'],[200,'not json','malformed','N1-BAD']];
 for(const [status,body,kind,code] of cases){
  const source=createNetworkStatusSource('',async()=>typeof body==='string'?new Response(body,{status}):Response.json(body,{status}));
  await assert.rejects(source.load(new AbortController().signal),(e:unknown)=>{assert.ok(e instanceof NetworkStatusError);assert.equal(e.kind,kind);assert.equal(e.code,code);assert.doesNotMatch(e.message,/Contact your Admin|my-node|extra/);return true;},`${status} ${JSON.stringify(body).slice(0,50)}`);
 }
 await assert.rejects(createNetworkStatusSource('',async()=>{throw Error('raw ECONNREFUSED 127.0.0.1');}).load(new AbortController().signal),(e:unknown)=>e instanceof NetworkStatusError&&e.kind==='transport'&&e.code==='N1-NET'&&!/ECONNREFUSED|127\.0/.test(e.message));
});
test('each failure reads as what failed, why and what to try, with a short code; no Admin hand-off and no banned words',()=>{
 for(const kind of ['signed-out','not-allowed','unavailable','malformed','transport'] as NetworkStatusFailureKind[]){
  const t=networkStatusFailureText(new NetworkStatusError(kind,kind==='unavailable'?503:undefined));
  if(kind==='transport')assert.equal(t,"Checks couldn't finish (N1-NET). Try again.",'r2-copy: reads true on the zeroOS-off screen too');
  else{assert.match(t,/^zeroOS couldn.t (read|understand)/,kind);assert.match(t,/ Code N1-[0-9A-Z]+$/,kind);}
  assert.doesNotMatch(t,/still on/,kind);assert.match(t,/Try|Sign in|Check|Run checks/,kind);
  assert.doesNotMatch(t,/Contact your Admin|\bMac\b|macOS|\bdevices?\b|iPhone|Owner/,kind);
 }
 assert.match(networkStatusFailureText(new NetworkStatusError('unavailable',503)),/Try turning zeroOS off and on, then run checks again\. Code N1-503$/);
 assert.equal(networkStatusFailureText(Error('raw ECONNRESET')),"Checks couldn't finish (N1-NET). Try again.",'unknown errors read as transport, never raw');
 assert.doesNotMatch(networkStatusFailureText(Error('raw ECONNRESET')),/ECONNRESET/);
});
test('connected phones are not wired to the Network source yet (null hides the card); remove refuses',async()=>{
 const c=new AbortController();
 assert.equal(await networkStatusSource.phones(c.signal),null);
 await assert.rejects(networkStatusSource.removePhone('x',c.signal));
});
test('the source module holds no secret, key, account or address material',()=>{
 const src=fs.readFileSync('src/lib/zeroos/networkStatusSource.ts','utf8');
 assert.doesNotMatch(src,/tskey-|ts\.net|@[a-z]+\.|\b100\.\d+\.\d+\.\d+\b/);
});

// ---- r4 (F-C1): POST /identity/p3-network-control through networkControlSource ----
import {createNetworkControlSource,networkControlSource,networkControlFailureText,NetworkControlError,type NetworkControlFailureKind,type NetworkControlAction} from '../src/lib/zeroos/networkControlSource';
test('r4 control: one POST to the exact endpoint with the session cookie and body {action}; no query, no confirmation step; returns the checked status',async()=>{
 assert.equal(networkControlSource.kind,'c1');
 const status=stubNetworkStatus('ready');
 for(const action of ['phone-access-on','phone-access-off','restart'] as NetworkControlAction[]){
  const calls:{url:string;init?:RequestInit}[]=[];
  const out=await createNetworkControlSource('http://127.0.0.1:8787',async(url,init)=>{calls.push({url:String(url),init});return Response.json({ok:true,data:{result:'done',status}});}).act(action,new AbortController().signal);
  assert.equal(calls.length,1,'exactly one request: no native confirmation round trip');
  assert.equal(calls[0].url,'http://127.0.0.1:8787/identity/p3-network-control');assert.equal(calls[0].init?.method,'POST');assert.equal(calls[0].init?.credentials,'include');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)),{action});assert.deepEqual(out,{result:'done',status});
 }
 const noStatus=await createNetworkControlSource('',async()=>Response.json({ok:true,data:{result:'not-working'}})).act('restart',new AbortController().signal);
 assert.deepEqual(noStatus,{result:'not-working',status:null});
});
test('r4 control: server codes and statuses map to kinds (BUSY, OFF, 400, 503, 401, 403, other, malformed, transport), never raw text',async()=>{
 const good=stubNetworkStatus('ready');
 const cases:[number,unknown,NetworkControlFailureKind,string][]=[
  [409,{ok:false,code:'ZEROOS-NETWORK-BUSY',error:{message:'Phone access is changing. Try again in a minute.'}},'busy','PA-BUSY'],
  [409,{ok:false,code:'ZEROOS-NETWORK-OFF',error:{message:'Turn on phone access first.'}},'off','PA-OFF'],
  [400,{ok:false,code:'ZEROOS-NETWORK-400',error:{message:"Phone access isn't working. Contact your Admin."}},'bad-request','PA-400'],
  [503,{ok:false,code:'ZEROOS-NETWORK-503',error:{message:"Phone access isn't working. Contact your Admin."}},'unavailable','PA-503'],
  [401,{ok:false,code:'ZEROOS-IDENTITY-001'},'signed-out','PA-401'],[403,{ok:false,code:'ZEROOS-IDENTITY-003'},'not-allowed','PA-403'],[500,'not json','unavailable','PA-500'],
  [200,{ok:true,data:{result:'maybe'}},'malformed','PA-BAD'],[200,{ok:false,data:{result:'done'}},'malformed','PA-BAD'],[200,{ok:true,data:{result:'done',extra:1}},'malformed','PA-BAD'],
  [200,{ok:true,data:{result:'done',status:{...good,extra:1}}},'malformed','PA-BAD'],[200,'not json','malformed','PA-BAD']];
 for(const [status,body,kind,code] of cases){
  const source=createNetworkControlSource('',async()=>typeof body==='string'?new Response(body,{status}):Response.json(body,{status}));
  await assert.rejects(source.act('restart',new AbortController().signal),(e:unknown)=>{assert.ok(e instanceof NetworkControlError);assert.equal(e.kind,kind);assert.equal(e.code,code);assert.doesNotMatch(e.message,/Contact your Admin|Try again in a minute|extra/);return true;},`${status} ${JSON.stringify(body).slice(0,60)}`);
 }
 await assert.rejects(createNetworkControlSource('',async()=>{throw Error('raw ECONNREFUSED 127.0.0.1');}).act('restart',new AbortController().signal),(e:unknown)=>e instanceof NetworkControlError&&e.kind==='transport'&&e.code==='PA-NET'&&!/ECONNREFUSED/.test(e.message));
});
test('r4 control: each failure line says what happened, why and what to try, with a PA- code; no Admin hand-off and no banned words',()=>{
 for(const action of ['phone-access-on','phone-access-off','restart'] as NetworkControlAction[])for(const kind of ['busy','off','bad-request','unavailable','signed-out','not-allowed','malformed','transport'] as NetworkControlFailureKind[]){
  const t=networkControlFailureText(action,new NetworkControlError(kind,kind==='unavailable'?503:undefined));
  assert.match(t,/^zeroOS couldn.t /,`${action} ${kind}`);assert.match(t,/ Code PA-(BUSY|OFF|400|503|401|403|BAD|NET)$/);assert.match(t,/Try|Turn on|Sign in|Check|Reload|Run checks/);
  assert.doesNotMatch(t,/Contact your Admin|\bMac\b|macOS|\bdevices?\b|iPhone|Owner/);
 }
 assert.equal(networkControlFailureText('restart',new NetworkControlError('busy')),"zeroOS couldn't restart the phone link because phone access is already changing. Try again in a minute. Code PA-BUSY");
 assert.equal(networkControlFailureText('restart',new NetworkControlError('off')),"zeroOS couldn't restart the phone link because phone access is off. Turn on phone access first. Code PA-OFF");
 assert.match(networkControlFailureText('phone-access-off',Error('raw')),/Code PA-NET$/);assert.doesNotMatch(networkControlFailureText('phone-access-off',Error('raw secret')),/raw secret/);
});
