// A3: ZER0 pairing refusals show the real reason in short plain words (src/lib/zeroos/browserProof.ts
// PAIRING_REFUSAL_COPY). Driven through the REAL initializeContentEntry with a fake native bridge and fetch,
// like client/browserProofPairingFlows.test.ts. Synthetic values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
import {initializeContentEntry,initializeBrowserEntry,showEntryRefusal,PairingRefusal,pairingRefusalText,PAIRING_REFUSAL_COPY,endContentPairing,listenForContentEntry} from '../src/lib/zeroos/browserProof.js';

const CONTENT='http://127.0.0.1:8090',RESERVATION='r'.repeat(43),INTENT='i'.repeat(43),SESSION='s_abcdefghijkl',PENDING='p'.repeat(43);
type Call={action:string;[k:string]:unknown};
const secrets:string[]=[RESERVATION,INTENT,SESSION,PENDING];
async function host(bridge:(body:Call)=>Promise<unknown>,fetcher:(path:string,request:Request)=>Response|Promise<Response>,run:(calls:Call[],paths:string[],buttons:Array<{onclick?:()=>void}>,messages:string[])=>Promise<void>,admin=false){
 const g=globalThis as Record<string,unknown>,keys=['location','webkit','indexedDB','fetch','document','window'] as const;
 const saved=Object.fromEntries(keys.map(k=>[k,Object.getOwnPropertyDescriptor(g,k)]));const calls:Call[]=[],paths:string[]=[],buttons:Array<{onclick?:()=>void}>=[],messages:string[]=[];
 const node=(tag?:string)=>{const n:Record<string,unknown>={style:{},textContent:'',setAttribute(){},append(){},focus(){},remove(){},querySelector:(name:string)=>name==='p'?{set textContent(value:string){messages.push(value);}}:node()};if(tag==='button')buttons.push(n as {onclick?:()=>void});return n;};
 Object.defineProperty(g,'location',{configurable:true,value:{origin:admin?'http://127.0.0.1:8080':CONTENT}});
 if(admin)Object.defineProperty(g,'window',{configurable:true,value:{takeZeroOSEntry:()=>({entry:'e'.repeat(43),start:false})}});
 Object.defineProperty(g,'webkit',{configurable:true,value:{messageHandlers:{zer0PairingKey:{postMessage:(body:Call)=>{calls.push(body);return bridge(body);}}}}});
 const browserDB={
  databases:async()=>[],
  open:()=>{
   const request={result:{close(){},transaction(){
    const tx={oncomplete:()=>{},objectStore:()=>({put(){queueMicrotask(()=>tx.oncomplete());}})};
    return tx;
   }},onsuccess:()=>{}};
   queueMicrotask(()=>request.onsuccess());
   return request;
  },
 };
 const forbiddenDB={databases:async()=>{throw Error('IndexedDB must not be used');},open:()=>{throw Error('IndexedDB must not be used');}};
 Object.defineProperty(g,'indexedDB',{configurable:true,value:admin?browserDB:forbiddenDB});
 Object.defineProperty(g,'document',{configurable:true,value:{createElement:node,body:{append(){}}}});
 Object.defineProperty(g,'fetch',{configurable:true,writable:true,value:async(input:RequestInfo|URL,init?:RequestInit)=>{const request=new Request(input,init),path=new URL(request.url).pathname;paths.push(path);return fetcher(path,request);}});
 try{await run(calls,paths,buttons,messages);}finally{for(const k of keys){const d=saved[k];if(d)Object.defineProperty(g,k,d);else Reflect.deleteProperty(g,k);}}
}
async function nativeKey(){const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);const publicKey=Buffer.from(await webcrypto.subtle.exportKey('raw',pair.publicKey)).toString('base64url');secrets.push(publicKey);
 return {publicKey,sign:async(m:string)=>{const signature=Buffer.from(await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,Buffer.from(m))).toString('base64url');secrets.push(signature);return {signature};}};}
/** A fresh ZER0 (no key yet): prepare on demand, bind once approved. */
function freshBridge(key:Awaited<ReturnType<typeof nativeKey>>){let prepared=false,bound:string|undefined;
 return async(body:Call)=>{if(body.action==='state')return prepared?{publicKey:key.publicKey,...(bound?{sessionId:bound}:{})}:null;
  if(body.action==='prepare'){prepared=true;return {publicKey:key.publicKey};}
  if(body.action==='sign')return key.sign(body.message as string);
  if(body.action==='bind'){bound=body.sessionId as string;return {};}
  throw Error('unexpected bridge '+body.action);};}
const entry=(fields:Record<string,unknown>)=>Response.json({reservation:RESERVATION,pairable:true,intent:INTENT,intentExpiresAt:Date.now()+60000,expiresAt:Date.now()+60000,...fields});
const noSecrets=(error:unknown)=>{assert.ok(error instanceof PairingRefusal,String(error));const text=`${error.message} ${error.reason??''}`;for(const s of secrets)assert.ok(!text.includes(s),'refusal text carries no key, session, reservation, intent or signature');};


/** ZER0 still bound from an earlier install: the helper refuses prepare while bound. */
function boundBridge(key:Awaited<ReturnType<typeof nativeKey>>){
 return async(body:Call)=>{if(body.action==='state')return {publicKey:key.publicKey,sessionId:SESSION};
  if(body.action==='sign')return key.sign(body.message as string);
  if(body.action==='prepare')throw Error('This ZER0 is already paired.');
  throw Error('unexpected bridge '+body.action);};}
async function refusal(run:()=>Promise<void>){try{await run();}catch(error){return error;}assert.fail('expected a refusal');}
const plain=(text:string)=>{
 assert.ok(text.length<=260,'short: '+text.length);
 assert.doesNotMatch(text,/Studio|Click Pair ZER0|already paired|private|undefined|null/);
 for(const s of secrets)assert.ok(!text.includes(s),'no key, session, reservation, intent or signature');
};

for(const resume of ['refused','pending-then-refused'] as const){
 test(`old install key (${resume}): no prepare, reason old-key, copy preserves pairing and does not invent a stale binding`,async()=>{
  const key=await nativeKey();let polls=0;
  await host(boundBridge(key),path=>{
   if(path==='/session')return Response.json({});
   if(path==='/identity/context')return Response.json({},{status:401});
   if(path==='/identity/content/entry')return entry({});
   if(path==='/identity/content/resume'){polls++;return resume==='pending-then-refused'&&polls===1?Response.json({status:'pending',id:PENDING,expiresAt:Date.now()+60000},{status:202}):Response.json({ok:false},{status:403});}
   throw Error('unexpected '+path);
  },async calls=>{
   const error=await refusal(initializeContentEntry);noSecrets(error);
   assert.equal((error as PairingRefusal).reason,'old-key');
   assert.ok(!calls.some(c=>c.action==='prepare'),'refused resume never prepares a key');assert.ok(!calls.some(c=>c.action==='bind'));
   const text=pairingRefusalText(error);plain(text);
   assert.doesNotMatch(text,/Clear client pairing|reinstalled|no longer accepts/);
   // MAE-217 ruling: a codeless refusal is ambiguous. Keep the key, Retry only, never direct a reset.
   assert.match(text,/Retry/);assert.match(text,/saved pairing/i);assert.match(text,/not been cleared/);
   assert.doesNotMatch(text,/reset|Local services|fresh install|empty workspace|Mac/i);
   assert.ok(calls.every(c=>c.action==='state'||c.action==='sign'));

   assert.doesNotMatch(text,/clock|date and time/);
  });
 });
}

test('a confirmed ended ZER0 pairing shows only the scoped recovery and never clears the key itself',async()=>{
 const key=await nativeKey();
 await host(boundBridge(key),path=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return Response.json({},{status:401});
  if(path==='/identity/content/entry')return entry({});
  assert.equal(path,'/identity/content/resume');
  return Response.json({code:'ZEROOS-REMEMBERED-PAIRING-ENDED',error:{message:'untrusted words'}},{status:403});
 },async(calls,_paths,_buttons,messages)=>{
  const error=await refusal(initializeContentEntry);noSecrets(error);
  showEntryRefusal(true,error);
  assert.match(messages.at(-1)!,/pairing has ended.*Unlock zeroOS.*Set up new pairing.*approve/);
  assert.doesNotMatch(messages.at(-1)!,/untrusted words|Disconnect all/);
  assert.ok(calls.every(c=>c.action==='state'||c.action==='sign'));
 });
});

test('MAE-217: a confirmed refusal offers Set up new pairing (and an ambiguous one nothing) without changing or preparing a key',async()=>{
 const key=await nativeKey();
 await host(boundBridge(key),()=>{throw Error('opening the menu must make no network request');},async(calls,paths,buttons)=>{
  const menuMessages:string[]=[];
  const native=globalThis as unknown as {webkit:{messageHandlers:{zer0Menu?:{postMessage:(command:string)=>void}}}};
  native.webkit.messageHandlers.zer0Menu={postMessage:command=>menuMessages.push(command)};
  for(const reason of ['key-unknown','pairing-ended'] as const){
   showEntryRefusal(true,new PairingRefusal('fixture',reason));
   assert.deepEqual(menuMessages,[]);
   assert.equal((buttons.at(-1) as {textContent?:string}).textContent,'Set up new pairing');
   buttons.at(-1)?.onclick?.();
   assert.deepEqual(menuMessages,['set-up-new-pairing']);
   menuMessages.length=0;
  }
  const before=buttons.length;showEntryRefusal(true,new PairingRefusal('fixture','old-key'));
  assert.equal(buttons.length-before,1,'ambiguous: only the panel own Retry button');assert.deepEqual(menuMessages,[]);
  assert.deepEqual(calls,[]);
  assert.deepEqual(paths,[]);
 });
});

test('old-key is not claimed when the controller never answered the resume',async()=>{
 const key=await nativeKey();
 await host(boundBridge(key),path=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return Response.json({},{status:401});
  if(path==='/identity/content/entry')return entry({});
  if(path==='/identity/content/resume')throw new TypeError('connection reset');
  throw Error('unexpected '+path);
 },async(calls,paths)=>{
  const error=await refusal(initializeContentEntry);
  assert.ok(error instanceof Error);assert.equal(error instanceof PairingRefusal,false,'transport reset stays transient');
  assert.ok(!calls.some(c=>c.action==='prepare'||c.action==='bind'),'transient resume never prepares or binds a key');
  assert.equal(paths.filter(p=>p==='/identity/content/resume').length,1);
  const text=pairingRefusalText(error);plain(text);assert.doesNotMatch(text,/Clear client pairing|connection reset/);assert.equal(text,PAIRING_REFUSAL_COPY.other);
 });
});

for(const outcome of ['refused','expired'] as const){
 test(`new key not approved (${outcome}): reason not-approved, copy says unlock and approve in zeroOS`,async()=>{
  const key=await nativeKey();
  await host(freshBridge(key),path=>{
   if(path==='/session')return Response.json({});
   if(path==='/identity/context')return Response.json({},{status:401});
   if(path==='/identity/content/entry')return entry({});
   if(path==='/identity/entry/complete')return outcome==='refused'?Response.json({ok:false,error:{message:'Pairing ended, conflicted or was refused. Open again to retry.'}},{status:403}):Response.json({status:'pending',id:PENDING,expiresAt:Date.now()-1},{status:202});
   throw Error('unexpected '+path);
  },async calls=>{
   const error=await refusal(initializeContentEntry);noSecrets(error);
   assert.equal((error as PairingRefusal).reason,outcome==='expired'?'expired':'not-approved');assert.ok(!calls.some(c=>c.action==='bind'));
   const text=pairingRefusalText(error);plain(text);assert.match(text,/approve (?:the new request )?in zeroOS/);assert.doesNotMatch(text,/\bMac\b/);assert.match(text,/Retry/);assert.doesNotMatch(text,/clock|date and time|Clear client pairing/);
  });
 });
}

test('paired but access not confirmed: reason unconfirmed, the only copy that mentions the Mac date and time',async()=>{
 const key=await nativeKey();
 await host(freshBridge(key),path=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return Response.json({},{status:401});
  if(path==='/identity/content/entry')return entry({});
  if(path==='/identity/entry/complete')return Response.json({sessionId:SESSION});
  throw Error('unexpected '+path);
 },async calls=>{
  const error=await refusal(initializeContentEntry);noSecrets(error);
  assert.equal((error as PairingRefusal).reason,'unconfirmed');assert.equal(calls.filter(c=>c.action==='bind').length,1);
  const text=pairingRefusalText(error);plain(text);assert.match(text,/date and time/);
 });
});

test('copy table: every reason short and plain; unknown errors never echo their text',()=>{
 for(const [reason,text] of Object.entries(PAIRING_REFUSAL_COPY)){plain(text);assert.match(text,reason==='pairing-ended'||reason==='key-unknown'?/Set up new pairing/:reason==='pairings-full'?/Disconnect all browsers on this computer/:/Retry/,reason);}
 for(const text of Object.values(PAIRING_REFUSAL_COPY).filter(t=>t!==PAIRING_REFUSAL_COPY.unconfirmed))assert.doesNotMatch(text,/clock|date and time/);
 for(const text of [PAIRING_REFUSAL_COPY['pairing-ended'],PAIRING_REFUSAL_COPY['pairings-full']]){
  assert.match(text,text===PAIRING_REFUSAL_COPY['pairings-full']?/unlock.*Retry.*approve/i:/unlock.*Set up new pairing.*approve/i);
  assert.doesNotMatch(text,/choose Pair ZER0/i);
 }
 assert.equal(pairingRefusalText(new Error('private-path-or-native-error')),PAIRING_REFUSAL_COPY.other);
 assert.equal(pairingRefusalText(new PairingRefusal('private-path-or-native-error')),PAIRING_REFUSAL_COPY.other);
 assert.equal(pairingRefusalText(undefined),PAIRING_REFUSAL_COPY.other);
 assert.match(pairingRefusalText(new PairingRefusal('x','pairing-window')),/Unlock it in zeroOS, then Reconnect right away/);
});

for(const [status,reason] of [[401,'authentication'],[503,'unavailable']] as const)test('pairing HTTP '+status+' reports '+reason+' without claiming denial, expiry or stale binding',async()=>{
 const key=await nativeKey();await host(freshBridge(key),path=>{if(path==='/session')return Response.json({});if(path==='/identity/context')return Response.json({},{status:401});if(path==='/identity/content/entry')return entry({});if(path==='/identity/entry/complete')return Response.json({},{status});throw Error('unexpected '+path);},async()=>{const error=await refusal(initializeContentEntry);assert.equal((error as PairingRefusal).reason,reason);assert.doesNotMatch(pairingRefusalText(error),/Clear client pairing|reinstalled|in time/);});
});

test('the Mac bootstrap sends the ended-pairing reason to the existing dialog',async()=>{
 const key=await nativeKey();
 await host(freshBridge(key),path=>{
  if(path==='/identity/entry')return Response.json({reservation:RESERVATION});
  assert.equal(path,'/identity/entry/complete');
  return Response.json({code:'ZEROOS-REMEMBERED-PAIRING-ENDED',error:{message:'untrusted words'}},{status:403});
 },async(calls,_paths,_buttons,messages)=>{
  const error=await refusal(initializeBrowserEntry);
  showEntryRefusal(false,error);
  assert.match(messages.at(-1)!,/saved pairing has ended.*Disconnect all browsers on this computer.*Open zeroOS/);
  assert.doesNotMatch(messages.at(-1)!,/untrusted words/);
  assert.ok(!calls.some(c=>c.action==='bind'));
  const bootstrap=readFileSync(new URL('../src/main.tsx',import.meta.url),'utf8');
  assert.match(bootstrap,/catch \(error\) \{ showEntryRefusal\(false,\s*error\)/);
 },true);
});

for(const admin of [false,true])test(`full Supervisor shows the actual recovery step for ${admin?'Mac Open':'ZER0'}`,async()=>{
 const key=await nativeKey();
 await host(freshBridge(key),path=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return Response.json({},{status:401});
  if(path==='/identity/entry')return Response.json({reservation:RESERVATION});
  if(path==='/identity/content/entry')return entry({});
  assert.equal(path,'/identity/entry/complete');
  return Response.json({code:'ZEROOS-REMEMBERED-PAIRINGS-FULL',error:{message:'untrusted words'}},{status:403});
 },async(calls,_paths,_buttons,messages)=>{
  const error=await refusal(admin?initializeBrowserEntry:initializeContentEntry);
  noSecrets(error);
  showEntryRefusal(!admin,error);
  const text=messages.at(-1)!;
  assert.match(text,/Saved pairings are full.*Disconnect all browsers on this computer/);
  assert.match(text,admin?/Open zeroOS/:/unlock.*Retry.*approve/i);
  assert.doesNotMatch(text,/untrusted words/);
  assert.ok(!calls.some(c=>c.action==='bind'));
 },admin);
});

// 206 fix 6: a pairing the Owner approved but zeroOS could not save is never shown as "not approved".
test('an approved pairing that zeroOS could not save says so plainly and binds nothing',async()=>{
 const key=await nativeKey();
 await host(freshBridge(key),path=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return Response.json({},{status:401});
  if(path==='/identity/content/entry')return entry({});
  assert.equal(path,'/identity/entry/complete');
  return Response.json({ok:false,code:'ZEROOS-REMEMBERED-PAIRING-NOT-SAVED'},{status:403});
 },async calls=>{
  const error=await refusal(initializeContentEntry);noSecrets(error);
  assert.equal((error as PairingRefusal).reason,'not-saved');
  assert.ok(!calls.some(c=>c.action==='bind'),'nothing claims the pairing worked');
  const text=pairingRefusalText(error);plain(text);
  assert.match(text,/could not save/);assert.match(text,/Retry/);
  assert.doesNotMatch(text,/not approved|Clear client pairing|Disconnect all/);
 });
});

test('ZER0 uses the settled result when Cancel loses to a completed replacement',async()=>{
 const key=await nativeKey();
 let attempts=0, finish!: (response:Response)=>void, entered!:()=>void;
 const started=new Promise<void>(resolve=>{entered=resolve;});
 const complete=new Promise<Response>(resolve=>{finish=resolve;});
 await host(freshBridge(key),path=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return attempts===2?Response.json({data:{status:'ready'}}):Response.json({},{status:401});
  if(path==='/identity/content/entry')return entry({});
  if(path==='/identity/entry/cancel')return Response.json({ok:false},{status:403});
  assert.equal(path,'/identity/entry/complete');
  if(++attempts===1)return Response.json({status:'pending',id:RESERVATION,expiresAt:Date.now()+60_000},{status:202});
  entered();
  return complete;
 },async(calls,_paths,buttons)=>{
  const pairing=initializeContentEntry();
  await started;
  assert.equal(typeof buttons.at(-1)?.onclick,'function');
  buttons.at(-1)!.onclick!();
  finish(Response.json({sessionId:SESSION}));
  await pairing;
  assert.ok(calls.some(call=>call.action==='bind'&&call.sessionId===SESSION));
 });
});

// 206 fix 6: "Clear client pairing" first asks zeroOS to end this ZER0's own pairing, which frees its place.
// It uses the existing review + commit sign-out of this session; it never prepares, binds or clears a key.
function endRoutes(outcome:'confirmed'|'unknown'|'review-401'|'throws'){
 const seen:Array<{path:string;body:unknown;proof:boolean}>=[];
 const fetcher=async(path:string,request:Request)=>{
  if(outcome==='throws')throw new TypeError('connection refused');
  const body=JSON.parse(await request.text()) as unknown;seen.push({path,body,proof:request.headers.has('x-zeroos-proof')});
  assert.equal(request.method,'POST');assert.equal(request.credentials,'include');
  if(path==='/identity/review'){
   if(outcome==='review-401')return Response.json({ok:false,code:'ZEROOS-IDENTITY-001'},{status:401});
   return Response.json({ok:true,data:{status:'ready',effect:{operationId:'op_end',title:'Sign out'}}});
  }
  if(path==='/identity/commit')return Response.json({ok:true,data:outcome==='confirmed'?{status:'confirmed',readBack:'Signed out of this session.'}:{status:'unknown',reason:'zeroOS could not save sign-out.'}});
  throw Error('unexpected '+path);
 };
 return {seen,fetcher};
}
for(const [outcome,expected] of [['confirmed','ended'],['unknown','failed'],['review-401','not-connected'],['throws','failed']] as const){
 test(`Clear asks zeroOS to end this pairing first: ${outcome} -> ${expected}`,async()=>{
  const key=await nativeKey(),{seen,fetcher}=endRoutes(outcome);
  await host(boundBridge(key),fetcher,async calls=>{
   assert.equal(await endContentPairing(),expected);
   assert.ok(!calls.some(c=>['prepare','bind','clear'].includes(c.action)),'the page never changes the native key');
   if(outcome==='throws')return;
   assert.deepEqual(seen[0],{path:'/identity/review',body:{operation:{kind:'sign-out'}},proof:true});
   if(outcome==='review-401'){assert.equal(seen.length,1);return;}
   assert.deepEqual(seen[1],{path:'/identity/commit',body:{operation:{kind:'sign-out'},operationId:'op_end'},proof:true});
  });
 });
}
test('Clear on a ZER0 that holds no pairing asks zeroOS nothing',async()=>{
 const key=await nativeKey();
 await host(freshBridge(key),()=>{throw Error('no request expected');},async(calls,paths)=>{
  assert.equal(await endContentPairing(),'not-connected');
  assert.deepEqual(paths,[]);assert.ok(!calls.some(c=>c.action!=='state'));
 });
});
test('the ZER0 page offers the end-pairing step to its native Clear button',async()=>{
 const key=await nativeKey();
 await host(boundBridge(key),()=>{throw Error('no request expected');},async()=>{
  const page=new EventTarget() as EventTarget&{zer0EndPairing?:unknown};
  Object.defineProperty(globalThis,'window',{configurable:true,value:page});
  listenForContentEntry();
  assert.equal(page.zer0EndPairing,endContentPairing);
 });
});
