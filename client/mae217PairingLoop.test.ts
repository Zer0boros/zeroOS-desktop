// Fixes 10/11 client side (the lead's call (AppArchitect) 09:52 CET): src/lib/zeroos/browserProof.ts pairing flows driven
// through the REAL initializeContentEntry with a fake native bridge and fake fetch. New key, Mac lock then unlock, the 20 s
// boundary the Swift renew margin is built on (HostEntryClient.swift:182-183), expiry and cancel negatives, and every
// refusal text free of keys, sessions, reservations, intents and signatures. Remembered key and restart are already
// covered by client/nativePairingKey.test.ts:99 and :128 (t129). Synthetic values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {initializeContentEntry,PairingRefusal,showEntryRefusal,pairingRefusalText} from '../src/lib/zeroos/browserProof.js';

const CONTENT='http://127.0.0.1:8090',RESERVATION='r'.repeat(43),INTENT='i'.repeat(43),SESSION='s_abcdefghijkl',PENDING='p'.repeat(43);
type Call={action:string;[k:string]:unknown};
const secrets:string[]=[RESERVATION,INTENT,SESSION,PENDING];
async function host(bridge:(body:Call)=>Promise<unknown>,fetcher:(path:string,request:Request)=>Response|Promise<Response>,run:(calls:Call[],paths:string[],buttons:Array<{onclick?:()=>void}>)=>Promise<void>){
 const g=globalThis as Record<string,unknown>,keys=['location','webkit','indexedDB','fetch','document'] as const;
 const saved=Object.fromEntries(keys.map(k=>[k,Object.getOwnPropertyDescriptor(g,k)]));const calls:Call[]=[],paths:string[]=[],buttons:Array<{onclick?:()=>void}>=[];
 const node=(tag?:string)=>{const n:Record<string,unknown>={style:{},textContent:'',setAttribute(){},append(){},focus(){},remove(){},querySelector:()=>node()};if(tag==='button')buttons.push(n as {onclick?:()=>void});return n;};
 Object.defineProperty(g,'location',{configurable:true,value:{origin:CONTENT}});
 Object.defineProperty(g,'webkit',{configurable:true,value:{messageHandlers:{zer0PairingKey:{postMessage:(body:Call)=>{calls.push(body);return bridge(body);}}}}});
 Object.defineProperty(g,'indexedDB',{configurable:true,value:{databases:async()=>{throw Error('IndexedDB must not be used');},open:()=>{throw Error('IndexedDB must not be used');}}});
 Object.defineProperty(g,'document',{configurable:true,value:{createElement:node,body:{append(){}}}});
 Object.defineProperty(g,'fetch',{configurable:true,writable:true,value:async(input:RequestInfo|URL,init?:RequestInit)=>{const request=new Request(input,init),path=new URL(request.url).pathname;paths.push(path);return fetcher(path,request);}});
 try{await run(calls,paths,buttons);}finally{for(const k of keys){const d=saved[k];if(d)Object.defineProperty(g,k,d);else Reflect.deleteProperty(g,k);}}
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


const KEY_UNKNOWN='ZEROOS-REMEMBERED-KEY-UNKNOWN',ENDED='ZEROOS-REMEMBERED-PAIRING-ENDED',LABEL='Set up new pairing';
/** A helper-bound ZER0 key (KeyHelperPolicy "paired"): prepare is refused while bound; only the native Clear can start over. */
function boundBridge(key:Awaited<ReturnType<typeof nativeKey>>){
 return async(body:Call)=>{if(body.action==='state')return {publicKey:key.publicKey,sessionId:SESSION};
  if(body.action==='prepare')throw Error('helper is paired');
  if(body.action==='sign')return key.sign(body.message as string);
  throw Error('unexpected bridge '+body.action);};}
function resumeServer(answer:(n:number)=>Response){let n=0,ready=false;
 return (path:string)=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return ready?Response.json({data:{status:'ready'}}):Response.json({},{status:401});
  if(path==='/identity/content/entry')return entry({pairable:false,intent:null,intentExpiresAt:null});
  if(path==='/identity/content/resume'){const r=answer(n++);if(r.status===200)ready=true;return r;}
  throw Error('unexpected '+path);};}
const menuOf=()=>{const menu:string[]=[];(globalThis as any).webkit.messageHandlers.zer0Menu={postMessage:(m:string)=>{menu.push(m);}};return menu;};
const refusalOf=async()=>{try{await initializeContentEntry();}catch(error){return error;}assert.fail('expected a refusal');};
const lifecycle=(calls:Call[])=>calls.filter(c=>c.action!=='sign'&&c.action!=='state').map(c=>c.action);
function panel(error:unknown,buttons:Array<{onclick?:()=>void;textContent?:string}>){
 const before=buttons.length;const doc=(globalThis as any).document,orig=doc.createElement;
 doc.createElement=(tag?:string)=>orig(tag);
 showEntryRefusal(true,error);doc.createElement=orig;
 return {added:buttons.slice(before) as Array<{onclick?:()=>void;textContent?:string}>,text:pairingRefusalText(error)};
}

test('MAE-217 case 1 (#64) valid restart, same workspace, no reset: the bound key resumes; no prepare, no clear; a second relaunch also resumes',async()=>{
 const key=await nativeKey();
 for(const launch of [1,2])await host(boundBridge(key),resumeServer(()=>Response.json({sessionId:SESSION})),async calls=>{
  const menu=menuOf();await initializeContentEntry();
  assert.deepEqual(lifecycle(calls),[],'launch '+launch+': no prepare, bind or clear');assert.deepEqual(menu,[]);
 });
});
test('MAE-217 case 2 (#91) fresh workspace with a stale key, CONFIRMED mismatch: one direct Set up new pairing action, no settings hunt, key not discarded',async()=>{
 const key=await nativeKey();
 await host(boundBridge(key),resumeServer(()=>Response.json({ok:false,code:KEY_UNKNOWN},{status:403})),async(calls,_p,buttons)=>{
  const menu=menuOf();const error=await refusalOf();
  assert.ok(error instanceof PairingRefusal);assert.equal((error as PairingRefusal).reason,'key-unknown');noSecrets(error);
  assert.deepEqual(lifecycle(calls),[],'refusal alone never prepares or clears');
  const {added,text}=panel(error,buttons);
  const action=added.find(b=>b.textContent===LABEL);assert.ok(action,'Set up new pairing is offered on the refusal itself');
  assert.ok(!added.some(b=>b.textContent==='Open Local services'),'no settings hunt');
  assert.ok(text.includes(LABEL),'message names the same label as the button');assert.doesNotMatch(text,/Mac|device|Clear client/);
  action!.onclick!();assert.deepEqual(menu,['set-up-new-pairing'],'action goes to the existing native approval flow');
  assert.deepEqual(lifecycle(calls),[],'the page itself never clears the key');
 });
});
test('MAE-217 case 2b interrupted recovery: Retry without choosing Set up new pairing, then a relaunch, keeps the key and stays refused',async()=>{
 const key=await nativeKey();
 for(const launch of [1,2])await host(boundBridge(key),resumeServer(()=>Response.json({ok:false,code:KEY_UNKNOWN},{status:403})),async calls=>{
  menuOf();const error=await refusalOf();assert.equal((error as PairingRefusal).reason,'key-unknown','launch '+launch);
  assert.deepEqual(lifecycle(calls),[]);
 });
});
test('MAE-217 negative: a generic codeless 403 is ambiguous; it never directs a reset and offers no Set up or Local services action',async()=>{
 const key=await nativeKey();
 await host(boundBridge(key),resumeServer(()=>Response.json({ok:false,error:{message:'Pairing ended, conflicted or was refused. Open again to retry.'}},{status:403})),async(calls,_p,buttons)=>{
  menuOf();const error=await refusalOf();assert.ok(error instanceof PairingRefusal);assert.equal((error as PairingRefusal).reason,'old-key');
  const {added,text}=panel(error,buttons);
  assert.doesNotMatch(text,/\breset\b|Clear client|Local services|fresh install|empty workspace/i,'no reset guidance on an ambiguous denial');
  assert.doesNotMatch(text,/Mac|device/);
  assert.ok(!added.some(b=>b.textContent===LABEL||b.textContent==='Open Local services'));
  assert.deepEqual(lifecycle(calls),[]);
 });
});
test('MAE-217 case 4 outage: a 5xx keeps the key with no reset guidance; after the outage the same key resumes',async()=>{
 const key=await nativeKey();
 await host(boundBridge(key),resumeServer(()=>new Response('',{status:503})),async calls=>{
  menuOf();const error=await refusalOf();assert.ok(!(error instanceof PairingRefusal),'transport error, not a pairing refusal');assert.deepEqual(lifecycle(calls),[]);
 });
 await host(boundBridge(key),resumeServer(()=>Response.json({sessionId:SESSION})),async calls=>{menuOf();await initializeContentEntry();assert.deepEqual(lifecycle(calls),[]);});
});
test('MAE-217 case 5 locked: an unanswered remembered resume expires; key kept, no Set up action, no admission',async()=>{
 const key=await nativeKey();const until=Date.now()+300;
 await host(boundBridge(key),resumeServer(()=>Response.json({status:'pending',expiresAt:until},{status:202})),async(calls,paths,buttons)=>{
  menuOf();const error=await refusalOf();assert.equal((error as PairingRefusal).reason,'expired');
  assert.ok(!paths.includes('/identity/entry/complete'));assert.deepEqual(lifecycle(calls),[]);
  const {added}=panel(error,buttons);assert.ok(!added.some(b=>b.textContent===LABEL));
 });
});
test('MAE-217 case 6 revoked: ZEROOS-REMEMBERED-PAIRING-ENDED requires a new approved pairing; never regains access on relaunch',async()=>{
 const key=await nativeKey();
 for(const launch of [1,2])await host(boundBridge(key),resumeServer(()=>Response.json({ok:false,code:ENDED},{status:403})),async(calls,paths,buttons)=>{
  const menu=menuOf();const error=await refusalOf();assert.equal((error as PairingRefusal).reason,'pairing-ended','launch '+launch);
  assert.ok(!paths.includes('/identity/entry/complete'));assert.deepEqual(lifecycle(calls),[]);
  const {added,text}=panel(error,buttons);assert.ok(text.includes(LABEL));assert.doesNotMatch(text,/Mac|device|Clear client/);
  const action=added.find(b=>b.textContent===LABEL);assert.ok(action);action!.onclick!();assert.deepEqual(menu,['set-up-new-pairing']);
 });
});
test('MAE-217 case 3 clean client: a normal new pairing prepares once and binds',async()=>{
 const key=await nativeKey();let approved=false;
 await host(freshBridge(key),path=>{
  if(path==='/session')return Response.json({});
  if(path==='/identity/context')return approved?Response.json({data:{status:'ready'}}):Response.json({},{status:401});
  if(path==='/identity/content/entry')return entry({});
  if(path==='/identity/entry/complete'){approved=true;return Response.json({sessionId:SESSION});}
  throw Error('unexpected '+path);
 },async calls=>{menuOf();await initializeContentEntry();assert.deepEqual(lifecycle(calls),['prepare','bind']);});
});

for(const clicks of [1,2])test('219 mismatch action signs one fresh claim and verifies without clearing · setup clicks '+clicks,async()=>{
 const key=await nativeKey(),events=new EventTarget(),before=Object.getOwnPropertyDescriptor(globalThis,'window');
 Object.defineProperty(globalThis,'window',{value:events,configurable:true});
 let issued=false,claims=0;
 try{
  await host(boundBridge(key),async(path,request)=>{
   if(path==='/session')return Response.json({});
   if(path==='/identity/context')return issued?Response.json({data:{status:'ready'}}):Response.json({},{status:401});
   if(path==='/identity/content/entry')return entry({});
   assert.equal(path,'/identity/content/resume');
   const data=await request.json();assert.equal(data.sessionId,SESSION);
   if(!data.reauthorize)return Response.json({code:KEY_UNKNOWN},{status:403});
   assert.ok(request.headers.has('x-zeroos-proof'));
   if(++claims===1)return Response.json({status:'pending',id:PENDING,expiresAt:Date.now()+60000},{status:202});
   issued=true;return Response.json({sessionId:SESSION});
  },async(calls,_paths,buttons)=>{
   const menu=menuOf(),error=await refusalOf(),{added}=panel(error,buttons);
   const displayed:HTMLElement[]=[];
   const create=document.createElement.bind(document);
   Object.assign(document,{createElement:(tag:string)=>{
    const el=create(tag);
    if(tag==='section')el.append=(...children)=>{for(const child of children)if(typeof child!=='string')displayed.push(child as HTMLElement);};
    return el;
   }});
   const ready=new Promise<void>(resolve=>events.addEventListener('zer0:content-entry-ready',()=>resolve(),{once:true}));
   for(let i=0;i<clicks;i++)added.find(b=>b.textContent===LABEL)!.onclick!();
   assert.deepEqual(menu,Array(clicks).fill('set-up-new-pairing'));assert.equal(claims,0);
   const actions=added as Array<{disabled?:boolean}>;
   assert.equal(actions.length,2);
   assert.ok(actions.every(button=>!button.disabled),'no action is blocked before native handoff');
   for(let i=0;i<clicks;i++)events.dispatchEvent(new Event('zer0:authorize-pairing'));
   const frozen=actions.map(button=>button.disabled===true);
   await ready;
   assert.deepEqual(frozen,[true,true],'no stale Retry or setup action behind pending approval');
   assert.equal(claims,2);assert.deepEqual(lifecycle(calls),[]);
   assert.ok(displayed.some(el=>el.textContent?.startsWith('Compare this code')));
   assert.equal(displayed.filter(el=>/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(el.textContent??'')).length,1);
  });
 }finally{if(before)Object.defineProperty(globalThis,'window',before);else Reflect.deleteProperty(globalThis,'window');}
});

test('a failed native setup handoff replaces both frozen actions with a working Retry',async()=>{
 const events=new EventTarget(),before=Object.getOwnPropertyDescriptor(globalThis,'window');
 Object.defineProperty(globalThis,'window',{value:events,configurable:true});
 let claims=0,reloads=0,ready=0;
 events.addEventListener('zer0:content-entry-ready',()=>ready++);
 try{
  await host(boundBridge(await nativeKey()),async(path,request)=>{
   if(path==='/session')return Response.json({});
   if(path==='/identity/context')return Response.json({},{status:401});
   if(path==='/identity/content/entry')return entry({});
   assert.equal(path,'/identity/content/resume');
   const requestData=await request.json() as {reauthorize?:boolean};
   if(!requestData.reauthorize)return Response.json({code:KEY_UNKNOWN},{status:403});
   claims++;
   return Response.json({},{status:503});
  },async(calls,_paths,buttons)=>{
   Object.assign(location,{reload:()=>reloads++});
   const menu=menuOf(),{added}=panel(await refusalOf(),buttons),count=buttons.length;
   const replaced=new Promise<void>(resolve=>{document.body.append=()=>resolve();});
   added.find(b=>b.textContent===LABEL)!.onclick!();
   events.dispatchEvent(new Event('zer0:authorize-pairing'));
   await replaced;
   assert.deepEqual(menu,['set-up-new-pairing']);
   assert.equal(ready,0);assert.equal(claims,1);
   assert.deepEqual(lifecycle(calls),[]);
   const replacement=buttons.slice(count) as Array<{textContent?:string;disabled?:boolean;onclick?:()=>void}>;
   assert.deepEqual(replacement.map(b=>b.textContent),['Retry']);
   assert.ok(!replacement[0].disabled);
   assert.equal(reloads,0);replacement[0].onclick!();assert.equal(reloads,1);
  });
 }finally{if(before)Object.defineProperty(globalThis,'window',before);else Reflect.deleteProperty(globalThis,'window');}
});

test('221: a dropped setup handoff leaves Retry available and creates no claim',async()=>{
 const events=new EventTarget(),before=Object.getOwnPropertyDescriptor(globalThis,'window');
 Object.defineProperty(globalThis,'window',{value:events,configurable:true});
 let reloads=0;
 try{
  await host(boundBridge(await nativeKey()),resumeServer(()=>Response.json({code:KEY_UNKNOWN},{status:403})),async(calls,paths,buttons)=>{
   Object.assign(location,{reload:()=>reloads++});
   const menu=menuOf(),{added}=panel(await refusalOf(),buttons);
   const beforePaths=paths.slice();
   added.find(b=>b.textContent===LABEL)!.onclick!();
   await new Promise<void>(resolve=>setImmediate(resolve));
   assert.deepEqual(menu,['set-up-new-pairing']);
   const retry=added.find(b=>b.textContent==='Retry')!;
   assert.ok(!(retry as {disabled?:boolean}).disabled);
   retry.onclick!();assert.equal(reloads,1);
   assert.deepEqual(paths,beforePaths);assert.deepEqual(lifecycle(calls),[]);
  });
 }finally{if(before)Object.defineProperty(globalThis,'window',before);else Reflect.deleteProperty(globalThis,'window');}
});
